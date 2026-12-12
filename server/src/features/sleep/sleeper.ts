import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { idleSince, isDesk, listsHoldOf, paneHoldOf, sessionHoldOf } from '../../services/idleHolds.js';
import { sessionLocks } from '../../services/sessionLocks.js';
import { inputBoxEmpty, sendText } from '../../services/submit.js';
import { parseMeminfo } from '../../services/system.js';
import { transcriptFor } from '../../services/transcripts.js';
import { typedAt } from '../../services/typing.js';
import { claudeWorking } from '../../services/upNext.js';
import type { FeatureHandle } from '../types.js';
import type { SleepSettings } from './settings.js';
import { HOLD_TEXT, type SleepHold } from './words.js';

/**
 * Sleep: a session that has sat idle gives its memory back and comes back when someone answers it. It closes the
 * way the End button does (Sessions.sleepSession), keeps the conversation on disk and its launch settings in CodeWorks'
 * own database, and wakes with the same conversation (Sessions.wakeSession). Every keep-open check of Helper sessions is
 * asked again (services/idleHolds.ts), plus: a pin, no attached terminal, no repeating task, not a desk, not a helper.
 * A check that can't be made keeps the session awake.
 */

/** Pins: sessions the owner keeps awake (kv `sleep:pins`, by session id). */
const PINS = 'sleep:pins';
export const CHECK_EVERY_MS = Number(process.env.CW_SLEEP_CHECK_MS) > 0 ? Number(process.env.CW_SLEEP_CHECK_MS) : 30_000;
/** Signs on the screen of a repeating or scheduled task. Honest limit: only what the screen shows; Help says so. */
const LOOP_ON_SCREEN = /(\/loop\b|ScheduleWakeup|scheduled (task|wake|job)|cron (job|task)|Looping every|next run in)/i;

export type Verdict = { ok: true } | { ok: false; why: SleepHold; text: string };
const no = (why: SleepHold): Verdict => ({ ok: false, why, text: HOLD_TEXT[why] });

export class Sleeper {
  now: () => number = Date.now;
  private timer: NodeJS.Timeout | null = null;
  /** Set by stop() (the feature turned off): a look under way sleeps no more sessions. */
  private stopped = false;
  private looking = false;
  private wakeFailed = new Map<string, number>();
  private waking = new Set<string>();
  /** Test hook: how long a woken session may take to show its input line. */
  readyWaitMs = 90_000;
  readyPollMs = 1000;
  /** Test hook: where available memory is read from. */
  meminfo: () => string = () => fs.readFileSync('/proc/meminfo', 'utf8');

  constructor(private readonly ctx: Ctx, private readonly f: FeatureHandle<SleepSettings>) {}

  /* ---- pins ---- */
  pins(): Record<string, true> {
    const p = this.ctx.kv.get<unknown>(PINS, {});
    return p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, true> : {};
  }
  setPin(id: string, pinned: boolean): void {
    const p = this.pins();
    if (pinned) p[id] = true; else delete p[id];
    this.ctx.kv.set(PINS, p);
  }

  /* ---- the checks ---- */

