import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { HttpError } from '../../lib/fsafe.js';
import { personRefusal } from '../../lib/personCheck.js';
import { safeGitFor, type SafeGit } from '../../lib/safeGit.js';
import { limitsOf } from '../../services/accountLimits.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { scanRootsOf } from '../../services/projects.js';
import { projectFolderOf } from '../../services/sessions.js';
import { modsServiceIfMade } from '../../services/mods/index.js';
import { exitedUnexpectedly } from '../../services/tmux.js';
import { handsOffOf, slugOf } from '../../services/tempSpace.js';
import { upNext } from '../../services/upNext.js';
import { projectGate } from '../dep-updates/gate.js';
import { fuelHoldAccount } from '../fuel-stop/hold.js';
import { fileInScope, recordCapped, SOURCE } from '../security-lane/routes.js';
import { levelOf, listReports, plain, readReport, type Finding, type Report } from './report.js';
import { scanStore } from './store.js';
import { EFFORTS, FINDING_RE, FOLDER_RE, DEFAULT_MODE, PLUGIN_KEY_RE, PLUGIN_PATH, PLUGIN_REPO, SCAN_MODES, SCOPES, isScanText, patchRequest, scanRequest, type Effort, type Scope } from './text.js';

/**
 * Security scan routes. Every one is the owner's only (personRefusal: a Claude session can neither start a costly scan nor
 * line up jobs for itself). Claude's own security scan is the plugin's; CodeWorks starts a session, lines one fixed job up in its Up
 * next, and reads the files the plugin wrote. It makes no model calls and installs nothing.
 *
 * GET  /api/security-scan/status  { project } → whether the plugin is on here, the branch (ahead of its base, uncommitted work), the
 *                                 5-hour usage, the fuel stop's word, the last scan, the report folders and the sessions a job may go to.
 * POST /api/security-scan/start   { project, scope, effort, mode? } → a new session in the project with the scan lined up in its Up next.
 * POST /api/security-scan/read    { project, folder? } → reads a report: the findings are listed, and filed in the Error inbox under
 *                                 Security (the one list of findings; no second one).
 * POST /api/security-scan/pick    { project, folder, ids, sessionId } → one Up next job per picked finding: "suggest a patch for F3".
 */

/** The most findings one pick may line up. */
export const MAX_PICKS = 10;
const fail = (code: number, msg: string) => new HttpError(code, msg);
const NO_PLUGIN = "Claude Security isn't turned on for this project. Add it in the Mods window (Find more, search \"claude-security\"), let CodeWorks check it, and turn it on for this project; then press the button again.";

export interface GitView {
  repo: boolean;
  branch: string | null;
  base: string | null;
  /** Commits on this branch that its base does not have; null when there is no base to compare with. */
  ahead: number | null;
  /** Lines of uncommitted or untracked work (the plugin reads committed code only). */
  dirty: number;
  head: string | null;
}

