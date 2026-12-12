import type { Ctx } from '../../ctx.js';
import type { WaitingItem } from '../../services/waiting.js';
import { featureOn } from '../loader.js';
import { fuelFor } from './fuel.js';

/**
 * Needs you's rows for the Hard fuel stop (services/waiting.ts): one per paused session whose ceiling still holds, except
 * that sessions stopped by an account ceiling are one row per account ("paused: over budget"), opening the newest of them.
 * `visible`: the sessions the list counts (running, on this box, not hidden). Never throws.
 */
export function fuelWaiting(ctx: Ctx, visible: Array<{ id: string; project: string }>): WaitingItem[] {
  try {
    if (!featureOn('fuel-stop')) return [];
    const ok = new Map(visible.map((v) => [v.id, v]));
    const rows = new Map<string, WaitingItem>();
    for (const p of fuelFor(ctx).paused()) {
      const v = ok.get(p.sessionId);
      if (!v) continue;
      const key = p.rec.kind === 'account' ? `fuel:account:${p.rec.account}` : `fuel:${p.sessionId}`;
      const old = rows.get(key);
      const text = `Paused: over budget. ${p.rec.text}`.slice(0, 300);
      if (!old || p.rec.at > old.since) rows.set(key, { key, kind: 'fuel', text, project: v.project, sessionId: p.sessionId, since: old ? Math.min(old.since, p.rec.at) : p.rec.at, basis: 'paused' });
      else old.since = Math.min(old.since, p.rec.at);
    }
    return [...rows.values()];
  } catch { return []; }
}
