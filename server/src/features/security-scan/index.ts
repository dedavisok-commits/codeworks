import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import securityScanRoutes from './routes.js';
import { scanStore } from './store.js';

/**
 * Security scan: a button on a project's row on Home starts a session in that project with one fixed job lined up in
 * its Up next, which runs Anthropic's Claude Security plugin (turned on for the project through the Mods window like any other mod) on
 * the branch's changes (the cheaper default) or on the whole repository. CodeWorks then reads the files the plugin wrote, files each
 * finding in the Error inbox under Security filter (the one list of findings), and turns the findings the owner ticks
 * into Up next jobs that ask the plugin to draft a patch. The fuel stop refuses a start while its ceiling is reached and
 * holds the jobs. No model call is made by CodeWorks; nothing is installed. Folder: text.ts (the fixed words), report.ts (reading
 * a report), store.ts (the last scan), routes.ts. The web side: web/src/features/security-scan/. Help: web/src/help/topics/security-scan.md.
 */
export const feature: ServerFeature = {
  id: 'security-scan',
  title: 'Security scan',
  description: "Adds a Security scan button to each project on Home: it runs Anthropic's Claude Security plugin (once you have turned it on for the project) on the branch or the repository, files the findings under Security in the Error inbox, and lines up patch drafts for the ones you pick.",
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 63,
  routes: (app, ctx) => securityScanRoutes(app, ctx),
  stores: [{
    name: 'Security scan: the last scan and report read in each project (times, the report folder name and a count; no findings, those stay in the project and the Error inbox)',
    where: 'kv',
    perProject: true,
    eraseProject: (ctx, projectPath) => scanStore(ctx).erase(projectPath),
    exportProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      const s = scanStore(ctx).get(real);
      return Object.values(s).some((v) => v !== undefined) ? [{ path: 'security-scan.json', data: `${JSON.stringify({ project: real, ...s }, null, 2)}\n` }] : [];
    },
  }],
};
