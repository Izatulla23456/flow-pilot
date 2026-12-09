import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { NODE_MAP, TRIGGER_TYPES, nodeOutputs } from '../shared/catalog';
import { TEMPLATES, templateById } from '../shared/templates';
import type { Execution, FlowEdge, FlowNode, Item, Workflow } from '../shared/types';
import { autoLayout, defaultParams, normalizeGraph, validateGraph } from '../shared/validate';
import { aiChat, callLlm, type AiConfig } from './ai';
import { Store, rid } from './db';
import { executeWorkflow } from './engine';
import { fetchSafe } from './net';
import type { Deps } from './nodes';
import { RateLimiter } from './ratelimit';
import { Realtime } from './realtime';
import { runCode } from './sandbox';
import { Scheduler } from './scheduler';

export interface AppConfig {
  port: number;
  dataDir: string;
  staticDir?: string;
  secret?: string;
  allowPrivateNetwork: boolean;
  telegramApi: string;
  ai?: AiConfig;
  maxWaitSec: number;
  minScheduleMs: number;
  scheduleScale: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const ai = env.AI_API_KEY && env.AI_MODEL ? { apiKey: env.AI_API_KEY, baseUrl: env.AI_BASE_URL || 'https://api.openai.com/v1', model: env.AI_MODEL } : undefined;
  return {
    port: Number(env.PORT) || 8787,
    dataDir: env.DATA_DIR || path.resolve('data'),
    staticDir: path.resolve('client/dist'),
    secret: env.SECRET_KEY,
    allowPrivateNetwork: env.ALLOW_PRIVATE_NETWORK === '1',
    telegramApi: env.TELEGRAM_API_BASE || 'https://api.telegram.org',
    ai,
    maxWaitSec: Number(env.MAX_WAIT_SECONDS) || 30,
    minScheduleMs: Number(env.MIN_SCHEDULE_SECONDS || 60) * 1000,
    scheduleScale: 1
  };
}

class HttpError extends Error { constructor(public status: number, msg: string, public code?: string) { super(msg); } }
const fail = (status: number, msg: string, code?: string): never => { throw new HttpError(status, msg, code); };
const ah = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => {
  Promise.resolve(fn(req, res)).catch(next);
};

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);

