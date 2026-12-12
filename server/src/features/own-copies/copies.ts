import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { COPIES_DIR } from '../../config.js';
import type { KV } from '../../lib/db.js';
import { readFileInside } from '../../lib/safeFs.js';
import { EMPTY_TREE, EMPTY_TREE_ARGS, FILTER_CONFIG_ARGS, filterDrivers, hardenedGitArgs } from '../../lib/safeGit.js';
import type { SessionView } from '../../lib/state.js';
import { SAFE_GIT } from '../../services/projects.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { makePrivateDir } from '../../services/sessions.js';
import { allRecords, BRANCH_PREFIX, loadOwnCopies, NAME_RE, ownCopyAt, projectKey, recordAt, saveRecords, setCopiesRoot, type OwnCopy } from './record.js';

export { ownCopyAt, loadOwnCopies, type OwnCopy } from './record.js';

/**
 * Own-copy sessions: a session that works in its own copy of a project, a git worktree CodeWorks makes on a
 * new branch, so two sessions in one project can't overwrite each other's edits. The person's checkout is never touched by
 * making a copy.
 *
 * Where: outside every project, in CodeWorks' own copies folder (config.ts COPIES_DIR: beside the restore points at home, a
 * plain folder in the home folder in the clean edition, or CODEWORKS_COPIES_DIR), as `<that>/<16 hex of sha256 of the project's real path>/<name>`, made 0700 with no link on the
 * way. Inside the project a copy would be picked up by the project's own test runners, type checks and linters, could be
 * served by a web server, and would load the project's CLAUDE.md twice. resolveProjectDir and Sessions.folderOf accept a
 * recorded copy explicitly (record.ts), and nothing else under that folder. Branch `cw/<name>` from the commit the project
 * is on (unpushed work included).
 *
 * git is run hardened (a repository's config is shared by every checkout of it, and a session can write it): every read
 * goes through lib/safeGit.ts's prefix (no attributes from the tree, every filter's clean and process emptied, hooks off)
 * with --no-textconv; every write empties every filter (smudge, clean, process, required) and merge driver the
 * configuration names, turns signing and signature checks off (every gpg program set to `false`) and runs no hook. A project that uses Git LFS is refused (its files need
 * LFS's own program). GIT_OPTIONAL_LOCKS=0 always.
 *
 * Merge brings the branch into the project's checked-out branch (the person's press is the ask to commit); a clash is
 * undone at once. Remove takes the folder away through git only (`git worktree remove`), after the person saw exactly what
 * goes (a token of what was shown must match): uncommitted work is saved as a commit on the branch first, and the branch
 * is kept (renamed `cw-kept/<name>`) unless everything on it is already in the project's branch. Nothing here runs `rm`.
 */

export const COPIES_ROOT = path.resolve(COPIES_DIR);
/** Copies of one project at once; of them, copies a Claude session asked for (helpers' starts). */
export const MAX_COPIES = 20;
export const MAX_SESSION_COPIES = 3;
/** git's own time for one step that writes (making a copy checks out every file; a merge can be big). */
export const GIT_WRITE_MS = 120_000;
/** A file shown in the compare, at most. */
export const MAX_DIFF_FILE = 2 * 1024 * 1024;

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const within = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);
const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const isRunning = (v: SessionView) => v.status !== 'done' && v.status !== 'failed';
const heads = (branch: string) => `refs/heads/${branch}`;

function env(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  for (const k of Object.keys(e)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CEILING_DIRECTORIES|CONFIG_PARAMETERS|CONFIG_COUNT|EXTERNAL_DIFF|DIFF_OPTS|SSH|SSH_COMMAND|ASKPASS|EDITOR|SEQUENCE_EDITOR|PAGER)$/.test(k)) delete e[k];
  return e;
}
type Run = { out: string; code: number; err: string };
function raw(cwd: string, args: string[], timeout = 15_000): Promise<Run> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: env() }, (e, stdout, stderr) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0;
      resolve({ out: String(stdout ?? ''), code, err: String(stderr ?? '') });
    });
  });
}

/** Plumbing that reads no file's content (rev-parse, symbolic-ref, show-ref, config, merge-base, branch, worktree list). */
export const meta = (cwd: string, args: string[]) => raw(cwd, [...SAFE_GIT, ...args]);

/** The merge drivers a repo's config names (`merge.<d>.driver`, `.name`, `.recursive`). */
export function mergeDrivers(configOutput: string): string[] {
  const names = new Set<string>();
  for (const line of configOutput.split('\n')) {
    const m = /^merge\.(.+)\.(driver|name|recursive)$/i.exec(line.trim());
    if (m && !/[\u0000-\u001f\u007f]/.test(m[1])) names.add(m[1]);
  }
  return [...names];
}

