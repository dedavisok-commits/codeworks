import type { Ctx } from '../ctx.js';
import type { SessionView } from '../lib/state.js';
import { clientsNow, clientsOf, idleSince, isDesk, launchNameOf, listsHoldOf, paneHoldOf, reportedBack, screenHoldOf, sessionHoldOf, type HoldFacts, type IdleHold } from './idleHolds.js';
import { sessionLocks } from './sessionLocks.js';
import type { StarterRecord } from './sessions.js';
import { onTyped, typedAt } from './typing.js';

/**
 * Helper sessions. A Claude session that starts a session
 * through CodeWorks is recorded as its starter (Sessions.noteStarter; routes find the caller with callerProcess.ts
 * callingPaneOf), Home shows it as "helper of <starter>", and this closes a helper once it has finished.
 *
 * Every 30 s it looks at the running helpers. One closes when its Claude has finished a turn since it was started or
 * reopened (reportedBack: all "reported back" can mean to CodeWorks), and nothing has happened in it for HELPER_IDLE_MS. Each
 * check below keeps it open instead; a check that can't be made keeps it open too, so a mistake leaves a session running
 * and never closes one. The closing is the End button's, so the work stays in History and can be resumed from there.
 *
 * The owner's own sessions are never looked at: they have no StarterRecord. Neither has anything started outside CodeWorks,
 * and an assistant's desks are refused here again, by name, folder and process, should one ever get a record.
 */

/** How long a finished helper stays open before it closes (10 minutes). A test copy can set its own. */
export const HELPER_IDLE_MS = Number(process.env.CW_HELPER_IDLE_MS) > 0 ? Number(process.env.CW_HELPER_IDLE_MS) : 10 * 60_000;
export const CHECK_EVERY_MS = Number(process.env.CW_HELPER_CHECK_MS) > 0 ? Number(process.env.CW_HELPER_CHECK_MS) : 30_000;

/** Why a helper stays open now (the checks are shared with Sleep: services/idleHolds.ts). */
export type HelperHold = IdleHold;
export { clientsOf, idleSince, launchNameOf, reportedBack, screenHoldOf };
export type { HoldFacts };

/** The checks that need nothing but what CodeWorks already holds, cheapest first. Null: go on to the closer look. */
export function holdOf(v: SessionView, rec: StarterRecord, f: HoldFacts): HelperHold | null {
  return sessionHoldOf(v, f, rec);
}

export class HelperCloser {
  private interval: NodeJS.Timeout | null = null;
  private checking = false;
  private stopTyped: (() => void) | null = null;
  now: () => number = Date.now;
  idleMs = HELPER_IDLE_MS;

  constructor(private readonly ctx: Ctx) {}

  start() {
    if (this.interval) return;
    // What the owner really types (never a Claude session's calls, which the routes mark `auto`) makes a helper his for good.
    this.stopTyped = onTyped((tmux) => this.ctx.sessions.keepHelper(tmux, 'typed'));
    this.interval = setInterval(() => void this.check().catch(() => undefined), CHECK_EVERY_MS);
    this.interval.unref();
  }

  close() {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    this.stopTyped?.();
    this.stopTyped = null;
  }

  /** What in CodeWorks' own lists is still waiting on this session. A list that can't be read counts as waiting. */
  private listsHold(v: SessionView, rec: StarterRecord): HelperHold | null {
    return listsHoldOf(this.ctx, v, [v.id, ...(rec.pastIds ?? [])], rec.born); // what it opened before a /clear is still its own
  }

  /** The terminals attached to a session now. A real one (`tmux attach`, by hand) makes it his: nothing else can tell. */
  private async clients(v: SessionView, name: string): Promise<{ control: number; plain: number }> {
    const clients = await clientsNow(this.ctx, name);
    if (clients.plain) this.ctx.sessions.keepHelper(v.id, 'attached');
    return clients;
  }

  /** Whether a terminal is attached, the session turns out to be a desk, or the screen stands in the way. */
  private async paneHold(v: SessionView, name: string): Promise<HelperHold | null> {
    return paneHoldOf(this.ctx, v, name, { plain: 'kept', clients: (c) => { if (c.plain) this.ctx.sessions.keepHelper(v.id, 'attached'); } });
  }

  /** The cheap checks on a helper as it is now. `mine`: this look holds the session's lock itself. */
  private cheapHold(v: SessionView, rec: StarterRecord, running: Array<{ v: SessionView; rec: StarterRecord }>, mine = false): HelperHold | null {
    const name = v.tmux!;
    return holdOf(v, rec, {
      now: this.now(), idleMs: this.idleMs, typedAt: typedAt(name), locked: !mine && sessionLocks.has(name),
      desk: isDesk(this.ctx, v),
      // Those it may be waiting for: one that became the owner's, or that never got a job, doesn't hold it open.
      ownHelpers: running.filter((h) => h.rec.byId === v.id && !h.rec.kept && (h.v.status !== 'idle' || reportedBack(h.v, h.rec))).length,
    });
  }

  /** One look at every running helper. Returns what it closed (tmux names). */
  async check(): Promise<string[]> {
    if (this.checking) return [];
    this.checking = true;
    const closed: string[] = [];
    try {
      const running = this.ctx.sessions.runningHelpers();
      for (const { v, rec } of running) {
        const name = v.tmux!;
        // At every look, not just once it is idle: someone who attaches and leaves again is gone by then.
        if (!rec.kept && !v.host) await this.clients(v, name).catch(() => undefined);
        if (this.cheapHold(v, rec, running) || this.listsHold(v, rec) || (await this.paneHold(v, name))) continue;
        // Nothing types into a session CodeWorks is closing, and anything that changed during the look above keeps it open.
        if (sessionLocks.has(name)) continue;
        sessionLocks.add(name);
        try {
          const now = this.ctx.sessions.get(v.id);
          if (!now || now.tmux !== name || this.cheapHold(now, rec, this.ctx.sessions.runningHelpers(), true)) continue;
          const mins = Math.round(this.idleMs / 60_000);
          await this.ctx.sessions.closeHelper(name, `Closed by CodeWorks: this helper had finished and sat idle for ${mins} min. Its work is in History.`);
          closed.push(name);
        } catch (e) {
          console.error(`Helper sessions: could not close ${name}:`, (e as Error).message); // it stays open, and the next look tries again
        } finally { sessionLocks.delete(name); }
      }
    } finally { this.checking = false; }
    return closed;
  }
}

const byCtx = new WeakMap<object, HelperCloser>();
/** This CodeWorks' closer (one per ctx). The regular look starts with start(). */
export function helperCloser(ctx: Ctx): HelperCloser {
  let c = byCtx.get(ctx);
  if (!c) { c = new HelperCloser(ctx); byCtx.set(ctx, c); }
  return c;
}
