import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { featureOn } from '../loader.js';
import { KEY, parse } from './state.js';

/**
 * Up next's add() asks this for a session: whether Park the fleet has a row for it that is waiting or parked, in which case a new
 * job is held with the others (pausedWhy 'parked') and goes with them. Light on purpose (the saved list only). Never throws.
 */
export function parkHolds(ctx: Ctx, v: SessionView): boolean {
  try {
    if (!featureOn('park')) return false;
    const r = parse(ctx.kv.get<unknown>(KEY, null))?.rows[v.id];
    return !!r && (r.state === 'waiting' || r.state === 'parked');
  } catch { return false; }
}
