import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture (test/features/loader.test.ts): a switch, routes (one for the bridge), a service, a table, a store, settings.
export const counters = (globalThis as unknown as { __swEng?: { started: number; stopped: number; pruned: number; pings: number; ownHook: number } }).__swEng ??= { started: 0, stopped: 0, pruned: 0, pings: 0, ownHook: 0 };

export const feature: ServerFeature<{ greeting: string }> = {
  id: 'sw-eng',
  title: 'Switch test',
  description: 'A test fixture with a switch.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  settings: {
    defaults: { greeting: 'hi' },
    parse: (v) => {
      const g = (v as { greeting?: unknown })?.greeting;
      if (typeof g !== 'string' || !g.trim()) throw new Error('The greeting must be some text.');
      return { greeting: g };
    },
  },
  migrate(db) { db.exec('CREATE TABLE IF NOT EXISTS f_sw_eng__rows (id INTEGER PRIMARY KEY, note TEXT)'); },
  async routes(app, _ctx, f) {
    app.get('/api/sw-eng/hello', async () => ({ text: f.settings().greeting }));
    app.get('/api/sw-eng/missing', async (_req, reply) => reply.code(404).send({ error: 'No such item' })); // the feature's own 404: never the off marker
    // The feature's own early hook and handler count their runs: neither may run for a bridge call the loader refused.
    app.addHook('onRequest', async (req) => { if (req.url.startsWith('/api/mod/sw-eng/')) counters.ownHook++; });
    app.post('/api/mod/sw-eng/ping', async () => { counters.pings++; return { ok: true }; });
  },
  service() { counters.started++; return () => { counters.stopped++; }; },
  stores: [{ name: 'Test rows', where: 'db', perProject: false, whyNotPerProject: 'a test fixture', prune: () => { counters.pruned++; return 2; } }],
};
