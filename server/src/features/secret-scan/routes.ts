import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import type { ErrorRecord } from '../../lib/errorParse.js';
import { hasSandbox } from '../../lib/commandRunner.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { errorInbox } from '../../services/errorInbox.js';
import { typeable } from '../../services/submit.js';
import { waitingOnYou } from '../../services/waitingOnYou.js';
import { scopeOf } from '../../routes/modErrors.js';
import { callerRefusal, launchFolder } from '../../services/bridgeCaller.js';
import { ownCopyAt } from '../own-copies/record.js';
import { projectFolderOf } from '../../services/sessions.js';
import { scanRootsOf } from '../../services/projects.js';
import { SOURCE, recordCapped } from '../security-lane/routes.js';
import { aliasValue, diffFor, trackedFiles, type GitPaths, type Runner } from './git.js';
import { MAX_DIFF_CHARS, UNREADABLE_NAME, scanDiff, trackedKeyFileList, type Finding } from './scan.js';
import { secretStore, type Recent } from './store.js';

/**
 * Secret scan routes.
 *
 * POST /api/mod/secret-scan/check     the bridge, before a `git commit` or `git push` it read: { sessionId, actions: [{ action, all }] }
 *                                     → { action: 'go' | 'deny', text }. Reads what would go out (git diff, in the sandbox), finds what
 *                                     looks like a real secret and refuses the command; the answer never holds a value.
 * GET  /api/secret-scan/status        { project } → what was blocked lately (rule, file, line, fingerprint) and what the owner allowed.
 * GET  /api/secret-scan/tracked       { project } → key files git already tracks (by name): the first 20 and the total.
 * POST /api/secret-scan/allow         person-only: { project, fingerprint, typed } → allows that one finding (typed must equal it).
 * POST /api/secret-scan/unallow       person-only: { project, fingerprint }.
 *
 * Findings are Error inbox rows under `security` (the Security lane's source; its caps and gates), with our sentence, the file and
 * the line, never the value; a later pass of the same kind of action marks them fixed. The allow list lives in CodeWorks' own
 * database, so a session can't edit a file to allow itself.
 */
