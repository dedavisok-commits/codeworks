import type { ServerFeature } from '../types.js';
import rewindRoutes from './routes.js';

/**
 * Rewind rail: a Rewind tab in the Changes window with one list of a session's messages, the restore
 * points they took and the project's commits, "Put the files back to here" through the Restore points' own restore, and
 * "Start a new session from here" (fork.ts: a new own copy, with a brief of the conversation up to that message
 * and, if wanted, that moment's files; the session picked from is left alone). Help:
 * web/src/help/topics/rewind.md. The web side: web/src/features/rewind/.
 */
export const feature: ServerFeature = {
  id: 'rewind',
  title: 'Rewind rail',
  description: "Adds a Rewind tab to the Changes window: a session's messages, restore points and commits on one list, and a way to put the files back to before a message.",
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 46,
  routes: (app, ctx) => rewindRoutes(app, ctx),
  stores: [{ name: 'Nothing of its own', where: 'files', perProject: false, whyNotPerProject: 'It keeps nothing: the rail is built on request from the session log, the restore points and git.' }],
};
