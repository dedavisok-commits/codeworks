import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { guardIngest } from './hooks.js';
import { hearing } from '../services/hearing.js';
import { listProjectDirs, scanRootsOf } from '../services/projects.js';
import type { ProjectRoots } from '../lib/normalize.js';
import { TEMPLATES } from '../lib/boardTemplates.js';
import { requestWatcherRefresh } from '../services/boardWatcher.js';
import { contextGauge } from '../services/contextGauge.js';
import { todoTracker } from '../services/todo.js';
import { parsePlan } from '../lib/plan.js';
import { boxOfView, notOnBoxesMessage } from '../services/remote/sessionBox.js';
import { callerRefusal, launchFolder } from '../services/bridgeCaller.js';
import { MAIN, SECOND, type AccountId } from '../services/accounts.js';
import { noteCredits, restoreAccountLimits, setLimits } from '../services/accountLimits.js';

// The usage-limits plumbing lives in services/accountLimits.ts; these names stay importable from here.
export { noteCredits };
/** Main's reading comes back after a restart (and claude2's, see restoreAccountLimits). */
export const restoreLimits = restoreAccountLimits;

/**
 * Endpoints for the codeworks-bridge mod (mods/codeworks-bridge). Same trust model as hook ingest:
 * local socket + bearer token, never reachable through Apache (which also denies /api/mod/).
 */
export const BOARD_NAME = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * The project folder (direct child of a root, or an Android app in roots.apps) that contains `cwd`; the innermost one
 * wins, so an app in the Android apps folder (a project inside the project ~/projects) is its own project, while
 * that folder's other folders (docs/) stay part of it.
 */
export function projectForCwd(cwd: string, roots: ProjectRoots): string | null {
  const real = (() => { try { return fs.realpathSync(cwd); } catch { return ''; } })();
  if (!real) return null;
  let best: string | null = null;
  for (const p of listProjectDirs(roots)) {
    const pr = (() => { try { return fs.realpathSync(p.path); } catch { return ''; } })();
    if (pr && (real === pr || real.startsWith(pr + path.sep)) && (!best || pr.length > best.length)) best = pr;
  }
  return best;
}

