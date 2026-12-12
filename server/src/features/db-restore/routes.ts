import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { restoreKeepMs } from '../../lib/retention.js';
import { isClean } from '../../profile/index.js';
import { restorePoints } from '../../services/restorePoints.js';
import { forgetLogin, loginOf, restoreGrantsProblem, saveScratchLogin, scratchLoginOf, scratchTarget, trySaveLogin } from '../../services/databases.js';
import { copiesOf, copyable, holdFolder, recentHold, startHold, waitHold } from './copies.js';
import { busyWhy, compare, putBackDatabase } from './putBack.js';

/**
 * Database restore points' routes. Window routes (behind the login; writes need the CSRF token): the project's copies and
 * logins, the row-count compare, the restore login (home), and putting a database back. Every one but the listing (names and
 * counts only) is the person's own: storing or forgetting a login, the compare and putting a database back also need
 * lib/personCheck.ts (through Apache from one of the
 * person's devices, or the clean edition's Access pass; never from a Claude session's programs). Copies never leave
 * CodeWorks: no route sends one, or any of its rows (only table names and counts).
 *
 * Bridge routes (the loader adds the hook-key and running-session check): `hold` when a session is about to run a
 * database change (the bridge part, hooks/parts/dbRestore.ts): it starts a point with a copy and answers 'wait' or 'go';
 * `wait` holds up to 25 s more. They never answer "allow": the part only ever lets the command go as it would anyway, or
 * refuses it.
 */
export async function dbRestoreRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const q = (req: { query: unknown }) => (req.query ?? {}) as Record<string, unknown>;
  const b = (req: { body: unknown }) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const person = async (req: FastifyRequest) => {
    const why = await personRefusal(ctx, req);
    if (why) throw Object.assign(new Error(`Only you can do that, from your own browser: ${why}`), { statusCode: 403 });
  };

  /** The project's declared MariaDB databases with their restore login, and every point's copies (never their contents). */
  app.get('/api/db-restore', async (req) => {
    const rp = restorePoints(ctx);
    const l = await rp.list(q(req).folder);
    if (l.refused) return { folder: l.folder, enabled: false, refused: l.refused, databases: [], copies: {} };
    const real = l.folder;
    const own = isClean();
    return {
      folder: real, enabled: l.enabled, own,
      databases: copyable(ctx, real).map((d) => ({ id: d.id, database: d.database, login: own ? 'own' : loginOf(real, d, 'restore') })),
      // The one login a put-back proves copies with (rights on the scratch databases only): made by CodeWorks on a clean server.
      scratch: scratchLoginOf(real) ?? (own ? 'auto' : null),
      // The grant a home scratch login needs for this project (its own scratch databases only).
      scratchTarget: `${scratchTarget(real)}.*`,
      copies: copiesOf(ctx, real),
      busy: busyWhy(ctx, real),
      // How long the copies are kept: they go with their point, kept as long as Data and retention says (48 hours unless changed).
      keepHours: Math.round(restoreKeepMs() / 3600_000),
    };
  });

  /** Home edition: the restore login for one declared database (tried first; never replaces a working one). */
  app.post('/api/db-restore/login', async (req) => {
    await person(req);
    const { folder, id, user, password } = b(req);
    const real = restorePoints(ctx).folderOf(folder);
    const d = copyable(ctx, real).find((x) => x.id === id);
    if (!d) throw Object.assign(new Error('This project declares no MariaDB database by that name.'), { statusCode: 404 });
    // Tried, and its grants checked, before it is kept: one that can't copy and put back says what it lacks.
    return { login: await trySaveLogin(real, d, user, password, false, 'restore', (trial) => restoreGrantsProblem(real, d, trial)) };
  });

  /** Home edition: the scratch login (tried, and refused unless its only rights are on `cw\_restore\_%`). */
  app.post('/api/db-restore/scratch-login', async (req) => {
    await person(req);
    const { folder, user, password } = b(req);
    const real = restorePoints(ctx).folderOf(folder);
    const d = copyable(ctx, real)[0];
    if (!d) throw Object.assign(new Error('This project declares no MariaDB database.'), { statusCode: 404 });
    return { scratch: await saveScratchLogin(real, d, user, password) };
  });

  app.post('/api/db-restore/login/forget', async (req) => {
    await person(req);
    const { folder, id } = b(req);
    const real = restorePoints(ctx).folderOf(folder);
    const d = copyable(ctx, real).find((x) => x.id === id);
    if (d) forgetLogin(real, d, 'restore');
    return { ok: true };
  });

  /** Row counts then and now (and tables added and gone since), shown before a put-back. */
  app.get('/api/db-restore/compare', async (req) => { await person(req); return compare(ctx, q(req).folder, q(req).point, q(req).id); });

  /** Put the database back from a point's copy (and the files too, when `files`). */
  app.post('/api/db-restore/restore', async (req) => {
    await person(req);
    const { folder, point, id, dropNew, files } = b(req);
    const db = await putBackDatabase(ctx, folder, point, id, dropNew);
    if (files !== true) return { ...db, files: null };
    // The database is back whatever happens to the files: their error comes with its result, never instead of it.
    try { return { ...db, files: await restorePoints(ctx).restore(folder, point) }; } catch (e) {
      return { ...db, files: null, filesError: (e as Error).message };
    }
  });

  /** The bridge part, before a database change: start a point with a copy, or let go when there is nothing to copy. */
  app.post('/api/mod/db-restore/hold', async (req) => {
    const { sessionId, command } = b(req);
    const real = holdFolder(ctx, sessionId);
    if (!real) return { action: 'go' };
    // A run of changes (a migration, then its seeding) shares the copy taken before the first, for a minute: the store
    // doesn't fill with copies of one moment.
    if (recentHold(ctx, real)) return { action: 'go' };
    const holdId = startHold(ctx, real, typeof command === 'string' ? command.slice(0, 300) : 'A database change');
    return { action: await waitHold(holdId, 3_000), holdId };
  });

  app.post('/api/mod/db-restore/wait', async (req) => ({ action: await waitHold(b(req).holdId), holdId: b(req).holdId }));

}
