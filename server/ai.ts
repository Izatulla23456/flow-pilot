// ИИ-конструктор: собирает и правит схемы по описанию словами.
// Модель не обязана быть идеальной: каждый ответ проверяется по каталогу нод,
// а найденные ошибки возвращаются модели на исправление (до 3 попыток).
import { catalogForAi, NODE_DEFS } from '../shared/catalog';
import type { FlowEdge, FlowNode } from '../shared/types';
import { autoLayout, normalizeGraph, validateGraph } from '../shared/validate';
import { fetchSafe } from './net';

export interface AiConfig { apiKey: string; baseUrl: string; model: string }
export type Msg = { role: 'system' | 'user' | 'assistant'; content: string };

export async function callLlm(cfg: AiConfig, messages: Msg[], o: { json?: boolean; allowPrivate?: boolean; maxTokens?: number } = {}): Promise<string> {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const maxTokens = o.maxTokens ?? 6000;
  const timeoutMs = 120_000;
  const isAnthropic = /(^|\.)anthropic\.com/.test(new URL(base).hostname);

  if (isAnthropic) {
    const root = base.replace(/\/v1$/, '');
    const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const res = await fetchSafe(`${root}/v1/messages`, {
      method: 'POST', timeoutMs, maxBytes: 4_000_000, allowPrivate: o.allowPrivate,
      headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: cfg.model, max_tokens: maxTokens, system: sys || undefined, messages: messages.filter(m => m.role !== 'system') })
    });
    const data = safeJson(res.body);
    if (res.status >= 400) throw new Error(`ИИ-сервис ответил ошибкой ${res.status}: ${data?.error?.message || res.body.slice(0, 200)}`);
    return (data?.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  }

  const call = async (withJsonFormat: boolean) => {
    const body: any = { model: cfg.model, messages, temperature: 0.2, max_tokens: maxTokens };
    if (withJsonFormat) body.response_format = { type: 'json_object' };
    return fetchSafe(`${base}/chat/completions`, {
      method: 'POST', timeoutMs, maxBytes: 4_000_000, allowPrivate: o.allowPrivate,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify(body)
    });
  };
  let res = await call(Boolean(o.json));
  if (res.status === 400 && o.json) res = await call(false); // не все провайдеры знают response_format
  const data = safeJson(res.body);
  if (res.status >= 400) throw new Error(`ИИ-сервис ответил ошибкой ${res.status}: ${data?.error?.message || res.body.slice(0, 200)}`);
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('ИИ-сервис вернул пустой ответ');
  return content;
}

function safeJson(s: string): any { try { return JSON.parse(s); } catch { return null; } }