export default async function modRoutes(app: FastifyInstance, ctx: Ctx) {
  // The hook key, and "Can CodeWorks hear Claude?" counts each call: a refused one (missing or wrong key), or one let in
  // as the session's bridge heard. /api/mod/status says nothing about a session, so it only counts when refused.
  const guard = (req: FastifyRequest) => {
    const b = req.body as Record<string, unknown> | undefined;
    const sessionId = b && typeof b === 'object' ? str(b.sessionId, 64) : '';
    if (!guardIngest(ctx, req, 'bridge', sessionId)) return false;
    hearing(ctx).noteHeard('bridge', sessionId);
    return true;
  };

  app.get('/api/mod/status', async (req, reply) => {
    if (!guard(req)) return reply.code(401).send({ error: 'unauthorized' });
    return { ok: true, events: ctx.events.count(), hookEvents: ctx.health.hookEvents, sessions: ctx.sessions.list().filter((s) => s.status !== 'done').length };
  });

  /** Per-turn token usage and live context fill (which hooks don't carry). */
  app.post('/api/mod/usage', async (req, reply) => {
    if (!guard(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const sessionId = str(b.sessionId, 64);
    if (!sessionId) return reply.code(400).send({ error: 'sessionId required' });
    ctx.sessions.noteModUsage(sessionId);
    // Account-wide 5-hour / weekly windows (only a mod can read them): shown in the menu bar.
    if (Array.isArray(b.rateLimits)) {
      const pick = (kind: string) => { const r = (b.rateLimits as Array<Record<string, unknown>>).find((x) => x.kind === kind); return r ? { percent: num(r.percentUsed), resetsAt: str(r.resetsAt, 40) } : null; };
      // Whose windows these are: the mod says which Claude config folder its session runs on (claude2's folder, or Main's).
      // An old mod sends none: then the session's own account. A folder that is neither is dropped, never taken for Main.
      let account: AccountId | null;
      if (!('configDir' in b)) account = ctx.sessions.get(sessionId)?.account === '2' ? '2' : '1';
      else if (typeof b.configDir !== 'string') account = null;
      else if (b.configDir === '' || path.resolve(b.configDir) === MAIN.dir) account = '1';
      else account = path.resolve(b.configDir) === SECOND.dir ? '2' : null;
      if (account) setLimits(ctx, account, { fiveHour: pick('five_hour'), week: pick('seven_day'), at: Date.now(), source: 'mod' });
    }
    contextGauge(ctx).noteMod(sessionId, b);
    const contextTokens = num(b.contextTokens);
    const contextWindow = num(b.contextWindow);
    const pct = contextWindow ? Math.round((contextTokens / contextWindow) * 100) : num(b.contextPercent);
    const e = ctx.sessions.ingest({
      ts: Date.now(), session_id: sessionId, project: ctx.sessions.get(sessionId)?.project ?? '', agent: str(b.agentId, 80) ? `agent:${str(b.agentId, 80)}` : 'main', kind: 'usage',
      summary: `Context ${Math.round(contextTokens / 1000)}k${contextWindow ? ` of ${Math.round(contextWindow / 1000)}k (${pct}%)` : ''} · turn out ${num(b.outputTokens)}`,
      payload: {
        source: 'mod', model: str(b.model, 80), inputTokens: num(b.inputTokens), outputTokens: num(b.outputTokens), cacheRead: num(b.cacheRead), cacheCreate: num(b.cacheCreate),
        contextTokens, contextWindow, contextPercent: pct, costUsd: num(b.costUsd),
        ...(num(b.compactThreshold) ? { compactThreshold: num(b.compactThreshold) } : {}), ...(b.autoCompact === false ? { autoCompact: false } : {}),
      },
    });
    return { ok: true, id: e.id };
  });

  /**
   * The session's step checklist (mandatory for every CodeWorks session): which file it is (the one
   * named in the session's system prompt, kept across /clear) and how far it is. The bridge mod shows it with each
   * prompt, checks it during a turn and at the end of one that changed files. With it: the step being
   * worked on and its working time so far (running), and how many open steps have no ETA line (missing).
   */
  app.post('/api/mod/checklist', async (req, reply) => {
    if (!guard(req)) return reply.code(401).send({ error: 'unauthorized' });
    const v = ctx.sessions.get(str((req.body as Record<string, unknown> | undefined)?.sessionId, 64));
    // A box session's checklist is a file on the box; the same path here is not it (the mod sends it in step 9).
    if (!v?.taskFile || boxOfView(v)) return { file: null };
    try {
      const st = fs.statSync(v.taskFile);
      // A file from an earlier session in this folder doesn't count as this session's checklist.
      if (!st.isFile() || st.size > 256 * 1024 || st.mtimeMs < v.startedAt - 5_000) return { file: v.taskFile, exists: false };
      const p = parsePlan(fs.readFileSync(v.taskFile, 'utf8'));
      const f = todoTracker(ctx).facts(v);
      return { file: v.taskFile, exists: true, done: p.done, total: p.total, mtime: st.mtimeMs, ...(f ? { missing: f.missing, running: f.running } : {}) };
    } catch { return { file: v.taskFile, exists: false }; }
  });

  /**
   * The bridge mod reminded Claude about its step checklist (mid-turn, or by sending it back at the end of a turn): kept
   * for the To-do & plan window's track record, since otherwise only Claude ever sees those reminders.
   */
  app.post('/api/mod/reminder', async (req, reply) => {
    if (!guard(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const sessionId = str(b.sessionId, 64);
    if (!sessionId || !ctx.sessions.get(sessionId)) return reply.code(400).send({ error: 'sessionId of a known session required' });
    if (b.kind !== 'mid-turn' && b.kind !== 'end-of-turn') return reply.code(400).send({ error: 'kind must be mid-turn or end-of-turn' });
    const reasons = Array.isArray(b.reasons) ? b.reasons.map((r) => str(r, 300)).filter(Boolean).slice(0, 4) : [];
    todoTracker(ctx).noteReminder(sessionId, b.kind, reasons);
    return { ok: true };
  });

  /** /cw-note: pin a note on the timeline. */
  app.post('/api/mod/note', async (req, reply) => {
    if (!guard(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const text = str(b.text, 10000).trim();
    if (!text) return reply.code(400).send({ error: 'text required' });
    const sessionId = str(b.sessionId, 64);
    const e = ctx.sessions.ingest({ ts: Date.now(), session_id: sessionId, project: ctx.sessions.get(sessionId)?.project ?? '', agent: 'main', kind: 'note', summary: `Note: ${text.slice(0, 200)}`, payload: { text, source: 'mod' } });
    return { ok: true, id: e.id };
  });

  /** /cw-board <name>: create the board if missing (blank) and open it in every CodeWorks window. */
  app.post('/api/mod/board', async (req, reply) => {
    if (!guard(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const name = str(b.name, 80).trim();
    if (!BOARD_NAME.test(name)) return reply.code(400).send({ error: 'Board names use letters, digits, space, _ and - (max 61 chars)' });
    // A box session's folder is on the box: a board made at that path here would land in another project.
    const v = ctx.sessions.get(str(b.sessionId, 64));
    const box = boxOfView(v);
    if (box) return reply.code(409).send({ error: notOnBoxesMessage(box) });
    // The board goes in the project of the session the key speaks for (the folder it was started in), never one the call
    // names: a key must not file anything into another project.
    if (!v || callerRefusal(v)) return reply.code(409).send({ error: 'Boards are made from a session CodeWorks started that is running now.' });
    const project = projectForCwd(launchFolder(v) ?? '', scanRootsOf(ctx.settings.get()));
    if (!project) return reply.code(400).send({ error: 'This folder is not inside a CodeWorks project root' });
    const docs = path.join(project, 'docs');
    fs.mkdirSync(docs, { recursive: true });
    if (!fs.realpathSync(docs).startsWith(project + path.sep)) return reply.code(400).send({ error: 'docs/ resolves outside the project' });
    const dir = path.join(docs, 'design');
    fs.mkdirSync(dir, { recursive: true });
    const realDir = fs.realpathSync(dir);
    if (!realDir.startsWith(project + path.sep)) return reply.code(400).send({ error: 'docs/design resolves outside the project' });
    const file = path.join(realDir, `${name}.excalidraw`);
    let created = false;
    try {
      const blank = TEMPLATES.find((t) => t.id === 'blank') ?? TEMPLATES[0];
      fs.writeFileSync(file, JSON.stringify(blank.scene(), null, 2), { flag: 'wx' }); // atomic "create if missing"
      created = true;
      requestWatcherRefresh();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    ctx.bus.broadcast({ t: 'open-panel', id: 'board', params: { project, name } });
    ctx.sessions.ingest({ ts: Date.now(), session_id: str(b.sessionId, 64), project: path.basename(project), agent: 'main', kind: 'board_opened', summary: `${created ? 'Created' : 'Opened'} design board ${name}`, payload: { project, name, created } });
    return { ok: true, created, file: path.relative(project, file), project };
  });
}
