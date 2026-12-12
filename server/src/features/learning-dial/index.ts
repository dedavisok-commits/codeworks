import { EDU_DEFAULT, type ServerFeature } from '../types.js';
import { learningLaunch } from './launch.js';
import { eraseSetting, migrate, readSetting } from './levels.js';
import routes from './routes.js';
import { startYourTurn } from './yourTurn.js';

/**
 * The Learning dial (Education): a per-project setting for how much Claude does: Just do it, Explain, Pair,
 * Coach, Off. The level goes into new and restarted sessions' launch (launch.ts: Claude Code's output style, a neutral note, and
 * for Off a deny rule), the bridge mod refuses the edits Coach and Off rule out (rule.ts, mods/codeworks-bridge/hooks/parts/
 * learningDial.ts), a TODO(human) gap becomes a "Your turn" task (yourTurn.ts), and the Work journal records the level. A learning
 * aid and a clear rule, not exam security. The Coach style is the plugin mods/codeworks-learning (check.ts). assignment.ts is the
 * seam for the per-assignment level of the Course kit (not built yet). Help: web/src/help/topics/learning-dial.md.
 */
export const feature: ServerFeature = {
  id: 'learning-dial',
  title: 'Learning dial',
  description: 'Sets, for each project, how much Claude does: just do it, explain, pair (it leaves gaps for you), coach (it asks and hints) or off.',
  group: 'edu',
  edition: 'both',
  defaultOn: EDU_DEFAULT,
  idea: 10,
  migrate,
  routes: (app, ctx) => routes(app, ctx),
  service: (ctx) => startYourTurn(ctx),
  launch: (input, ctx) => learningLaunch(input, ctx),
  stores: [{
    name: 'Learning level of each project',
    where: 'db',
    perProject: true,
    eraseProject: (ctx, projectPath) => { eraseSetting(ctx.db, projectPath); },
    exportProject: (ctx, projectPath) => {
      const s = readSetting(ctx.db, projectPath);
      return s ? [{ path: 'learning-level.json', data: JSON.stringify({ level: s.level, files: s.files, setAt: s.setAt }, null, 2) }] : [];
    },
  }],
};
