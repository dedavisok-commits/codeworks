import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { featureOn } from '../loader.js';
import { fuelFor } from './fuel.js';

/**
 * What Up next's hold() is handed for a session (services/upNext.ts gate()): null while the feature is off or no
 * ceiling is reached, else why nothing goes and when that ends. Never throws: a failure here is no hold.
 */
export function fuelHold(ctx: Ctx, v: SessionView, queued: boolean): { until?: number; text: string } | null {
  try { return featureOn('fuel-stop') ? fuelFor(ctx).hold(v, queued) : null; } catch { return null; }
}

/** The same for a repeating job about to start a session on an account (features/repeats): null while off or under the ceiling. */
export function fuelHoldAccount(ctx: Ctx, account: '1' | '2'): { until?: number; text: string } | null {
  try { return featureOn('fuel-stop') ? fuelFor(ctx).holdAccount(account) : null; } catch { return null; }
}
