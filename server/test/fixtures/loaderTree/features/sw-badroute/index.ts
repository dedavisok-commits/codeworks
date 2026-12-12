import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: a route that is not under its own id, so the loader refuses the feature.
export const feature: ServerFeature = {
  id: 'sw-badroute', title: 'Bad route', description: 'A test fixture.', group: 'add', edition: 'both', defaultOn: { home: true, clean: true },
  async routes(app) { app.get('/api/sessions/mine', async () => ({})); },
};
