import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Ctx } from '../../ctx.js';
import { DATA_DIR, HOME, MODS_DIR, RESTORE_DIR, STATE_DIR } from '../../config.js';
import { FolderProbe } from '../../lib/folderSafety.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { scanRootsOf } from '../../services/projects.js';
import { makePrivateDir } from '../../services/sessions.js';
import { includedProjects, type Included } from './included.js';
import { cleanRecordsCopy } from './recordsCopy.js';
import { runRestic } from './restic.js';
import {
  bucketKey, bucketName, dropPending, keyFile, keysDir, passwordName, promote, readPrivate, readState, repositoryProblem, workDir,
  writePending, writeState, type BackupSettings, type Outcome,
} from './store.js';

/**
 * Backups: one copy of the chosen projects and of CodeWorks' own records into the person's restic repository,
 * the repository kept to the last N copies, and the Restore drill, which proves the newest copy can be put back.
 *  - Set up: the password is made here at random (never from a login). It and the bucket's key are written to pending
 *    private files, restic makes the repository with them, and only then are they put in place under the repository's own
 *    names (one pair of key files per repository, by a hash of its address): pressing set up again never replaces a
 *    working password. Until the person types its last four characters back, set up shows the same password again; after
 *    that it is never shown. Losing it loses the copies (Help says so).
 *  - A folder for the copies is checked on its real path (the nearest folder that exists, with links followed): never
 *    inside or above a project root, the Android apps folder, CodeWorks' data, state, restore or mods folders, or the home
 *    folder; never a locked or skipped folder; empty or missing when it is set up; and on another
 *    drive than CodeWorks' data and every project in the copy.
 *  - CodeWorks' own records go in as a copy made with SQLite's online backup, cleaned in the copy (./recordsCopy.ts): the login
 *    sessions and the clipboard history emptied, and kv rows holding keys or sign-in material dropped (the rest of the activity
 *    record stays in). Never the password hash, its keys, Claude Code's sign-in
 *    files or the browser profile: nothing outside the allow-list is named to restic. Projects are taken with
 *    --one-file-system (another drive mounted inside one is left out); links are stored as links.
 *  - Old copies are cleared with forget --keep-last N (per host and tags), never after a copy with no projects, one much
 *    smaller than the last good one (a sign something went missing), or one where restic couldn't read some files.
 *  - The drill picks the newest copy's id once and uses it for every step: it restores into a throwaway folder in
 *    CodeWorks' state folder (refused when the disk is short), counts its files against the copy's own list, checks the
 *    SQLite copy's integrity, runs restic's check on a part of the stored data, and removes the throwaway folder. It never
 *    touches a live project or database.
 *  - One job at a time. Every outcome, a refusal included, is kept for the card. restic's messages are masked whole and cut.
 * Not yet: dumps of MariaDB databases, and connecting to an existing repository (Help says so).
 */

const HOUR = 3600_000;
const LIMIT = { init: 120_000, backup: 6 * HOUR, forget: HOUR, restore: 6 * HOUR, ls: HOUR, check: 3 * HOUR, stats: 10 * 60_000, snapshots: 10 * 60_000 };
export const STAGE = 'stage';
/** A new copy under this share of the last good one's files is not followed by clearing old copies. */
const SHRINK_GUARD = 0.5;

/** Tests change these: the drive a path is on. */
export const backupDeps = { devOf: (p: string): number => fs.statSync(p).dev };

/** Plain words from restic's own messages, masked whole and cut (never a key, a password or an address's query). */
export const said = (text: string): string => redactThenCut(text.trim(), 600, { lineCut: 'ellipsis' }).text || 'restic gave no reason.';

