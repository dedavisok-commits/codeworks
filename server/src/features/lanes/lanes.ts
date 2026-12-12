import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RESTORE_DIR, STATE_DIR } from '../../config.js';
import type { Ctx } from '../../ctx.js';
import type { KV } from '../../lib/db.js';
import { openDirInside, readFileAt, writeFileAt, listAt } from '../../lib/safeFs.js';
import { isClean } from '../../profile/index.js';
import {
  createLaneDb, dropLaneDb, dumpDatabase, forgetLaneLogin, laneDbExists, laneDbName, laneLoginOf, laneLoginReady, laneNameRe, loadIntoLane,
  loginOf, objectsFile, query, readDeclarations, SYSTEM_DBS, tableInfo, type Declaration,
} from '../../services/databases.js';
import { validatePort } from '../../services/previewProxy.js';
import { parseSs } from '../../services/localSites.js';
import { makePrivateDir } from '../../services/sessions.js';
import { recordAt, type OwnCopy } from '../own-copies/record.js';
import { meta, ownCopies } from '../own-copies/copies.js';

/**
 * Own site and database per copy: an own copy (features/own-copies) separates files only, so two
 * copies of one project still share its port and its database. A lane gives one copy its own port (from the range in this
 * feature's settings, checked against what listens now by reading `ss`, never by connecting) and, when the project declares
 * a MariaDB database (.codeworks/databases.json), its own copy of that database, `cw_lane_<p>_<copy>`
 * (services/databases.ts, the copy-database login: rights on this project's copy databases only). Sessions started in the
 * copy get PORT and a note saying what the copy's site and database are (launch.ts).
 *
 * The record (kv `lanes`, keyed by the copy's folder) is the only thing that names a copy database to drop: never a name
 * typed by a person or a session, or read from a project file, and only a name of the project's copy pattern. A lane
 * outlives its copy on purpose: when the copy is merged or removed the lane is listed as "copy gone" and waits for the
 * person's Take away (a final copy of its database is kept 48 hours first); CodeWorks never drops a database by itself,
 * because a copy's folder can look gone when a disk hasn't mounted.
 *
 * The `.env` family: a copy made with `git worktree add` holds no file git ignores. The person may copy the project's
 * top-level `.env` files into the copy, with the database name keys (DB_DATABASE and the like, and the database part of
 * DATABASE_URL) pointed at the copy's own database; only the names of the keys changed and the database names are shown,
 * never a file's contents. The project's own files are never written.
 *
 * Apache: not in this version. A copy lives in CodeWorks' private copies folder (mode 700), which Apache's account can't
 * read, and writing a site needs root. A PHP copy is served by PHP's own server, run as this account, on the lane's port
 * (`php -S 127.0.0.1:<port>`), which the session's note gives.
 */

export interface LaneDatabase {
  /** The declaration's id in the project's databases.json, and the database it copied. */
  id: string;
  source: string;
  /** The copy's own database: cw_lane_<p>_<copy>. */
  name: string;
  structureOnly: boolean;
  state: 'making' | 'ready' | 'failed';
  why?: string;
  /** Tables whose engine isn't InnoDB (their copy may not be consistent), and other notes. */
  notes: string[];
  at: number;
}
export interface EnvRewrite { file: string; keys: Array<{ key: string; from: string; to: string }>; copied: boolean; skipped?: string }
export interface Lane {
  /** The copy's folder (its real path; the record's key), its name and its project. */
  copy: string;
  name: string;
  project: string;
  port: number;
  at: number;
  database?: LaneDatabase;
  env?: EnvRewrite[];
}

