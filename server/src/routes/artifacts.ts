import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { guardIngest } from './hooks.js';
import { hearing } from '../services/hearing.js';
import { callerRefusal, launchFolder } from '../services/bridgeCaller.js';
import { scanRootsOf } from '../services/projects.js';
import { projectFolderOf } from '../services/sessions.js';
import { boxOfView, notOnBoxesMessage } from '../services/remote/sessionBox.js';
import { boxName } from '../lib/owner.js';
import { assemble } from '../lib/artifactAssemble.js';
import { ID_RE, StoreError, itemOf, listArtifacts, markSeen, oneLine, readVersion, recordPublish } from '../services/artifacts.js';
import { backfillState, startBackfill } from '../services/artifactBackfill.js';

/**
 * The Artifacts window's routes (services/artifacts.ts is the store). The codeworks-bridge mod posts each artifact a
 * session publishes to POST /api/mod/artifacts/publish (the hook key, from this box only, for a session CodeWorks
 * started that runs now), and it is filed under the project the session was started in, never one it has looked into.
 * The window's own routes read a project's store: its list, one artifact's record, one version's page with its files
 * put into it, and "seen". Nothing here calls claude.ai, and nothing logs page content.
 */

/** Most the mod's body may hold: a 12 MB publish in base64 plus the page and the rest of the JSON. */
const MOD_BODY_LIMIT = 24 * 1024 * 1024;
/** Most an assembled page may be before the window is sent it. */
const MAX_ASSEMBLED = 24 * 1024 * 1024;

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const NOT_RUNNING = "This call is only taken for a session CodeWorks started that is still running, so the artifact was not saved.";

