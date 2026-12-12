import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';

/**
 * Secret scan: what CodeWorks keeps, all in its own database (the kv table), never in the project: the per-install key the
 * fingerprints are made with, and per project the findings of the last blocked actions (rule, file, line, fingerprint: never a
 * value) and the fingerprints the owner allowed. The allow list is the owner's alone to change (routes.ts, person-only), and a
 * session can't edit a project file to allow itself, because the list is not in the project.
 */
export const KEY_KV = 'feature:secret-scan:key';
export const STATE_KV = 'feature:secret-scan:state';
/** The findings of a project's last MAX_STOPS stops are kept (a stop: one blocked commit or push, its findings share a time), at most MAX_RECENT in all (well over one stop's MAX_FINDINGS). */
export const MAX_STOPS = 30;
export const MAX_RECENT = 300;
export const MAX_ALLOWED = 200;
const MAX_PROJECTS = 200;

export interface Recent { fingerprint: string; rule: string; title: string; file: string; line: number; action: 'commit' | 'push'; at: number }
export interface Allowed { fingerprint: string; rule: string; file: string; at: number }
export interface ProjectState { recent: Recent[]; allowed: Allowed[] }

const realOf = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
const str = (x: unknown, n: number) => (typeof x === 'string' ? x.slice(0, n) : '');
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
const FP = /^[0-9a-f]{12}$/;

/** The newest findings (they are kept newest last) of the last MAX_STOPS stops, at most MAX_RECENT. */
function lastStops<T extends { at: number }>(list: T[]): T[] {
  const stops = new Set<number>();
  let keep = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const at = list[i].at;
    if (!stops.has(at)) { if (stops.size >= MAX_STOPS) break; stops.add(at); }
    if (keep >= MAX_RECENT) break;
    keep++;
  }
  return list.slice(list.length - keep);
}

export function cleanState(v: unknown): ProjectState {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const list = (x: unknown): Array<Record<string, unknown>> => (Array.isArray(x) ? x.filter((e): e is Record<string, unknown> => !!e && typeof e === 'object') : []);
  return {
    recent: lastStops(list(o.recent).filter((e) => FP.test(str(e.fingerprint, 20))).slice(-MAX_RECENT).map((e): Recent => ({ fingerprint: str(e.fingerprint, 12), rule: str(e.rule, 60), title: str(e.title, 120), file: str(e.file, 1000), line: num(e.line), action: e.action === 'push' ? 'push' : 'commit', at: num(e.at) }))),
    allowed: list(o.allowed).filter((e) => FP.test(str(e.fingerprint, 20))).slice(-MAX_ALLOWED).map((e) => ({ fingerprint: str(e.fingerprint, 12), rule: str(e.rule, 60), file: str(e.file, 1000), at: num(e.at) })),
  };
}

export class SecretStore {
  constructor(private ctx: Ctx) {}
  /** The key fingerprints are made with: random, made once, never shown. */
  key(): Buffer {
    const have = this.ctx.kv.get<unknown>(KEY_KV, '');
    if (typeof have === 'string' && /^[0-9a-f]{64}$/.test(have)) return Buffer.from(have, 'hex');
    const made = crypto.randomBytes(32).toString('hex');
    this.ctx.kv.set(KEY_KV, made);
    return Buffer.from(made, 'hex');
  }
  private all(): Record<string, unknown> {
    const raw = this.ctx.kv.get<unknown>(STATE_KV, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  }
  get(project: string): ProjectState {
    const all = this.all();
    const k = realOf(project);
    return cleanState(Object.hasOwn(all, k) ? all[k] : {});
  }
  private put(project: string, s: ProjectState): void {
    const k = realOf(project);
    const next: Record<string, unknown> = Object.create(null);
    for (const [key, v] of Object.entries(this.all())) if (key !== k) next[key] = v;
    next[k] = s;
    const keys = Object.keys(next);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_PROJECTS))) delete next[old];
    this.ctx.kv.set(STATE_KV, next);
  }
  allowedSet(project: string): Set<string> { return new Set(this.get(project).allowed.map((a) => a.fingerprint)); }
  /** Remember what was just blocked (newest last; the same fingerprint moves to the end). */
  noteBlocked(project: string, found: Recent[]): void {
    if (!found.length) return;
    const s = this.get(project);
    const fps = new Set(found.map((f) => f.fingerprint));
    this.put(project, { ...s, recent: lastStops([...s.recent.filter((r) => !fps.has(r.fingerprint)), ...found]) });
  }
  allow(project: string, a: Allowed): boolean {
    const s = this.get(project);
    if (s.allowed.some((x) => x.fingerprint === a.fingerprint)) return false;
    this.put(project, { ...s, allowed: [...s.allowed, a].slice(-MAX_ALLOWED), recent: s.recent.filter((r) => r.fingerprint !== a.fingerprint) });
    return true;
  }
  unallow(project: string, fingerprint: string): boolean {
    const s = this.get(project);
    if (!s.allowed.some((x) => x.fingerprint === fingerprint)) return false;
    this.put(project, { ...s, allowed: s.allowed.filter((x) => x.fingerprint !== fingerprint) });
    return true;
  }
  erase(project: string): void {
    const all = this.all();
    const k = realOf(project);
    if (!Object.hasOwn(all, k)) return;
    const next = { ...all };
    delete next[k];
    this.ctx.kv.set(STATE_KV, next);
  }
}

const stores = new WeakMap<object, SecretStore>();
export function secretStore(ctx: Ctx): SecretStore {
  let s = stores.get(ctx);
  if (!s) { s = new SecretStore(ctx); stores.set(ctx, s); }
  return s;
}