export const KV_KEY = 'lanes';
export const KEEP_MS = 48 * 60 * 60 * 1000;
/** A `.env` file at most (bigger ones are listed, never read). */
export const MAX_ENV_BYTES = 64 * 1024;
export interface LaneSettings { portFrom: number; portTo: number; maxDbMb: number; maxLanes: number }
export const DEFAULTS: LaneSettings = { portFrom: 7800, portTo: 7899, maxDbMb: 1024, maxLanes: 10 };

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export function parseSettings(input: unknown): LaneSettings {
  const v = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const int = (k: keyof LaneSettings, lo: number, hi: number) => {
    const n = v[k] === undefined ? DEFAULTS[k] : Number(v[k]);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${k} must be a whole number from ${lo} to ${hi}.`);
    return n;
  };
  const out = { portFrom: int('portFrom', 1024, 65535), portTo: int('portTo', 1024, 65535), maxDbMb: int('maxDbMb', 1, 100_000), maxLanes: int('maxLanes', 1, 50) };
  if (out.portTo < out.portFrom) throw new Error('The last port must not be below the first.');
  if (out.portTo - out.portFrom > 1000) throw new Error('The port range is at most 1000 ports.');
  // CodeWorks' own ports (7600 to 7699) never: Preview refuses them too.
  if (out.portFrom <= 7699 && out.portTo >= 7600) throw new Error('The range must leave out 7600 to 7699 (CodeWorks\' own ports).');
  return out;
}

/* ----------------------------------------------------- the record ----------------------------------------------------- */

const isLane = (x: unknown, key: string): x is Lane => {
  const l = x as Record<string, unknown>;
  return !!l && typeof l === 'object' && l.copy === key && typeof l.name === 'string' && typeof l.project === 'string' && path.isAbsolute(l.project)
    && Number.isInteger(l.port) && typeof l.at === 'number';
};
export function allLanes(kv: KV): Lane[] {
  const raw = kv.get<Record<string, unknown>>(KV_KEY, {});
  return Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(([k, v]) => isLane(v, k)).map(([, v]) => v as Lane);
}
export const laneAt = (kv: KV, copy: string): Lane | undefined => allLanes(kv).find((l) => l.copy === copy);
export function putLane(kv: KV, l: Lane): void {
  kv.set(KV_KEY, { ...Object.fromEntries(allLanes(kv).map((x) => [x.copy, x])), [l.copy]: l });
}
export function dropLane(kv: KV, copy: string): void {
  kv.set(KV_KEY, Object.fromEntries(allLanes(kv).filter((x) => x.copy !== copy).map((x) => [x.copy, x])));
}
/** A lane whose copy CodeWorks no longer records, or whose folder is gone: it waits for the person's Take away. */
export const copyGone = (l: Lane): boolean => !recordAt(l.copy) || !fs.existsSync(l.copy);

/* ----------------------------------------------------- the ports ------------------------------------------------------ */

const sh = (cmd: string, args: string[]) => new Promise<string>((resolve) => execFile(cmd, args, { timeout: 4000 }, (_e, out) => resolve(out ?? '')));
let ssOverride: (() => Promise<string>) | null = null;
/** Tests: what `ss -ltnH` prints (null: the real one). */
export function setSsForTests(f: (() => Promise<string>) | null): void { ssOverride = f; }
/** The ports something listens on now (read from ss: nothing is sent to any port). */
export async function listening(): Promise<Set<number>> {
  return new Set(parseSs(await (ssOverride ?? (() => sh('ss', ['-ltnH'])))()).map((p) => p.port));
}

/** The first port of the range no lane holds, nothing listens on, and Preview may show. */
export function freePort(s: LaneSettings, held: Set<number>, busy: Set<number>): number | null {
  for (let p = s.portFrom; p <= s.portTo; p++) if (!held.has(p) && !busy.has(p) && validatePort(p) === p) return p;
  return null;
}

/* ----------------------------------------------------- the .env family ------------------------------------------------ */

/** A file of the `.env` family, by name, at a folder's top: `.env`, `.env.local`, `.env.testing`, `app.env`. */
export const ENV_NAME = /^(?:\.env(?:\.[A-Za-z0-9_-]{1,40})?|[A-Za-z0-9_-]{1,40}\.env)$/;
/** Keys that hold a database's name. */
export const DB_NAME_KEYS = /^(?:DB_DATABASE|DB_NAME|DATABASE_NAME|DATABASE|MYSQL_DATABASE|MARIADB_DATABASE|DB_SCHEMA)$/;
/** Keys that hold a database address with the name in its path (mysql://user:pass@host:port/name?...). */
export const DB_URL_KEYS = /^(?:DATABASE_URL|DB_URL|DB_DSN|MYSQL_URL|MARIADB_URL)$/;

export interface EnvFile { file: string; bytes: number; inProject: boolean; inCopy: boolean; tracked: boolean; namesDatabase: boolean | null; keys: string[] }

/** The `.env` files of one folder's top, read through an open handle (no link followed). Contents never leave this function. */
function envFilesOf(root: string): Map<string, { buf: Buffer | null; bytes: number }> {
  const out = new Map<string, { buf: Buffer | null; bytes: number }>();
  let dir;
  try { dir = openDirInside(root, ''); } catch { return out; }
  if (!dir) return out;
  try {
    for (const n of listAt(dir).filter((x) => ENV_NAME.test(x)).sort().slice(0, 40)) {
      let st: fs.Stats;
      try { st = fs.lstatSync(`${dir.path}/${n}`); } catch { continue; }
      if (!st.isFile()) continue;
      out.set(n, { buf: st.size > MAX_ENV_BYTES ? null : readFileAt(dir, n, MAX_ENV_BYTES), bytes: st.size });
    }
  } finally { dir.close(); }
  return out;
}

/** A value longer than this is never read or changed (and a line longer than MAX_ENV_LINE is skipped whole). */
export const MAX_ENV_VALUE = 2048;
const MAX_ENV_LINE = 8192;
const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\r';
const isKeyStart = (c: string) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_';
const isKeyChar = (c: string) => isKeyStart(c) || (c >= '0' && c <= '9');

/**
 * One `KEY=value` line, read by hand (no pattern, so no backtracking on a long line): `pre` (indent and `export `), the
 * key, `eq` (the `=` with the spaces round it) and the value as written. Null for any other line, or a value over
 * MAX_ENV_VALUE.
 */
export function parseEnvLine(line: string): { pre: string; key: string; eq: string; value: string } | null {
  if (line.length > MAX_ENV_LINE) return null;
  let i = 0;
  while (isSpace(line[i])) i++;
  if (line.startsWith('export', i) && isSpace(line[i + 6])) { i += 6; while (isSpace(line[i])) i++; }
  const pre = line.slice(0, i);
  if (!isKeyStart(line[i] ?? '')) return null;
  const k0 = i;
  while (i < line.length && isKeyChar(line[i])) i++;
  if (i - k0 > 64) return null;
  const key = line.slice(k0, i);
  const e0 = i;
  while (isSpace(line[i])) i++;
  if (line[i] !== '=') return null;
  i++;
  while (isSpace(line[i])) i++;
  const value = line.slice(i);
  if (value.length > MAX_ENV_VALUE) return null;
  return { pre, key, eq: line.slice(e0, i), value };
}

/** A value's quote, its inside, and what follows (a comment): a leading quote ends at the next same quote; else the value ends at the first " #". */
export function unquote(v: string): { q: string; inner: string; rest: string } {
  const t = v.trim();
  const q = t[0] === '"' || t[0] === "'" ? t[0] : '';
  if (q) {
    const end = t.indexOf(q, 1);
    if (end > 0) return { q, inner: t.slice(1, end), rest: t.slice(end + 1) };
    return { q: '', inner: t, rest: '' };
  }
  const hash = t.indexOf(' #');
  const inner = hash < 0 ? t : t.slice(0, hash).trimEnd();
  return { q: '', inner, rest: t.slice(inner.length) };
}
/** The database name in a URL's path, or null. */
const urlDb = (u: string): string | null => /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*\/([A-Za-z0-9_]{1,64})(?=$|[?#])/.exec(u)?.[1] ?? null;

/**
 * One `.env` text with the database name keys that name `from` pointed at `to` (only whole values equal to `from`, and the
 * path of a URL key). Returns the new text and which keys changed; lines are cut at 8 KB before any pattern runs.
 */
export function rewriteEnv(text: string, from: string, to: string): { text: string; keys: Array<{ key: string; from: string; to: string }> } {
  const keys: Array<{ key: string; from: string; to: string }> = [];
  const lines = text.split('\n').map((line) => {
    const m = parseEnvLine(line);
    if (!m) return line;
    const { pre, key, eq, value } = m;
    const v = unquote(value);
    if (DB_NAME_KEYS.test(key) && v.inner === from) { keys.push({ key, from, to }); return `${pre}${key}${eq}${v.q}${to}${v.q}${v.rest}`; }
    if (DB_URL_KEYS.test(key) && urlDb(v.inner) === from) {
      keys.push({ key, from, to });
      const inner = v.inner.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]*\/)[A-Za-z0-9_]{1,64}/, `$1${to}`);
      return `${pre}${key}${eq}${v.q}${inner}${v.q}${v.rest}`;
    }
    return line;
  });
  return { text: lines.join('\n'), keys };
}

/**
 * The names of the keys a `.env` text holds (never values), and whether a database name key names one of `dbs` (a value
 * too long to read counts as naming one: it is never put in a copy). Every line is looked at, so no key is missed.
 */
function envKeys(text: string, dbs: string[], allow?: string): { keys: string[]; namesDatabase: boolean } {
  // No declared database: any database key with a value counts (it can't be told from the live one), but the copy's own.
  const named = (v: string) => (dbs.length ? dbs.includes(v) : v !== '' && v !== allow);
  const keys: string[] = [];
  let names = false;
  for (const line of text.split('\n')) {
    const m = parseEnvLine(line);
    if (!m) {
      // A database key whose value or line is too long to read: treated as naming the live database.
      if (line.length > MAX_ENV_VALUE) { const head = line.slice(0, 200).trimStart().replace(/^export\s+/, ''); const k = head.split('=')[0]?.trim() ?? ''; if (DB_NAME_KEYS.test(k) || DB_URL_KEYS.test(k)) names = true; }
      continue;
    }
    if (keys.length < 200) keys.push(m.key);
    const v = unquote(m.value).inner;
    if ((DB_NAME_KEYS.test(m.key) && named(v)) || (DB_URL_KEYS.test(m.key) && v !== '' && named(urlDb(v) ?? (dbs.length ? '' : v)))) names = true;
  }
  return { keys, namesDatabase: names };
}

/** Which of these top-level names git tracks in `dir` (literal names, no pattern). */
async function trackedIn(dir: string, names: string[]): Promise<Set<string>> {
  if (!names.length) return new Set();
  const r = await meta(dir, ['--literal-pathspecs', 'ls-files', '-z', '--', ...names]);
  return new Set(r.code === 0 ? r.out.split('\0').filter(Boolean) : names); // unreadable: every one counts as tracked
}

/**
 * The `.env` files of the project and of the copy, by name, with which name one of the project's declared databases
 * (`dbs`) and which git tracks (those are never changed or copied: they are the copy's own, in its commits). Names only.
 */
export async function envList(c: OwnCopy, dbs: string[]): Promise<EnvFile[]> {
  const inProject = envFilesOf(c.project);
  const inCopy = envFilesOf(c.path);
  const names = [...new Set([...inProject.keys(), ...inCopy.keys()])].sort();
  const tracked = new Set([...await trackedIn(c.path, names), ...await trackedIn(c.project, names)]);
  return names.map((file) => {
    const at = inCopy.get(file) ?? inProject.get(file);
    const buf = at?.buf ?? null;
    const k = buf ? envKeys(buf.toString('utf8'), dbs) : { keys: [], namesDatabase: null };
    return { file, bytes: at?.bytes ?? 0, inProject: inProject.has(file), inCopy: inCopy.has(file), tracked: tracked.has(file), namesDatabase: k.namesDatabase, keys: k.keys };
  });
}

/**
 * Put the `.env` files in the copy, pointed at its own database (`lane`, only when it is ready): a file the copy has is
 * rewritten there; one only the project has is copied in (a new file, mode 600, never over anything). Fails closed: a
 * file that still names one of the project's declared databases (`dbs`) after the rewrite (no ready copy database, or a
 * database the copy has no copy of), or whose contents couldn't be read whole, is never written; a file git tracks is
 * left as it is. The project's files are only read.
 */
export async function copyEnvIn(c: OwnCopy, dbs: string[], lane: { source: string; name: string } | null): Promise<EnvRewrite[]> {
  const inProject = envFilesOf(c.project);
  const inCopy = envFilesOf(c.path);
  const names = [...new Set([...inProject.keys(), ...inCopy.keys()])].sort();
  const tracked = new Set([...await trackedIn(c.path, names), ...await trackedIn(c.project, names)]);
  const out: EnvRewrite[] = [];
  const dir = openDirInside(c.path, '');
  if (!dir) throw fail(409, "The copy's folder couldn't be opened.");
  try {
    for (const file of names) {
      const there = inCopy.has(file);
      if (tracked.has(file)) { out.push({ file, keys: [], copied: false, skipped: 'tracked, not changed' }); continue; }
      const buf = (there ? inCopy.get(file) : inProject.get(file))?.buf;
      if (!buf) { out.push({ file, keys: [], copied: false, skipped: 'too big to read, not changed' }); continue; }
      const r = lane ? rewriteEnv(buf.toString('utf8'), lane.source, lane.name) : { text: buf.toString('utf8'), keys: [] };
      if (envKeys(r.text, dbs, lane?.name).namesDatabase) {
        out.push({ file, keys: [], copied: false, skipped: !dbs.length ? 'names a database, and the project declares none to tell it from the live one, not changed' : lane ? "still names a database the copy has no copy of, not changed" : "names the live database and the copy has no database of its own ready, not changed" });
        continue;
      }
      if (there && !r.keys.length) { out.push({ file, keys: [], copied: false }); continue; }
      // A link, folder or other non-file under that name in the copy is left as it is (and said so), never written through.
      const notFile = { file, keys: [], copied: false, skipped: 'a link or not a file in the copy, not changed' };
      if (!there) { let taken = true; try { fs.lstatSync(`${dir.path}/${file}`); } catch { taken = false; } if (taken) { out.push(notFile); continue; } }
      // One file that can't be written never loses the record of the others.
      let wrote: boolean;
      try { wrote = writeFileAt(dir, file, r.text, there ? { replace: true } : { mode: 0o600 }); } catch (e) { out.push({ file, keys: [], copied: false, skipped: `couldn't be written (${(e as Error).message}), not changed` }); continue; }
      if (!wrote) { out.push(notFile); continue; }
      out.push({ file, keys: r.keys, copied: !there });
    }
  } finally { dir.close(); }
  return out;
}

