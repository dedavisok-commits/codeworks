import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { NEEDS, headroom, setHeadroomOn, type Heavy } from '../../lib/headroom.js';
import { memoryReading } from '../../lib/memoryReading.js';
import type { ServerFeature } from '../types.js';

/**
 * Memory headroom check. Before Chrome starts (the Browser window) it compares the memory the kernel can still hand out
 * with the install options' figure for Chrome and, when that is short or tight, a window shows one plain sentence; a mod that
 * brings a language server shows how much is free (its need is not measured yet); the System pane has a card with the same
 * figures. It warns and never blocks: Chrome and every session start as before. The words and the arithmetic are in
 * server/src/lib/headroom.ts; this feature's service switches the check on and off for the places that use it. Adding code-server
 * to a client server (the third call site in the write-up) is lane 4D's.
 */
export const feature: ServerFeature = {
  id: 'memory-headroom',
  title: 'Memory headroom check',
  description: 'Before Chrome starts, or when a mod brings a language server, says in plain words how much memory is free right now. It warns and never blocks.',
  group: 'serv',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 80,
  routes: async (app: FastifyInstance, _ctx: Ctx) => {
    app.get('/api/memory-headroom', async () => {
      const mem = memoryReading();
      return {
        at: mem.at, ok: mem.ok, totalMb: Math.round(mem.totalKb / 1024), freeMb: Math.round(mem.availableKb / 1024), swapPercent: mem.swapPercent,
        items: (Object.keys(NEEDS) as Heavy[]).map((what) => ({ what, label: NEEDS[what].label, ...headroom(what, mem) })),
      };
    });
  },
  service() {
    setHeadroomOn(true);
    return () => setHeadroomOn(false);
  },
  stores: [],
};