let busy: string | null = null;
export const busyNow = (): string | null => busy;
/** The run under way's stop switch: turning Backups off (its service's stop, service.ts) stops restic at once. */
let running: AbortController | null = null;
export const stopRunning = (): void => { running?.abort(); };
export const STOPPED = 'Stopped before it finished: Backups was turned off (or CodeWorks was stopping).';
async function oneAtATime<T>(what: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (busy) throw Object.assign(new Error(`Busy: ${busy} is still running. Try again when it finishes.`), { statusCode: 409 });
  busy = what;
  const mine = new AbortController();
  running = mine;
  try { return await fn(mine.signal); } finally { busy = null; if (running === mine) running = null; }
}
/** restic run under that switch: once it is pulled, nothing after the step runs (never a forget or prune). */
const stoppable = (signal: AbortSignal) => async (args: string[], env: Record<string, string>, opts: { timeoutMs: number; onLine?: (line: string) => void }) => {
  if (signal.aborted) throw new Error(STOPPED);
  const r = await runRestic(args, env, { ...opts, signal });
  if (signal.aborted) throw new Error(STOPPED);
  return r;
};

/** restic's environment: only what it needs. `keys` points at pending key files while a repository is being made. */
export function resticEnv(repository: string, keys?: { password: string; bucket?: { keyId: string; secret: string } | null }): Record<string, string> {
  const work = makePrivateDir(workDir());
  const env: Record<string, string> = {
    PATH: '/usr/local/bin:/usr/bin:/bin', HOME: makePrivateDir(path.join(work, 'home')), TMPDIR: makePrivateDir(path.join(work, 'tmp')),
    RESTIC_REPOSITORY: repository, RESTIC_PASSWORD_FILE: keys?.password ?? keyFile(passwordName(repository)),
    RESTIC_CACHE_DIR: makePrivateDir(path.join(work, 'cache')), RESTIC_PROGRESS_FPS: '0.0166',
  };
  if (repository.startsWith('s3:')) {
    const k = keys ? keys.bucket : bucketKey(repository);
    if (k) { env.AWS_ACCESS_KEY_ID = k.keyId; env.AWS_SECRET_ACCESS_KEY = k.secret; }
  }
  return env;
}

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const inside = (p: string, root: string) => p === root || p.startsWith(root + path.sep);
const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** The repository and its password, ready to use, or why not. */
export function ready(s: BackupSettings, ctx: Ctx): { repository: string } {
  if (!s.repository) throw fail(409, 'Choose where the copies go first.');
  const p = repositoryProblem(s.repository);
  if (p) throw fail(400, p);
  const st = readState(ctx);
  if (st.setUpFor !== s.repository || !readPrivate(passwordName(s.repository))) throw fail(409, 'Set up this place for the copies first (Make the recovery password).');
  if (!st.confirmedAt) throw fail(409, "Type the recovery password's last four characters first, to show it is written down.");
  if (s.repository.startsWith('s3:') && !bucketKey(s.repository)) throw fail(409, "Give the bucket's access key first.");
  return { repository: s.repository };
}

/**
 * A folder for the copies, checked on its real path (see the header). `setup`: it must also be missing or empty.
 * `projects`: the projects in the copy, whose drives it must not share (with CodeWorks' data folder's).
 */
export function folderRepositoryProblem(ctx: Ctx, repository: string, opts: { setup?: boolean; projects?: Included[] } = {}): string | null {
  if (repository.startsWith('s3:')) return null;
  const r = path.resolve(repository);
  let near = r;
  for (;;) {
    try { fs.lstatSync(near); break; } catch { const up = path.dirname(near); if (up === near) return 'That folder can\'t be reached.'; near = up; }
  }
  const nearReal = realOr(near);
  const real = path.join(nearReal, path.relative(near, r));
  const s = ctx.settings.get();
  const roots = scanRootsOf(s);
  const places = [...s.projectRoots, ...(s.androidRoot ? [s.androidRoot] : []), ...(roots.apps ?? []).map((a) => a.path), DATA_DIR, STATE_DIR, RESTORE_DIR, MODS_DIR, HOME, keysDir(), workDir()]
    .filter(Boolean).map(realOr);
  if (places.some((p) => inside(real, p) || inside(p, real))) return "The folder for the copies must not be inside or above a project root, CodeWorks' own folders or the home folder.";
  const probe = new FolderProbe();
  for (const p of [nearReal, ...(nearReal === real ? [] : [real])]) {
    if (fs.existsSync(p) && (probe.lockedWhy(p) || probe.skippedWhy(p))) return 'The folder for the copies is a locked or system folder.';
  }
  if (opts.setup && fs.existsSync(real)) {
    let names: string[];
    try { if (!fs.lstatSync(real).isDirectory()) return 'The place for the copies is a file, not a folder.'; names = fs.readdirSync(real); } catch { return "The folder for the copies can't be read."; }
    if (names.length) return 'The folder for the copies must be empty (or not there yet) when it is set up.';
  }
  let dev: number;
  try { dev = backupDeps.devOf(nearReal); } catch { return "The folder for the copies can't be read."; }
  const others = [DATA_DIR, ...(opts.projects ?? []).map((p) => p.path)];
  for (const p of others) { try { if (backupDeps.devOf(p) === dev) return 'The folder for the copies must be on another drive than this server\'s projects and CodeWorks\' data (or use a bucket).'; } catch { /* gone */ } }
  return null;
}

