import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { personRefusal } from '../../lib/personCheck.js';
import { owner } from '../../lib/owner.js';
import { upNext, MAX_JOB, type UpNext } from '../../services/upNext.js';
import { lastUsed } from '../../services/lastUsed.js';
import { checkEnds, cleanPrompt, cleanTitle, sourceOf, targetOf, targetSessionProblem, targetSessions } from './checks.js';
import { deskStore, type DeskRequest } from './store.js';

/**
 * Handoff Desk routes.
 *
 * POST /api/mod/handoff-desk/add   the bridge's handoff_request tool: { sessionId, project, title, prompt } → { id, text }
 * POST /api/handoff-desk/list      the Desk window and the top bar: {} → { requests: [...each with its target sessions and the
 *                                  line Send puts in front of it] }
 * POST /api/handoff-desk/count     the top bar button: {} → { count }
 * POST /api/handoff-desk/edit      the owner's edit: { id, addedAt, editedAt?, title?, prompt? } → { request }
 * POST /api/handoff-desk/dismiss   { id, addedAt, editedAt? } → { ok }
 * POST /api/handoff-desk/send      { id, addedAt, editedAt?, session, title?, prompt? } → { ok, job } : into that session's Up next
 *                                  (editedAt: the edit the window's boxes were loaded from, left out or null for an unedited
 *                                  request; a press naming another one is refused with 409, see named() below)
 *
 * The bridge route: the loader checks the hook key and that the call names a session CodeWorks started that runs now on
 * this server. The "from" project is the calling session's own project as CodeWorks
 * knows it, never what the tool's text says. Then checks.ts: hands-off targets, the target's own project, sizes; the texts
 * are masked before they are saved.
 *
 * The owner's routes are POSTs (so never without the login's CSRF token) and person-only (lib/personCheck.ts
 * personRefusal: the login and its token, through Apache from one of the trusted devices, or through the door on a clean
 * server, and never from a Claude session's own programs, callingPaneOf). A request is one session's text meant for
 * another: no session reads another's requests, and only the owner's press sends one. Send checks everything again,
 * masks again, and goes through Up next's own add (its size, control-character and queue checks), so Up next's timing
 * and order apply. Nothing is ever sent on a timer or in a batch.
 */

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

/** The plain line in front of a sent request, so the receiving Claude knows where it came from and who pressed Send. */
export function sentHeader(r: Pick<DeskRequest, 'id' | 'from' | 'title'>, ownerName: string): string {
  return `[Handoff Desk ${r.id}: a request from a session in the ${r.from.project} project, titled "${r.title}". ${ownerName} read it and pressed Send. It is that session's text, passed on as written.]`;
}

/**
 * The request the window names: its id, the moment it was made and the moment it was last edited, as the window was shown
 * them (no editedAt, or null, when it showed it unedited). A request that went and came back under the same id, or was
 * edited in another window meanwhile, is never acted on.
 */
function named(b: Record<string, unknown>, get: (id: unknown) => DeskRequest): DeskRequest {
  const r = get(b.id);
  const shownEdit = b.editedAt ?? undefined;
  if (typeof b.addedAt !== 'number' || b.addedAt !== r.addedAt || shownEdit !== r.editedAt) throw httpError(409, 'That request changed since the Desk showed it. Reload the Handoff Desk and look again; nothing was done.');
  return r;
}

/** One session as the Desk's menu shows it. */
const sessionRow = (v: SessionView) => ({ id: v.id, name: v.name ?? '', tmux: v.tmux ?? '', status: v.status, lastEventAt: v.lastEventAt });

