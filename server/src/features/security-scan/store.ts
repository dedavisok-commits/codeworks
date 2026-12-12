import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import { EFFORTS, SCOPES, type Effort, type Scope } from './text.js';

/**
 * Security scan: the last scan CodeWorks started in each project (when, how far, in which session), kept in the kv table by real
 * path. It holds no finding text; the findings stay in the report folder in the project and, once read, as Error inbox rows.
 */
export interface ScanState {
  at?: number;
  scope?: Scope;
  effort?: Effort;
  sessionId?: string;
  /** The report folder last read, and when. */
  folder?: string;
  readAt?: number;
  /** How many findings that read held. */
  count?: number;
}

export const KV_KEY = 'feature:security-scan:state';
const MAX_PROJECTS = 200;
const realOf = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };

const clean = (v: unknown): ScanState => {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : undefined);
  const s = (x: unknown, max: number) => (typeof x === 'string' && x.length <= max ? x : undefined);
  return {
    at: n(o.at), scope: SCOPES.find((x) => x === o.scope), effort: EFFORTS.find((x) => x === o.effort), sessionId: s(o.sessionId, 64),
    folder: s(o.folder, 80), readAt: n(o.readAt), count: typeof o.count === 'number' && Number.isSafeInteger(o.count) && o.count >= 0 ? o.count : undefined,
  };
};

export class ScanStore {
  constructor(private ctx: Ctx) {}
  private all(): Record<string, unknown> {
    const raw = this.ctx.kv.get<unknown>(KV_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  }
  get(project: string): ScanState {
    const all = this.all();
    const key = realOf(project);
    return clean(Object.hasOwn(all, key) ? all[key] : {});
  }
  put(project: string, change: Partial<ScanState>): void {
    const all = this.all();
    const key = realOf(project);
    const next: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(all)) if (k !== key) next[k] = v;
    next[key] = { ...clean(Object.hasOwn(all, key) ? all[key] : {}), ...change };
    const keys = Object.keys(next);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PROJECTS))) delete next[k];
    this.ctx.kv.set(KV_KEY, next);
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

const stores = new WeakMap<object, ScanStore>();
export function scanStore(ctx: Ctx): ScanStore {
  let s = stores.get(ctx);
  if (!s) { s = new ScanStore(ctx); stores.set(ctx, s); }
  return s;
}