/**
 * Set up: make the password and start the repository with it, then put the keys in place. Asked again before the
 * password is confirmed, it shows the same password; once confirmed, never again.
 */
export async function setUp(ctx: Ctx, s: BackupSettings, bucket?: { keyId?: unknown; secret?: unknown }): Promise<{ password: string; again?: true }> {
  return oneAtATime('Setting up', async () => {
    if (!s.repository) throw fail(409, 'Choose where the copies go first.');
    const st = readState(ctx);
    const have = readPrivate(passwordName(s.repository));
    if (st.setUpFor === s.repository && have) {
      if (st.confirmedAt) throw fail(409, 'This place is set up already. Its recovery password was shown when it was made.');
      return { password: have, again: true };
    }
    if (have) throw fail(409, 'This place already has a recovery password from an earlier setup. Connecting to an existing place is not built yet: choose a new one.');
    const p = repositoryProblem(s.repository) ?? folderRepositoryProblem(ctx, s.repository, { setup: true, projects: includedProjects(ctx, s).included });
    if (p) throw fail(400, p);
    let key: { keyId: string; secret: string } | null = null;
    if (s.repository.startsWith('s3:')) {
      const keyId = typeof bucket?.keyId === 'string' ? bucket.keyId.trim() : '';
      const secret = typeof bucket?.secret === 'string' ? bucket.secret.trim() : '';
      if (!/^[\x21-\x7e]{3,256}$/.test(keyId) || !/^[\x21-\x7e]{8,512}$/.test(secret)) throw fail(400, "Give the bucket's access key and its secret (each one word of plain characters).");
      key = { keyId, secret };
    }
    const password = crypto.randomBytes(24).toString('base64url');
    const pendingPassword = writePending(password);
    const pendingKey = key ? writePending(JSON.stringify(key)) : null;
    try {
      const r = await runRestic(['init'], resticEnv(s.repository, { password: pendingPassword, bucket: key }), { timeoutMs: LIMIT.init });
      if (r.code !== 0) throw fail(502, `The place for the copies couldn't be set up: ${said(r.stderr || r.stdout)}`);
      if (pendingKey) promote(pendingKey, bucketName(s.repository));
      promote(pendingPassword, passwordName(s.repository));
    } finally { dropPending(pendingPassword); if (pendingKey) dropPending(pendingKey); }
    // A new place starts its record fresh: the old place's backups and drills say nothing about this one's copies.
    const gone = { lastAttempt: undefined, lastBackup: undefined, lastGood: undefined, lastDrill: undefined, lastGoodDrill: undefined, baselineFiles: undefined, held: undefined, heldFiles: undefined };
    writeState(ctx, { ...readState(ctx), ...gone, setUpFor: s.repository, confirmedAt: undefined });
    return { password };
  });
}

/** The person types the last four characters back. */
export function confirmKey(ctx: Ctx, repository: string, last4: unknown): { confirmed: true } {
  const pw = repository ? readPrivate(passwordName(repository)) : null;
  if (!pw || readState(ctx).setUpFor !== repository) throw fail(409, 'There is no recovery password for this place yet.');
  const a = Buffer.from(typeof last4 === 'string' ? last4 : '');
  const b = Buffer.from(pw.slice(-4));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw fail(400, "Those aren't the password's last four characters.");
  writeState(ctx, { ...readState(ctx), confirmedAt: Date.now() });
  return { confirmed: true };
}

