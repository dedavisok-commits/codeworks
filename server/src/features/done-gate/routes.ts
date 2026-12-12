import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { DoneGate, GateError, gateFor } from './gate.js';

/**
 * The Done gate's routes. Window routes (`/api/done-gate...`, behind the login): the project's state, approving done.md,
 * making it, running the checks now, stopping them, turning the gate off for the project, and "Accept anyway". Bridge
 * routes (`POST /api/mod/done-gate/...`, the loader adds the hook-key and running-session checks): `check` when a turn that
 * changed files ends (it answers at once: a pass, or the run to wait for), and `wait` to hear how that run ended. `wait`
 * holds the call up to HOLD_MS (the mod's single fetch may take 30 s) and answers 'wait' while the run goes on, so the mod
 * asks again until it ends: the gate may take minutes (a test suite) and no single call does.
 */

const fail = (reply: FastifyReply, e: unknown) => {
  if (e instanceof GateError) return reply.code(e.statusCode).send({ error: e.message });
  throw e;
};
const body = (req: { body?: unknown }): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});
const attemptOf = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100 ? (v as number) : 0);

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const gate: DoneGate = gateFor(ctx);

  app.get('/api/done-gate', async (req, reply) => {
    try { return await gate.status(gate.projectDir((req.query as { project?: string }).project)); } catch (e) { return fail(reply, e); }
  });

  /** The status of the project a session was started in (the To-do row and the hand-back card know the session, not the folder). */
  app.get('/api/done-gate/session', async (req, reply) => {
    const id = (req.query as { session?: string }).session;
    const where = typeof id === 'string' ? gate.projectOfSession(id) : null;
    if (!where) return reply.code(404).send({ error: "That session isn't in a project." });
    return gate.status(where.project);
  });

  /**
   * `person`: the person's decisions (approving commands, accepting a result, turning the gate off, stopping a run) need positive proof that
   * they came from the person's browser (personRefusal): a session can't approve what it wrote, and "can't tell" is a no.
   */
  const post = (name: string, run: (project: string, b: Record<string, unknown>) => unknown | Promise<unknown>, person = false) =>
    app.post(`/api/done-gate/${name}`, async (req, reply) => {
      try {
        if (person) {
          const no = await personRefusal(ctx, req);
          if (no) return reply.code(403).send({ error: `Only you can do this, in the Done tab. ${no}` });
        }
        const b = body(req);
        return await run(gate.projectDir(b.project), b);
      } catch (e) { return fail(reply, e); }
    });

  post('init', async (p) => { gate.initFile(p); return gate.status(p); });
  post('approve', (p, b) => gate.approve(p, b.hash, b.depsHash), true);
  post('off', (p) => gate.turnOff(p), true);
  post('dismiss', (p) => gate.dismiss(p), true);
  post('accept', (p, b) => gate.accept(p, typeof b.note === 'string' ? b.note.slice(0, 300) : ''), true);
  post('run', async (p) => { gate.startRun(p, { source: 'manual', sessionId: null }); return gate.status(p); });
  // Stopping a run is the person's too: a run stopped while a session waits on it ends that turn without a hand-back.
  post('cancel', async (p) => { gate.cancel(p); return gate.status(p); }, true);

  app.post('/api/mod/done-gate/check', async (req) => {
    const b = body(req);
    return gate.check(String(b.sessionId ?? ''), attemptOf(b.attempt));
  });

  app.post('/api/mod/done-gate/wait', async (req) => {
    const b = body(req);
    const sessionId = String(b.sessionId ?? '');
    const where = gate.projectOfSession(sessionId);
    if (!where || typeof b.runId !== 'string') return { action: 'pass', why: 'Not a run of this session.' };
    return gate.wait(sessionId, where.project, b.runId, attemptOf(b.attempt));
  });
}