/* ----------------------------------------------------- the database --------------------------------------------------- */

/** How CodeWorks reads the declared database to copy it: this account's own login (clean), the restore login, or the read login. */
export function sourceLogin(real: string, d: Declaration): 'own' | 'restore' | 'declared' | null {
  if (isClean()) return 'own';
  if (loginOf(real, d, 'restore')) return 'restore';
  if (loginOf(real, d, 'read')) return 'declared';
  return null;
}

/** Tables of the declared database with their engine and bytes (estimated by MariaDB). */
async function sizeOf(real: string, d: Declaration, login: 'own' | 'restore' | 'declared'): Promise<Array<{ name: string; engine: string; bytes: number; type: string }>> {
  if (login !== 'declared') return (await tableInfo(real, d, login, d.database!)).map((t) => ({ name: t.name, engine: t.engine, bytes: t.bytes, type: t.type }));
  const r = await query(real, d, 'SELECT TABLE_NAME, IFNULL(ENGINE, \'\'), IFNULL(DATA_LENGTH, 0) + IFNULL(INDEX_LENGTH, 0), TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()', { maxRows: 1000 });
  return r.rows.map((x) => ({ name: String(x[0]), engine: String(x[1] ?? ''), bytes: Number(x[2] ?? 0), type: x[3] === 'VIEW' ? 'view' : 'table' }));
}

