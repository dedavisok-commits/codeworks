import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { projectGate } from '../../lib/featureProject.js';
import { personRefusal } from '../../lib/personCheck.js';
import { isClean } from '../../profile/index.js';
import { notHereWhy } from './here.js';
import { LocalSites } from '../../services/localSites.js';
import { listProjectDirs, scanRootsOf } from '../../services/projects.js';
import { ShareRefusal, manager } from './manager.js';
import { DEFAULT_MINUTES, DURATIONS, END_WORDS, MAX_ACTIVE, emailProblem, minutesOf } from './rules.js';
import { get, ofProject, type ShareRow } from './store.js';

/**
 * Share's routes, all behind the login:
 *  - GET /api/share?project=<folder>: whether Share works here, this project's dev servers that may be shared (read from `ss`
 *    and /proc only, nothing sent to them), and its links (live ones with their address);
 *  - POST /api/share { project, port, email, minutes }: make a link. The person's own (lib/personCheck.ts): never a Claude
 *    session's call, so CodeWorks gives a session no way to make a link. (A session can still run cloudflared itself once it is
 *    installed, and open a tunnel of its own without the email check: that is outside CodeWorks.) Where Share can't work
 *    (here.ts: not a packed clean CodeWorks in its production service, or a home edition sign) it answers 404.
 *  - POST /api/share/stop { id }: end a link at once. Ending one exposes nothing, so the login (and its CSRF token) is enough.
 * There is no bridge route: CodeWorks gives a session no way to make, list or end a link.
 */
export interface RouteDeps {
  /** Why Share can't work on this server, or null. */
  notHere(): string | null;
  person(ctx: Ctx, req: FastifyRequest): Promise<string | null>;
  ports(ctx: Ctx, project: string): Promise<Array<{ port: number; title: string }>>;
}

export const realRouteDeps: RouteDeps = {
  notHere: () => (isClean() ? notHereWhy() : NOT_HERE),
  person: personRefusal,
  async ports(ctx, project) {
    const sites = new LocalSites({ labels: () => ctx.kv.get<Record<string, string>>('portLabels', {}), projects: () => listProjectDirs(scanRootsOf(ctx.settings.get())) });
    return (await sites.webPorts(project)).ports.filter((p) => p.own && p.kind === 'dev' && p.listedAs === 'recognised').map((p) => ({ port: p.port, title: p.title }));
  },
};

export const NOT_HERE = 'Share works only on a clean CodeWorks server. This server is kept off the public internet, so it never shares.';

/** What the browser is shown of a link. */
export const viewOf = (r: ShareRow) => ({
  id: r.id, port: r.port, what: r.what, email: r.email, minutes: r.minutes, created: r.created, endsAt: r.endsAt, state: r.state,
  url: r.state === 'live' ? r.url : '', endedAt: r.endedAt, endReason: r.endReason, endWords: r.endReason ? END_WORDS[r.endReason] ?? '' : '', note: r.note,
});

const gateError = (reply: FastifyReply, e: unknown) => {
  const code = (e as { statusCode?: number }).statusCode;
  if (!code) throw e;
  return reply.code(code).send({ error: (e as Error).message });
};

export const shareRoutes = (deps: RouteDeps) => async (app: FastifyInstance, ctx: Ctx): Promise<void> => {
  app.get('/api/share', async (req, reply) => {
    const why = deps.notHere();
    if (why) return { available: false, why, ports: [], shares: [], limits: { durations: DURATIONS, defaultMinutes: DEFAULT_MINUTES, maxActive: MAX_ACTIVE } };
    let project: string;
    try { project = projectGate(ctx, (req.query as { project?: unknown }).project); } catch (e) { return gateError(reply, e); }
    reply.header('Cache-Control', 'no-store');
    const ports = await deps.ports(ctx, project).catch(() => [] as Array<{ port: number; title: string }>);
    return { available: true, why: '', ports, shares: ofProject(ctx, project).map(viewOf), limits: { durations: DURATIONS, defaultMinutes: DEFAULT_MINUTES, maxActive: MAX_ACTIVE } };
  });

  app.post('/api/share', async (req, reply) => {
    const why = deps.notHere();
    if (why) return reply.code(404).send({ error: why });
    const no = await deps.person(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can share a project. ${no}` });
    const b = (req.body ?? {}) as { project?: unknown; port?: unknown; email?: unknown; minutes?: unknown };
    let project: string;
    try { project = projectGate(ctx, b.project); } catch (e) { return gateError(reply, e); }
    const port = typeof b.port === 'number' && Number.isInteger(b.port) ? b.port : NaN;
    if (!Number.isFinite(port)) return reply.code(400).send({ error: 'port must be the dev server\'s port number.' });
    const email = emailProblem(b.email);
    if ('problem' in email) return reply.code(400).send({ error: email.problem });
    const minutes = minutesOf(b.minutes);
    if (minutes === null) return reply.code(400).send({ error: `minutes must be one of ${DURATIONS.join(', ')}.` });
    const m = manager();
    if (!m) return reply.code(503).send({ error: 'Share is not running.' });
    try {
      return { share: viewOf(await m.create({ project, port, email: email.email, minutes })) };
    } catch (e) {
      if (e instanceof ShareRefusal) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
  });

  app.post('/api/share/stop', async (req, reply) => {
    const id = (req.body as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id)) return reply.code(400).send({ error: 'id must be a link id' });
    const m = manager();
    if (!get(ctx, id) || !m || !m.stop(id)) return reply.code(404).send({ error: 'There is no such live link.' });
    return { stopped: id };
  });
};

export const routes = shareRoutes(realRouteDeps);
