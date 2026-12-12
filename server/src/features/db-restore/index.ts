import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import { restorePoints } from '../../services/restorePoints.js';
import { dropLeftoverScratch, pointHook } from './copies.js';
import { dbRestoreRoutes } from './routes.js';

/**
 * Database restore points (Safety): a copy of the project's declared MariaDB databases with its restore
 * points, held before a database change (the bridge part hooks/parts/dbRestore.ts), and putting a database back after
 * seeing row counts then and now. The copies' store and the hook are copies.ts; putting back is putBack.ts; the window's
 * parts are web/src/features/db-restore/. The declaration and the logins are services/databases.ts.
 */
export const feature: ServerFeature = {
  id: 'db-restore',
  title: 'Database restore points',
  description: "Keeps a copy of the project's declared databases with its restore points (and before a database change), so code and data can be put back together.",
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 15,
  routes(app, ctx) { return dbRestoreRoutes(app, ctx); },
  // While on, every restore point taken through take() also copies the declared databases (see copies.ts).
  service(ctx) {
    const rp = restorePoints(ctx);
    rp.setPointHook(pointHook(ctx));
    // Scratch databases and half-written copies a put-back or copy left when CodeWorks stopped: cleared in the background.
    void dropLeftoverScratch(ctx).catch(() => undefined);
    return () => rp.setPointHook(null);
  },
  stores: [{
    name: 'Database copies',
    where: 'files',
    perProject: true,
    // The project's copies go with its restore points store; erasing the project erases them.
    eraseProject(ctx, projectPath) {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone */ }
      fs.rmSync(restorePoints(ctx).dbDirOf(real), { recursive: true, force: true });
    },
    // Never exported: they hold the database's real data (password hashes included), and they are short-lived safety copies (kept with their point).
    exportProject() { return []; },
  }],
};
