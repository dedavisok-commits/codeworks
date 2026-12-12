import type { ServerFeature } from '../types.js';
import { parkerFor } from './parker.js';
import { routes } from './routes.js';
import { KEY, parse } from './state.js';

/**
 * Park the fleet. One button before a deploy, a reboot or bed: every working session of the owner's that Park may ask
 * gets one Up next request to stop at a safe point, write a handoff file and, only where it is safe (a git repository with no other
 * session in the folder), commit its unfinished work on a branch of its own; Bring back later resumes the ones that ended and points
 * each at its file. It acts only on the owner's press, writes nothing except Up next jobs and its own state, and spends a turn in
 * every session it touches. Folder: pick.ts (who is asked, who is left alone and why), parker.ts (the list, the status, Bring back),
 * text.ts (the words), state.ts (what is kept), routes.ts. The Up next job carries `park: true` (services/upNext.ts). Web: web/src/features/park/.
 */
export const feature: ServerFeature = {
  id: 'park',
  title: 'Park the fleet',
  description: 'One button asks every working session to stop at a safe point and write a handoff; another brings them back.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 31,
  routes,
  /** Nothing runs while it is on; turning it off ends a Bring back under way. */
  service(ctx) { return () => { parkerFor(ctx).stop(); }; },
  stores: [{
    name: 'Park list',
    where: 'kv',
    perProject: false,
    whyNotPerProject: 'The list holds session ids, folders and file names for the sessions parked together, not a project.',
    prune: (ctx, now) => {
      const s = parse(ctx.kv.get<unknown>(KEY, null));
      if (!s || now - s.at < 14 * 24 * 3_600_000) return 0;
      if (Object.values(s.rows).some((r) => ['waiting', 'parked', 'returning'].includes(r.state))) return 0; // still in use
      parkerFor(ctx).forget();
      return Object.keys(s.rows).length;
    },
  }],
};
