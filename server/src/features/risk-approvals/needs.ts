import type { Ctx } from '../../ctx.js';
import type { WaitingItem } from '../../services/waiting.js';
import { featureOn } from '../loader.js';
import { holdsFor } from './holds.js';

/**
 * Needs you's rows for Risk-tiered approvals (services/waiting.ts): one per command held for the person's typed approval,
 * in a session the list counts. `visible`: those sessions. Never throws.
 */
export function riskWaiting(ctx: Ctx, visible: Array<{ id: string; project: string }>): WaitingItem[] {
  try {
    if (!featureOn('risk-approvals')) return [];
    const ok = new Map(visible.map((v) => [v.id, v]));
    const rows: WaitingItem[] = [];
    for (const h of holdsFor(ctx).waiting('risk-approvals')) {
      const v = ok.get(h.sessionId);
      if (!v) continue;
      const text = `Type ${h.word} to let it run: ${h.command.slice(0, 600).replace(/\s+/g, ' ')}`.slice(0, 300);
      rows.push({ key: `risk:${h.id}`, kind: 'risk', text, project: v.project, sessionId: h.sessionId, since: h.at, basis: 'held' });
    }
    return rows;
  } catch { return []; }
}
