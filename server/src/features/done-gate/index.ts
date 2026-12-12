import type { ServerFeature } from '../types.js';
import { gateFor } from './gate.js';
import { routes } from './routes.js';
import { stores } from './store.js';

/**
 * The Done gate. A plain file per project, <project>/.codeworks/plan/done.md, says what "done" means: a test
 * command, a lint command, the Style guide check and that the Requirements are marked met. When a turn that changed files
 * ends, CodeWorks runs the checks a person approved in the Plan window's Done tab and sends the turn back with what failed
 * (the bridge part parts/doneGate.ts asks for it); after the approved number of tries it hands the turn back to the person.
 * The gate is on for a project only after a person approves its commands. Folder: gate.ts (the logic), doneFile.ts (the
 * file's format), store.ts (what is kept per project), routes.ts; the shared command runner is server/src/lib/commandRunner.ts.
 */
export const feature: ServerFeature = {
  id: 'done-gate',
  title: 'Done gate',
  description: 'When a turn that changed files ends, runs the project\'s approved test and lint commands and sends the turn back with what fails.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 7,
  routes,
  service(ctx) {
    const gate = gateFor(ctx);
    gate.settleOrphans();
    return () => { gate.runs.cancelAll(); };
  },
  stores,
};
