import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { errorInbox } from '../../services/errorInbox.js';
import type { ErrorRecord } from '../../lib/errorParse.js';
import { scopeOf, type ErrorScope } from '../../routes/modErrors.js';
import { SENSITIVE_SEGMENT } from '../../routes/projects.js';
import { waitingOnYou } from '../../services/waitingOnYou.js';
import { launchFolder, callerRefusal } from '../../services/bridgeCaller.js';
import { projectFolderOf } from '../../services/sessions.js';
import { scanRootsOf } from '../../services/projects.js';
import { upNext } from '../../services/upNext.js';
import { typeable } from '../../services/submit.js';
import { readFileInside } from '../../lib/safeFs.js';
import { handsOffOf, slugOf } from '../../services/tempSpace.js';
import { handoffHold, turnFailed } from '../../services/upNext.js';
import { MAX_HITS, scanReport, skipFile } from './patterns.js';
import { laneStore } from './store.js';
import weeklyRoutes from './weekly.js';

/**
 * Security lane routes.
 *
 * POST /api/mod/security-lane/edit      the bridge's pattern check, after an edit: { sessionId, path } → CodeWorks reads the whole
 *                                       file from disk and the risky lines it finds become Error inbox rows (source `security`);
 *                                       open pattern rows of that file that no longer match are marked fixed.
 * POST /api/mod/security-lane/finding   the bridge's security_finding_add tool: { sessionId, findings: [...], reviewed? } → rows.
 * GET  /api/security-lane/status        { project } → what the Error inbox's line shows (last check times, git or not).
 * POST /api/security-lane/check         the Security check button (person-only): { project, sessionId } → lines /security-review
 *                                       up in that session's Up next.
 *
 * What a row holds: our own sentence (the rule's, or Claude's own words, masked first and cut after), the file inside the
 * project and the line. Never the matched code. The code around a line is shown only by the inbox's own detail view, which
 * masks it and refuses config-like files. The bridge routes use Error cleanup's scope (routes/modErrors.ts scopeOf): the
 * hook key, a session CodeWorks started that runs now, a project folder, nothing on another box.
 */

/** The source name in the Error inbox. The free-licence code check files its rows under the same name. */
export const SOURCE = 'security' as const;
export const FINDING_TOOL = 'mcp__codeworks-bridge__security_finding_add';
/** What the Security check button types into the session. Fixed words; the window's body never supplies them. A request already waiting is found by CHECK_START in its text. */
export const CHECK_START = 'CodeWorks › Security check (';
/** The most open Security rows one project may hold; past it nothing more is recorded (one session must not push other projects' errors out of the shared inbox). */
export const MAX_OPEN = 100;
/** Calls to /finding one session may make in a minute. */
export const FINDING_CALLS_PER_MIN = 5;
/** The most of a file the pattern check reads from disk. */
export const FILE_MAX_BYTES = 1024 * 1024;