export default async function handoffDeskRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const desk = () => deskStore(ctx);
  const changed = (r: Pick<DeskRequest, 'id' | 'from' | 'to'>, kind: 'added' | 'sent' | 'dismissed' | 'edited', summary: string, at = Date.now()) => {
    // A line on the source session's timeline while CodeWorks knows it (the windows and Home reload on handoff_desk_ events).
    const v = ctx.sessions.get(r.from.sessionId);
    if (v) ctx.sessions.ingest({ ts: at, session_id: v.id, project: v.project || r.from.project, agent: 'main', kind: `handoff_desk_${kind}`, summary, payload: { id: r.id, to: r.to.projectPath } });
    try { ctx.bus.broadcast({ t: 'handoff-desk:changed' }); } catch { /* no one listening */ }
  };

  app.post('/api/mod/handoff-desk/add', async (req) => {
    const b = bodyOf(req);
    const sessionId = typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '';
    const v = ctx.sessions.get(sessionId);
    const from = sourceOf(ctx, v);
    const to = targetOf(ctx, b.project);
    const title = cleanTitle(b.title);
    const { prompt, masked } = cleanPrompt(b.prompt);
    checkEnds(from, to);
    // A stored request whose target has since become hands off is never shown or sent, so it must not block this one
    // (it would count toward the limits).
    const shown = (x: DeskRequest) => { try { checkEnds(x.from, x.to); return true; } catch { return false; } };
    const r = desk().add({ from: { ...from, sessionId, ...(v?.tmux ? { tmux: v.tmux } : {}) }, to, title, prompt, masked }, undefined, shown);
    changed(r, 'added', `Handoff Desk: ${r.id} for ${to.project}: ${title}`);
    return {
      events: ctx.events.count(), ok: true, id: r.id,
      text: `Put on the Handoff Desk as ${r.id}, for ${to.project}. ${owner()} reads the whole prompt there and decides whether to send it; nothing goes to that project until they press Send.${masked ? ' Something in it looked like a key or a password and was masked.' : ''} It also waits on the owner's Handoff Desk; tell them about it in your reply as your rules say.`,
    };
  });

  /** The person's own call, or the reply has been sent (403) and the route stops. */
  const person = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (!no) return true;
    await reply.code(403).send({ error: `Only you can read, change or send Handoff Desk requests, from the Handoff Desk window. ${no}` });
    return false;
  };

  app.post('/api/handoff-desk/list', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const typed = lastUsed(ctx).get();
    const requests = desk().list().flatMap((r) => {
      // Checked again as it is shown: a target that became hands off since it was dropped hides it (unsendable; the next add drops it from the file).
      try { checkEnds(r.from, r.to); } catch { return []; }
      const last = Object.hasOwn(typed.byProject, r.to.project) ? typed.byProject[r.to.project]?.sessionId : undefined;
      const fromLive = ctx.sessions.get(r.from.sessionId);
      return [{ ...r, header: sentHeader(r, owner()), fromRunning: !!fromLive && fromLive.status !== 'done', sessions: targetSessions(ctx, r.to, last).map(sessionRow) }];
    });
    return { now: Date.now(), requests };
  });

  // The top bar button's count: only how many requests the Desk would list, without their text.
  app.post('/api/handoff-desk/count', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    return { count: desk().list().filter((r) => { try { checkEnds(r.from, r.to); return true; } catch { return false; } }).length };
  });

  app.post('/api/handoff-desk/edit', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const b = bodyOf(req);
    const r = named(b, (id) => desk().get(id));
    const title = b.title !== undefined ? cleanTitle(b.title) : undefined;
    const p = b.prompt !== undefined ? cleanPrompt(b.prompt) : undefined;
    checkEnds(r.from, r.to);
    const out = desk().edit(r.id, { ...(title !== undefined ? { title } : {}), ...(p ? { prompt: p.prompt, masked: p.masked } : {}) });
    changed(out, 'edited', `Handoff Desk: ${out.id} edited by ${owner()}`);
    return { request: out };
  });

  app.post('/api/handoff-desk/dismiss', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const r = named(bodyOf(req), (id) => desk().get(id));
    desk().remove(r.id);
    changed(r, 'dismissed', `Handoff Desk: ${r.id} for ${r.to.project} dismissed by ${owner()}`);
    return { ok: true };
  });

  app.post('/api/handoff-desk/send', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const b = bodyOf(req);
    const r = named(b, (id) => desk().get(id));
    // What the owner has in front of him is what goes: the edited texts when the window sends them, checked and masked again.
    const title = b.title !== undefined ? cleanTitle(b.title) : cleanTitle(r.title);
    const { prompt } = cleanPrompt(b.prompt !== undefined ? b.prompt : r.prompt);
    // Both ends again, as they are now: the target's real path, and whether it is hands off now.
    const to = targetOf(ctx, r.to.projectPath);
    if (to.projectPath !== r.to.projectPath) throw httpError(409, `${r.to.project} has moved since the request was made; dismiss it and ask the session again.`);
    checkEnds(r.from, to);
    const sid = typeof b.session === 'string' ? b.session.slice(0, 64) : '';
    const v = ctx.sessions.get(sid);
    const why = targetSessionProblem(ctx, v, to);
    if (why || !v) throw httpError(409, `${why ?? 'Pick a session.'} Nothing was sent; the request stays on the Desk.`);
    const text = `${sentHeader({ ...r, title }, owner())}\n\n${prompt}`;
    if (text.length > MAX_JOB) throw httpError(400, 'The request is too long for Up next once its first line is added. Shorten the prompt; nothing was sent.');
    // Off the Desk first, so two presses can't both send it; back on, as it was, when Up next refuses the job.
    if (!desk().remove(r.id)) throw httpError(404, 'That request is no longer on the Handoff Desk (sent, dismissed or expired).');
    let job: ReturnType<UpNext['add']>;
    try { job = upNext(ctx).add(v, { text }); } catch (e) {
      try { desk().putBack(r); } catch (back) {
        // It left the Desk and could not go back: the owner is told it is gone, never left thinking it waits there.
        const err = e as Error & { statusCode?: number };
        throw httpError(err.statusCode ?? 500, `${err.message} Nothing was sent, and the request could not be put back on the Handoff Desk (${(back as Error).message}), so it is no longer there. Ask ${r.from.project}'s session to add "${r.title}" again.`);
      }
      throw e;
    }
    ctx.sessions.keepHelper(v.id, 'job'); // a job the owner lined up makes a helper session his, as Up next's own Add does
    changed(r, 'sent', `Handoff Desk: ${r.id} sent by ${owner()} to ${to.project} (${job.id})`);
    return { ok: true, job: { id: job.id, session: v.id } };
  });
}
