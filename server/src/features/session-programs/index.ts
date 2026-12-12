import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * See and stop a session's programs. A "By session" view in the Activity page's System pane: for a session on this
 * server, the programs under its terminal as a tree with state, CPU, memory and running time, read from /proc only while a view
 * is open; a badge on one that has used about a full core for a long time or has done nothing at all for a long time; and Stop
 * and Force stop that only the person's click can press. Stuck detection keeps its rule: it tells and never acts, and nothing
 * here signals a program on its own. Files: procs.ts (the /proc readings), watch.ts (the badges), stop.ts (every check before a
 * signal), routes.ts. The web side is web/src/features/session-programs/.
 */
export const feature: ServerFeature = {
  id: 'session-programs',
  title: "A session's programs",
  description: "Shows the programs each session has running, with CPU and memory and a badge on one that has spun or gone silent, and lets you press Stop on one. Nothing is ever stopped by itself.",
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 81,
  routes,
  stores: [],
};
