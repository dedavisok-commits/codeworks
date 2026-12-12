import type { CwEvent } from './events.js';
import { ELICITATION_OVER } from './hearEvents.js';
import { HOOK_KINDS } from './normalize.js';
import { carriesOn, stillRunning } from './helperRules.js';

/**
 * Work time: when Claude was actually working, from the hook events CodeWorks already
 * gets. Step timings and estimates count only this time, so nights, idle days and time spent waiting for the owner's
 * answer never inflate them. Pure: fed with events, no clock or I/O of its own.
 *
 * Each session has three flags: a turn is running, helpers (subagents) are running, Claude is waiting for the owner.
 * It is working while a turn or a helper runs and it isn't waiting. A workflow still running when a turn ends counts as
 * a running helper too (held as `workflow:<its id>` among the helpers) until a turn's end no longer lists it.
 * A key `s:<session id>` keeps the spans a session worked; `p:<project>` keeps the spans any session of that project worked (counted once when sessions overlap).
 */

/**
 * STALL_MS: a key that hears nothing for this long stops counting at its last event plus this (a hung session, a missed
 * Stop, one very long command). KEEP_MS: how long spans are kept.
 */
export const STALL_MS = 30 * 60_000, KEEP_MS = 14 * 86_400_000;
export const sessionKey = (id: string) => `s:${id}`, projectKey = (name: string) => `p:${name}`;

export interface ActivityJSON {
  v: 1;
  sessions: Record<string, { project: string; turn: boolean; subs: string[]; waiting: boolean }>;
  keys: Record<string, { closed: Array<[number, number]>; openSince: number | null; lastAt: number }>;
}
type SessionFlags = ActivityJSON['sessions'][string];
type KeySpans = ActivityJSON['keys'][string];

const MAX_SPANS = 3000;
const MAX_SUBS = 50;
/** Spans less than this apart are merged into one. */
const MERGE_MS = 1000;
/** The notification types that mean Claude is waiting for the owner (lib/state.ts uses the same). */
const NEEDS_TYPES = /permission|elicitation|question|input|ask/i;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isWorking = (s: SessionFlags) => (s.turn || s.subs.length > 0) && !s.waiting;
/** How a running workflow is held among a session's helpers. */
const WORKFLOW = 'workflow:';

export class ActivityClock {
  private sessions = new Map<string, SessionFlags>();
  private keys = new Map<string, KeySpans>();

  constructor(json?: ActivityJSON | null) {
    if (!json || json.v !== 1) return;
    for (const [id, s] of Object.entries(json.sessions ?? {})) {
      if (!s || typeof s !== 'object') continue;
      this.sessions.set(id, {
        project: str(s.project), turn: s.turn === true, waiting: s.waiting === true,
        subs: Array.isArray(s.subs) ? s.subs.filter((x): x is string => typeof x === 'string').slice(0, MAX_SUBS) : [],
      });
    }
    for (const [key, k] of Object.entries(json.keys ?? {})) {
      if (!k || typeof k !== 'object' || !isNum(k.lastAt)) continue;
      const closed = (Array.isArray(k.closed) ? k.closed : [])
        .filter((x): x is [number, number] => Array.isArray(x) && isNum(x[0]) && isNum(x[1]) && x[1] > x[0])
        .map(([a, b]): [number, number] => [a, b]).sort((x, y) => x[0] - y[0]).slice(-MAX_SPANS);
      this.keys.set(key, { closed, openSince: isNum(k.openSince) ? k.openSince : null, lastAt: k.lastAt });
    }
  }

