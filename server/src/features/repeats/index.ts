import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { startRepeater } from './run.js';
import { listJobs, saveJobs } from './store.js';

/**
 * Repeating jobs. A message the owner writes once and CodeWorks sends again on a schedule ("weekdays at 6am"), each
 * time into a new helper session in the project that stops at a token limit and closes itself once it has reported. Folder: job.ts
 * (what a job is and every check on one), store.ts (kept in CodeWorks' database, never in a project), run.ts (the timer and the
 * skip rules), routes.ts (owner-only). The schedule words are lib/schedule.ts. The window part is its section in Up next.
 *
 * `settings` is empty on purpose: it only makes Settings draw this feature's card. Jobs are never made through the generic
 * settings route, which any signed-in call may use; they have their own routes that need the owner's own browser.
 */
export const feature: ServerFeature<Record<string, never>> = {
  id: 'repeats',
  title: 'Repeating jobs',
  description: 'Sends a message you wrote to a new helper session in a project on a schedule (for example weekdays at 6am), with a token limit per run, skipped while busy or over your limits.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 18,
  settings: { defaults: {}, parse: () => ({}) },
  routes,
  service: (ctx) => startRepeater(ctx),
  stores: [{
    name: 'Repeating jobs and their last runs',
    where: 'kv',
    perProject: true,
    eraseProject(ctx, projectPath) { saveJobs(ctx, listJobs(ctx).filter((j) => j.project !== projectPath)); },
    exportProject(ctx, projectPath) {
      const jobs = listJobs(ctx).filter((j) => j.project === projectPath).map(({ project: _p, ...j }) => j);
      return jobs.length ? [{ path: 'repeats.json', data: JSON.stringify(jobs, null, 2) }] : [];
    },
  }],
};
