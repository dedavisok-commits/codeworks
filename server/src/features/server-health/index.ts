import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { startSampling } from './service.js';
import { migrate, stores } from './store.js';

/**
 * Server health history and alerts. A reading of CPU, memory, swap, each disk, the watched services and the kernel's
 * out-of-memory kill count once a minute, kept 30 days in CodeWorks' own database, shown as a History card in the System pane
 * (web slot system.card) and as top-bar alerts for a filling disk, a service that was running and stopped, and a program the
 * kernel stopped for lack of memory. It only tells: nothing is restarted or cleaned, nothing leaves the box, no command is
 * run (readings are file reads). Files: sample.ts (the reading), rules.ts (the alert rules), history.ts, store.ts, service.ts,
 * routes.ts. The web side is web/src/features/server-health/.
 */
export const feature: ServerFeature = {
  id: 'server-health',
  title: 'Server health history',
  description: 'Keeps 30 days of this server’s CPU, memory, disk and service readings, draws them in the System pane, and tells you in the top bar when a disk is filling, a service stopped or a program was stopped for using too much memory.',
  group: 'serv',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 78,
  migrate,
  routes,
  service(ctx) {
    const s = startSampling(ctx);
    return () => s.stop();
  },
  stores,
};