const MAX_FINDINGS = 20;
const MAX_TITLE = 120;
const MAX_WHY = 400;
const MAX_FILE = 500;

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
const sessionIdOf = (b: Record<string, unknown>) => (typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '');
const oneLine = (s: string, n: number) => { const t = typeable(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const realOf = (p: string) => { try { return fs.realpathSync(p); } catch { return null; } };

/**
 * The file `p` (absolute, or relative to the project) as a path inside the scope's project folder, or why not. The file need
 * not exist (a Write is checked after it happened, but a finding may name a file since moved). Links are never followed out:
 * the nearest folder that exists must resolve inside the project, and a link as the file itself is refused.
 */
export function fileInScope(scope: Pick<ErrorScope, 'path'>, p: string): { ok: true; file: string } | { ok: false; why: string; config?: true } {
  if (!p || p.length > 4096 || p.includes('\0')) return { ok: false, why: 'it has no usable file name' };
  const root = realOf(scope.path) ?? scope.path;
  let abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(scope.path, p);
  if (abs.startsWith(scope.path + path.sep)) abs = root + abs.slice(scope.path.length);
  const file = abs;
  if (!file.startsWith(root + path.sep)) return { ok: false, why: "it isn't inside the project folder" };
  let dir = path.dirname(file);
  let real: string | null = null;
  for (let i = 0; i < 64 && !real; i++) {
    real = realOf(dir);
    if (!real) { const up = path.dirname(dir); if (up === dir) break; dir = up; }
  }
  if (!real || !(real === root || real.startsWith(root + path.sep))) return { ok: false, why: "it isn't inside the project folder (a link leads out)" };
  try { if (fs.lstatSync(file).isSymbolicLink()) return { ok: false, why: 'it is a link' }; } catch { /* not there: fine */ }
  if (SENSITIVE_SEGMENT.test(file)) return { ok: false, why: "it's in a place CodeWorks keeps out of the inbox" };
  // Config-like files hold passwords by design: no row names them, from any route (the edit check, Claude's findings, the code check).
  if (CONFIG_LIKE.test(path.basename(file))) return { ok: false, why: "it's a config-like file (passwords live there), which CodeWorks keeps out of the inbox", config: true };
  return { ok: true, file };
}

/** Config-like files hold passwords by design; no row names them (the inbox shows no code from them either). */
export const CONFIG_LIKE = /^(\.env|config|settings|secrets?|credentials?|wp-config)\b/i;

interface Finding { title: string; file: string | null; line: number | null; level: string }

/** One finding as Claude gave it, checked and masked; throws a refusal written for Claude. */
export function cleanFinding(scope: ErrorScope, raw: unknown, n: number): Finding {
  const where = `Finding ${n + 1}`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw httpError(400, `${where} isn't an object with a title and why; nothing was recorded.`);
  const f = raw as Record<string, unknown>;
  for (const k of Object.keys(f)) if (!['title', 'why', 'file', 'line', 'severity'].includes(k)) throw httpError(400, `${where} has a field "${oneLine(k, 30)}" that isn't one of title, why, file, line, severity; nothing was recorded.`);
  if (typeof f.title !== 'string' || !f.title.trim()) throw httpError(400, `${where} needs a title (a few words on what the problem is); nothing was recorded.`);
  if (typeof f.why !== 'string' || !f.why.trim()) throw httpError(400, `${where} needs a why (one plain sentence on why it matters); nothing was recorded.`);
  const text = `${oneLine(f.title, MAX_TITLE * 4)}. ${oneLine(f.why, MAX_WHY * 4)}`;
  // Masked first, cut after. A finding whose words look like a secret is refused whole: the words are Claude's, so it can rephrase.
  const r = redactThenCut(text, MAX_TITLE + MAX_WHY, { lineCut: 'ellipsis' });
  if (r.hiddenLine || r.stillSecret || (!r.cut && r.text !== text)) {
    throw httpError(400, `${where} looks like it holds a key or a password. Describe the problem in words, never with the value; nothing was recorded.`);
  }
  let file: string | null = null;
  if (f.file !== undefined && f.file !== null && f.file !== '') {
    if (typeof f.file !== 'string') throw httpError(400, `${where}: file must be text; nothing was recorded.`);
    const ok = fileInScope(scope, oneLine(f.file, MAX_FILE));
    if (!ok.ok && ok.config) throw httpError(400, `${where}: the file can't be used, because ${ok.why}. Record this finding again without the file (and without the line), describing in words where the problem is; nothing was recorded.`);
    if (!ok.ok) throw httpError(400, `${where}: the file can't be used, because ${ok.why}. Give a file inside this project; nothing was recorded.`);
    file = ok.file;
  }
  let line: number | null = null;
  if (f.line !== undefined && f.line !== null) {
    if (typeof f.line !== 'number' || !Number.isSafeInteger(f.line) || f.line < 1 || f.line > 10_000_000) throw httpError(400, `${where}: line must be a whole number from 1; nothing was recorded.`);
    line = f.line;
  }
  const sev = f.severity === undefined || f.severity === null ? 'medium' : f.severity;
  if (sev !== 'low' && sev !== 'medium' && sev !== 'high') throw httpError(400, `${where}: severity must be "low", "medium" or "high"; nothing was recorded.`);
  return { title: r.text, file, line: file ? line : null, level: sev === 'high' ? 'error' : sev === 'low' ? 'notice' : 'warning' };
}

/** What the Security check button types into a session. Fixed words (the window's body never supplies them). */
export function checkRequest(projectName: string): string {
  return [
    '/security-review',
    '',
    `${CHECK_START}${oneLine(projectName, 80)})`,
    "Run /security-review on the changes in this project's git branch. Then record what it found in CodeWorks' Error inbox with the security_finding_add tool: one entry per finding, giving a short title, one plain sentence on why it matters, and the file (inside this project) and line when it has them.",
    'Never put code, passwords or keys in an entry: describe the problem in words. When the review is finished, call security_finding_add one last time with reviewed set to true (and an empty findings list if there was nothing to report), so CodeWorks can show when the last check ran.',
    'Do not change any code now. The owner presses Fix with Claude on the findings they want fixed.',
  ].join('\n');
}

/** The project's open Security rows as the cap counts them: every one under its name, with a file or without. The status shows this same number. */
export const openCount = (ctx: Ctx, project: string): number =>
  (ctx.db.prepare("SELECT COUNT(*) AS n FROM errors WHERE source = ? AND status = 'open' AND project = ?").get(SOURCE, project) as { n: number }).n;

/** Rows to record under the per-project cap: ones already open (same file, line and words) only count again; new ones stop at MAX_OPEN. */
export function recordCapped(ctx: Ctx, project: string, rows: ErrorRecord[]): { recorded: number; notRecorded: number } {
  const q = ctx.db.prepare("SELECT 1 FROM errors WHERE source = ? AND status = 'open' AND project = ? AND file IS ? AND line IS ? AND message = ? LIMIT 1");
  let open = openCount(ctx, project);
  const keep: ErrorRecord[] = [];
  for (const r of rows) {
    const known = !!q.get(SOURCE, project, r.file ?? null, r.line ?? null, r.message.replace(/\s+/g, ' ').trim());
    if (!known) { if (open >= MAX_OPEN) continue; open++; }
    keep.push(r);
  }
  errorInbox(ctx).recordMany(keep);
  return { recorded: keep.length, notRecorded: rows.length - keep.length };
}

const isGitRepo = (dir: string): boolean => { try { fs.lstatSync(path.join(dir, '.git')); return true; } catch { return false; } };

export default async function securityLaneRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const calls = new Map<string, number[]>();
  weeklyRoutes(app, ctx);

  /**
   * The pattern check after an edit: the bridge sends only the file's path. The whole file is read from disk now (opened part by
   * part without following links, a size cap) and scanned, so a row's line is the line in the file, whatever the edit was.
   * Open pattern rows of this file that no longer match are marked fixed.
   */
  app.post('/api/mod/security-lane/edit', { bodyLimit: 16 * 1024 }, async (req) => {
    const b = bodyOf(req);
    const none = { events: ctx.events.count(), ok: true, hits: 0, looked: false };
    let scope: ErrorScope;
    try { scope = scopeOf(ctx, sessionIdOf(b)); } catch (e) { if ((e as { statusCode?: number }).statusCode) return none; throw e; }
    if (typeof b.path !== 'string') throw httpError(400, 'Give the file path.');
    const where = fileInScope(scope, b.path);
    if (!where.ok) return none;
    const root = realOf(scope.path) ?? scope.path;
    const rel = path.relative(root, where.file);
    // Not code we cover, someone else's or generated: nothing to look at, and no error. (Config-like files are refused by fileInScope above.)
    if (skipFile(rel)) return none;
    const data = readFileInside(root, rel, FILE_MAX_BYTES);
    if (!data) return none;
    const { hits, seen } = scanReport(rel, data.toString('utf8'));
    laneStore(ctx).pattern(scope.path, hits.length > 0);
    const rows = hits.slice(0, MAX_HITS).map((h) => ({
      source: SOURCE, project: scope.project, level: 'warning', message: `${h.rule.title}. ${h.rule.why}`,
      file: where.file, line: h.line, sample: `${h.rule.title} (pattern check, rule ${h.rule.id})`,
    }));
    const r = recordCapped(ctx, scope.project, rows);
    // Rows of this file the scan no longer finds (same words, same line) are fixed, but only where the scan really looked: it stops
    // early at its caps, and a line it never reached for that rule may still be risky.
    const still = new Set(hits.map((h) => `${h.line}|${h.rule.title}. ${h.rule.why}`));
    const inbox = errorInbox(ctx);
    const old = ctx.db.prepare("SELECT id, line, message, samples FROM errors WHERE source = ? AND status = 'open' AND project = ? AND file = ? AND samples LIKE '%(pattern check, rule %'").all(SOURCE, scope.project, where.file) as Array<{ id: number; line: number | null; message: string; samples: string }>;
    let fixed = 0;
    for (const o of old) {
      const rule = /\(pattern check, rule ([\w-]+)\)/.exec(o.samples)?.[1] ?? '';
      if (!still.has(`${o.line}|${o.message}`) && seen(rule, o.line ?? 0) && inbox.setStatus(o.id, 'fixed')) fixed++;
    }
    return { events: ctx.events.count(), ok: true, hits: r.recorded, looked: true, fixed, ...(r.notRecorded ? { notRecorded: r.notRecorded, text: `${r.notRecorded} more not recorded: this project already has ${MAX_OPEN} open security rows.` } : {}) };
  });

  /** Claude's own findings from /security-review. All checked first; one bad entry records none. */
  app.post('/api/mod/security-lane/finding', async (req) => {
    const b = bodyOf(req);
    const scope = scopeOf(ctx, sessionIdOf(b));
    const now = Date.now();
    const recent = (calls.get(scope.sessionId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= FINDING_CALLS_PER_MIN) throw httpError(429, `At most ${FINDING_CALLS_PER_MIN} calls a minute; nothing was recorded. Put the findings together in fewer calls and try again in a minute.`);
    recent.push(now);
    calls.set(scope.sessionId, recent);
    if (calls.size > 500) for (const [k, v] of calls) if (!v.some((t) => now - t < 60_000)) calls.delete(k);
    const list = b.findings === undefined || b.findings === null ? [] : b.findings;
    if (!Array.isArray(list)) throw httpError(400, 'findings must be a list; nothing was recorded.');
    if (list.length > MAX_FINDINGS) throw httpError(400, `At most ${MAX_FINDINGS} findings in one call; nothing was recorded. Send the rest in a second call.`);
    if (b.reviewed !== undefined && b.reviewed !== null && typeof b.reviewed !== 'boolean') throw httpError(400, 'reviewed must be true or false; nothing was recorded.');
    const done = list.map((raw, i) => cleanFinding(scope, raw, i));
    const rows = done.map((f) => ({
      source: SOURCE, project: scope.project, level: f.level, message: f.title, file: f.file ?? undefined, line: f.line ?? undefined,
      sample: 'Recorded from a /security-review run',
    }));
    const r = recordCapped(ctx, scope.project, rows);
    // A review sends its findings over several calls (at most MAX_FINDINGS each, then a last call with reviewed): the last check's count
    // is all of them, added up until the call that marks it finished.
    if (b.reviewed === true) laneStore(ctx).review(scope.path, r.recorded);
    else laneStore(ctx).found(scope.path, r.recorded);
    const text = `Recorded ${r.recorded === 1 ? '1 finding' : `${r.recorded} findings`} in the Error inbox under Security.${r.notRecorded ? ` ${r.notRecorded} more not recorded: this project already has ${MAX_OPEN} open security rows, so ask the owner to fix or ignore some first.` : ''}${b.reviewed === true ? ' The check is marked as finished.' : ' Call this once more with reviewed set to true when the review is finished.'}`;
    return { events: ctx.events.count(), ok: true, text, recorded: r.recorded, notRecorded: r.notRecorded };
  });

  const person = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (!no) return true;
    await reply.code(403).send({ error: `Only the owner can start a security check, from the Error inbox. ${no}` });
    return false;
  };

  app.get('/api/security-lane/status', async (req) => {
    const q = (req.query && typeof req.query === 'object' ? req.query : {}) as Record<string, unknown>;
    const project = waitingOnYou(ctx).resolveProject(q.project);
    const s = laneStore(ctx).get(project.path);
    // Counted exactly as the cap counts (recordCapped), rows without a file included, so "the list is full" shows once findings stop being recorded.
    const open = openCount(ctx, project.name);
    return { project: project.path, name: project.name, git: isGitRepo(project.path), reviewAt: s.reviewAt ?? null, reviewCount: s.reviewCount ?? null, patternAt: s.patternAt ?? null, patternHitAt: s.patternHitAt ?? null, open, cap: MAX_OPEN };
  });

  app.post('/api/security-lane/check', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const b = bodyOf(req);
    const project = waitingOnYou(ctx).resolveProject(b.project);
    if (!isGitRepo(project.path)) throw httpError(409, "This project isn't a git repository, so there are no branch changes for /security-review to look at. Run `git init` and commit first.");
    const v = typeof b.sessionId === 'string' ? ctx.sessions.get(b.sessionId.slice(0, 64)) : undefined;
    if (!v) throw httpError(404, "CodeWorks doesn't know that session. Pick a session that is running in this project.");
    if (callerRefusal(v)) throw httpError(409, 'That session is not running on this server now, so it can\'t be asked to run the check.');
    const launch = launchFolder(v);
    const folder = launch ? projectFolderOf(launch, scanRootsOf(ctx.settings.get())) : null;
    const same = folder ? realOf(folder.path) === project.path : false;
    if (!same) throw httpError(409, "That session isn't working in this project, so the check would look at the wrong code. Pick a session started in this project.");
    const off = handsOffOf(v, v.id, slugOf(v.cwd), { nameOf: (id) => ctx.sessions.nameOf(id) });
    if (off) throw httpError(409, 'That session is a desk or one of CodeWorks\' own test sessions, which are never sent anything from here.');
    if (handoffHold(v.handoff, Date.now()) === 'continued') throw httpError(409, 'That session handed off: its work carries on in a new session, so ask that one.');
    if (v.status === 'failed' && !turnFailed(upNext(ctx).turnOf(v.id))) throw httpError(409, "That session's Claude has stopped, so it can't be told anything. Resume it first.");
    const u = upNext(ctx);
    const waiting = (u.list(v).list ?? []).find((j) => j.status !== 'sent' && j.text.includes(CHECK_START));
    // One that did not send (a restart while typing it, a handoff carry-over) holds Up next until the owner presses Try again there.
    if (waiting) return { already: true, job: waiting.id, ...(waiting.status === 'failed' ? { failed: true } : {}) };
    const job = u.add(v, { text: checkRequest(project.name) });
    return { already: false, job: job.id };
  });
}
