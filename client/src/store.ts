import { applyEdgeChanges, applyNodeChanges, type Edge, type EdgeChange, type Node, type NodeChange, type Connection, type ReactFlowInstance } from '@xyflow/react';
import { create } from 'zustand';
import { NODE_MAP, defaultParams, nodeOutputs, uniqueName } from '../../shared/catalog';
import type { Execution, FlowEdge, FlowNode, Workflow } from '../../shared/types';
import { makeId } from '../../shared/validate';
import { api, ApiError } from './api';

export type FpData = { type: string; name: string; params: Record<string, any> };
export type FpNode = Node<FpData, 'fp'>;
type Graph = { nodes: FpNode[]; edges: Edge[] };

export interface WfSummary { id: string; name: string; active: boolean; updatedAt: number; nodeCount: number }
export interface RunSummary { id: string; trigger: string; status: string; startedAt: number; finishedAt?: number; error?: string }
export interface Settings {
  telegram: { configured: boolean };
  ai: { configured: boolean; source: 'workspace' | 'server' | null; baseUrl: string; model: string; serverDefault: boolean; hasOwnKey: boolean };
}
export interface ChatMsg { role: 'user' | 'assistant'; content: string; unsupported?: string[]; warnings?: string[]; changed?: boolean; error?: boolean }
export interface NodeLive { status: 'running' | 'success' | 'error' | 'skipped'; count?: number; ms?: number; error?: string }
export type Toast = { id: number; kind: 'error' | 'info' | 'ok'; text: string };
export type SettingsTab = 'ai' | 'telegram' | 'account';

const toRf = (nodes: FlowNode[]): FpNode[] =>
  nodes.map(n => ({ id: n.id, type: 'fp', position: n.position, data: { type: n.type, name: n.name, params: n.params } }));
const toRfEdges = (edges: FlowEdge[]): Edge[] =>
  edges.map(e => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? 'main', targetHandle: e.targetHandle ?? 'in-0' }));

export const graphOf = (nodes: FpNode[], edges: Edge[]) => ({
  nodes: nodes.map(n => ({ id: n.id, type: n.data.type, name: n.data.name, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) }, params: n.data.params })),
  edges: edges.map(e => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? 'main', targetHandle: e.targetHandle ?? 'in-0' }))
});

let rf: ReactFlowInstance<FpNode, Edge> | null = null;
export const setRf = (i: ReactFlowInstance<FpNode, Edge> | null) => { rf = i; };
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let lastHistory = 0;
let toastSeq = 1;

interface State {
  ready: boolean;
  view: 'loading' | 'welcome' | 'editor';
  settings: Settings | null;
  settingsOpen: SettingsTab | null;
  keyBanner: boolean;
  workflows: WfSummary[];
  currentId: string | null;
  name: string;
  active: boolean;
  nodes: FpNode[];
  edges: Edge[];
  selectedId: string | null;
  saveState: 'saved' | 'saving' | 'dirty' | 'error';
  dirtyV: number;
  past: Graph[];
  future: Graph[];
  execution: Execution | null;
  running: boolean;
  nodeStatus: Record<string, NodeLive>;
  runs: RunSummary[];
  fitTick: number;
  toasts: Toast[];
  chat: ChatMsg[];
  aiBusy: boolean;
  paletteOpen: boolean;
  dataFocusId: string | null;

  boot(): Promise<void>;
  refreshList(): Promise<void>;
  openWorkflow(id: string): Promise<void>;
  createWorkflow(opts?: { template?: string; name?: string }): Promise<string | null>;
  deleteWorkflow(id: string): Promise<void>;
  setName(name: string): void;
  toggleActive(): Promise<void>;
  onNodesChange(c: NodeChange<FpNode>[]): void;
  onEdgesChange(c: EdgeChange[]): void;
  onConnect(c: Connection): void;
  pushHistory(): void;
  markDirty(): void;
  addNode(type: string, pos?: { x: number; y: number }): void;
  updateParams(id: string, patch: Record<string, any>): void;
  renameNode(id: string, name: string): void;
  deleteNode(id: string): void;
  duplicateNode(id: string): void;
  select(id: string | null): void;
  undo(): void;
  redo(): void;
  run(triggerNodeId?: string, payload?: unknown): Promise<void>;
  loadExecution(id: string): Promise<void>;
  onWs(msg: any): void;
  askAi(text: string): Promise<void>;
  setSettingsOpen(t: SettingsTab | null): void;
  saveSettings(patch: Record<string, string | null>): Promise<boolean>;
  toast(kind: Toast['kind'], text: string): void;
  dismissToast(id: number): void;
  setPaletteOpen(v: boolean): void;
  graph(): { nodes: FlowNode[]; edges: FlowEdge[] };
}

