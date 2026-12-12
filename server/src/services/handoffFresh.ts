import type { Ctx } from '../ctx.js';
import { dialogOpen, inputBoxEmpty, sendText, type Typist } from './submit.js';
import { sessionLocks, sessionLockWhy } from './sessionLocks.js';
import { onTyped, realSentAt, realTypedAt, typedAt } from './typing.js';
import { TYPED_QUIET_MS } from './upNext.js';
import { boxOfView } from './remote/sessionBox.js';
import type { CwEvent } from '../lib/events.js';
import type { FreshHandoff, FreshWaiting, SessionHandoff, SessionView } from '../lib/state.js';
import { owner } from '../lib/owner.js';
import { checkHolds } from '../features/handoff-check/hold.js';
import { FIX_START, FIX_WINDOW_MS } from '../features/handoff-check/words.js';

/**
 * Handoff, "Continue here, fresh" (the owner's Future idea): a long session pays for its whole history on every turn, so
 * instead of leaving him to move to a new session, CodeWorks clears this very one. Once the handoff file is written and
 * Claude's turn has ended, it types /clear into the session and then, as the new conversation's first message, the words
 * that send Claude to read the file. Same tab, same windows and checklist (the worksheet follows /clear); the old
 * conversation stays on disk for Resume.
 *
 * Its typing is CodeWorks' own: it goes straight through sendText and never through noteTyped, so it never counts as
 * the owner typing (Up next's quiet minute, "the session you last typed in").
 */

/** How long to wait for the new conversation after /clear before giving up (a warning is logged and the web shows it). */
export const CLEAR_WAIT_MS = 60_000;
/** After this long without a sign of the new conversation (its start hook), a prompt that is back is taken as proof enough. */
export const CLEAR_SIGN_MS = 15_000;
/**
 * A fresh handoff left `clearing` this long past the wait for the new conversation, with no run of ours in flight, was cut
 * short by a CodeWorks restart (the views, handoff included, are saved and come back; the run does not).
 */
export const RESTART_MARGIN_MS = 30_000;
/** How often the screen and the session are looked at while waiting. */
const POLL_MS = 500;
/** Typing that found no way in (a question covering the input line) is tried again at the next look this many times. */
const MAX_TRIES = 5;
/** How long CodeWorks watches for a handoff (routes/handoffs.ts HANDOFF_WATCH_MS, the same day). */
const WATCH_MS = 24 * 3600_000;
/** Why a fresh handoff was called off when the owner carried on in the session after the handoff was asked for. */
const TYPED_AFTER = "you carried on in the session after the handoff was asked for, so CodeWorks didn't clear it (that would have wiped what you just said).";
/** Most of a session's prompts and turn ends read back from the event store at one look. */
const EVENTS_READ = 200;
/** The Handoff request's own first words (web/src/win/parts/handoff.ts handoffPrompt, both ways): CodeWorks' words, not the owner's. */
const requestStart = () => `Handoff, please (${owner()} pressed Handoff in CodeWorks)`;

/**
 * The first message of the cleared session. The same words as the web app's fromHandoffPrompt (web/src/win/parts/handoff.ts):
 * this is its twin on the server, change both together.
 */
export const fromHandoffPrompt = (file: string) =>
  `Read ${/\s/.test(file) ? `"${file}"` : file} first: it is the handoff from the session before this one. Carry on from where it stops, starting with its next steps.`;

export interface HandoffFreshOptions {
  now?: () => number;
  /** The terminal a session's pane lives in (tests give a stand-in). */
  termOf?: (v: SessionView) => Typist;
  sleep?: (ms: number) => Promise<unknown>;
  clearWaitMs?: number;
  clearSignMs?: number;
  pollMs?: number;
}

export class HandoffFresh {
  private readonly now: () => number;
  private readonly termOf: (v: SessionView) => Typist;
  private readonly sleep: (ms: number) => Promise<unknown>;
  private readonly clearWaitMs: number;
  private readonly clearSignMs: number;
  private readonly pollMs: number;
  /** Sessions being cleared right now, so a second look never starts a second run. */
  private readonly inflight = new Set<string>();
  /** Tries that found no way in, by session and request. */
  private readonly tries = new Map<string, number>();

  constructor(private readonly ctx: Ctx, o: HandoffFreshOptions = {}) {
    this.now = o.now ?? Date.now;
    this.termOf = o.termOf ?? (() => ctx.tmux);
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.clearWaitMs = o.clearWaitMs ?? CLEAR_WAIT_MS;
    this.clearSignMs = o.clearSignMs ?? CLEAR_SIGN_MS;
    this.pollMs = o.pollMs ?? POLL_MS;
  }

