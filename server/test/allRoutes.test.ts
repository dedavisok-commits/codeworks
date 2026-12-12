import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { extraRoutes } from '../src/plugins.js';
import { makeCtx } from './testctx.js';

// Production registers every route plugin together; a path declared twice only fails there (it once took the
// service down after a deploy). Build the whole app exactly as the service does.
describe('all routes together', () => {
  it('registers without duplicate routes', async () => {
    const t = makeCtx();
    const app = await buildApp(t.ctx, extraRoutes);
    await expect(app.ready()).resolves.toBeDefined();
    await app.close();
    await t.cleanup();
  });
});
