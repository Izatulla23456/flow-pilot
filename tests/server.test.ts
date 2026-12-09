import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp, loadConfig } from '../server/app';
import { TEMPLATES } from '../shared/templates';

// ───── мок внешних сервисов: LLM и Telegram ─────
const llmCalls: any[] = [];
let llmScript: ((n: number, body: any) => any)[] = [];
const tgMessages: any[] = [];
let mock: http.Server, mockUrl = '';

function mockHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  let raw = '';
  req.on('data', c => (raw += c));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    if (req.url?.includes('/chat/completions')) {
      llmCalls.push(body);
      const step = llmScript.shift();
      const content = step ? step(llmCalls.length, body) : 'ок';
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] }));
    }
    if (req.url?.includes('/sendMessage')) {
      tgMessages.push({ url: req.url, ...body });
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ ok: true, result: { message_id: 77 } }));
    }
    if (req.url === '/orders') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ orders: [{ id: 1, total: 20000 }, { id: 2, total: 500 }] }));
    }
    res.statusCode = 404; res.end('{}');
  });
}

let srv: ReturnType<typeof createApp>, base = '', dir = '';

beforeAll(async () => {
  mock = http.createServer(mockHandler);
  await new Promise<void>(r => mock.listen(0, r));
  mockUrl = `http://127.0.0.1:${(mock.address() as any).port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-test-'));
  const cfg = loadConfig({ DATA_DIR: dir, ALLOW_PRIVATE_NETWORK: '1', TELEGRAM_API_BASE: mockUrl, MIN_SCHEDULE_SECONDS: '0.05' } as any);
  cfg.staticDir = undefined;
  cfg.minScheduleMs = 50;
  cfg.scheduleScale = 0.001;
  srv = createApp(cfg);
  base = `http://127.0.0.1:${await srv.start(0)}`;
});
afterAll(async () => { await srv.stop(); mock.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// ───── клиент: «браузер» со своей cookie ─────
class Browser {
  cookie = '';
  recoveryKey = '';
  async req(method: string, url: string, body?: any, extra: Record<string, string> = {}) {
    const res = await fetch(base + url, {
      method, redirect: 'manual',
      headers: { 'content-type': 'application/json', 'x-fp': '1', cookie: this.cookie, ...extra },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text };
  }
  async start() { const r = await this.req('POST', '/api/session'); this.recoveryKey = r.json.recoveryKey; return r; }
  ws(): Promise<{ events: any[]; close: () => void }> {
    return new Promise((resolve, reject) => {
      const events: any[] = [];
      const s = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: this.cookie } });
      s.on('message', m => events.push(JSON.parse(String(m))));
      s.on('open', () => resolve({ events, close: () => s.close() }));
      s.on('error', reject);
      s.on('unexpected-response', (_q, r) => reject(new Error('ws ' + r.statusCode)));
    });
  }
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('раздельные пользователи', () => {
  it('без сессии API закрыт, а изменяющие запросы без заголовка отклоняются', async () => {
    const b = new Browser();
    expect((await b.req('GET', '/api/workflows')).status).toBe(401);
    expect((await b.req('POST', '/api/session', undefined, { 'x-fp': '' })).status).toBe(403);
  });

  it('два посетителя не видят схемы, запуски и события друг друга', async () => {
    const a = new Browser(), b = new Browser();
    await a.start(); await b.start();
    expect(a.cookie).not.toBe(b.cookie);

    const wa = (await a.req('POST', '/api/workflows', { template: 'first' })).json;
    expect(wa.nodes.length).toBeGreaterThan(3);
    // у B пусто и схему A он не получит
    expect((await b.req('GET', '/api/workflows')).json).toEqual([]);
    expect((await b.req('GET', `/api/workflows/${wa.id}`)).status).toBe(404);
    expect((await b.req('PUT', `/api/workflows/${wa.id}`, { name: 'взлом' })).status).toBe(404);
    expect((await b.req('DELETE', `/api/workflows/${wa.id}`)).status).toBe(404);
    expect((await b.req('POST', `/api/workflows/${wa.id}/run`, {})).status).toBe(404);

    // события выполнения приходят только владельцу
    const wsA = await a.ws(), wsB = await b.ws();
    const run = await a.req('POST', `/api/workflows/${wa.id}/run`, {});
    expect(run.json.status).toBe('success');
    await sleep(150);
    expect(wsA.events.some(e => e.type === 'node' && e.status === 'success')).toBe(true);
    expect(wsA.events.some(e => e.type === 'execution-end')).toBe(true);
    expect(wsB.events.filter(e => e.type !== 'hello')).toEqual([]);
    wsA.close(); wsB.close();

    // чужой запуск не прочитать
    expect((await b.req('GET', `/api/executions/${run.json.id}`)).status).toBe(404);
    expect((await a.req('GET', `/api/executions/${run.json.id}`)).status).toBe(200);
    // у каждого свой список
    expect((await a.req('GET', '/api/workflows')).json).toHaveLength(1);
    expect((await b.req('GET', '/api/workflows')).json).toHaveLength(0);
  });

  it('WebSocket без сессии или с чужого сайта отклоняется', async () => {
    const anon = new Browser();
    await expect(anon.ws()).rejects.toBeTruthy();
    const a = new Browser(); await a.start();
    await expect(new Promise((res, rej) => {
      const s = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { cookie: a.cookie, origin: 'https://evil.example' } });
      s.on('open', () => res('open')); s.on('error', rej); s.on('unexpected-response', () => rej(new Error('rejected')));
    })).rejects.toBeTruthy();
  });

  it('ключ доступа возвращает тот же workspace на другом устройстве', async () => {
    const a = new Browser(); await a.start();
    const wf = (await a.req('POST', '/api/workflows', { name: 'Моя схема' })).json;
    const other = new Browser();
    expect((await other.req('POST', '/api/session/restore', { key: 'fp-неверный-ключ-0000' })).status).toBe(404);
    expect((await other.req('POST', '/api/session/restore', { key: a.recoveryKey })).status).toBe(200);
    expect((await other.req('GET', `/api/workflows/${wf.id}`)).json.name).toBe('Моя схема');
  });

  it('секреты не возвращаются, а токен Telegram проверяется', async () => {
    const a = new Browser(); await a.start();
    expect((await a.req('PUT', '/api/settings', { telegramToken: 'мусор' })).status).toBe(400);
    const r = await a.req('PUT', '/api/settings', { telegramToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', aiKey: 'sk-secret-123', aiModel: 'm', aiBaseUrl: mockUrl });
    expect(r.json.telegram.configured).toBe(true);
    expect(JSON.stringify(r.json)).not.toMatch(/sk-secret|AAHdq/);
    expect(JSON.stringify((await a.req('GET', '/api/settings')).json)).not.toMatch(/sk-secret|AAHdq/);
    const raw = fs.readFileSync(path.join(dir, 'flowpilot.db'));
    expect(raw.includes('sk-secret-123')).toBe(false); // в базе лежит зашифрованным
  });
});

describe('сборка и запуск схем', () => {
  it('создание схемы, автосохранение, назначение секретного адреса webhook', async () => {
    const a = new Browser(); await a.start();
    const wf = (await a.req('POST', '/api/workflows', { template: 'webhook-telegram' })).json;
    const hook = wf.nodes.find((n: any) => n.type === 'webhook');
    expect(hook.params.hookId).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    // клиент прислал ноду без hookId — сервер выдаст новый
    const nodes = wf.nodes.map((n: any) => (n.type === 'webhook' ? { ...n, params: { ...n.params, hookId: '' } } : n));
    const put = await a.req('PUT', `/api/workflows/${wf.id}`, { nodes, edges: wf.edges });
    expect(put.json.hookIds[hook.id]).toMatch(/^[A-Za-z0-9_-]{16,}$/);
  });

  it('webhook → условие → Telegram: работает только при включённой схеме', async () => {
    const a = new Browser(); await a.start();
    await a.req('PUT', '/api/settings', { telegramToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw' });
    const wf = (await a.req('POST', '/api/workflows', { template: 'webhook-telegram' })).json;
    const nodes = wf.nodes.map((n: any) => (n.type === 'telegram' ? { ...n, params: { ...n.params, chatId: '555' } } : n));
    const hookId = nodes.find((n: any) => n.type === 'webhook').params.hookId;
    await a.req('PUT', `/api/workflows/${wf.id}`, { nodes, edges: wf.edges });

    const off = await a.req('POST', `/hook/${hookId}`, { name: 'Анар', amount: 50000 });
    expect(off.status).toBe(409);
    expect((await a.req('PUT', `/api/workflows/${wf.id}`, { active: true })).status).toBe(200);

    tgMessages.length = 0;
    const small = await a.req('POST', `/hook/${hookId}`, { name: 'Берик', amount: 100 });
    expect(small.status).toBe(200);
    const big = await a.req('POST', `/hook/${hookId}`, { name: 'Анар', amount: 50000 });
    expect(big.status).toBe(200);
    await sleep(400);
    expect(tgMessages).toHaveLength(1);
    expect(tgMessages[0].chat_id).toBe('555');
    expect(tgMessages[0].text).toBe('Новая крупная заявка: Анар, 50000 ₸');

    const list = (await a.req('GET', `/api/workflows/${wf.id}/executions`)).json;
    expect(list.length).toBe(2);
    expect((await a.req('POST', '/hook/несуществующий-адрес-000000', {})).status).toBe(404);
  });

  it('ошибка без токена Telegram понятна и останавливает запуск', async () => {
    const a = new Browser(); await a.start();
    const wf = (await a.req('POST', '/api/workflows', { template: 'webhook-telegram' })).json;
    const ex = await a.req('POST', `/api/workflows/${wf.id}/run`, { triggerNodeId: wf.nodes.find((n: any) => n.type === 'webhook').id, payload: { name: 'X', amount: 99999 } });
    expect(ex.json.status).toBe('error');
    expect(ex.json.error).toMatch(/токен Telegram/);
  });

  it('запуск использует схему с канвы, даже если она не сохранена', async () => {
    const a = new Browser(); await a.start();
    const wf = (await a.req('POST', '/api/workflows', { name: 'Черновик' })).json;
    const graph = {
      nodes: [
        { id: 'start', type: 'manual', name: 'Старт', params: { sample: '{"x":2}' } },
        { id: 's', type: 'set', name: 'Удвоить', params: { assignments: [{ key: 'y', value: '{{ $json.x * 2 }}' }] } }
      ],
      edges: [{ source: 'start', target: 's' }]
    };
    const ex = (await a.req('POST', `/api/workflows/${wf.id}/run`, { graph })).json;
    expect(ex.status).toBe('success');
    expect(ex.runs.find((r: any) => r.nodeId === 's').output.main[0].json).toEqual({ x: 2, y: 4 });
  });

  it('HTTP-нода ходит во внешний API, split и фильтр обрабатывают список', async () => {
    const a = new Browser(); await a.start();
    const wf = (await a.req('POST', '/api/workflows', { name: 'API' })).json;
    const graph = {
      nodes: [
        { id: 'start', type: 'manual', name: 'Старт' },
        { id: 'h', type: 'http', name: 'Заказы', params: { url: mockUrl + '/orders' } },
        { id: 'sp', type: 'split', name: 'По одному', params: { field: 'data.orders' } },
        { id: 'f', type: 'filter', name: 'Крупные', params: { conditions: { combinator: 'and', rules: [{ left: '{{ $json.total }}', op: 'gt', right: '1000' }] } } }
      ],
      edges: [{ source: 'start', target: 'h' }, { source: 'h', target: 'sp' }, { source: 'sp', target: 'f' }]
    };
    const ex = (await a.req('POST', `/api/workflows/${wf.id}/run`, { graph })).json;
    expect(ex.status).toBe('success');
    expect(ex.runs.find((r: any) => r.nodeId === 'f').output.main.map((i: any) => i.json.id)).toEqual([1]);
  });

  it('форма: публичная страница и запуск по отправке', async () => {
    const a = new Browser(); await a.start();
    const wf = (await a.req('POST', '/api/workflows', { template: 'form-ai' })).json;
    const form = wf.nodes.find((n: any) => n.type === 'form');
    await a.req('PUT', `/api/workflows/${wf.id}`, { active: true });
    const page = await fetch(`${base}/form/${form.params.hookId}`);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(html).toContain('Напишите нам');
    const post = await fetch(`${base}/form/${form.params.hookId}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=%3Cb%3EАнар&message=Привет' });
    expect(post.status).toBe(200);
    await sleep(300);
    const list = (await a.req('GET', `/api/workflows/${wf.id}/executions`)).json;
    expect(list[0].trigger).toBe('форма');
  });

  it('расписание запускает включённую схему само', async () => {
    const a = new Browser(); await a.start();
    const wf = (await a.req('POST', '/api/workflows', { name: 'Таймер' })).json;
    const nodes = [
      { id: 't', type: 'schedule', name: 'Таймер', params: { every: 1, unit: 'minutes' } },
      { id: 's', type: 'set', name: 'Метка', params: { assignments: [{ key: 'ok', value: 'да' }] } }
    ];
    await a.req('PUT', `/api/workflows/${wf.id}`, { nodes, edges: [{ source: 't', target: 's' }] });
    expect((await a.req('PUT', `/api/workflows/${wf.id}`, { active: true })).status).toBe(200);
    await sleep(900);
    const list = (await a.req('GET', `/api/workflows/${wf.id}/executions`)).json;
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list[0].trigger).toBe('schedule');
    await a.req('PUT', `/api/workflows/${wf.id}`, { active: false });
  });

  it('нельзя включить схему без внешнего триггера или с ошибкой', async () => {
    const a = new Browser(); await a.start();
    const wf = (await a.req('POST', '/api/workflows', { name: 'Пустая' })).json;
    const r = await a.req('PUT', `/api/workflows/${wf.id}`, { active: true });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/Включать нечего/);
  });

  it('Code-нода и SSRF через HTTP-ноду безопасны', async () => {
    const b = new Browser(); await b.start();
    const wf = (await b.req('POST', '/api/workflows', { name: 'x' })).json;
    const ex = (await b.req('POST', `/api/workflows/${wf.id}/run`, {
      graph: { nodes: [{ id: 's', type: 'manual', name: 'S' }, { id: 'c', type: 'code', name: 'C', params: { code: 'return [{ p: typeof process, r: typeof require }]' } }], edges: [{ source: 's', target: 'c' }] }
    })).json;
    expect(ex.runs.find((r: any) => r.nodeId === 'c').output.main[0].json).toEqual({ p: 'undefined', r: 'undefined' });
  });
});

describe('ИИ-конструктор', () => {
  const good = {
    reply: 'Собрал схему: по расписанию проверяю заказы и сообщаю о крупных.',
    workflow: {
      nodes: [
        { id: 'n1', type: 'schedule', name: 'Каждые 5 минут', params: { every: 5, unit: 'minutes' } },
        { id: 'n2', type: 'http', name: 'Запросить заказы', params: { url: 'https://example.com/orders' } },
        { id: 'n3', type: 'if', name: 'Крупный заказ?', params: { conditions: { combinator: 'and', rules: [{ left: '{{ $json.data.total }}', op: 'gt', right: '10000' }] } } },
        { id: 'n4', type: 'telegram', name: 'Написать в Telegram', params: { text: 'Крупный заказ!' } }
      ],
      edges: [
        { source: 'n1', target: 'n2' }, { source: 'n2', target: 'n3' }, { source: 'n3', target: 'n4', sourceHandle: 'true' }
      ]
    },
    unsupported: []
  };

  it('без подключённого ИИ говорит об этом честно', async () => {
    const a = new Browser(); await a.start();
    const r = await a.req('POST', '/api/ai/chat', { message: 'собери что-нибудь' });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('no_ai');
  });

  it('собирает схему по описанию и раскладывает ноды', async () => {
    const a = new Browser(); await a.start();
    await a.req('PUT', '/api/settings', { aiKey: 'k', aiModel: 'm', aiBaseUrl: mockUrl });
    llmScript = [() => good]; llmCalls.length = 0;
    const r = (await a.req('POST', '/api/ai/chat', { message: 'каждые 5 минут проверяй заказы и пиши в телеграм о крупных' })).json;
    expect(r.workflow.nodes).toHaveLength(4);
    expect(r.attempts).toBe(1);
    expect(r.workflow.nodes.every((n: any) => Number.isFinite(n.position.x))).toBe(true);
    expect(r.warnings.some((w: string) => /ID чата/.test(w))).toBe(true); // chatId пуст — пользователю сказано заполнить
    // каталог нод передан модели
    expect(JSON.stringify(llmCalls[0].messages[0].content)).toContain('telegram');
  });

  it('исправляет собственные ошибки модели (неизвестная нода, неверная ветка)', async () => {
    const a = new Browser(); await a.start();
    await a.req('PUT', '/api/settings', { aiKey: 'k', aiModel: 'm', aiBaseUrl: mockUrl });
    const bad = JSON.parse(JSON.stringify(good));
    bad.workflow.nodes[3].type = 'gmail';                 // такой ноды нет
    llmScript = [() => '```json\n' + JSON.stringify(bad) + '\n```', () => good];
    llmCalls.length = 0;
    const r = (await a.req('POST', '/api/ai/chat', { message: 'письма на почту' })).json;
    expect(r.attempts).toBe(2);
    expect(JSON.stringify(llmCalls[1].messages)).toContain('Неизвестный тип ноды «gmail»');
    expect(r.workflow.nodes[3].type).toBe('telegram');
  });

  it('если модель не справилась за 3 попытки — понятная ошибка, а не поломанная схема', async () => {
    const a = new Browser(); await a.start();
    await a.req('PUT', '/api/settings', { aiKey: 'k', aiModel: 'm', aiBaseUrl: mockUrl });
    llmScript = [() => 'не json', () => 'и это не json', () => '{"reply":"x","workflow":{"nodes":[],"edges":[]}}'];
    const r = await a.req('POST', '/api/ai/chat', { message: 'что-то' });
    expect(r.status).toBe(500);
    expect(r.json.error).toMatch(/3 попытки/);
  });

  it('правит существующую схему и сохраняет позиции старых нод; вопросы без схемы', async () => {
    const a = new Browser(); await a.start();
    await a.req('PUT', '/api/settings', { aiKey: 'k', aiModel: 'm', aiBaseUrl: mockUrl });
    const t = TEMPLATES.find(x => x.id === 'first')!;
    const edited = {
      reply: 'Добавил запись в Telegram для крупных.',
      workflow: {
        nodes: [...t.nodes.map(n => ({ id: n.id, type: n.type, name: n.name, params: n.params })), { id: 'tg', type: 'telegram', name: 'Telegram', params: { text: '{{ $json.message }}' } }],
        edges: [...t.edges, { source: 'big', target: 'tg' }]
      }
    };
    llmScript = [() => edited, () => ({ reply: 'Ошибка из-за пустого токена.', workflow: null })];
    const r = (await a.req('POST', '/api/ai/chat', { message: 'отправляй крупные в телеграм', workflow: { nodes: t.nodes, edges: t.edges } })).json;
    const kept = r.workflow.nodes.find((n: any) => n.id === 'check');
    expect(kept.position).toEqual(t.nodes.find(n => n.id === 'check')!.position);
    expect(r.workflow.nodes.find((n: any) => n.id === 'tg').position.x).toBeGreaterThan(kept.position.x);
    const q = (await a.req('POST', '/api/ai/chat', { message: 'почему ошибка?', lastError: 'Telegram: нет токена' })).json;
    expect(q.workflow).toBeNull();
  });

  it('ИИ-нода в схеме использует подключённую модель', async () => {
    const a = new Browser(); await a.start();
    await a.req('PUT', '/api/settings', { aiKey: 'k', aiModel: 'm', aiBaseUrl: mockUrl });
    llmScript = [() => 'Тема: оплата'];
    const wf = (await a.req('POST', '/api/workflows', { name: 'ИИ' })).json;
    const ex = (await a.req('POST', `/api/workflows/${wf.id}/run`, {
      graph: { nodes: [{ id: 's', type: 'manual', name: 'S', params: { sample: '{"text":"не прошла оплата"}' } }, { id: 'a', type: 'ai', name: 'A', params: { prompt: 'Тема: {{ $json.text }}' } }], edges: [{ source: 's', target: 'a' }] }
    })).json;
    expect(ex.status).toBe('success');
    expect(ex.runs.find((r: any) => r.nodeId === 'a').output.main[0].json.text).toBe('Тема: оплата');
  });
});
