import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: always on, no switch.
export const feature: ServerFeature = {
  id: 'sw-always', title: 'Always', description: 'A test fixture.', group: 'none', edition: 'both',
  async routes(app) { app.get('/api/sw-always', async () => ({ ok: true })); },
};
