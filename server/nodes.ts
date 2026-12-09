import { OPERATORS } from '../shared/catalog';
import type { FlowNode, Item } from '../shared/types';
import { getPath, resolveTemplate, setPath, type Scope } from './expressions';

export interface Deps {
  fetchSafe: (url: string, o: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
  runCode: (code: string, items: any[]) => Promise<{ result: any; logs: string[] }>;
  callAi: (messages: { role: 'system' | 'user' | 'assistant'; content: string }[], o?: { json?: boolean }) => Promise<string>;
  telegramToken?: string;
  telegramApi: string;
  maxWaitSec: number;
}

export interface RunArgs {
  node: FlowNode;
  params: Record<string, any>;
  inputs: Item[][];
  deps: Deps;
  scopeFor: (item: Item, index: number) => Scope;
  triggerItems: Item[];
  logs: string[];
}

export type Runtime = (a: RunArgs) => Promise<Record<string, Item[]>>;

const MAIN = (items: Item[]) => ({ main: items });
const rs = (a: RunArgs, v: any, item: Item, i: number) => resolveTemplate(v, a.scopeFor(item, i));
const clone = <T,>(v: T): T => (v === undefined ? v : structuredClone(v));
const text = (v: any) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export function compare(op: string, left: any, right: any): boolean {
  const num = (v: any) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  switch (op) {
    case 'eq': {
      const ln = num(left), rn = num(right);
      if (!Number.isNaN(ln) && !Number.isNaN(rn) && (typeof left === 'number' || typeof right === 'number')) return ln === rn;
      return text(left) === text(right);
    }
    case 'neq': return !compare('eq', left, right);
    case 'contains': return Array.isArray(left) ? left.map(text).includes(text(right)) : text(left).includes(text(right));
    case 'notContains': return !compare('contains', left, right);
    case 'startsWith': return text(left).startsWith(text(right));
    case 'endsWith': return text(left).endsWith(text(right));
    case 'gt': return num(left) > num(right);
    case 'gte': return num(left) >= num(right);
    case 'lt': return num(left) < num(right);
    case 'lte': return num(left) <= num(right);
    case 'empty': return left === undefined || left === null || left === '' || (Array.isArray(left) && left.length === 0);
    case 'notEmpty': return !compare('empty', left, right);
  }
  throw new Error(`Неизвестное условие «${op}»`);
}

function evalConditions(a: RunArgs, cond: any, item: Item, i: number): boolean {
  const rules: any[] = cond?.rules || [];
  if (!rules.length) throw new Error('Не заданы условия');
  const results = rules.map(r => {
    if (!OPERATORS.some(o => o.value === r.op)) throw new Error(`Неизвестное условие «${r.op}»`);
    return compare(r.op, rs(a, r.left, item, i), rs(a, r.right, item, i));
  });
  return cond.combinator === 'or' ? results.some(Boolean) : results.every(Boolean);
}

const need = (v: any, label: string, node: FlowNode) => {
  if (v === undefined || v === null || String(v).trim() === '') throw new Error(`Не заполнено поле «${label}» в ноде «${node.name}»`);
};

export const runtimes: Record<string, Runtime> = {
  async manual(a) {
    if (a.triggerItems.length) return MAIN(a.triggerItems);
    let obj: any = {};
    const s = String(a.params.sample ?? '').trim();
    if (s) { try { obj = JSON.parse(s); } catch { throw new Error('Стартовые данные — некорректный JSON'); } }
    return MAIN([{ json: obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : { value: obj } }]);
  },
  async webhook(a) { return MAIN(a.triggerItems); },
  async form(a) { return MAIN(a.triggerItems); },
  async schedule(a) {
    if (a.triggerItems.length) return MAIN(a.triggerItems);
    const d = new Date();
    return MAIN([{ json: { timestamp: d.toISOString(), date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 19) } }]);
  },

  async if(a) {
    const t: Item[] = [], f: Item[] = [];
    a.inputs[0].forEach((it, i) => (evalConditions(a, a.params.conditions, it, i) ? t : f).push(it));
    return { true: t, false: f };
  },
  async switch(a) {
    const cases: string[] = a.params.cases || [];
    const out: Record<string, Item[]> = { fallback: [] };
    cases.forEach((_c, i) => (out[`case-${i}`] = []));
    a.inputs[0].forEach((it, i) => {
      const v = text(rs(a, a.params.value, it, i));
      const idx = cases.findIndex(c => text(rs(a, c, it, i)) === v);
      out[idx >= 0 ? `case-${idx}` : 'fallback'].push(it);
    });
    return out;
  },
  async filter(a) {
    return MAIN(a.inputs[0].filter((it, i) => evalConditions(a, a.params.conditions, it, i)));
  },
  async merge(a) {
    const [x, y] = a.inputs;
    if (a.params.mode === 'combine') {
      const n = Math.max(x.length, y.length);
      return MAIN(Array.from({ length: n }, (_, i) => ({ json: { ...(x[i]?.json || {}), ...(y[i]?.json || {}) } })));
    }
    return MAIN([...x, ...y]);
  },
  async wait(a) {
    const s = Number(a.params.seconds);
    if (!Number.isFinite(s) || s < 0) throw new Error('Пауза: укажите число секунд');
    if (s > a.deps.maxWaitSec) throw new Error(`Пауза не может быть больше ${a.deps.maxWaitSec} с`);
    await new Promise(r => setTimeout(r, s * 1000));
    return MAIN(a.inputs[0]);
  },