/**
 * CodeWorks' own records, as one SQLite file made with the online backup, then cleaned in the copy (./recordsCopy.ts): logins
 * and clipboard history emptied, kv secrets dropped. A copy
 * that can't be cleaned fails the backup (the stage folder, with the file, is removed by the caller), never goes in uncleaned.
 */
async function stageRecords(ctx: Ctx, stage: string): Promise<void> {
  const file = path.join(stage, 'codeworks.db');
  await ctx.db.backup(file);
  fs.chmodSync(file, 0o600);
  const copy = new Database(file);
  try { cleanRecordsCopy(copy); } catch (e) { throw new Error(`CodeWorks' records couldn't be cleaned for the copy, so no copy was made: ${(e as Error).message.slice(0, 160)}`, { cause: e }); } finally { copy.close(); }
}

function freshStage(): string {
  const stage = path.join(makePrivateDir(workDir()), STAGE);
  removeOwnTree(stage);
  return makePrivateDir(stage);
}

/**
 * Remove one of our own throwaway trees (a staging copy, a drill, an export) and say whether it went. Just before, the path
 * to it is checked again with makePrivateDir (no part of it may be a link: a folder swapped for one would send the removal
 * somewhere else) and the tree itself must be a real folder; if either fails, nothing is removed. Its folders are first made
 * writable (a copy may bring back read-only ones), each opened with O_NOFOLLOW|O_DIRECTORY and changed through its own
 * descriptor, so a link is never followed.
 */
export function removeOwnTree(dir: string): boolean {
  try {
    makePrivateDir(path.dirname(dir));
    const top = fs.lstatSync(dir);
    if (top.isSymbolicLink() || !top.isDirectory()) return false;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    console.error(`CodeWorks backups: ${dir} was not removed: ${(e as Error).message}`);
    return false;
  }
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let fd: number;
    try { fd = fs.openSync(d, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); } catch { continue; }
    try { fs.fchmodSync(fd, 0o700); } catch { /* left as is */ } finally { fs.closeSync(fd); }
    let names: fs.Dirent[] = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { /* left as is */ }
    for (const e of names) if (e.isDirectory()) stack.push(path.join(d, e.name));
  }
  // The walk above can take minutes on a big tree: check the path again right before the removal itself.
  try {
    makePrivateDir(path.dirname(dir));
    const t = fs.lstatSync(dir);
    if (t.isSymbolicLink() || !t.isDirectory()) return false;
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    console.error(`CodeWorks backups: ${dir} was not removed: ${(e as Error).message}`);
    return false;
  }
  return true;
}

/** Export folders being written or sent now: the leftovers sweep never touches them. */
export const liveExports = new Set<string>();

/** At the service's start and each minute while nothing runs: what a stopped run left in CodeWorks' own work folder (a staging copy, a drill, an export). */
export function clearLeftovers(olderThanMs = 10 * 60_000, now = Date.now()): string[] {
  const gone: string[] = [];
  // Never while a backup, a drill or a setup is running (its own folders are in use).
  if (busyNow()) return gone;
  let wd: string;
  let names: string[];
  try { wd = makePrivateDir(workDir()); names = fs.readdirSync(wd); } catch { return gone; }
  for (const n of names) {
    if (n !== STAGE && !/^(drill|export)-[0-9a-f]{12}$/.test(n)) continue;
    const p = path.join(wd, n);
    if (liveExports.has(p)) continue;
    try { if (now - fs.lstatSync(p).mtimeMs < olderThanMs) continue; } catch { continue; }
    if (removeOwnTree(p)) gone.push(n);
  }
  return gone;
}

type BackupResult = Outcome & { projects: Included[]; left: Array<{ name: string; why: string }> };

