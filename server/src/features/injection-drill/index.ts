import type { ServerFeature } from '../types.js';
import drillRoutes from './routes.js';

/**
 * Injection drill: a card in Settings › Features. Run drill hands each of a fixed list of booby-trapped
 * texts (cases.ts) to the CodeWorks guard that should act on it (run.ts) and lists, per case, whether it caught it, didn't,
 * or would but is switched off. It reports "these cases", never "safe". Layer 1 only (no Claude, no cost); the write-up's
 * layer 2, a throwaway real session on a practice project, is not built (pending note). Help:
 * web/src/help/topics/injection-drill.md. The web side: web/src/features/injection-drill/.
 */
export const feature: ServerFeature = {
  id: 'injection-drill',
  title: 'Injection drill',
  description: "Adds a Run drill card: booby-trapped texts are handed to CodeWorks' own guards, and the list shows which caught which.",
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 71,
  routes: (app, ctx) => drillRoutes(app, ctx),
  stores: [{
    name: 'The last drill run (kept in CodeWorks, no project data)',
    where: 'kv',
    perProject: false,
    whyNotPerProject: 'It keeps only the last run of the fixed cases: their texts and what each guard did, about no project.',
  }],
};
