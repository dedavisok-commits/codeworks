import type { ServerFeature } from '../types.js';
import { forgetProjectLogins, loginsOfProject } from '../../services/databases.js';
import { databaseRoutes } from './routes.js';
import { allLanes, forgetLoginLater } from '../lanes/lanes.js';

/**
 * The Database window: a project's declared databases, their tables and rows, read-only queries and a
 * layout drawing. The shared part (the declaration, the logins, running SQL) is services/databases.ts, which database
 * restore points (15) and 43 use too; this folder is the window's routes. Web side: web/src/features/database/.
 */
export const feature: ServerFeature = {
  id: 'database',
  title: 'Database window',
  description: "Adds the Database window: browse the tables of the databases a project declares, run read-only queries and draw the layout.",
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 14,
  routes(app, ctx) { return databaseRoutes(app, ctx); },
  stores: [{
    name: 'Database logins',
    where: 'files',
    perProject: true,
    // CodeWorks' copies of the logins (DATA_DIR/databases/); a login CodeWorks created stays on the server.
    // After every other store (eraseLast): Delete project takes the project's copy sites away with the copy-database
    // login. A copy site it couldn't take away keeps its record, and then that login is kept too, so Take away still can.
    eraseLast: true,
    eraseProject(ctx, projectPath) {
      const sitesLeft = allLanes(ctx.kv).some((l) => l.project === projectPath && l.database);
      forgetProjectLogins(projectPath, { keepLane: sitesLeft });
      // The kept login goes with the last of those sites (Take away), never left behind for good.
      if (sitesLeft) forgetLoginLater(ctx.kv, projectPath);
    },
    // Who signs in to which database, never a password.
    exportProject(_ctx, projectPath) {
      const logins = loginsOfProject(projectPath).map(({ engine, database, user, created }) => ({ engine, database, user, created }));
      return logins.length ? [{ path: 'logins.json', data: JSON.stringify({ note: 'Passwords are never exported.', logins }, null, 2) + '\n' }] : [];
    },
  }],
};
