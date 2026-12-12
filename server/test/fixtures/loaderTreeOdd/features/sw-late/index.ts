import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture (test/features/loader.edge.test.ts): its routes pass the loader's throwaway-Fastify probe but throw in
// the real app, which already has the `cookies` request decorator (the cookie plugin): the loader must refuse it, not stop the start.
export const feature: ServerFeature = {
  id: 'sw-late', title: 'Fails late', description: 'A test fixture.', group: 'add', edition: 'both', defaultOn: { home: true, clean: true },
  async routes(app) {
    app.decorateRequest('cookies', null);
    app.get('/api/sw-late', async () => ({ ok: true }));
    app.post('/api/mod/sw-late/ping', async () => ({ ok: true }));
  },
};
