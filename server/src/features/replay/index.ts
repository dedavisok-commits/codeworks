import type { ServerFeature } from '../types.js';
import replayRoutes from './routes.js';

/**
 * Session replay: a Replay window that scrubs through a session moment by moment, from Claude Code's log,
 * the copies of the files CodeWorks kept, and the work journal's saved moments, all masked; it costs no usage and keeps
 * nothing. Help: web/src/help/topics/replay.md. The web side: web/src/features/replay/.
 */
export const feature: ServerFeature = {
  id: 'replay',
  title: 'Session replay',
  description: 'Adds a Replay window that steps through a session moment by moment (messages, steps, edits and the files before each message), masked and at no usage cost.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 47,
  routes: (app, ctx) => replayRoutes(app, ctx),
  stores: [{ name: 'Nothing of its own', where: 'files', perProject: false, whyNotPerProject: "It keeps nothing: each replay is built on request from the session's log, the restore points and the work journal." }],
};
