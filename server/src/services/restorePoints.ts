import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { Ctx } from '../ctx.js';
import type { CwEvent } from '../lib/events.js';
import { RESTORE_DIR } from '../config.js';
import { FolderProbe, lockedSentence, pathProblem } from '../lib/folderSafety.js';
import { parseChecklist } from '../lib/checklist.js';
import { HttpError, languageFor, looksBinary } from '../lib/fsafe.js';
import { maskSecrets } from './control/box.js';
import { launchFolder } from './bridgeCaller.js';
import { makePrivateDir, projectFolderOf } from './sessions.js';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';
import { scanRootsOf } from './projects.js';
import { boxOfView } from './remote/sessionBox.js';
import { profile } from '../profile/index.js';
import { restoreKeepMs } from '../lib/retention.js';
import { ownCopyAt } from '../features/own-copies/record.js';

/**
 * Restore points for project folders under ~ (the feature "Restore points for project folders under ~").
 * ~ is not covered by the LVM snapshots, so a rollback undoes nothing there, and Claude
 * Code's own rewind covers only its own edits in one session. For each project the owner switches it on for, CodeWorks
 * records the project's files when he sends a prompt (the UserPromptSubmit hook, before Claude acts on it), when a step
 * of a session's checklist is ticked, and when he presses "Take a point now"; points are kept about 48 hours, like the
 * system snapshots.
 *
 * Where they live: one bare git repository per project in RESTORE_DIR (config.ts; on ~, beside the projects),
 * <sha1 of the real path>.git, used with GIT_DIR=<it>, GIT_WORK_TREE=<project> and a private index inside it. The
 * project's own .git (its branches, staging, commits, config and hooks) is never read or written: every GIT_* variable
 * CodeWorks itself was started with is dropped, system and global git config are off (and with them the user's own
 * ignore file), hooks go to /dev/null, a git repository inside the project is never looked into (so its filters never
 * run), and git runs with execFile (no shell) and a time limit. Each point is a commit with no parent (so a pruned
 * point's files can really go) under refs/points/<ms>, its message one JSON line {reason, text, sessionId?, at, ng?, late?}.
 *
 * What is recorded: what `git add -A` takes from the work tree under the project's own .gitignore files, minus
 *   - always: .codeworks/ and .git/, node_modules/ and __pycache__/ at any depth, and the download and cache folders
 *     at the top of the project that a build makes again (ALWAYS_OUT: /.cache/, /coverage/, /.venv/ ...);
 *   - /dist/, /build/ and /vendor/ too when the project has no .gitignore at its top (`ng` in the point; a project with
 *     one decides itself: a PHP project that keeps vendor/ in git keeps it here too);
 *   - every file over 5 MB (MAX_FILE).
 * A point that would store over 200 MB of new files is skipped, and so is one that would take this project's store past
 * 2 GB or all of them past 10 GB (the oldest points then go first); each skip is listed with why. A point whose files
 * are exactly those of the newest point is skipped quietly (nothing changed).
 *
 * Putting back only ever touches files the recorder records, and only the ones the owner confirmed: a file that is in the
 * point but isn't recorded now (it became ignored, grew past 5 MB, sits in another repository) is left alone when it
 * is on disk; a file new since the point is deleted only when the point's own list of what it left unrecorded
 * (refs/unrec/<ms>: ignored, over 5 MB, another repository) doesn't hold it; nothing inside a folder that is a git
 * repository of its own now is written or deleted (Opus review and final check, 2026-10-18: these lost data before).
 * A full store removes old points at most once every 2 hours, never while its gc is pending, and never for the point
 * taken before a restore (that would delete the point being put back). gc runs as a job in the folder's queue, so it
 * never runs alongside a point. With the switch off, comparing uses a throwaway index and object folder: nothing is
 * recorded.
 *
 * The starter ("Reset to starter"; the reset-starter feature, server/src/features/reset-starter/): a
 * point with reason 'starter', at most one per project, pinned: never pruned at 48 hours, never removed to make room
 * (it still counts toward the store's size). It is left out of the ordinary list, and the ordinary restore refuses it:
 * only resetToStarter puts it back, and that first copies every file it will overwrite or delete into the side folder
 * <project>/.codeworks/reset/<date-time>/ (the earlier attempt is kept), and lists that folder in the project's own
 * .git/info/exclude, the one write CodeWorks ever makes in a project's .git (an untracked local file; branches, staging,
 * commits, config and hooks are still never touched).
 *
 * Database copies (the db-restore feature, server/src/features/db-restore/): while that feature is on it
 * registers a PointHook that copies the project's declared databases with every point taken through take(), into
 * dbDirOf(project) (`<sha1>.db/`, beside the git store and counted with it); deletePoints removes a point's "<id>-*" files
 * with it, and pruneAll removes the folder with the store. The feature's own put-back runs through inQueue.
 *
 * Who may have them: only project folders under the allowed bases (profile restoreBases), never the assistant project's
 * folder (profile assistantDir) or anything in it, never a folder the New session folder picker locks (lib/folderSafety.ts
 * lockedWhy).
 */

export type PointReason =
  | 'prompt'
  | 'step'
  | 'before-restore'
  | 'manual'
  | 'starter'
  | 'migration'
  | 'risk';
export interface Point { id: string; at: number; reason: PointReason; text: string; sessionId?: string; commit: string; tree: string; ng: boolean; lateMs?: number }
interface Skip { id: string; at: number; reason: PointReason; text: string; skipped: string; sessionId?: string }
/** A message sent while nothing had changed since the newest point: no point of its own, but `point` holds its files. */
export interface SamePrompt { at: number; sessionId: string; text: string; point: string }
export interface ListedPoint { id: string; at: number; reason: PointReason; text: string; changed: number | null; skipped?: string; lateMs?: number; /** The session whose prompt or step took it (the Rewind rail matches by it). */ sessionId?: string }
export interface Listing { folder: string; enabled: boolean; refused?: string; points: ListedPoint[]; note?: string; /** Messages tied to a listed point (the Rewind rail and Replay). */ same?: SamePrompt[] }
export type ChangeStatus = 'changed' | 'removed-since' | 'added-since';
/** leftAlone: why putting it back leaves it as it is (it isn't recorded now, or wasn't then). */
export interface Change { path: string; status: ChangeStatus; leftAlone?: string }
export interface FileCompare { path: string; then: string; now: string; binary?: boolean; tooLarge?: boolean; link?: boolean; language: string; status: ChangeStatus | 'same' }
export interface RestoreResult {
  restored: Array<{ path: string; action: 'written back' | 're-created' | 'deleted' }>;
  /** Files left as they are on purpose: not recorded now or then, or changed while the owner was looking. */
  left: Array<{ path: string; why: string }>;
  failed: Array<{ path: string; why: string }>;
  same: string[];
  /** The point taken just before: putting it back undoes this restore. */
  undoId: string;
}
/** A caller's own check, run in the folder's queue just before a restore writes anything: a reason refuses it (409). */
export interface PutBackOptions { stillOk?: (p: Point) => string | null }
export type TakeResult = { id: string; at: number; tree: string } | { skipped: string; unchanged?: true };
/**
 * What a feature adds to every point taken through take() (database restore points: the db-restore feature
 * registers it while it is on). `afterTake` runs inside the folder's queue right after the point is made, so it never runs
 * alongside another point, a restore or a gc of that project; what it fails at it records itself (the point stands).
 * Files it keeps for a point live in dbDirOf(real) as "<point id>-<name>", and go with their point (deletePoints).
 */
export interface PointHook {
  afterTake(real: string, point: { id: string; at: number; reason: PointReason }): Promise<void>;
  /** A point take() didn't make (not "nothing changed"): words added to its skip, or null. */
  skipNote?(real: string, reason: PointReason): string | null;
}
/** Points whose database copies making room keeps (it removes the prompt-time copies first, then other points). */
const KEEP_COPIES: ReadonlySet<PointReason> = new Set<PointReason>(['migration', 'manual', 'before-restore']);
/** How many of the newest copies taken before a database change making room keeps (older ones may go). */
export const KEEP_MIGRATION_COPIES = 3;
/** The project's starter (reset-starter feature), for its row in the Restore points tab. */
export interface StarterInfo {
  folder: string;
  enabled: boolean;
  refused?: string;
  starter: { id: string; at: number; text: string; changed: number | null } | null;
}
/** A reset to the starter: a restore, plus the side folder (from the project's top) the earlier files were copied into. */
export interface ResetResult extends RestoreResult {
  /** e.g. .codeworks/reset/2026-11-01_14-03-22; null when no file needed copying (nothing was overwritten or deleted). */
  aside: string | null;
}

export const KEEP_MS = 48 * 3600_000;
/** A starter whose folder is gone, moved or no longer a project is dropped this long after that is first seen. */
export const STARTER_ORPHAN_MS = 14 * 24 * 3600_000;
export const MAX_FILE = 5 * 1024 * 1024;
export const MAX_NEW = 200 * 1024 * 1024;
/** The point taken before a restore may be bigger (without it a restore can't be undone), but not without end. */
export const MAX_BEFORE_RESTORE = 1024 * 1024 * 1024;
/** On-disk caps: one project's store, and all of them together. */
export const MAX_REPO_BYTES = 2 * 1024 ** 3;
export const MAX_TOTAL_BYTES = 10 * 1024 ** 3;
const USAGE_TTL_MS = 10 * 60_000;
const GC_EVERY_MS = 24 * 3600_000;
/** After old points are pruned, their files go at the next gc, at most an hour later (so they're gone within ~49 h). */
const GC_AFTER_PRUNE_MS = 3600_000;
/** The oldest points are removed to make room at most this often per store (see makeRoom). */
const MAKE_ROOM_EVERY_MS = 2 * 3600_000;
const PRUNE_EVERY_MS = 3600_000;
/** A prompt point that started this long after the prompt is marked late in the list. */
export const LATE_MS = 2000;
/** Claude Code's hook is curl -m 1 (services/hookInstaller.ts): answer within it, so a slow disk never holds Claude up. */
export const PROMPT_WAIT_MS = 900;
const TEXT_MAX = 300;
const VIEW_MAX = 512 * 1024;
const MAX_SKIPS = 50;
/** Messages kept tied to an earlier point, newest first. */
const MAX_SAME = 200;
const KV_KEY = 'restorePoints';
/**
 * Never recorded, in any project: CodeWorks' own files and git's, node_modules/ and __pycache__/ anywhere, and the
 * download and cache folders a build makes again, at the top of the project only (a docs/coverage/ folder is kept).
 */
export const ALWAYS_OUT = ['.codeworks/', '.git/', 'node_modules/', '__pycache__/', '/.cache/', '/.next/', '/.nuxt/', '/.gradle/', '/.turbo/',
  '/.parcel-cache/', '/.pytest_cache/', '/.venv/', '/coverage/'];
/** Left out too when the project has no top-level .gitignore (with one, the project's own rules decide). */
export const NO_GITIGNORE_OUT = ['/dist/', '/build/', '/vendor/'];
const ASSISTANT = profile().assistantDir;

