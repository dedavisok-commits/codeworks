import type { Ctx } from '../ctx.js';
import { isTestFolder } from '../lib/testRuns.js';
import { projectOf } from '../lib/normalize.js';
import { boxOfSession } from './remote/boxOfSession.js';
import { onTyped } from './typing.js';
import { historyIndex, type HistoryEntry } from './transcripts.js';
import { scanRootsOf } from './projects.js';
import { SIGNIN_PREFIX } from './accounts.js';
import { profile } from '../profile/index.js';

/**
 * "Continue last" opens the session the owner last typed in. Before this,
 * both buttons took the newest conversation on the box, whoever started it, and an automatic mail sweep in another project (every 2 hours or so)
 * usually won, so a morning click started a CodeWorks copy of the sweep's conversation and split it in two.
 *
 * What counts as "typed in" (services/typing.ts noteTyped, which the web app's Send, an answered permission prompt or
 * question, the Terminal window's keystrokes and the phone's "send to Claude" all go through): the owner's own doing.
 * Never Up next's jobs, the Handoff and Error cleanup prompts CodeWorks writes itself (`auto`), or anything in the test
 * project (the e2e run).
 *
 * Kept in the kv store, so the PC and the tablet agree and a restart forgets nothing:
 *   `lastUsed`  { overall?: Entry, byProject: { <project name>: Entry } }
 *   `typedIn`   the ids of the conversations he typed in, newest last, at most 1000
 * A write to the store is at most one per session per 10 s (the memory is always current; a write held back goes out at
 * the end of the wait).
 */

export interface LastEntry {
  /** The Claude conversation's id. */
  sessionId: string;
  cwd: string;
  /** When he last typed in it. */
  at: number;
}
export interface LastUsedState { overall?: LastEntry; byProject: Record<string, LastEntry> }

export const KV_LAST = 'lastUsed';
export const KV_TYPED = 'typedIn';
export const MAX_TYPED = 1000;
export const WRITE_GAP_MS = 10_000;

/** Folders whose conversations nobody types in: an assistant's always-on desks (<assistant>-<job>-desk), and workflow helpers' worktrees. */
export function isAutomaticFolder(cwd: string | undefined): boolean {
  const c = (cwd ?? '').replace(/\/+$/, '');
  return profile().automaticFolders.some((f) => c === f || c.startsWith(f + '/'))
    || c.includes('/.claude/worktrees/');
}

export class LastUsed {
  private state: LastUsedState;
  private typed: string[];
  private wrote = new Map<string, number>();
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;
  private stop: Array<() => void> = [];

  constructor(private ctx: Ctx, private now: () => number = Date.now) {
    const s = ctx.kv.get<Partial<LastUsedState> | null>(KV_LAST, null);
    const entry = (e: unknown): LastEntry | undefined => {
      const x = e as Partial<LastEntry> | null;
      return x && typeof x.sessionId === 'string' && typeof x.cwd === 'string' && typeof x.at === 'number' ? { sessionId: x.sessionId, cwd: x.cwd, at: x.at } : undefined;
    };
    const by: Record<string, LastEntry> = {};
    if (s && typeof s.byProject === 'object' && s.byProject) for (const [k, v] of Object.entries(s.byProject)) { const e = entry(v); if (e) by[k] = e; }
    this.state = { ...(entry(s?.overall) ? { overall: entry(s?.overall) } : {}), byProject: by };
    const t = ctx.kv.get<unknown>(KV_TYPED, []);
    this.typed = Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string').slice(-MAX_TYPED) : [];
  }

  /** Listen for the owner typing and for a session carrying on under a new id (/clear). */
  start(): this {
    this.stop.push(onTyped((tmux, at) => this.note(tmux, at)));
    const onBroadcast = (m: Record<string, unknown>) => { if (m?.t === 'rebind' && typeof m.from === 'string' && typeof m.to === 'string') this.rebind(m.from, m.to); };
    this.ctx.bus.on('broadcast', onBroadcast);
    this.stop.push(() => this.ctx.bus.off('broadcast', onBroadcast));
    return this;
  }

