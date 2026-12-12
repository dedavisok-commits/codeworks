import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { androidDevices } from '../services/android/devices.js';
import { Emulators } from '../services/android/emulator.js';

/**
 * Android tools round 2: the emulator, for the Phone window's "Or use an emulator". List the
 * AVDs, start one headless, stop the one that is running. CodeWorks never stops an emulator on its own.
 */
export default async function androidEmulatorRoutes(app: FastifyInstance, ctx: Ctx) {
  const devs = androidDevices(ctx);
  const emus = new Emulators({ devices: () => devs.refresh() });

  app.get('/api/android/emulators', async () => emus.list());

  app.post('/api/android/emulators/:name/start', async (req) => {
    const r = await emus.start((req.params as { name: string }).name);
    void devs.refresh();
    return r;
  });

  app.post('/api/android/emulators/:name/stop', async (req) => {
    const r = await emus.stop((req.params as { name: string }).name);
    return { ...r, devices: await devs.refresh() };
  });
}
