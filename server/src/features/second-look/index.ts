import { setNotMates } from '../../services/folderMates.js';
import type { ServerFeature } from '../types.js';
import { launch } from './launch.js';
import { routes } from './routes.js';
import { startWatch } from './watch.js';
import { reviewerSessions, stores } from './store.js';

/**
 * Second look. One press on the Changes window starts a fresh helper session that has not seen how the work was
 * done: it reads a pinned copy of the changes and the project's Requirements and reports ranked findings with the
 * report_findings tool (bridge part parts/secondLook.ts). It only reports: plan mode, no Bypass and deny rules on the edit tools.
 * Reviews are kept in CodeWorks' private reviews folder (store.ts), not the project, so no session can rewrite a finding. Sending findings to the session goes through Up next.
 * Folder: review.ts (the findings), store.ts (the private files and record), notes.ts (what the reviewer is told), launch.ts, routes.ts, pin.ts.
 */
export const feature: ServerFeature = {
  id: 'second-look',
  title: 'Second look',
  description: 'One press starts a fresh helper that has not seen how the work was done, reads your changes and Requirements, and reports ranked findings. It never edits.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 21,
  routes,
  launch,
  // While it is on, a reviewer (known by its private record, never by its name) is not a folder mate to warn about.
  service(ctx) {
    const stopWatch = startWatch(ctx);
    let known = new Set<string>();
    let at = 0;
    setNotMates((v) => {
      if (Date.now() - at > 1000) { known = reviewerSessions(); at = Date.now(); }
      return known.has(v.id);
    });
    return () => { setNotMates(null); stopWatch(); };
  },
  stores,
};