/** The branch as the scan sees it, read with the hardened git runner (a repository's own filter programs never run). */
export async function gitView(project: string): Promise<GitView> {
  const none: GitView = { repo: false, branch: null, base: null, ahead: null, dirty: 0, head: null };
  const g: SafeGit | null = await safeGitFor(project);
  if (!g) return none;
  const top = await g(['rev-parse', '--show-toplevel']);
  let real = '';
  try { real = fs.realpathSync(top.stdout.trim()); } catch { /* not a repository */ }
  if (top.code !== 0 || real !== project) return none;
  const one = async (args: string[]) => { const r = await g(args); return r.code === 0 ? r.stdout.trim() : ''; };
  const head = await one(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  const branch = (await one(['rev-parse', '--abbrev-ref', 'HEAD'])) || null;
  let base: string | null = null;
  const remoteHead = await one(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  for (const cand of [/^refs\/remotes\/origin\/[\w./-]{1,100}$/.test(remoteHead) ? remoteHead : '', 'refs/heads/main', 'refs/heads/master']) {
    if (cand && await one(['rev-parse', '--verify', '--quiet', `${cand}^{commit}`])) { base = cand; break; }
  }
  let ahead: number | null = null;
  if (base && head) {
    const n = Number(await one(['rev-list', '--count', `${base}..HEAD`]));
    ahead = Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  const st = await g(['status', '--porcelain']);
  const dirty = st.code === 0 ? st.stdout.split('\n').filter(Boolean).length : 0;
  return { repo: true, branch, base: base ? base.replace(/^refs\/(heads|remotes)\//, '') : null, ahead, dirty, head: head || null };
}

export default async function securityScanRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const route = (method: 'get' | 'post', url: string, handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    app[method](url, async (req, reply) => {
      const no = await personRefusal(ctx, req);
      if (no) return reply.code(403).send({ error: `Only you can use the Security scan, from your browser. ${no}` });
      try { return await handler(req, reply); } catch (e) {
        if (e instanceof HttpError) return reply.code(e.statusCode).send({ error: e.message });
        throw e;
      }
    });
  const body = (req: FastifyRequest): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {});
  const gate = (folder: unknown) => projectGate(ctx, folder, 'The Security scan is for a project folder; this folder is not one.');
  const starting = new Set<string>();

  /** Running sessions in the project a job may go to (not ended, not another box's, not a machine's). */
  const sessionsOf = (project: string): SessionView[] => {
    const roots = scanRootsOf(ctx.settings.get());
    return ctx.sessions.list().filter((v) => {
      if (v.host || v.status === 'done' || !v.tmux) return false;
      const f = launchFolder(v);
      if (!f || projectFolderOf(f, roots)?.path !== project) return false;
      return !handsOffOf(v, v.id, slugOf(f), ctx.sessions);
    });
  };
  /**
   * Whether the Claude Security plugin is on for the project: a mod named claude-security, approved, not refused, pinned to
   * Anthropic's official plugins repository at the expected folder. `launch` also asks the launch lookup (which fingerprints the
   * mod's files afresh and may note a refusal in the mod's history): only a start does that; the status reads without writing.
   */
  const pluginOn = (project: string, launch = false): boolean => {
    try {
      // After a restart the Mods service is not made until something asks for it. The launch lookup makes it (routes/mods.ts); asked
      // for a folder that is no project it reads and writes nothing, so the status can make the service without touching a project.
      if (!modsServiceIfMade()) ctx.sessions.modsForLaunch(launch ? project : path.parse(project).root);
      const mods = modsServiceIfMade();
      if (!mods) return false;
      const on = mods.project(project).on.find((m) => PLUGIN_KEY_RE.test(m.key) && m.status === 'approved' && !m.refused && !m.replacedBy
        && m.pin.repo === PLUGIN_REPO && m.pin.path === PLUGIN_PATH);
      if (!on) return false;
      return launch ? ctx.sessions.modsForLaunch(project).keys.includes(on.key) : true;
    } catch { return false; }
  };
  const usage = async () => {
    const account = await ctx.sessions.preferredAccount();
    const l = limitsOf(ctx, account);
    const pct = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x) : null);
    return { account, fiveHourPercent: pct(l?.fiveHour?.percent), weekPercent: pct(l?.week?.percent), fuel: fuelHoldAccount(ctx, account)?.text ?? null };
  };

  route('get', '/api/security-scan/status', async (req) => {
    const project = gate((req.query as { project?: unknown }).project);
    const [git, u] = await Promise.all([gitView(project), usage()]);
    const st = scanStore(ctx).get(project);
    const running = st.sessionId ? sessionsOf(project).some((v) => v.id === st.sessionId) : false;
    return {
      project, name: path.basename(project), plugin: pluginOn(project), git, usage: u,
      last: { at: st.at ?? null, scope: st.scope ?? null, effort: st.effort ?? null, sessionId: st.sessionId ?? null, running, folder: st.folder ?? null, readAt: st.readAt ?? null, count: st.count ?? null },
      reports: listReports(project),
      sessions: sessionsOf(project).map((v) => ({ id: v.id, name: v.name || v.tmux })),
    };
  });

  route('post', '/api/security-scan/start', async (req, reply) => {
    const b = body(req);
    const project = gate(b.project);
    const scope = SCOPES.find((x) => x === b.scope) as Scope | undefined;
    if (!scope) throw fail(400, 'Choose what to scan: the branch\'s changes or the whole repository.');
    const effort = (b.effort === undefined ? 'low' : EFFORTS.find((x) => x === b.effort)) as Effort | undefined;
    if (!effort) throw fail(400, 'Choose an effort: low, medium or high.');
    const mode = b.mode === undefined ? DEFAULT_MODE : SCAN_MODES.find((x) => x === b.mode);
    if (!mode) throw fail(400, 'A scan session starts in manual mode (every command asks) or, if you pick it, auto mode.');
    if (!pluginOn(project, true)) throw fail(409, NO_PLUGIN);
    const fuel = (await usage()).fuel;
    if (fuel) throw fail(409, `Your fuel stop is holding new work. ${fuel}`);
    const git = await gitView(project);
    if (scope === 'changes') {
      if (!git.repo) throw fail(409, "This project isn't a git repository, so there are no branch changes to scan. Scan the whole repository instead, or run git init and commit first.");
      if (!git.base) throw fail(409, `There is no base branch to compare with (no origin default branch, no main or master)${git.branch ? `, so this branch (${git.branch}) can't be scanned as changes` : ''}. Scan the whole repository instead.`);
      if (git.ahead === null) throw fail(409, `Nothing to compare: this branch${git.branch ? ` (${git.branch})` : ''} has no commits yet. Scan the whole repository instead, or commit your work on a branch first.`);
      if (!git.ahead) throw fail(409, `Nothing to compare: this branch${git.branch ? ` (${git.branch})` : ''} has no commits that ${git.base ? git.base : 'its base'} lacks. Scan the whole repository instead, or commit your work on a branch first.`);
    }
    if (b.anyway !== true) {
      const last = scanStore(ctx).get(project);
      const live = last.sessionId ? sessionsOf(project).find((x) => x.id === last.sessionId) : undefined;
      const unsent = live ? (upNext(ctx).list(live).list ?? []).some((j) => j.status !== 'sent' && isScanText(j.text)) : false;
      if (unsent) return reply.code(409).send({ code: 'scan-running', error: "A scan is already lined up in a session that is still running, and it has not been sent yet. Look at that session first; or start another scan anyway." });
    }
    if (starting.has(project)) throw fail(409, 'A scan is being started for this project right now.');
    starting.add(project);
    try {
      let s: { tmux: string; sessionId: string };
      try {
        s = await ctx.sessions.start({ project, permissionMode: mode, name: 'Security scan', snapshot: false, allowBypass: false });
      } catch (err) {
        if (exitedUnexpectedly(err)) throw fail(503, `tmux, the program CodeWorks runs sessions in, refused the start: it says "server exited unexpectedly", which means it is stuck shutting down. Open New session on Home and press Start session to see the Fix tmux button. (${(err as Error).message.trim().slice(0, 300)})`);
        const code = (err as { statusCode?: number }).statusCode;
        throw fail(code === 403 || code === 404 || code === 409 ? code : 400, (err as Error).message);
      }
      const v = ctx.sessions.get(s.sessionId);
      if (!v) throw fail(500, 'The session started but CodeWorks lost track of it; look for it on Home.');
      const job = upNext(ctx).add(v, { text: scanRequest(scope, effort) }, { byPerson: true });
      scanStore(ctx).put(project, { at: Date.now(), scope, effort, sessionId: v.id });
      return { sessionId: v.id, tmux: s.tmux, job: job.id, uncommitted: git.dirty > 0 && scope === 'changes' };
    } finally { starting.delete(project); }
  });

  route('post', '/api/security-scan/read', async (req) => {
    const b = body(req);
    const project = gate(b.project);
    const folders = listReports(project);
    const folder = b.folder === undefined || b.folder === null || b.folder === '' ? folders[0] : b.folder;
    if (typeof folder !== 'string' || !FOLDER_RE.test(folder)) throw fail(400, folders.length ? 'That is not one of the report folders.' : 'There is no report yet. The plugin makes a CLAUDE-SECURITY folder in the project when a scan finishes.');
    if (!folders.includes(folder)) throw fail(404, 'That report folder is not in the project (or is a link).');
    const report: Report | null = readReport(project, folder);
    if (!report) throw fail(404, 'That report could not be opened.');
    const git = await gitView(project);
    // The one list of findings is the Error inbox's Security filter: each readable finding becomes a row there (our wording, never code).
    const inScope = (f: Finding): string | null => {
      if (!f.file) return null;
      const ok = fileInScope({ path: project }, f.file);
      return ok.ok ? ok.file : null;
    };
    const name = projectFolderOf(project, scanRootsOf(ctx.settings.get()))?.name ?? path.basename(project);
    const files = report.findings.map((f) => inScope(f));
    const rows = report.findings.map((f, i) => {
      const file = files[i];
      return {
        source: SOURCE, project: name, level: levelOf(f.severity), message: f.title, ...(file ? { file } : {}), ...(file && f.line ? { line: f.line } : {}),
        sample: `Security scan (report ${folder}${f.id ? `, finding ${f.id}` : ''}, severity ${f.severity})`,
      };
    });
    const r = recordCapped(ctx, name, rows);
    scanStore(ctx).put(project, { folder, readAt: Date.now(), count: report.findings.length });
    return {
      folder, at: report.at, commit: report.commit, current: git.head,
      older: !!(report.commit && git.head && report.commit !== git.head),
      findings: report.findings.map((f, i) => ({ id: f.id, severity: f.severity, title: f.title, file: files[i] ? plain(path.relative(project, files[i]!), 200) : null, line: files[i] ? f.line : null, pickable: !!f.id })),
      more: report.more, unreadable: report.unreadable, markdown: report.markdown, recorded: r.recorded, notRecorded: r.notRecorded,
    };
  });

  route('post', '/api/security-scan/pick', async (req) => {
    const b = body(req);
    const project = gate(b.project);
    if (typeof b.folder !== 'string' || !FOLDER_RE.test(b.folder)) throw fail(400, 'Pick a report folder.');
    if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > MAX_PICKS) throw fail(400, `Pick from 1 to ${MAX_PICKS} findings.`);
    const ids: string[] = [];
    for (const x of b.ids) {
      if (typeof x !== 'string' || !FINDING_RE.test(x)) throw fail(400, 'A picked finding has no usable number.');
      if (!ids.includes(x)) ids.push(x);
    }
    const report = readReport(project, b.folder);
    if (!report) throw fail(404, 'That report folder is not in the project (or is a link).');
    const known = new Set(report.findings.map((f) => f.id).filter((x): x is string => !!x));
    const unknown = ids.filter((x) => !known.has(x));
    if (unknown.length) throw fail(409, `${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not in that report. Read the report again.`);
    const v = typeof b.sessionId === 'string' && b.sessionId.length <= 64 ? sessionsOf(project).find((x) => x.id === b.sessionId) : undefined;
    if (!v) throw fail(409, "That session isn't running in this project, so nothing was lined up.");
    const u = upNext(ctx);
    const jobs: string[] = [];
    let already = 0;
    let failed = 0;
    for (const id of ids) {
      const text = patchRequest(id, b.folder);
      const waiting = (u.list(v).list ?? []).find((j) => j.status !== 'sent' && isScanText(j.text) && j.text === text);
      // One that did not send stays in Up next (holding it) until the owner presses Try again there: it is counted apart.
      if (waiting) { if (waiting.status === 'failed') failed++; else already++; continue; }
      jobs.push(u.add(v, { text }, { byPerson: true }).id);
    }
    return { jobs, already, failed };
  });
}