export const useApp = create<State>((set, get) => {
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void save(), 700);
  };

  async function save() {
    const s = get();
    if (!s.currentId) return;
    const v = s.dirtyV;
    set({ saveState: 'saving' });
    try {
      const g = graphOf(s.nodes, s.edges);
      const r = await api.put<{ hookIds: Record<string, string> }>(`/api/workflows/${s.currentId}`, { name: s.name, nodes: g.nodes, edges: g.edges });
      set(st => ({
        // секретные адреса webhook/форм выдаёт сервер — подставляем их без пометки «изменено»
        nodes: st.nodes.map(n => (r.hookIds[n.id] && n.data.params.hookId !== r.hookIds[n.id] ? { ...n, data: { ...n.data, params: { ...n.data.params, hookId: r.hookIds[n.id] } } } : n)),
        saveState: st.dirtyV === v ? 'saved' : 'dirty',
        workflows: st.workflows.map(w => (w.id === st.currentId ? { ...w, name: st.name, nodeCount: st.nodes.length } : w))
      }));
      if (get().dirtyV !== v) scheduleSave();
    } catch (e) {
      set({ saveState: 'error' });
      get().toast('error', 'Не удалось сохранить: ' + (e as Error).message);
    }
  }

  const mutate = (fn: (g: Graph) => Partial<Graph>) => {
    set(s => {
      const next = fn({ nodes: s.nodes, edges: s.edges });
      return { ...next, past: [...s.past, { nodes: s.nodes, edges: s.edges }].slice(-50), future: [], dirtyV: s.dirtyV + 1, saveState: 'dirty' as const };
    });
    scheduleSave();
  };

  const applyExec = (ex: Execution) => {
    const status: Record<string, NodeLive> = {};
    for (const r of ex.runs) status[r.nodeId] = { status: r.status, ms: r.ms, error: r.error, count: Object.values(r.output).reduce((n, l) => n + l.length, 0) };
    set({ execution: ex, nodeStatus: status });
  };

  const loadWf = (wf: Workflow) => {
    set(s => ({
      view: 'editor', currentId: wf.id, name: wf.name, active: wf.active, nodes: toRf(wf.nodes), edges: toRfEdges(wf.edges),
      selectedId: null, saveState: 'saved', past: [], future: [], execution: null, nodeStatus: {}, runs: [], chat: [], fitTick: s.fitTick + 1
    }));
    localStorage.setItem('fp_last', wf.id);
    api.get<RunSummary[]>(`/api/workflows/${wf.id}/executions`).then(runs => get().currentId === wf.id && set({ runs })).catch(() => {});
  };

  return {
    ready: false, view: 'loading', settings: null, settingsOpen: null, keyBanner: false, workflows: [], currentId: null, name: '', active: false,
    nodes: [], edges: [], selectedId: null, saveState: 'saved', dirtyV: 0, past: [], future: [], execution: null, running: false, nodeStatus: {},
    runs: [], fitTick: 0, toasts: [], chat: [], aiBusy: false, paletteOpen: window.innerWidth > 900, dataFocusId: null,

    async boot() {
      const sess = await api.post<{ created: boolean; recoveryKey?: string; settings: Settings }>('/api/session');
      if (sess.created && sess.recoveryKey) { localStorage.setItem('fp_key', sess.recoveryKey); localStorage.removeItem('fp_key_seen'); }
      set({ settings: sess.settings, keyBanner: !localStorage.getItem('fp_key_seen') && Boolean(localStorage.getItem('fp_key')) });
      await get().refreshList();
      const list = get().workflows;
      const last = localStorage.getItem('fp_last');
      if (!list.length) set({ view: 'welcome', ready: true });
      else { await get().openWorkflow(list.find(w => w.id === last)?.id || list[0].id); set({ ready: true }); }
    },

    async refreshList() { set({ workflows: await api.get<WfSummary[]>('/api/workflows') }); },

    async openWorkflow(id) {
      try { loadWf(await api.get<Workflow>(`/api/workflows/${id}`)); }
      catch (e) { get().toast('error', (e as Error).message); }
    },

    async createWorkflow(opts = {}) {
      try {
        const wf = await api.post<Workflow>('/api/workflows', opts);
        loadWf(wf);
        await get().refreshList();
        return wf.id;
      } catch (e) { get().toast('error', (e as Error).message); return null; }
    },

    async deleteWorkflow(id) {
      try {
        await api.del(`/api/workflows/${id}`);
        await get().refreshList();
        const list = get().workflows;
        if (get().currentId === id) { if (list.length) await get().openWorkflow(list[0].id); else set({ view: 'welcome', currentId: null }); }
      } catch (e) { get().toast('error', (e as Error).message); }
    },

    setName(name) { set(s => ({ name, dirtyV: s.dirtyV + 1, saveState: 'dirty' })); scheduleSave(); },

    async toggleActive() {
      const s = get();
      if (!s.currentId) return;
      try {
        await save(); // сначала сохраняем текущую схему, потом включаем
        const r = await api.put<{ active: boolean }>(`/api/workflows/${s.currentId}`, { active: !s.active });
        set(st => ({ active: r.active, workflows: st.workflows.map(w => (w.id === st.currentId ? { ...w, active: r.active } : w)) }));
        get().toast('ok', r.active ? 'Схема включена: Webhook, форма и расписание теперь работают' : 'Схема выключена');
      } catch (e) { get().toast('error', (e as Error).message); }
    },

    onNodesChange(changes) {
      if (changes.some(c => c.type === 'remove')) get().pushHistory();
      set(s => {
        const nodes = applyNodeChanges(changes, s.nodes);
        const sel = nodes.filter(n => n.selected);
        const removed = changes.some(c => c.type === 'remove');
        return {
          nodes, selectedId: sel.length === 1 ? sel[0].id : sel.length ? s.selectedId : null,
          ...(removed ? { dirtyV: s.dirtyV + 1, saveState: 'dirty' as const } : {})
        };
      });
      if (changes.some(c => c.type === 'remove')) scheduleSave();
    },

    onEdgesChange(changes) {
      const removed = changes.some(c => c.type === 'remove');
      if (removed) get().pushHistory();
      set(s => ({ edges: applyEdgeChanges(changes, s.edges), ...(removed ? { dirtyV: s.dirtyV + 1, saveState: 'dirty' as const } : {}) }));
      if (removed) scheduleSave();
    },

    onConnect(c) {
      const { nodes, edges } = get();
      if (!c.source || !c.target || c.source === c.target) return;
      const target = nodes.find(n => n.id === c.target);
      if (!target || NODE_MAP[target.data.type]?.inputs === 0) { get().toast('info', 'В ноду запуска нельзя вести линии: она начинает схему'); return; }
      // нельзя замыкать круг: проверяем, достижим ли источник из цели
      const seen = new Set<string>([c.target]);
      const stack = [c.target];
      while (stack.length) for (const e of edges) if (e.source === stack.pop() && !seen.has(e.target)) { seen.add(e.target); stack.push(e.target); }
      if (seen.has(c.source)) { get().toast('info', 'Так линия замкнётся в круг. Схема должна идти слева направо'); return; }
      const sh = c.sourceHandle ?? 'main', th = c.targetHandle ?? 'in-0';
      if (edges.some(e => e.source === c.source && e.target === c.target && e.sourceHandle === sh && e.targetHandle === th)) return;
      mutate(g => ({ edges: [...g.edges, { id: `e_${makeId('')}`, source: c.source!, target: c.target!, sourceHandle: sh, targetHandle: th }] }));
    },

    pushHistory() {
      const now = Date.now();
      if (now - lastHistory < 60) return;
      lastHistory = now;
      set(s => ({ past: [...s.past, { nodes: s.nodes, edges: s.edges }].slice(-50), future: [] }));
    },
    markDirty() { set(s => ({ dirtyV: s.dirtyV + 1, saveState: 'dirty' })); scheduleSave(); },

    addNode(type, pos) {
      const def = NODE_MAP[type];
      if (!def) return;
      const s = get();
      const parent = s.nodes.find(n => n.id === s.selectedId);
      const id = makeId('n');
      let position = pos;
      if (!position) {
        if (parent) {
          const kids = s.edges.filter(e => e.source === parent.id).length;
          position = { x: parent.position.x + 320, y: parent.position.y + kids * 150 };
        } else {
          const box = document.querySelector('.react-flow')?.getBoundingClientRect();
          position = rf && box ? rf.screenToFlowPosition({ x: box.left + box.width / 2 - 100, y: box.top + box.height / 2 - 40 }) : { x: 120, y: 120 };
        }
      }
      const data: FpData = { type, name: uniqueName(def.label, s.nodes.map(n => n.data.name)), params: defaultParams(type) };
      mutate(g => {
        const node: FpNode = { id, type: 'fp', position: position!, data, selected: true };
        let edges = g.edges;
        if (parent && !pos && def.inputs > 0) {
          const outs = nodeOutputs({ type: parent.data.type, params: parent.data.params });
          const free = outs.find(o => !g.edges.some(e => e.source === parent.id && e.sourceHandle === o.id)) ?? outs[0];
          if (free) edges = [...edges, { id: `e_${makeId('')}`, source: parent.id, target: id, sourceHandle: free.id, targetHandle: 'in-0' }];
        }
        return { nodes: [...g.nodes.map(n => ({ ...n, selected: false })), node], edges };
      });
      set({ selectedId: id });
    },

    updateParams(id, patch) {
      mutateQuiet(set, get, id, patch, scheduleSave);
    },

    renameNode(id, name) {
      const clean = name.replace(/\s+/g, ' ').slice(0, 60);
      mutate(g => ({
        nodes: g.nodes.map(n => (n.id === id ? { ...n, data: { ...n.data, name: uniqueName(clean.trim() || NODE_MAP[n.data.type].label, g.nodes.filter(x => x.id !== id).map(x => x.data.name)) } } : n))
      }));
    },

    deleteNode(id) {
      mutate(g => ({ nodes: g.nodes.filter(n => n.id !== id), edges: g.edges.filter(e => e.source !== id && e.target !== id) }));
      set({ selectedId: null });
    },

    duplicateNode(id) {
      const s = get();
      const src = s.nodes.find(n => n.id === id);
      if (!src) return;
      const nid = makeId('n');
      const params = JSON.parse(JSON.stringify(src.data.params));
      if ('hookId' in params) params.hookId = '';
      mutate(g => ({
        nodes: [...g.nodes.map(n => ({ ...n, selected: false })), {
          ...src, id: nid, selected: true, position: { x: src.position.x + 40, y: src.position.y + 120 },
          data: { type: src.data.type, params, name: uniqueName(src.data.name, g.nodes.map(n => n.data.name)) }
        }]
      }));
      set({ selectedId: nid });
    },

    select(id) { set(s => ({ selectedId: id, nodes: s.nodes.map(n => (n.selected === (n.id === id) ? n : { ...n, selected: n.id === id })) })); },

    undo() {
      const s = get();
      const prev = s.past[s.past.length - 1];
      if (!prev) return;
      set({ nodes: prev.nodes, edges: prev.edges, past: s.past.slice(0, -1), future: [...s.future, { nodes: s.nodes, edges: s.edges }], dirtyV: s.dirtyV + 1, saveState: 'dirty', selectedId: null });
      scheduleSave();
    },
    redo() {
      const s = get();
      const next = s.future[s.future.length - 1];
      if (!next) return;
      set({ nodes: next.nodes, edges: next.edges, future: s.future.slice(0, -1), past: [...s.past, { nodes: s.nodes, edges: s.edges }], dirtyV: s.dirtyV + 1, saveState: 'dirty', selectedId: null });
      scheduleSave();
    },

    async run(triggerNodeId, payload) {
      const s = get();
      if (!s.currentId || s.running) return;
      set({ running: true, nodeStatus: {}, execution: null });
      try {
        const ex = await api.post<Execution>(`/api/workflows/${s.currentId}/run`, { graph: s.graph(), triggerNodeId, payload });
        applyExec(ex);
        const failed = ex.runs.find(r => r.status === 'error');
        if (failed) { set({ dataFocusId: failed.nodeId }); get().select(failed.nodeId); }
        else if (ex.status === 'error') get().toast('error', ex.error || 'Запуск завершился ошибкой');
        else get().toast('ok', `Готово за ${((ex.finishedAt ?? Date.now()) - ex.startedAt) / 1000 < 0.1 ? 'доли секунды' : (((ex.finishedAt ?? Date.now()) - ex.startedAt) / 1000).toFixed(1) + ' с'}. Нажмите на ноду, чтобы увидеть данные`);
      } catch (e) { get().toast('error', (e as Error).message); }
      finally {
        set({ running: false });
        api.get<RunSummary[]>(`/api/workflows/${s.currentId}/executions`).then(runs => set({ runs })).catch(() => {});
      }
    },

    async loadExecution(id) {
      try { applyExec(await api.get<Execution>(`/api/executions/${id}`)); } catch (e) { get().toast('error', (e as Error).message); }
    },

    onWs(msg) {
      const s = get();
      if (msg.workflowId !== s.currentId) return;
      if (msg.type === 'execution-start' && !s.running) set({ nodeStatus: {} });
      if (msg.type === 'node') set(st => ({ nodeStatus: { ...st.nodeStatus, [msg.nodeId]: { status: msg.status, count: msg.count, ms: msg.ms, error: msg.error } } }));
      if (msg.type === 'execution-end' && !get().running) {
        // запуск начался не из редактора (webhook, форма, расписание) — показываем его результат
        get().loadExecution(msg.executionId);
        api.get<RunSummary[]>(`/api/workflows/${msg.workflowId}/executions`).then(runs => set({ runs })).catch(() => {});
      }
    },

    async askAi(text) {
      const s = get();
      if (s.aiBusy) return;
      const history = s.chat.filter(m => !m.error).map(m => ({ role: m.role, content: m.content }));
      set({ aiBusy: true, chat: [...s.chat, { role: 'user', content: text }] });
      try {
        const lastError = s.execution?.status === 'error' ? s.execution.error : undefined;
        const r = await api.post<{ reply: string; workflow: { nodes: FlowNode[]; edges: FlowEdge[] } | null; warnings: string[]; unsupported: string[] }>('/api/ai/chat', {
          message: text, workflow: s.graph(), lastError, history
        });
        if (r.workflow) {
          mutate(() => ({ nodes: toRf(r.workflow!.nodes), edges: toRfEdges(r.workflow!.edges) }));
          set(st => ({ selectedId: null, nodeStatus: {}, execution: null, fitTick: st.fitTick + 1 }));
        }
        set(st => ({ chat: [...st.chat, { role: 'assistant', content: r.reply, unsupported: r.unsupported, warnings: r.warnings, changed: Boolean(r.workflow) }] }));
      } catch (e) {
        const err = e as ApiError;
        if (err.code === 'no_ai') set({ settingsOpen: 'ai' });
        set(st => ({ chat: [...st.chat, { role: 'assistant', content: err.message, error: true }] }));
      } finally { set({ aiBusy: false }); }
    },

    setSettingsOpen(t) {
      set({ settingsOpen: t });
      if (t === 'account') { localStorage.setItem('fp_key_seen', '1'); set({ keyBanner: false }); }
    },

    async saveSettings(patch) {
      try {
        const settings = await api.put<Settings>('/api/settings', patch);
        set({ settings });
        return true;
      } catch (e) { get().toast('error', (e as Error).message); return false; }
    },

    toast(kind, text) {
      const id = toastSeq++;
      set(s => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
      setTimeout(() => get().dismissToast(id), kind === 'error' ? 9000 : 4500);
    },
    dismissToast(id) { set(s => ({ toasts: s.toasts.filter(t => t.id !== id) })); },
    setPaletteOpen(v) { set({ paletteOpen: v }); },
    graph() { const s = get(); return graphOf(s.nodes, s.edges); }
  };
});

// Изменение параметров не попадает в историю на каждый символ: объединяем быстрые правки одной ноды.
let lastParamEdit = { id: '', at: 0 };
function mutateQuiet(set: any, get: () => State, id: string, patch: Record<string, any>, scheduleSave: () => void) {
  const now = Date.now();
  const same = lastParamEdit.id === id && now - lastParamEdit.at < 1200;
  lastParamEdit = { id, at: now };
  set((s: State) => ({
    nodes: s.nodes.map(n => (n.id === id ? { ...n, data: { ...n.data, params: { ...n.data.params, ...patch } } } : n)),
    past: same ? s.past : [...s.past, { nodes: s.nodes, edges: s.edges }].slice(-50),
    future: [], dirtyV: s.dirtyV + 1, saveState: 'dirty'
  }));
  // если у switch изменились варианты, удаляем линии из исчезнувших выходов
  const node = get().nodes.find(n => n.id === id);
  if (node && node.data.type === 'switch' && 'cases' in patch) {
    const valid = new Set(nodeOutputs({ type: 'switch', params: node.data.params }).map(o => o.id));
    set((s: State) => ({ edges: s.edges.filter(e => e.source !== id || valid.has(e.sourceHandle ?? 'main')) }));
  }
  scheduleSave();
}
