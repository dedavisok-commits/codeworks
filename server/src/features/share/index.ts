import type { ServerFeature } from '../types.js';
import { ShareManager, manager, setManager } from './manager.js';
import { routes } from './routes.js';
import { migrate, stores as baseStores } from './store.js';

/**
 * Share (Publish is not built). A Share button in the Preview toolbar gives ONE named person a temporary
 * link to this project's running dev server: a Cloudflare protected quick tunnel that asks the visitor for a one-time code sent
 * to that email address, so no Cloudflare account or key is on this server. Visitors reach Share's own forwarder, which blocks the
 * common secret paths, never the dev server itself (the session's program, treated as possibly hostile). Only an installed clean
 * package in its service (here.ts), off by default, made only by the person (CodeWorks gives a session no way to make one),
 * 15 minutes to 4 hours, ended by Stop, by its time, by a change of the program on the port, or by CodeWorks stopping. Every
 * check fails closed (manager.ts). Files: rules.ts, here.ts, forwarder.ts, tunnel.ts (cloudflared in bubblewrap), manager.ts
 * (the links), store.ts, routes.ts.
 */
export const feature: ServerFeature = {
  id: 'share',
  title: 'Share a preview',
  description: 'Adds a Share button to Preview that gives one person, by email, a link to this project\'s running dev server for up to four hours (clean servers only).',
  group: 'serv',
  edition: 'both',
  defaultOn: { home: false, clean: false },
  idea: 23,
  migrate,
  routes,
  service(ctx) {
    const m = new ShareManager(ctx);
    m.begin();
    setManager(m);
    return async () => { if (manager() === m) setManager(null); await m.stopAll(); };
  },
  // Deleting a project ends its live links first; ended rows go with it.
  stores: baseStores.map((s) => (s.perProject ? { ...s, eraseProject: (ctx, p) => { manager()?.stopProject(p); return s.eraseProject(ctx, p); } } : s)),
};