export const DEADLINE_MS = 25_000;
export const MAX_ACTIONS = 8;
export const SAMPLE = '(secret scan, ';
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
const oneLine = (s: string, n: number) => { const t = typeable(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

let runner: Runner | undefined;
/** Tests give the git runner (nothing in them needs a sandbox). */
export function setRunnerForTests(r: Runner | undefined): void { runner = r; }

/** What a refusal tells Claude: the rule, the file, the line and the fingerprint of each finding, never a value. */
export function denyText(action: 'commit' | 'push', found: Finding[]): string {
  const lines = found.slice(0, 20).map((f) => `- ${f.title} in "${oneLine(f.file, 200)}", line ${f.line} (fingerprint ${f.fingerprint})`);
  return [
    `CodeWorks › Secret scan stopped this git ${action}: what is about to go out holds what looks like a real secret (${found.length === 1 ? '1 finding' : `${found.length} findings`}). The values are not shown here, and must not be written into your reply, a file or a command.`,
    ...lines,
    ...(found.length > 20 ? [`… and ${found.length - 20} more.`] : []),
    action === 'commit'
      ? 'Move each value into a file the project ignores (for example an .env listed in .gitignore) or into the server\'s settings, read it from there, take it out of the staged changes (edit the file and git restore --staged it, or git rm --cached a key file), and commit again.'
      : 'The commits not yet pushed hold it, so it would be public once pushed. Take it out of the code, and rewrite those commits so it is gone from them too (the owner decides how; do not push), or ask the owner.',
    'If a finding is not a real secret (a test value), only the owner can allow it: the Error inbox\'s Secret scan button lists each finding, and they type its fingerprint to allow exactly that one. Do not try to get round this check.',
  ].join('\n');
}

/**
 * The real folder a git command runs in: `dir` (empty: the session's folder `base`; relative: from `base`), which must be inside the
 * project's real path `root`. A string starting with "!" says why it is not (the command is refused).
 */
export function rootedIn(root: string, base: string, dir: string): string {
  const real = (p: string): string | null => { try { return fs.realpathSync(p); } catch { return null; } };
  const r = real(root) ?? root;
  const want = real(path.resolve(base, dir || '.'));
  if (!want) return '!that folder does not exist';
  if (want !== r && !want.startsWith(r + path.sep)) return "!it is not inside this project, so CodeWorks can't read it";
  return want;
}

/** The absolute path of a file (which need not exist) the command names, which must sit in a folder inside the project; "!why" otherwise. */
export function rootedFile(root: string, base: string, file: string): string {
  const dir = rootedIn(root, base, path.dirname(file));
  if (dir.startsWith('!')) return dir;
  return path.join(dir, path.basename(file));
}

/** Where a check reads: the folder (the project, or an own copy), the project's name and real path (rows, allow list and gates are the project's), and extra read-only binds. */
interface Scope { path: string; project: string; key: string; bind: string[] }

/**
 * The scope of a session working in an own copy of a project (features/own-copies): the copy's folder is where git is read, with the
 * project's own .git bound read-only (the copy's .git file and its common folder point into it). The copy must be one CodeWorks
 * recorded, still a checkout of its project (resolveProjectDir checks that). Null: the
 * session is not in an own copy. `deny`: it is, but cannot be read, so the command is refused rather than let through.
 */
export function copyScope(ctx: Ctx, sessionId: string): Scope | { deny: string } | null {
  const v = sessionId ? ctx.sessions.get(sessionId) : undefined;
  if (!v || callerRefusal(v)) return null;
  const launch = launchFolder(v);
  const copy = launch ? ownCopyAt(launch) : null;
  if (!copy) return null;
  const project = projectFolderOf(copy.project, scanRootsOf(ctx.settings.get()));
  let projectReal: string;
  try { projectReal = fs.realpathSync(copy.project); } catch { return null; }
  if (!project || project.path !== projectReal) return null;
  const refuse = (why: string): { deny: string } => ({ deny: `CodeWorks › Secret scan could not read what this git command would send out: this own copy ${why}. It was not run. Tell the owner (they can turn the Secret scan off in Settings).` });
  try { ctx.sessions.resolveProjectDir(copy.path); } catch (e) { return refuse(`is not usable (${(e as Error).message.replace(/\s+/g, ' ').slice(0, 120)})`); }
  let copyReal: string;
  try { copyReal = fs.realpathSync(copy.path); } catch { return refuse('is gone'); }
  const gitDir = path.join(projectReal, '.git');
  try { if (!fs.lstatSync(gitDir).isDirectory()) return refuse("has a project whose .git is not a plain folder"); } catch { return refuse("has a project without a .git folder"); }
  return { path: copyReal, project: project.name, key: projectReal, bind: [gitDir] };
}

export default async function secretScanRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const store = () => secretStore(ctx);

  app.post('/api/mod/secret-scan/check', { bodyLimit: 16 * 1024 }, async (req) => {
    const b = bodyOf(req);
    const sessionId = typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '';
    let scope: Scope;
    try {
      const s0 = scopeOf(ctx, sessionId);
      scope = { path: s0.path, project: s0.project, key: s0.path, bind: [] };
    } catch (e) {
      // Not in a project: maybe in an own copy of one (a git worktree CodeWorks made outside the project, in its copies folder), which is
      // scanned in its own folder with the project's .git bound read-only. Otherwise there is no project to scan, so the command goes.
      if (!(e as { statusCode?: number }).statusCode) throw e;
      const c = copyScope(ctx, sessionId);
      if (c === null) { app.log.debug({ err: (e as Error).message }, 'secret scan: no project for this session'); return { action: 'go', note: 'not a project session' }; }
      if ('deny' in c) return { action: 'deny', text: c.deny };
      scope = c;
    }
    // A project CodeWorks keeps out of its lists (locked, skipped): nothing is read there.
    const barred = lockedWhy(scope.key) ?? skippedWhy(scope.key);
    if (barred) return { action: 'go', note: `not scanned: ${barred}` };
    const all = Array.isArray(b.actions) ? (b.actions as unknown[]) : [];
    const base = typeof b.cwd === 'string' && b.cwd.length <= 4096 && !b.cwd.includes('\0') && path.isAbsolute(b.cwd) ? b.cwd : scope.path;
    // Fail shut on what can't be read exactly: more actions than are read, a marker the bridge sends for a command it could not read, an
    // action of a kind not known here, or a folder or file value that is not a plain short text (never read as "the session's folder").
    const unread = (why: string) => ({ action: 'deny', text: `CodeWorks › Secret scan could not read this git command exactly (${why}), so it was not run. Write it as plain git commands (one git commit or git push each, without wrapping them in a script), or tell the owner (they can turn the Secret scan off in Settings).` });
    if (all.length > MAX_ACTIONS) return unread(`it runs more than ${MAX_ACTIONS} git commits, pushes or aliases`);
    const FIELDS = ['dir', 'index', 'name', 'gitDir', 'workTree', 'commonDir'] as const;
    const LABEL = { dir: 'folder', index: 'GIT_INDEX_FILE', name: 'git command name', gitDir: 'git folder', workTree: 'work tree', commonDir: 'common git folder' } as const;
    for (const a of all) {
      const o = (a && typeof a === 'object' && !Array.isArray(a) ? a : {}) as Record<string, unknown>;
      if (o.action === 'unreadable') return unread(typeof o.why === 'string' ? oneLine(o.why, 160) : 'the bridge could not follow it');
      if (o.action !== 'commit' && o.action !== 'push' && o.action !== 'alias') return unread('an action of a kind CodeWorks does not know');
      for (const f of FIELDS) if (o[f] !== undefined && (typeof o[f] !== 'string' || (o[f] as string).length > 4096 || (o[f] as string).includes('\0'))) return unread(`its ${LABEL[f]} can't be read`);
    }
    const wanted = all;
    const textOf = (v: unknown, n = 4096): string => (typeof v === 'string' && v.length <= n && !v.includes('\0') ? v : '');
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), DEADLINE_MS);
    try {
      const allowed = store().allowedSet(scope.key);
      const key = store().key();
      const out: string[] = [];
      // What to read: each commit or push the bridge read, with the folder it runs in, whether it stages first, a GIT_INDEX_FILE, and the
      // git folder, work tree and common folder it names (--git-dir, --work-tree, GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR).
      interface Item { action: 'commit' | 'push'; dir: string; index: string; stages: boolean; gitDir: string; workTree: string; commonDir: string }
      const items = new Map<string, Item>();
      const put = (i: Item): void => { const k = `${i.action}\0${i.dir}\0${i.index}\0${i.gitDir}\0${i.workTree}\0${i.commonDir}`; const old = items.get(k); items.set(k, old ? { ...old, stages: old.stages || i.stages } : i); };
      const namedOf = (o: Record<string, unknown>) => ({ gitDir: textOf(o.gitDir), workTree: textOf(o.workTree), commonDir: textOf(o.commonDir) });
      for (const a of wanted) {
        const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        const stages = o.stages !== false;
        const dir = textOf(o.dir);
        if (o.action === 'commit' || o.action === 'push') put({ action: o.action, dir, index: textOf(o.index), stages, ...namedOf(o) });
        else if (o.action === 'alias') {
          // A git command CodeWorks doesn't know by name: if it is an alias for a shell command, a commit or a push, or the alias is not found (a
          // command git doesn't ship, a typo, a config that can't be read), it is scanned as both a commit and a push.
          const v = await aliasValue(scope.path, rootedIn(scope.path, base, dir).replace(/^!.*$/, scope.path), textOf(o.name, 200), runner, ac.signal, scope.bind);
          if (v === null || v === '' || v.startsWith('!') || /\b(commit|push)\b/.test(v)) { put({ action: 'commit', dir, index: textOf(o.index), stages: true, ...namedOf(o) }); put({ action: 'push', dir, index: textOf(o.index), stages: false, ...namedOf(o) }); }
        }
      }
      // The session's own folder is always read too, whatever folder a `cd` or `-C` seemed to name: a `cd` in a subshell does not last.
      for (const i of [...items.values()]) if (i.dir || i.gitDir || i.workTree || i.commonDir) put({ action: i.action, dir: '', index: '', stages: i.stages, gitDir: '', workTree: '', commonDir: '' });
      if (!items.size) return { action: 'go' };
      const marks = new Map<string, Set<string>>();
      /** The repositories (their top folders) each kind of action read in this pass: only their rows can be called fixed. */
      const tops = new Map<string, Set<string>>();
      const refuse = (act: string, why: string) => `CodeWorks › Secret scan could not read what this git ${act} would send out: ${why}. It was not run. Run it from inside the project, or tell the owner (they can turn the Secret scan off in Settings).`;
      for (const it of items.values()) {
        const act = it.action;
        // Where the command runs git: the session's folder, or the folder a leading `cd`, `-C` or GIT_DIR named. It must be inside the project
        // (its own copies are, under .worktrees); anything else can't be read here, and the command is refused rather than let through.
        const target = rootedIn(scope.path, base, it.dir);
        if (target.startsWith('!')) { out.push(refuse(act, target.slice(1))); continue; }
        let index: string | undefined;
        if (it.index) {
          const where = rootedFile(scope.path, base, it.index);
          if (where.startsWith('!')) { out.push(refuse(act, `its GIT_INDEX_FILE ${where.slice(1)}`)); continue; }
          index = where;
        }
        // A git folder, work tree or common folder the command names: each must exist inside the project; git then says which repository it is.
        const named: GitPaths = {};
        let namedBad = '';
        for (const [k, v] of [['gitDir', it.gitDir], ['workTree', it.workTree], ['commonDir', it.commonDir]] as const) {
          if (!v) continue;
          const w = rootedIn(scope.path, base, v);
          if (w.startsWith('!')) { namedBad = `the ${k === 'gitDir' ? 'git folder' : k === 'workTree' ? 'work tree' : 'common git folder'} it names: ${w.slice(1)}`; break; }
          named[k] = w;
        }
        if (namedBad) { out.push(refuse(act, namedBad)); continue; }
        const dd = await diffFor(scope.path, target, act, runner, ac.signal, { stages: it.stages, index, bind: scope.bind, named });
        if (dd.kind === 'none') continue;
        if (dd.kind === 'failed') { out.push(`CodeWorks › Secret scan could not read what this git ${act} would send out (${dd.why}), so it did not let it go. Try again; if it keeps failing, tell the owner (they can turn the Secret scan off in Settings).`); continue; }
        const r = scanDiff(dd.text, key, allowed);
        if (r.unparsed) { out.push(`CodeWorks › Secret scan could not read all of what this git ${act} would send out (git wrote ${r.unparsed === 1 ? 'a file header' : 'file headers'} it could not read), so it did not let it go. Try again; if it keeps failing, tell the owner (they can turn the Secret scan off in Settings).`); continue; }
        if (r.cut) { out.push(`CodeWorks › Secret scan could not read all of what this git ${act} would send out (it is over ${Math.round(MAX_DIFF_CHARS / 1048576)} MB together), so it did not let it go. Commit or push fewer files at a time.`); continue; }
        const mark = `${SAMPLE}${act},`;
        const still = marks.get(mark) ?? new Set<string>();
        marks.set(mark, still);
        tops.set(mark, (tops.get(mark) ?? new Set<string>()).add(dd.top ?? scope.path));
        for (const f of r.findings) still.add(f.fingerprint);
        if (!r.findings.length) continue;
        const now = Date.now();
        store().noteBlocked(scope.key, r.findings.map((f): Recent => ({ fingerprint: f.fingerprint, rule: f.rule, title: f.title, file: f.file, line: f.line, action: act, at: now })));
        // The diff's names are relative to the repository git read (a nested repository or a linked worktree below the project is its
        // own top), so the row's file is built from that folder; a path that would land outside the scanned folder is left off.
        const fileOf = (name: string): string | undefined => {
          if (name.startsWith('/') || name === UNREADABLE_NAME) return undefined;
          const abs = path.join(dd.top ?? scope.path, name);
          return abs === scope.path || abs.startsWith(scope.path + path.sep) ? abs : undefined;
        };
        const rows: ErrorRecord[] = r.findings.map((f) => ({
          source: SOURCE, project: scope.project, level: 'error',
          message: `A git ${act} was stopped: ${f.title} was about to go out. The value is not shown here; move it into an ignored file. If it is not a real secret, the owner can allow it from the Secret scan button.`,
          file: fileOf(f.file), line: f.file === UNREADABLE_NAME ? undefined : f.line, sample: `${mark} rule ${f.rule}, fingerprint ${f.fingerprint})`,
        }));
        recordCapped(ctx, scope.project, rows);
        out.push(denyText(act, r.findings));
      }
      // Rows a clean pass no longer holds are fixed (only when the whole command was read).
      if (!out.length) for (const [mark, still] of marks) resolveRows(ctx, scope.project, mark, still, tops.get(mark) ?? new Set());
      return out.length ? { action: 'deny', text: out.join('\n\n') } : { action: 'go' };
    } finally { clearTimeout(timer); }
  });

  const person = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (!no) return true;
    await reply.code(403).send({ error: `Only the owner can allow a finding, from the Error inbox. ${no}` });
    return false;
  };
  const projectOf = (dir: unknown) => {
    const p = waitingOnYou(ctx).resolveProject(dir);
    const why = lockedWhy(p.path) ?? skippedWhy(p.path);
    if (why) throw httpError(403, `CodeWorks doesn't scan this folder: ${why}.`);
    return p;
  };
  const queryOf = (req: FastifyRequest) => (req.query && typeof req.query === 'object' ? req.query : {}) as Record<string, unknown>;

  app.get('/api/secret-scan/status', async (req) => {
    const p = projectOf(queryOf(req).project);
    const s = store().get(p.path);
    return { project: p.path, sandbox: hasSandbox(), recent: s.recent.slice().reverse(), allowed: s.allowed.slice().reverse() };
  });

  app.get('/api/secret-scan/tracked', async (req) => {
    const p = projectOf(queryOf(req).project);
    const files = await trackedFiles(p.path, runner);
    return { project: p.path, readable: files !== null, ...(files ? trackedKeyFileList(files) : { files: [], total: 0 }) };
  });

  app.post('/api/secret-scan/allow', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const b = bodyOf(req);
    const p = projectOf(b.project);
    const fp = typeof b.fingerprint === 'string' ? b.fingerprint : '';
    const found = store().get(p.path).recent.find((r) => r.fingerprint === fp);
    if (!found) throw httpError(404, 'That finding is not in the list of what was blocked lately (it may be old, or already allowed).');
    // Typed, tied to the exact finding: the owner types its fingerprint, as the window shows it.
    if (typeof b.typed !== 'string' || b.typed.trim() !== fp) throw httpError(400, `Type the finding's fingerprint exactly (${fp}) to allow it.`);
    store().allow(p.path, { fingerprint: fp, rule: found.rule, file: found.file, at: Date.now() });
    // A row can hold several findings (same rule, file and line): it is ignored only once every finding it holds is allowed.
    const ok = store().allowedSet(p.path);
    const hit = ctx.db.prepare("SELECT id, samples FROM errors WHERE source = ? AND project = ? AND status = 'open' AND samples LIKE ?").all(SOURCE, p.name, `%fingerprint ${fp})%`) as Array<{ id: number; samples: string }>;
    for (const r of hit) {
      if (fingerprintsIn(r.samples).every((x) => ok.has(x))) ctx.db.prepare("UPDATE errors SET status = 'ignored', status_at = ?, came_back = 0 WHERE id = ?").run(Date.now(), r.id);
    }
    ctx.bus.broadcast({ t: 'errors' });
    return { ok: true, allowed: store().get(p.path).allowed };
  });

  app.post('/api/secret-scan/unallow', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const b = bodyOf(req);
    const p = projectOf(b.project);
    const fp = typeof b.fingerprint === 'string' ? b.fingerprint : '';
    if (!store().unallow(p.path, fp)) throw httpError(404, 'That fingerprint is not on the allow list.');
    return { ok: true, allowed: store().get(p.path).allowed };
  });
}

