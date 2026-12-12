import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { isClean } from '../../profile/index.js';
import { requestDiagramWatcherRefresh } from '../../services/diagramWatcher.js';
import {
  cantRun, changeDeclarations, createLogin, declarationOf, forgetLogin, layoutText, loginOf, loginPlan, projectFolder,
  query, readDeclarations, tableRows, tables, trySaveLogin, writeLayout, type Declaration,
} from '../../services/databases.js';

/**
 * The Database window's routes (services/databases.ts does the work). Signed in like every /api route (writes need the
 * CSRF token); every one names a project folder, checked by projectFolder (a project folder itself, never locked or
 * skipped, its real path), and a database only by the id the project declares. Nothing here lists a server's databases.
 *
 * Every route is the owner's only (lib/personCheck.ts personRefusal, the Done gate's check: the login and its CSRF token,
 * Apache's device stamp on a connection Apache owns, or the Access pass on a clean server, and not a Claude session's
 * programs). The login cookie and the token are readable by a session's own programs, so "signed in" is not enough here:
 * a session could otherwise read a project's database, unmasked. "Can't tell" is a 403 and nothing runs. No session calls
 * these; one that ever must gets its own bridge route and gate, and never unmasks. Honest limit (as for the Done gate): a
 * session that can use sudo, or run code as www-data, can get past it.
 */
export async function databaseRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  /** The refusal (403) for a call that isn't the owner's own, from their browser; true when it was refused. */
  const notPerson = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can use the Database window, from your browser. ${no}` }); return true; }
    return false;
  };
  /** Every route goes through notPerson first. */
  const route = (method: 'get' | 'put' | 'post', url: string, handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    app[method](url, async (req, reply) => (await notPerson(req, reply)) ? reply : handler(req, reply));
  const q = (req: { query: unknown }) => (req.query ?? {}) as Record<string, unknown>;
  const b = (req: { body: unknown }) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  /** At most two runs at a time per project: a third waits for neither and is refused. */
  const busy = new Map<string, number>();
  const one = async <T>(real: string, fn: () => Promise<T>): Promise<T> => {
    const n = busy.get(real) ?? 0;
    if (n >= 2) throw Object.assign(new Error('Two queries are already running for this project; wait for one to finish.'), { statusCode: 429 });
    busy.set(real, n + 1);
    try { return await fn(); } finally { const m = (busy.get(real) ?? 1) - 1; if (m) busy.set(real, m); else busy.delete(real); }
  };
  const view = (real: string, d: Declaration) => {
    const why = cantRun(d.engine);
    const login = loginOf(real, d);
    return { ...d, login, ready: !why && (d.engine === 'sqlite' || !!login), ...(why ? { why } : {}) };
  };

  /** The project's declared databases, each with its login (never the password) and whether it can be read now. */
  route('get', '/api/database', async (req) => {
    const real = projectFolder(ctx, q(req).folder);
    const { declarations, problems } = readDeclarations(real);
    return { folder: real, declarations: declarations.map((d) => view(real, d)), problems, canCreateLogin: isClean() };
  });

  /** Add one declaration (`add`) or remove one by its id (`remove`), in the file as it is now; the rest is kept. */
  route('put', '/api/database/declarations', async (req) => {
    const { folder, add, remove } = b(req);
    const real = projectFolder(ctx, folder);
    if ((add === undefined) === (remove === undefined)) throw Object.assign(new Error('Send either add (a declaration) or remove (its id).'), { statusCode: 400 });
    const list = changeDeclarations(real, add !== undefined ? { add } : { remove });
    return { folder: real, declarations: list.map((d) => view(real, d)) };
  });

  /** Name a login (and its password, kept by CodeWorks only); it is tried once, and forgotten again if it can't sign in. */
  route('post', '/api/database/login', async (req) => {
    const { folder, id, user, password } = b(req);
    const real = projectFolder(ctx, folder);
    const d = declarationOf(real, id);
    // Tried first from a file of its own: a login that can't sign in never replaces one that works.
    return { login: await one(real, () => trySaveLogin(real, d, user, password)) };
  });

  /** Clean edition: the exact SQL that creates the read-only login, shown before anything runs. */
  route('post', '/api/database/login/plan', async (req, reply) => {
    if (!isClean()) return reply.code(403).send({ error: "On this server CodeWorks doesn't create database logins: name one instead." });
    const real = projectFolder(ctx, b(req).folder);
    return loginPlan(real, declarationOf(real, b(req).id));
  });

  /** Clean edition: run exactly what the plan showed (its hash). */
  route('post', '/api/database/login/create', async (req, reply) => {
    if (!isClean()) return reply.code(403).send({ error: "On this server CodeWorks doesn't create database logins: name one instead." });
    const real = projectFolder(ctx, b(req).folder);
    const d = declarationOf(real, b(req).id);
    return { login: await one(real, () => createLogin(ctx, real, d, b(req).hash)) };
  });

  /** Forget CodeWorks' copy of the login. */
  route('post', '/api/database/login/forget', async (req) => {
    const real = projectFolder(ctx, b(req).folder);
    forgetLogin(real, declarationOf(real, b(req).id));
    return { ok: true };
  });

  route('get', '/api/database/tables', async (req) => {
    const real = projectFolder(ctx, q(req).folder);
    const d = declarationOf(real, q(req).id);
    return { tables: await one(real, () => tables(real, d)) };
  });

  /** A table's first rows. `unmask`: the owner pressed Show hidden values. */
  route('post', '/api/database/rows', async (req) => {
    const { folder, id, table, unmask, maxRows } = b(req);
    const real = projectFolder(ctx, folder);
    const d = declarationOf(real, id);
    return one(real, () => tableRows(real, d, table, { unmask: unmask === true, maxRows }));
  });

  /** One query the owner typed, read-only. */
  route('post', '/api/database/query', async (req) => {
    const { folder, id, sql, unmask, maxRows } = b(req);
    const real = projectFolder(ctx, folder);
    const d = declarationOf(real, id);
    return one(real, () => query(real, d, sql, { unmask: unmask === true, maxRows }));
  });

  /** Draw layout: the tables and keys as docs/diagrams/<id>-schema.mmd, for the Flowchart window. */
  route('post', '/api/database/layout', async (req) => {
    const real = projectFolder(ctx, b(req).folder);
    const d = declarationOf(real, b(req).id);
    const l = await one(real, () => layoutText(real, d));
    const file = writeLayout(real, d, l.text);
    requestDiagramWatcherRefresh();
    return { path: file, tables: l.tables, cut: l.cut };
  });
}