let keepOverride: string | null = null;
let tmpOverride: string | null = null;
/** Tests: where final copies are kept and where a copy is written on its way in (null: the real places). */
export function setLaneDirsForTests(o: { keep?: string | null; tmp?: string | null }): void { if (o.keep !== undefined) keepOverride = o.keep; if (o.tmp !== undefined) tmpOverride = o.tmp; }
export const keepDir = () => keepOverride ?? path.join(RESTORE_DIR, 'lanes');
const tmpDir = () => tmpOverride ?? path.join(STATE_DIR, 'lanes-tmp');
const projectKeepDir = (real: string) => path.join(keepDir(), crypto.createHash('sha256').update(real).digest('hex').slice(0, 16));
const unlinkQuiet = (f: string) => { try { fs.unlinkSync(f); } catch { /* gone */ } };

/** Copies whose database is being made by this CodeWorks now. */
const inFlight = new Set<string>();
/** The copy's database: checked, made empty, filled from a copy of the declared one. The lane's record says how it went. */
export async function fillLaneDb(ctx: Ctx, real: string, d: Declaration, lane: Lane, s: LaneSettings, structureOnly: boolean): Promise<LaneDatabase> {
  const db: LaneDatabase = { id: d.id, source: d.database!, name: laneDbName(real, lane.name), structureOnly, state: 'making', notes: [], at: Date.now() };
  // Before any wait: a project making a copy database is in use, so a login Delete project kept is no longer to be forgotten.
  keepLoginOf(ctx.kv, real);
  const login = sourceLogin(real, d);
  if (!login) throw fail(409, `CodeWorks has no login to read ${d.database} with yet. Store the Database window's login for it (or, with Database restore points on, its restore login) first.`);
  await laneLoginReady(real, d);
  const tables = await sizeOf(real, d, login);
  const bytes = tables.reduce((n, t) => n + (t.bytes || 0), 0);
  if (!structureOnly && bytes > s.maxDbMb * 1024 * 1024) throw fail(413, `${d.database} is about ${Math.ceil(bytes / 1024 ** 2)} MB, over this feature's limit of ${s.maxDbMb} MB. Copy only its structure, or raise the limit in Settings.`);
  const other = tables.filter((t) => t.type === 'table' && t.engine && t.engine.toLowerCase() !== 'innodb').map((t) => `${t.name} (${t.engine})`);
  if (other.length) db.notes.push(`Not InnoDB, so their copy may not match one moment: ${other.slice(0, 10).join(', ')}${other.length > 10 ? ` and ${other.length - 10} more` : ''}.`);
  if (login === 'declared') db.notes.push('Copied with the read-only login: tables, views and rows only (no triggers, procedures or events).');
  if (await laneDbExists(real, db.name)) throw fail(409, `A database called ${db.name} is there already, so nothing was copied over it. Take the copy's site away first (or drop that database yourself).`);
  putLane(ctx.kv, { ...lane, database: db });
  inFlight.add(lane.copy);
  void (async () => {
    let file = '';
    try {
      file = path.join(makePrivateDir(tmpDir()), `${db.name}-${Date.now().toString(16)}-${crypto.randomBytes(4).toString('hex')}.sql.gz`);
      await dumpDatabase(real, d, login, file, s.maxDbMb * 2 * 1024 * 1024, { noData: structureOnly, objects: login !== 'declared' });
      // The login is checked again just before anything is made (its grants may have changed during the copy).
      await laneLoginReady(real, d);
      await createLaneDb(real, db.name);
      await loadIntoLane(real, d, file, db.name);
      db.state = 'ready';
    } catch (e) {
      db.state = 'failed';
      db.why = (e as Error).message.slice(0, 600);
    } finally {
      if (file) { unlinkQuiet(file); unlinkQuiet(objectsFile(file)); }
      inFlight.delete(lane.copy);
      const now = laneAt(ctx.kv, lane.copy);
      if (now) putLane(ctx.kv, { ...now, database: { ...db } });
      ctx.bus.broadcast({ t: 'lanes:changed', project: lane.project });
    }
  })();
  return db;
}