/** A repository's hardened runners: `read` for anything that reads file contents, `write` for anything that changes it. */
export interface HardGit { read(args: string[], timeout?: number): Promise<Run>; write(args: string[], timeout?: number): Promise<Run>; filters: string[]; merges: string[] }
export async function hardGit(cwd: string): Promise<HardGit | null> {
  const tree = (await meta(cwd, EMPTY_TREE_ARGS)).out.trim();
  if (!EMPTY_TREE.test(tree)) return null;
  const filters = filterDrivers((await meta(cwd, FILTER_CONFIG_ARGS)).out);
  const merges = mergeDrivers((await meta(cwd, ['config', '--name-only', '--get-regexp', '^merge\\.'])).out);
  const noMerge = merges.flatMap((d) => ['-c', `merge.${d}.driver=`]);
  const readPrefix = [...hardenedGitArgs(tree, filters), ...filters.flatMap((d) => ['-c', `filter.${d}.smudge=`]), ...noMerge];
  const writePrefix = [...SAFE_GIT, ...filters.flatMap((d) => ['-c', `filter.${d}.smudge=`, '-c', `filter.${d}.clean=`, '-c', `filter.${d}.process=`, '-c', `filter.${d}.required=false`]), ...noMerge,
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'merge.verifySignatures=false', '-c', 'merge.autoStash=false',
    // A signature is never checked or made: none of the programs git would run for it may be one the repository names.
    '-c', 'gpg.program=false', '-c', 'gpg.ssh.program=false', '-c', 'gpg.x509.program=false'];
  return {
    filters, merges,
    read: (args, timeout) => raw(cwd, [...readPrefix, ...args], timeout),
    write: (args, timeout) => raw(cwd, [...writePrefix, ...args], timeout ?? GIT_WRITE_MS),
  };
}
async function hard(cwd: string): Promise<HardGit> {
  const g = await hardGit(cwd);
  if (!g) throw fail(400, `${cwd} isn't a git repository CodeWorks can read.`);
  return g;
}
const ok = (r: Run, what: string): string => {
  if (r.code !== 0) throw fail(400, `git ${what} failed: ${(r.err || r.out).trim().split('\n').slice(-3).join(' ').slice(0, 400)}`);
  return r.out;
};
/** What ignoreOwnFiles writes in a copy's .codeworks/.gitignore. */
const OWN_GITIGNORE = '# CodeWorks: this own copy\'s step checklist and uploads stay out of git\n*\n';

/** The copy's .codeworks folder holds only CodeWorks' own .gitignore, as ignoreOwnFiles wrote it (a restart before the record). */
function onlyOwnIgnoreFile(copy: string): boolean {
  const dir = path.join(copy, '.codeworks');
  try {
    if (!fs.lstatSync(dir).isDirectory()) return false;
    const names = fs.readdirSync(dir);
    if (names.length !== 1 || names[0] !== '.gitignore') return false;
    const f = path.join(dir, '.gitignore');
    const st = fs.lstatSync(f);
    return st.isFile() && st.size === Buffer.byteLength(OWN_GITIGNORE) && fs.readFileSync(f, 'utf8') === OWN_GITIGNORE;
  } catch { return false; }
}

/** NUL-separated porcelain status entries (the copy's own .codeworks left out). */
const statusEntries = (out: string): string[] => {
  const parts = out.split('\0');
  const list: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const l = parts[i];
    if (l.length < 4) continue;
    if (l[0] === 'R' || l[0] === 'C') i++; // a rename carries its origin as the next field
    const p = l.slice(3);
    if (p !== '.codeworks' && !p.startsWith('.codeworks/')) list.push(l);
  }
  return list.sort();
};
const commonDir = async (dir: string) => { const r = await meta(dir, ['rev-parse', '--git-common-dir']); return r.code === 0 ? realOr(path.resolve(dir, r.out.trim())) : null; };

/** What the Changes window shows of a copy. */
export interface CopyFile { path: string; status: string; from?: string }
export interface CopyState extends OwnCopy {
  exists: boolean;
  /** Commits on its branch since it started. */
  commits: number;
  /** Commits on its branch not yet in the branch the project folder has checked out (what Merge would bring). */
  toMerge: number;
  /** Files not committed in the copy. */
  uncommitted: number;
  /** Sessions running in it now (tmux names, or ids). */
  sessions: string[];
  /** Sessions running in the project itself now (a merge changes their files under them). */
  projectSessions: string[];
}
export interface Removal { folder: string; uncommitted: string[]; branch: string; keepBranch: boolean; into: string | null; ignored: string[]; ignoredCount: number; sessions: string[]; token: string }

