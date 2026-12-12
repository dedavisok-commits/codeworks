import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { eraseProject, exportProject } from './store.js';

/**
 * Mobile test flows as plain files (part of Android tools, so on only while that switch is on: needs
 * 'android-tools'). A flow is `flows/<name>.mobile.json` in an Android project (format.ts), run by CodeWorks on the marked
 * test phone or a marked emulator (runner.ts, with the adb command table in steps.ts), with pass, fail or could-not-run for
 * each step and a failed flow in the Error inbox. Folder: format.ts (the file format and its checks), files.ts (safe
 * reading and writing), screen.ts (reading the phone's screen), steps.ts (adb commands), runner.ts, store.ts (results),
 * routes.ts. No switch of its own (group 'none'): Android tools' switch turns it on and off, in both editions.
 */
export const feature: ServerFeature = {
  id: 'android-flows',
  title: 'Mobile test flows',
  description: 'Runs phone tests written as plain files in an Android project on the test phone or a marked emulator.',
  group: 'none',
  edition: 'both',
  needs: 'android-tools',
  idea: 91,
  routes,
  stores: [
    {
      name: 'Last result and screenshots of each mobile flow', where: 'files', perProject: true,
      eraseProject: (_ctx, project) => eraseProject(project),
      exportProject: (_ctx, project) => exportProject(project),
    },
  ],
};
