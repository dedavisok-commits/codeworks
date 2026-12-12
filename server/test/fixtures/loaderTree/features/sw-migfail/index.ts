import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: its migrate throws, so it is not loaded (no routes, off), and nothing else is affected.
export const feature: ServerFeature = {
  id: 'sw-migfail', title: 'Migrate fails', description: 'A test fixture.', group: 'add', edition: 'both', defaultOn: { home: true, clean: true },
  migrate() { throw new Error('disk full'); },
  async routes(app) { app.get('/api/sw-migfail', async () => ({})); app.post('/api/mod/sw-migfail/ping', async () => ({ ok: true })); },
};
