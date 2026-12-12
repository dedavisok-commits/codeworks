import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import type { FeatureHandle } from '../types.js';
import { personRefusal } from '../../lib/personCheck.js';
import { isClean } from '../../profile/index.js';
import { laneLoginOf, laneTarget, saveLaneLogin } from '../../services/databases.js';
import { ownCopies } from '../own-copies/copies.js';
import {
  allLanes, copyEnvIn, copyGone, declaredOf, envList, fillLaneDb, freePort, laneAt, laneDeclaration, keepLoginOf, listening, putLane, sourceLogin, takeAway,
  type Lane, type LaneSettings,
} from './lanes.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const q = (req: FastifyRequest) => (req.query ?? {}) as Record<string, unknown>;
const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

/**
 * Own site and database per copy: the routes of the Changes window's Copy site tab. Every folder goes through the
 * gates a session start uses (Sessions.folderOf, then startWhy: the locks), as own copies' routes do; a copy is only one
 * own-copies recorded, checked on disk (verified). Making a lane, copying `.env` files in, storing the copy-database login
 * and Take away change databases and files, so they are the person's own (personRefusal: no Claude session can press
 * them). Nothing here sends a file's contents or a password to the browser.
 */
export default async function laneRoutes(app: FastifyInstance, ctx: Ctx, f: FeatureHandle<LaneSettings>): Promise<void> {
  const oc = () => ownCopies(ctx);
  const making = new Set<string>();
  const dbNames = (project: string) => declaredOf(ctx, project).map((d) => d.database!).filter(Boolean);
  const projectOf = (folder: unknown): string => {
    const at = ctx.sessions.folderOf(folder);
    if (at.kind !== 'project' || !at.project) throw bad(400, 'A copy site belongs to a project folder.');
    const why = ctx.sessions.startWhy({ real: at.project.path, kind: 'project', project: at.project });
    if (why) throw bad(403, why);
    return at.project.path;
  };
  /**
   * A lane's project that can no longer be reached as one (its folder moved, renamed or gone, or no longer under a project
   * root): its sites are listed in every project's tab and can be taken away by their record alone, so they never hold a
   * port or the limit for good. A folder refused for any other reason (a lock, a path that can't be used) is not lost.
   */
  const projectLost = (folder: string): boolean => {
    try {
      const at = ctx.sessions.folderOf(folder);
      return at.kind !== 'project' || !at.project || at.project.path !== folder;
    } catch (e) { return (e as { statusCode?: number }).statusCode === 404; }
  };
  const copyOf = async (x: unknown) => { const c = oc().get(x); projectOf(c.project); return oc().verified(x); };
  const person = async (req: FastifyRequest, what: string) => {
    const refused = await personRefusal(ctx, req);
    if (refused) throw bad(403, `Only you can ${what}. ${refused}`);
  };
  /** A lane of the project, by its copy's folder (the copy or its project may be gone: then by the record alone). */
  const laneOf = (copy: unknown): Lane => {
    if (typeof copy !== 'string') throw bad(400, 'copy must be the full path of an own copy');
    const l = laneAt(ctx.kv, copy);
    if (!l) throw bad(404, 'That copy has no site of its own.');
    if (!projectLost(l.project)) projectOf(l.project);
    return l;
  };

  /** The project's copies and their sites, the lanes whose copy is gone (waiting for Take away), and the logins' state. */
  app.get('/api/lanes', async (req) => {
    const project = projectOf(q(req).project);
    const lanes = allLanes(ctx.kv).filter((l) => l.project === project);
    const busy = await listening();
    const clean = isClean();
    return {
      project,
      clean,
      login: laneLoginOf(project) ?? (clean ? 'auto' : null),
      loginTarget: `${laneTarget(project)}.*`,
      databases: declaredOf(ctx, project).map((d) => ({ id: d.id, database: d.database, readWith: sourceLogin(project, d) })),
      copies: oc().ofProject(project).map((c) => {
        const l = lanes.find((x) => x.copy === c.path) ?? null;
        return { copy: c.path, name: c.name, branch: c.branch, lane: l ? { ...l, listening: busy.has(l.port) } : null };
      }),
      gone: [
        ...lanes.filter(copyGone).map((l) => ({ ...l, listening: busy.has(l.port) })),
        ...allLanes(ctx.kv).filter((l) => l.project !== project && projectLost(l.project)).map((l) => ({ ...l, listening: busy.has(l.port), projectGone: true })),
      ],
      settings: f.settings(),
    };
  });

  /** The `.env` files of the project and the copy, by name only (size, which keys, which name the live database). */
  app.get('/api/lanes/env', async (req) => {
    const c = await copyOf(q(req).copy);
    const l = laneAt(ctx.kv, c.path);
    const ready = l?.database?.state === 'ready' ? l.database.name : null;
    return { copy: c.path, files: await envList(c, dbNames(c.project)), lane: ready };
  });

  /** Give a copy its own port, and (when asked) its own copy of a declared database, filled in the background. */
  app.post('/api/lanes/make', async (req) => {
    const b = body(req);
    // One make per copy at a time, taken before the first await, so two presses can't both pass the checks below.
    const key = typeof b.copy === 'string' ? path.resolve(b.copy) : '';
    if (making.has(key)) throw bad(409, 'This copy is being given its own site already.');
    making.add(key);
    try { return await make(req, b); } finally { making.delete(key); }
  });
  const make = async (req: FastifyRequest, b: Record<string, unknown>) => {
    await person(req, "give a copy its own site");
    const c = await copyOf(b.copy);
    const s = f.settings();
    if (laneAt(ctx.kv, c.path)) throw bad(409, 'This copy has its own site already.');
    if (allLanes(ctx.kv).length >= s.maxLanes) throw bad(409, `There are ${s.maxLanes} copy sites already (this feature's limit). Take some away first.`);
    const d = b.database === undefined || b.database === null ? null : declaredOf(ctx, c.project).find((x) => x.id === b.database);
    if (b.database !== undefined && b.database !== null && !d) throw bad(404, 'This project declares no MariaDB database by that name.');
    const busy = await listening();
    // Held ports are read after the wait, and the lane is recorded with no wait between, so two makes never share a port.
    if (laneAt(ctx.kv, c.path)) throw bad(409, 'This copy has its own site already.');
    const port = freePort(s, new Set(allLanes(ctx.kv).map((l) => l.port)), busy);
    if (!port) throw bad(409, `No free port is left in ${s.portFrom} to ${s.portTo}. Take a copy site away, or widen the range in Settings.`);
    const lane: Lane = { copy: c.path, name: c.name, project: c.project, port, at: Date.now() };
    putLane(ctx.kv, lane);
    let database = null;
    if (d) {
      try { database = await fillLaneDb(ctx, c.project, d, lane, s, b.structureOnly === true); } catch (e) {
        // The port stays the copy's; the database part said why it can't be made.
        ctx.bus.broadcast({ t: 'lanes:changed', project: c.project });
        return { lane: laneAt(ctx.kv, c.path), databaseError: (e as Error).message };
      }
    }
    ctx.bus.broadcast({ t: 'lanes:changed', project: c.project });
    return { lane: laneAt(ctx.kv, c.path), database };
  };

  /** Put the project's `.env` files in the copy, with the database name keys pointed at the copy's own database. */
  app.post('/api/lanes/env', async (req) => {
    await person(req, "copy settings files into a copy");
    const c = await copyOf(body(req).copy);
    const l = laneAt(ctx.kv, c.path);
    const ready = l?.database && l.database.state === 'ready' ? l.database : null;
    const env = await copyEnvIn(c, dbNames(c.project), ready ? { source: ready.source, name: ready.name } : null);
    // Read again: the database's background fill may have written the record during the wait. Only `env` changes.
    const now = laneAt(ctx.kv, c.path);
    if (now) putLane(ctx.kv, { ...now, env });
    ctx.bus.broadcast({ t: 'lanes:changed', project: c.project });
    return { env };
  });

  /** Home edition: the project's copy-database login the owner made (tried; refused unless its only rights are on the copy databases). */
  app.post('/api/lanes/login', async (req) => {
    await person(req, 'store a database login');
    const { project, user, password } = body(req);
    const real = projectOf(project);
    const d = declaredOf(ctx, real)[0];
    if (!d) throw bad(404, 'This project declares no MariaDB database.');
    const login = await saveLaneLogin(real, d, user, password);
    // A login saved now is the project's own again, never one Delete project left to be forgotten.
    keepLoginOf(ctx.kv, real);
    return { login };
  });

  /**
   * Take a copy's site away: a last copy of its database is kept 48 hours, then the database is dropped and the port freed.
   * `confirm` must be the database's name (or the port, for a site with none), as the person was shown. `withoutCopy`:
   * the person's second answer after a database too big for a last copy was refused (it is dropped with none kept).
   */
  app.post('/api/lanes/take-away', async (req) => {
    await person(req, "take a copy's site away");
    const b = body(req);
    const l = laneOf(b.copy);
    const want = l.database?.name ?? String(l.port);
    if (b.confirm !== want) throw bad(409, `Type ${want} to take it away.`);
    // By the folder, not only the copy's record: a left-over site (after Delete project) has no record any more.
    const running = oc().sessionsAt(l.copy);
    if (running.length) throw bad(409, `A session is still running in this copy (${running.map((v) => v.tmux ?? v.id).join(', ')}). End it first.`);
    const decl = l.database ? laneDeclaration(l.project, l.database.id) : { d: null, problem: null };
    return takeAway(ctx, l, decl.d, { withoutCopy: b.withoutCopy === true, declarationProblem: decl.problem });
  });
}
