import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { owner } from '../../lib/owner.js';
import { consoleJobs } from '../../services/consoleJobs.js';
import { cleanText, waitingOnYou } from '../../services/waitingOnYou.js';
import { checkCard, cleanKeyInput, historyLine } from './card.js';
import { keyRing } from './store.js';

/**
 * Key ring routes.
 *
 * POST /api/mod/key-ring/record   the bridge's console_key tool: { sessionId, id (the console job), key: {...}, step? }
 * POST /api/key-ring/list         the Dev Console's Keys tab: { project } → { project, cards }
 * POST /api/key-ring/edit         the owner's edit of one card: { project, card, rotateBy?, state? } → { card }
 *
 * The bridge route: the loader checks the hook key and that the call names a session CodeWorks started that runs now on
 * this box. Here: the card is checked first (card.ts: no value, only the listed
 * fields), then the job must be this session's own approved console job; the card as it will be saved is checked whole and
 * saved, then the job's History line is written through consoleJobs.change (which checks the job again). A refused call
 * saves nothing; a History line that can't be written takes the card back. A new card reaches an open Keys tab with the
 * job's own console_job message (the History line); the owner's edits reload the tab that made them, others within 30 s.
 *
 * The owner's routes are both POSTs, so the list is never read without the login's CSRF token, and both are person-only
 * (lib/personCheck.ts personRefusal, fail-closed: the login and its token, through Apache from one of the trusted devices,
 * or with a Cloudflare Access pass on a clean server, and not from a Claude session's own programs). The list holds no
 * key, but it is a map of where a project's keys live, so a session never reads it. The project is found the way the Dev
 * Console's History finds it (a project folder, on its real path; any project, as the console helper serves every project).
 * Honest limit, the same as every person-only route's: a session that can use sudo, or run code as Apache's user, can get past it.
 */

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

export default async function keyRingRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const ring = () => keyRing(ctx);

  app.post('/api/mod/key-ring/record', async (req) => {
    const b = bodyOf(req);
    const sessionId = typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '';
    // 1. The card itself: a field that reads like a key refuses the whole call before anything is written.
    const input = cleanKeyInput(b.key);
    const v = ctx.sessions.get(sessionId);
    const project = v ? waitingOnYou(ctx).projectOf(v) : null;
    if (!project) throw httpError(409, `The Key ring is kept per project, and this session isn't in a CodeWorks project, so nothing was recorded. Tell ${owner()} in your reply where the key is.`);
    // 2. The job: this session's own, approved, checked before anything is written (consoleJobs.change checks it again below).
    const jobId = typeof b.id === 'string' ? b.id.trim().toLowerCase() : '';
    const cj = consoleJobs(ctx);
    const job = /^k\d{1,6}$/.test(jobId) ? cj.list(project.path).jobs.find((j) => j.id === jobId) : undefined;
    if (!job) throw httpError(404, 'There is no console job with that id for this project, so nothing was recorded.');
    if (job.sessionId !== sessionId) throw httpError(403, `${job.id} belongs to another session, so nothing was recorded.`);
    if (job.status !== 'approved') throw httpError(409, `${job.id} is ${job.status === 'waiting' ? 'still waiting for approval' : job.status === 'done' ? 'finished' : job.status}, so nothing was recorded. A key is recorded during its approved job, before console_finish.`);
    if (b.step !== undefined && b.step !== null && (!Number.isInteger(Number(b.step)) || Number(b.step) < 1)) throw httpError(400, 'step is the number of the step under way (1 or more), so nothing was recorded.');
    // 3. The card as it will be saved (the job's site when the session gave none), checked whole; then saved.
    const final = { ...input, site: input.site || cleanText(job.site, 200, true) };
    checkCard(final);
    const before = ring().snapshot(project.path);
    const card = ring().add(project.path, final, { jobId, sessionId });
    // 4. The job's History line, after the card: if it can't be written, the file is put back as it was (the new card goes,
    // and any old card let go of to make room comes back), so the two always agree.
    try {
      cj.change(sessionId, { id: jobId, text: historyLine(card), ...(b.step !== undefined && b.step !== null ? { step: b.step } : {}) });
    } catch (e) {
      try { ring().restore(project.path, before); } catch { /* the card stays; the History misses its line */ }
      throw e;
    }
    return {
      events: ctx.events.count(), ok: true,
      text: `Recorded ${card.name} in the Key ring (${card.id}), with a line in ${jobId}'s history. Rotate by: ${card.rotateBy ?? 'not set'}. ${owner()} sees it in the Dev Console's Keys tab.`,
    };
  });

  /** The person's own call, or the reply has been sent (403) and the route stops. */
  const person = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (!no) return true;
    await reply.code(403).send({ error: `Only you can see or change the Key ring, from the Dev Console's Keys tab. ${no}` });
    return false;
  };
  const projectOf = (dir: unknown) => waitingOnYou(ctx).resolveProject(dir);

  app.post('/api/key-ring/list', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const p = projectOf(bodyOf(req).project);
    return { project: p.path, cards: ring().list(p.path) };
  });

  app.post('/api/key-ring/edit', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const b = bodyOf(req);
    const p = projectOf(b.project);
    return { card: ring().edit(p.path, b.card, { rotateBy: b.rotateBy, state: b.state }) };
  });
}