  /**
   * Whether this session may sleep now. `idleMs`: how long it must have been idle (0 for the owner's own Sleep now). `mine`:
   * this look holds the session's lock itself. Cheapest first; the screen last (hooks can be missed).
   */
  async verdict(id: string, idleMs: number, mine = false): Promise<Verdict> {
    const v = this.ctx.sessions.get(id);
    if (!v) return no('not-running');
    if (v.asleep) return no('asleep');
    const name = v.tmux;
    if (!name || v.status === 'done') return no('not-running');
    if (v.source !== 'codeworks') return no('not-codeworks');
    if (this.ctx.sessions.starterOf(v.id)) return no('helper');
    if (this.pins()[v.id]) return no('pinned');
    const cheap = sessionHoldOf(v, {
      now: this.now(), idleMs, typedAt: typedAt(name), locked: !mine && sessionLocks.has(name), desk: isDesk(this.ctx, v),
      ownHelpers: this.ctx.sessions.runningHelpers().filter((h) => h.rec.byId === v.id && !h.rec.kept).length,
    });
    if (cheap) return no(cheap === 'too-soon' && idleMs > 0 ? 'too-soon-timer' : cheap);
    const lists = listsHoldOf(this.ctx, v);
    if (lists) return no(lists);
    const pane = await paneHoldOf(this.ctx, v, name, { plain: 'terminal-open' });
    if (pane) return no(pane);
    try {
      const screen = await this.ctx.tmux.screen(name);
      if (LOOP_ON_SCREEN.test(screen.split('\n').slice(-80).join('\n'))) return no('loop');
    } catch { return no('cannot-tell'); }
    if (!transcriptFor(this.ctx, v.id)) return no('no-conversation');
    return { ok: true };
  }

  /* ---- sleeping ---- */

  /** Put one session to sleep after the checks, with the session locked so nothing types into it meanwhile. */
  async sleep(id: string, o: { auto?: boolean; idleMs?: number } = {}): Promise<Verdict> {
    const idleMs = o.idleMs ?? 0;
    const first = await this.verdict(id, idleMs);
    if (!first.ok) return first;
    const v0 = this.ctx.sessions.get(id)!;
    const name = v0.tmux!;
    // Nothing types into a session CodeWorks is closing, and anything that changed during the look above keeps it awake.
    if (sessionLocks.has(name)) return no('busy');
    sessionLocks.add(name);
    try {
      const again = await this.verdict(id, idleMs, true);
      if (!again.ok) return again;
      const v = this.ctx.sessions.get(id);
      if (!v || v.tmux !== name) return no('not-running');
      if (o.auto && !this.timerOn()) return no('timer-off');
      await this.ctx.sessions.sleepSession(name, (sid) => !!transcriptFor(this.ctx, sid), { auto: o.auto });
      return { ok: true };
    } finally { sessionLocks.delete(name); }
  }

  /* ---- waking ---- */

  /** Wake a sleeping session; with `text`, then type it as a message once Claude's input line is ready. */
  async wake(id: string, text?: string): Promise<{ tmux: string; sent?: boolean; warning?: string }> {
    const r = await this.ctx.sessions.wakeSession(id);
    this.wakeFailed.delete(id);
    this.waitingToWake.delete(id);
    if (!text) return { tmux: r.tmux };
    const ready = await this.waitReady(r.tmux);
    if (!ready) return { tmux: r.tmux, sent: false, warning: "It woke, but Claude's input line wasn't ready in time (it may be asking something). Your message was not typed; send it again." };
    // One thing types into a session at a time: wait for Up next (or anything else) to let go, take the lock only if it is free,
    // and give back only what was taken.
    for (let waited = 0; sessionLocks.has(r.tmux) && waited < 10_000; waited += 100) await new Promise((res) => setTimeout(res, Math.min(100, this.readyPollMs)));
    if (sessionLocks.has(r.tmux)) return { tmux: r.tmux, sent: false, warning: 'It woke, but CodeWorks is busy typing in it (a job from Up next). Your message was not typed; send it again.' };
    sessionLocks.add(r.tmux);
    try {
      // The pane may have changed hands while we waited.
      if (this.ctx.sessions.get(id)?.tmux !== r.tmux) return { tmux: r.tmux, sent: false, warning: 'It woke, but its terminal changed before your message could be typed. Your message was not typed; send it again.' };
      const sent = await sendText(this.ctx.tmux, r.tmux, text, { submit: true, dismiss: false });
      if (!sent.ok) return { tmux: r.tmux, sent: false, warning: sent.error };
      this.ctx.sessions.markAnswered(r.tmux);
      return { tmux: r.tmux, sent: sent.sent, ...(sent.sent ? {} : { warning: "Your message is in Claude's input line but didn't send. Look at the Terminal window." }) };
    } finally { sessionLocks.delete(r.tmux); }
  }

