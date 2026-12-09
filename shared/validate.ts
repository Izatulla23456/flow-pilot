import { NODE_MAP, NODE_DEFS, TRIGGER_TYPES, defaultParams, nodeOutputs, uniqueName, type Field } from './catalog';
import type { FlowEdge, FlowNode } from './types';

export interface Problem { nodeId?: string; message: string }
export interface Validation { errors: Problem[]; warnings: Problem[] }

const isObj = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
const str = (v: any, d = '') => (v === null || v === undefined ? d : typeof v === 'object' ? JSON.stringify(v) : String(v));

function coerce(f: Field, v: any): any {
  const d = f.default === undefined ? '' : JSON.parse(JSON.stringify(f.default));
  if (v === undefined || v === null) return d;
  switch (f.type) {
    case 'number': { const n = Number(v); return Number.isFinite(n) ? n : d; }
    case 'boolean': return v === 'false' ? false : Boolean(v);
    case 'json': return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
    case 'select': {
      const ok = (f.options || []).some(o => o.value === String(v));
      return ok ? String(v) : d;
    }
    case 'kv': {
      const arr = Array.isArray(v) ? v : isObj(v) ? Object.entries(v).map(([key, value]) => ({ key, value })) : [];
      return arr.filter(isObj).map((r: any) => ({ key: str(r.key), value: str(r.value) }));
    }
    case 'strlist': return (Array.isArray(v) ? v : [v]).map(x => str(x));
    case 'conditions': {
      const c = isObj(v) ? v : {};
      const rules = (Array.isArray(c.rules) ? c.rules : []).filter(isObj).map((r: any) => ({
        left: str(r.left), op: str(r.op, 'eq'), right: str(r.right)
      }));
      return { combinator: c.combinator === 'or' ? 'or' : 'and', rules };
    }
    case 'formfields': {
      return (Array.isArray(v) ? v : []).filter(isObj).map((r: any, i: number) => ({
        key: str(r.key, `field${i + 1}`), label: str(r.label, str(r.key, `Поле ${i + 1}`)),
        type: ['text', 'number', 'email', 'textarea'].includes(r.type) ? r.type : 'text', required: Boolean(r.required)
      }));
    }
    default: return str(v, d);
  }
}