  /**
   * The owner sent a message of his own to a session (services/typing.ts noteTyped `sent`: a Send, the phone's "Send now"):
   * when a fresh handoff is waiting there, it is marked on the handoff itself (`saidAt`, saved with the session), so it is
   * never cleared over that message, a CodeWorks restart in between included. Answers and keys don't come here.
   */
  noteSaid(tmuxName: string, at: number): void {
    const v = this.ctx.sessions.get(tmuxName);
    const h = v?.handoff;
    if (!v || !h || h.mode !== 'fresh' || h.next || h.saidAt !== undefined || at <= h.askedAt) return;
    if (h.fresh && h.fresh.state !== 'waiting') return; // clearing (Sends are turned away meanwhile), done or failed
    this.ctx.sessions.setHandoff(v.id, { ...h, saidAt: at });
  }

  /** A fresh handoff still to carry out: written, not yet cleared, failed or done (it may be `waiting` for the input line). */
  private pending(v: SessionView, now: number): SessionHandoff | null {
    const h = v.handoff;
    if (!h || h.mode !== 'fresh' || !h.writtenAt || h.next || (h.fresh && h.fresh.state !== 'waiting')) return null;
    if (boxOfView(v) || !v.tmux || now - h.askedAt > WATCH_MS) return null;
    return h;
  }

  /** This session's main-thread events of one kind newer than `since`, oldest first, from the event store (kept across restarts). */
  private eventsSince(id: string, kind: string, since: number): CwEvent[] {
    try { return this.ctx.events.query({ session: id, kind, limit: EVENTS_READ }).filter((e) => e.agent === 'main' && e.ts > since); } catch { return []; }
  }

  /**
   * The first end of Claude's turn after the file was written: kept on the handoff once known (`turnEndAt`), else the
   * earliest Stop the event store holds since then, else the session's last turn end when it came after the file.
   */
  private firstEnd(v: SessionView, h: SessionHandoff): number | undefined {
    if (h.turnEndAt !== undefined || h.writtenAt === undefined) return h.turnEndAt;
    const stop = this.eventsSince(v.id, 'stop', h.writtenAt - 1)[0]?.ts;
    const at = stop ?? (v.turnEndedAt !== undefined && v.turnEndedAt >= h.writtenAt ? v.turnEndedAt : undefined);
    if (at !== undefined) this.setFresh(v.id, h, h.fresh, { turnEndAt: at });
    return at;
  }

