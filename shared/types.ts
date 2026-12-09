// Общие типы: используются сервером, интерфейсом и ИИ.

export type Item = { json: Record<string, any> };

export interface FlowNode {
  id: string;
  type: string;
  name: string;
  position: { x: number; y: number };
  params: Record<string, any>;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface Workflow {
  id: string;
  name: string;
  active: boolean;
  nodes: FlowNode[];
  edges: FlowEdge[];
  createdAt: number;
  updatedAt: number;
}

export type NodeStatus = 'running' | 'success' | 'error' | 'skipped';

export interface NodeRun {
  nodeId: string;
  name: string;
  status: NodeStatus;
  error?: string;
  ms: number;
  input: Item[];
  output: Record<string, Item[]>;
  logs?: string[];
}

export interface Execution {
  id: string;
  workflowId: string;
  trigger: string;
  status: 'running' | 'success' | 'error';
  startedAt: number;
  finishedAt?: number;
  error?: string;
  runs: NodeRun[];
  response?: any;
}
