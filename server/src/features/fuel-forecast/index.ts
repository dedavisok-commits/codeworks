import type { ServerFeature } from '../types.js';
import { pruneHistory } from '../../services/fuelReadings.js';
import { routes } from './routes.js';
import { forecastFor } from './service.js';

/**
 * The Fuel forecast. A line in the top bar that looks ahead: when the work in progress would use up an account's
 * 5-hour limit before it resets, it says "at this rate in about 25 to 60 minutes", who is using the fuel, and offers to hold
 * a session's waiting jobs or stop it now. Quiet unless a limit is near. It only warns and offers; stopping at a ceiling is
 * the Hard fuel stop, and both read one trusted history of readings (services/fuelReadings.ts). Folder: forecast.ts
 * (the arithmetic), service.ts (the history, the shares, the hold), routes.ts. Web: web/src/features/fuel-forecast/.
 */
export const feature: ServerFeature = {
  id: 'fuel-forecast',
  title: 'Fuel forecast',
  description: 'Looks ahead at your 5-hour usage and warns, with a range, when the work in progress would use it up before it resets, and which sessions are using it.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 28,
  routes,
  /** Takes each reading into the shared trusted history the moment it arrives, so the rate has the readings of quiet spells too. */
  service(ctx) {
    const f = forecastFor(ctx);
    f.observe('1');
    f.observe('2');
    const onBroadcast = (m: Record<string, unknown>) => {
      try { if (m?.t === 'accountLimits' && (m.account === '1' || m.account === '2')) f.observe(m.account); } catch { /* the next look reads it again */ }
    };
    ctx.bus.on('broadcast', onBroadcast);
    return () => { ctx.bus.off('broadcast', onBroadcast); };
  },
  stores: [{
    name: 'Usage readings history',
    where: 'kv',
    perProject: false,
    whyNotPerProject: "It holds the last hours of an account's 5-hour percent, which belongs to the account, not to a project.",
    prune: (ctx, now) => pruneHistory(ctx, now),
  }],
};
