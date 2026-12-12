import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { accountById, accounts, type AccountId } from '../../services/accounts.js';
import { historyOf, observeAccount, pruneHistory, type Sample } from '../../services/fuelReadings.js';
import { tokenUsage, type TokenUsage } from '../../services/tokenUsage.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { handsOffOf, slugOf } from '../../services/tempSpace.js';
import { upNext } from '../../services/upNext.js';
import { forecastOf, WHY_TEXT, type Forecast } from './forecast.js';

/**
 * The Fuel forecast's server side: the trusted history of each account's readings (services/fuelReadings.ts, the
 * same record the Hard fuel stop decides on, so one odd low reading never counts), the forecast worked out from it, who is
 * using the fuel (tokens since the start of the last hour, per session, from the transcripts) and the one thing it can do for
 * a session, hold its waiting Up next jobs. Stopping a session now is the Conversation window's Stop button (Esc), called by
 * the browser; it can cut a step short, so the button says so.
 */

/** How far back the shares look. */
export const SHARE_SPAN_MS = 60 * 60_000;

/**
 * `hidden`: the person hid this session (the browser leaves it out unless it shows hidden ones). `handsOff`: one of the
 * automatic desks (or another place nobody else's button may act on): it is listed for its share but gets no buttons.
 */
export interface Share { sessionId: string; project: string; share: number; tokens: number; waiting: number; hidden: boolean; handsOff: boolean }

const fmtPct = (n: number) => `${Math.round(n * 10) / 10}%`;

/** The account a session runs on. */
export const accountOf = (v: Pick<SessionView, 'account'>): AccountId => (v.account === '2' ? '2' : '1');

/**
 * One line of "how was this worked out": plain text with `{0}`, `{1}` standing for the times in `at` (raw milliseconds),
 * which the browser writes in its own clock and time zone.
 */
export interface HowLine { text: string; at?: number[] }

/** Lines saying how a forecast was worked out: the readings and the time span each rate used. */
export function howLines(f: Forecast, samples: Sample[], now: number): HowLine[] {
  if (!f.show) return [{ text: WHY_TEXT[f.why] }, { text: `Readings kept for this window: ${samples.length}.` }];
  const lines: HowLine[] = [{ text: `Worked out from ${samples.length} readings of this window; the newest is ${fmtPct(f.percent)} at {0}.`, at: [f.readingAt] }];
  for (const r of f.rates) {
    lines.push({ text: `Last ${r.spanMin} minutes: ${fmtPct(r.from.percent)} at {0} to ${fmtPct(r.to.percent)} at {1}, about ${Math.round(r.perMin * 100) / 100} points a minute.`, at: [r.from.at, r.to.at] });
  }
  lines.push({ text: f.rates.length > 1
    ? 'The range runs from the fastest rate (limit runs out soonest) to the slowest.'
    : 'Only one stretch had enough readings, so the range is widened: its late end is set to half again the early end, because readings come when a turn ends and the percent moves in steps.' });
  if (f.widened && f.rates.length > 1) lines.push({ text: 'The rates were close, so the range is widened by half again.' });
  if (f.capped) lines.push({ text: 'The late end is cut at the reset: the window may reset before the limit runs out.' });
  lines.push({ text: `The limit resets at {0}${f.resetsAt > now ? '' : ' (past)'}. This is an estimate that assumes the work goes on at the same pace.`, at: [f.resetsAt] });
  return lines;
}

export class FuelForecast {
  /** The transcripts reader (tests give one that reads a throwaway folder). */
  usage: TokenUsage = tokenUsage;
  constructor(private ctx: Ctx, private now: () => number = Date.now) {}

  observe(account: AccountId) { observeAccount(this.ctx, account, this.now()); }

  /** The sessions using an account's fuel: running here on that account, with their share of the new tokens of the last hour. */
  async shares(account: AccountId): Promise<{ shares: Share[]; note: string }> {
    const now = this.now();
    const tokens = await this.usage.newTokensBySessionSince(now - SHARE_SPAN_MS);
    const mine = this.ctx.sessions.list().filter((v) => v.status !== 'done' && !!v.tmux && !boxOfView(v) && accountOf(v) === account);
    const rows = mine.map((v) => ({ v, n: tokens.get(v.id) ?? 0 })).filter((x) => x.n > 0);
    const sum = rows.reduce((a, x) => a + x.n, 0);
    const u = upNext(this.ctx);
    const shares = rows.sort((a, b) => b.n - a.n).slice(0, 12).map(({ v, n }): Share => {
      let waiting = 0;
      try { waiting = (u.list(v).list ?? []).filter((j) => j.status === 'waiting' && !j.paused).length; } catch { /* no list for it */ }
      const handsOff = handsOffOf(v, v.id, slugOf(v.cwd || ''), this.ctx.sessions) === 'desk';
      return { sessionId: v.id, project: v.project, share: sum ? n / sum : 0, tokens: n, waiting, hidden: !!v.hidden, handsOff };
    });
    return {
      shares,
      note: "A share is an estimate: it counts each session's new tokens (input, cache writes, output) in the last hour, and how Anthropic weighs cached re-reads against new tokens in the limit is not verified. A session moved between accounts counts under the account it is on now.",
    };
  }

  async status() {
    const now = this.now();
    const out = [];
    for (const a of accounts()) {
      observeAccount(this.ctx, a.id, now);
      const samples = historyOf(this.ctx, a.id);
      const f = forecastOf(samples, now);
      const sh = f.show ? await this.shares(a.id) : { shares: [] as Share[], note: '' };
      out.push({ id: a.id, name: accountById(a.id).name, forecast: f, how: howLines(f, samples, now), shares: sh.shares, note: sh.note });
    }
    return { accounts: out, now };
  }

  /** Pause every waiting job of the session's Up next list (each one, as the Pause button does). Returns how many. */
  holdQueue(v: SessionView): number {
    // The automatic desks are never held by anyone else's button.
    if (handsOffOf(v, v.id, slugOf(v.cwd || ''), this.ctx.sessions) === 'desk') throw Object.assign(new Error('That session is one of the automatic desks, which only their own project looks after.'), { statusCode: 403 });
    const u = upNext(this.ctx);
    const l = u.list(v);
    if (!l.list) throw Object.assign(new Error(l.reason === 'other-box' ? "That session runs on another box, which CodeWorks can't hold the queue of." : "This session has no Up next list."), { statusCode: 409 });
    let n = 0;
    for (const j of l.list) if (j.status === 'waiting' && !j.paused) { u.pause(v, j.id, true); n++; }
    return n;
  }

  prune() { return pruneHistory(this.ctx, this.now()); }
}

const instances = new WeakMap<object, FuelForecast>();
export function forecastFor(ctx: Ctx): FuelForecast {
  let f = instances.get(ctx);
  if (!f) { f = new FuelForecast(ctx); instances.set(ctx, f); }
  return f;
}