  /**
   * The owner carried on in the session after the handoff was asked for (a fresh handoff never clears over
   * something he said after asking for it). /clear would wipe that from the conversation's context, so the handoff is
   * called off rather than waited out. Any one of these, all but the last read from what CodeWorks keeps across restarts:
   *  - he sent a message of his own (noteSaid's `saidAt`, or a Send this run of CodeWorks saw);
   *  - a prompt reached Claude that is neither CodeWorks' Handoff request nor a background task's report (its
   *    UserPromptSubmit, in the event store), however it got there (the terminal, a queued message);
   *  - Claude's turn ended again after the handoff turn's end, with no prompt heard in between (something CodeWorks
   *    didn't hear started it; a turn a background task's report started doesn't count, nor a Stop hook sending Claude on);
   *  - he really typed in the session after the handoff turn ended (services/typing.ts realTypedAt: not an auto send, a
   *    draft in the message box, or a mouse click).
   * Answering a question or permission Claude asks while it writes the handoff isn't carrying on: answers aren't prompts,
   * and keys only count after the turn's end.
   */
  private carriedOn(v: SessionView, h: SessionHandoff): boolean {
    if (h.saidAt !== undefined) return true;
    const sent = realSentAt(v.tmux);
    if (sent !== undefined && sent > h.askedAt) return true;
    const prompts = this.eventsSince(v.id, 'prompt', h.askedAt);
    const words = (e: CwEvent) => {
      const p = (e.payload ?? {}) as { prompt?: unknown };
      return typeof p.prompt === 'string' ? p.prompt.trimStart() : e.summary.replace(/^Prompt: /, '');
    };
    const report = (e: CwEvent) => words(e).startsWith('<task-notification>') || /^Background task /.test(e.summary);
    // Only the request's own opening words: a message of his that merely names the file is still his.
    const ours = (e: CwEvent) => words(e).startsWith(requestStart());
    // The cold-start check's "Ask Claude to fix it" (features/handoff-check/): CodeWorks' own prompt, typed on the person's press
    // and recorded (check.fixAts). Only a prompt that opens with those words, soon after a recorded press, is excused, and the
    // one Stop that ends its turn; anything else the person says still calls the clear off.
    const fixAts = h.check?.fixAts ?? [];
    const fix = (e: CwEvent) => words(e).startsWith(FIX_START) && fixAts.some((a) => e.ts >= a - 1000 && e.ts <= a + FIX_WINDOW_MS);
    if (prompts.some((e) => !report(e) && !ours(e) && !fix(e))) return true;
    const fixes = prompts.filter(fix);
    const ended = this.firstEnd(v, h);
    if (ended === undefined) return false;
    // Turn ends as the Stop hooks said them, when they are heard; the session's own turnEndedAt only when none is stored
    // (another source can move it without a new turn: the `claude agents` list catching up).
    const stops = this.eventsSince(v.id, 'stop', Math.min(ended, h.writtenAt ?? ended) - 1);
    // The first Stop after each fix prompt is the end of that fix turn: CodeWorks' own, not a turn nobody started.
    const fixStops = new Set(fixes.map((p) => stops.find((e) => e.ts > p.ts)).filter((e): e is CwEvent => !!e));
    const again = stops.length
      ? stops.some((e) => e.ts > ended && !fixStops.has(e) && (e.payload as { stop_hook_active?: unknown } | undefined)?.stop_hook_active !== true)
      : v.turnEndedAt !== undefined && v.turnEndedAt > ended && fixes.length === 0;
    if (again && !prompts.some((e) => e.ts > ended && !fix(e))) return true;
    const real = realTypedAt(v.tmux);
    return real !== undefined && real > ended;
  }

  /** Is this session's fresh handoff ready to go: written, Claude's turn over, and nobody typing? */
  private due(v: SessionView, now: number): boolean {
    const h = this.pending(v, now);
    if (!h?.writtenAt) return false;
    // Idle: not working (the owner typed on, or Claude is still finishing), not asking a question, not ended.
    if (v.status !== 'idle') return false;
    // The turn that wrote the file has ended (its Stop came after the file appeared); else it is still on its way.
    if (v.turnEndedAt === undefined || v.turnEndedAt < h.writtenAt) return false;
    // The owner typing since the file was written: leave him a quiet minute rather than clearing under his hands.
    const typed = typedAt(v.tmux);
    if (typed !== undefined && typed > h.writtenAt && now - typed < TYPED_QUIET_MS) return false;
    // The cold-start check (features/handoff-check/): a file missing its goal or next steps holds the clear until it is fixed or the person clears anyway.
    if (checkHolds(this.ctx, v)) return false;
    return true;
  }

  /** One look at every session with a fresh handoff to carry out. Returns when the runs it started are over. */
  async check(): Promise<number> {
    const now = this.now();
    const runs: Array<Promise<void>> = [];
    for (const v of this.ctx.sessions.list()) {
      if (this.inflight.has(v.id)) continue;
      this.endStuck(v, now);
      const h = this.pending(v, now);
      if (h && this.carriedOn(v, h)) { this.fail(v, h, TYPED_AFTER); continue; }
      if (!this.due(v, now)) continue;
      this.inflight.add(v.id);
      runs.push(this.run(v, v.handoff!).catch(() => undefined).finally(() => this.inflight.delete(v.id)));
    }
    await Promise.all(runs);
    return runs.length;
  }

  /**
   * A handoff left `clearing` by a CodeWorks restart: the run was in this process and died with it, so nothing would ever
   * finish or fail it (the banner stuck on "clearing…", Start the new session hidden). Once it is older than any run could
   * be, it fails, saying whether /clear had gone in (the pane then belongs to another conversation).
   */
  private endStuck(v: SessionView, now: number) {
    const h = v.handoff, f = h?.fresh;
    if (!h || h.mode !== 'fresh' || f?.state !== 'clearing' || now - f.at <= this.clearWaitMs + RESTART_MARGIN_MS) return;
    // /clear moves the pane to the new conversation and takes `tmux` off this view (sessions.ts movePane).
    const cur = v.tmux ? this.ctx.sessions.get(v.tmux) : undefined;
    const cleared = !v.tmux || (!!cur && cur.id !== v.id);
    this.fail(v, h, cleared
      ? "CodeWorks restarted part-way through. The session was cleared (/clear went in), but the new conversation may not have got the handoff: look at the Terminal window, and if it hasn't, start the new session from the file."
      : "CodeWorks restarted part-way through, so it can't tell whether /clear went in. Look at the Terminal window: if the session is still full, start the new session from the file.");
  }

