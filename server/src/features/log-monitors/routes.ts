import fs from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { newSiteErrors, scopeOf } from '../../routes/modErrors.js';
import { callerRefusal, launchFolder } from '../../services/bridgeCaller.js';
import { projectFolderOf } from '../../services/sessions.js';
import { ownCopyProjectFolder } from '../../lib/featureProject.js';
import { scanRootsOf } from '../../services/projects.js';
import { waitingOnYou } from '../../services/waitingOnYou.js';
import { MAX_TOLD, decide, noteText } from './notes.js';
import { monitorStore, type SessionNotes } from './store.js';

/**
 * Log monitors routes.
 *
 * POST /api/mod/log-monitors/news      the bridge, after a main-thread tool call: { sessionId } → { text? }. A note only when the
 *                                      project's switch is on, the throttle allows, and there are new PHP or Apache errors in this
 *                                      session's own project (the Error cleanup scope: shared names and other projects' errors
 *                                      never count). The note holds numbers and fixed words, never log text.
 * GET  /api/log-monitors/status        { project } → { on }
 * POST /api/log-monitors/setting       person-only: { project, on } → the project's switch (kept in CodeWorks' database).
 */
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

let clock: () => number = () => Date.now();
/** Tests give the time. */
export function setClockForTests(f: (() => number) | null): void { clock = f ?? (() => Date.now()); }
const MAX_SESSIONS = 2000;
let scopeFn = scopeOf;
/** Tests count the calls to the (costly) scope lookup. */
export function setScopeForTests(f: typeof scopeOf | null): void { scopeFn = f ?? scopeOf; }

export default async function logMonitorRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const sessions = new Map<string, SessionNotes>();

  app.post('/api/mod/log-monitors/news', { bodyLimit: 4 * 1024 }, async (req) => {
    const b = bodyOf(req);
    const sessionId = typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '';
    // The switch first, found cheaply: this runs for every session every 20 s, and most projects are off. Only the folder the session
    // started in is looked at (no listing of apps or projects); the full scope lookup waits until the switch is known to be on.
    const sv = sessionId ? ctx.sessions.get(sessionId) : undefined;
    const launch = sv && !callerRefusal(sv) ? launchFolder(sv) : undefined;
    // A session working in an own copy of a project (outside every project) counts as that project's.
    const folder = (launch ? projectFolderOf(launch, scanRootsOf(ctx.settings.get())) : null) ?? ownCopyProjectFolder(ctx, launch);
    let real = '';
    try { real = folder ? fs.realpathSync(folder.path) : ''; } catch { /* gone */ }
    if (!real || !monitorStore(ctx).isOn(real)) { sessions.delete(sessionId); return { ok: true, on: false }; } // off: the session's cursor goes, so turning it on later starts afresh
    let scope;
    try { scope = scopeFn(ctx, sessionId, { ownCopy: true }); } catch (e) {
      if ((e as { statusCode?: number }).statusCode) { sessions.delete(sessionId); return { ok: true, on: false }; }
      throw e;
    }
    // A project CodeWorks keeps out of its lists: nothing is looked at.
    if (lockedWhy(scope.path) || skippedWhy(scope.path)) return { ok: true, on: false };
    const now = clock();
    const have = sessions.get(scope.sessionId);
    const v = decide(have, now);
    if (v.kind === 'first') {
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string);
      sessions.set(scope.sessionId, { cursor: now, askedAt: now, notedAt: 0, sent: [], told: new Map() });
      return { ok: true, on: true };
    }
    if (v.kind === 'wait') return { ok: true, on: true };
    const s = have!;
    s.askedAt = now;
    // News is what is new since the cursor and has not been told, or has been seen again since it was told.
    const found = newSiteErrors(ctx, scope, v.since).filter((f) => { const before = s.told.get(f.id); return before === undefined || f.seen > before; });
    if (!found.length) return { ok: true, on: true };
    s.cursor = now;
    s.notedAt = now;
    s.sent = [...s.sent.filter((t) => now - t < 3_600_000), now];
    for (const f of found) s.told.set(f.id, f.seen);
    while (s.told.size > MAX_TOLD) s.told.delete(s.told.keys().next().value as number);
    return { ok: true, on: true, text: noteText(found) };
  });

  const person = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (!no) return true;
    await reply.code(403).send({ error: `Only the owner can turn the Log monitors on or off for a project, from the Error inbox. ${no}` });
    return false;
  };
  const projectOf = (dir: unknown) => {
    const p = waitingOnYou(ctx).resolveProject(dir);
    const why = lockedWhy(p.path) ?? skippedWhy(p.path);
    if (why) throw httpError(403, `CodeWorks doesn't watch this folder: ${why}.`);
    return p;
  };

  app.get('/api/log-monitors/status', async (req) => {
    const q = (req.query && typeof req.query === 'object' ? req.query : {}) as Record<string, unknown>;
    const p = projectOf(q.project);
    return { project: p.path, on: monitorStore(ctx).isOn(p.path) };
  });

  app.post('/api/log-monitors/setting', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const b = bodyOf(req);
    const p = projectOf(b.project);
    if (typeof b.on !== 'boolean') throw httpError(400, 'Say whether to turn it on (true) or off (false).');
    monitorStore(ctx).set(p.path, b.on);
    return { project: p.path, on: b.on };
  });
}
