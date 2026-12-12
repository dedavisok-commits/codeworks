import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { withLegacyHold } from '../lib/legacyOwnerFields.js';
import type { SessionView } from '../lib/state.js';
import { upNext, type UpNextJob } from '../services/upNext.js';
import { noteTyped } from '../services/typing.js';
import { callingPaneOf } from '../services/callerProcess.js';
import { personRefusal } from '../lib/personCheck.js';

/**
 * Up next: the owner's job queue per session (the Up next window). services/upNext.ts makes every decision: what a job may
 * wait for, the order, and when the next one goes through the normal Send.
 */
export default async function upNextRoutes(app: FastifyInstance, ctx: Ctx) {
  const u = upNext(ctx);
  const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const viewOf = (req: FastifyRequest) => {
    const v = ctx.sessions.get((req.params as { id: string }).id);
    if (!v) throw Object.assign(new Error('Unknown session'), { statusCode: 404 });
    return v;
  };
  const jidOf = (req: FastifyRequest) => (req.params as { jid: string }).jid;

  app.get('/api/sessions/:id/up-next', async (req) => withLegacyHold(u.list(viewOf(req))));
  app.post('/api/sessions/:id/up-next', async (req) => {
    const v = viewOf(req);
    // Recorded on the job: Sleep wakes a sleeping session only for a job the person's own browser lined up.
    const job = u.add(v, bodyOf(req), { byPerson: (await personRefusal(ctx, req)) === null });
    if (!(await callingPaneOf(ctx.sessions, req))) ctx.sessions.keepHelper(v.id, 'job'); // a job he lined up makes a helper his
    return { job };
  });
  /**
   * A job the person lined up (`byPerson`: from their own browser, or by a feature on their press, such as Park's request) is changed
   * only from the person's own browser: lib/personCheck.ts personRefusal, which fails closed (a Claude session, no device stamp, no
   * CSRF token, or a connection not from Apache is refused). A session can't edit, pause, resume, retry, move or delete it (403).
   * Anything else in the list (a session's own jobs, the Temp space request) any signed-in caller may still change, as before, and
   * a change that isn't the person's takes any mark off it (services/upNext.ts dropPerson).
   * Each route awaits personRefusal once, first; then personGate (synchronous), the change and dropPerson run with no await between
   * them, so the job can't change hands between the look and the change.
   */
  const personGate = (no: string | null, v: SessionView, jid: string): void => {
    if (no && u.isPersonJob(v, jid)) {
      throw Object.assign(new Error(`Only you can change a job you lined up, in the Up next window, from your browser. ${no}`), { statusCode: 403 });
    }
  };
  const changed = async (req: FastifyRequest, make: (v: SessionView) => UpNextJob) => {
    const no = await personRefusal(ctx, req);
    const v = viewOf(req);
    personGate(no, v, jidOf(req));
    const job = make(v);
    return { job: no === null ? job : u.dropPerson(v, job.id) };
  };
  app.put('/api/sessions/:id/up-next/:jid', async (req) => changed(req, (v) => u.edit(v, jidOf(req), bodyOf(req))));
  app.post('/api/sessions/:id/up-next/:jid/move', async (req) => changed(req, (v) => u.move(v, jidOf(req), bodyOf(req).to)));
  app.post('/api/sessions/:id/up-next/:jid/pause', async (req) => changed(req, (v) => u.pause(v, jidOf(req), bodyOf(req).paused)));
  app.post('/api/sessions/:id/up-next/:jid/retry', async (req) => changed(req, (v) => u.retry(v, jidOf(req))));
  app.delete('/api/sessions/:id/up-next/:jid', async (req) => {
    const no = await personRefusal(ctx, req);
    const v = viewOf(req);
    personGate(no, v, jidOf(req));
    u.remove(v, jidOf(req));
    return { ok: true };
  });

  /**
   * The Conversation window's message box is being typed in: the session's next job waits a minute (services/typing.ts).
   * A draft isn't carrying on (nothing has gone to Claude yet), so it is noted `auto`: it never calls off a fresh handoff
   * (services/handoffFresh.ts) nor makes the session "the one he last typed in"; the Send that follows does both.
   */
  app.post('/api/sessions/:id/typing', async (req) => {
    const v = viewOf(req);
    if (v.tmux) noteTyped(v.tmux, Date.now(), { auto: true });
    return { ok: true };
  });
}
