import type { ServerFeature } from '../types.js';
import routes from './routes.js';
import { startQueue } from './service.js';
import { migrate, stores } from './store.js';

/**
 * Finished-work queue with review debt: one card per finished job across projects (what was asked, what
 * changed, what ran, what CodeWorks couldn't see verified) with Land, Send back and Park, and a count of finished work nobody
 * has looked at. It replaces the old 30-minute "finished its turn" rows. Land on a job from an own copy is the real merge
 * (the Own-copy sessions feature). Folder: rules.ts (the pure rules), service.ts (listens for the end of a turn), store.ts
 * (the cards), routes.ts. Help: web/src/help/topics/finished.md. The web side: web/src/features/finished-work/.
 */
export const feature: ServerFeature = {
  id: 'finished-work',
  title: 'Finished-work queue',
  description: 'Keeps one card for each finished job that changed something, with Land, Send back and Park, and counts the finished work nobody has looked at.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 13,
  migrate,
  routes: (app, ctx) => routes(app, ctx),
  service: (ctx) => startQueue(ctx),
  stores,
};
