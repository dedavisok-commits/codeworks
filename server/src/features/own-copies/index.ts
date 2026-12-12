import type { ServerFeature } from '../types.js';
import type { KV } from '../../lib/db.js';
import { loadOwnCopies } from './copies.js';
import ownCopyRoutes from './routes.js';

/**
 * Own-copy sessions: New session's "Work in its own copy" starts a session in a git worktree of the project
 * on its own branch (made by CodeWorks: copies.ts, started from routes/sessions.ts), so two sessions in one
 * project don't overwrite each other. The Changes window's Own copy tab compares the copy with where it started, and
 * merges or removes it. Help: web/src/help/topics/own-copies.md. The web side: web/src/features/own-copies/.
 *
 * Off: no new copies, and the tab, row and badges go. Copies made before stay where they are (folders and branches are in
 * git), and their sessions run on: nothing is ever taken away by a switch.
 */
export const feature: ServerFeature = {
  id: 'own-copies',
  title: 'Own-copy sessions',
  description: 'Lets a new session work in its own copy of the project (a git worktree on its own branch), then merge or remove it from the Changes window.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 2,
  routes: (app, ctx) => ownCopyRoutes(app, ctx),
  stores: [{ name: 'Which copies CodeWorks made', where: 'kv', perProject: true,
    eraseProject: (ctx, projectPath) => { forget(ctx, projectPath); },
    exportProject: (ctx, projectPath) => {
      const list = Object.values(ctx.kv.get<Record<string, { project?: string }>>('ownCopies', {})).filter((c) => c?.project === projectPath);
      return list.length ? [{ path: 'own-copies.json', data: JSON.stringify(list, null, 2) + '\n' }] : [];
    } }],
};

/** Forget a project's copies in the record (Delete project). Their folders and branches stay, in git; Delete project's list names the folders. */
function forget(ctx: { kv: KV }, projectPath: string) {
  const all = ctx.kv.get<Record<string, { project?: string }>>('ownCopies', {});
  const next = Object.fromEntries(Object.entries(all).filter(([, c]) => c?.project !== projectPath));
  ctx.kv.set('ownCopies', next);
  loadOwnCopies(ctx.kv);
}
