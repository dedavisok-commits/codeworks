import type { Ctx } from '../../ctx.js';
import type { WaitingItem } from '../../services/waiting.js';
import { featureOn } from '../loader.js';
import { checkEnds } from './checks.js';
import { deskStore } from './store.js';

/**
 * Needs you's rows for the Handoff Desk (services/waiting.ts): one per request waiting for the owner's Send, under the
 * project it is for. A request whose target is now hands off is left out (checks.ts checkEnds). Only the title is shown;
 * the prompt stays in the Desk. The row opens the Desk in the worksheet in front (it carries no session). Never throws;
 * none while the feature is off.
 */
export function deskWaiting(ctx: Ctx): WaitingItem[] {
  try {
    if (!featureOn('handoff-desk')) return [];
    return deskStore(ctx).list().flatMap((r) => {
      try { checkEnds(r.from, r.to); } catch { return []; }
      return [{
        key: `desk:${r.id}`, kind: 'desk' as const, text: `From ${r.from.project}: ${r.title}`.slice(0, 300),
        project: r.to.project, projectPath: r.to.projectPath, deskId: r.id, since: r.addedAt, basis: 'added' as const,
      }];
    });
  } catch { return []; }
}
