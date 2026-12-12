import type { Ctx } from '../../ctx.js';
import { isDesk } from '../../services/idleHolds.js';
import { featureOn } from '../loader.js';

/**
 * The staggered resume: sessions are started one after another with a gap, never all in the same second, and Stop ends the batch
 * after the one being started. Each start is the ordinary Sessions.start of the session's saved launch options
 * (Sessions.resumeOptionsOf), so startCheck, the account check and the launch parts run for it as for any start. Nothing here runs
 * unless the person pressed Resume (routes.ts); there is no resume after a reboot by itself.
 */
export type State = 'waiting' | 'starting' | 'started' | 'failed' | 'skipped' | 'stopped';
export interface BatchRow { id: string; state: State; why?: string; tmux?: string }
export interface BatchView { startedAt: number; running: boolean; gapMs: number; rows: BatchRow[] }

export const GAP_MS = Number(process.env.CW_RECOVERY_GAP_MS) >= 0 && process.env.CW_RECOVERY_GAP_MS !== undefined ? Number(process.env.CW_RECOVERY_GAP_MS) : 15_000;
/** The most sessions one batch starts; the route refuses more, and the card offers at most this many (web text.ts MAX_RESUME). */
export const MAX_BATCH = 50;

export class Recovery {
  gapMs = GAP_MS;
  /** Whether the feature is on (tests set their own). Checked before every start: turning it off ends a batch at once. */
  enabled: () => boolean = () => featureOn('recovery');
  private batch: BatchView | null = null;
  private stopFlag = false;
  private wake: (() => void) | null = null;
  private done: Promise<void> = Promise.resolve();

  constructor(private readonly ctx: Ctx) {}

  view(): BatchView | null { return this.batch ? { ...this.batch, rows: this.batch.rows.map((r) => ({ ...r })) } : null; }
  /** Resolves when the batch running now has finished (tests). */
  finished(): Promise<void> { return this.done; }

  /** Start a batch of these sessions (already checked against the listing by the route). Throws a plain message when one runs. */
  begin(ids: string[]): BatchView {
    if (this.batch?.running) throw Object.assign(new Error('A recovery is already running. Wait for it, or press Stop.'), { statusCode: 409 });
    const list = [...new Set(ids)].slice(0, MAX_BATCH);
    this.batch = { startedAt: Date.now(), running: true, gapMs: this.gapMs, rows: list.map((id) => ({ id, state: 'waiting' as State })) };
    this.stopFlag = false;
    this.done = this.run().catch(() => undefined);
    return this.view()!;
  }

  stop(): boolean {
    if (!this.batch?.running) return false;
    this.stopFlag = true;
    this.wake?.();
    return true;
  }

  private async run(): Promise<void> {
    const b = this.batch!;
    try {
      for (let i = 0; i < b.rows.length; i++) {
        const row = b.rows[i];
        if (this.stopFlag) { for (const r of b.rows.slice(i)) r.state = 'stopped'; break; }
        row.state = 'starting';
        await this.one(row);
        if ((row.state as State) === 'started' && i < b.rows.length - 1 && !this.stopFlag) await this.pause(this.gapMs);
      }
    } finally { b.running = false; }
  }

  /** One start, checked again right before it: the list may have changed since the person pressed the button. */
  private async one(row: BatchRow): Promise<void> {
    if (!this.enabled()) { row.state = 'stopped'; row.why = 'Whole-box recovery was turned off.'; this.stopFlag = true; return; }
    const v = this.ctx.sessions.get(row.id);
    if (!v || !v.lost) { row.state = 'skipped'; row.why = 'It is no longer on the list (it was resumed, linked back, or dismissed).'; return; }
    if (v.tmux) { row.state = 'skipped'; row.why = 'It is running again already.'; return; }
    if (v.host) { row.state = 'skipped'; row.why = 'It belongs to another box.'; return; }
    if (isDesk(this.ctx, v)) { row.state = 'skipped'; row.why = 'It is an always-on background session, which is never resumed from here.'; return; }
    const opts = this.ctx.sessions.resumeOptionsOf(row.id);
    if (!opts) { row.state = 'skipped'; row.why = "CodeWorks has no folder saved for it, so it can't be resumed the way it was."; return; }
    try {
      const r = await this.ctx.sessions.start(opts);
      row.state = 'started'; row.tmux = r.tmux;
    } catch (e) { row.state = 'failed'; row.why = (e as Error).message.slice(0, 300); }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((res) => {
      const t = setTimeout(() => { this.wake = null; res(); }, ms);
      this.wake = () => { clearTimeout(t); this.wake = null; res(); };
    });
  }
}

const byCtx = new WeakMap<object, Recovery>();
export function recoveryFor(ctx: Ctx): Recovery {
  let r = byCtx.get(ctx);
  if (!r) { r = new Recovery(ctx); byCtx.set(ctx, r); }
  return r;
}