export class OwnCopies {
  constructor(private kv: KV, private sessions: () => readonly SessionView[], private o: { root?: string; now?: () => number } = {}) {
    loadOwnCopies(kv);
    setCopiesRoot(this.root);
  }
  /**
   * Copies a Claude session asked for whose session start is still under way (make() until the start route calls started()):
   * no session lists them yet, so tidy() must not take them back as empty.
   */
  private starting = new Set<string>();
  /** The session start for this copy is over (it runs, or it failed and the route takes the copy back itself). */
  started(copyPath: string): void { this.starting.delete(copyPath); }
  /** Copies being made now (git has made the folder, the record isn't written yet): tidy leaves these alone. */
  private making = new Set<string>();
  private get root() { return path.resolve(this.o.root ?? COPIES_ROOT); }
  private now() { return (this.o.now ?? Date.now)(); }
  private put(c: OwnCopy) { saveRecords(this.kv, { ...Object.fromEntries(allRecords().map((x) => [x.path, x])), [c.path]: c }); }
  private drop(p: string) { saveRecords(this.kv, Object.fromEntries(allRecords().filter((x) => x.path !== p).map((x) => [x.path, x]))); }

  all(): OwnCopy[] { return allRecords(); }
  ofProject(project: string): OwnCopy[] { return this.all().filter((c) => c.project === project).sort((a, b) => b.at - a.at); }

  /** The recorded copy at this exact path, or a 404. Trust nothing on disk from this alone: see verified. */
  get(copyPath: unknown): OwnCopy {
    if (typeof copyPath !== 'string' || !path.isAbsolute(copyPath)) throw fail(400, 'copy must be the full path of an own copy');
    const c = recordAt(path.resolve(copyPath));
    if (!c) throw fail(404, "That isn't an own copy CodeWorks made.");
    return c;
  }

  /**
   * The recorded copy, checked on disk: its folder is a real folder (not a link), its real path is the recorded one, and it
   * is a checkout of the project's own repository. A folder that is gone passes as gone (exists false) when `gone` is
   * allowed (Remove and the list), else 404; anything else is 409, nothing touched.
   */
  async verified(copyPath: unknown, o: { gone?: boolean } = {}): Promise<OwnCopy & { exists: boolean }> {
    const c = this.get(copyPath);
    let st: fs.Stats;
    try { st = fs.lstatSync(c.path); } catch {
      if (o.gone) return { ...c, exists: false };
      throw fail(404, "The copy's folder is gone.");
    }
    if (st.isSymbolicLink() || !st.isDirectory() || realOr(c.path) !== c.path) throw fail(409, "The copy's folder isn't the one CodeWorks made (a link, or something else, is in its place). Nothing was done.");
    const [mine, theirs] = await Promise.all([commonDir(c.path), commonDir(c.project)]);
    if (!mine || mine !== theirs) throw fail(409, "The copy's folder is no longer a checkout of the project's repository. Nothing was done.");
    return { ...c, exists: true };
  }