/**
 * Take a lane away: its copy database is copied once more into the keep folder (kept 48 hours), then dropped; the port goes
 * back to the range. A database copy still being made can't be taken away yet. A database too big for a last copy (over
 * `maxCopyBytes` as SQL text, at most what the keep folder holds) is refused with a 413 saying so; `withoutCopy` (the
 * person's second answer) then drops it with none kept.
 */
export async function takeAway(ctx: Ctx, lane: Lane, d: Declaration | null, o: { withoutCopy?: boolean; maxCopyBytes?: number; declarationProblem?: string | null } = {}): Promise<{ kept: string | null }> {
  let kept: string | null = null;
  if (lane.database) {
    if (lane.database.state === 'making' || inFlight.has(lane.copy)) throw fail(409, "The copy's database is still being made. Wait for it to finish, then take it away.");
    const name = lane.database.name;
    if (o.declarationProblem) throw fail(409, `The project's databases.json can't be read (${o.declarationProblem}), so CodeWorks can't tell whether ${lane.database.source} is still declared, and nothing was dropped. Put the file right, then take it away again.`);
    if (!laneNameRe(lane.project).test(name)) throw fail(500, "The record names a database that isn't one of this project's copy databases, so nothing was dropped.");
    if (laneLoginOf(lane.project) || isClean()) {
      if (!d && !laneLoginOf(lane.project)) throw fail(409, `The project no longer declares ${lane.database.source} and no copy-database login is stored, so ${name} can't be dropped from here. Declare it again, or drop ${name} yourself.`);
      await laneLoginReady(lane.project, d);
      if (await laneDbExists(lane.project, name)) {
        // With no declaration (the project folder moved or gone, or the database no longer declared) there is nothing to
        // make a last copy with: refused like a database too big for one, so it is dropped with none kept only on the
        // person's second yes (withoutCopy), and Delete project leaves the site listed.
        if (!o.withoutCopy && !d) throw fail(413, `No last copy of ${name} can be made: the project no longer declares ${lane.database.source}. Take it away again and say yes to dropping it without a last copy.`);
        if (!o.withoutCopy && d) {
          const holder = makePrivateDir(projectKeepDir(lane.project));
          const file = path.join(holder, `${name}-${Date.now()}.sql.gz`);
          const cap = o.maxCopyBytes ?? MAX_KEPT_BYTES;
          try {
            await dumpDatabase(lane.project, d, 'lane', file, cap, { database: name });
          } catch (e) {
            if ((e as { statusCode?: number }).statusCode !== 413) throw e;
            throw fail(413, `${name} is over ${Math.round(cap / 1024 ** 2)} MB before compression, too big to keep a last copy of, so nothing was dropped. Take it away again and say yes to dropping it without a last copy.`);
          }
          kept = file;
        }
        await dropLaneDb(lane.project, name);
      }
    } else throw fail(409, "No copy-database login is stored for this project, so its copy database can't be dropped.");
  }
  dropLane(ctx.kv, lane.copy);
  forgetLoginIfDone(ctx.kv, lane.project);
  try { pruneKept(Date.now()); } catch { /* the hourly prune tries again */ }
  ctx.bus.broadcast({ t: 'lanes:changed', project: lane.project });
  return { kept };
}

