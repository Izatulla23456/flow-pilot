import { NODE_MAP, TRIGGER_TYPES } from '../shared/catalog';
import type { Execution, FlowEdge, FlowNode, Item, NodeRun, Workflow } from '../shared/types';
import { validateGraph } from '../shared/validate';
import type { Scope } from './expressions';
import { runtimes, type Deps } from './nodes';

export interface RunOptions {
  triggerNodeId: string;
  triggerItems?: Item[];
  trigger: string;
  executionId: string;
  deps: Deps;
  onEvent?: (e: { type: 'node'; executionId: string; nodeId: string; status: NodeRun['status']; ms?: number; count?: number; error?: string }) => void;
  limits?: { maxItems?: number; maxMs?: number };
}

const SAVE_ITEMS = 50;
const SAVE_BYTES = 60_000;

function trim(items: Item[]): Item[] {
  const cut = items.slice(0, SAVE_ITEMS);
  let size = 0;
  try { size = JSON.stringify(cut).length; } catch { size = Infinity; }
  if (size > SAVE_BYTES) return [{ json: { _обрезано: `данные слишком большие для показа (${items.length} шт.)` } }];
  return cut;
}

export async function executeWorkflow(wf: Pick<Workflow, 'id' | 'nodes' | 'edges'>, opts: RunOptions): Promise<Execution> {
  const startedAt = Date.now();
  const exec: Execution = { id: opts.executionId, workflowId: wf.id, trigger: opts.trigger, status: 'running', startedAt, runs: [] };
  const maxItems = opts.limits?.maxItems ?? 1000;
  const deadline = startedAt + (opts.limits?.maxMs ?? 90_000);

  const fail = (msg: string) => { exec.status = 'error'; exec.error = msg; exec.finishedAt = Date.now(); return exec; };

  const check = validateGraph({ nodes: wf.nodes, edges: wf.edges });
  if (check.errors.length) return fail(check.errors[0].message);
  const byId = new Map<string, FlowNode>(wf.nodes.map(n => [n.id, n]));
  const trigger = byId.get(opts.triggerNodeId);
  if (!trigger || !TRIGGER_TYPES.includes(trigger.type)) return fail('Не найдена нода запуска');

  const outgoing = new Map<string, FlowEdge[]>(), incoming = new Map<string, FlowEdge[]>();
  for (const e of wf.edges) {
    (outgoing.get(e.source) || outgoing.set(e.source, []).get(e.source)!).push(e);
    (incoming.get(e.target) || incoming.set(e.target, []).get(e.target)!).push(e);
  }
  // Ноды, достижимые из триггера, в порядке выполнения (топологическая сортировка).
  const reach = new Set<string>([trigger.id]);
  const stack = [trigger.id];
  while (stack.length) for (const e of outgoing.get(stack.pop()!) || []) if (!reach.has(e.target)) { reach.add(e.target); stack.push(e.target); }
  const indeg = new Map<string, number>([...reach].map(id => [id, 0]));
  for (const e of wf.edges) if (reach.has(e.source) && reach.has(e.target)) indeg.set(e.target, indeg.get(e.target)! + 1);
  const queue = [...reach].filter(id => indeg.get(id) === 0);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of outgoing.get(id) || []) if (reach.has(e.target)) {
      indeg.set(e.target, indeg.get(e.target)! - 1);
      if (indeg.get(e.target) === 0) queue.push(e.target);
    }
  }

  const results = new Map<string, Record<string, Item[]>>();
  const executed = new Set<string>();
  const byName = new Map<string, Item[]>();
  const emit = (nodeId: string, status: NodeRun['status'], extra: { ms?: number; count?: number; error?: string } = {}) =>
    opts.onEvent?.({ type: 'node', executionId: exec.id, nodeId, status, ...extra });

  for (const id of order) {
    const node = byId.get(id)!;
    const def = NODE_MAP[node.type];
    const isTrigger = id === trigger.id;

    const inputs: Item[][] = Array.from({ length: def.inputs }, () => []);
    if (!isTrigger) {
      for (const e of incoming.get(id) || []) {
        if (!executed.has(e.source)) continue;
        const idx = Number((e.targetHandle || 'in-0').split('-')[1]) || 0;
        inputs[idx].push(...(results.get(e.source)?.[e.sourceHandle || 'main'] || []));
      }
      if (inputs.every(x => x.length === 0)) {
        exec.runs.push({ nodeId: id, name: node.name, status: 'skipped', ms: 0, input: [], output: {} });
        emit(id, 'skipped');
        continue;
      }
    }

    if (Date.now() > deadline) return fail('Схема выполнялась слишком долго (больше 90 секунд)');
    emit(id, 'running');
    const t0 = Date.now();
    const logs: string[] = [];
    const run: NodeRun = { nodeId: id, name: node.name, status: 'running', ms: 0, input: trim(inputs.flat()), output: {} };
    try {
      const scopeFor = (item: Item, index: number): Scope => ({
        json: item.json, index,
        node: (name: string) => {
          const items = byName.get(name);
          if (!items) return undefined;
          return { json: items[index]?.json ?? items[0]?.json, items: items.map(i => i.json) };
        }
      });
      const out = await runtimes[node.type]({ node, params: node.params, inputs, deps: opts.deps, scopeFor, triggerItems: isTrigger ? opts.triggerItems || [] : [], logs });
      for (const list of Object.values(out)) if (list.length > maxItems) throw new Error(`Слишком много данных: больше ${maxItems} элементов в одной ноде`);
      results.set(id, out);
      executed.add(id);
      byName.set(node.name, Object.values(out).flat());
      run.status = 'success';
      run.output = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, trim(v)]));
      run.ms = Date.now() - t0;
      if (logs.length) run.logs = logs;
      emit(id, 'success', { ms: run.ms, count: Object.values(out).reduce((s, l) => s + l.length, 0) });
    } catch (err: any) {
      run.status = 'error';
      run.error = String(err?.message || err).slice(0, 600);
      run.ms = Date.now() - t0;
      if (logs.length) run.logs = logs;
      exec.runs.push(run);
      emit(id, 'error', { ms: run.ms, error: run.error });
      exec.error = `${node.name}: ${run.error}`;
      exec.status = 'error';
      exec.finishedAt = Date.now();
      return exec;
    }
    exec.runs.push(run);
  }

  exec.status = 'success';
  exec.finishedAt = Date.now();
  // Ответ для webhook «результат последней ноды»
  const last = [...exec.runs].reverse().find(r => r.status === 'success');
  if (last) {
    const full = results.get(last.nodeId);
    const items = full ? Object.values(full).flat() : [];
    exec.response = items.length === 1 ? items[0].json : items.map(i => i.json);
  }
  return exec;
}