/** The top folder of the repository a file belongs to: the nearest folder above it holding a .git (null: none). */
function repoTopOf(file: string): string | null {
  for (let d = path.dirname(file); ; d = path.dirname(d)) {
    try { fs.lstatSync(path.join(d, '.git')); return d; } catch { /* not here */ }
    if (path.dirname(d) === d) return null;
  }
}

/**
 * Open secret-scan rows of this kind of action whose fingerprint is not among `still` are fixed (the action went through, or no longer
 * holds them). Only rows of a repository this pass read (`tops`): an own copy, a nested repository or a same-named project's checkout
 * files rows under the same project name, and a clean pass elsewhere says nothing about them. A row without a file, or whose repository is
 * gone (an own copy removed), can't be placed, so any clean pass of that kind fixes it, as before.
 */
function resolveRows(ctx: Ctx, project: string, mark: string, still: ReadonlySet<string>, tops: ReadonlySet<string>): void {
  const rows = ctx.db.prepare("SELECT id, samples, file FROM errors WHERE source = ? AND status = 'open' AND project = ? AND samples LIKE ?").all(SOURCE, project, `%${mark}%`) as Array<{ id: number; samples: string; file: string | null }>;
  for (const r of rows) {
    // A row can hold several findings: it is fixed only when none of them is still held.
    if (fingerprintsIn(r.samples).some((fp) => still.has(fp))) continue;
    if (r.file) { const top = repoTopOf(r.file); if (top && !tops.has(top)) continue; }
    errorInbox(ctx).setStatus(r.id, 'fixed');
  }
}

/** Every finding fingerprint a row's samples name. */
function fingerprintsIn(samples: string): string[] {
  return [...samples.matchAll(/fingerprint ([0-9a-f]{12})\)/g)].map((m) => m[1]);
}