/** Deleted projects whose copy-database login was kept for a copy site Delete project couldn't take away. */
const FORGET_KEY = 'lanes:forget-login';
const forgetList = (kv: KV): string[] => { const v = kv.get<unknown>(FORGET_KEY, []); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 1000) : []; };

/**
 * Delete project kept this project's copy-database login because a copy site with a database was left: forget it once
 * the last such site is taken away (forgetLoginIfDone), so nobody has to delete the project a second time.
 */
export function forgetLoginLater(kv: KV, project: string): void {
  const list = forgetList(kv).filter((p) => p !== project);
  kv.set(FORGET_KEY, [...list.slice(-999), project]);
}

/**
 * The project is in use again (a copy database is being made, or a copy-database login was saved): its login is no longer
 * one Delete project left behind, so it is taken off the forget list and never forgotten later by a Take away.
 */
export function keepLoginOf(kv: KV, project: string): void {
  const list = forgetList(kv);
  if (list.includes(project)) kv.set(FORGET_KEY, list.filter((p) => p !== project));
}

/** The kept login goes once no copy site with a database is left for a deleted project. */
export function forgetLoginIfDone(kv: KV, project: string): void {
  const list = forgetList(kv);
  if (!list.includes(project) || allLanes(kv).some((l) => l.project === project && l.database)) return;
  // The note goes only once the login is really gone (a file that couldn't be removed is tried again next time).
  if (forgetLaneLogin(project)) kv.set(FORGET_KEY, list.filter((p) => p !== project));
}