export default async function artifactRoutes(app: FastifyInstance, ctx: Ctx) {
  const fail = (reply: FastifyReply, e: unknown) => {
    const code = (e as { statusCode?: number }).statusCode;
    if (!code) throw e;
    return reply.code(code).send({ error: (e as Error).message });
  };
  const changed = (project: string) => ctx.bus.broadcast({ t: 'artifacts', project });

  // ---- the mod's route -------------------------------------------------------------------------------------------------

  const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

  /** The hook key (from this box only), and the session counted as heard when it is one CodeWorks started. */
  const allowed = (req: FastifyRequest) => {
    const sid = str(bodyOf(req).sessionId, 64) ?? '';
    if (!guardIngest(ctx, req, 'bridge', sid)) return false;
    if (!callerRefusal(ctx.sessions.get(sid))) hearing(ctx).noteHeard('bridge', sid);
    return true;
  };

  /** The calling session's project (the folder it was started in), or an error saying why there is none. */
  const projectOfSession = (sessionId: string) => {
    const v = sessionId ? ctx.sessions.get(sessionId) : undefined;
    if (!v) throw httpError(404, "CodeWorks doesn't know this session, so the artifact was not saved.");
    const box = boxOfView(v);
    if (box) throw httpError(409, `${notOnBoxesMessage(box)} Artifacts are kept only for sessions on ${boxName()} itself, so the artifact was not saved.`);
    if (callerRefusal(v)) throw httpError(403, NOT_RUNNING);
    const launch = launchFolder(v);
    const folder = launch ? projectFolderOf(launch, scanRootsOf(ctx.settings.get())) : null;
    if (!folder) throw httpError(409, "This session's folder isn't in a CodeWorks project, and artifacts are kept per project, so the artifact was not saved.");
    return { v, project: folder.path, name: folder.name };
  };

  app.post('/api/mod/artifacts/publish', { bodyLimit: MOD_BODY_LIMIT }, async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const b = bodyOf(req);
      const { v, project } = projectOfSession(str(b.sessionId, 64) ?? '');
      if (b.files !== undefined && !Array.isArray(b.files)) throw httpError(400, 'files must be a list, so nothing was saved.');
      // Too many files, an unsafe name or a file too big is the store's to leave out with a reason; only a shape that is
      // not a file at all is refused.
      const sentFiles = (b.files ?? []) as unknown[];
      const files = sentFiles.map((f) => {
        const o = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
        if (typeof o.path !== 'string' || typeof o.base64 !== 'string') throw httpError(400, 'Each file needs a path and its bytes (base64), so nothing was saved.');
        return { path: o.path, data: Buffer.from(o.base64, 'base64'), contentType: str(o.contentType, 100) };
      });
      const pageIn = b.page && typeof b.page === 'object' ? b.page as Record<string, unknown> : null;
      if (pageIn && typeof pageIn.text !== 'string') throw httpError(400, 'The page needs its text, so nothing was saved.');
      const list = (x: unknown, max: number) => (Array.isArray(x) ? x.slice(0, max) : []);
      const r = await recordPublish(project, {
        url: String(b.url ?? ''),
        sessionId: v.id,
        sessionName: v.name || v.project,
        toolUseId: str(b.toolUseId, 100),
        version: typeof b.version === 'number' || typeof b.version === 'string' ? b.version : undefined,
        title: str(b.title, 200), inputTitle: str(b.inputTitle, 200), label: str(b.label, 200), description: str(b.description, 1000),
        page: pageIn ? { name: str(pageIn.name, 200), text: pageIn.text as string } : null,
        files,
        removed: list(b.removed, 1000).filter((p): p is string => typeof p === 'string'),
        skipped: list(b.skipped, 200).flatMap((s) => { const o = (s ?? {}) as Record<string, unknown>; return typeof o.path === 'string' && typeof o.why === 'string' ? [{ path: o.path, why: o.why }] : []; }),
        linkOnly: b.linkOnly === true,
        pageSkipped: b.pageSkipped === true,
        typed: b.typed === true,
        unchanged: b.unchanged === true,
        source: 'publish',
      });
      if (!r.duplicate && !r.unchanged) {
        changed(project);
        try {
          ctx.sessions.ingest({
            ts: Date.now(), session_id: v.id, project: v.project, agent: 'main', kind: 'artifact_published',
            summary: `Published artifact "${oneLine(r.title, 100)}" (version ${r.n})`,
            payload: { id: r.id, n: r.n, sessionId: v.id },
          });
        } catch { /* the timeline is a convenience; the version is saved */ }
      }
      return { ok: true, id: r.id, n: r.n, ...(r.duplicate ? { duplicate: true } : {}), ...(r.unchanged ? { unchanged: true } : {}) };
    } catch (e) {
      if (e instanceof StoreError) return reply.code(e.statusCode).send({ error: e.message });
      return fail(reply, e);
    }
  });

  // ---- the window's routes ---------------------------------------------------------------------------------------------

  /**
   * The project folder the window names: an absolute folder under the project roots that is a project itself, never a
   * folder inside one and never a project root (a root's store and transcript pass would take in every project under it).
   */
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw httpError(400, 'project must be an absolute folder path');
    let real: string;
    try { real = ctx.sessions.resolveProjectDir(project); } catch (e) { throw httpError(400, (e as Error).message); }
    const own = projectFolderOf(real, scanRootsOf(ctx.settings.get()));
    if (!own || own.path !== real) throw httpError(400, "That folder isn't a project folder itself (artifacts are kept per project), so there is nothing to show for it.");
    return real;
  };
  const idOf = (id: unknown): string => {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw httpError(400, 'id must be an artifact id');
    return id;
  };

  app.get('/api/artifacts', async (req, reply) => {
    try {
      const project = projectDir((req.query as { project?: string }).project);
      startBackfill(ctx, project);
      return { artifacts: listArtifacts(project), backfill: backfillState(project) };
    } catch (e) { return fail(reply, e); }
  });

  app.get('/api/artifacts/item', async (req, reply) => {
    try {
      const q = req.query as { project?: string; id?: string };
      const project = projectDir(q.project);
      const rec = itemOf(project, idOf(q.id));
      if (!rec) throw httpError(404, 'No such artifact in this project');
      return rec;
    } catch (e) { return fail(reply, e); }
  });

  app.get('/api/artifacts/page', async (req, reply) => {
    try {
      const q = req.query as { project?: string; id?: string; n?: string };
      const project = projectDir(q.project);
      const id = idOf(q.id);
      const n = Number(q.n);
      if (!Number.isInteger(n) || n < 1) throw httpError(400, 'n must be a version number');
      const view = readVersion(project, id, n);
      if (!view) throw httpError(404, 'No such version of this artifact');
      reply.header('Cache-Control', 'no-store');
      if (view.kind === 'none') return { kind: 'none', html: '', missing: [], bytes: 0 };
      if (view.kind === 'md') return { kind: 'md', html: view.text, missing: [], bytes: Buffer.byteLength(view.text, 'utf8') };
      const a = assemble(view.text, view.files, { maxBytes: MAX_ASSEMBLED });
      const bytes = Buffer.byteLength(a.html, 'utf8');
      if (bytes > MAX_ASSEMBLED) throw httpError(413, 'This version is over 24 MB with its files in it, too big to show here.');
      return { kind: 'html', html: a.html, missing: a.missing, bytes };
    } catch (e) { return fail(reply, e); }
  });

  app.post('/api/artifacts/seen', async (req, reply) => {
    try {
      const b = bodyOf(req);
      const project = projectDir(b.project);
      const id = idOf(b.id);
      if (!await markSeen(project, id)) throw httpError(404, 'No such artifact in this project');
      changed(project);
      return { ok: true };
    } catch (e) { return fail(reply, e); }
  });
}