  async set(a) {
    const rows: { key: string; value: string }[] = (a.params.assignments || []).filter((r: any) => String(r.key).trim());
    return MAIN(a.inputs[0].map((it, i) => {
      const json = a.params.keepOther === false ? {} : clone(it.json);
      for (const r of rows) setPath(json, r.key.trim(), rs(a, r.value, it, i));
      return { json };
    }));
  },
  async code(a) {
    need(a.params.code, 'Код', a.node);
    const { result, logs } = await a.deps.runCode(String(a.params.code), a.inputs[0].map(i => i.json));
    logs.forEach(l => a.logs.push(l));
    const arr = Array.isArray(result) ? result : result === null ? [] : [result];
    return MAIN(arr.map((r: any) => {
      if (r && typeof r === 'object' && !Array.isArray(r)) return { json: r.json && typeof r.json === 'object' && Object.keys(r).length === 1 ? r.json : r };
      return { json: { value: r } };
    }));
  },
  async split(a) {
    need(a.params.field, 'Поле со списком', a.node);
    const out: Item[] = [];
    for (const it of a.inputs[0]) {
      const v = getPath(it.json, String(a.params.field).replace(/^\{\{\s*\$json\.?|\s*\}\}$/g, ''));
      if (v === undefined || v === null) throw new Error(`Поле «${a.params.field}» не найдено в данных`);
      if (!Array.isArray(v)) throw new Error(`Поле «${a.params.field}» — не список`);
      for (const el of v) out.push({ json: el && typeof el === 'object' && !Array.isArray(el) ? el : { value: el } });
    }
    return MAIN(out);
  },
  async aggregate(a) {
    need(a.params.field, 'Название поля', a.node);
    return MAIN([{ json: { [String(a.params.field)]: a.inputs[0].map(i => i.json) } }]);
  },

  async http(a) {
    need(a.params.url, 'Адрес (URL)', a.node);
    if (a.inputs[0].length > 50) throw new Error('За один запуск ноды можно отправить не больше 50 запросов');
    const out: Item[] = [];
    for (let i = 0; i < a.inputs[0].length; i++) {
      const it = a.inputs[0][i];
      const url = new URL(String(rs(a, a.params.url, it, i)));
      for (const q of a.params.query || []) if (String(q.key).trim()) url.searchParams.set(q.key, text(rs(a, q.value, it, i)));
      const headers: Record<string, string> = {};
      for (const h of a.params.headers || []) if (String(h.key).trim()) headers[h.key] = text(rs(a, h.value, it, i));
      let body: string | undefined;
      if (a.params.bodyMode === 'json' || a.params.bodyMode === 'text') {
        body = text(rs(a, a.params.body, it, i));
        if (a.params.bodyMode === 'json') {
          try { JSON.parse(body); } catch { throw new Error('Тело запроса — некорректный JSON (проверьте кавычки и запятые)'); }
          headers['content-type'] ??= 'application/json';
        }
      }
      const timeoutMs = Math.min(60, Math.max(1, Number(a.params.timeoutSec) || 15)) * 1000;
      const res = await a.deps.fetchSafe(url.toString(), { method: a.params.method || 'GET', headers, body, timeoutMs });
      let data: any = res.body;
      if ((res.headers['content-type'] || '').includes('json') || /^\s*[\[{]/.test(res.body)) { try { data = JSON.parse(res.body); } catch { /* остаётся текстом */ } }
      if (res.status >= 400) throw new Error(`Сервер ответил ошибкой ${res.status}: ${text(data).slice(0, 200)}`);
      out.push({ json: { status: res.status, data } });
    }
    return MAIN(out);
  },
  async telegram(a) {
    if (!a.deps.telegramToken) throw new Error('Не задан токен Telegram-бота. Откройте «Настройки» и вставьте токен от @BotFather');
    need(a.params.chatId, 'ID чата', a.node);
    const out: Item[] = [];
    for (let i = 0; i < a.inputs[0].length; i++) {
      const it = a.inputs[0][i];
      const body: any = { chat_id: text(rs(a, a.params.chatId, it, i)), text: text(rs(a, a.params.text, it, i)) };
      if (!body.text.trim()) throw new Error('Текст сообщения пуст');
      if (a.params.parseMode === 'HTML') body.parse_mode = 'HTML';
      const res = await a.deps.fetchSafe(`${a.deps.telegramApi}/bot${a.deps.telegramToken}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      });
      let data: any = {};
      try { data = JSON.parse(res.body); } catch { /* */ }
      if (!data.ok) throw new Error(`Telegram: ${data.description || 'ошибка ' + res.status}`);
      out.push({ json: { ...it.json, telegram: { ok: true, messageId: data.result?.message_id } } });
    }
    return MAIN(out);
  },
  async ai(a) {
    need(a.params.prompt, 'Запрос к ИИ', a.node);
    if (a.inputs[0].length > 20) throw new Error('За один запуск ИИ-ноды можно обработать не больше 20 элементов');
    const out: Item[] = [];
    for (let i = 0; i < a.inputs[0].length; i++) {
      const it = a.inputs[0][i];
      const messages: any[] = [];
      const sys = text(rs(a, a.params.system, it, i)).trim();
      if (sys) messages.push({ role: 'system', content: sys });
      messages.push({ role: 'user', content: text(rs(a, a.params.prompt, it, i)) });
      const reply = await a.deps.callAi(messages, { json: Boolean(a.params.asJson) });
      if (a.params.asJson) {
        let parsed: any;
        try { parsed = JSON.parse(reply.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { throw new Error('ИИ вернул не JSON. Попробуйте уточнить запрос'); }
        out.push({ json: { ...it.json, ...(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { result: parsed }) } });
      } else out.push({ json: { ...it.json, text: reply } });
    }
    return MAIN(out);
  }
};
