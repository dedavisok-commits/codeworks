import type { ServerFeature } from '../types.js';
import logMonitorRoutes from './routes.js';
import { monitorStore } from './store.js';

/**
 * Log monitors: while Claude works on a web project, a short note rides along with the result of its next tool
 * call when new PHP or Apache errors have reached the Error inbox for that project: "CodeWorks saw 2 new PHP errors in this project
 * since your last check (ids 41, 42). Use error_inbox_list to read them." The note holds numbers and fixed words only; the log
 * text (which a stranger on the internet can write) comes only through error_inbox_list's data fence. Off for every project until
 * the owner turns it on for it, in the Error inbox; throttled (notes.ts). A bridge part
 * (mods/codeworks-bridge/hooks/parts/logMonitors.ts) adds the note to classic.PostToolUse. Not built: the optional plugin monitor
 * that would watch while Claude is idle (whether an idle session wakes, and at what cost, is untested).
 * The web side: web/src/features/log-monitors/. Help: web/src/help/topics/log-monitors.md.
 */
export const feature: ServerFeature = {
  id: 'log-monitors',
  title: 'Log monitors',
  description: 'Tells Claude, in a short note with its next tool result, when new PHP or Apache errors reach the Error inbox for a project you turned it on for.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 65,
  routes: (app, ctx) => logMonitorRoutes(app, ctx),
  stores: [{
    name: 'Log monitors project switches (which projects are watched; no log text)',
    where: 'kv',
    perProject: true,
    eraseProject: (ctx, projectPath) => monitorStore(ctx).erase(projectPath),
    exportProject: (ctx, projectPath) => (monitorStore(ctx).isOn(projectPath) ? [{ path: 'log-monitors.json', data: `${JSON.stringify({ project: projectPath, on: true }, null, 2)}\n` }] : []),
  }],
};