  close(): void {
    for (const f of this.stop.splice(0)) f();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.dirty) this.flush(); // a write held back must not be lost when CodeWorks stops
  }

  get(): LastUsedState { return { ...(this.state.overall ? { overall: { ...this.state.overall } } : {}), byProject: { ...this.state.byProject } }; }
  typedIds(): string[] { return [...this.typed]; }

  /** The owner typed in this session (its tmux name, or its conversation id). Sessions with no view, on a box, or in the test project don't count. */
  note(name: string, at = this.now()): void {
    const v = this.ctx.sessions.get(name);
    if (!v || v.host || isTestFolder(v.cwd, v.host)) return;
    // The sign-in session (Settings › Claude accounts › Sign in) is CodeWorks' own errand in ~, never "the one he works in".
    if (this.ctx.sessions.nameOf(v.id)?.startsWith(SIGNIN_PREFIX)) return;
    const cwd = v.cwd || (v as { launch?: { cwd?: string } }).launch?.cwd || '';
    // The project the way Home and the history list name it (projectOf the folder), else the one the session was started under.
    const project = projectOf(cwd, scanRootsOf(this.ctx.settings.get())) || v.project;
    const e: LastEntry = { sessionId: v.id, cwd, at };
    this.state.overall = e;
    if (project) this.state.byProject[project] = { ...e };
    this.typed = this.typed.filter((x) => x !== v.id);
    this.typed.push(v.id);
    if (this.typed.length > MAX_TYPED) this.typed.splice(0, this.typed.length - MAX_TYPED);
    this.persist(v.id);
  }

  /** A session carried on under a new conversation id: the entries follow it. */
  rebind(from: string, to: string): void {
    let changed = false;
    for (const e of [this.state.overall, ...Object.values(this.state.byProject)]) if (e && e.sessionId === from) { e.sessionId = to; changed = true; }
    const i = this.typed.indexOf(from);
    if (i >= 0) { this.typed = this.typed.filter((x) => x !== to); this.typed.splice(this.typed.indexOf(from), 1, to); changed = true; }
    if (changed) this.persist(to);
  }

  /** At most one write to the store per session per WRITE_GAP_MS; a held-back one goes out when the wait is over. */
  private persist(id: string): void {
    const last = this.wrote.get(id);
    const t = this.now();
    if (last === undefined || t - last >= WRITE_GAP_MS) { this.wrote.set(id, t); this.trim(); this.flush(); return; }
    this.dirty = true;
    if (!this.timer) {
      this.timer = setTimeout(() => { this.timer = null; if (this.dirty) this.flush(); }, WRITE_GAP_MS - (t - last));
      this.timer.unref?.();
    }
  }

  private trim(): void {
    if (this.wrote.size > 2000) for (const k of [...this.wrote.keys()].slice(0, this.wrote.size - 1000)) this.wrote.delete(k);
  }

  /** Write the memory to the store now. */
  flush(): void {
    this.dirty = false;
    this.ctx.kv.set(KV_LAST, this.state);
    this.ctx.kv.set(KV_TYPED, this.typed);
  }

  /**
   * The conversation Continue last should open: for a project (its name) or overall.
   *   1. the recorded one, when its conversation still exists and isn't hidden;
   *   2. else the newest conversation he typed in that isn't hidden;
   *   3. else the newest conversation that isn't hidden, a test, one of an assistant's desks or a workflow helper's.
   * Sign-in sessions ("sign in · <account>") are never any of the three.
   */
  async resolve(project?: string): Promise<HistoryEntry | null> {
    const res = await historyIndex(this.ctx).list({
      project: project || undefined, limit: 500, hideTests: true,
      isHidden: (id, cwd) => this.hidden(id, cwd),
    });
    return this.pick(res.sessions, project ? this.state.byProject[project] : this.state.overall); // newest first; hidden and test rows already left out
  }

  /**
   * Everything Home needs in one pass (one read of the history, not one per project row): the overall answer and one for
   * every project that has a conversation or a record. Each is what resolve(project) would give; null when there is none.
   */
  async resolveAll(): Promise<{ byProject: Record<string, HistoryEntry | null>; overall: HistoryEntry | null }> {
    const res = await historyIndex(this.ctx).list({ uncapped: true, hideTests: true, isHidden: (id, cwd) => this.hidden(id, cwd) });
    const rows = res.sessions;
    const groups = new Map<string, typeof rows>();
    for (const r of rows) if (r.project) { const g = groups.get(r.project); if (g) g.push(r); else groups.set(r.project, [r]); }
    const byProject: Record<string, HistoryEntry | null> = {};
    for (const name of new Set([...groups.keys(), ...Object.keys(this.state.byProject)])) byProject[name] = this.pick(groups.get(name) ?? [], this.state.byProject[name]);
    return { byProject, overall: this.pick(rows, this.state.overall) };
  }

  private hidden(id: string, cwd: string): boolean {
    return this.ctx.sessions.isHiddenRow(id, cwd, () => boxOfSession(this.ctx, id));
  }

  private pick(all: HistoryEntry[], rec: LastEntry | undefined): HistoryEntry | null {
    const rows = all.filter((r) => !isSignin(this.ctx, r.id));
    const recorded = rec && rows.find((r) => r.id === rec.sessionId);
    if (recorded) return recorded;
    const typedSet = new Set(this.typed);
    const typed = rows.find((r) => typedSet.has(r.id));
    if (typed) return typed;
    return rows.find((r) => !isAutomatic(this.ctx, r)) ?? null;
  }
}

function isSignin(ctx: Pick<Ctx, 'sessions'>, id: string): boolean {
  return ctx.sessions.nameOf(id)?.startsWith(SIGNIN_PREFIX) === true;
}

function isAutomatic(ctx: Pick<Ctx, 'sessions'>, r: HistoryEntry): boolean {
  const name = ctx.sessions.nameOf(r.id) ?? '';
  const prefix = profile().automaticSessionPrefix;
  return (!!prefix && (name.startsWith(prefix) || r.title.startsWith(prefix))) || isAutomaticFolder(r.cwd);
}

const byCtx = new WeakMap<object, LastUsed>();
/** This CodeWorks' last-used memory (one per ctx). It starts listening with start() (plugins.ts startServices). */
export function lastUsed(ctx: Ctx): LastUsed {
  let l = byCtx.get(ctx);
  if (!l) { l = new LastUsed(ctx); byCtx.set(ctx, l); }
  return l;
}
