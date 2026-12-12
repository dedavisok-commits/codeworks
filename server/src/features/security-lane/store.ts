import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';

/**
 * Security lane: when each project was last checked, so the Error inbox can say "Last security check: never" instead of
 * letting a quiet list pass for a clean one. Kept in the kv table under one key, per project (by real path). It holds times
 * and counts only, never a finding's text (those are rows of the Error inbox).
 */
export interface LaneState {
  /** The last time a /security-review run was recorded as finished (security_finding_add with reviewed), and how many findings it gave. */
  reviewAt?: number;
  reviewCount?: number;
  /** Findings recorded by /security-review calls since the last one that marked a review finished: they are part of the next count. */
  pendingCount?: number;
  /** The last time the pattern check looked at an edit in this project, and the last time it found something. */
  patternAt?: number;
  patternHitAt?: number;
}

export const KV_KEY = 'feature:security-lane:state';
/** The pattern check touches the kv at most this often per project (an edit is frequent; a time to the minute is enough). */
const PATTERN_WRITE_MS = 60_000;
/** Most projects kept (a long-running server meets many throwaway folders). */
const MAX_PROJECTS = 200;

const realOf = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
const clean = (v: unknown): LaneState => {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : undefined);
  return { reviewAt: n(o.reviewAt), reviewCount: n(o.reviewCount) ?? (n(o.reviewAt) ? 0 : undefined), pendingCount: n(o.pendingCount), patternAt: n(o.patternAt), patternHitAt: n(o.patternHitAt) };
};

export class LaneStore {
  private lastWrite = new Map<string, number>();
  constructor(private ctx: Ctx) {}

  private all(): Record<string, LaneState> {
    const raw = this.ctx.kv.get<unknown>(KV_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, LaneState>) : {};
  }
  get(project: string): LaneState {
    const all = this.all();
    return clean(Object.hasOwn(all, realOf(project)) ? all[realOf(project)] : {});
  }
  private put(project: string, change: Partial<LaneState>): void {
    const all = this.all();
    const key = realOf(project);
    const next: Record<string, LaneState> = Object.create(null);
    for (const [k, v] of Object.entries(all)) if (k !== key) next[k] = v;
    next[key] = { ...clean(Object.hasOwn(all, key) ? all[key] : {}), ...change };
    const keys = Object.keys(next);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PROJECTS))) delete next[k];
    this.ctx.kv.set(KV_KEY, next);
  }
  /** A review finished: its count is what this last call recorded plus what the calls before it did. */
  review(project: string, count: number, now = Date.now()): void { this.put(project, { reviewAt: now, reviewCount: (this.get(project).pendingCount ?? 0) + count, pendingCount: undefined }); }
  /** Findings recorded by a /security-review call that did not mark the review finished. */
  found(project: string, count: number): void { if (count > 0) this.put(project, { pendingCount: (this.get(project).pendingCount ?? 0) + count }); }
  /** One edit looked at; `hit` when it found something. Written to the kv at most once a minute per project unless it found something. */
  pattern(project: string, hit: boolean, now = Date.now()): void {
    const key = realOf(project);
    if (!hit && now - (this.lastWrite.get(key) ?? 0) < PATTERN_WRITE_MS) return;
    this.lastWrite.set(key, now);
    this.put(project, { patternAt: now, ...(hit ? { patternHitAt: now } : {}) });
  }
  erase(project: string): void {
    const all = this.all();
    const key = realOf(project);
    if (!Object.hasOwn(all, key)) return;
    const next = { ...all };
    delete next[key];
    this.ctx.kv.set(KV_KEY, next);
  }
}

const stores = new WeakMap<object, LaneStore>();
export function laneStore(ctx: Ctx): LaneStore {
  let s = stores.get(ctx);
  if (!s) { s = new LaneStore(ctx); stores.set(ctx, s); }
  return s;
}
