import type { Ctx } from '../../ctx.js';
import type { WaitingItem } from '../../services/waiting.js';
import { holdsFor } from '../risk-approvals/holds.js';
import { featureOn } from '../loader.js';

/** Needs you's rows for the New-package check (services/waiting.ts): one per command held for the person's typed approval. Never throws. */
export function packageWaiting(ctx: Ctx, visible: Array<{ id: string; project: string }>): WaitingItem[] {
  try {
    if (!featureOn('package-check')) return [];
    const ok = new Map(visible.map((v) => [v.id, v]));
    const rows: WaitingItem[] = [];
    for (const h of holdsFor(ctx).waiting('package-check')) {
      const v = ok.get(h.sessionId);
      if (!v) continue;
      const text = `Type ${h.word} to let it add packages: ${(h.reasons[0] ?? h.command).slice(0, 400).replace(/\s+/g, ' ')}`.slice(0, 300);
      rows.push({ key: `pkg:${h.id}`, kind: 'risk', text, project: v.project, sessionId: h.sessionId, since: h.at, basis: 'held' });
    }
    return rows;
  } catch { return []; }
}
