import type { ServerFeature } from '../types.js';
import { forgetPullRequests, pullRequests } from './poller.js';
import { routes } from './routes.js';
import { stores } from './store.js';

/**
 * Pull request and checks strip. For each project the person turns it on for, CodeWorks reads the current branch's pull
 * request with GitHub's gh program (no model tokens): one line on the session's tab, its Home row and the Changes window ("PR #12 ·
 * checks passing · review needed"). Failing checks become Error inbox rows (source `ci`), fixed again when they pass, and two
 * buttons line up "Fix failing checks" and "Fix review comments" in Up next. Open pull request shows the exact commands first.
 * Folder: parse.ts (reading gh's output), gh.ts (running gh and git), poller.ts, routes.ts, store.ts.
 */
export const feature: ServerFeature = {
  id: 'pull-requests',
  title: 'Pull request strip',
  description: 'Shows the current branch\'s pull request and checks on the session tab, Home and Changes (read with gh, no tokens), turns failing checks into Error inbox rows and lines up fix jobs. Per project, opt in.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 22,
  routes,
  service(ctx) {
    const stop = pullRequests(ctx).start();
    return () => { stop(); forgetPullRequests(ctx); };
  },
  stores,
};
