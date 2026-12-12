import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { checkIngest, guardIngest } from './hooks.js';
import { hearing } from '../services/hearing.js';
import { callerRefusal } from '../services/bridgeCaller.js';
import { consoleJobs } from '../services/consoleJobs.js';
import { wheel } from '../services/wheel.js';
import { isClean } from '../profile/index.js';

/**
 * Console helper. The owner's side: the jobs of a project (the Dev Console
 * window's History), Approve and Decline, and Settings › Console helper (his Google login, never sent back, and the
 * list of sites); the login and CSRF as every window route. Claude's side: the codeworks-bridge mod's seven tools (hook
 * token, from this box only). services/consoleJobs.ts makes every decision; what reaches the session about the owner's
 * answer goes through Ask Claude's /next (routes/askClaude.ts).
 */
export default async function consoleRoutes(app: FastifyInstance, ctx: Ctx) {
  const cj = consoleJobs(ctx);
  const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

  app.get('/api/console/jobs', async (req) => {
    const q = req.query as Record<string, unknown>;
    if (q.project === undefined || q.project === '') return { jobs: cj.waitingEverywhere() };
    const r = cj.list(q.project);
    // Each job carries who has the wheel (Take the wheel, Dev Console): its phase, and the last error of its wheel.
    return { ...r, jobs: r.jobs.map((j) => { const w = cj.wheelInfo(j); return w ? { ...j, wheel: w } : j; }) };
  });

  // Take the wheel (services/wheel.ts): the owner drives a plain Chrome himself for a check only a person can do, then hands it back.
  // Both calls answer when it is done (a few seconds); the window shows the phase from the list meanwhile.
  wheel.onChange(({ jobId, project }) => ctx.bus.broadcast({ t: 'console_job', project, id: jobId, status: 'wheel' }));
  app.post('/api/console/jobs/:id/wheel', async (req) => {
    await cj.takeWheel(bodyOf(req).project, (req.params as { id: string }).id);
    return { ok: true };
  });
  app.post('/api/console/jobs/:id/wheel/return', async (req) => {
    await cj.returnWheel(bodyOf(req).project, (req.params as { id: string }).id);
    return { ok: true };
  });
  app.post('/api/console/jobs/:id/wheel/active', async (req) => ({ ok: cj.wheelActive(bodyOf(req).project, (req.params as { id: string }).id) }));

  app.post('/api/console/jobs/:id/approve', async (req) => {
    const job = await cj.approve(bodyOf(req).project, (req.params as { id: string }).id);
    return { ok: true, job };
  });

  // Stop: the owner ends a job that is working (the card's Stop button).
  app.post('/api/console/jobs/:id/stop', async (req) => {
    const job = cj.stop(bodyOf(req).project, (req.params as { id: string }).id);
    return { ok: true, job };
  });

  app.post('/api/console/jobs/:id/decline', async (req) => {
    const job = cj.decline(bodyOf(req).project, (req.params as { id: string }).id);
    return { ok: true, job };
  });

  app.get('/api/console/settings', async () => ({ google: await cj.google(), sites: cj.sites() }));
  // The clean edition has no saved Google login at all: no route to save one (the owner signs in to a site themselves).
  if (!isClean()) app.put('/api/console/google', async (req) => ({ ok: true, google: await cj.setGoogle(bodyOf(req)) }));
  app.put('/api/console/sites', async (req) => ({ ok: true, sites: cj.setSites(bodyOf(req).sites) }));

  // The bridge mod: the hook key. Every session shares that key, so the session id a call names is taken only when it is a
  // session CodeWorks started that runs now on this box (services/bridgeCaller.ts; the service refuses the rest with a
  // text for Claude), and only then is that session's bridge heard.
  const sessionIdOf = (b: Record<string, unknown>) => (typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '');
  const allowed = (req: FastifyRequest) => {
    const sid = sessionIdOf(bodyOf(req));
    if (!guardIngest(ctx, req, 'bridge', sid)) return false;
    if (!callerRefusal(ctx.sessions.get(sid))) hearing(ctx).noteHeard('bridge', sid, true);
    return true;
  };
  const events = () => ctx.events.count();

  app.post('/api/mod/console/sites', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    return { events: events(), ok: true, text: cj.sitesText(sessionIdOf(bodyOf(req))).text };
  });

  app.post('/api/mod/console/request', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    const sid = sessionIdOf(b);
    // Called with the session's own pane key (not the shared one): only then may his order approve the job (consoleJobs.request).
    const holder = checkIngest(ctx, req, 'bridge', sid);
    const ownKey = typeof holder !== 'string' && 'pane' in holder && !!holder.pane && holder.pane === ctx.sessions.get(sid)?.tmux;
    const r = cj.request(sid, b, undefined, { ownKey });
    return { events: events(), ok: true, id: r.job.id, text: r.text };
  });

  app.post('/api/mod/console/look', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    return { events: events(), ok: true, text: (await cj.look(sessionIdOf(b), b)).text };
  });

  app.post('/api/mod/console/do', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    return { events: events(), ok: true, text: (await cj.act(sessionIdOf(b), b)).text };
  });

  app.post('/api/mod/console/change', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    return { events: events(), ok: true, text: cj.change(sessionIdOf(b), b).text };
  });

  app.post('/api/mod/console/note', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    return { events: events(), ok: true, text: cj.note(sessionIdOf(b), b).text };
  });

  app.post('/api/mod/console/finish', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    return { events: events(), ok: true, text: cj.finish(sessionIdOf(b), b).text };
  });

  // The owner's word in the chat (services/consoleJobs.ts byWord): the bridge mod's UserPromptSubmit hook reports each
  // prompt the session gets, and a go-ahead (or a clear no) he sent it from CodeWorks decides its waiting console job, as
  // the card's buttons do. Not a tool: the mod registers none for it, and a report of words he never sent to that session
  // does nothing (services/ownerWord.ts). Opening the job's page can take seconds, longer than a prompt waits, so the
  // answer comes in two parts when it must: { pending: true } within about a second, then the mod asks again with
  // { wait: true } and gets the line for the session. The approved job's plan comes as after the button, through Ask
  // Claude's delivery (/api/mod/ask-claude/next), which the mod asks right after this with the same prompt: never from
  // here, so a report naming another session's id can't take that session's plan.
  const WORD_MS = 1_000;
  const WORD_WAIT_MS = 9_000;
  const wordPending = new Map<string, Promise<{ context?: string }>>();
  const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms).unref())]);
  const wordAnswer = (r: { context?: string }) => ({ events: events(), ok: true, ...(r.context ? { context: r.context } : {}) });
  app.post('/api/mod/console/word', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    const sid = sessionIdOf(b);
    if (b.wait === true) {
      const p = wordPending.get(sid);
      if (!p) return { events: events(), ok: true };
      const r = await within(p, WORD_WAIT_MS);
      if (!r) return { events: events(), ok: true, pending: true };
      if (wordPending.get(sid) === p) wordPending.delete(sid);
      return wordAnswer(r);
    }
    if (typeof b.prompt !== 'string') return reply.code(400).send({ error: 'Give the prompt.' });
    // Whether the session now works on his own order (a console job it asks for then approves itself), before his word on a waiting card.
    try { cj.notePrompt(sid, b.prompt); } catch { /* the word on a waiting card is still read */ }
    const p = cj.byWord(sid, b.prompt);
    const r = await within(p, WORD_MS);
    if (r) return wordAnswer(r);
    const kept = p.catch(() => ({}));
    wordPending.set(sid, kept);
    void kept.then(() => setTimeout(() => { if (wordPending.get(sid) === kept) wordPending.delete(sid); }, 60_000).unref());
    return { events: events(), ok: true, pending: true };
  });
}
