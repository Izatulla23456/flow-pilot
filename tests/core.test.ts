import { describe, expect, it } from 'vitest';
import { evaluate, resolveTemplate, type Scope } from '../server/expressions';
import { executeWorkflow } from '../server/engine';
import { fetchSafe, isPrivateIp } from '../server/net';
import { runCode } from '../server/sandbox';
import type { Deps } from '../server/nodes';
import { TEMPLATES } from '../shared/templates';
import { normalizeGraph, validateGraph } from '../shared/validate';

const sc = (json: any, extra: Partial<Scope> = {}): Scope => ({ json, index: 0, node: () => undefined, ...extra });

describe('выражения', () => {
  it('поля, арифметика, сравнения, тернарный оператор', () => {
    const s = sc({ a: 5, b: { c: 'Привет' }, list: [1, 2, 3] });
    expect(evaluate('$json.a * 2 + 1', s)).toBe(11);
    expect(evaluate('$json.b.c.toUpperCase()', s)).toBe('ПРИВЕТ');
    expect(evaluate('$json.a > 3 ? "много" : "мало"', s)).toBe('много');
    expect(evaluate('$json.list[1] + $json.list.length', s)).toBe(5);
    expect(evaluate('$json.нет ?? "по умолчанию"', s)).toBe('по умолчанию');
    expect(evaluate('Math.round(2.6)', s)).toBe(3);
  });
  it('шаблон: один блок сохраняет тип, несколько — строка', () => {
    const s = sc({ n: 7, name: 'Ай' });
    expect(resolveTemplate('{{ $json.n }}', s)).toBe(7);
    expect(resolveTemplate('Привет, {{ $json.name }}! №{{ $json.n }}', s)).toBe('Привет, Ай! №7');
  });
  it('$("Нода") достаёт данные другой ноды', () => {
    const s = sc({}, { node: n => (n === 'Старт' ? { json: { x: 42 } } : undefined) });
    expect(evaluate('$("Старт").json.x', s)).toBe(42);
  });
  it('блокирует доступ к constructor/prototype и произвольным вызовам', () => {
    const s = sc({ a: 'x' });
    expect(() => evaluate('$json.a.constructor', s)).toThrow();
    expect(() => evaluate('$json.constructor.constructor("return process")()', s)).toThrow();
    expect(() => evaluate('process.exit()', s)).toThrow();
    expect(() => evaluate('require("fs")', s)).toThrow();
    expect(() => evaluate('$json.a.__proto__', s)).toThrow();
    expect(evaluate('process', s)).toBeUndefined();
  });
  it('понятная ошибка в шаблоне', () => {
    expect(() => resolveTemplate('{{ $json.a + }}', sc({}))).toThrow(/Ошибка в выражении/);
  });
});

describe('защита от SSRF', () => {
  it('определяет внутренние адреса', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.16.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0'])
      expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isPrivateIp(ip), ip).toBe(false);
  });
  it('запрещает localhost, IP и метаданные облака', async () => {
    await expect(fetchSafe('http://127.0.0.1:8787/api/health')).rejects.toThrow(/внутренним/);
    await expect(fetchSafe('http://localhost:8787/')).rejects.toThrow(/внутренним/);
    await expect(fetchSafe('http://169.254.169.254/latest/meta-data')).rejects.toThrow(/внутренним/);
    await expect(fetchSafe('http://[::1]/')).rejects.toThrow(/внутренним/);
    await expect(fetchSafe('file:///etc/passwd')).rejects.toThrow();
  });
});

describe('песочница для кода', () => {
  it('выполняет код над items', async () => {
    const r = await runCode('console.log("hi"); return items.map(i => ({ ...i, d: i.a * 2 }));', [{ a: 2 }, { a: 5 }]);
    expect(r.result).toEqual([{ a: 2, d: 4 }, { a: 5, d: 10 }]);
    expect(r.logs).toEqual(['hi']);
  });
  it('не видит process, require и файлы', async () => {
    expect((await runCode('return typeof process + "," + typeof require', [])).result).toBe('undefined,undefined');
    await expect(runCode('return this.constructor.constructor("return process")()', [])).rejects.toThrow();
    await expect(runCode('return eval("1+1")', [])).rejects.toThrow();
  });
  it('останавливает бесконечный цикл', async () => {
    await expect(runCode('while(true){}', [], 2500)).rejects.toThrow(/секунд|остановлен/);
  }, 10000);
  it('не отдаёт переменные окружения сервера', async () => {
    process.env.SECRET_TEST_KEY = 'top-secret';
    const r = await runCode('return typeof process', []);
    expect(r.result).toBe('undefined');
  });
});