/** Why a file is left alone, in the words the window shows. */
export const NOT_RECORDED_NOW = "It's there now but isn't recorded (ignored, over 5 MB or inside another git repository), so it was left alone.";
export const NOT_RECORDED_THEN = 'It was there at the point but wasn\'t recorded then (ignored, over 5 MB or inside another git repository), so it was left alone.';
export const INSIDE_REPO = "It's inside a folder that is a git repository of its own now, so it was left alone.";
const CHANGED_MEANWHILE = 'It changed while you were looking, so nothing was done to it. Look at the list again.';
/** The ordinary restore never puts back the starter: that is a reset, which keeps a copy of the work first. */
export const STARTER_ONLY_BY_RESET = 'That point is the starter. Use Reset to starter, which first keeps a copy of your work.';
/** Where a reset keeps the files it overwrites or deletes, from the project's top (inside .codeworks: never recorded). */
export const RESET_ASIDE = '.codeworks/reset';
const NO_COPY = (why: string) => `CodeWorks couldn't keep a copy of it first (${why}), so it was left alone.`;

// core.excludesFile=/dev/null: never the user's own ~/.config/git/ignore (git reads it by default even without config);
// diff.ignoreSubmodules/submodule.recurse: never look inside a git repository in the project (its status would run that
// repository's own filters, another program, on every point).
const GIT_FLAGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'gc.auto=0',
  '-c', 'maintenance.auto=false', '-c', 'core.quotePath=false', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false',
  '-c', 'core.symlinks=true', '-c', 'core.untrackedCache=false', '-c', 'core.splitIndex=false', '-c', 'advice.addEmbeddedRepo=false',
  '-c', 'diff.external=', '-c', 'core.attributesFile=/dev/null', '-c', 'core.excludesFile=/dev/null', '-c', 'diff.ignoreSubmodules=all',
  '-c', 'submodule.recurse=false', '-c', 'status.submoduleSummary=false', '--no-pager'];