  /** Why this project can't have an own copy (null: it can). `project` is the project folder's real path. */
  async copyProblem(project: string, o: { bySession?: boolean } = {}): Promise<string | null> {
    if (ownCopyAt(project)) return 'This folder is an own copy already: start the session in the project itself to make another.';
    const top = await meta(project, ['rev-parse', '--show-toplevel']);
    if (top.code !== 0) return 'An own copy needs the project to be a git repository (it is a git worktree). This folder isn\'t one.';
    if (realOr(top.out.trim()) !== project) return 'An own copy needs the project folder to be the top of its git repository; this one sits inside a bigger repository.';
    const dirs = await meta(project, ['rev-parse', '--git-dir', '--git-common-dir']);
    const [gd, cd] = dirs.out.trim().split('\n').map((x) => realOr(path.resolve(project, x)));
    if (dirs.code !== 0 || gd !== cd) return 'This folder is itself a git worktree: start the session in the main checkout to make an own copy.';
    if ((await meta(project, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).code !== 0) return 'An own copy starts from a commit, and this repository has none yet. Make a first commit, then try again.';
    const g = await hardGit(project);
    if (!g) return "CodeWorks can't read this repository.";
    if (g.filters.includes('lfs') && (await g.read(['grep', '--no-textconv', '-q', '-e', 'filter=lfs', 'HEAD', '--', '.gitattributes'])).code === 0) {
      return 'This project keeps files with Git LFS, whose own program would have to run to make a copy; CodeWorks runs no program a repository names, so it makes no copy of it.';
    }
    const mine = this.ofProject(project);
    if (mine.length >= MAX_COPIES) return `This project has ${MAX_COPIES} own copies already. Merge or remove some first.`;
    if (o.bySession && mine.filter((c) => c.by === 'session').length >= MAX_SESSION_COPIES) return `Claude sessions have made ${MAX_SESSION_COPIES} own copies of this project already; merge or remove some from the Changes window's Own copy tab first.`;
    return null;
  }

  private async freeName(project: string, holder: string, want?: string): Promise<string> {
    const taken = async (n: string) => fs.existsSync(path.join(holder, n)) || (await meta(project, ['show-ref', '--verify', '-q', heads(`${BRANCH_PREFIX}${n}`)])).code === 0
      || (await meta(project, ['show-ref', '--verify', '-q', heads(`cw-kept/${n}`)])).code === 0;
    if (want !== undefined) {
      if (!NAME_RE.test(want)) throw fail(400, 'A copy\'s name takes small letters, digits and "-" (up to 40), starting with a letter or digit.');
      if (await taken(want)) throw fail(409, `There is already a copy or branch called ${want}.`);
      return want;
    }
    for (let i = 1; i < 1000; i++) if (!(await taken(`copy-${i}`))) return `copy-${i}`;
    throw fail(409, 'No free copy name left.');
  }

  /** Makes a copy of the project (its real path) on a new branch from the commit it is on now. */
  async make(project: string, o: { name?: string; bySession?: boolean } = {}): Promise<OwnCopy> {
    await this.tidy(project);
    const why = await this.copyProblem(project, { bySession: o.bySession });
    if (why) throw fail(400, why);
    // CodeWorks' own folder: 0700 with no link anywhere on the way (made, or checked if it is there).
    const holder = makePrivateDir(path.join(this.root, projectKey(project)));
    const name = await this.freeName(project, holder, o.name);
    const g = await hard(project);
    const base = ok(await meta(project, ['rev-parse', 'HEAD^{commit}']), 'rev-parse').trim();
    const fromRef = await meta(project, ['symbolic-ref', '-q', '--short', 'HEAD']);
    const dest = path.join(holder, name);
    const branch = `${BRANCH_PREFIX}${name}`;
    this.making.add(dest);
    try { return await this.makeAt(project, g, { name, dest, branch, base, from: fromRef.code === 0 ? fromRef.out.trim() || null : null, bySession: o.bySession }); } finally { this.making.delete(dest); }
  }

  private async makeAt(project: string, g: HardGit, o: { name: string; dest: string; branch: string; base: string; from: string | null; bySession?: boolean }): Promise<OwnCopy> {
    const { name, dest, branch, base } = o;
    const holder = path.dirname(dest);
    ok(await g.write(['worktree', 'add', '-b', branch, '--', dest, base]), 'worktree add');
    const takeBack = async () => {
      await g.write(['worktree', 'remove', '--force', '--', dest]);
      await meta(project, ['worktree', 'prune']);
      await meta(project, ['branch', '-D', '--', branch]);
    };
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(dest); } catch { /* checked below */ }
    if (!st || st.isSymbolicLink() || !st.isDirectory() || realOr(dest) !== dest || realOr(holder) !== holder) {
      await takeBack();
      throw fail(400, 'The copy ended up somewhere other than CodeWorks asked (a link on the way), so it was taken back.');
    }
    this.ignoreOwnFiles(dest);
    const c: OwnCopy = { name, path: dest, project, branch, base, from: o.from, at: this.now(), ...(o.bySession ? { by: 'session' as const } : {}) };
    if (o.bySession) this.starting.add(c.path); // before put(): another make()'s tidy() never sees it unmarked
    this.put(c);
    return c;
  }

