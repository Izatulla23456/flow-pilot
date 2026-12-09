import type { Workflow } from '../shared/types';
import type { Store } from './db';

const UNIT_MS: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** Запускает включённые схемы с нодой «По расписанию». Время хранится в памяти и пересчитывается при изменении схем. */
export class Scheduler {
  private jobs = new Map<string, { nextAt: number; intervalMs: number; ws: string; wfId: string; nodeId: string }>();
  private timer?: NodeJS.Timeout;

  constructor(
    private store: Store,
    private run: (ws: string, wf: Workflow, nodeId: string) => Promise<unknown>,
    private cfg: { minMs: number; scale: number; tickMs?: number }
  ) {}

  intervalFor(p: Record<string, any>): number {
    const every = Math.max(1, Number(p.every) || 1);
    return Math.max(this.cfg.minMs, Math.round(every * (UNIT_MS[p.unit] || UNIT_MS.minutes) * this.cfg.scale));
  }

  rebuild() {
    const next = new Map<string, { nextAt: number; intervalMs: number; ws: string; wfId: string; nodeId: string }>();
    for (const wf of this.store.activeWorkflows()) {
      for (const n of wf.nodes) {
        if (n.type !== 'schedule') continue;
        const key = `${wf.id}:${n.id}`;
        const intervalMs = this.intervalFor(n.params);
        const old = this.jobs.get(key);
        next.set(key, { intervalMs, ws: wf.workspaceId, wfId: wf.id, nodeId: n.id, nextAt: old && old.intervalMs === intervalMs ? old.nextAt : Date.now() + intervalMs });
      }
    }
    this.jobs = next;
  }

  start() {
    this.rebuild();
    this.timer = setInterval(() => this.tick(), this.cfg.tickMs ?? 5000);
    this.timer.unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); }

  private tick() {
    const now = Date.now();
    for (const job of this.jobs.values()) {
      if (job.nextAt > now) continue;
      job.nextAt = now + job.intervalMs;
      const wf = this.store.getWorkflow(job.ws, job.wfId);
      if (!wf || !wf.active) continue;
      this.run(job.ws, wf, job.nodeId).catch(() => { /* ошибка уже записана в историю запусков */ });
    }
  }
}