/** Приводит произвольный (например, от ИИ) граф к корректной форме. Ничего не выбрасывает — ошибки находит validateGraph. */
export function normalizeGraph(input: any): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const rawNodes: any[] = Array.isArray(input?.nodes) ? input.nodes : [];
  const rawEdges: any[] = Array.isArray(input?.edges) ? input.edges : [];
  const names: string[] = [];
  const usedIds = new Set<string>();
  const nodes: FlowNode[] = rawNodes.filter(isObj).map((n: any, i: number) => {
    let id = str(n.id).trim() || `n${i + 1}`;
    while (usedIds.has(id)) id += '_';
    usedIds.add(id);
    const type = str(n.type);
    const def = NODE_MAP[type];
    const name = uniqueName(str(n.name).trim() || def?.label || `Нода ${i + 1}`, names);
    names.push(name);
    const params: Record<string, any> = {};
    if (def) {
      const given = isObj(n.params) ? n.params : {};
      for (const f of def.params) params[f.key] = coerce(f, given[f.key]);
    } else Object.assign(params, isObj(n.params) ? n.params : {});
    const x = Number(n.position?.x), y = Number(n.position?.y);
    return { id, type, name, params, position: { x: Number.isFinite(x) ? x : NaN, y: Number.isFinite(y) ? y : NaN } };
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edgeIds = new Set<string>();
  const edges: FlowEdge[] = rawEdges.filter(isObj).map((e: any, i: number) => {
    const source = str(e.source), target = str(e.target);
    const sNode = byId.get(source);
    const outs = sNode ? nodeOutputs(sNode) : [];
    let sh = e.sourceHandle == null || e.sourceHandle === '' ? (outs[0]?.id ?? 'main') : str(e.sourceHandle);
    if (sNode && outs.length === 1) sh = outs[0].id; // единственный выход — любое имя считаем им
    const th = e.targetHandle == null || e.targetHandle === '' ? 'in-0' : str(e.targetHandle);
    let id = str(e.id).trim() || `e${i + 1}`;
    while (edgeIds.has(id)) id += '_';
    edgeIds.add(id);
    return { id, source, target, sourceHandle: sh, targetHandle: th };
  });
  return { nodes, edges };
}

function hasCycle(nodes: FlowNode[], edges: FlowEdge[]): boolean {
  const adj = new Map<string, string[]>();
  for (const e of edges) (adj.get(e.source) || adj.set(e.source, []).get(e.source)!).push(e.target);
  const state = new Map<string, number>();
  const visit = (id: string): boolean => {
    state.set(id, 1);
    for (const t of adj.get(id) || []) {
      const s = state.get(t);
      if (s === 1) return true;
      if (!s && visit(t)) return true;
    }
    state.set(id, 2);
    return false;
  };
  return nodes.some(n => !state.get(n.id) && visit(n.id));
}

const isEmptyParam = (f: Field, v: any) =>
  v === undefined || v === null || (typeof v === 'string' && (v.trim() === '' || v.trim() === 'https://'));

export function validateGraph(g: { nodes: FlowNode[]; edges: FlowEdge[] }): Validation {
  const errors: Problem[] = [], warnings: Problem[] = [];
  const byId = new Map<string, FlowNode>();
  for (const n of g.nodes) {
    if (byId.has(n.id)) errors.push({ nodeId: n.id, message: `Повторяется id ноды «${n.id}»` });
    byId.set(n.id, n);
  }
  const names = new Set<string>();
  for (const n of g.nodes) {
    const def = NODE_MAP[n.type];
    if (!def) {
      errors.push({ nodeId: n.id, message: `Неизвестный тип ноды «${n.type}» (id ${n.id}). Допустимые типы: ${NODE_DEFS.map(d => d.type).join(', ')}` });
      continue;
    }
    if (names.has(n.name)) errors.push({ nodeId: n.id, message: `Повторяется имя ноды «${n.name}»` });
    names.add(n.name);
    for (const f of def.params) {
      if (f.required && isEmptyParam(f, n.params?.[f.key]))
        warnings.push({ nodeId: n.id, message: `Нода «${n.name}»: заполните «${f.label}»` });
    }
  }
  const seen = new Set<string>();
  for (const e of g.edges) {
    const s = byId.get(e.source), t = byId.get(e.target);
    if (!s || !t) { errors.push({ message: `Связь ${e.id}: нода «${!s ? e.source : e.target}» не существует` }); continue; }
    if (e.source === e.target) { errors.push({ nodeId: e.source, message: `Нода «${s.name}» связана сама с собой` }); continue; }
    const sDef = NODE_MAP[s.type], tDef = NODE_MAP[t.type];
    if (!sDef || !tDef) continue;
    const outs = nodeOutputs(s).map(o => o.id);
    if (!outs.includes(e.sourceHandle || 'main'))
      errors.push({ nodeId: s.id, message: `Связь ${e.id}: у ноды «${s.name}» (${s.type}) нет выхода «${e.sourceHandle}». Доступные выходы: ${outs.join(', ')}` });
    if (tDef.inputs === 0) errors.push({ nodeId: t.id, message: `В ноду «${t.name}» (${t.type}) нельзя соединять входящие линии: это триггер` });
    else if (!Array.from({ length: tDef.inputs }, (_, i) => `in-${i}`).includes(e.targetHandle || 'in-0'))
      errors.push({ nodeId: t.id, message: `Связь ${e.id}: у ноды «${t.name}» нет входа «${e.targetHandle}»` });
    const key = `${e.source}|${e.sourceHandle}|${e.target}|${e.targetHandle}`;
    if (seen.has(key)) errors.push({ message: `Дублируется связь ${e.source} → ${e.target}` });
    seen.add(key);
  }
  if (!g.nodes.some(n => TRIGGER_TYPES.includes(n.type)))
    errors.push({ message: 'В схеме нет ноды запуска (manual, webhook, schedule или form)' });
  if (hasCycle(g.nodes, g.edges)) errors.push({ message: 'В схеме есть цикл (линии замыкаются в круг). Схема должна идти слева направо без возвратов; для обработки списков используйте ноду split' });
  return { errors, warnings };
}

/** Раскладывает ноды слева направо. Если onlyMissing — трогает только ноды без позиции (NaN). */
export function autoLayout(nodes: FlowNode[], edges: FlowEdge[], onlyMissing = false): FlowNode[] {
  const layer = new Map<string, number>(nodes.map(n => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const e of edges) {
      if (!layer.has(e.source) || !layer.has(e.target)) continue;
      const want = layer.get(e.source)! + 1;
      if (want > layer.get(e.target)! && want <= nodes.length) { layer.set(e.target, want); changed = true; }
    }
    if (!changed) break;
  }
  const cols = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const l = layer.get(n.id) || 0;
    (cols.get(l) || cols.set(l, []).get(l)!).push(n);
  }
  const pos = new Map<string, { x: number; y: number }>();
  for (const [l, list] of cols) {
    list.forEach((n, i) => pos.set(n.id, { x: 60 + l * 290, y: 80 + (i - (list.length - 1) / 2) * 170 + 170 }));
  }
  return nodes.map(n => {
    const missing = !Number.isFinite(n.position.x) || !Number.isFinite(n.position.y);
    return !onlyMissing || missing ? { ...n, position: pos.get(n.id)! } : n;
  });
}

export function makeId(prefix = 'n'): string {
  return prefix + Math.random().toString(36).slice(2, 8);
}
export { defaultParams };