  /** Fold in one event. Returns whether anything changed (worth saving). */
  note(e: Pick<CwEvent, 'ts' | 'session_id' | 'project' | 'agent' | 'kind' | 'payload'>): boolean {
    // Hook events only (not usage readings or notes), plus CodeWorks' own "Claude exited unexpectedly".
    if ((!HOOK_KINDS.has(e.kind) && e.kind !== 'cw_session_failed') || !e.session_id || !isNum(e.ts)) return false;
    const p = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as Record<string, unknown>;
    const fresh = !this.sessions.has(e.session_id);
    const s = this.sessions.get(e.session_id) ?? { project: '', turn: false, subs: [], waiting: false };
    this.sessions.set(e.session_id, s);
    const before = JSON.stringify(s);
    const oldProject = s.project;
    if (e.project) s.project = e.project;
    const main = e.agent === 'main';
    const allOff = () => { s.turn = false; s.subs = []; s.waiting = false; };

    switch (e.kind) {
      case 'session_end':
      case 'cw_session_failed':
        allOff();
        break;
      case 'session_start':
        // Auto-compaction restarts the session mid-turn: Claude keeps working.
        if (str(p.source) !== 'compact') allOff();
        break;
      case 'prompt':
        s.turn = true; s.waiting = false;
        break;
      case 'stop':
      case 'stop_failure': {
        s.turn = false; s.waiting = false;
        // Helpers still running in the background go on working after the turn ends; Stop lists them, and a workflow's
        // helpers count as running while it does (lib/helperRules.ts). Any other helper this clock still holds lost its
        // SubagentStop (an interrupted turn), so it stops counting here. A workflow listed as running keeps the clock
        // going by itself, even between its helpers, until a turn's end no longer lists it.
        const r = stillRunning(p);
        if (r) {
          const helpers = s.subs.filter((id) => !id.startsWith(WORKFLOW) && carriesOn(id, r));
          const workflows = r.workflows.slice(0, MAX_SUBS).map((id) => WORKFLOW + id);
          const room = MAX_SUBS - workflows.length;
          s.subs = [...(room > 0 ? helpers.slice(-room) : []), ...workflows];
        }
        break;
      }
      case 'subagent_start': {
        const id = str(p.agent_id);
        if (id && !s.subs.includes(id)) s.subs = [...s.subs, id].slice(-MAX_SUBS);
        break;
      }
      case 'subagent_stop': {
        const id = str(p.agent_id);
        s.subs = s.subs.filter((x) => x !== id);
        break;
      }
      case 'permission_request':
      case 'elicitation':
        s.waiting = true;
        break;
      case 'notification': {
        const type = str(p.notification_type);
        if (type === 'idle_prompt') { s.turn = false; s.waiting = false; }
        else if (ELICITATION_OVER.test(type)) s.waiting = false;
        else if (NEEDS_TYPES.test(type) || (!type && /permission|needs your/i.test(str(p.message)))) s.waiting = true;
        break;
      }
      case 'pre_tool_use':
        s.waiting = main && str(p.tool_name) === 'AskUserQuestion';
        if (main) s.turn = true; // a tool call means a turn is running, even if its prompt was missed
        break;
      case 'post_tool_use':
      case 'tool_failure':
        s.waiting = false;
        if (main) s.turn = true;
        break;
    }

    let changed = fresh || JSON.stringify(s) !== before;
    changed = this.touch(sessionKey(e.session_id), e.ts, isWorking(s)) || changed;
    for (const name of new Set([oldProject, s.project])) if (name) changed = this.touchProject(name, e.ts) || changed;
    return changed;
  }

  /** Milliseconds of work on `key` between `from` and `to`; an open span counts up to now, and to 30 min after its last event at most. */
  workMs(key: string, from: number, to: number, now = Date.now()): number {
    const k = this.keys.get(key);
    if (!k || !(to > from)) return 0;
    let ms = 0;
    for (const [a, b] of k.closed) {
      if (b <= from) continue;
      if (a >= to) break;
      ms += Math.min(b, to) - Math.max(a, from);
    }
    if (k.openSince !== null) {
      const end = Math.min(to, now, k.lastAt + STALL_MS);
      const start = Math.max(k.openSince, from);
      if (end > start) ms += end - start;
    }
    return ms;
  }

  /** Working now: an open span whose last event is less than 30 min old. */
  working(key: string, now = Date.now()): boolean {
    const k = this.keys.get(key);
    return !!k && k.openSince !== null && now - k.lastAt <= STALL_MS;
  }