/**
 * Delete project: every site of the project is taken away (takeAway, with the same checks), so no copy database is left on
 * the server with nothing in CodeWorks naming it. It needs the copy-database login, which the Database window's store
 * forgets: that store is marked eraseLast so it runs after this one, whatever the A-to-Z order of the features. It also
 * reads the own copies' records (recordAt, the running-session check), so it relies on "lanes" coming before "own-copies"
 * A to Z: Delete project runs the stores in that order. The retention test checks both. A site whose database can't be dropped (no copy-database login, the
 * declaration gone, a session still running in the copy) keeps its record, so Take away can drop it later, and the whole
 * step fails naming each database left.
 */
export async function eraseLanesOf(ctx: Ctx, project: string): Promise<void> {
  const left: string[] = [];
  for (const l of allLanes(ctx.kv)) {
    if (l.project !== project) continue;
    if (!l.database) { dropLane(ctx.kv, l.copy); continue; }
    try {
      const running = ownCopies(ctx).sessionsAt(l.copy);
      if (running.length) throw fail(409, 'a session is still running in its copy');
      const decl = laneDeclaration(project, l.database.id);
      await takeAway(ctx, l, decl.d, { declarationProblem: decl.problem });
    } catch (e) { left.push(`${l.database.name} (${(e as Error).message})`); }
  }
  if (left.length) throw fail(409, `Copy databases left on the server: ${left.join('; ')}. Their copy sites stay in this project's Copy site tab, and in every project's once its folder is gone, under Sites whose copy is gone, and CodeWorks keeps the copy-database login until the last of them is taken away there.`);
}

