import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import type { Execution, FlowEdge, FlowNode, Workflow } from '../shared/types';

// node:sqlite подключаем через require: так его не пытается «собрать» Vite в тестах
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const rid = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');

export interface HookRow { id: string; workspace_id: string; workflow_id: string; node_id: string; kind: string }

export class Store {
  db: DatabaseSyncType;
  private key: Buffer;

  constructor(dir: string, secret?: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path.join(dir, 'flowpilot.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, recovery_hash TEXT UNIQUE NOT NULL,
        created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS wf_ws ON workflows(workspace_id);
      CREATE TABLE IF NOT EXISTS hooks (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE, node_id TEXT NOT NULL, kind TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS executions (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        trigger TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ex_wf ON executions(workflow_id, started_at DESC);
      CREATE TABLE IF NOT EXISTS credentials (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (workspace_id, k)
      );
    `);
    // Ключ шифрования секретов (токены ботов, ключи ИИ): из переменной окружения или файла рядом с базой.
    const keyFile = path.join(dir, 'secret.key');
    let raw = secret || '';
    if (!raw) {
      if (fs.existsSync(keyFile)) raw = fs.readFileSync(keyFile, 'utf8').trim();
      else { raw = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(keyFile, raw, { mode: 0o600 }); }
    }
    this.key = crypto.createHash('sha256').update(raw).digest();
  }

  // ───── workspaces ─────
  createWorkspace() {
    const id = rid(8), token = rid(32), recoveryKey = 'fp-' + rid(15);
    const now = Date.now();
    this.db.prepare('INSERT INTO workspaces (id, token_hash, recovery_hash, created_at, last_seen) VALUES (?,?,?,?,?)')
      .run(id, sha(token), sha(recoveryKey), now, now);
    return { id, token, recoveryKey };
  }
  workspaceByToken(token: string): string | null {
    const r = this.db.prepare('SELECT id FROM workspaces WHERE token_hash = ?').get(sha(token)) as any;
    return r?.id ?? null;
  }
  restore(recoveryKey: string): { id: string; token: string } | null {
    const r = this.db.prepare('SELECT id FROM workspaces WHERE recovery_hash = ?').get(sha(recoveryKey.trim())) as any;
    if (!r) return null;
    const token = rid(32);
    this.db.prepare('UPDATE workspaces SET token_hash = ?, last_seen = ? WHERE id = ?').run(sha(token), Date.now(), r.id);
    return { id: r.id, token };
  }
  touch(id: string) { this.db.prepare('UPDATE workspaces SET last_seen = ? WHERE id = ?').run(Date.now(), id); }
  purgeInactive(days: number): number {
    const cutoff = Date.now() - days * 86400_000;
    return Number(this.db.prepare('DELETE FROM workspaces WHERE last_seen < ?').run(cutoff).changes);
  }
  countWorkspaces(): number { return Number((this.db.prepare('SELECT COUNT(*) c FROM workspaces').get() as any).c); }

  // ───── workflows ─────
  private row(r: any): Workflow {
    const d = JSON.parse(r.data);
    return { id: r.id, name: r.name, active: !!r.active, nodes: d.nodes, edges: d.edges, createdAt: r.created_at, updatedAt: r.updated_at };
  }
  listWorkflows(ws: string) {
    return (this.db.prepare('SELECT * FROM workflows WHERE workspace_id = ? ORDER BY updated_at DESC').all(ws) as any[]).map(r => {
      const w = this.row(r);
      return { id: w.id, name: w.name, active: w.active, updatedAt: w.updatedAt, nodeCount: w.nodes.length };
    });
  }
  countWorkflows(ws: string): number {
    return Number((this.db.prepare('SELECT COUNT(*) c FROM workflows WHERE workspace_id = ?').get(ws) as any).c);
  }
  getWorkflow(ws: string, id: string): Workflow | null {
    const r = this.db.prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?').get(id, ws);
    return r ? this.row(r) : null;
  }
  saveWorkflow(ws: string, wf: { id: string; name: string; active: boolean; nodes: FlowNode[]; edges: FlowEdge[]; createdAt?: number }): number {
    const now = Date.now();
    const data = JSON.stringify({ nodes: wf.nodes, edges: wf.edges });
    const exists = this.db.prepare('SELECT 1 FROM workflows WHERE id = ? AND workspace_id = ?').get(wf.id, ws);
    if (exists) this.db.prepare('UPDATE workflows SET name = ?, active = ?, data = ?, updated_at = ? WHERE id = ? AND workspace_id = ?').run(wf.name, wf.active ? 1 : 0, data, now, wf.id, ws);
    else this.db.prepare('INSERT INTO workflows (id, workspace_id, name, active, data, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(wf.id, ws, wf.name, wf.active ? 1 : 0, data, wf.createdAt ?? now, now);
    return now;
  }
  deleteWorkflow(ws: string, id: string): boolean {
    return Number(this.db.prepare('DELETE FROM workflows WHERE id = ? AND workspace_id = ?').run(id, ws).changes) > 0;
  }
  activeWorkflows(): (Workflow & { workspaceId: string })[] {
    return (this.db.prepare('SELECT * FROM workflows WHERE active = 1').all() as any[]).map(r => ({ ...this.row(r), workspaceId: r.workspace_id }));
  }

  // ───── hooks (адреса webhook и форм) ─────
  hook(id: string): HookRow | null { return (this.db.prepare('SELECT * FROM hooks WHERE id = ?').get(id) as any) ?? null; }
  /** Назначает каждой webhook/form-ноде уникальный секретный адрес. Возвращает {nodeId: hookId}. */
  syncHooks(ws: string, wfId: string, nodes: FlowNode[]): Record<string, string> {
    const map: Record<string, string> = {};
    this.db.prepare('DELETE FROM hooks WHERE workflow_id = ?').run(wfId);
    for (const n of nodes) {
      if (n.type !== 'webhook' && n.type !== 'form') continue;
      let id = typeof n.params.hookId === 'string' ? n.params.hookId : '';
      const taken = id && this.hook(id);
      if (!/^[A-Za-z0-9_-]{16,40}$/.test(id) || taken) id = rid(14);
      this.db.prepare('INSERT INTO hooks (id, workspace_id, workflow_id, node_id, kind) VALUES (?,?,?,?,?)').run(id, ws, wfId, n.id, n.type);
      n.params.hookId = id;
      map[n.id] = id;
    }
    return map;
  }

  // ───── executions ─────
  saveExecution(ws: string, ex: Execution) {
    this.db.prepare('INSERT OR REPLACE INTO executions (id, workspace_id, workflow_id, trigger, status, started_at, finished_at, data) VALUES (?,?,?,?,?,?,?,?)')
      .run(ex.id, ws, ex.workflowId, ex.trigger, ex.status, ex.startedAt, ex.finishedAt ?? null, JSON.stringify(ex));
    this.db.prepare('DELETE FROM executions WHERE workflow_id = ? AND id NOT IN (SELECT id FROM executions WHERE workflow_id = ? ORDER BY started_at DESC LIMIT 30)').run(ex.workflowId, ex.workflowId);
  }
  listExecutions(ws: string, wfId: string) {
    return (this.db.prepare('SELECT id, trigger, status, started_at, finished_at, data FROM executions WHERE workspace_id = ? AND workflow_id = ? ORDER BY started_at DESC LIMIT 30').all(ws, wfId) as any[])
      .map(r => ({ id: r.id, trigger: r.trigger, status: r.status, startedAt: r.started_at, finishedAt: r.finished_at, error: (JSON.parse(r.data) as Execution).error }));
  }
  getExecution(ws: string, id: string): Execution | null {
    const r = this.db.prepare('SELECT data FROM executions WHERE id = ? AND workspace_id = ?').get(id, ws) as any;
    return r ? JSON.parse(r.data) : null;
  }

  // ───── credentials (шифруются AES-256-GCM) ─────
  setCred(ws: string, k: string, v: string | null) {
    if (!v) { this.db.prepare('DELETE FROM credentials WHERE workspace_id = ? AND k = ?').run(ws, k); return; }
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([c.update(v, 'utf8'), c.final()]);
    const blob = Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
    this.db.prepare('INSERT OR REPLACE INTO credentials (workspace_id, k, v) VALUES (?,?,?)').run(ws, k, blob);
  }
  getCred(ws: string, k: string): string | null {
    const r = this.db.prepare('SELECT v FROM credentials WHERE workspace_id = ? AND k = ?').get(ws, k) as any;
    if (!r) return null;
    try {
      const b = Buffer.from(r.v, 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    } catch { return null; }
  }
  close() { this.db.close(); }
}
