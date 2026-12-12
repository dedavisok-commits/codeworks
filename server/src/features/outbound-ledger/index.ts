import { onProxyConnection } from '../../services/browserProxy.js';
import type { ServerFeature } from '../types.js';
import { ledgerFor } from './ledger.js';
import { routes } from './routes.js';

/**
 * The Outbound ledger, first step: a record of every outside host the Browser window's proxy reached, refused
 * or couldn't reach, shown read-only in the Tools & connectors window. Folder: ledger.ts (the record), routes.ts. Web side:
 * web/src/features/outbound-ledger/. The rest of it (the hosts a session's own commands reach, through a CodeWorks
 * proxy, and Allow and Block kept in CodeWorks' private folder with the project file only a copy) waits for Walls (parked on its branch).
 *
 * Off (the home default): nothing listens to the proxy and its routes answer the marked 404; what was recorded stays in
 * CodeWorks' database until it ages out or the person clears it.
 */
export const feature: ServerFeature = {
  id: 'outbound-ledger',
  title: 'Outbound ledger',
  description: "Keeps a list of every outside site the Browser window reached or was refused, in Tools & connectors.",
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 68,
  routes: (app, ctx) => routes(app, ctx),
  service(ctx) {
    const ledger = ledgerFor(ctx);
    const stop = onProxyConnection((c) => { ledger.record(c); });
    return () => { stop(); ledger.save(); };
  },
  stores: [{
    name: 'Sites the Browser window reached',
    where: 'kv',
    perProject: false,
    whyNotPerProject: "One proxy serves the whole Browser window, so a row can't say which project's tab made the connection.",
    prune: (ctx, now) => ledgerFor(ctx).prune(now),
  }],
};