  /**
   * The copy's session keeps its step checklist in the copy's .codeworks folder (Claude may write there without asking);
   * a .gitignore of `*` in it keeps that folder out of the copy's commits, so a merge never brings it into the project.
   * Left alone when the project already has a .codeworks folder of its own in git.
   */
  private ignoreOwnFiles(copy: string) {
    const dir = path.join(copy, '.codeworks');
    try {
      if (fs.existsSync(dir)) return;
      fs.mkdirSync(dir, { mode: 0o755 });
      const fd = fs.openSync(path.join(dir, '.gitignore'), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
      try { fs.writeSync(fd, OWN_GITIGNORE); } finally { fs.closeSync(fd); }
    } catch { /* the checklist then shows as a new file; nothing else changes */ }
  }

  /** Sessions running in the copy now. */
  sessionsIn(c: OwnCopy): SessionView[] { return this.sessionsAt(c.path); }
  /** Sessions running in this folder or inside it, by the folder alone (a copy CodeWorks no longer records too). */
  sessionsAt(dir: string): SessionView[] {
    return this.sessions().filter((v) => !v.host && isRunning(v) && [v.cwd, v.ownCopy?.path].some((d) => !!d && within(path.resolve(d), dir)));
  }
  /** Sessions running in the project itself (not in one of its copies). */
  sessionsInProject(project: string): SessionView[] {
    return this.sessions().filter((v) => !v.host && isRunning(v) && !v.ownCopy && !!v.cwd && within(path.resolve(v.cwd), project) && !ownCopyAt(v.cwd));
  }

  private async uncommittedList(c: OwnCopy): Promise<string[]> {
    const g = await hard(c.path);
    // A status that failed or timed out prints nothing: read as "nothing uncommitted" it would let Remove force work away.
    return statusEntries(ok(await g.read(['status', '--porcelain=v1', '-z', '--untracked-files=all']), 'status'));
  }

  async state(c: OwnCopy & { exists?: boolean }): Promise<CopyState> {
    const exists = c.exists ?? fs.existsSync(c.path);
    let commits = 0, uncommitted = 0, toMerge = 0;
    if (exists) {
      const g = await hard(c.path);
      // Failed reads throw (the tidy-up then leaves the copy alone), never count as 0.
      commits = Number(ok(await g.read(['rev-list', '--count', `${c.base}..HEAD`]), 'rev-list').trim()) || 0;
      uncommitted = (await this.uncommittedList(c)).length;
      // What Merge would bring: the branch's commits not yet in the branch the project has checked out.
      const left = await meta(c.project, ['rev-list', '--count', `HEAD..${heads(c.branch)}`]);
      toMerge = left.code === 0 ? Number(left.out.trim()) || 0 : commits;
    }
    const { exists: _e, ...rec } = c as OwnCopy & { exists?: boolean };
    return { ...rec, exists, commits, toMerge, uncommitted, sessions: this.sessionsIn(c).map((v) => v.tmux ?? v.id), projectSessions: this.sessionsInProject(c.project).map((v) => v.tmux ?? v.id) };
  }

  /** The copy's files against where it started (its commits and what isn't committed yet), as git names them. */
  async compare(c: OwnCopy): Promise<CopyFile[]> {
    const g = await hard(c.path);
    const out: CopyFile[] = [];
    const parts = ok(await g.read(['diff', '--no-textconv', '--no-ext-diff', '--name-status', '-z', '-M', c.base, '--']), 'diff').split('\0');
    for (let i = 0; i < parts.length - 1;) {
      const st = parts[i++];
      if (!st) continue;
      if (st.startsWith('R') || st.startsWith('C')) { const from = parts[i++], to = parts[i++]; out.push({ path: to, from, status: st[0] }); }
      else out.push({ path: parts[i++], status: st[0] });
    }
    for (const p of ok(await g.read(['ls-files', '--others', '--exclude-standard', '-z']), 'ls-files').split('\0')) if (p) out.push({ path: p, status: '?' });
    return out.filter((f) => f.path !== '.codeworks' && !f.path.startsWith('.codeworks/'));
  }

  /** One file: as it was where the copy started (the committed blob, no filter or textconv), and as it is in the copy now. */
  async fileDiff(c: OwnCopy, rel: unknown): Promise<{ original: string; modified: string; binary: boolean; tooLarge: boolean }> {
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || rel.split('/').some((x) => x === '..' || x === '' || x === '.') || /[\u0000-\u001f]/.test(rel)) throw fail(400, 'path must be a file path inside the copy');
    const g = await hard(c.path);
    const size = await g.read(['cat-file', '-s', `${c.base}:${rel}`]);
    let original = '';
    if (size.code === 0) {
      if (Number(size.out.trim()) > MAX_DIFF_FILE) return { original: '', modified: '', binary: false, tooLarge: true };
      original = (await g.read(['cat-file', 'blob', `${c.base}:${rel}`])).out;
    }
    const now = readFileInside(c.path, rel, MAX_DIFF_FILE + 1);
    if (now && now.length > MAX_DIFF_FILE) return { original: '', modified: '', binary: false, tooLarge: true };
    const modified = now ? now.toString('utf8') : '';
    const binary = original.includes('\u0000') || (!!now && now.includes(0));
    return binary ? { original: '', modified: '', binary: true, tooLarge: false } : { original, modified, binary: false, tooLarge: false };
  }

