import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { startWorkHealth } from './service.js';
import { migrate, stores } from './store.js';

/**
 * Work health trends. Per project, week by week: how long a turn takes to finish, how much of it is time waiting on the
 * owner, whether the tests passed when a turn ended, and signs that work was redone (a restore, a "Not yet:" prompt, a revert, a
 * file edited again within a day). Trends and counts only, with "not enough data" for small samples; no targets, no scores, no
 * rankings, no comparison between projects or people. It reads CodeWorks' own records and the project's git, so it costs no Claude
 * usage. The window part is a section of the To-do & plan window (web/src/features/work-health/). Folder: calc.ts (weeks, medians,
 * the not-enough-data rules), tracker.ts (events into samples), store.ts, service.ts, git.ts, report.ts, routes.ts.
 */
export const feature: ServerFeature = {
  id: 'work-health',
  title: 'Work health trends',
  description: 'Shows, week by week, how long turns take, how long you wait, whether tests pass at the end of a turn, and signs of work redone.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 55,
  migrate,
  routes,
  service(ctx) {
    const w = startWorkHealth(ctx);
    return () => w.stop();
  },
  stores,
};
