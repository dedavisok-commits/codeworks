import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';

/**
 * Log monitors: the per-project switch (kept in CodeWorks' own database, never in the project folder, where a session could flip
 * it) and the per-session state of the notes (in memory: a restart gives a session a fresh cursor, so it never opens with a
 * backlog). The switch is off for every project until the owner turns it on.
 */
export const KV_KEY = 'feature:log-monitors:projects';
const MAX_PROJECTS = 500;
const realOf = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };

export class MonitorStore {
  constructor(private ctx: Ctx) {}
  private all(): Record<string, true> {
    const raw = this.ctx.kv.get<unknown>(KV_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, true>) : {};
  }
  isOn(project: string): boolean { return Object.hasOwn(this.all(), realOf(project)); }
  set(project: string, on: boolean): void {
    const k = realOf(project);
    const next: Record<string, true> = Object.create(null);
    for (const key of Object.keys(this.all())) if (key !== k) next[key] = true;
    if (on) next[k] = true;
    const keys = Object.keys(next);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_PROJECTS))) delete next[old];
    this.ctx.kv.set(KV_KEY, next);
  }
  erase(project: string): void { this.set(project, false); }
}

const stores = new WeakMap<object, MonitorStore>();
export function monitorStore(ctx: Ctx): MonitorStore {
  let s = stores.get(ctx);
  if (!s) { s = new MonitorStore(ctx); stores.set(ctx, s); }
  return s;
}

/** What a session was last told, and when it may be asked and told again. */
export interface SessionNotes {
  /** Errors last seen after this time are the news. */
  cursor: number;
  askedAt: number;
  notedAt: number;
  /** When the notes of the last hour were sent. */
  sent: number[];
  /** The errors already told about: id → the time it was last seen when it was. One is told again only when it was seen after that. */
  told: Map<number, number>;
}
