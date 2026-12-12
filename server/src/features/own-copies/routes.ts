import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { ownCopies, type OwnCopy } from './copies.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const q = (req: FastifyRequest) => (req.query ?? {}) as Record<string, unknown>;
const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

/**
 * Own-copy sessions: what New session asks before it offers a copy, the copies of a project, a copy's files against where it
 * started, and Merge and Remove. Making a copy is part of the session start (routes/sessions.ts, POST /api/sessions with
 * this feature's part). Every folder goes through the gates a session start uses (Sessions.folderOf, then startWhy: the
 * locks), and a copy is only one CodeWorks recorded, checked on disk each time (copies.ts verified: a real folder, at its
 * recorded real path, a checkout of the project's own repository). Merge and Remove change the person's repository, so they
 * are person-only (personRefusal: no Claude session can press them), and Remove does only what the person was shown.
 */
export default async function ownCopyRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const oc = () => ownCopies(ctx);
  /** The project folder (real path) of a folder (a copy's folder counts as its project's), through the start gates. */
  const projectOf = (folder: unknown): string => {
    const at = ctx.sessions.folderOf(folder);
    if (at.kind !== 'project' || !at.project) throw bad(400, 'Own copies are made of project folders.');
    const why = ctx.sessions.startWhy({ real: at.project.path, kind: 'project', project: at.project });
    if (why) throw bad(403, why);
    return at.project.path;
  };
  /** A recorded copy, checked on disk, whose project still passes the gates. */
  const copyOf = async (x: unknown, o: { gone?: boolean } = {}) => { const c = oc().get(x); projectOf(c.project); return oc().verified(x, o); };
  const person = async (req: FastifyRequest, what: string) => {
    const refused = await personRefusal(ctx, req);
    if (refused) throw bad(403, `Only you can ${what}. ${refused}`);
  };

  /** New session's row: can this folder's project have an own copy now, and if not, why. */
  app.get('/api/own-copies/check', async (req) => {
    let project: string;
    try { project = projectOf(q(req).folder); } catch (e) { return { ok: false, why: (e as Error).message }; }
    const why = await oc().copyProblem(project);
    return why ? { ok: false, why, project } : { ok: true, project };
  });

  /** The project's own copies, each with its state (a copy that fails the disk check is listed with why). */
  app.get('/api/own-copies', async (req) => {
    const project = projectOf(q(req).project);
    const copies = await Promise.all(oc().ofProject(project).map(async (c: OwnCopy) => {
      try { return await oc().state(await oc().verified(c.path, { gone: true })); } catch (e) {
        return { ...c, exists: false, commits: 0, toMerge: 0, uncommitted: 0, sessions: [], projectSessions: [], problem: (e as Error).message };
      }
    }));
    return { project, copies };
  });

  /** A copy's changed files against where it started (commits and work not committed yet). */
  app.get('/api/own-copies/compare', async (req) => {
    const c = await copyOf(q(req).copy);
    return { copy: await oc().state(c), files: await oc().compare(c) };
  });

  /** One file of the compare: as it was where the copy started, and as it is in the copy now. */
  app.get('/api/own-copies/diff', async (req) => oc().fileDiff(await copyOf(q(req).copy), q(req).path));

  /** What Remove would do, shown to the person before they confirm (its `token` comes back with Remove). */
  app.get('/api/own-copies/removal', async (req) => oc().removal(await copyOf(q(req).copy, { gone: true })));

  /** Merge the copy's branch into the project's checked-out branch. A clash is undone at once and listed. */
  app.post('/api/own-copies/merge', async (req) => {
    await person(req, 'merge an own copy');
    const c = await copyOf(body(req).copy);
    const r = await oc().merge(c);
    ctx.bus.broadcast({ t: 'own-copies:changed', project: c.project });
    return r;
  });

  /**
   * Remove the copy's folder (through git), as the person was shown: the body carries the `token` of GET removal; if the
   * copy changed since (its files not committed, the files git ignores, whether the branch is kept, the branch's commit),
   * nothing is removed and the box is shown again.
   */
  app.post('/api/own-copies/remove', async (req) => {
    await person(req, 'remove an own copy');
    const b = body(req);
    const c = await copyOf(b.copy, { gone: true });
    const now = await oc().removal(c);
    if (typeof b.token !== 'string' || b.token !== now.token) throw bad(409, 'The copy changed since you looked, so nothing was removed. Look at what Remove would do again.');
    const r = await oc().remove(c);
    ctx.bus.broadcast({ t: 'own-copies:changed', project: c.project });
    return r;
  });
}