function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function createApp(cfg: AppConfig) {
  const store = new Store(cfg.dataDir, cfg.secret);
  const rt = new Realtime();
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const limits = {
    runs: new RateLimiter(60, 60_000), hookIp: new RateLimiter(300, 60_000), hook: new RateLimiter(120, 60_000),
    ai: new RateLimiter(30, 3_600_000), aiIp: new RateLimiter(60, 3_600_000), session: new RateLimiter(30, 3_600_000), restore: new RateLimiter(10, 600_000)
  };

  // ───── вспомогательное ─────
  const resolveAi = (ws: string): { cfg: AiConfig; source: 'workspace' | 'server' } | null => {
    const key = store.getCred(ws, 'aiKey'), model = store.getCred(ws, 'aiModel');
    if (key && model) return { cfg: { apiKey: key, baseUrl: store.getCred(ws, 'aiBaseUrl') || 'https://api.openai.com/v1', model }, source: 'workspace' };
    return cfg.ai ? { cfg: cfg.ai, source: 'server' } : null;
  };

  const mkDeps = (ws: string): Deps => ({
    fetchSafe: (url, o) => fetchSafe(url, { ...o, allowPrivate: cfg.allowPrivateNetwork }),
    runCode,
    callAi: async (messages, o) => {
      const r = resolveAi(ws);
      if (!r) throw new Error('ИИ не подключён. Откройте «Настройки» → «ИИ» и вставьте ключ');
      if (!limits.ai.take('node:' + ws)) throw new Error('Слишком много ИИ-запросов за час. Попробуйте позже');
      return callLlm(r.cfg, messages, { json: o?.json, allowPrivate: cfg.allowPrivateNetwork, maxTokens: 2000 });
    },
    telegramToken: store.getCred(ws, 'telegramToken') || undefined,
    telegramApi: cfg.telegramApi,
    maxWaitSec: cfg.maxWaitSec
  });

  const running = new Map<string, number>();
  let runningTotal = 0;
  async function runFor(ws: string, wf: Pick<Workflow, 'id' | 'nodes' | 'edges'>, triggerNodeId: string, items: Item[], trigger: string): Promise<Execution> {
    if ((running.get(ws) || 0) >= 3 || runningTotal >= 20) fail(429, 'Слишком много одновременных запусков. Дождитесь завершения текущих');
    running.set(ws, (running.get(ws) || 0) + 1);
    runningTotal++;
    const id = rid(9);
    rt.send(ws, { type: 'execution-start', workflowId: wf.id, executionId: id });
    try {
      const ex = await executeWorkflow(wf, {
        triggerNodeId, triggerItems: items, trigger, executionId: id, deps: mkDeps(ws),
        onEvent: e => rt.send(ws, { ...e, workflowId: wf.id })
      });
      store.saveExecution(ws, ex);
      rt.send(ws, { type: 'execution-end', workflowId: wf.id, executionId: id, status: ex.status, error: ex.error });
      return ex;
    } finally {
      running.set(ws, (running.get(ws) || 1) - 1);
      runningTotal--;
    }
  }

  function sanitizeGraph(input: any): { nodes: FlowNode[]; edges: FlowEdge[] } {
    const g = normalizeGraph(input);
    if (g.nodes.length > 100) fail(400, 'В схеме не может быть больше 100 нод');
    for (const n of g.nodes) if (!NODE_MAP[n.type]) fail(400, `Неизвестный тип ноды «${n.type}»`);
    if (JSON.stringify(g).length > 500_000) fail(413, 'Схема слишком большая');
    const byId = new Map(g.nodes.map(n => [n.id, n]));
    const edges = g.edges.filter(e => {
      const s = byId.get(e.source), t = byId.get(e.target);
      if (!s || !t || s === t) return false;
      if (!nodeOutputs(s).some(o => o.id === e.sourceHandle)) return false;
      const ins = NODE_MAP[t.type].inputs;
      return ins > 0 && Array.from({ length: ins }, (_, i) => `in-${i}`).includes(e.targetHandle || 'in-0');
    });
    return { nodes: autoLayout(g.nodes, edges, true), edges };
  }

  function triggerItems(node: FlowNode, payload: any): Item[] {
    if (node.type === 'webhook') return [{ json: { method: 'POST', query: {}, headers: {}, body: payload ?? {} } }];
    if (node.type === 'form') {
      const sample = Object.fromEntries(((node.params.fields as any[]) || []).map(f => [f.key, '']));
      return [{ json: payload && typeof payload === 'object' ? payload : sample }];
    }
    if (node.type === 'manual' && payload && typeof payload === 'object') return [{ json: payload }];
    return [];
  }

  const scheduler = new Scheduler(store, (ws, wf, nodeId) => runFor(ws, wf, nodeId, [], 'schedule'), { minMs: cfg.minScheduleMs, scale: cfg.scheduleScale, tickMs: Math.min(5000, Math.max(20, cfg.minScheduleMs / 2)) });

  // ───── общие middleware ─────
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    if (!req.path.startsWith('/form/'))
      res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'");
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use(express.text({ limit: '256kb', type: ['text/*'] }));

  const wsFromReq = (req: { headers: http.IncomingHttpHeaders }): string | null => {
    const sid = readCookie(req.headers.cookie, 'fp_sid');
    return sid ? store.workspaceByToken(sid) : null;
  };
  const touched = new Map<string, number>();
  const sess = (req: Request, _res: Response, next: NextFunction) => {
    const ws = wsFromReq(req);
    if (!ws) return next(new HttpError(401, 'Сессия не найдена', 'no_session'));
    (req as any).ws = ws;
    if (Date.now() - (touched.get(ws) || 0) > 300_000) { touched.set(ws, Date.now()); store.touch(ws); }
    next();
  };
  const WS = (req: Request): string => (req as any).ws;

  const setCookie = (req: Request, res: Response, token: string) => {
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', `fp_sid=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${365 * 86400}${secure ? '; Secure' : ''}`);
  };

  // защита от межсайтовых запросов: изменяющие запросы только с заголовком, который не может поставить чужой сайт
  app.use('/api', (req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-fp'] !== '1') return next(new HttpError(403, 'Запрос отклонён'));
    next();
  });

  // ───── сессия ─────
  const settingsView = (ws: string) => {
    const r = resolveAi(ws);
    return {
      telegram: { configured: Boolean(store.getCred(ws, 'telegramToken')) },
      ai: {
        configured: Boolean(r), source: r?.source ?? null,
        baseUrl: r?.source === 'workspace' ? r.cfg.baseUrl : store.getCred(ws, 'aiBaseUrl') || '',
        model: r?.source === 'workspace' ? r.cfg.model : store.getCred(ws, 'aiModel') || '',
        serverDefault: Boolean(cfg.ai), hasOwnKey: Boolean(store.getCred(ws, 'aiKey'))
      }
    };
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'flowpilot' }));

  app.post('/api/session', ah((req, res) => {
    let ws = wsFromReq(req);
    if (ws) return res.json({ ok: true, created: false, settings: settingsView(ws) });
    if (!limits.session.take(req.ip || 'x')) fail(429, 'Слишком много новых сессий с вашего адреса');
    const c = store.createWorkspace();
    setCookie(req, res, c.token);
    res.json({ ok: true, created: true, recoveryKey: c.recoveryKey, settings: settingsView(c.id) });
  }));

  app.post('/api/session/restore', ah((req, res) => {
    if (!limits.restore.take(req.ip || 'x')) fail(429, 'Слишком много попыток. Подождите несколько минут');
    const key = String(req.body?.key || '');
    const r = key.length > 5 && key.length < 80 ? store.restore(key) : null;
    if (!r) fail(404, 'Ключ доступа не найден. Проверьте, что скопировали его целиком');
    setCookie(req, res, r!.token);
    res.json({ ok: true });
  }));

  // ───── схемы ─────
  app.get('/api/templates', (_req, res) => res.json(TEMPLATES.map(t => ({ id: t.id, title: t.title, description: t.description, needs: t.needs }))));

  app.get('/api/workflows', sess, ah((req, res) => res.json(store.listWorkflows(WS(req)))));

  app.post('/api/workflows', sess, ah((req, res) => {
    const ws = WS(req);
    if (store.countWorkflows(ws) >= 30) fail(400, 'Достигнут лимит: 30 схем. Удалите ненужные');
    const b = req.body || {};
    let name = String(b.name || '').trim().slice(0, 80);
    let g: { nodes: FlowNode[]; edges: FlowEdge[] };
    if (b.template) {
      const t = templateById(String(b.template)) || fail(404, 'Шаблон не найден');
      g = JSON.parse(JSON.stringify({ nodes: t!.nodes, edges: t!.edges }));
      name ||= t!.title;
    } else if (b.workflow) {
      g = sanitizeGraph(b.workflow);
      name ||= String(b.workflow.name || '').slice(0, 80) || 'Импортированная схема';
    } else {
      g = { nodes: [{ id: 'start', type: 'manual', name: 'Ручной запуск', position: { x: 120, y: 220 }, params: defaultParams('manual') }], edges: [] };
      name ||= 'Новая схема';
    }
    const id = rid(8);
    store.saveWorkflow(ws, { id, name, active: false, nodes: g.nodes, edges: g.edges });
    store.syncHooks(ws, id, g.nodes); // секретные адреса webhook/форм назначаются после появления записи схемы
    store.saveWorkflow(ws, { id, name, active: false, nodes: g.nodes, edges: g.edges });
    res.json(store.getWorkflow(ws, id));
  }));

  app.get('/api/workflows/:id', sess, ah((req, res) => {
    res.json(store.getWorkflow(WS(req), String(req.params.id)) || fail(404, 'Схема не найдена'));
  }));

  app.put('/api/workflows/:id', sess, ah((req, res) => {
    const ws = WS(req), id = String(req.params.id);
    const cur = store.getWorkflow(ws, id) || fail(404, 'Схема не найдена');
    const b = req.body || {};
    const name = b.name !== undefined ? String(b.name).trim().slice(0, 80) || cur!.name : cur!.name;
    const g = b.nodes !== undefined ? sanitizeGraph({ nodes: b.nodes, edges: b.edges }) : { nodes: cur!.nodes, edges: cur!.edges };
    let active = b.active !== undefined ? Boolean(b.active) : cur!.active;
    if (active && b.active !== undefined) {
      const v = validateGraph(g);
      if (v.errors.length) fail(400, v.errors[0].message);
      if (!g.nodes.some(n => ['webhook', 'schedule', 'form'].includes(n.type))) fail(400, 'Включать нечего: добавьте ноду «Webhook», «По расписанию» или «Форма». Ручной запуск работает по кнопке');
    }
    const hookIds = store.syncHooks(ws, id, g.nodes);
    const updatedAt = store.saveWorkflow(ws, { id, name, active, nodes: g.nodes, edges: g.edges, createdAt: cur!.createdAt });
    scheduler.rebuild();
    res.json({ ok: true, updatedAt, hookIds, name, active });
  }));

  app.delete('/api/workflows/:id', sess, ah((req, res) => {
    if (!store.deleteWorkflow(WS(req), String(req.params.id))) fail(404, 'Схема не найдена');
    scheduler.rebuild();
    res.json({ ok: true });
  }));

  app.post('/api/workflows/:id/run', sess, ah(async (req, res) => {
    const ws = WS(req);
    if (!limits.runs.take(ws)) fail(429, 'Слишком много запусков в минуту');
    const wf = store.getWorkflow(ws, String(req.params.id)) || fail(404, 'Схема не найдена');
    let g = { nodes: wf!.nodes, edges: wf!.edges };
    if (req.body?.graph) g = sanitizeGraph(req.body.graph); // запускаем то, что сейчас на канве, даже если ещё не сохранилось
    const wanted = req.body?.triggerNodeId ? g.nodes.find(n => n.id === req.body.triggerNodeId) : undefined;
    const trig = wanted || g.nodes.find(n => n.type === 'manual') || g.nodes.find(n => TRIGGER_TYPES.includes(n.type));
    if (!trig || !TRIGGER_TYPES.includes(trig.type)) fail(400, 'В схеме нет ноды запуска');
    const ex = await runFor(ws, { id: wf!.id, ...g }, trig!.id, triggerItems(trig!, req.body?.payload), req.body?.payload !== undefined ? 'тест' : 'вручную');
    res.json(ex);
  }));

  app.get('/api/workflows/:id/executions', sess, ah((req, res) => res.json(store.listExecutions(WS(req), String(req.params.id)))));
  app.get('/api/executions/:id', sess, ah((req, res) => res.json(store.getExecution(WS(req), String(req.params.id)) || fail(404, 'Запуск не найден'))));

  // ───── настройки ─────
  app.get('/api/settings', sess, ah((req, res) => res.json(settingsView(WS(req)))));

  app.put('/api/settings', sess, ah((req, res) => {
    const ws = WS(req), b = req.body || {};
    const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : v === null ? '' : undefined);
    const tg = clean(b.telegramToken);
    if (tg !== undefined) {
      if (tg && !/^\d{5,}:[A-Za-z0-9_-]{25,}$/.test(tg)) fail(400, 'Токен Telegram выглядит неправильно. Он должен быть вида 123456789:AAH… — скопируйте его целиком из @BotFather');
      store.setCred(ws, 'telegramToken', tg || null);
    }
    const key = clean(b.aiKey), url = clean(b.aiBaseUrl), model = clean(b.aiModel);
    if (url) { try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { fail(400, 'Адрес ИИ-сервиса должен начинаться с https://'); } }
    if (key !== undefined) store.setCred(ws, 'aiKey', key || null);
    if (url !== undefined) store.setCred(ws, 'aiBaseUrl', url || null);
    if (model !== undefined) store.setCred(ws, 'aiModel', model || null);
    res.json(settingsView(ws));
  }));

  app.post('/api/settings/test-ai', sess, ah(async (req, res) => {
    const ws = WS(req);
    const r = resolveAi(ws) || fail(400, 'ИИ не подключён', 'no_ai');
    if (!limits.ai.take('test:' + ws)) fail(429, 'Слишком много проверок. Попробуйте позже');
    try {
      const text = await callLlm(r!.cfg, [{ role: 'user', content: 'Ответь одним словом: ок' }], { allowPrivate: cfg.allowPrivateNetwork, maxTokens: 20 });
      res.json({ ok: true, reply: text.slice(0, 100) });
    } catch (e: any) { res.json({ ok: false, error: e.message }); }
  }));

  // ───── ИИ-конструктор ─────
  app.post('/api/ai/chat', sess, ah(async (req, res) => {
    const ws = WS(req), b = req.body || {};
    const r = resolveAi(ws) || fail(400, 'ИИ не подключён. Откройте «Настройки» → «ИИ» и вставьте ключ', 'no_ai');
    const message = typeof b.message === 'string' ? b.message.trim() : '';
    if (!message) fail(400, 'Напишите, что нужно сделать');
    if (r!.source === 'server' && (!limits.ai.take('chat:' + ws) || !limits.aiIp.take(req.ip || 'x'))) fail(429, 'Лимит ИИ-запросов на час исчерпан. Подключите свой ключ в «Настройках» или попробуйте позже');
    const result = await aiChat(r!.cfg, {
      message, workflow: b.workflow ? normalizeGraph(b.workflow) : null,
      lastError: typeof b.lastError === 'string' ? b.lastError.slice(0, 1000) : null,
      history: Array.isArray(b.history) ? b.history.filter((h: any) => h && ['user', 'assistant'].includes(h.role) && typeof h.content === 'string') : []
    }, { allowPrivate: cfg.allowPrivateNetwork });
    res.json(result);
  }));

  // ───── публичные адреса: webhook и формы ─────
  app.all('/hook/:id', ah(async (req, res) => {
    const id = String(req.params.id);
    if (!limits.hookIp.take(req.ip || 'x') || !limits.hook.take(id)) fail(429, 'Слишком много запросов');
    const hook = store.hook(id);
    if (!hook || hook.kind !== 'webhook') fail(404, 'Webhook не найден');
    const wf = store.getWorkflow(hook!.workspace_id, hook!.workflow_id)!;
    if (!wf.active) fail(409, 'Схема выключена. Включите её переключателем «Активна» в редакторе');
    const node = wf.nodes.find(n => n.id === hook!.node_id)!;
    const { cookie: _c, ...headers } = req.headers as Record<string, any>;
    const body = req.body ?? {};
    const items: Item[] = [{ json: { method: req.method, query: req.query, headers, body } }];
    const promise = runFor(hook!.workspace_id, wf, node.id, items, 'webhook');
    if (node.params.responseMode === 'lastNode') {
      const timeout = new Promise<'timeout'>(r => setTimeout(() => r('timeout'), 25_000));
      const ex = await Promise.race([promise, timeout]);
      if (ex === 'timeout') return res.status(202).json({ ok: true, status: 'running' });
      if (ex.status === 'error') return res.status(500).json({ ok: false, error: ex.error });
      return res.json(ex.response ?? { ok: true });
    }
    promise.catch(() => {});
    res.json({ ok: true, message: 'Запрос принят' });
  }));

  const formPage = (title: string, inner: string) => `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#eef1ec;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#17201b}
main{width:min(460px,92vw);background:#fff;border:1px solid #d5dbd2;border-radius:14px;padding:28px}h1{font-size:22px;margin:0 0 18px}label{display:block;font-weight:600;font-size:14px;margin:14px 0 6px}
input,textarea{width:100%;font:inherit;padding:10px 12px;border:1px solid #b9c2b6;border-radius:8px;background:#fbfcfa}input:focus,textarea:focus{outline:2px solid #0f6b5b;outline-offset:1px}
button{margin-top:20px;width:100%;font:inherit;font-weight:600;padding:12px;border:0;border-radius:8px;background:#0f6b5b;color:#fff;cursor:pointer}button:hover{background:#0b574a}p{color:#4b5a50}</style></head><body><main>${inner}</main></body></html>`;

  app.get('/form/:id', ah((req, res) => {
    const hook = store.hook(String(req.params.id));
    if (!hook || hook.kind !== 'form') return res.status(404).send(formPage('Не найдено', '<h1>Форма не найдена</h1><p>Проверьте ссылку.</p>'));
    const wf = store.getWorkflow(hook.workspace_id, hook.workflow_id)!;
    if (!wf.active) return res.status(409).send(formPage('Форма закрыта', '<h1>Форма сейчас не принимает ответы</h1>'));
    const node = wf.nodes.find(n => n.id === hook.node_id)!;
    const fields = ((node.params.fields as any[]) || []).map(f => {
      const common = `name="${esc(f.key)}" ${f.required ? 'required' : ''} maxlength="2000"`;
      const input = f.type === 'textarea' ? `<textarea ${common} rows="4"></textarea>` : `<input ${common} type="${f.type === 'number' ? 'number' : f.type === 'email' ? 'email' : 'text'}">`;
      return `<label>${esc(f.label)}${f.required ? ' *' : ''}</label>${input}`;
    }).join('');
    res.send(formPage(String(node.params.title || 'Форма'), `<h1>${esc(node.params.title || 'Форма')}</h1><form method="post">${fields}<button type="submit">Отправить</button></form>`));
  }));

  app.post('/form/:id', ah(async (req, res) => {
    const id = String(req.params.id);
    if (!limits.hookIp.take(req.ip || 'x') || !limits.hook.take(id)) return res.status(429).send(formPage('Много запросов', '<h1>Слишком много запросов</h1><p>Попробуйте через минуту.</p>'));
    const hook = store.hook(id);
    if (!hook || hook.kind !== 'form') return res.status(404).send(formPage('Не найдено', '<h1>Форма не найдена</h1>'));
    const wf = store.getWorkflow(hook.workspace_id, hook.workflow_id)!;
    if (!wf.active) return res.status(409).send(formPage('Форма закрыта', '<h1>Форма сейчас не принимает ответы</h1>'));
    const node = wf.nodes.find(n => n.id === hook.node_id)!;
    const data: Record<string, string> = {};
    for (const f of (node.params.fields as any[]) || []) {
      const v = String((req.body || {})[f.key] ?? '').slice(0, 2000);
      if (f.required && !v.trim()) return res.status(400).send(formPage('Заполните форму', `<h1>Заполните поле «${esc(f.label)}»</h1><p>Вернитесь назад и попробуйте снова.</p>`));
      data[f.key] = v;
    }
    runFor(hook.workspace_id, wf, node.id, [{ json: data }], 'форма').catch(() => {});
    res.send(formPage('Готово', '<h1>Спасибо!</h1><p>Ваш ответ отправлен.</p>'));
  }));

  // ───── интерфейс (собранный клиент) ─────
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Не найдено')));
  if (cfg.staticDir && fs.existsSync(path.join(cfg.staticDir, 'index.html'))) {
    const dir = cfg.staticDir;
    app.use(express.static(dir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|hook\/|form\/|ws).*/, (_req, res) => res.sendFile(path.join(dir, 'index.html')));
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Слишком большой запрос' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Некорректный JSON в запросе' });
    console.error('[error]', err?.message || err);
    res.status(500).json({ error: err?.message ? String(err.message).slice(0, 300) : 'Внутренняя ошибка сервера' });
  });

  const server = http.createServer(app);
  rt.attach(server, req => wsFromReq(req));

  let purgeTimer: NodeJS.Timeout | undefined;
  return {
    app, server, store, rt, scheduler,
    start(port = cfg.port): Promise<number> {
      return new Promise(resolve => {
        server.listen(port, () => {
          scheduler.start();
          const purge = () => { const n = store.purgeInactive(60); if (n) console.log(`[cleanup] удалено неактивных workspace: ${n}`); };
          purge();
          purgeTimer = setInterval(purge, 86_400_000);
          purgeTimer.unref();
          resolve((server.address() as any).port);
        });
      });
    },
    async stop() {
      scheduler.stop();
      if (purgeTimer) clearInterval(purgeTimer);
      rt.close();
      await new Promise<void>(r => server.close(() => r()));
      server.closeAllConnections?.();
      store.close();
    }
  };
}
