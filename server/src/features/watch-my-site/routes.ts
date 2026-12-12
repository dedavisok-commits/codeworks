import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { PORT } from '../../config.js';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import type { FeatureHandle } from '../types.js';
import { addressProblem } from './address.js';
import { alertsOf, jobDue } from './alerts.js';
import { DEFAULT_EVERY_MIN, MAX_EVERY_MIN, MAX_GRACE_MIN, MAX_JOBS, MAX_PERIOD_MIN, MAX_SITES, MIN_EVERY_MIN, MIN_PERIOD_MIN, clampMinutes } from './rules.js';
import { watcherNow } from './service.js';
import { addJob, addSite, dismiss, jobs, logRows, removeJob, removeSite, sites } from './store.js';

/**
 * Watch my site's routes, all behind the login. Reading is open to the login; adding, removing and Not now are the
 * person's own (lib/personCheck.ts personRefusal: not from a Claude session). The heartbeat itself is not here: a job has no
 * login, so it comes in at POST /api/mod/heartbeat (routes/heartbeat.ts), which checks the job's token.
 */
const NAME_MAX = 60;
const cleanName = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, NAME_MAX) : '');

/** The line to add to the end of the job's command: it starts with && so it calls CodeWorks on this server only when the job succeeded. */
export const cronLine = (token: string): string => `&& curl -fsS -m 10 -X POST -H 'X-Heartbeat: ${token}' http://127.0.0.1:${PORT}/api/mod/heartbeat >/dev/null`;

export async function routes(app: FastifyInstance, ctx: Ctx, _f: FeatureHandle): Promise<void> {
  const notPerson = async (req: FastifyRequest, reply: FastifyReply) => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can change what is watched. ${no}` }); return true; }
    return false;
  };

  app.get('/api/watch-my-site', async () => {
    const gap = watcherNow()?.gap ?? { from: Date.now(), to: Date.now() };
    return {
      now: Date.now(),
      limits: { sites: MAX_SITES, jobs: MAX_JOBS, everyMin: [MIN_EVERY_MIN, MAX_EVERY_MIN], defaultEveryMin: DEFAULT_EVERY_MIN, periodMin: [MIN_PERIOD_MIN, MAX_PERIOD_MIN], graceMin: [0, MAX_GRACE_MIN] },
      sites: sites(ctx).map(({ dismissed: _d, ...s }) => s),
      jobs: jobs(ctx).map((j) => ({ id: j.id, name: j.name, periodMin: j.periodMin, graceMin: j.graceMin, lastBeat: j.lastBeat, late: j.late, lateSince: j.lateSince, dueAt: jobDue(j, gap) })),
      log: logRows(ctx, 30),
    };
  });

  app.get('/api/watch-my-site/alerts', async () => ({ alerts: alertsOf(sites(ctx), jobs(ctx)) }));

  app.post('/api/watch-my-site/sites', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const b = (req.body ?? {}) as { url?: unknown; name?: unknown; everyMin?: unknown };
    const a = addressProblem(b.url);
    if ('problem' in a) return reply.code(400).send({ error: a.problem });
    const every = b.everyMin === undefined ? DEFAULT_EVERY_MIN : clampMinutes(b.everyMin, MIN_EVERY_MIN, MAX_EVERY_MIN);
    if (every === null) return reply.code(400).send({ error: 'everyMin must be a number of minutes.' });
    const r = addSite(ctx, { name: cleanName(b.name), url: a.url.href, everyMin: every }, Date.now());
    if (typeof r === 'string') return reply.code(409).send({ error: r });
    return { site: r };
  });

  app.delete('/api/watch-my-site/sites/:id', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    if (!removeSite(ctx, String((req.params as { id: string }).id).slice(0, 40))) return reply.code(404).send({ error: 'There is no such site on the list.' });
    return { removed: true };
  });

  app.post('/api/watch-my-site/jobs', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const b = (req.body ?? {}) as { name?: unknown; periodMin?: unknown; graceMin?: unknown };
    const name = cleanName(b.name);
    if (!name) return reply.code(400).send({ error: 'Give the job a name, like "Nightly backup".' });
    const period = clampMinutes(b.periodMin, MIN_PERIOD_MIN, MAX_PERIOD_MIN);
    if (period === null) return reply.code(400).send({ error: 'periodMin must be how many minutes the job should take between runs.' });
    const grace = b.graceMin === undefined ? Math.max(5, Math.round(period / 10)) : clampMinutes(b.graceMin, 0, MAX_GRACE_MIN);
    if (grace === null) return reply.code(400).send({ error: 'graceMin must be a number of minutes.' });
    const r = addJob(ctx, { name, periodMin: period, graceMin: grace }, Date.now());
    if (typeof r === 'string') return reply.code(409).send({ error: r });
    // The token is shown here and nowhere else; only its hash is kept.
    reply.header('Cache-Control', 'no-store');
    return { job: { id: r.job.id, name: r.job.name, periodMin: r.job.periodMin, graceMin: r.job.graceMin }, token: r.token, cronLine: cronLine(r.token) };
  });

  app.delete('/api/watch-my-site/jobs/:id', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    if (!removeJob(ctx, String((req.params as { id: string }).id).slice(0, 40))) return reply.code(404).send({ error: 'There is no such job.' });
    return { removed: true };
  });

  app.post('/api/watch-my-site/dismiss', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const key = (req.body as { key?: unknown } | null)?.key;
    if (typeof key !== 'string' || key.length > 100) return reply.code(400).send({ error: 'key must be an alert key' });
    if (!dismiss(ctx, key)) return reply.code(404).send({ error: 'There is no such alert now.' });
    return { dismissed: key };
  });
}
