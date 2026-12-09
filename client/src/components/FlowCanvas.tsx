import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, useReactFlow, type Edge, type NodeProps
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { AlertTriangle, Check, Loader2, MinusCircle } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo } from 'react';
import { NODE_MAP, nodeOutputs } from '../../../shared/catalog';
import { CATEGORY_COLOR, NodeIcon } from '../icons';
import { setRf, useApp, type FpNode } from '../store';

const FpNodeView = memo(function FpNodeView({ id, data, selected }: NodeProps<FpNode>) {
  const def = NODE_MAP[data.type];
  const live = useApp(s => s.nodeStatus[id]);
  if (!def) return <div className="fp-node">Неизвестная нода «{data.type}»</div>;
  const outs = nodeOutputs({ type: data.type, params: data.params });
  const missing = def.params.some(f => f.required && (data.params[f.key] === '' || data.params[f.key] === undefined || data.params[f.key] === 'https://'));
  const color = CATEGORY_COLOR[def.category];
  const sub = def.summary?.(data.params) || '';
  const height = Math.max(72, outs.length * 34 + 22);
  return (
    <div className={`fp-node st-${live?.status ?? 'idle'}${selected ? ' sel' : ''}`} style={{ minHeight: height, ['--c' as any]: color }}>
      {Array.from({ length: def.inputs }, (_, i) => (
        <Handle key={i} type="target" position={Position.Left} id={`in-${i}`} style={{ top: def.inputs === 1 ? '50%' : `${((i + 1) / (def.inputs + 1)) * 100}%` }} />
      ))}
      <div className="fp-ico"><NodeIcon name={def.icon} /></div>
      <div className="fp-body" style={{ paddingRight: outs.length > 1 ? 40 : 0 }}>
        <div className="fp-name">{data.name}</div>
        <div className="fp-sub">{sub || def.label}</div>
      </div>
      <div className="fp-state">
        {live?.status === 'running' && <Loader2 size={15} className="spin" aria-label="Выполняется" />}
        {live?.status === 'success' && <span className="ok" title={`${live.count ?? 0} элем. за ${live.ms ?? 0} мс`}><Check size={13} />{live.count ?? 0}</span>}
        {live?.status === 'error' && <AlertTriangle size={16} aria-label="Ошибка" />}
        {live?.status === 'skipped' && <MinusCircle size={15} aria-label="Пропущено" />}
        {!live && missing && <span className="warn" title="Не заполнены обязательные поля">!</span>}
      </div>
      {outs.map((o, i) => {
        const top = `${((i + 1) / (outs.length + 1)) * 100}%`;
        return (
          <div key={o.id}>
            {o.label && outs.length > 1 && <span className="fp-out-label" style={{ top }}>{o.label}</span>}
            <Handle type="source" position={Position.Right} id={o.id} style={{ top }} />
          </div>
        );
      })}
    </div>
  );
});

const nodeTypes = { fp: FpNodeView };

export default function FlowCanvas() {
  const nodes = useApp(s => s.nodes);
  const rawEdges = useApp(s => s.edges);
  const execution = useApp(s => s.execution);
  const fitTick = useApp(s => s.fitTick);
  const { onNodesChange, onEdgesChange, onConnect, pushHistory, markDirty, addNode, select } = useApp.getState();
  const rf = useReactFlow<FpNode, Edge>();

  useEffect(() => { setRf(rf); return () => setRf(null); }, [rf]);
  useEffect(() => {
    if (!fitTick) return;
    const t = setTimeout(() => {
      // Читаемый масштаб важнее, чем «уместить всё»: если схема шире окна, прижимаем её к левому краю, и её можно двигать.
      const ns = useApp.getState().nodes;
      const box = document.querySelector('.react-flow')?.getBoundingClientRect();
      if (!ns.length || !box) return;
      const minX = Math.min(...ns.map(n => n.position.x)), maxX = Math.max(...ns.map(n => n.position.x + 240));
      const minY = Math.min(...ns.map(n => n.position.y)), maxY = Math.max(...ns.map(n => n.position.y + 90));
      const bw = maxX - minX, bh = maxY - minY;
      const fit = Math.min(1, (box.width - 80) / bw, (box.height - 230) / bh);
      const zoom = Math.max(fit, 0.66);
      const x = zoom > fit + 0.001 ? 40 - minX * zoom : (box.width - bw * zoom) / 2 - minX * zoom;
      const y = (box.height - 190) / 2 - ((minY + maxY) / 2) * zoom + 50;
      rf.setViewport({ x, y, zoom }, { duration: 250 });
    }, 90);
    return () => clearTimeout(t);
  }, [fitTick, rf]);

  const edges = useMemo(() => rawEdges.map(e => {
    const run = execution?.runs.find(r => r.nodeId === e.source);
    const n = run?.status === 'success' ? run.output[e.sourceHandle ?? 'main']?.length ?? 0 : 0;
    return { ...e, className: n > 0 ? 'hot' : '', label: n > 0 ? (n >= 50 ? '50+' : String(n)) : undefined, markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: n > 0 ? '#0f6b5b' : '#8a958d' } };
  }), [rawEdges, execution]);

  const onDrop = useCallback((ev: React.DragEvent) => {
    ev.preventDefault();
    const type = ev.dataTransfer.getData('application/fp-node');
    if (!type) return;
    const p = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
    addNode(type, { x: Math.round(p.x - 110), y: Math.round(p.y - 36) });
  }, [rf, addNode]);

  return (
    <div className="canvas" onDrop={onDrop} onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}>
      <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes}
        onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
        onNodeDragStart={pushHistory} onNodeDragStop={markDirty}
        onPaneClick={() => select(null)}
        deleteKeyCode={['Backspace', 'Delete']} snapToGrid snapGrid={[16, 16]}
        minZoom={0.25} maxZoom={1.6} connectionRadius={28}
        defaultEdgeOptions={{ type: 'default' }}
        fitView fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.6} color="#c3c9bf" />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
      {nodes.length === 0 && (
        <div className="canvas-empty">
          <b>Здесь пока пусто</b>
          <span>Перетащите ноду из списка слева или опишите задачу словами в строке внизу.</span>
        </div>
      )}
    </div>
  );
}