function extractJson(text: string): any {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch { /* ищем объект внутри текста */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('нет JSON');
}

const SYSTEM = () => `Ты — ИИ-конструктор автоматизаций в сервисе FlowPilot (аналог n8n). Пользователь — новичок, пишет по-русски.
Твоя задача: по описанию собрать или изменить схему из нод, либо ответить на вопрос о схеме.

# Как работает схема
Схема — это ноды и связи слева направо, без циклов. Каждая схема начинается с ноды запуска (manual, webhook, schedule или form).
Данные идут списком элементов; каждый элемент — объект. Ноды обрабатывают элементы по одному.
Ветка, в которую не попало ни одного элемента, не выполняется.
Выражения пишутся в {{ двойных скобках }}: {{ $json.поле }} — поле текущего элемента, {{ $json.a.b }} — вложенное,
{{ $("Имя ноды").json.поле }} — данные другой ноды, {{ $now }}, {{ $today }}.
Можно использовать сравнения, арифметику (+ - * / %), тернарный оператор, ??, строковые методы (toUpperCase, includes, split, replace, slice, trim),
Math.round/floor/ceil/max/min, JSON.stringify. Нельзя: вызывать произвольные функции, создавать объекты, использовать => и new.
Условия в нодах if/filter задаются структурой, а не выражением.

# Доступные ноды (используй ТОЛЬКО их)
${catalogForAi()}

# Чего в сервисе НЕТ
Нет нод для чтения почты, Google Sheets, Excel, баз данных, SMS, WhatsApp, Slack, Discord как отдельных нод, отправки email (SMTP). 
Если задача требует этого — скажи об этом честно в поле unsupported и собери максимально близкую рабочую схему
(например, получать данные через webhook, а отправлять через ноду http в API нужного сервиса, если у него есть публичный API).
Не выдумывай типы нод и не рисуй «заглушки», которые не работают.

# Формат ответа — ТОЛЬКО один JSON-объект, без markdown и пояснений вокруг
{
  "reply": "что ты сделал или ответ на вопрос — 1–4 короткие фразы по-русски, простыми словами",
  "workflow": { "nodes": [ {"id": "n1", "type": "...", "name": "Понятное имя по-русски", "params": { ... } } ],
                "edges": [ {"source": "n1", "target": "n2", "sourceHandle": "main", "targetHandle": "in-0"} ] } или null,
  "unsupported": ["чего не удалось сделать и почему"]
}

# Правила
- Если пользователь просит создать или изменить схему — верни ПОЛНУЮ новую схему (все ноды и связи, включая неизменённые, с прежними id).
- Если вопрос или просьба объяснить/разобрать ошибку — workflow: null, ответь в reply.
- id нод — короткие латинские (n1, n2…). name — уникальные, осмысленные, по-русски (например «Сумма больше 10 000?»).
- У if/switch обязательно указывай sourceHandle (true/false, case-N/fallback). У остальных — "main". Вход — "in-0" ("in-1" только у merge).
- Заполняй все обязательные параметры разумными значениями. Секретов (токены, пароли) в параметрах не пиши.
  Если значение пользователю известно только ему (chatId в Telegram) — оставь пустым: сервис попросит его заполнить.
- Не добавляй лишних нод. Схема должна быть простой и рабочей. Не больше 15 нод.
- Для запуска «по расписанию» используй schedule; «когда пришло что-то извне» — webhook; «форма» — form; «по кнопке» — manual.`;

export interface AiChatRequest {
  message: string;
  workflow?: { nodes: FlowNode[]; edges: FlowEdge[] } | null;
  lastError?: string | null;
  history?: { role: 'user' | 'assistant'; content: string }[];
}
export interface AiChatResult {
  reply: string;
  workflow: { nodes: FlowNode[]; edges: FlowEdge[] } | null;
  warnings: string[];
  unsupported: string[];
  attempts: number;
}

const compact = (g: { nodes: FlowNode[]; edges: FlowEdge[] }) =>
  JSON.stringify({ nodes: g.nodes.map(n => ({ id: n.id, type: n.type, name: n.name, params: n.params })), edges: g.edges.map(e => ({ source: e.source, target: e.target, sourceHandle: e.sourceHandle, targetHandle: e.targetHandle })) });

export async function aiChat(cfg: AiConfig, req: AiChatRequest, o: { allowPrivate?: boolean } = {}): Promise<AiChatResult> {
  const current = req.workflow && req.workflow.nodes?.length ? req.workflow : null;
  const ctx = current
    ? `\n\n[Текущая схема пользователя]\n${compact(current)}${req.lastError ? `\n[Последняя ошибка запуска]\n${req.lastError}` : ''}`
    : '\n\n[Схема пока пустая]';
  const messages: Msg[] = [
    { role: 'system', content: SYSTEM() },
    ...(req.history || []).slice(-6).map(h => ({ role: h.role, content: String(h.content).slice(0, 2000) }) as Msg),
    { role: 'user', content: String(req.message).slice(0, 4000) + ctx }
  ];

  let lastProblem = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const raw = await callLlm(cfg, messages, { json: true, allowPrivate: o.allowPrivate });
    let parsed: any;
    try { parsed = extractJson(raw); }
    catch {
      lastProblem = 'Ответ не является JSON';
      messages.push({ role: 'assistant', content: raw.slice(0, 3000) }, { role: 'user', content: 'Это не JSON. Верни только один JSON-объект указанного формата, без текста вокруг.' });
      continue;
    }
    const reply = typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : 'Готово.';
    const unsupported: string[] = (Array.isArray(parsed.unsupported) ? parsed.unsupported : []).map(String).filter(Boolean);
    if (!parsed.workflow) return { reply, workflow: null, warnings: [], unsupported, attempts: attempt };

    const g = normalizeGraph(parsed.workflow);
    const v = validateGraph(g);
    if (v.errors.length) {
      lastProblem = v.errors.map(e => e.message).join('; ');
      messages.push(
        { role: 'assistant', content: JSON.stringify(parsed).slice(0, 8000) },
        { role: 'user', content: `В схеме есть ошибки, исправь их и верни полный JSON заново:\n${v.errors.slice(0, 8).map(e => '- ' + e.message).join('\n')}` }
      );
      continue;
    }
    // Сохраняем позиции старых нод, новые раскладываем автоматически.
    const old = new Map((current?.nodes || []).map(n => [n.id, n.position]));
    let nodes = g.nodes.map(n => (old.has(n.id) ? { ...n, position: old.get(n.id)! } : n));
    nodes = autoLayout(nodes, g.edges, Boolean(current) && nodes.some(n => old.has(n.id)));
    return { reply, workflow: { nodes, edges: g.edges }, warnings: v.warnings.map(w => w.message), unsupported, attempts: attempt };
  }
  throw new Error(`ИИ не смог собрать корректную схему за 3 попытки (${lastProblem}). Попробуйте описать задачу чуть подробнее или проще.`);
}

export const KNOWN_TYPES = NODE_DEFS.map(d => d.type);
