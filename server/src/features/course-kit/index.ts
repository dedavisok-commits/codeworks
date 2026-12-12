import { startScratchSweep } from '../../lib/tmpSweep.js';
import { EDU_DEFAULT, type ServerFeature } from '../types.js';
import { labStore, markStores } from './labStore.js';
import { stores as recordStores } from './record.js';

const stores = [...recordStores, labStore, ...markStores];

/**
 * Course kit (Education): a course is an ordinary git repository with one folder per assignment (format.ts). Get assignment
 * (New project) makes a project from one folder; Hand in (Plan window, Assignment tab) runs the tests through the Done gate and packs
 * the work into a zip. Plain files, no vendor: nothing is sent anywhere, no school, student or teacher account is contacted.
 * The assumptions made while the school's and Anthropic's answers are not in are in assumptions.ts, all in one place.
 */
export const feature: ServerFeature = {
  id: 'course-kit',
  title: 'Course kit',
  description: 'Get an assignment from a teacher\'s course repository as a new project, and hand the work in as one file.',
  group: 'edu',
  edition: 'both',
  defaultOn: { ...EDU_DEFAULT },
  idea: 8,
  stores,
  // A running Score, Check or mark run is stopped when the feature is turned off. While this feature is on, a project's assignment
  // can set its Learning dial level (levelSource.ts); that module is imported when the service starts.
  service() {
    let stop: (() => void) | null = null;
    let stopped = false;
    void import('./levelSource.js').then((m) => { if (!stopped) stop = m.startLevelSource(); }, () => undefined);
    // Scratch folders a run left behind when CodeWorks stopped in the middle of it (each run removes its own when it ends).
    const stopSweep = startScratchSweep(['cw-skillscore-', 'cw-skilllab-', 'cw-skillcost-', 'cw-mark-', 'cw-packet-', 'cw-handin-', 'cw-course-']);
    return () => {
      stopped = true; stop?.(); stopSweep();
      void import('./scoring.js').then((m) => m.scoreCancel(), () => undefined);
      void import('./lab.js').then((m) => m.labCancel(), () => undefined);
      void import('./mark.js').then((m) => m.markCancel(), () => undefined);
    };
  },
  // Imported when asked for, so loading this module stays light (the loader holds a feature's import to 5 s).
  async routes(app, ctx) { await (await import('./routes.js')).courseRoutes(app, ctx); },
  async newProject(input, ctx) { return (await import('./apply.js')).newProjectFromCourse(input, ctx); },
};