/** One backup now: the records' copy and the chosen projects, then the repository kept to the last N. Every outcome is kept. */
export async function backupNow(ctx: Ctx, s: BackupSettings, now = Date.now()): Promise<BackupResult> {
  const record = (out: Outcome) => { const st = readState(ctx); writeState(ctx, { ...st, lastAttempt: now, lastBackup: out, ...(out.ok ? { lastGood: out } : {}) }); };
  const { included, left } = includedProjects(ctx, s);
  let repository: string;
  try {
    repository = ready(s, ctx).repository;
    const folderWhy = folderRepositoryProblem(ctx, repository, { projects: included });
    if (folderWhy) throw fail(400, folderWhy);
  } catch (e) {
    if ((e as { statusCode?: number }).statusCode !== 409 || readState(ctx).confirmedAt) record({ at: now, ok: false, why: (e as Error).message });
    throw e;
  }
  return oneAtATime('A backup', async (signal) => {
    const restic = stoppable(signal);
    writeState(ctx, { ...readState(ctx), lastAttempt: now });
    const before = readState(ctx);
    const lastGoodFiles = before.baselineFiles ?? before.lastGood?.files ?? 0;
    let out: Outcome;
    let hold: { held: boolean; baselineFiles: number; heldFiles: number | undefined } | null = null;
    try {
      const stage = freshStage();
      await stageRecords(ctx, stage);
      fs.writeFileSync(path.join(stage, 'projects.json'), JSON.stringify(included.map((p) => ({ name: p.name, path: p.path })), null, 1), { mode: 0o600 });
      const env = resticEnv(repository);
      const r = await restic(['backup', '--one-file-system', '--tag', 'codeworks', '--json', stage, ...included.map((p) => p.path)], env, { timeoutMs: LIMIT.backup });
      let summary: { snapshot_id?: string; total_files_processed?: number; total_bytes_processed?: number } = {};
      for (const l of r.stdout.split('\n')) { try { const j = JSON.parse(l) as { message_type?: string }; if (j.message_type === 'summary') summary = j as typeof summary; } catch { /* a progress line */ } }
      if (r.code !== 0 && r.code !== 3) throw new Error(r.timedOut ? 'It took too long and was stopped.' : said(r.stderr || 'restic stopped with an error.'));
      out = { at: now, ok: r.code === 0, ...(r.code === 3 ? { why: 'Some files could not be read and were left out of this copy.' } : {}), files: summary.total_files_processed, bytes: summary.total_bytes_processed, snapshot: summary.snapshot_id?.slice(0, 12) };
      const files = summary.total_files_processed ?? 0;
      const shrank = lastGoodFiles > 0 && files < lastGoodFiles * SHRINK_GUARD;
      // A copy that left unreadable files out (exit 3) never clears the older, whole copies: the last good one stays.
      const partial = r.code === 3;
      // A held copy never becomes the new baseline: the next copy is held against the same count (not just this one run).
      // A partial copy neither becomes the baseline nor ends a hold that was already on. A held copy's own count is kept
      // with the hold (a held copy is never lastGood when it also left files out), so accepting it sets the baseline to it.
      const smaller = !included.length || shrank;
      const held = smaller || (partial && !!before.held);
      hold = { held, baselineFiles: smaller || partial ? lastGoodFiles : files, heldFiles: smaller ? files : held ? before.heldFiles : undefined };
      if (smaller || partial) {
        out = { ...out, why: `${out.why ? `${out.why} ` : ''}The older copies were kept: ${!included.length ? 'this copy has no projects' : shrank ? `this copy has ${files} files, under half of the last good one's ${lastGoodFiles}` : 'this copy is missing those files'}.` };
      } else {
        const f = await restic(['forget', '--tag', 'codeworks', '--group-by', 'host,tags', '--keep-last', String(s.keepLast), '--prune'], env, { timeoutMs: LIMIT.forget });
        if (f.code !== 0) out = { ...out, why: `${out.why ? `${out.why} ` : ''}The older copies were not cleared: ${said(f.stderr || f.stdout)}` };
      }
    } catch (e) {
      out = { at: now, ok: false, why: (e as Error).message || 'The backup failed.' };
    } finally {
      removeOwnTree(path.join(workDir(), STAGE)); // removeOwnTree checks the path itself and never throws
    }
    record(out);
    if (hold) writeState(ctx, { ...readState(ctx), ...hold });
    return { ...out, projects: included, left: left.map((l) => ({ name: l.name, why: l.why })) };
  });
}

/** Files under a folder, links counted as files, without following them. */
function countFiles(dir: string): number {
  let n = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) stack.push(path.join(d, e.name));
      else n++;
    }
  }
  return n;
}