const within = (p: string, dir: string) => p === dir || p.startsWith(dir + '/');
const nul = (b: Buffer) => b.toString('utf8').split('\0').filter(Boolean);
const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex');
const lstatOr = (p: string): fs.Stats | null => { try { return fs.lstatSync(p); } catch { return null; } };
const sigOf = (st: fs.Stats | null) => (st ? `${st.mtimeMs}:${st.size}:${st.ino}` : 'none');
const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1048576 ? `${Math.round(n / 1048576)} MB` : `${Math.ceil(Math.max(0, n) / 1024)} KB`);
const fail = (code: number, msg: string) => new HttpError(code, msg);
/** A gitignore line that matches exactly this path (from the top), whatever characters its name has. */
const ignoreLine = (p: string) => '/' + p.replace(/[\\*?[\]!#]/g, (c) => '\\' + c).replace(/ +$/, (s) => s.replace(/ /g, '\\ '));
const STATUSES: readonly ChangeStatus[] = ['changed', 'removed-since', 'added-since'];

/** The words a point's reason is shown with. */
export const REASON_WORDS: Record<PointReason, string> = {
  prompt: 'prompt',
  step: 'step ticked',
  'before-restore': 'before a restore',
  manual: 'taken by hand',
  starter: 'the starter',
  migration: 'before a database change',
  risk: 'before a risky action',
};

/** A path inside the project as git lists it: relative, normalised, never in .git or .codeworks. Throws 400 otherwise. */
export function cleanRel(p: unknown): string {
  if (typeof p !== 'string' || !p || Buffer.byteLength(p) > 4096 || /[\0]/.test(p)) throw fail(400, 'That is not a file path in the project.');
  const segs = p.split('/');
  if (p.startsWith('/') || path.posix.normalize(p) !== p || segs.some((s) => s === '' || s === '.' || s === '..')) throw fail(400, 'That path is not inside the project.');
  if (segs.some((s) => s === '.git' || s === '.codeworks')) throw fail(400, "Files in .git and .codeworks are never recorded or put back.");
  return p;
}

interface GitOut { stdout: Buffer; stderr: string; code: number }
interface GitOpts { input?: string | Buffer; timeout?: number; ok?: number[]; extra?: string[]; env?: Record<string, string> }
/**
 * A throwaway index and object folder: the store's objects are read through it (alternates), and everything new goes
 * into the scratch folder, removed afterwards. Comparing with the switch off this way records nothing.
 */
interface Scratch { env: Record<string, string> }
type Row = { path: string; status: ChangeStatus; mode: string; sha: string };

export interface RestoreOptions {
  /** Where the repositories live (default RESTORE_DIR). */
  dir?: string;
  /** The folders points may be taken under (default ~; the tests' temp folders when the test harness says so). */
  bases?: string[];
  clock?: () => number;
  /** On-disk caps (tests make them small). */
  maxRepoBytes?: number;
  maxTotalBytes?: number;
}

export class RestorePoints {
  readonly dir: string;
  private bases: string[];
  private clock: () => number;
  private maxRepo: number;
  private maxTotal: number;
  private chains = new Map<string, Promise<unknown>>();
  private diffCache = new Map<string, Row[]>();
  private usage = new Map<string, { at: number; bytes: number }>();
  private gcRunning = new Map<string, Promise<void>>();
  /** Each point's list of what it left unrecorded (refs/unrec/<id>), by "<repo>:<id>"; null when it has none. */
  private unrecCache = new Map<string, { files: Set<string>; dirs: string[] } | null>();
  /** The checklist files seen: their size and time, and the steps ticked then. */
  private lists = new Map<string, { mtimeMs: number; size: number; done: Set<string> }>();
  private timer: NodeJS.Timeout | null = null;
  private listener: ((e: CwEvent) => void) | null = null;
  private hook: PointHook | null = null;

  constructor(private ctx: Ctx, o: RestoreOptions = {}) {
    this.dir = path.resolve(o.dir ?? RESTORE_DIR);
    this.bases = o.bases ?? [...profile().restoreBases, ...(process.env.CODEWORKS_TEST_ALLOW_TMP_ROOTS === '1' ? ['/tmp'] : [])];
    this.clock = o.clock ?? Date.now;
    this.maxRepo = o.maxRepoBytes ?? MAX_REPO_BYTES;
    this.maxTotal = o.maxTotalBytes ?? MAX_TOTAL_BYTES;
  }

  /** Watch for ticked steps, and prune every hour. */
  start(): void {
    if (this.timer) return;
    this.listener = (e: CwEvent) => { void this.onEvent(e).catch(() => undefined); };
    this.ctx.bus.on('event', this.listener);
    this.timer = setInterval(() => { void this.pruneAll().catch(() => undefined); }, PRUNE_EVERY_MS);
    this.timer.unref();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.listener) this.ctx.bus.off('event', this.listener);
    this.listener = null;
  }
  /** Tests: wait for every queued job and background gc to finish. */
  async idle(): Promise<void> {
    while (this.gcRunning.size || this.chains.size) await Promise.all([...this.gcRunning.values(), ...this.chains.values()]);
  }

  /* ---------------- which folders ---------------- */

  private enabledMap(): Record<string, boolean> {
    const v = this.ctx.kv.get<unknown>(KV_KEY, {});
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, boolean> : {};
  }
  isEnabled(real: string): boolean { return this.enabledMap()[real] === true; }
  /** Every folder with the switch on (its real path). */
  enabledFolders(): string[] { return Object.entries(this.enabledMap()).filter(([, v]) => v === true).map(([k]) => k); }

  /** Why this real folder can never have restore points, or null. */
  refusedWhy(real: string): string | null {
    if (!this.bases.some((b) => real.startsWith(b + '/'))) return profile().restoreRefusal;
    if (ASSISTANT && within(real, ASSISTANT)) return `${profile().assistantLabel} can't have restore points.`;
    const locked = new FolderProbe().lockedWhy(real);
    if (locked) return lockedSentence(locked);
    if (projectFolderOf(real, scanRootsOf(this.ctx.settings.get()))?.path !== real) return 'Restore points are for project folders; this folder is not one.';
    return null;
  }

  /** The folder a request names: its real path, refused (403) when it may not have points. */
  folderOf(folder: unknown): string {
    const bad = pathProblem(folder);
    if (bad) throw fail(400, bad);
    // Checked by its text first too, so a folder that is gone is still refused for the right reason.
    const norm = path.resolve(folder as string);
    if (ASSISTANT && within(norm, ASSISTANT)) throw fail(403, `${profile().assistantLabel} can't have restore points.`);
    let real: string;
    try { real = fs.realpathSync(norm); } catch { throw fail(404, 'That folder no longer exists.'); }
    if (!fs.statSync(real).isDirectory()) throw fail(400, 'That is not a folder.');
    const why = this.refusedWhy(real);
    if (why) throw fail(403, why);
    return real;
  }

  setEnabled(folder: unknown, on: boolean): { folder: string; enabled: boolean } {
    const real = this.folderOf(folder);
    const m = { ...this.enabledMap() };
    if (on) m[real] = true; else delete m[real];
    this.ctx.kv.set(KV_KEY, m);
    return { folder: real, enabled: on };
  }

  repoOf(real: string): string { return path.join(this.dir, `${sha1(real)}.git`); }
  /** Where a feature keeps per-point files for this project (database copies): beside the git store, counted with it. */
  dbDirOf(real: string): string { return path.join(this.dir, `${sha1(real)}.db`); }
  /** The hook every point taken through take() runs (null: none). */
  setPointHook(h: PointHook | null): void { this.hook = h; }
  /** Bytes a new point may still take for this project: the room left under its store's cap and all stores' cap. */
  roomFor(real: string): number { return Math.max(0, Math.min(this.maxRepo - this.repoBytes(this.repoOf(real)), this.maxTotal - this.totalBytes())); }
  /** Count this project's store again at once (after a feature wrote files to it). */
  recount(real: string): void { this.usage.delete(this.repoOf(real)); }
  /** The repository is there (its objects folder: a lost HEAD is put back, never a reason to start again). */
  private hasRepo(real: string): boolean { return lstatOr(path.join(this.repoOf(real), 'objects'))?.isDirectory() === true; }

  /* ---------------- git ---------------- */

  /** git on this project's restore repository: never the project's own .git, no shell, a time limit. */
  private git(repo: string, work: string, args: string[], o: GitOpts = {}): Promise<GitOut> {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
    Object.assign(env, {
      GIT_DIR: repo, GIT_WORK_TREE: work, GIT_INDEX_FILE: path.join(repo, 'cw-index'),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1',
      GIT_AUTHOR_NAME: 'CodeWorks', GIT_AUTHOR_EMAIL: 'codeworks@localhost', GIT_COMMITTER_NAME: 'CodeWorks', GIT_COMMITTER_EMAIL: 'codeworks@localhost',
      LC_ALL: 'C',
    }, o.env ?? {});
    return new Promise((resolve, reject) => {
      const child = execFile('git', [...GIT_FLAGS, ...(o.extra ?? []), ...args], { cwd: work, env, encoding: 'buffer', timeout: o.timeout ?? 20_000, maxBuffer: 64 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
          const out = { stdout, stderr: stderr.toString('utf8'), code };
          if (code === 0 || (o.ok ?? []).includes(code)) return resolve(out);
          // The line that says what went wrong (fatal/error first), never an empty message.
          const lines = out.stderr.split('\n').map((l) => l.trim()).filter(Boolean);
          const said = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines.pop()
            ?? ((err as { killed?: boolean }).killed ? 'it took too long and was stopped' : `it stopped with code ${code}`);
          reject(Object.assign(new Error(`git ${args[0]} failed: ${said}`), { git: out }));
        });
      if (o.input !== undefined) child.stdin?.end(o.input); else child.stdin?.end();
    });
  }

  /** The repository for this folder, made the first time (bare, no templates); its folders are private every time. */
  private async ensureRepo(real: string): Promise<string> {
    const repo = this.repoOf(real);
    makePrivateDir(this.dir);
    fs.chmodSync(this.dir, 0o700);
    if (!this.hasRepo(real)) {
      await new Promise<void>((resolve, reject) => {
        const env: NodeJS.ProcessEnv = {};
        for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
        Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' });
        execFile('git', [...GIT_FLAGS, 'init', '--bare', '-q', '--template=', repo], { cwd: this.dir, env, timeout: 20_000 }, (err) => err ? reject(err) : resolve());
      });
    }
    this.repair(repo);
    fs.chmodSync(repo, 0o700);
    fs.mkdirSync(path.join(repo, 'info'), { recursive: true, mode: 0o700 });
    if (!lstatOr(path.join(repo, 'cw-folder'))) fs.writeFileSync(path.join(repo, 'cw-folder'), real + '\n', { mode: 0o600 });
    return repo;
  }

  /** A lost HEAD is put back (git won't open a repository without one); the points are in refs/points and stay. */
  private repair(repo: string) {
    if (lstatOr(path.join(repo, 'objects'))?.isDirectory() && !lstatOr(path.join(repo, 'HEAD'))) {
      fs.writeFileSync(path.join(repo, 'HEAD'), 'ref: refs/heads/main\n', { mode: 0o600 });
    }
  }

  /** The leave-outs (info/exclude) and the "store every file exactly as it is" rule (info/attributes beats the project's own). */
  private writeRules(real: string, repo: string): boolean {
    const ng = !lstatOr(path.join(real, '.gitignore'));
    const out = [...ALWAYS_OUT, ...(ng ? NO_GITIGNORE_OUT : [])];
    fs.writeFileSync(path.join(repo, 'info', 'exclude'), `# CodeWorks restore points: never recorded\n${out.join('\n')}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(repo, 'info', 'attributes'), '* -text -filter -ident !eol !working-tree-encoding\n', { mode: 0o600 });
    return ng;
  }

  /**
   * Run `fn` after every earlier job of this folder: one git run at a time per project. Each job starts by clearing an
   * index lock left by a git that was killed (no other job of ours can hold it) and putting back a lost HEAD.
   */
  private queue<T>(real: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(real) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => {
      const repo = this.repoOf(real);
      // Nothing else of ours runs on this store now (gc too runs in this queue), so a lock is one a killed git left.
      for (const lock of ['cw-index.lock', 'packed-refs.lock']) { try { fs.unlinkSync(path.join(repo, lock)); } catch { /* none */ } }
      try { this.repair(repo); } catch { /* not made yet */ }
      return fn();
    });
    const tail = next.catch(() => undefined);
    this.chains.set(real, tail);
    void tail.then(() => { if (this.chains.get(real) === tail) this.chains.delete(real); });
    return next;
  }

  /**
   * Put the project's files as they are now into the private index (the leave-outs applied) and return their tree, or
   * how much new content that would store when it is over `budget`.
   */
  private async stage(real: string, repo: string, budget: number, scratch?: Scratch): Promise<{ tree: string; ng: boolean; newBytes: number; unrec: Buffer } | { over: number }> {
    const ng = this.writeRules(real, repo);
    const g = (args: string[], o: GitOpts = {}) => this.git(repo, real, args, scratch ? { ...o, env: { ...scratch.env, ...o.env } } : o);
    const tracked = new Set<string>();
    const nested: string[] = [];
    for (const row of nul((await g(['ls-files', '-z', '--cached', '--stage'])).stdout)) {
      const m = /^(\d{6}) [0-9a-f]+ \d\t([\s\S]+)$/.exec(row);
      if (!m) continue;
      if (m[1] === '160000') nested.push(m[2]); else tracked.add(m[2]);
    }
    const ignoredTracked = nul((await g(['ls-files', '-z', '--cached', '--ignored', '--exclude-standard'])).stdout);
    const others = nul((await g(['ls-files', '-z', '--others', '--exclude-standard'])).stdout);
    // A git repository inside the project is listed as "its-folder/": it is never recorded and never looked into (even
    // `git add` would run its status, and with it that repository's own filters: another program, on every point).
    for (const p of others) if (p.endsWith('/')) nested.push(p.slice(0, -1));
    const untracked = others.filter((p) => !p.endsWith('/'));
    for (const p of ignoredTracked) tracked.delete(p);
    // A folder with recorded files that has become a git repository of its own since (git init in it) is one too: from
    // now on it isn't recorded, and nothing is ever written or deleted in it.
    const dirs = new Set<string>();
    for (const p of tracked) {
      for (let d = path.posix.dirname(p); d !== '.' && !dirs.has(d); d = path.posix.dirname(d)) dirs.add(d);
    }
    for (const d of [...dirs].sort()) {
      if (nested.some((n) => within(d, n))) continue;
      if (lstatOr(path.join(real, d, '.git'))) nested.push(d);
    }
    for (const p of [...tracked]) if (nested.some((n) => within(p, n))) tracked.delete(p);
    // The size of every file that would be recorded (links and folders count nothing).
    const sizes = new Map<string, number>();
    const all = [...tracked, ...untracked];
    for (let i = 0; i < all.length; i += 256) {
      await Promise.all(all.slice(i, i + 256).map(async (p) => {
        try { const st = await fs.promises.lstat(path.join(real, p)); sizes.set(p, st.isFile() ? st.size : 0); } catch { /* gone */ }
      }));
    }
    const big = [...sizes].filter(([, n]) => n > MAX_FILE).map(([p]) => p);
    const bigSet = new Set(big);
    // New content: files git hasn't got yet, and recorded ones whose contents changed since. A repository inside the
    // project is never looked into (--ignore-submodules=all, and diff.ignoreSubmodules in GIT_FLAGS).
    await g(['update-index', '-q', '--ignore-submodules', '--refresh'], { ok: [1], timeout: 60_000 });
    const modified = nul((await g(['diff-files', '--name-only', '-z', '--ignore-submodules=all'])).stdout);
    let newBytes = 0;
    for (const p of new Set([...untracked, ...modified])) if (!bigSet.has(p)) newBytes += sizes.get(p) ?? 0;
    if (newBytes > budget) return { over: newBytes };
    const drop = [...ignoredTracked, ...big, ...nested];
    // rm --cached only ever changes the private index, never a file; -f lets an entry go whose copy differs from the file.
    const rm = async () => { if (drop.length) await g(['rm', '--cached', '-f', '-r', '-q', '--ignore-unmatch', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: drop.join('\0') + '\0', timeout: 60_000 }); };
    await rm();
    const bigFile = path.join(repo, 'cw-big');
    fs.writeFileSync(bigFile, [...big, ...nested].filter((p) => !p.includes('\n')).map(ignoreLine).join('\n') + '\n', { mode: 0o600 });
    // --ignore-errors: a file CodeWorks can't read (another user's) is left out instead of failing the whole point.
    const added = await g(['add', '-A', '--ignore-errors'], { extra: ['-c', `core.excludesFile=${bigFile}`], ok: [1], timeout: 120_000 });
    // ...but a store that can't take the files (no room, no permission, a lock) fails the point, never a quiet "unchanged".
    if (added.code && /repository database|failed to insert into database|index\.lock|No space left|Read-only file system|Disk quota/.test(added.stderr)) {
      throw new Error(`git add failed: ${added.stderr.split('\n').map((l) => l.trim()).find((l) => /^(fatal|error):/.test(l)) ?? 'the store could not take the files'}`);
    }
    if ([...big, ...nested].some((p) => p.includes('\n'))) await rm(); // a name a gitignore line can't hold: taken out again after
    const tree = (await g(['write-tree'])).stdout.toString('utf8').trim();
    // What was on disk but not recorded at this point (ignored, over 5 MB, another repository; a wholly left-out folder
    // is one "folder/" line): a later restore never deletes a file that was there then, just not recorded.
    const unrec = scratch ? Buffer.alloc(0) : (await g(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { extra: ['-c', `core.excludesFile=${bigFile}`], timeout: 60_000 })).stdout;
    return { tree, ng, newBytes, unrec };
  }

  /** Every point of this repository, newest first. */
  private async pointsIn(real: string, repo: string): Promise<Point[]> {
    const out = await this.git(repo, real, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(tree)%00%(contents:subject)', 'refs/points/']);
    const pts: Point[] = [];
    for (const line of out.stdout.toString('utf8').split('\n')) {
      const [ref, commit, tree, subject] = line.split('\0');
      const m = /^refs\/points\/(\d{1,16})$/.exec(ref ?? '');
      if (!m || !commit || !tree) continue;
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(subject ?? '') as Record<string, unknown>; } catch { /* an unreadable message: shown as taken by hand */ }
      const reason = (Object.keys(REASON_WORDS) as PointReason[]).find((r) => r === meta.reason) ?? 'manual';
      pts.push({
        id: m[1], at: Number(m[1]), reason, text: typeof meta.text === 'string' ? meta.text.slice(0, TEXT_MAX) : '', commit, tree, ng: meta.ng === true,
        ...(typeof meta.sessionId === 'string' ? { sessionId: meta.sessionId.slice(0, 128) } : {}),
        ...(typeof meta.late === 'number' && meta.late > 0 ? { lateMs: meta.late } : {}),
      });
    }
    return pts.sort((a, b) => b.at - a.at);
  }

  private skipsFile(repo: string) { return path.join(repo, 'cw-skips.json'); }
  private readSkips(repo: string): Skip[] {
    try {
      const v = JSON.parse(fs.readFileSync(this.skipsFile(repo), 'utf8')) as unknown;
      return Array.isArray(v) ? v.filter((s): s is Skip => !!s && typeof s.at === 'number' && typeof s.skipped === 'string')
        .map((s) => ({ ...s, id: typeof s.id === 'string' ? s.id : `skip-${s.at}` })) : [];
    } catch { return []; }
  }
  private sameFile(repo: string) { return path.join(repo, 'cw-same.json'); }
  private readSame(repo: string): SamePrompt[] {
    try {
      const v = JSON.parse(fs.readFileSync(this.sameFile(repo), 'utf8')) as unknown;
      return Array.isArray(v) ? v.filter((x): x is SamePrompt => !!x && typeof x.at === 'number' && typeof x.sessionId === 'string' && typeof x.text === 'string' && typeof x.point === 'string') : [];
    } catch { return []; }
  }
  private noteSame(repo: string, x: SamePrompt) {
    const keep = [x, ...this.readSame(repo)].filter((y) => y.at >= this.clock() - restoreKeepMs()).slice(0, MAX_SAME);
    try { fs.writeFileSync(this.sameFile(repo), JSON.stringify(keep), { mode: 0o600 }); } catch { /* the repository is gone */ }
  }
  private noteSkip(repo: string, s: Omit<Skip, 'id'>) {
    const had = this.readSkips(repo);
    // Unique ids: the time, and a counter when two skips share a millisecond.
    let id = `skip-${s.at}`;
    for (let n = 1; had.some((x) => x.id === id); n++) id = `skip-${s.at}-${n}`;
    const keep = [{ ...s, id }, ...had].filter((x) => x.at >= this.clock() - restoreKeepMs()).slice(0, MAX_SKIPS);
    try { fs.writeFileSync(this.skipsFile(repo), JSON.stringify(keep), { mode: 0o600 }); } catch { /* the repository is gone */ }
  }

  /* ---------------- how much the stores take ---------------- */

  /** Bytes on disk of one repository (re-counted every 10 minutes, or when asked). */
  private repoBytes(repo: string, fresh = false): number {
    const hit = this.usage.get(repo);
    if (!fresh && hit && this.clock() - hit.at < USAGE_TTL_MS) return hit.bytes;
    let bytes = 0;
    // The project's database copies (dbDirOf) count with its git store; a file with several names (a copy reused by a
    // later point is linked to it) counts once.
    const seen = new Set<string>();
    const stack = [repo, repo.replace(/\.git$/, '.db')];
    while (stack.length) {
      const d = stack.pop()!;
      let names: fs.Dirent[];
      try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const n of names) {
        const p = path.join(d, n.name);
        if (n.isDirectory()) stack.push(p);
        else {
          const st = lstatOr(p);
          if (!st) continue;
          if (st.nlink > 1) { const k = `${st.dev}:${st.ino}`; if (seen.has(k)) continue; seen.add(k); }
          bytes += st.blocks ? st.blocks * 512 : st.size;
        }
      }
    }
    this.usage.set(repo, { at: this.clock(), bytes });
    return bytes;
  }
  private repos(): string[] {
    try { return fs.readdirSync(this.dir).filter((n) => /^[0-9a-f]{40}\.git$/.test(n)).map((n) => path.join(this.dir, n)); } catch { return []; }
  }
  private totalBytes(): number { return this.repos().reduce((n, r) => n + this.repoBytes(r), 0); }

  /**
   * The store is full: the oldest half of this project's points go (at least one), and a gc frees their room. Never
   * while that gc is still waiting or running, and at most once every 2 hours (MAKE_ROOM_EVERY_MS): deleting points
   * frees nothing until the gc has run (and objects newer than 2 hours stay), so making room on every skipped point
   * would halve the points on each prompt until one was left. Returns whether it made room.
   */
  private async makeRoom(real: string, repo: string): Promise<'made' | 'busy' | { nothing: true; starter: boolean }> {
    if (this.gcRunning.has(repo)) return 'busy';
    const stamp = path.join(repo, 'cw-room');
    if (Date.now() - (lstatOr(stamp)?.mtimeMs ?? 0) < MAKE_ROOM_EVERY_MS) return 'busy';
    const all = await this.pointsIn(real, repo);
    // Database copies first: those taken with a prompt or a ticked step go (their points' files stay), and nothing else.
    const db = repo.replace(/\.git$/, '.db');
    let names: string[] = [];
    try { names = fs.readdirSync(db); } catch { /* none */ }
    const promptIds = new Set(all.filter((p) => p.reason === 'prompt' || p.reason === 'step').map((p) => p.id));
    const promptCopies = names.filter((n) => { const m = /^(\d{1,16})-/.exec(n); return !!m && promptIds.has(m[1]); });
    if (promptCopies.some((n) => n.endsWith('.sql.gz'))) {
      fs.writeFileSync(stamp, String(this.clock()), { mode: 0o600 });
      for (const n of promptCopies) { try { fs.unlinkSync(path.join(db, n)); } catch { /* gone */ } }
      this.usage.delete(repo);
      return 'made';
    }
    // Then the oldest half of the points, never the starter (pinned), and never a point whose database copy was taken by
    // hand, before a database change or before a restore (it still counts toward the store's size).
    const withCopy = new Set(names.filter((n) => n.endsWith('.sql.gz')).map((n) => /^(\d{1,16})-/.exec(n)?.[1] ?? ''));
    // Of the copies taken before a database change, only the newest few are kept from making room (a long run of held
    // commands must not fill the store for good).
    const keptMigrations = new Set(all.filter((p) => p.reason === 'migration' && withCopy.has(p.id)).slice(0, KEEP_MIGRATION_COPIES).map((p) => p.id));
    const kept = (p: Point) => KEEP_COPIES.has(p.reason) && withCopy.has(p.id) && (p.reason !== 'migration' || keptMigrations.has(p.id));
    const pts = all.filter((p) => p.reason !== 'starter' && !kept(p));
    const old = pts.slice(Math.ceil(pts.length / 2));
    if (!old.length) return { nothing: true, starter: all.some((p) => p.reason === 'starter') };
    fs.writeFileSync(stamp, String(this.clock()), { mode: 0o600 });
    await this.deletePoints(real, repo, old);
    this.gc(real, repo); // the usage is measured again after it
    return 'made';
  }

  /** Remove points (and the list of what each left unrecorded). */
  private async deletePoints(real: string, repo: string, pts: Point[]) {
    if (!pts.length) return;
    const lines = pts.map((p) => `delete refs/points/${p.id}\ndelete refs/unrec/${p.id}\n`).join('');
    await this.git(repo, real, ['update-ref', '--stdin'], { input: lines });
    for (const p of pts) this.unrecCache.delete(`${repo}:${p.id}`);
    // A feature's files for these points (database copies) go with them.
    const db = repo.replace(/\.git$/, '.db');
    let names: string[] = [];
    try { names = fs.readdirSync(db); } catch { /* none */ }
    const ids = new Set(pts.map((p) => p.id));
    for (const n of names) {
      const m = /^(\d{1,16})-/.exec(n);
      if (m && ids.has(m[1])) { try { fs.unlinkSync(path.join(db, n)); } catch { /* gone */ } }
    }
    this.usage.delete(repo);
  }

  /* ---------------- taking points ---------------- */

  /** Take a point now (call inside the folder's queue). force: even when nothing changed (before a restore). */
  private async takeNow(real: string, meta: { reason: PointReason; text: string; sessionId?: string; askedAt?: number }, o: { force?: boolean; budget?: number } = {}): Promise<TakeResult> {
    const repo = await this.ensureRepo(real);
    const at0 = this.clock();
    const text = maskSecrets(meta.text.replace(/\s+/g, ' ').trim()).slice(0, TEXT_MAX);
    const want = o.budget ?? MAX_NEW;
    const repoUsed = this.repoBytes(repo);
    const room = Math.min(this.maxRepo - repoUsed, this.maxTotal - this.totalBytes());
    const st = await this.stage(real, repo, Math.max(0, Math.min(want, room)));
    if ('over' in st) {
      let skipped: string;
      if (st.over <= want) {
        const full = `the restore points store is full (this project's takes ${mb(repoUsed)} of ${mb(this.maxRepo)}; all projects together may take ${mb(this.maxTotal)})`;
        // A forced point (before a restore) never makes room: that would delete the very point being put back.
        if (o.force) skipped = `Skipped: ${full}.`;
        else {
          const made = await this.makeRoom(real, repo);
          if (made === 'made') skipped = `Skipped: ${full}. The oldest half of this project's points were removed to make room.`;
          else if (made === 'busy') skipped = `Skipped: ${full}. CodeWorks is already freeing room (it removes old points at most once every 2 hours).`;
          else skipped = `Skipped: ${full}. This project has no older points to remove${made.starter ? '; its starter is kept until it is removed (the Starter row of this tab)' : ''} (database copies taken by hand or before a change are kept too).`;
        }
      } else skipped = `Skipped: it would have stored ${mb(st.over)} of new or changed files (the limit is ${mb(want)}).`;
      this.noteSkip(repo, { at: at0, reason: meta.reason, text, skipped, ...(meta.sessionId ? { sessionId: meta.sessionId.slice(0, 128) } : {}) });
      return { skipped };
    }
    const newest = (await this.pointsIn(real, repo))[0];
    if (!o.force && newest && newest.tree === st.tree) {
      // A message sent while nothing changed: its files are exactly the newest point's, so the Rewind rail and Replay can
      // offer that point for it (the starter has its own row, never a message's).
      if (meta.reason === 'prompt' && meta.sessionId && newest.reason !== 'starter') this.noteSame(repo, { at: at0, sessionId: meta.sessionId.slice(0, 128), text, point: newest.id });
      return { skipped: 'Nothing changed since the last point.', unchanged: true };
    }
    const at = Math.max(at0, (newest?.at ?? 0) + 1);
    const late = meta.askedAt !== undefined ? Math.max(0, at0 - meta.askedAt) : 0;
    const msg = JSON.stringify({ reason: meta.reason, text, ...(meta.sessionId ? { sessionId: meta.sessionId.slice(0, 128) } : {}), at, ...(st.ng ? { ng: true } : {}), ...(late ? { late } : {}) });
    const commit = (await this.git(repo, real, ['commit-tree', st.tree, '-m', msg])).stdout.toString('utf8').trim();
    // The empty old value: the ref must not exist yet (never overwrite a point). Tried twice: a gc packing the refs
    // at that moment can hold their lock.
    const ref = ['update-ref', `refs/points/${at}`, commit, ''];
    await this.git(repo, real, ref).catch(async () => { await new Promise((r) => setTimeout(r, 300)); await this.git(repo, real, ref); });
    // What this point left unrecorded (a blob kept by its own ref). Without it, a restore falls back to file times.
    try {
      const sha = (await this.git(repo, real, ['hash-object', '-w', '--stdin'], { input: st.unrec })).stdout.toString('utf8').trim();
      await this.git(repo, real, ['update-ref', `refs/unrec/${at}`, sha]);
    } catch { /* the point stands without it */ }
    const u = this.usage.get(repo);
    if (u) u.bytes += st.newBytes; // counted properly again within 10 minutes
    // The point is taken: pruning old ones failing (a lock) never turns it into a skip; the next job tries again.
    await this.pruneRefs(real, repo).catch(() => undefined);
    return { id: String(at), at, tree: st.tree };
  }

  /**
   * Take a point (serialised per project). A point that fails is listed as a skip with git's reason, never dropped
   * silently.
   */
  take(folder: string, meta: { reason: PointReason; text: string; sessionId?: string; askedAt?: number }, o: { force?: boolean } = {}): Promise<TakeResult> {
    return this.queue(folder, async () => {
      try {
        const r = await this.takeHooked(folder, meta, o);
        this.maybeGc(folder);
        return r;
      } catch (e) {
        const skipped = `Skipped: ${(e as Error).message}`;
        const repo = this.repoOf(folder);
        if (this.hasRepo(folder)) this.noteSkip(repo, { at: this.clock(), reason: meta.reason, text: maskSecrets(meta.text.replace(/\s+/g, ' ').trim()).slice(0, TEXT_MAX), skipped, ...(meta.sessionId ? { sessionId: meta.sessionId.slice(0, 128) } : {}) });
        return { skipped };
      }
    });
  }

  /** takeNow, then the point hook (call inside the folder's queue). A hook that throws never undoes the point. */
  private async takeHooked(real: string, meta: { reason: PointReason; text: string; sessionId?: string; askedAt?: number }, o: { force?: boolean } = {}): Promise<TakeResult> {
    const r = await this.takeNow(real, meta, o);
    if ('id' in r && this.hook) { try { await this.hook.afterTake(real, { id: r.id, at: r.at, reason: meta.reason }); } catch { /* recorded by the hook */ } }
    else if (!('id' in r) && !r.unchanged && this.hook?.skipNote) {
      // The skip says what else wasn't kept (the database copies), on the line the window shows.
      try {
        const note = this.hook.skipNote(real, meta.reason);
        const repo = this.repoOf(real);
        const skips = note ? this.readSkips(repo) : [];
        if (note && skips[0]) { skips[0] = { ...skips[0], skipped: `${skips[0].skipped} ${note}` }; fs.writeFileSync(this.skipsFile(repo), JSON.stringify(skips), { mode: 0o600 }); }
        if (note) return { skipped: `${r.skipped} ${note}` };
      } catch { /* the skip stands as it is */ }
    }
    return r;
  }

  /**
   * Run `fn` in this project's queue (a feature's restore of its own part of a point): nothing else of this project's
   * restore points runs meanwhile. `fn` gets a take that runs in the queue it is already in (point and hook), and the
   * point lookup. `folder` is checked as every request's (folderOf).
   */
  inQueue<T>(folder: unknown, fn: (q: {
    real: string;
    take: (meta: { reason: PointReason; text: string }, o?: { force?: boolean }) => Promise<TakeResult>;
    point: (id: unknown) => Promise<{ id: string; at: number; reason: PointReason; text: string }>;
  }) => Promise<T>): Promise<T> {
    const real = this.folderOf(folder);
    return this.queue(real, async () => {
      const repo = await this.ensureRepo(real);
      return fn({
        real,
        take: (meta, o) => this.takeHooked(real, meta, o),
        point: async (id) => { const p = await this.pointOf(real, repo, id); return { id: p.id, at: p.at, reason: p.reason, text: p.text }; },
      });
    });
  }

  /* ---------------- keeping 48 hours ---------------- */

  private async pruneRefs(real: string, repo: string) {
    // The starter is pinned: kept however old it is.
    const old = (await this.pointsIn(real, repo)).filter((p) => p.reason !== 'starter' && p.at < this.clock() - restoreKeepMs());
    if (old.length) {
      await this.deletePoints(real, repo, old);
      this.maybeGc(real, GC_AFTER_PRUNE_MS); // their files go within the hour, not at the next daily gc
    }
    const skips = this.readSkips(repo);
    const keep = skips.filter((x) => x.at >= this.clock() - restoreKeepMs());
    if (keep.length !== skips.length) fs.writeFileSync(this.skipsFile(repo), JSON.stringify(keep), { mode: 0o600 });
    const same = this.readSame(repo);
    const sameKeep = same.filter((x) => x.at >= this.clock() - restoreKeepMs());
    if (sameKeep.length !== same.length) fs.writeFileSync(this.sameFile(repo), JSON.stringify(sameKeep), { mode: 0o600 });
  }

  /**
   * git gc, one at a time per store, as a job in the folder's queue: gc and points never run together (git can drop an
   * object a point being taken is using). It is daily (hourly after a prune) and quick: --prune=2.hours.ago leaves
   * anything recent, and a prompt's point that waits for it says how late it started.
   */
  private gc(real: string, repo: string): void {
    if (this.gcRunning.has(repo)) return;
    try { fs.writeFileSync(path.join(repo, 'cw-gc'), String(this.clock()), { mode: 0o600 }); } catch { return; }
    const run = this.queue(real, async () => {
      if (!lstatOr(repo)) return;
      const work = lstatOr(real)?.isDirectory() ? real : this.dir;
      await this.git(repo, work, ['gc', '--prune=2.hours.ago', '--quiet'], { timeout: 300_000 });
    }).then(() => undefined, () => undefined).finally(() => { this.gcRunning.delete(repo); this.usage.delete(repo); });
    this.gcRunning.set(repo, run);
  }

  /** gc at most once per `every` (a day; an hour after old points were pruned). */
  private maybeGc(real: string, every = GC_EVERY_MS) {
    const repo = this.repoOf(real);
    const last = lstatOr(path.join(repo, 'cw-gc'))?.mtimeMs ?? 0;
    if (Date.now() - last < every) return;
    this.gc(real, repo);
  }

  /** Every repository: drop points over 48 hours old; a repository with none left, for a folder switched off, goes. */
  async pruneAll(): Promise<void> {
    for (const repo of this.repos()) {
      let real = '';
      try { real = fs.readFileSync(path.join(repo, 'cw-folder'), 'utf8').trim(); } catch { continue; }
      if (!path.isAbsolute(real) || this.repoOf(real) !== repo) continue;
      await this.queue(real, async () => {
        // git runs in the project folder; one that is gone is pruned from CodeWorks' own folder instead.
        const work = lstatOr(real)?.isDirectory() ? real : this.dir;
        await this.pruneRefs(work, repo).catch(() => undefined);
        await this.pruneOrphanStarter(real, work, repo).catch(() => undefined);
        const left = await this.pointsIn(work, repo).catch(() => null);
        if (left && !left.length && !this.readSkips(repo).length && !this.isEnabled(real)) {
          fs.rmSync(repo, { recursive: true, force: true });
          fs.rmSync(repo.replace(/\.git$/, '.db'), { recursive: true, force: true });
          this.usage.delete(repo);
        }
      });
      if (lstatOr(repo)) this.maybeGc(real);
    }
  }

  /**
   * A starter is pinned only while its folder is a project that may have points: once the folder is gone, moved, or no
   * longer a project (or refused), the first sighting is noted (cw-starter-orphan), and after STARTER_ORPHAN_MS the
   * starter is dropped, so a pinned point never stays in the shared store for good. A folder that comes back in time
   * clears the note. Call inside the folder's queue.
   */
  private async pruneOrphanStarter(real: string, work: string, repo: string): Promise<void> {
    const stamp = path.join(repo, 'cw-starter-orphan');
    const starters = (await this.pointsIn(work, repo)).filter((p) => p.reason === 'starter');
    let orphan: boolean;
    try { orphan = !lstatOr(real)?.isDirectory() || fs.realpathSync(real) !== real || this.refusedWhy(real) !== null; } catch { orphan = true; }
    if (!orphan || !starters.length) { try { fs.unlinkSync(stamp); } catch { /* none */ } return; }
    let since = Number.NaN;
    try { since = Number(fs.readFileSync(stamp, 'utf8').trim()); } catch { /* first sighting */ }
    if (!Number.isFinite(since)) { fs.writeFileSync(stamp, String(this.clock()), { mode: 0o600 }); return; }
    if (this.clock() - since < STARTER_ORPHAN_MS) return;
    await this.deletePoints(work, repo, starters);
    try { fs.unlinkSync(stamp); } catch { /* gone */ }
    this.maybeGc(real, GC_AFTER_PRUNE_MS);
  }

  /* ---------------- what differs ---------------- */

  /** The files that differ between two trees: per path, how, and the point's side (mode and blob) for putting it back. */
  private async diffTrees(real: string, repo: string, then: string, now: string, scratch?: Scratch): Promise<Row[]> {
    const key = `${then}..${now}`;
    const hit = this.diffCache.get(key);
    if (hit) return hit;
    const out = nul((await this.git(repo, real, ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', then, now], scratch ? { env: scratch.env } : {})).stdout);
    const rows: Row[] = [];
    for (let i = 0; i + 1 < out.length; i += 2) {
      const m = /^:(\d{6}) (\d{6}) ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) ([A-Z])/.exec(out[i]);
      if (!m) continue;
      // A git repository inside the project (recorded as a link to it) is left as it is.
      if (m[1] === '160000' || m[2] === '160000') continue;
      const status: ChangeStatus = m[5] === 'A' ? 'added-since' : m[5] === 'D' ? 'removed-since' : 'changed';
      rows.push({ path: out[i + 1], status, mode: m[1], sha: m[3] });
    }
    if (this.diffCache.size > 500) this.diffCache.delete(this.diffCache.keys().next().value as string);
    this.diffCache.set(key, rows);
    return rows;
  }

  /** The point's list of what was on disk but not recorded then, or null for a point without one. */
  private async unrecOf(real: string, repo: string, p: Point): Promise<{ files: Set<string>; dirs: string[] } | null> {
    const key = `${repo}:${p.id}`;
    if (this.unrecCache.has(key)) return this.unrecCache.get(key)!;
    let v: { files: Set<string>; dirs: string[] } | null = null;
    try {
      const all = nul((await this.git(repo, real, ['cat-file', 'blob', `refs/unrec/${p.id}`], { timeout: 60_000 })).stdout);
      v = { files: new Set(all.filter((x) => !x.endsWith('/'))), dirs: all.filter((x) => x.endsWith('/')) };
    } catch { /* an older point: none */ }
    if (this.unrecCache.size > 200) this.unrecCache.delete(this.unrecCache.keys().next().value as string);
    this.unrecCache.set(key, v);
    return v;
  }

  /** The folder inside the project, holding `rel`, that is a git repository of its own now, or null. */
  private nestedRepoOf(real: string, rel: string): string | null {
    const parts = rel.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      if (lstatOr(path.join(real, d, '.git'))) return d;
    }
    return null;
  }

  /**
   * Why putting back this row would leave it alone, or undefined:
   *   - anything inside a folder that is a git repository of its own now is never written or deleted;
   *   - "deleted since" means only "not recorded now": when it is on disk (ignored now, over 5 MB, in another
   *     repository), writing the old copy over it would destroy a file no point holds;
   *   - "new since" means only "not recorded then": a file is deleted only when the point's own list of what it left
   *     unrecorded (ignored, over 5 MB, another repository) doesn't hold it. A point without that list (taken before
   *     it existed) falls back to: not deleted when unchanged since the point, or under the dist/build/vendor rule then.
   */
  private async leftAloneWhy(real: string, repo: string, p: Point, r: Row): Promise<string | undefined> {
    if (this.nestedRepoOf(real, r.path)) return INSIDE_REPO;
    const st = (() => { try { return lstatOr(path.join(this.parentOf(real, r.path, false), path.basename(r.path))); } catch { return null; } })();
    if (r.status === 'removed-since') return st && !st.isDirectory() ? NOT_RECORDED_NOW : undefined;
    if (r.status === 'added-since' && st) {
      const list = await this.unrecOf(real, repo, p);
      if (list) {
        if (list.files.has(r.path) || list.dirs.some((d) => r.path.startsWith(d))) return NOT_RECORDED_THEN;
      } else {
        if (st.mtimeMs <= p.at && st.ctimeMs <= p.at) return NOT_RECORDED_THEN;
        if (p.ng && NO_GITIGNORE_OUT.some((d) => r.path.startsWith(d.slice(1)))) return NOT_RECORDED_THEN;
      }
    }
    return undefined;
  }

  /** The tree of the files as they are now, without making a point (null when too much is new to record). */
  private async nowTree(real: string, repo: string, scratch?: Scratch): Promise<string | null> {
    const st = await this.stage(real, repo, MAX_NEW, scratch);
    return 'tree' in st ? st.tree : null;
  }

  /**
   * Run `fn` with the store as it is, or (switch off) with a throwaway index and object folder (Scratch), so looking at
   * a point with the switch off records nothing in the store. Call inside the folder's queue.
   */
  private async viewing<T>(real: string, repo: string, fn: (scratch?: Scratch) => Promise<T>): Promise<T> {
    if (this.isEnabled(real)) return fn();
    const dir = path.join(repo, `cw-scratch-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(path.join(dir, 'objects'), { recursive: true, mode: 0o700 });
    try {
      const index = path.join(dir, 'index');
      // The copy keeps the index's own time, rounded down to the second. Git trusts a file's size and time only when the
      // file is older than its index; a copy dated now would make a file rewritten in the point's second, at the same
      // size, look unchanged. An earlier time only makes git check more files' contents.
      const src = path.join(repo, 'cw-index');
      const st = lstatOr(src);
      if (st) {
        fs.copyFileSync(src, index);
        const at = Math.floor(st.mtimeMs / 1000);
        fs.utimesSync(index, at, at);
      }
      return await fn({ env: { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: path.join(dir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(repo, 'objects') } });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  /**
   * GET /api/restore: the switch and the points, newest first. "N files differ from now" is worked out only while the
   * switch is on: with it off, opening the tab records nothing.
   */
  async list(folder: unknown): Promise<Listing> {
    const bad = pathProblem(folder);
    if (bad) throw fail(400, bad);
    let real: string;
    try { real = this.folderOf(folder); } catch (e) {
      if (e instanceof HttpError && e.statusCode === 403) return { folder: String(folder), enabled: false, refused: e.message, points: [] };
      throw e;
    }
    const enabled = this.isEnabled(real);
    if (!this.hasRepo(real)) return { folder: real, enabled, points: [] };
    return this.queue(real, async () => {
      const repo = this.repoOf(real);
      await this.pruneRefs(real, repo);
      // The starter has its own row (the reset-starter feature), never one in this list.
      const pts = (await this.pointsIn(real, repo)).filter((p) => p.reason !== 'starter');
      const now = pts.length && enabled ? await this.nowTree(real, repo) : null;
      const listed: ListedPoint[] = [];
      for (const p of pts) {
        listed.push({
          id: p.id, at: p.at, reason: p.reason, text: p.text, changed: now ? (await this.diffTrees(real, repo, p.tree, now)).length : null,
          ...(p.lateMs && p.lateMs > LATE_MS ? { lateMs: p.lateMs } : {}),
          ...(p.sessionId ? { sessionId: p.sessionId } : {}),
        });
      }
      for (const s of this.readSkips(repo)) listed.push({ id: s.id, at: s.at, reason: s.reason, text: s.text, changed: null, skipped: s.skipped, ...(typeof s.sessionId === 'string' ? { sessionId: s.sessionId } : {}) });
      listed.sort((a, b) => b.at - a.at);
      // Only messages whose point is still kept.
      const ids = new Set(pts.map((p) => p.id));
      const same = this.readSame(repo).filter((x) => ids.has(x.point));
      return { folder: real, enabled, points: listed, ...(same.length ? { same } : {}), ...(pts.length && enabled && !now ? { note: 'Over 200 MB of files are new since the newest point, so CodeWorks can\'t compare the points with now.' } : {}) };
    });
  }

  private async pointOf(real: string, repo: string, id: unknown): Promise<Point> {
    if (typeof id !== 'string' || !/^\d{1,16}$/.test(id)) throw fail(400, 'That is not a restore point.');
    const p = (await this.pointsIn(real, repo)).find((x) => x.id === id);
    if (!p) throw fail(404, `That restore point is gone (points are kept about ${Math.round(restoreKeepMs() / 3600_000)} hours).`);
    return p;
  }

  /**
   * One point's own facts (when, why, whose), without comparing anything with the files now: for a caller that must know a
   * point's owner before it shows the point (the Replay window). Null when the folder has no such point.
   */
  async pointMeta(folder: unknown, id: unknown): Promise<{ id: string; at: number; reason: PointReason; sessionId?: string } | null> {
    if (typeof id !== 'string' || !/^\d{1,16}$/.test(id)) throw fail(400, 'That is not a restore point.');
    const real = this.folderOf(folder);
    if (!this.hasRepo(real)) return null;
    return this.queue(real, async () => {
      const p = (await this.pointsIn(real, this.repoOf(real))).find((x) => x.id === id);
      return p ? { id: p.id, at: p.at, reason: p.reason, ...(p.sessionId ? { sessionId: p.sessionId } : {}) } : null;
    });
  }

  /** GET /api/restore/changes: each file that differs between the point and the files now, and which are left alone. */
  async changes(folder: unknown, id: unknown): Promise<Change[]> {
    const real = this.folderOf(folder);
    if (!this.hasRepo(real)) throw fail(404, 'This project has no restore points.');
    return this.queue(real, async () => {
      const repo = this.repoOf(real);
      const p = await this.pointOf(real, repo, id);
      return this.viewing(real, repo, async (scratch) => {
        const now = await this.nowTree(real, repo, scratch);
        if (!now) throw fail(409, "Over 200 MB of files are new since then, so CodeWorks can't compare this point with now.");
        const out: Change[] = [];
        for (const r of await this.diffTrees(real, repo, p.tree, now, scratch)) {
          const why = await this.leftAloneWhy(real, repo, p, r);
          out.push({ path: r.path, status: r.status, ...(why ? { leftAlone: why } : {}) });
        }
        return out;
      });
    });
  }

  /* ---------------- reading and writing files safely ---------------- */

  /**
   * The real folder holding `rel` inside the project: every folder on the way is a real folder (never a link, never a
   * file), made when `made` is given (0755; each made one is added to it, so a failed write can remove them).
   */
  private parentOf(real: string, rel: string, create: boolean, made?: string[]): string {
    let cur = real;
    for (const part of rel.split('/').slice(0, -1)) {
      const next = path.join(cur, part);
      let st = lstatOr(next);
      if (!st && create) {
        fs.mkdirSync(next, { mode: 0o755 });
        fs.chmodSync(next, 0o755); // CodeWorks runs with umask 077; a folder it puts back is an ordinary one
        made?.push(next);
        st = lstatOr(next);
      }
      if (!st) throw fail(404, `${path.relative(real, next)} doesn't exist.`);
      if (st.isSymbolicLink()) throw fail(400, `${path.relative(real, next)} is a link; CodeWorks never puts files back through a link.`);
      if (!st.isDirectory()) throw fail(409, `${path.relative(real, next)} is a file now, where a folder was.`);
      if (lstatOr(path.join(next, '.git'))) throw fail(409, INSIDE_REPO); // another git repository's files are never touched
      cur = next;
    }
    let realCur: string;
    try { realCur = fs.realpathSync(cur); } catch { throw fail(404, 'That folder is gone.'); }
    if (realCur !== cur || !within(realCur, real)) throw fail(400, 'That path leads outside the project.');
    return cur;
  }

  private async blob(real: string, repo: string, sha: string): Promise<Buffer> {
    return (await this.git(repo, real, ['cat-file', 'blob', sha], { timeout: 60_000 })).stdout;
  }

  /** The point's entry for one path: its mode and blob, or null when the point hasn't got it. */
  private async entryAt(real: string, repo: string, commit: string, rel: string): Promise<{ mode: string; sha: string } | null> {
    const out = nul((await this.git(repo, real, ['ls-tree', '-z', '--full-tree', commit, '--', rel])).stdout);
    for (const row of out) {
      const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t([\s\S]*)$/.exec(row);
      if (m && m[4] === rel && m[2] === 'blob') return { mode: m[1], sha: m[3] };
    }
    return null;
  }

  /** GET /api/restore/file: the file at the point and now, for the comparison (512 KB each at most). */
  async file(folder: unknown, id: unknown, relIn: unknown): Promise<FileCompare> {
    const real = this.folderOf(folder);
    const rel = cleanRel(relIn);
    if (!this.hasRepo(real)) throw fail(404, 'This project has no restore points.');
    return this.queue(real, async () => {
      const repo = this.repoOf(real);
      const p = await this.pointOf(real, repo, id);
      const row = await this.viewing(real, repo, async (scratch) => {
        const now = await this.nowTree(real, repo, scratch);
        return now ? (await this.diffTrees(real, repo, p.tree, now, scratch)).find((r) => r.path === rel) : undefined;
      });
      const at = await this.entryAt(real, repo, p.commit, rel);
      const out: FileCompare = { path: rel, then: '', now: '', language: languageFor(rel), status: row?.status ?? 'same' };
      const show = (buf: Buffer, side: 'then' | 'now') => {
        if (buf.length > VIEW_MAX) { out.tooLarge = true; return; }
        if (looksBinary(buf)) { out.binary = true; return; }
        out[side] = buf.toString('utf8');
      };
      if (at) {
        const buf = await this.blob(real, repo, at.sha);
        if (at.mode === '120000') { out.link = true; out.then = `(a link to ${buf.toString('utf8')})`; } else show(buf, 'then');
      }
      let parent: string | null = null;
      try { parent = this.parentOf(real, rel, false); } catch { /* not there now */ }
      const st = parent ? lstatOr(path.join(parent, path.basename(rel))) : null;
      if (parent && st?.isSymbolicLink()) { out.link = true; out.now = `(a link to ${fs.readlinkSync(path.join(parent, path.basename(rel)))})`; }
      else if (parent && st?.isFile()) {
        if (st.size > VIEW_MAX) out.tooLarge = true;
        else {
          const fd = fs.openSync(path.join(parent, path.basename(rel)), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          try { show(fs.readFileSync(fd), 'now'); } finally { fs.closeSync(fd); }
        }
      }
      if (out.binary || out.tooLarge) { out.then = ''; out.now = ''; }
      return out;
    });
  }

  /**
   * Write the point's version of `rel` back: a temp file in the same folder, its mode, then a rename over the old one.
   * `sig`: the file as it was when the restore began; a file that changed since is left alone. `recreate`: the file was
   * deleted since the point, so anything there now (not recorded) is left alone.
   */
  private async writeBack(real: string, repo: string, r: Row, sig: string | undefined, recreate: boolean): Promise<void> {
    if (r.mode === '160000') throw fail(400, 'That is a git repository inside the project; it is left as it is.');
    const made: string[] = [];
    const tmpName = `.cw-restore-${crypto.randomBytes(6).toString('hex')}`;
    let tmp = '';
    try {
      const parent = this.parentOf(real, r.path, true, made);
      const target = path.join(parent, path.basename(r.path));
      let cur = lstatOr(target);
      if (sig !== undefined && sigOf(cur) !== sig) throw fail(409, 'It changed while the restore was running, so it was left alone.');
      if (recreate && cur && !cur.isDirectory()) throw fail(409, NOT_RECORDED_NOW);
      if (cur?.isDirectory()) {
        try { fs.rmdirSync(target); } catch { throw fail(409, 'A folder with files in it is there now.'); }
        cur = null;
      }
      const uid = process.getuid?.() ?? -1;
      if (cur && !cur.isSymbolicLink() && uid >= 0 && cur.uid !== uid) throw fail(409, 'That file belongs to another user, so CodeWorks leaves it alone.');
      const data = await this.blob(real, repo, r.sha);
      tmp = path.join(parent, tmpName);
      if (r.mode === '120000') fs.symlinkSync(data.toString('utf8'), tmp);
      else {
        const exec = r.mode === '100755';
        // Keep the file's own permissions; only the "can run" bits follow the point (git keeps nothing else).
        let perm = cur?.isFile() ? cur.mode & 0o7777 : 0o644;
        perm = exec ? perm | ((perm & 0o444) >> 2) : perm & ~0o111;
        const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
        try {
          fs.writeFileSync(fd, data);
          fs.fchmodSync(fd, perm);
          if (cur?.isFile()) { try { fs.fchownSync(fd, cur.uid, cur.gid); } catch { /* another group: keep CodeWorks' */ } }
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
      }
      // Checked again right before the rename: never through a link put there meanwhile, never over a file that changed.
      if (fs.realpathSync(parent) !== parent) throw fail(400, 'That path leads outside the project.');
      if (sig !== undefined && sigOf(lstatOr(target)) !== sigOf(cur)) throw fail(409, 'It changed while the restore was running, so it was left alone.');
      fs.renameSync(tmp, target);
    } catch (e) {
      if (tmp) { try { fs.unlinkSync(tmp); } catch { /* not made */ } }
      for (const d of made.reverse()) { try { fs.rmdirSync(d); } catch { /* not empty */ } }
      throw e;
    }
  }

  /** Delete a file that is new since the point (only ever one the recorder records: it is in the tree of now). */
  private remove(real: string, rel: string, sig: string | undefined) {
    const parent = this.parentOf(real, rel, false);
    const target = path.join(parent, path.basename(rel));
    const st = lstatOr(target);
    if (!st) return;
    if (sig !== undefined && sigOf(st) !== sig) throw fail(409, 'It changed while the restore was running, so it was left alone.');
    if (st.isDirectory()) throw fail(409, 'That is a folder now.');
    const uid = process.getuid?.() ?? -1;
    if (!st.isSymbolicLink() && uid >= 0 && st.uid !== uid) throw fail(409, 'That file belongs to another user, so CodeWorks leaves it alone.');
    fs.unlinkSync(target);
  }

  /**
   * POST /api/restore: first a "before-restore" point (always, so this can be undone), then put back the files the owner
   * confirmed (`paths`: each a path, or {path, status} as the dialog showed it; none: every file that differs, for
   * callers other than the window). Changed and deleted ones are written from the point; new ones are deleted. A file
   * whose state isn't what the dialog showed, or that isn't recorded now or then, is left alone and reported.
   */
  async restore(folder: unknown, id: unknown, paths?: unknown, opts: PutBackOptions = {}): Promise<RestoreResult> {
    return this.putBack(folder, id, paths, false, opts);
  }

  /**
   * The Rewind rail's "Start a new session from here" (fork half): write a point's files into `dest`, a new own
   * copy of this project that CodeWorks just made (features/own-copies), never the project itself, so the session working
   * in the project is left alone. Every file the point recorded is written over what the copy has, the same way restore()
   * writes one (no link followed on the way, nothing outside `dest`, never into a git repository inside it, a nested
   * repository's entry left as it is); `dest` must be a real folder that is not the project and not inside it, and the
   * folder of an own copy recorded for this project. Files the
   * copy has that the point lacks stay (the point never recorded ignored or large files, so their absence there says
   * nothing): `pointPaths` lets the caller list them. Nothing is written into the project and no point is taken.
   */
  async copyPointInto(folder: unknown, id: unknown, dest: string): Promise<{ written: number; failed: Array<{ path: string; why: string }>; pointPaths: Set<string> }> {
    const real = this.folderOf(folder);
    let realDest: string;
    try { realDest = fs.realpathSync(dest); } catch { throw fail(404, "The new copy's folder is gone."); }
    if (realDest !== path.resolve(dest) || !lstatOr(realDest)?.isDirectory() || within(realDest, real) || within(real, realDest)) throw fail(400, "The new copy's folder must be its own real folder, outside the project.");
    // Only into an own copy CodeWorks recorded of this very project (features/own-copies/record.ts), the folder itself.
    const rec = ownCopyAt(realDest);
    if (!rec || rec.path !== realDest || rec.project !== real) throw fail(400, "That folder isn't an own copy of this project, so nothing was written there.");
    if (!this.hasRepo(real)) throw fail(404, 'This project has no restore points.');
    return this.queue(real, async () => {
      const repo = this.repoOf(real);
      const p = await this.pointOf(real, repo, id);
      const listed = nul((await this.git(repo, real, ['ls-tree', '-r', '-z', '--full-tree', p.tree], { timeout: 60_000 })).stdout);
      const result = { written: 0, failed: [] as Array<{ path: string; why: string }>, pointPaths: new Set<string>() };
      const inPoint = result.pointPaths;
      for (const line of listed) {
        const m = /^(\d{6}) (blob|commit) ([0-9a-f]{40,64})\t([\s\S]+)$/.exec(line);
        if (!m) continue;
        const [, mode, , sha, rel] = m;
        inPoint.add(rel);
        let clean: string;
        try { clean = cleanRel(rel); } catch { result.failed.push({ path: rel, why: 'CodeWorks never writes a path like that.' }); continue; }
        if (mode === '160000') continue; // a repository inside the project: the copy has its own checkout of it, or none
        try { await this.writeBack(realDest, repo, { path: clean, status: 'changed', mode, sha }, undefined, false); result.written++; } catch (e) { result.failed.push({ path: clean, why: (e as Error).message }); }
      }
      return result;
    });
  }

  /**
   * POST /api/reset-starter/reset (the reset-starter feature): put the project back to its starter, exactly as restore()
   * does (the before-restore point first, the same compare, leftAloneWhy, the changed-meanwhile checks), with one step
   * more, after the list is settled and before any write: every file the reset will overwrite or delete is copied into
   * a new side folder, <project>/.codeworks/reset/<date-time>/, keeping its path. A file that can't be copied is left
   * alone. `id` is the starter the window showed: a starter replaced meanwhile is refused (409). Whether resetting is
   * allowed is the feature's to decide before it calls this.
   */
  async resetToStarter(folder: unknown, id: unknown, paths?: unknown): Promise<ResetResult> {
    return this.putBack(folder, id, paths, true) as Promise<ResetResult>;
  }

  private async putBack(folder: unknown, id: unknown, paths: unknown, reset: boolean, opts: PutBackOptions = {}): Promise<RestoreResult | ResetResult> {
    const real = this.folderOf(folder);
    let wanted: Map<string, ChangeStatus | undefined> | null = null;
    if (paths !== undefined && paths !== null) {
      if (!Array.isArray(paths) || paths.length === 0 || paths.length > 5000) throw fail(400, 'paths must be a list of files.');
      wanted = new Map();
      for (const x of paths) {
        if (x && typeof x === 'object') {
          const o = x as { path?: unknown; status?: unknown };
          const st = STATUSES.find((s) => s === o.status);
          if (o.status !== undefined && !st) throw fail(400, 'That is not a file status.');
          wanted.set(cleanRel(o.path), st);
        } else wanted.set(cleanRel(x), undefined);
      }
    }
    if (!this.hasRepo(real)) throw fail(404, 'This project has no restore points.');
    return this.queue(real, async () => {
      const repo = this.repoOf(real);
      const p = await this.pointOf(real, repo, id);
      if (!reset && p.reason === 'starter') throw fail(409, STARTER_ONLY_BY_RESET);
      if (reset && (p.reason !== 'starter' || (await this.starterIn(real, repo))?.id !== p.id)) throw fail(409, 'That point is not the starter now (it was marked again). Look at the list again.');
      // A caller's own last check, in the folder's queue just before anything is written (the Rewind rail: nobody working).
      const no = opts.stillOk?.(p);
      if (no) throw fail(409, no);
      // The confirmed files as they are before anything happens: one that changes after this is left alone.
      const sigs = new Map<string, string>();
      const sigNow = (rel: string) => { try { return sigOf(lstatOr(path.join(this.parentOf(real, rel, false), path.basename(rel)))); } catch { return 'none'; } };
      for (const w of wanted?.keys() ?? []) sigs.set(w, sigNow(w));
      const when = new Date(p.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const count = wanted ? wanted.size : 0;
      const what = wanted ? (count === 1 ? [...wanted.keys()][0] : `${count} files`) : 'everything';
      const before = await this.takeNow(real, { reason: 'before-restore', text: reset ? `Before resetting ${what} to the starter` : `Before putting back ${what} from the point of ${when}` },
        { force: true, budget: MAX_BEFORE_RESTORE });
      if (!('id' in before)) {
        const why = before.skipped.replace(/^Skipped: /, '');
        throw fail(409, `Nothing was put back: CodeWorks couldn't first keep a copy of the files as they are now, so the restore couldn't be undone. Why: ${why.charAt(0).toUpperCase()}${why.slice(1)}`);
      }
      const rows = await this.diffTrees(real, repo, p.tree, before.tree);
      const byPath = new Map(rows.map((r) => [r.path, r]));
      const result: RestoreResult = { restored: [], left: [], failed: [], same: [], undoId: before.id };
      let todo: Row[] = rows;
      if (wanted) {
        todo = [];
        for (const [w, expect] of wanted) {
          const r = byPath.get(w);
          if (!r) { if (expect) result.left.push({ path: w, why: CHANGED_MEANWHILE }); else result.same.push(w); continue; }
          if (expect && expect !== r.status) { result.left.push({ path: w, why: CHANGED_MEANWHILE }); continue; }
          todo.push(r);
        }
      }
      // Every path git lists is checked like one the owner sent (never .git, .codeworks or anything outside the folder).
      const safe = (r: { path: string }) => { try { cleanRel(r.path); return true; } catch { return false; } };
      const go: Row[] = [];
      for (const r of todo) {
        if (!safe(r)) { result.failed.push({ path: r.path, why: 'CodeWorks never puts back a path like that.' }); continue; }
        const why = await this.leftAloneWhy(real, repo, p, r);
        if (why) { result.left.push({ path: r.path, why }); continue; }
        go.push(r);
      }
      let aside: string | null = null;
      if (reset) {
        // Before any write: copy aside every file the reset will overwrite or delete. One that can't be copied is left
        // alone (never destroyed uncopied); one that changes after its copy is refused by writeBack/remove (its sig).
        const kept: Row[] = [];
        let dir: string | null = null;
        const made: string[] = [];
        for (const r of go) {
          if (r.status === 'removed-since') { kept.push(r); continue; } // re-created: nothing is there to lose
          try {
            const sig = this.copyAside(real, r.path, () => (dir ??= this.makeAside(real)), made);
            if (!sigs.has(r.path)) sigs.set(r.path, sig);
            kept.push(r);
          } catch (e) { result.left.push({ path: r.path, why: NO_COPY((e as Error).message.replace(/\.$/, '')) }); }
        }
        if (dir) {
          // Every copy is on disk before anything is deleted or written over: each file was flushed as it was written;
          // now the folders that name them (deepest first), the side folder, and the folder holding it.
          const asideDir: string = dir;
          const sync = (d: string) => { const fd = fs.openSync(d, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
          try {
            for (const d of [...made].sort((a, b) => b.length - a.length)) sync(d);
            sync(asideDir);
            sync(path.dirname(asideDir));
          } catch (e) {
            // Not certain the copies are kept: nothing is changed.
            for (const r of kept) if (r.status !== 'removed-since') result.left.push({ path: r.path, why: NO_COPY(`the copies couldn't be flushed to disk: ${(e as Error).message}`) });
            kept.splice(0, kept.length, ...kept.filter((r) => r.status === 'removed-since'));
          }
          aside = path.relative(real, asideDir);
          this.excludeAside(real);
        }
        go.length = 0;
        go.push(...kept);
      }
      // Deletions first (deepest first), so a file new since the point never blocks a folder the point had there.
      const dels = go.filter((r) => r.status === 'added-since').sort((a, b) => b.path.split('/').length - a.path.split('/').length);
      for (const r of dels) {
        try { this.remove(real, r.path, sigs.get(r.path)); result.restored.push({ path: r.path, action: 'deleted' }); } catch (e) { result.failed.push({ path: r.path, why: (e as Error).message }); }
      }
      for (const r of go.filter((x) => x.status !== 'added-since')) {
        try {
          await this.writeBack(real, repo, r, sigs.get(r.path), r.status === 'removed-since');
          result.restored.push({ path: r.path, action: r.status === 'removed-since' ? 're-created' : 'written back' });
        } catch (e) { result.failed.push({ path: r.path, why: (e as Error).message }); }
      }
      this.maybeGc(real);
      if (result.restored.length) try { this.ctx.bus.emit('restore', { folder: real }); } catch { /* a restore never fails on being counted (Work health hears this topic: features/work-health/service.ts; it is not sent to browsers) */ }
      return reset ? { ...result, aside } : result;
    });
  }

  /* ---------------- the starter (reset-starter feature) ---------------- */

  /** The project's starter, newest first if several were left (only the newest counts). Call inside the queue. */
  private async starterIn(real: string, repo: string): Promise<Point | null> {
    return (await this.pointsIn(real, repo)).find((p) => p.reason === 'starter') ?? null;
  }

  /** The starter and how many files differ from it now (only while the switch is on, like the list). */
  async starterInfo(folder: unknown): Promise<StarterInfo> {
    const bad = pathProblem(folder);
    if (bad) throw fail(400, bad);
    let real: string;
    try { real = this.folderOf(folder); } catch (e) {
      if (e instanceof HttpError && e.statusCode === 403) return { folder: String(folder), enabled: false, refused: e.message, starter: null };
      throw e;
    }
    const enabled = this.isEnabled(real);
    if (!this.hasRepo(real)) return { folder: real, enabled, starter: null };
    return this.queue(real, async () => {
      const repo = this.repoOf(real);
      const p = await this.starterIn(real, repo);
      if (!p) return { folder: real, enabled, starter: null };
      const now = enabled ? await this.nowTree(real, repo) : null;
      return { folder: real, enabled, starter: { id: p.id, at: p.at, text: p.text, changed: now ? (await this.diffTrees(real, repo, p.tree, now)).length : null } };
    });
  }

  /**
   * Mark the project's files as they are now as its starter (a pinned point; the same leave-outs as every point). One
   * per project: with one already there, `replace` must be true, and the old one goes once the new one is taken. Ticks
   * the project's restore points switch, so the row can say how many files differ. Course kit calls this when
   * "Get assignment" makes the project.
   */
  async markStarter(folder: unknown, o: { replace?: boolean; text?: string } = {}): Promise<{ id: string; at: number; replaced: boolean }> {
    const real = this.folderOf(folder);
    return this.queue(real, async () => {
      const repo = await this.ensureRepo(real);
      const had = (await this.pointsIn(real, repo)).filter((p) => p.reason === 'starter');
      if (had.length && !o.replace) throw fail(409, 'This project already has a starter. Marking the files again replaces it.');
      const r = await this.takeNow(real, { reason: 'starter', text: (o.text ?? 'The starter').trim() || 'The starter' }, { force: true });
      if (!('id' in r)) throw fail(409, `No starter was marked. ${r.skipped.replace(/^Skipped: /, '').replace(/^./, (c) => c.toUpperCase())}`);
      await this.deletePoints(real, repo, had);
      if (!this.isEnabled(real)) this.setEnabled(real, true);
      return { id: r.id, at: r.at, replaced: had.length > 0 };
    });
  }

  /** "Remove the starter": `id` is the starter the window showed (a starter marked meanwhile is refused, 409). */
  async removeStarter(folder: unknown, id: unknown): Promise<{ removed: string }> {
    const real = this.folderOf(folder);
    if (!this.hasRepo(real)) throw fail(404, 'This project has no starter.');
    return this.queue(real, async () => {
      const repo = this.repoOf(real);
      const all = (await this.pointsIn(real, repo)).filter((p) => p.reason === 'starter');
      if (!all.length) throw fail(404, 'This project has no starter.');
      if (typeof id !== 'string' || all[0].id !== id) throw fail(409, 'That is not the starter now (it was marked again). Look at the list again.');
      await this.deletePoints(real, repo, all);
      this.maybeGc(real, GC_AFTER_PRUNE_MS); // its files go within the hour
      return { removed: id };
    });
  }

  /** A new side folder for one reset: <project>/.codeworks/reset/<date-time>[-n]/, private, never through a link. */
  private makeAside(real: string): string {
    const step = (dir: string, mode: number) => {
      let st = lstatOr(dir);
      if (!st) { try { fs.mkdirSync(dir, { mode }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; } st = lstatOr(dir); }
      if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${path.relative(real, dir)} is not a plain folder`);
    };
    const cw = path.join(real, '.codeworks');
    step(cw, 0o700);
    step(path.join(real, RESET_ASIDE), 0o700);
    keepCodeworksPrivate(cw, ['reset']);
    const d = new Date(this.clock());
    const two = (n: number) => String(n).padStart(2, '0');
    const name = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
    for (let n = 1; n < 100; n++) {
      const dir = path.join(real, RESET_ASIDE, n === 1 ? name : `${name}-${n}`);
      try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; throw e; }
      if (fs.realpathSync(dir) !== dir) throw new Error('the side folder leads outside the project');
      return dir;
    }
    throw new Error('too many resets in one second');
  }

  /**
   * Copy the file at `rel` as it is now into the side folder (`dirOf` makes the folder the first time), keeping its
   * path: a link is copied as a link, never followed. Returns the file's sig at the copy; throws when it can't be
   * copied, or changed while it was being copied. Nothing there (gone, or a folder): nothing to copy.
   */
  private copyAside(real: string, rel: string, dirOf: () => string, made?: string[]): string {
    const parent = this.parentOf(real, rel, false);
    const src = path.join(parent, path.basename(rel));
    const st = lstatOr(src);
    if (!st || st.isDirectory()) return sigOf(st);
    let destParent = dirOf();
    for (const part of rel.split('/').slice(0, -1)) {
      destParent = path.join(destParent, part);
      if (!lstatOr(destParent)) { fs.mkdirSync(destParent, { mode: 0o700 }); made?.push(destParent); }
      const d = lstatOr(destParent);
      if (!d || d.isSymbolicLink() || !d.isDirectory()) throw new Error('the side folder changed while it was being written');
    }
    const dest = path.join(destParent, path.basename(rel));
    if (st.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(src), dest);
    else if (st.isFile()) {
      // Non-blocking: a pipe put there meanwhile never holds the reset up; fstat proves it is the file looked at.
      const fd = fs.openSync(src, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      let data: Buffer;
      try {
        const fst = fs.fstatSync(fd);
        if (!fst.isFile() || sigOf(fst) !== sigOf(st)) throw new Error('it changed while it was being copied');
        data = fs.readFileSync(fd);
      } finally { fs.closeSync(fd); }
      const out = fs.openSync(dest, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(out, data); fs.fsyncSync(out); } finally { fs.closeSync(out); }
    } else throw new Error('it is not a file or a link');
    if (sigOf(lstatOr(src)) !== sigOf(st)) throw new Error('it changed while it was being copied');
    return sigOf(st);
  }

  /**
   * Keep the side folders out of the student's own commits: add /.codeworks/reset/ to the project's .git/info/exclude
   * (a local file git never commits; no tracked file changes). Only for a plain .git folder; best effort.
   */
  private excludeAside(real: string): void {
    try {
      const gitDir = path.join(real, '.git');
      if (!lstatOr(gitDir)?.isDirectory()) return;
      const info = path.join(gitDir, 'info');
      if (!lstatOr(info)) fs.mkdirSync(info, { mode: 0o755 });
      const ist = lstatOr(info);
      if (!ist || ist.isSymbolicLink() || !ist.isDirectory()) return;
      // One handle for the check, the read and the append: never through a link, never into a file linked elsewhere
      // (a hard link), never a pipe.
      const fd = fs.openSync(path.join(info, 'exclude'), fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o644);
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.nlink > 1 || st.size > 1024 * 1024) return;
        const had = fs.readFileSync(fd, 'utf8');
        const line = `/${RESET_ASIDE}/`;
        if (had.split('\n').some((l) => l.trim() === line)) return;
        fs.writeSync(fd, `${had && !had.endsWith('\n') ? '\n' : ''}# CodeWorks: copies kept by Reset to starter\n${line}\n`);
      } finally { fs.closeSync(fd); }
    } catch { /* best effort: the copies are kept either way */ }
  }

  /* ---------------- the triggers ---------------- */

  /** The project folder a session works in (its launch folder, else where Claude is), when it may have points and has the switch on. */
  private folderForSession(sessionId: string, cwd: string): string | null {
    const v = sessionId ? this.ctx.sessions.get(sessionId) : undefined;
    if (v && boxOfView(v)) return null; // its files are on another box
    const where = (v ? launchFolder(v) : undefined) || cwd;
    if (!where || !path.isAbsolute(where)) return null;
    const pf = projectFolderOf(where, scanRootsOf(this.ctx.settings.get()));
    if (!pf || !this.isEnabled(pf.path) || this.refusedWhy(pf.path)) return null;
    return pf.path;
  }

  /**
   * A prompt was submitted (the UserPromptSubmit hook, before Claude acts on it): take a point. Waits at most
   * PROMPT_WAIT_MS (the point carries on after that, and says how late it started), never throws.
   */
  async onPrompt(body: { session_id?: unknown; cwd?: unknown; prompt?: unknown }): Promise<void> {
    try {
      const askedAt = this.clock();
      if (!Object.keys(this.enabledMap()).length) return;
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';
      if (prompt.startsWith('<task-notification>')) return; // a background job's report, not the owner's prompt
      const sessionId = typeof body.session_id === 'string' ? body.session_id.slice(0, 128) : '';
      const folder = this.folderForSession(sessionId, typeof body.cwd === 'string' ? body.cwd : '');
      if (!folder) return;
      const p = this.take(folder, { reason: 'prompt', text: prompt, askedAt, ...(sessionId ? { sessionId } : {}) }).catch(() => undefined);
      await Promise.race([p, new Promise((r) => setTimeout(r, PROMPT_WAIT_MS).unref())]);
    } catch { /* never into hook ingest */ }
  }

  /** Every event: a step newly ticked in the session's checklist takes a point, with the step as its text. */
  async onEvent(e: CwEvent): Promise<void> {
    if (!e.session_id || !Object.keys(this.enabledMap()).length) return;
    const v = this.ctx.sessions.get(e.session_id);
    const file = v?.taskFile;
    if (!v || !file || !path.isAbsolute(file) || boxOfView(v)) return;
    const st = lstatOr(file);
    if (!st?.isFile() || st.size > 256 * 1024) return;
    const seen = this.lists.get(file);
    if (seen && seen.mtimeMs === st.mtimeMs && seen.size === st.size) return;
    let done: Set<string>;
    try { done = new Set(parseChecklist(fs.readFileSync(file, 'utf8')).steps.filter((s) => s.done).map((s) => s.text)); } catch { return; }
    if (this.lists.size > 300) this.lists.delete(this.lists.keys().next().value as string);
    this.lists.set(file, { mtimeMs: st.mtimeMs, size: st.size, done });
    if (!seen) return; // the first look only notes which steps are ticked already
    const ticked = [...done].filter((t) => !seen.done.has(t));
    if (!ticked.length) return;
    const folder = this.folderForSession(e.session_id, v.cwd);
    if (!folder) return;
    await this.take(folder, { reason: 'step', text: ticked.join(' · '), sessionId: e.session_id }).catch(() => undefined);
  }
}

const byCtx = new WeakMap<object, RestorePoints>();
/** The restore points of this CodeWorks. */
export function restorePoints(ctx: Ctx, o?: RestoreOptions): RestorePoints {
  let r = byCtx.get(ctx);
  if (!r) { r = new RestorePoints(ctx, o); byCtx.set(ctx, r); }
  return r;
}