const deps = (over: Partial<Deps> = {}): Deps => ({
  fetchSafe: async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"items":[1,2]}' }),
  runCode, callAi: async () => 'ответ ИИ', telegramApi: 'http://x', maxWaitSec: 5, ...over
});

describe('движок и шаблоны', () => {
  it('все встроенные шаблоны проходят проверку', () => {
    for (const t of TEMPLATES) {
      const v = validateGraph({ nodes: t.nodes, edges: t.edges });
      expect(v.errors, t.id).toEqual([]);
    }
  });
  it('шаблон «первая схема» делит заказы по веткам IF', async () => {
    const t = TEMPLATES.find(x => x.id === 'first')!;
    const ex = await executeWorkflow({ id: 'w', nodes: t.nodes, edges: t.edges }, { triggerNodeId: 'start', trigger: 'test', executionId: 'e1', deps: deps() });
    expect(ex.status).toBe('success');
    const big = ex.runs.find(r => r.nodeId === 'big')!, small = ex.runs.find(r => r.nodeId === 'small')!;
    expect(big.output.main.map(i => i.json.client)).toEqual(['Айгерим', 'Мадина']);
    expect(small.output.main.map(i => i.json.client)).toEqual(['Данияр']);
    expect(big.output.main[0].json.message).toContain('⭐ Крупный заказ от Айгерим: 15000');
  });
  it('пустая ветка пропускается, ошибка ноды останавливает запуск с понятным текстом', async () => {
    const g = normalizeGraph({
      nodes: [
        { id: 'a', type: 'manual', params: { sample: '{"v":1}' } },
        { id: 'b', type: 'if', params: { conditions: { rules: [{ left: '{{ $json.v }}', op: 'gt', right: '5' }] } } },
        { id: 'c', type: 'set', name: 'Ветка да' },
        { id: 'd', type: 'code', params: { code: 'throw new Error("бум")' } }
      ],
      edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c', sourceHandle: 'true' }, { source: 'b', target: 'd', sourceHandle: 'false' }]
    });
    const ex = await executeWorkflow({ id: 'w', ...g }, { triggerNodeId: 'a', trigger: 't', executionId: 'e', deps: deps() });
    expect(ex.runs.find(r => r.nodeId === 'c')!.status).toBe('skipped');
    expect(ex.status).toBe('error');
    expect(ex.error).toMatch(/бум/);
  });
  it('switch, merge, aggregate, http+split', async () => {
    const g = normalizeGraph({
      nodes: [
        { id: 'a', type: 'manual', params: { sample: '{"s":"b"}' } },
        { id: 'sw', type: 'switch', params: { value: '{{ $json.s }}', cases: ['a', 'b'] } },
        { id: 'x', type: 'set', name: 'X', params: { assignments: [{ key: 'v', value: 'A' }] } },
        { id: 'y', type: 'set', name: 'Y', params: { assignments: [{ key: 'v', value: 'B' }] } },
        { id: 'h', type: 'http', params: { url: 'https://example.com/api' } },
        { id: 'sp', type: 'split', params: { field: 'data.items' } },
        { id: 'ag', type: 'aggregate', params: { field: 'all' } },
        { id: 'm', type: 'merge' }
      ],
      edges: [
        { source: 'a', target: 'sw' }, { source: 'sw', target: 'x', sourceHandle: 'case-0' }, { source: 'sw', target: 'y', sourceHandle: 'case-1' },
        { source: 'y', target: 'h' }, { source: 'h', target: 'sp' }, { source: 'sp', target: 'ag' },
        { source: 'x', target: 'm', targetHandle: 'in-0' }, { source: 'ag', target: 'm', targetHandle: 'in-1' }
      ]
    });
    expect(validateGraph(g).errors).toEqual([]);
    const ex = await executeWorkflow({ id: 'w', ...g }, { triggerNodeId: 'a', trigger: 't', executionId: 'e', deps: deps() });
    expect(ex.status).toBe('success');
    expect(ex.runs.find(r => r.nodeId === 'x')!.status).toBe('skipped');
    expect(ex.runs.find(r => r.nodeId === 'ag')!.output.main[0].json.all).toEqual([{ value: 1 }, { value: 2 }]);
    expect(ex.runs.find(r => r.nodeId === 'm')!.status).toBe('success');
  });
  it('цикл в графе отклоняется', () => {
    const g = normalizeGraph({
      nodes: [{ id: 'a', type: 'manual' }, { id: 'b', type: 'set' }, { id: 'c', type: 'set' }],
      edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }, { source: 'c', target: 'b' }]
    });
    expect(validateGraph(g).errors.some(e => /цикл/.test(e.message))).toBe(true);
  });
});
