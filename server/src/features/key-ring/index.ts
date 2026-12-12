import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import keyRingRoutes from './routes.js';
import { keyRing } from './store.js';

/**
 * Key ring: a Keys tab in the Dev Console listing every key a console job made for the project: what it
 * is, where it was put, what it can do and a rotate-by day. Never the value. The console helper records a card with the
 * bridge tool console_key (mods/codeworks-bridge/hooks/parts/keyRing.ts) during an approved job; card.ts refuses anything
 * that reads like a key; store.ts keeps the cards in CodeWorks' own state folder; routes.ts serves the owner's tab
 * (person-only) and the tool. Help: web/src/help/topics/key-ring.md. The web side: web/src/features/key-ring/.
 */
export const feature: ServerFeature = {
  id: 'key-ring',
  title: 'Key ring',
  description: "Adds a Keys tab to the Dev Console: every key a console job made for the project, where it is kept, what it can do and when to rotate it (never the key itself).",
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 67,
  routes: (app, ctx) => keyRingRoutes(app, ctx),
  stores: [{
    name: 'Key ring cards (where keys are kept, never their values)',
    where: 'files',
    perProject: true,
    eraseProject: (ctx, projectPath) => keyRing(ctx).erase(projectPath),
    exportProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      const cards = keyRing(ctx).list(real);
      return cards.length ? [{ path: 'keys.json', data: `${JSON.stringify({ project: real, cards }, null, 2)}\n` }] : [];
    },
  }],
};
