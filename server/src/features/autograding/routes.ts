import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { GRADING_ASSUMPTIONS as A } from './assumptions.js';
import { GradeError, graderFor, type Grader } from './grader.js';

/**
 * Autograding's routes (`/api/autograding...`, behind the login). Reading (the status, the copy check) is open to anyone signed in.
 * Everything that approves, runs, stops, sets the timer or the name, or hands out the CSV is the person's own call from their
 * browser (lib/personCheck.ts): a Claude session can neither approve its own edit of the tests nor start a run. There is NO route
 * that takes a score, a result or a state from the caller: a score exists only as the output of a run CodeWorks made itself.
 */

const fail = (reply: FastifyReply, e: unknown) => {
  if (e instanceof GradeError) return reply.code(e.statusCode).send({ error: e.message });
  throw e;
};
const body = (req: { body?: unknown }): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const grader: Grader = graderFor(ctx);
  /** The person's own call, or the 403 (and the reason) that says it wasn't. */
  const person = async (req: FastifyRequest, reply: FastifyReply, what: string): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (!no) return true;
    reply.code(403).send({ error: `Only you can ${what}, from your browser. ${no}` });
    return false;
  };

  app.get('/api/autograding', async (req, reply) => {
    try { return await grader.status(grader.projectDir((req.query as { project?: string }).project)); } catch (e) { return fail(reply, e); }
  });

  app.get('/api/autograding/verify', async (req, reply) => {
    try { return grader.verifyCopy(grader.projectDir((req.query as { project?: string }).project)); } catch (e) { return fail(reply, e); }
  });

  app.get('/api/autograding/view', async (req, reply) => {
    try { const q = req.query as { project?: string; path?: string }; return await grader.viewFile(grader.projectDir(q.project), q.path); } catch (e) { return fail(reply, e); }
  });

  app.post('/api/autograding/approve', async (req, reply) => {
    if (!(await person(req, reply, 'approve the tests'))) return reply;
    try { const b = body(req); return await grader.approve(grader.projectDir(b.project), b.hash, b.depsHash); } catch (e) { return fail(reply, e); }
  });

  app.post('/api/autograding/run', async (req, reply) => {
    if (!(await person(req, reply, 'run the tests'))) return reply;
    try {
      const project = grader.projectDir(body(req).project);
      const { run, joined } = grader.startRun(project, 'manual');
      return { runId: run.id, joined };
    } catch (e) { return fail(reply, e); }
  });

  app.post('/api/autograding/stop', async (req, reply) => {
    if (!(await person(req, reply, 'stop the tests'))) return reply;
    try { return { stopped: grader.cancel(grader.projectDir(body(req).project)) }; } catch (e) { return fail(reply, e); }
  });

  app.post('/api/autograding/timer', async (req, reply) => {
    if (!(await person(req, reply, 'set the timer'))) return reply;
    try { const b = body(req); return await grader.setTimer(grader.projectDir(b.project), b.on, b.minutes); } catch (e) { return fail(reply, e); }
  });

  app.post('/api/autograding/name', async (req, reply) => {
    if (!(await person(req, reply, 'set the name'))) return reply;
    try { const b = body(req); return await grader.setName(grader.projectDir(b.project), b.name); } catch (e) { return fail(reply, e); }
  });

  app.get('/api/autograding/csv', async (req, reply) => {
    if (!(await person(req, reply, 'download the scores file'))) return reply;
    try {
      const out = grader.csv(grader.projectDir((req.query as { project?: string }).project));
      if (!out) return reply.code(409).send({ error: 'There is no finished run to make a scores file from. Run the tests first. A run where a test did not run has no score.' });
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="scores.csv"').header('x-codeworks-words', A.asRunOn).send(out.text);
    } catch (e) { return fail(reply, e); }
  });
}