  private async waitReady(tmux: string): Promise<boolean> {
    const end = Date.now() + this.readyWaitMs;
    for (;;) {
      try {
        const s = await this.ctx.tmux.screen(tmux);
        if (inputBoxEmpty(s) === true && !claudeWorking(s)) return true;
      } catch { /* not up yet */ }
      if (Date.now() >= end) return false;
      await new Promise((r) => setTimeout(r, this.readyPollMs));
    }
  }

  /** Sleeping sessions with a due job that the person did not line up: they wait for the person's Wake (memory only; Up next refreshes it each look). */
  private waitingToWake = new Set<string>();
  waiting(): string[] { return [...this.waitingToWake]; }
  setPending = (id: string, on: boolean): void => { if (on) this.waitingToWake.add(id); else this.waitingToWake.delete(id); };

  /** Up next's wake (a job the person lined up came due): once at a time per session, and not again for a minute after a failure. */
  wakeSoon = (id: string): void => {
    const failed = this.wakeFailed.get(id);
    if (this.waking.has(id) || (failed !== undefined && Date.now() - failed < 60_000)) return;
    this.waking.add(id);
    void this.wake(id).catch((e) => { this.wakeFailed.set(id, Date.now()); console.error(`Sleep: could not wake ${id}:`, (e as Error).message); }).finally(() => this.waking.delete(id));
  };

  /* ---- the timer ---- */

  /** Whether the timer may still sleep sessions: the feature on, its timer ticked and not stopped (asked again before each one). */
  private timerOn(): boolean { return !this.stopped && this.f.isOn() && this.f.settings().auto; }

  /** One look: with the timer on, sleep the sessions that have been idle long enough (the idlest only, when memory is the test). */
  async look(): Promise<string[]> {
    if (this.looking) return [];
    const s = this.f.settings();
    if (!s.auto) return [];
    this.looking = true;
    const slept: string[] = [];
    try {
      const idleMs = s.idleMinutes * 60_000;
      let short = true;
      if (s.memoryUnderPercent !== null) {
        try { const m = parseMeminfo(this.meminfo()); short = m.totalKb > 0 && (m.availableKb / m.totalKb) * 100 < s.memoryUnderPercent; } catch { short = false; }
      }
      if (!short) return [];
      const candidates = this.ctx.sessions.list()
        .filter((v: SessionView) => v.tmux && !v.asleep && !v.host && v.status === 'idle')
        .map((v) => ({ v, idle: this.now() - idleSince(v, typedAt(v.tmux)) }))
        .filter((c) => c.idle >= idleMs)
        .sort((a, b) => b.idle - a.idle);
      for (const { v } of candidates) {
        if (!this.timerOn()) break; // turned off while this look was under way: the rest stay awake
        try {
          const r = await this.sleep(v.id, { auto: true, idleMs });
          if (r.ok) { slept.push(v.id); if (s.memoryUnderPercent !== null) break; }
        } catch (e) { console.error(`Sleep: could not sleep ${v.id}:`, (e as Error).message); } // it stays awake; the next look tries again
      }
    } finally { this.looking = false; }
    return slept;
  }

  start(): void {
    this.stopped = false;
    if (this.timer) return;
    this.timer = setInterval(() => void this.look().catch(() => undefined), CHECK_EVERY_MS);
    this.timer.unref();
  }
  stop(): void { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = null; }
}

const byCtx = new WeakMap<object, Sleeper>();
/** This CodeWorks' sleeper (one per ctx). */
export function sleeperFor(ctx: Ctx, f: FeatureHandle<SleepSettings>): Sleeper {
  let s = byCtx.get(ctx);
  if (!s) { s = new Sleeper(ctx, f); byCtx.set(ctx, s); }
  return s;
}