  /** Close spans that went quiet, forget spans older than 14 days, and drop keys and sessions with nothing left. */
  prune(now = Date.now()): void {
    for (const [key, k] of this.keys) {
      if (k.openSince !== null && now - k.lastAt > STALL_MS) this.close(k, k.lastAt + STALL_MS);
      const cut = now - KEEP_MS;
      let drop = 0;
      while (drop < k.closed.length && k.closed[drop][1] < cut) drop++;
      if (drop) k.closed.splice(0, drop);
      if (k.closed.length > MAX_SPANS) k.closed.splice(0, k.closed.length - MAX_SPANS);
      if (k.openSince === null && k.closed.length === 0 && k.lastAt < cut) this.keys.delete(key);
    }
    for (const id of this.sessions.keys()) {
      const k = this.keys.get(sessionKey(id));
      if (!k || k.lastAt < now - KEEP_MS) this.sessions.delete(id);
    }
  }

  toJSON(): ActivityJSON {
    return {
      v: 1,
      sessions: Object.fromEntries([...this.sessions].map(([id, s]) => [id, { project: s.project, turn: s.turn, subs: [...s.subs], waiting: s.waiting }])),
      keys: Object.fromEntries([...this.keys].map(([key, k]) => [key, { closed: k.closed.map(([a, b]): [number, number] => [a, b]), openSince: k.openSince, lastAt: k.lastAt }])),
    };
  }

  /**
   * Bring a key up to `ts`: a span left open with no event for over 30 min ends 30 min after its last event; then it
   * opens or closes at `ts` to match `working`. `lastAt` is the key's latest sign of life (default: this event).
   */
  private touch(key: string, ts: number, working: boolean, lastAt?: number): boolean {
    let k = this.keys.get(key);
    const fresh = !k;
    if (!k) { k = { closed: [], openSince: null, lastAt: ts }; this.keys.set(key, k); }
    const before = `${k.openSince}|${k.lastAt}|${k.closed.length}|${k.closed.at(-1)?.[1]}`;
    if (k.openSince !== null && ts - k.lastAt > STALL_MS) this.close(k, k.lastAt + STALL_MS);
    // (If the system clock stepped back, a span never ends before its last sign of life or starts inside an earlier one.)
    if (working && k.openSince === null) k.openSince = Math.max(ts, k.closed.at(-1)?.[1] ?? ts);
    else if (!working && k.openSince !== null) this.close(k, Math.max(ts, k.lastAt));
    k.lastAt = working && lastAt !== undefined ? lastAt : Math.max(k.lastAt, ts);
    return fresh || before !== `${k.openSince}|${k.lastAt}|${k.closed.length}|${k.closed.at(-1)?.[1]}`;
  }

  /**
   * A project works while any of its sessions does. A session that has been silent for over 30 min no longer counts,
   * and the project's `lastAt` is the last event of the sessions keeping it working: one session's idle events never
   * stretch another session's hung turn.
   */
  private touchProject(name: string, ts: number): boolean {
    let latest = -Infinity;
    for (const [id, s] of this.sessions) {
      if (s.project !== name || !isWorking(s)) continue;
      const at = this.keys.get(sessionKey(id))?.lastAt ?? -Infinity;
      if (ts - at > STALL_MS) continue;
      latest = Math.max(latest, at);
    }
    const working = latest > -Infinity;
    return this.touch(projectKey(name), ts, working, working ? latest : undefined);
  }

  private close(k: KeySpans, end: number): void {
    const start = k.openSince;
    k.openSince = null;
    if (start === null || !(end > start)) return;
    const last = k.closed.at(-1);
    if (last && start - last[1] < MERGE_MS) last[1] = Math.max(last[1], end);
    else k.closed.push([start, end]);
    if (k.closed.length > MAX_SPANS) k.closed.splice(0, k.closed.length - MAX_SPANS);
  }
}
