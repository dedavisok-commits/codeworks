import type { ServerFeature } from '../types.js';
import { eraseMoments, momentsOf, migrate as migrateStore } from '../work-journal/store.js';
import { KEEP_DAYS, MAX_PER_PROJECT, OWNER, startBlame } from './record.js';
import blameRoutes from './routes.js';

/**
 * Session blame: which session made a commit, or the commit a line comes from, and what it was asked, from a
 * short masked copy of the moment saved when the session's own step made the commit (in the saved-moments store, the work
 * journal's table, its own rows: wanted_by 'session-blame'), kept 180 days. Help: web/src/help/topics/session-blame.md. The
 * web side: web/src/features/session-blame/.
 */
export const feature: ServerFeature = {
  id: 'session-blame',
  title: 'Session blame',
  description: 'Keeps a short, masked copy of the moment each commit a session makes, so the Changes window can say which session made a commit or a line, and why.',
  group: 'eng',
  edition: 'both',
  // Off to start with in both editions: it keeps copies of prompts on its own, which the owner turns on knowingly (the work
  // journal's privacy rule: nothing collected automatically until asked for).
  defaultOn: { home: false, clean: false },
  idea: 38,
  // The store is the work journal's table: its migrate makes it (and the wanted_by column) whichever feature loads first.
  migrate: migrateStore,
  routes: (app, ctx) => blameRoutes(app, ctx),
  service: (ctx) => startBlame(ctx),
  stores: [{
    name: 'Saved commit moments',
    where: 'db',
    perProject: true,
    prune: (ctx, now) => eraseMoments(ctx.db, OWNER, { before: now - KEEP_DAYS * 86_400_000 }),
    eraseProject: async (ctx, projectPath) => { await eraseMoments(ctx.db, OWNER, { project: projectPath }); },
    exportProject: (ctx, projectPath) => {
      const list = momentsOf(ctx.db, OWNER, projectPath, 'commit', MAX_PER_PROJECT); // every moment kept, not only the newest 5,000
      return list.length ? [{ path: 'session-blame.jsonl', data: list.map((e) => JSON.stringify({ at: new Date(e.ts).toISOString(), session: e.session, commit: e.text, detail: e.detail })).join('\n') + '\n' }] : [];
    },
  }],
};
