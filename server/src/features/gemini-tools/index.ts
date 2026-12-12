import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import geminiToolsRoutes from './routes.js';
import { eraseUse, migrate, pruneUse, useRows } from './usage.js';

/**
 * Gemini tools: the bridge tools make_image and watch_video (mods/codeworks-bridge/hooks/parts/geminiTools.ts) give every
 * session Gemini's picture making and video watching, which Claude doesn't have. CodeWorks itself runs agy, Google's
 * Antigravity command-line tool, signed in to the owner's Google subscription (no API key, no billing): run.ts starts it,
 * tools.ts does the two jobs (pictures saved in the project's generated-images folder; YouTube links downloaded first with
 * yt-dlp), usage.ts keeps the daily caps (50 pictures and 20 videos per project), routes.ts the bridge's two routes.
 * Off by default in the clean edition, where agy may not be installed or signed in. Help: web/src/help/topics/gemini-tools.md.
 */
export const feature: ServerFeature = {
  id: 'gemini-tools',
  title: 'Gemini images and video',
  description: "Gives every session two tools that use Gemini through your Google subscription's agy sign-in: make a picture (saved in the project's generated-images folder) and watch a video file or YouTube link.",
  group: 'add',
  edition: 'both',
  defaultOn: { home: true, clean: false },
  migrate,
  routes: (app, ctx) => geminiToolsRoutes(app, ctx),
  stores: [{
    name: "Each project's daily count of Gemini pictures and videos",
    where: 'db',
    perProject: true,
    prune: (ctx, now) => pruneUse(ctx.db, now),
    eraseProject: (ctx, projectPath) => {
      eraseUse(ctx.db, projectPath);
      try { const real = fs.realpathSync(projectPath); if (real !== projectPath) eraseUse(ctx.db, real); } catch { /* gone */ }
    },
    exportProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      const rows = useRows(ctx.db, real);
      return rows.length ? [{ path: 'daily-use.json', data: `${JSON.stringify({ project: real, days: rows }, null, 2)}\n` }] : [];
    },
  }],
};
