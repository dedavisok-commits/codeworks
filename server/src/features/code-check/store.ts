import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';

/** What the last scan of a project came to, kept per project (by real path) in the kv table. Times and counts, never a finding's text. */
export interface CheckSummary {
  /** complete: every file went through; partial: some may not have; not-checked: nothing was (the reason says why). */
  state: 'complete' | 'partial' | 'not-checked';
  at: number;
  rules: number;
  files: number;
  findings: number;
  /** Matches over this run's cap of rows (or over the project's cap) that were not recorded. */
  more: number;
  fixed?: number;
  reason: string;
}

export const KV_KEY = 'feature:code-check:state';
const MAX_PROJECTS = 200;
const realOf = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
const STATES = ['complete', 'partial', 'not-checked'];
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);

export function cleanSummary(v: unknown): CheckSummary | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.state !== 'string' || !STATES.includes(o.state) || !num(o.at)) return null;
  return { state: o.state as CheckSummary['state'], at: num(o.at), rules: num(o.rules), files: num(o.files), findings: num(o.findings), more: num(o.more), fixed: num(o.fixed), reason: typeof o.reason === 'string' ? o.reason.slice(0, 600) : '' };
}

export class CodeCheckStore {
  constructor(private ctx: Ctx) {}
  private all(): Record<string, unknown> {
    const raw = this.ctx.kv.get<unknown>(KV_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  }
  get(project: string): CheckSummary | null {
    const all = this.all();
    const k = realOf(project);
    return Object.hasOwn(all, k) ? cleanSummary(all[k]) : null;
  }
  put(project: string, s: CheckSummary): void {
    const k = realOf(project);
    const next: Record<string, unknown> = Object.create(null);
    for (const [key, v] of Object.entries(this.all())) if (key !== k) next[key] = v;
    next[k] = s;
    const keys = Object.keys(next);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_PROJECTS))) delete next[old];
    this.ctx.kv.set(KV_KEY, next);
  }
  erase(project: string): void {
    const all = this.all();
    const k = realOf(project);
    if (!Object.hasOwn(all, k)) return;
    const next = { ...all };
    delete next[k];
    this.ctx.kv.set(KV_KEY, next);
  }
}

const stores = new WeakMap<object, CodeCheckStore>();
export function codeCheckStore(ctx: Ctx): CodeCheckStore {
  let s = stores.get(ctx);
  if (!s) { s = new CodeCheckStore(ctx); stores.set(ctx, s); }
  return s;
}