  /** The handoff this run was started for is still the session's current one, untouched (the owner may have asked again). */
  private same(id: string, h: SessionHandoff): SessionHandoff | null {
    const cur = this.ctx.sessions.get(id)?.handoff;
    return cur && cur.askedAt === h.askedAt && cur.file === h.file ? cur : null;
  }

  private setFresh(id: string, h: SessionHandoff, fresh: FreshHandoff | undefined, extra: Partial<SessionHandoff> = {}) {
    const cur = this.same(id, h);
    if (!cur) return;
    const next: SessionHandoff = { ...cur, ...extra };
    if (fresh) next.fresh = fresh; else delete next.fresh;
    this.ctx.sessions.setHandoff(id, next);
  }

  /** The run could not finish: say why (the Conversation window shows it), log it, and never try this handoff again. */
  private fail(v: SessionView, h: SessionHandoff, why: string) {
    this.setFresh(v.id, h, { state: 'failed', at: this.now(), why });
    console.warn(`Handoff (continue here, fresh) for ${v.tmux ?? v.id}: ${why}`);
    this.ctx.sessions.ingest({ ts: this.now(), session_id: v.id, project: v.project, agent: 'main', kind: 'handoff_fresh_failed', summary: `Handoff: couldn't continue here, fresh: ${why}`, payload: { file: h.file } });
  }

  private async run(v: SessionView, h: SessionHandoff): Promise<void> {
    const tmux = v.tmux!;
    const key = `${v.id}:${h.askedAt}`;
    if (sessionLocks.has(tmux)) return; // something else is typing there: next look
    sessionLocks.add(tmux);
    sessionLockWhy.set(tmux, 'handoff'); // so the owner's Send, turned away meanwhile, can say why
    try {
      const t = this.termOf(v);
      let screen: string;
      try { screen = await t.screen(tmux); } catch { return; } // the pane is gone: nothing to do
      // Only into an empty input line with no question open: unsent words of the owner's are never sent along with /clear.
      // Until it is, the banner says what the handoff is waiting for.
      const box = inputBoxEmpty(screen);
      if (dialogOpen(screen) || box !== true) {
        const why: FreshWaiting = dialogOpen(screen) ? 'dialog' : box === false ? 'draft' : 'input';
        if (this.same(v.id, h)?.fresh?.waiting !== why) this.setFresh(v.id, h, { state: 'waiting', at: this.now(), waiting: why });
        return;
      }
      // Everything again, now that the screen is in hand: the owner may have typed and Claude may be working.
      const cur = this.ctx.sessions.get(v.id);
      if (!cur || !this.same(v.id, h)) return;
      if (this.carriedOn(cur, h)) return this.fail(v, h, TYPED_AFTER);
      if (cur.status !== 'idle' || !this.due(cur, this.now())) { if (cur.handoff?.fresh) this.setFresh(v.id, h, undefined); return; }

      const clearAt = this.now();
      this.setFresh(v.id, h, { state: 'clearing', at: clearAt });
      let r: Awaited<ReturnType<typeof sendText>>;
      // A throw (not a refusal) can come after the paste and Enter already went: never typed twice, so it ends the run.
      try { r = await sendText(t, tmux, '/clear', { submit: true, dismiss: false, sleep: this.sleep }); } catch { return this.fail(v, h, "The terminal stopped answering while /clear was being typed, so CodeWorks can't tell whether it went in. Look at the Terminal window."); }
      if (!r.ok) {
        // Nothing was typed (a question came up, say): back to waiting, a few more tries at the next looks.
        const n = (this.tries.get(key) ?? 0) + 1;
        this.tries.set(key, n);
        if (n >= MAX_TRIES) { this.tries.delete(key); this.fail(v, h, r.error); } else this.setFresh(v.id, h, undefined);
        return;
      }
      this.tries.delete(key);
      if (!r.sent) return this.fail(v, h, "/clear is in Claude's input line but didn't go. Look at the Terminal window: press Enter there, or clear the line.");

      const came = await this.waitForNewConversation(t, tmux, v.id, clearAt);
      // The owner typed in the Terminal window meanwhile (a Send waits for the lock, keys don't): the handoff would land on top.
      if (came === 'typed') return this.fail(v, h, `you typed in the session while CodeWorks was clearing it, so the handoff wasn't sent (it would have gone in on top of what you typed). To carry on from it here, send this in the session yourself: ${fromHandoffPrompt(h.file)}`);
      if (came !== 'ok') {
        return this.fail(v, h, `The new conversation didn't show up within ${Math.round(this.clearWaitMs / 1000)} seconds of /clear, so the handoff was not sent. Look at the Terminal window.`);
      }
      const after = this.ctx.sessions.get(tmux);
      const newId = after && after.id !== v.id ? after.id : undefined;
      let r2: Awaited<ReturnType<typeof sendText>>;
      try { r2 = await sendText(t, tmux, fromHandoffPrompt(h.file), { submit: true, dismiss: false, sleep: this.sleep }); } catch { return this.fail(v, h, "The session was cleared, but the terminal stopped answering while the handoff was being typed, so it may or may not have gone in. Look at the Terminal window."); }
      if (!r2.ok) return this.fail(v, h, `The session was cleared, but the handoff could not be typed: ${r2.error}`);
      if (!r2.sent) return this.fail(v, h, "The session was cleared and the handoff is in Claude's input line, but it didn't go. Look at the Terminal window and press Enter there.");

      // Done. The cleared conversation's view carries on the story (its banner says "Continued fresh"); the one before it
      // points at it, as a new session started from a handoff does.
      const fresh: FreshHandoff = { state: 'done', at: this.now() };
      this.setFresh(v.id, h, fresh, newId ? { next: newId } : {});
      if (newId) this.ctx.sessions.setHandoff(newId, { file: h.file, askedAt: h.askedAt, ...(h.writtenAt ? { writtenAt: h.writtenAt } : {}), mode: 'fresh', fresh });
      this.ctx.sessions.ingest({ ts: this.now(), session_id: newId ?? v.id, project: v.project, agent: 'main', kind: 'handoff_fresh_done', summary: 'Handoff: cleared this session and sent it the handoff file', payload: { file: h.file } });
    } finally { sessionLocks.delete(tmux); sessionLockWhy.delete(tmux); }
  }

