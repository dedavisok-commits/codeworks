import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: a bridge address that is not POST, so the loader refuses the feature.
export const feature: ServerFeature = {
  id: 'sw-modget', title: 'Bridge GET', description: 'A test fixture.', group: 'add', edition: 'both', defaultOn: { home: true, clean: true },
  async routes(app) { app.get('/api/mod/sw-modget/list', async () => ({})); },
};