/** The most all last copies may take together; past it the oldest go first (the hourly prune, and after each Take away). */
export const MAX_KEPT_BYTES = 20 * 1024 ** 3;
const plainDir = (p: string) => { try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };

/** Last copies past 48 hours go, then the oldest while all of them take more than `cap`. Links and anything but plain files and folders are left alone. */
export function pruneKept(now: number, cap = MAX_KEPT_BYTES): number {
  let n = 0;
  const root = keepDir();
  if (!plainDir(root)) return 0;
  const kept: Array<{ file: string; at: number; bytes: number }> = [];
  for (const sub of fs.readdirSync(root)) {
    const dir = path.join(root, sub);
    if (!/^[0-9a-f]{16}$/.test(sub) || !plainDir(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = /^cw_lane_[0-9a-f]{12}_[a-z0-9_]{1,40}-(\d{13})(?:\.obj)?\.sql\.gz$/.exec(f);
      if (!m) continue;
      let st: fs.Stats;
      try { st = fs.lstatSync(path.join(dir, f)); } catch { continue; }
      if (!st.isFile()) continue;
      if (now - Number(m[1]) > KEEP_MS) { unlinkQuiet(path.join(dir, f)); n++; } else kept.push({ file: path.join(dir, f), at: Number(m[1]), bytes: st.size });
    }
  }
  // One copy is its rows file and its .obj file: past the cap both go together, oldest copy first.
  const copies = new Map<string, { at: number; files: Array<{ file: string; bytes: number }> }>();
  for (const k of kept) {
    const base = k.file.replace(/(?:\.obj)?\.sql\.gz$/, '');
    const c = copies.get(base) ?? { at: k.at, files: [] };
    c.files.push(k); copies.set(base, c);
  }
  let total = kept.reduce((t, k) => t + k.bytes, 0);
  for (const c of [...copies.values()].sort((a, b) => a.at - b.at)) {
    if (total <= cap) break;
    for (const f of c.files) { unlinkQuiet(f.file); total -= f.bytes; n++; }
  }
  return n;
}

const laneable = (d: Declaration) => d.engine === 'mariadb' && !!d.database && !SYSTEM_DBS.has(d.database.toLowerCase());

/** A project's declared MariaDB databases a lane may copy (those Database restore points may copy). */
export function declaredOf(_ctx: Ctx, real: string): Declaration[] {
  return readDeclarations(real).declarations.filter(laneable);
}

/**
 * The declaration a lane's copy database was made from, for Take away: its own id, else the first one a lane may copy;
 * null when the project no longer declares one. `problem` when databases.json is there but can't be read (or an entry in
 * it can't, while the lane's own id isn't found): then "not declared" can't be told apart from "can't be read", and Take
 * away refuses outright rather than drop the database with no last copy.
 */
export function laneDeclaration(real: string, id: string): { d: Declaration | null; problem: string | null } {
  const r = readDeclarations(real);
  const all = r.declarations.filter(laneable);
  const own = all.find((x) => x.id === id);
  if (r.unreadable || (!own && r.problems.length)) return { d: null, problem: r.problems.join('; ').slice(0, 400) || 'it could not be read' };
  return { d: own ?? all[0] ?? null, problem: null };
}

/**
 * At start: the copies on their way in that a restart cut off (each a copy of the live database's rows, in full or in part)
 * are deleted from the copy-in folder. Only files named like them, and never while a copy is being made. Returns how many.
 */
export function clearLeftovers(): number {
  if (inFlight.size) return 0;
  const dir = tmpDir();
  if (!plainDir(dir)) return 0;
  let n = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!/^cw_lane_[0-9a-f]{12}_[a-z0-9_]{1,40}-[0-9a-f]+-[0-9a-f]{8}(?:\.obj)?\.sql\.gz(?:\.[0-9a-f]{12}\.part)?$/.test(f)) continue;
    try { if (!fs.lstatSync(path.join(dir, f)).isFile()) continue; } catch { continue; }
    unlinkQuiet(path.join(dir, f)); n++;
  }
  return n;
}

/** At start: a copy that was being made when CodeWorks stopped is marked failed (its half-filled database waits for Take away). */
export function markInterrupted(kv: KV): void {
  for (const l of allLanes(kv)) if (l.database?.state === 'making' && !inFlight.has(l.copy)) putLane(kv, { ...l, database: { ...l.database, state: 'failed', why: 'CodeWorks restarted while the database was being copied. Take the site away and make it again.' } });
}