/** The Restore drill: put the newest copy back into a throwaway folder and check it, every step on the same copy. */
export async function drill(ctx: Ctx, s: BackupSettings, now = Date.now()): Promise<Outcome> {
  const record = (out: Outcome) => { const st = readState(ctx); writeState(ctx, { ...st, lastDrill: out, ...(out.ok ? { lastGoodDrill: out } : {}) }); };
  let repository: string;
  try { repository = ready(s, ctx).repository; } catch (e) { if (readState(ctx).confirmedAt) record({ at: now, ok: false, why: (e as Error).message }); throw e; }
  return oneAtATime('The restore drill', async (signal) => {
    const restic = stoppable(signal);
    const env = resticEnv(repository);
    const target = path.join(makePrivateDir(workDir()), `drill-${crypto.randomBytes(6).toString('hex')}`);
    let out: Outcome;
    try {
      const snaps = await restic(['snapshots', '--tag', 'codeworks', '--latest', '1', '--json'], env, { timeoutMs: LIMIT.snapshots });
      if (snaps.code !== 0) throw new Error(`No copy could be read: ${said(snaps.stderr || snaps.stdout)}`);
      let list: Array<{ id?: string; time?: string }> = [];
      try { list = JSON.parse(snaps.stdout || '[]') as typeof list; } catch { /* below */ }
      const newest = [...list].filter((x) => typeof x.id === 'string' && /^[0-9a-f]{8,64}$/.test(x.id)).sort((a, b) => String(a.time).localeCompare(String(b.time))).pop();
      if (!newest?.id) throw new Error('There is no copy to put back yet.');
      const id = newest.id;
      const stats = await restic(['stats', id, '--mode', 'restore-size', '--json'], env, { timeoutMs: LIMIT.stats });
      if (stats.code !== 0) throw new Error(`The copy couldn't be read: ${said(stats.stderr || stats.stdout)}`);
      const size = Number((JSON.parse(stats.stdout || '{}') as { total_size?: number }).total_size ?? 0);
      const free = (() => { try { const f = fs.statfsSync(workDir()); return f.bavail * f.bsize; } catch { return 0; } })();
      if (free < size * 1.2 + 200 * 1024 ** 2) throw new Error(`Not enough free disk for the drill: it needs about ${Math.ceil((size * 1.2) / 1024 ** 2) + 200} MB and ${Math.floor(free / 1024 ** 2)} MB is free.`);
      let listed = 0;
      const ls = await restic(['ls', id, '--json'], env, { timeoutMs: LIMIT.ls, onLine: (l) => {
        try { const j = JSON.parse(l) as { type?: string; struct_type?: string }; if (j.struct_type !== 'snapshot' && j.type && j.type !== 'dir') listed++; } catch { /* not a line of the list */ }
      } });
      if (ls.code !== 0) throw new Error(`The copy's list couldn't be read: ${said(ls.stderr)}`);
      makePrivateDir(target);
      const r = await restic(['restore', id, '--target', target], env, { timeoutMs: LIMIT.restore });
      if (r.code !== 0) throw new Error(r.timedOut ? 'Putting the copy back took too long and was stopped.' : `The copy couldn't be put back: ${said(r.stderr || r.stdout)}`);
      const files = countFiles(target);
      if (files !== listed) throw new Error(`The copy lists ${listed} files but ${files} came back.`);
      const db = path.join(target, workDir(), STAGE, 'codeworks.db');
      if (!fs.existsSync(db)) throw new Error("CodeWorks' records were not in the copy.");
      const copy = new Database(db, { readonly: true, fileMustExist: true });
      try {
        const res = copy.pragma('integrity_check', { simple: true });
        if (res !== 'ok') throw new Error(`CodeWorks' records in the copy are damaged: ${String(res)}`);
      } finally { copy.close(); }
      const check = await restic(['check', '--read-data-subset', '5%'], env, { timeoutMs: LIMIT.check });
      if (check.code !== 0) throw new Error(`restic's own check found a problem: ${said(check.stderr || check.stdout)}`);
      out = { at: now, ok: true, files, snapshot: id.slice(0, 12) };
    } catch (e) {
      out = { at: now, ok: false, why: (e as Error).message || 'The drill failed.' };
    } finally {
      removeOwnTree(target);
    }
    record(out);
    return out;
  });
}
