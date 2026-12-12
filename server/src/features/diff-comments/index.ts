import type { ServerFeature } from '../types.js';
import diffCommentRoutes from './routes.js';

/**
 * Line comments on the diff: in the Changes window, click a line number in a diff, type a comment, collect
 * several across files, read the one message they make, and line it up in Up next or put it in the Conversation message
 * box. The comments wait in the browser (keyed by project, file and the diff they were written on) until sent or cleared.
 * Help: web/src/help/topics/diff-comments.md. The web side: web/src/features/diff-comments/.
 */
export const feature: ServerFeature = {
  id: 'diff-comments',
  title: 'Line comments on the diff',
  description: 'Lets you comment on lines of a diff in the Changes window and send the comments to Claude as one message, through Up next or the message box.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 3,
  routes: (app, ctx) => diffCommentRoutes(app, ctx),
  stores: [{ name: 'Nothing on the server', where: 'files', perProject: false, whyNotPerProject: 'It keeps nothing on the server: comments wait in the browser that wrote them until they are sent or cleared.' }],
};