  /**
   * After /clear: the pane has a new conversation (its start hook moved the pane to a new session id) and Claude's prompt is
   * back, empty. When the start hook is never heard (the pane couldn't be matched), a prompt that stays back for a while is
   * taken as the sign instead. 'typed' when the owner really typed in the pane since /clear was sent (`since`), 'gone' on
   * timeout or when the pane is gone.
   */
  private async waitForNewConversation(t: Typist, tmux: string, oldId: string, since: number): Promise<'ok' | 'typed' | 'gone'> {
    const began = this.now();
    const typed = () => { const at = realTypedAt(tmux); return at !== undefined && at >= since; };
    for (;;) {
      await this.sleep(this.pollMs);
      if (typed()) return 'typed';
      const elapsed = this.now() - began;
      const cur = this.ctx.sessions.get(tmux);
      const rebound = !!cur && cur.id !== oldId;
      let screen: string;
      try { screen = await t.screen(tmux); } catch { return 'gone'; }
      if (typed()) return 'typed';
      const promptBack = inputBoxEmpty(screen) === true && !dialogOpen(screen);
      if (promptBack && (rebound ? cur!.status !== 'working' : elapsed >= this.clearSignMs)) return 'ok';
      if (elapsed >= this.clearWaitMs) return 'gone';
    }
  }
}

const byCtx = new WeakMap<object, { f: HandoffFresh; stop: () => void }>();
/**
 * This CodeWorks' fresh-handoff runner (one per ctx); routes/handoffs.ts looks every few seconds. It hears the owner's own
 * messages as they are sent (noteSaid), until stopHandoffFresh.
 */
export function handoffFresh(ctx: Ctx, o?: HandoffFreshOptions): HandoffFresh {
  let e = byCtx.get(ctx);
  if (!e) {
    const f = new HandoffFresh(ctx, o);
    e = { f, stop: onTyped((tmux, at, { sent }) => { if (sent) f.noteSaid(tmux, at); }) };
    byCtx.set(ctx, e);
  }
  return e.f;
}
/** Stop hearing typing for this ctx's runner (CodeWorks closing, a test's end). */
export function stopHandoffFresh(ctx: Ctx): void {
  byCtx.get(ctx)?.stop();
  byCtx.delete(ctx);
}
