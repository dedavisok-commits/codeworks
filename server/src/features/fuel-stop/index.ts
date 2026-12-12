import type { ServerFeature } from '../types.js';
import { fuelFor } from './fuel.js';
import { launch } from './launch.js';
import { routes } from './routes.js';

/**
 * The Hard fuel stop. A ceiling in plain terms for an account ("stop at 90% of the 5-hour window") or one
 * session ("use no more than 10 points"). Over it, Up next holds, the next message is blocked, and a turn still running
 * is asked to finish its step and then stopped after it (never in the middle of a command). It is a local stop on the
 * person's own numbers, not a server cap, and a net against slips, not a guarantee: it fails open. Folder: fuel.ts (the
 * brain), standing.ts (the arithmetic), state.ts (what is kept), routes.ts, hold.ts (Up next), needs.ts (Needs you),
 * launch.ts (the New session row). The bridge part is mods/codeworks-bridge/hooks/parts/fuelStop.ts.
 *
 * `settings` is empty on purpose: it is only what makes Settings draw this feature's card. Ceilings are never saved
 * through the generic settings route, which any signed-in call may use; they have their own routes that need the person.
 */
export const feature: ServerFeature<Record<string, never>> = {
  id: 'fuel-stop',
  title: 'Hard fuel stop',
  description: 'Stops work at a ceiling you set on your own 5-hour usage: holds Up next, blocks the next message and stops a running turn after its step.',
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 4,
  settings: { defaults: {}, parse: () => ({}) },
  routes,
  /**
   * Two listeners while it is on: a reading that arrives is taken into the highest-seen record at once (so a false low
   * reading posted by a session is seen and ignored before anyone can act on it), and a session carrying on under a new id
   * (/clear) takes its ceiling, pause and grace with it.
   */
  service(ctx) {
    const fuel = fuelFor(ctx);
    const onBroadcast = (m: Record<string, unknown>) => {
      try {
        if (m?.t === 'accountLimits' && (m.account === '1' || m.account === '2')) fuel.observe(m.account);
        else if (m?.t === 'rebind' && typeof m.from === 'string' && typeof m.to === 'string') fuel.rebind(m.from, m.to);
      } catch { /* the next decision reads the readings again */ }
    };
    ctx.bus.on('broadcast', onBroadcast);
    return () => { ctx.bus.off('broadcast', onBroadcast); };
  },
  launch: (input, ctx) => launch(input, ctx),
  stores: [{
    name: 'Fuel stop ceilings and pauses',
    where: 'kv',
    perProject: false,
    whyNotPerProject: 'Ceilings belong to an account or to one session, not to a project folder, and hold only numbers.',
    prune: (ctx) => fuelFor(ctx).prune(),
  }],
};
