import { EDU_DEFAULT, type ServerFeature } from '../types.js';
import { packetJsonl, packetMarkdown } from './packet.js';
import { JOURNAL_KINDS } from './record.js';
import journalRoutes from './routes.js';
import { startJournal } from './service.js';
import { journalSettings, settingsNow, type JournalSettings } from './settings.js';
import { checkChain, entries, eraseProject, migrate, pruneLines, stats, tokensBySession } from './store.js';

/**
 * Work journal and hand-in packet (Education): a masked record of how work was made in a project
 * (prompts, card answers, Claude's replies and steps, commits, test runs, refusals, tokens), kept in CodeWorks' own
 * database for each project its owner turns it on for, and a one-press packet the person previews and downloads. Help:
 * web/src/help/topics/work-journal.md. The web side: web/src/features/work-journal/.
 */
export const feature: ServerFeature<JournalSettings> = {
  id: 'work-journal',
  title: 'Work journal',
  description: 'Keeps a masked record of how the work was made in each project you turn it on for, which you can preview and download as a hand-in packet.',
  group: 'edu',
  edition: 'both',
  defaultOn: EDU_DEFAULT,
  idea: 9,
  migrate,
  settings: journalSettings,
  routes: (app, ctx, f) => journalRoutes(app, ctx, f),
  service: (ctx) => startJournal(ctx),
  stores: [{
    name: 'Work journal lines',
    where: 'db',
    perProject: true,
    prune: (ctx, now) => pruneLines(ctx.db, now, settingsNow(ctx).keepDays),
    eraseProject: async (ctx, projectPath) => { await eraseProject(ctx.db, projectPath); },
    exportProject: (ctx, projectPath) => {
      const list = entries(ctx.db, projectPath);
      if (!list.length) return [];
      const input = { project: projectPath, entries: list, stats: stats(ctx.db, projectPath), tokens: tokensBySession(ctx.db, projectPath), kinds: [...JOURNAL_KINDS], check: checkChain(ctx.db, projectPath), now: Date.now() };
      return [{ path: 'work-journal.md', data: packetMarkdown(input) }, { path: 'work-journal.jsonl', data: packetJsonl(input) }];
    },
  }],
};
