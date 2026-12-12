import type { Ctx } from '../../ctx.js';
import type { LaunchInput, LaunchPiece } from '../types.js';
import { fuelFor } from './fuel.js';

/** The New session row's value: { rise } in points of the 5-hour window (1 to 100); anything else adds no ceiling. */
export function riseOf(x: unknown): number | null {
  const r = x && typeof x === 'object' ? (x as { rise?: unknown }).rise : undefined;
  return typeof r === 'number' && Number.isInteger(r) && r >= 1 && r <= 100 ? r : null;
}

/**
 * The launch part: a session ceiling asked for in the New session dialog is kept with the session (its baseline is the
 * account's reading now). A launch only creates a ceiling or tightens one that exists (so a session can't relaunch itself out of its limit); on a restart it stays as it was, and comes back from `carried` if CodeWorks lost it.
 * It adds nothing to the launch itself (no flag, no setting): the stop is the bridge's and Up next's.
 */
export function launch(input: LaunchInput, ctx: Ctx): LaunchPiece | null {
  const rise = riseOf(input.options) ?? riseOf(input.carried);
  if (rise === null) return null;
  fuelFor(ctx).startSession(input.sessionId, input.account, rise);
  return { carry: { rise } };
}
