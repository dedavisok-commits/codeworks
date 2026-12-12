import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: declares one route twice, so Fastify would refuse it; the loader refuses the feature first.
export const feature: ServerFeature = {
  id: 'sw-zdup', title: 'Duplicate', description: 'A test fixture.', group: 'add', edition: 'both', defaultOn: { home: true, clean: true },
  async routes(app) { app.get('/api/sw-zdup/x', async () => ({})); app.get('/api/sw-zdup/x', async () => ({})); },
};
