import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: a migrate that returns a promise that never settles; the loader refuses it after its time limit. It pushes its id to globalThis.__swHung as it starts to hang.
export const feature: ServerFeature = {
  id: 'sw-migslow', title: 'Migrate hangs', description: 'A test fixture.', group: 'add', edition: 'both', defaultOn: { home: true, clean: true },
  migrate() { ((globalThis as unknown as { __swHung?: string[] }).__swHung ??= []).push('sw-migslow'); return new Promise(() => undefined) as unknown as void; },
  async routes(app) { app.post('/api/mod/sw-migslow/ping', async () => ({ ok: true })); },
};