  /**
   * Merge the copy's branch into the branch the project folder has checked out. Refuses while the copy has work that
   * isn't committed, while the project folder has changes to files git tracks, or when the project folder isn't on a
   * branch. A clash is undone at once and listed, so the project is as it was; if git can't undo it, that is said.
   */
  async merge(c: OwnCopy): Promise<{ merged: boolean; into: string; already?: boolean; conflict?: string[]; commit?: string }> {
    const st = await this.state(c);
    if (st.uncommitted) throw fail(409, `The copy has ${st.uncommitted} file${st.uncommitted === 1 ? '' : 's'} not committed yet. Ask its session to commit its work first (only commits are merged).`);
    const head = await meta(c.project, ['symbolic-ref', '-q', '--short', 'HEAD']);
    if (head.code !== 0 || !head.out.trim()) throw fail(409, "The project folder isn't on a branch (a detached HEAD), so there is nothing to merge into. Check out a branch there first.");
    const into = head.out.trim();
    if (into === c.branch) throw fail(409, 'The project folder has the copy\'s own branch checked out.');
    const g = await hard(c.project);
    const dirty = statusEntries((await g.read(['status', '--porcelain=v1', '-z', '--untracked-files=no'])).out);
    if (dirty.length) throw fail(409, `The project folder has ${dirty.length} changed file${dirty.length === 1 ? '' : 's'} not committed on ${into}. Commit or put them aside first, so the merge can't mix with them.`);
    if ((await meta(c.project, ['merge-base', '--is-ancestor', heads(c.branch), 'HEAD'])).code === 0) return { merged: false, into, already: true };
    // branch.<into>.mergeOptions emptied: the shared config can't add --verify-signatures or a strategy back.
    const r = await g.write(['-c', `branch.${into}.mergeOptions=`, 'merge', '--no-ff', '--no-edit', '--no-verify-signatures', '-m', `Merge own copy ${c.name} (${c.branch}) into ${into}`, heads(c.branch)]);
    if (r.code === 0) return { merged: true, into, commit: ok(await meta(c.project, ['rev-parse', 'HEAD']), 'rev-parse').trim() };
    if ((await meta(c.project, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0) {
      const clash = (await g.read(['diff', '--no-textconv', '--no-ext-diff', '--name-only', '--diff-filter=U', '-z'])).out.split('\0').filter(Boolean);
      const abort = await g.write(['merge', '--abort']);
      if (abort.code !== 0) {
        throw fail(409, `The merge clashed in ${clash.join(', ') || 'some files'} and CodeWorks couldn't undo it (git merge --abort said: ${(abort.err || abort.out).trim().slice(0, 300)}). The project folder is in the middle of a merge: run git merge --abort there, or ask a session in the project to.`);
      }
      return { merged: false, into, conflict: clash };
    }
    const why = (r.err || r.out).trim();
    if (/tell me who you are|empty ident|user\.email/i.test(why)) throw fail(409, 'git doesn\'t know who to put on the merge commit (no user.name and user.email set for this repository or this server). Set them, then Merge again.');
    throw fail(400, `The merge didn't happen: ${why.split('\n').slice(-3).join(' ').slice(0, 400)}`);
  }

  /** What Remove would do, for the person to read first; `token` stands for exactly this and must come back with Remove. */
  async removal(cv: OwnCopy & { exists: boolean }): Promise<Removal> {
    const { exists: _e, ...c } = cv;
    const uncommitted = cv.exists ? await this.uncommittedList(c) : [];
    const head = await meta(c.project, ['symbolic-ref', '-q', '--short', 'HEAD']);
    const into = head.code === 0 ? head.out.trim() || null : null;
    const branchHead = (await meta(c.project, ['rev-parse', '-q', '--verify', heads(c.branch)])).out.trim();
    const merged = !uncommitted.length && (await meta(c.project, ['merge-base', '--is-ancestor', heads(c.branch), 'HEAD'])).code === 0;
    let ignored: string[] = [];
    if (cv.exists) {
      const g = await hard(c.path);
      ignored = (await g.read(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).out.split('\0').filter((p) => p && p !== '.codeworks/' && !p.startsWith('.codeworks/')).sort();
    }
    const sessions = this.sessionsIn(c).map((v) => v.tmux ?? v.id);
    const token = crypto.createHash('sha256').update(JSON.stringify({ path: c.path, uncommitted, ignored, keep: !merged, branchHead, exists: cv.exists })).digest('hex');
    return { folder: c.path, uncommitted, branch: c.branch, keepBranch: !merged, into, ignored: ignored.slice(0, 20), ignoredCount: ignored.length, sessions, token };
  }

  /**
   * Take the copy's folder away (git worktree remove), after the person saw `removal` (its token). Refused while a session
   * runs in it. Uncommitted work is first saved as a commit on its branch (no hook, no signing); the branch is then deleted
   * only if everything on it is in the project's checked-out branch, else kept (renamed `cw-kept/<name>`), so nothing
   * committed is ever lost. Files git ignores go with the folder, as the person was shown.
   */
  async remove(cv: OwnCopy & { exists: boolean }): Promise<{ removed: true; keptBranch: string | null; savedCommit: string | null }> {
    const { exists: _e, ...c } = cv;
    const running = this.sessionsIn(c);
    if (running.length) throw fail(409, `A session is still running in this copy (${running.map((v) => v.tmux ?? v.id).join(', ')}). End it first.`);
    let savedCommit: string | null = null;
    const pg = await hard(c.project);
    if (cv.exists) {
      if ((await this.uncommittedList(c)).length) {
        const g = await hard(c.path);
        ok(await g.write(['add', '-A', '--', '.']), 'add');
        const r = await g.write(['-c', 'user.name=CodeWorks', '-c', 'user.email=codeworks@localhost', 'commit', '--no-verify', '-q', '-m', `Own copy ${c.name}: work not committed when the copy was removed`]);
        if (r.code !== 0) throw fail(400, `CodeWorks couldn't save the copy's uncommitted work as a commit, so nothing was removed: ${(r.err || r.out).trim().slice(0, 300)}`);
        savedCommit = ok(await meta(c.path, ['rev-parse', 'HEAD']), 'rev-parse').trim();
      }
      ok(await pg.write(['worktree', 'remove', '--force', '--', c.path]), 'worktree remove');
    } else {
      await meta(c.project, ['worktree', 'prune']);
    }
    let keptBranch: string | null = null;
    const exists = (await meta(c.project, ['show-ref', '--verify', '-q', heads(c.branch)])).code === 0;
    if (exists) {
      const merged = (await meta(c.project, ['merge-base', '--is-ancestor', heads(c.branch), 'HEAD'])).code === 0;
      if (merged) await meta(c.project, ['branch', '-d', '--', c.branch]);
      else {
        const kept = `cw-kept/${c.name}`;
        keptBranch = (await meta(c.project, ['branch', '-m', '--', c.branch, kept])).code === 0 ? kept : c.branch;
      }
    }
    this.drop(c.path);
    return { removed: true, keptBranch, savedCommit };
  }

  /**
   * Take back a copy CodeWorks just made for a start that then failed (a Rewind fork whose session didn't start): no
   * session may run in it, and nothing in it is the person's work, so unlike remove() nothing is saved as a commit and no
   * cw-kept branch is left. The folder goes through git (`worktree remove --force`); its branch is deleted only while its
   * tip is still the commit the copy started from (a commit made on it since keeps the branch). Checked on disk first.
   */
  async discardUnused(copyPath: string): Promise<{ branchKept: boolean }> {
    const cv = await this.verified(copyPath, { gone: true });
    const { exists: _e, ...c } = cv;
    const running = this.sessionsIn(c);
    if (running.length) throw fail(409, `A session is running in this copy (${running.map((v) => v.tmux ?? v.id).join(', ')}), so it isn't taken back.`);
    const pg = await hard(c.project);
    if (cv.exists) ok(await pg.write(['worktree', 'remove', '--force', '--', c.path]), 'worktree remove');
    else await meta(c.project, ['worktree', 'prune']);
    // One step: git deletes the branch only if its tip is still the base (update-ref's old value), never one moved meanwhile.
    const del = await meta(c.project, ['update-ref', '-d', heads(c.branch), c.base]);
    const branchKept = del.code !== 0 && (await meta(c.project, ['show-ref', '--verify', '-q', heads(c.branch)])).code === 0;
    this.drop(c.path);
    return { branchKept };
  }

  /**
   * Forget copies whose folder is gone (their branches stay), and take back copies a Claude session asked for that hold
   * nothing new (no commit, nothing uncommitted) once no session runs in them and their session start is over. One that holds work is kept and listed. Run
   * only when a copy is made (never on a GET).
   */
  async tidy(project: string): Promise<void> {
    await this.leftovers(project);
    for (const c of this.ofProject(project)) {
      try {
        if (!fs.existsSync(c.path)) { this.drop(c.path); continue; }
        if (c.by !== 'session' || this.starting.has(c.path) || this.sessionsIn(c).length) continue;
        const v = await this.verified(c.path);
        const st = await this.state(v);
        if (!st.commits && !st.uncommitted) await this.remove(v);
      } catch { /* left as it is: the Own copy tab shows it */ }
    }
  }

  /**
   * Nothing in the copy but its commits, so a plain `worktree remove` loses nothing: git status prints nothing at all; the
   * index has no file git is told not to look at (assume-unchanged, a lowercase tag; skip-worktree, S: edits to those show
   * nowhere) and no submodule entry (mode 160000: files put in its folder show nowhere either); and git lists no ignored files
   * but CodeWorks' own. A read that fails, or any warning git prints, means "not known to be nothing".
   */
  private async holdsNothing(dest: string): Promise<boolean> {
    let g: HardGit;
    try { g = await hard(dest); } catch { return false; }
    const clean = (r: Run) => r.code === 0 && !r.err.trim();
    const status = await g.read(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']);
    if (!clean(status) || status.out !== '') return false;
    const index = await g.read(['ls-files', '-v', '--stage', '-z']);
    if (!clean(index)) return false;
    for (const e of index.out.split('\0')) {
      if (!e) continue;
      // "<tag> <mode> <sha> <stage>\t<path>": only a plain tracked file (H) of a non-submodule mode counts as nothing.
      if (e[0] !== 'H' || e[1] !== ' ' || e.startsWith('H 160000 ')) return false;
    }
    const ignored = await g.read(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
    if (!clean(ignored)) return false;
    const names = ignored.out.split('\0').filter(Boolean);
    // git names CodeWorks' own file as ".codeworks/" and ".codeworks/.gitignore"; the folder itself is checked to hold only that.
    return !names.length || (names.length <= 2 && names.every((n) => n === '.codeworks/' || n === '.codeworks/.gitignore') && onlyOwnIgnoreFile(dest));
  }

  /**
   * Copies git made that were never recorded (CodeWorks restarted between `worktree add` and the record): a worktree of the
   * project in its own copies folder, on its `cw/<name>` branch. No session was ever started in one (that comes after the
   * record). One that holds nothing new is taken back through git: its branch is in the project's commit, git status lists
   * nothing (not even under .codeworks), and git lists no ignored files (a plain `worktree remove` deletes those: a .env,
   * node_modules, a local database), apart from CodeWorks' own .codeworks/.gitignore. Anything else, a read that fails, or a
   * take-back git refuses, is recorded, so the Own copy tab shows it and Remove takes it away only after showing what goes.
   */
  private async leftovers(project: string): Promise<void> {
    const holder = realOr(path.join(this.root, projectKey(project)));
    const list = await meta(project, ['worktree', 'list', '--porcelain', '-z']);
    if (list.code !== 0) return;
    for (const block of list.out.split('\0\0')) {
      const f = Object.fromEntries(block.split('\0').filter(Boolean).map((l) => { const i = l.indexOf(' '); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; }));
      const dest = f.worktree ? path.resolve(f.worktree) : '';
      const name = path.basename(dest);
      const branch = `${BRANCH_PREFIX}${name}`;
      if (!dest || path.dirname(dest) !== holder || !NAME_RE.test(name) || f.branch !== heads(branch) || !/^[0-9a-f]{40,64}$/.test(f.HEAD ?? '')) continue;
      if (recordAt(dest) || this.making.has(dest) || this.sessions().some((v) => !v.host && isRunning(v) && [v.cwd, launchFolder(v), v.ownCopy?.path].some((d) => !!d && within(path.resolve(d), dest)))) continue;
      try {
        const st = fs.lstatSync(dest);
        if (st.isSymbolicLink() || !st.isDirectory() || realOr(dest) !== dest || (await commonDir(dest)) !== (await commonDir(project))) continue;
      } catch { continue; } // not a folder of this project's that CodeWorks can vouch for: left alone
      const tip = f.HEAD as string;
      try {
        const inProject = (await meta(project, ['merge-base', '--is-ancestor', tip, 'HEAD'])).code === 0;
        if (inProject && (await this.holdsNothing(dest))) {
          const g = await hard(project);
          if ((await g.write(['worktree', 'remove', '--', dest])).code === 0) { await meta(project, ['update-ref', '-d', heads(branch), tip]); continue; }
          if (!fs.existsSync(dest)) continue;
          // git refused (a locked worktree, a file it wouldn't remove): recorded below, so the Own copy tab shows it.
        }
      } catch { /* not known to hold nothing: recorded below */ }
      // Recorded whatever went wrong above; with no meeting point git can name, the copy's own tip stands in as its start.
      let base = tip;
      try { base = ok(await meta(project, ['merge-base', tip, 'HEAD']), 'merge-base').trim() || tip; } catch { /* the tip */ }
      try { this.put({ name, path: dest, project, branch, base, from: null, at: this.now() }); } catch { /* the record couldn't be written: tried again next time */ }
    }
  }
}

const made = new WeakMap<object, OwnCopies>();
/** The one OwnCopies of this CodeWorks (one per Sessions, so tests get their own). */
export function ownCopies(ctx: { kv: KV; sessions: { list(): SessionView[] } }, o?: { root?: string }): OwnCopies {
  let x = made.get(ctx.sessions);
  if (!x) { x = new OwnCopies(ctx.kv, () => ctx.sessions.list(), o); made.set(ctx.sessions, x); }
  return x;
}
