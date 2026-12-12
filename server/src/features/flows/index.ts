import type { ServerFeature } from '../types.js';
import { browsers } from '../../services/browser.js';
import { eraseProject } from './store.js';
import { recordings, routes } from './routes.js';
import { resultsOf } from './store.js';

/**
 * Flows: Record in a Browser window saves a short click-through as `flows/<name>.flow.json` in the project, and Replay runs
 * it again in a fresh page of CodeWorks' own browser and writes pass or fail. A pass means every step and check ran, not that the
 * work is right. The file format (format.ts), the recorder (recorder.ts), Replay (runner.ts), the files (files.ts), results (store.ts)
 * and the routes (routes.ts). The service only listens to the Browser windows' input while the feature is on, and forgets every
 * recording when it stops.
 */
export const feature: ServerFeature = {
  id: 'flows',
  title: 'Flows (record a browser run)',
  description: 'Adds Record and Replay to the Browser window: save a click-through of your page as a plain file in the project and replay it to see pass or fail.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 89,
  routes,
  service(ctx) {
    recordings.ctx = ctx;
    const off = browsers.addInputTap((tab, m) => recordings.tap(tab, m), (key) => recordings.has(key));
    const timer = setInterval(() => recordings.sweep(), 60_000);
    timer.unref();
    return () => { off(); clearInterval(timer); recordings.clear(); recordings.ctx = null; };
  },
  stores: [{
    name: 'Flow replay results', where: 'kv', perProject: true,
    eraseProject: (ctx, project) => eraseProject(ctx, project),
    exportProject: (ctx, project) => [{ path: 'flow-results.json', data: JSON.stringify(resultsOf(ctx, project), null, 2) }],
  }],
};
