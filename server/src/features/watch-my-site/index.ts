import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { startWatching } from './service.js';
import { migrate, stores } from './store.js';

/**
 * Watch my site. A list, kept by the owner, of web addresses CodeWorks asks every few minutes whether they answer
 * (down after three failed checks in a row, back at the first good one), and of scheduled jobs that each get a private heartbeat
 * address: the job calls it when it finishes, and a job whose call does not arrive in its period plus grace is late. Both tell in
 * the top bar through the shared alert button. Nothing is asked unless the owner added it, nothing is sent off this server (no
 * mail, no phone), and the check is made from inside this server: it is not an outside check. The heartbeat comes in at
 * POST /api/mod/heartbeat (server/src/routes/heartbeat.ts), the one place a job with no login can reach; everything else is
 * behind the login. Files: rules.ts, address.ts (which addresses), probe.ts, store.ts, alerts.ts, service.ts, routes.ts.
 */
export const feature: ServerFeature = {
  id: 'watch-my-site',
  title: 'Watch my site',
  description: 'Asks the web addresses you add whether they answer, and waits for a heartbeat from scheduled jobs, and tells you in the top bar when a site stops answering or a job does not run.',
  group: 'serv',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 79,
  migrate,
  routes,
  service(ctx) {
    const w = startWatching(ctx);
    return () => w.stop();
  },
  stores,
};
