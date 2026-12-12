import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isClean } from '../profile/index.js';
import type { Ctx } from '../ctx.js';
import { DATA_DIR, STATE_DIR } from '../config.js';
import { FolderProbe, lockedSentence, pathProblem } from '../lib/folderSafety.js';
import { HttpError } from '../lib/fsafe.js';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';
import { looksSecret } from '../lib/secretish.js';
import { maskSecrets } from './control/box.js';
import { projectFolderOf } from './sessions.js';
import { scanRootsOf } from './projects.js';

/**
 * A project's databases (shared with 15, database restore points, and 43). Only the
 * databases a project declares are ever reached: there is no "all databases" list anywhere, by design, and nothing here
 * asks the server what it holds.
 *
 * The declaration: `<project>/.codeworks/databases.json`, `{ "databases": [ { id, engine, database | file } ] }`. It names
 * an engine and a database (MariaDB) or a file in the project (SQLite), never a password. It is read strictly (a link, a
 * pipe, a bad entry is refused, with why) and on its own it grants nothing: a session that edits it can only name
 * databases, and a MariaDB database is reached only with a login the owner set up for exactly that project and database.
 *
 * The logins: `DATA_DIR/databases/<key>.cnf` (the MariaDB client's option file, mode 600) and `<key>.json` (who and when,
 * never the password), keyed by the project's real path, the engine and the database, so a declaration renamed to point
 * elsewhere finds no login. The password never reaches the browser or a command line (`--defaults-file`).
 *
 * Read-only is enforced by the database, never by reading the words of a query: a login CodeWorks creates (clean
 * edition: through this server account's own unix-socket login, after the owner saw the exact SQL) holds only SELECT and
 * SHOW VIEW on that one database; every run also asks for a read-only transaction, a statement time limit and a row
 * limit. A login the owner names keeps its own rights (the window says so). SQLite files are opened read-only, one
 * statement at a time, and only a statement that returns rows runs (so ATTACH, which could reach another file, can't).
 *
 * How it runs (the command-run rules): every query runs in a child process under bubblewrap, required (none installed:
 * nothing runs), with nothing of the box but /usr, the one option file and the server's socket (MariaDB) or the one
 * database file (SQLite) at a fixed path inside; a scrubbed environment; a memory /tmp as HOME; prlimit limits; its own
 * process group, killed at the time limit or when it writes too much. The MariaDB client runs with --binary-mode and
 * --sandbox, so a query can't use the client's own commands (\! runs a shell). Results go to the owner's window only.
 */

export const DECLARATION_FILE = '.codeworks/databases.json';
export const MAX_DECLARATIONS = 20;
const MAX_DECLARATION_BYTES = 64 * 1024;
export const MAX_SQL_BYTES = 64 * 1024;
/** Rows a result shows by default, and at most. */
export const DEFAULT_ROWS = 200;
export const MAX_ROWS = 1000;
/** A value longer than this is cut (after masking) in a result. */
export const MAX_VALUE_CHARS = 2000;
/** The longest a query may run (the server stops the statement; the process is killed a little after). */
export const QUERY_SECONDS = 10;
let RUN_MS = (QUERY_SECONDS + 5) * 1000;
/** Tests only: a shorter limit on how long a run may take before CodeWorks stops it (null puts it back). */
export function setRunLimitForTests(ms: number | null): void { RUN_MS = ms ?? (QUERY_SECONDS + 5) * 1000; }
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const KILL_GRACE_MS = 2000;
/** Where the server's socket is (Debian and Ubuntu's MariaDB). Tests point at their own server. */
export const DEFAULT_SOCKET = '/run/mysqld/mysqld.sock';
const MARIADB_CLIENT = '/usr/bin/mariadb';
const MARIADB_DUMP = '/usr/bin/mariadb-dump';
const NODE = process.execPath;
export const MASK = '••••••';

export type Engine = 'mariadb' | 'sqlite';
export interface Declaration { id: string; engine: Engine; database?: string; file?: string }
export interface LoginInfo { user: string; created: boolean; at: number }
export interface Result { columns: string[]; rows: Array<Array<string | null>>; truncated: boolean; masked: number; statements: number }

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const DB_RE = /^[A-Za-z0-9_]{1,64}$/;
/** Table names the window opens: letters, digits, "_", "$" and "-" (always quoted: backticks for MariaDB, double quotes for SQLite). */
const TABLE_RE = /^[A-Za-z0-9_$-]{1,64}$/;
const USER_RE = /^[A-Za-z0-9_.-]{1,80}$/;
/** MariaDB's own databases: never declared, never given a login. */
export const SYSTEM_DBS: ReadonlySet<string> = new Set(['mysql', 'information_schema', 'performance_schema', 'sys']);
/** Words in a column's name that hide its values (whole words: "password" and "api_key", never "passed" or "basalt"). */
const SECRET_WORDS = new Set(['password', 'passwords', 'passwd', 'passphrase', 'pass', 'pwd', 'pw', 'token', 'tokens', 'secret', 'secrets',
  'apikey', 'credential', 'credentials', 'salt', 'otp', 'totp', 'pin', 'cvv', 'ssn']);
const SECRET_PAIRS = new Set(['api key', 'private key', 'auth key', 'session key', 'secret key', 'access key', 'access token', 'refresh token', 'auth token']);
/** Does this column's name say its values are secret? Words are split at "_", "-", spaces and camelCase. */
export function secretColumn(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (words.some((w) => SECRET_WORDS.has(w))) return true;
  for (let i = 0; i + 1 < words.length; i++) if (SECRET_PAIRS.has(`${words[i]} ${words[i + 1]}`)) return true;
  return SECRET_WORDS.has(words.join(''));
}

const fail = (code: number, msg: string) => new HttpError(code, msg);
const lstatOr = (p: string): fs.Stats | null => { try { return fs.lstatSync(p); } catch { return null; } };
const within = (p: string, dir: string) => p === dir || p.startsWith(dir + '/');

let socketOverride: string | null = null;
let storeOverride: string | null = null;
/** Tests: their own server's socket and their own login folder (null puts the real ones back). */
export function setDatabaseTestPaths(o: { socket?: string | null; store?: string | null }): void {
  if (o.socket !== undefined) socketOverride = o.socket;
  if (o.store !== undefined) { storeOverride = o.store; resolvedStore = null; }
}
const socketPath = () => socketOverride ?? DEFAULT_SOCKET;
export const loginStore = () => storeOverride ?? path.join(DATA_DIR, 'databases');

/* ------------------------------------------------ the project folder ------------------------------------------------ */

/**
 * The project folder a request names, as its real path: inside a project root, a project folder itself (not a folder in
 * one), and never a locked or skipped folder (lib/folderSafety.ts). 400/403/404 in plain words otherwise.
 */
export function projectFolder(ctx: Ctx, folder: unknown): string {
  const bad = pathProblem(folder);
  if (bad) throw fail(400, bad);
  let real: string;
  try { real = ctx.sessions.resolveProjectDir(folder as string); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail(404, 'That folder no longer exists.');
    throw fail(400, (e as Error).message);
  }
  const probe = new FolderProbe();
  const locked = probe.lockedWhy(real);
  if (locked) throw fail(403, lockedSentence(locked));
  const skipped = probe.skippedWhy(real);
  if (skipped) throw fail(403, `CodeWorks never opens ${skipped}.`);
  if (projectFolderOf(real, scanRootsOf(ctx.settings.get()))?.path !== real) throw fail(400, 'Databases are declared for a project folder; this folder is not one.');
  return real;
}

/* -------------------------------------------------- the declaration ------------------------------------------------- */

/** A path in the project as a declaration may give it: relative, no "..", never in .git or .codeworks. Null when bad. */
function cleanFile(p: unknown): string | null {
  if (typeof p !== 'string' || !p || Buffer.byteLength(p) > 1024 || /[\0-\x1f]/.test(p) || p.startsWith('/')) return null;
  const segs = p.split('/');
  if (path.posix.normalize(p) !== p || segs.some((s) => s === '' || s === '.' || s === '..' || s === '.git' || s === '.codeworks')) return null;
  return p;
}

/** One declaration checked: the clean copy, or why it is refused. */
export function checkDeclaration(x: unknown): Declaration | string {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return 'each entry must be an object like {"id":"shop","engine":"mariadb","database":"shop"}';
  const o = x as Record<string, unknown>;
  if (typeof o.id !== 'string' || !ID_RE.test(o.id)) return 'id: lower-case letters, digits, "-" and "_", up to 40, starting with a letter or digit';
  if (o.engine === 'mariadb') {
    if (typeof o.database !== 'string' || !DB_RE.test(o.database)) return `${o.id}: database: letters, digits and "_", up to 64`;
    if (SYSTEM_DBS.has(o.database.toLowerCase())) return `${o.id}: ${o.database} is MariaDB's own database, never a project's`;
    return { id: o.id, engine: 'mariadb', database: o.database };
  }
  if (o.engine === 'sqlite') {
    const file = cleanFile(o.file);
    if (!file) return `${o.id}: file: a path inside the project, like data/app.db (never in .git or .codeworks)`;
    return { id: o.id, engine: 'sqlite', file };
  }
  return `${o.id}: engine must be "mariadb" or "sqlite"`;
}

/** The project's .codeworks folder when it is a plain folder (null when there is none; throws when it is a link or a file). */
function codeworksDir(real: string, create: boolean): string | null {
  const cw = path.join(real, '.codeworks');
  let st = lstatOr(cw);
  if (!st && create) { fs.mkdirSync(cw, { mode: 0o700 }); st = lstatOr(cw); }
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isDirectory()) throw fail(409, ".codeworks in this project isn't a plain folder, so CodeWorks doesn't use it.");
  return cw;
}

/** The declaration file's text, read safely (never through a link, a pipe, or past 64 KB): null when there is none. */
function declarationText(real: string): { text: string } | { problem: string } | null {
  const cw = codeworksDir(real, false);
  if (!cw) return null;
  const file = path.join(real, DECLARATION_FILE);
  const st = lstatOr(file);
  if (!st) return null;
  if (!st.isFile()) return { problem: `${DECLARATION_FILE} isn't a plain file, so it was not read.` };
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const fst = fs.fstatSync(fd);
      if (!fst.isFile()) return { problem: `${DECLARATION_FILE} isn't a plain file, so it was not read.` };
      if (fst.size > MAX_DECLARATION_BYTES) return { problem: `${DECLARATION_FILE} is over 64 KB, so it was not read.` };
      return { text: fs.readFileSync(fd, 'utf8') };
    } finally { fs.closeSync(fd); }
  } catch (e) { return { problem: `${DECLARATION_FILE} couldn't be read: ${(e as Error).message}` }; }
}

/** The file as an object with a "databases" list, or why it isn't one. */
function declarationObject(real: string): { obj: Record<string, unknown>; list: unknown[] } | { problem: string } | null {
  const t = declarationText(real);
  if (!t || 'problem' in t) return t;
  let v: unknown;
  try { v = JSON.parse(t.text); } catch { return { problem: `${DECLARATION_FILE} isn't valid JSON.` }; }
  const list = v && typeof v === 'object' && !Array.isArray(v) ? (v as { databases?: unknown }).databases : undefined;
  if (!Array.isArray(list)) return { problem: `${DECLARATION_FILE} needs a "databases" list.` };
  return { obj: v as Record<string, unknown>, list };
}

/**
 * The project's declarations, and what was refused in the file (each with why). Never follows a link. `unreadable`: the
 * file is there but couldn't be read at all, so no declaration can be told missing from it.
 */
export function readDeclarations(real: string): { declarations: Declaration[]; problems: string[]; unreadable?: true } {
  const o = declarationObject(real);
  if (!o) return { declarations: [], problems: [] };
  // The file is there but couldn't be read as a list at all (a link, too big, broken JSON, a failed read).
  if ('problem' in o) return { declarations: [], problems: [o.problem], unreadable: true };
  const out: Declaration[] = [];
  const problems: string[] = [];
  for (const x of o.list.slice(0, MAX_DECLARATIONS)) {
    const d = checkDeclaration(x);
    if (typeof d === 'string') problems.push(d);
    else if (out.some((e) => e.id === d.id)) problems.push(`${d.id}: declared twice; the first one counts`);
    else out.push(d);
  }
  if (o.list.length > MAX_DECLARATIONS) problems.push(`Only the first ${MAX_DECLARATIONS} databases are read.`);
  return { declarations: out, problems };
}

function writeDeclarationFile(real: string, obj: Record<string, unknown>): void {
  const cw = codeworksDir(real, true)!;
  const st = lstatOr(path.join(real, DECLARATION_FILE));
  if (st && !st.isFile()) throw fail(409, `${DECLARATION_FILE} isn't a plain file, so CodeWorks doesn't write it.`);
  atomicWrite(cw, 'databases.json', JSON.stringify(obj, null, 2) + '\n', 0o600);
  keepCodeworksPrivate(cw);
}

/** Write the project's declarations (all of them; each checked first). Atomic, private, never through a link. */
export function writeDeclarations(real: string, list: unknown): Declaration[] {
  if (!Array.isArray(list) || list.length > MAX_DECLARATIONS) throw fail(400, `databases must be a list of at most ${MAX_DECLARATIONS}.`);
  const out: Declaration[] = [];
  for (const x of list) {
    const d = checkDeclaration(x);
    if (typeof d === 'string') throw fail(400, d);
    if (out.some((o) => o.id === d.id)) throw fail(400, `${d.id} is declared twice.`);
    out.push(d);
  }
  writeDeclarationFile(real, { databases: out });
  return out;
}

/**
 * Add one declaration, or remove one by its id, in the file as it is on disk now (never a stale copy): every other
 * entry, and any other field, is kept as it is. A file that can't be read as a "databases" list is never overwritten.
 */
export function changeDeclarations(real: string, op: { add?: unknown; remove?: unknown }): Declaration[] {
  const o = declarationObject(real);
  if (o && 'problem' in o) throw fail(409, `${o.problem} Fix it by hand first: CodeWorks doesn't overwrite it.`);
  const obj = o ? o.obj : {};
  let list = o ? [...o.list] : [];
  const idOf = (x: unknown) => (x && typeof x === 'object' ? (x as { id?: unknown }).id : undefined);
  if (op.remove !== undefined) {
    if (!list.some((x) => idOf(x) === op.remove)) throw fail(404, 'This project declares no database by that name.');
    list = list.filter((x) => idOf(x) !== op.remove);
  }
  if (op.add !== undefined) {
    const d = checkDeclaration(op.add);
    if (typeof d === 'string') throw fail(400, d);
    if (list.some((x) => idOf(x) === d.id)) throw fail(409, `${d.id} is declared already.`);
    if (list.length >= MAX_DECLARATIONS) throw fail(400, `A project declares at most ${MAX_DECLARATIONS} databases.`);
    list.push(d);
  }
  writeDeclarationFile(real, { ...obj, databases: list });
  return readDeclarations(real).declarations;
}

/** Write `name` in `dir` through a new temp file and a rename (never through a link; the folder is checked by the caller). */
function atomicWrite(dir: string, name: string, data: string, mode: number): void {
  const tmp = path.join(dir, `.${name}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
  try {
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (fs.realpathSync(dir) !== dir) throw fail(409, 'The folder changed while it was being written.');
    fs.renameSync(tmp, path.join(dir, name));
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

/** One declared database, or 404. */
export function declarationOf(real: string, id: unknown): Declaration {
  const d = readDeclarations(real).declarations.find((x) => x.id === id);
  if (!d) throw fail(404, 'This project declares no database by that name.');
  return d;
}

/* ----------------------------------------------------- the logins ---------------------------------------------------- */

/** The login's key: the project's real path, the engine and the database (a declaration renamed elsewhere finds none). */
export function loginKey(real: string, d: Declaration): string {
  return crypto.createHash('sha256').update(`${real}\0${d.engine}\0${d.database ?? ''}`).digest('hex').slice(0, 40);
}

let resolvedStore: string | null = null;
/** The login folder, checked and made private once, then used as that same path (null while there is none). */
function storeDir(create: boolean): string | null {
  if (resolvedStore && lstatOr(resolvedStore)?.isDirectory()) return resolvedStore;
  const dir = loginStore();
  let st = lstatOr(dir);
  if (!st && create) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); st = lstatOr(dir); }
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isDirectory() || fs.realpathSync(dir) !== path.resolve(dir)) throw fail(500, "CodeWorks' database login folder isn't a plain folder.");
  fs.chmodSync(dir, 0o700);
  resolvedStore = path.resolve(dir);
  return resolvedStore;
}

/**
 * Which login: 'read', the Database window's (read-only, use one that can only read); 'restore', the one database
 * restore points copy and put back with (it needs rights to dump and to write), kept apart in "<key>.rw.*".
 */
export type LoginKind = 'read' | 'restore';
const fileKey = (real: string, d: Declaration, kind: LoginKind) => loginKey(real, d) + (kind === 'restore' ? '.rw' : '');

/** Who the login is (never the password), or null when none is set up for this project and database. */
export function loginOf(real: string, d: Declaration, kind: LoginKind = 'read'): LoginInfo | null {
  if (d.engine !== 'mariadb') return null;
  const dir = storeDir(false);
  if (!dir) return null;
  const key = fileKey(real, d, kind);
  const cnf = lstatOr(path.join(dir, `${key}.cnf`));
  if (!cnf?.isFile()) return null;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, `${key}.json`), 'utf8')) as Record<string, unknown>;
    if (v.project !== real || v.database !== d.database || typeof v.user !== 'string') return null;
    return { user: v.user, created: v.created === true, at: typeof v.at === 'number' ? v.at : 0 };
  } catch { return null; }
}

/** Save the login for this project and database (the option file the client reads; the password goes nowhere else). */
function checkLogin(d: Declaration, user: unknown, password: unknown): { user: string; cnf: string } {
  if (d.engine !== 'mariadb') throw fail(400, 'Only a MariaDB database has a login.');
  if (typeof user !== 'string' || !USER_RE.test(user)) throw fail(400, 'The login name: letters, digits, ".", "-" and "_", up to 80.');
  if (typeof password !== 'string' || !password || password.length > 200 || /[\0-\x1f\x7f]/.test(password)) throw fail(400, 'The password: 1 to 200 characters, no line breaks.');
  const quoted = '"' + password.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  return { user, cnf: `[client]\nuser=${user}\npassword=${quoted}\n` };
}

/** Save the login for this project and database without trying it (tests; createLogin tries it first). */
export function saveLogin(real: string, d: Declaration, user: unknown, password: unknown, created = false, kind: LoginKind = 'read'): LoginInfo {
  const c = checkLogin(d, user, password);
  const dir = storeDir(true)!;
  atomicWrite(dir, `${fileKey(real, d, kind)}.cnf`, c.cnf, 0o600);
  return writeLoginInfo(dir, real, d, c.user, created, kind);
}
function writeLoginInfo(dir: string, real: string, d: Declaration, user: string, created: boolean, kind: LoginKind): LoginInfo {
  const info: LoginInfo = { user, created, at: Date.now() };
  atomicWrite(dir, `${fileKey(real, d, kind)}.json`, JSON.stringify({ project: real, engine: d.engine, database: d.database, kind, ...info }) + '\n', 0o600);
  return info;
}

/**
 * Try a login first (SELECT 1 with its own rights, from a new option file of its own), and only when it signs in put it
 * in place of the project's login for this database: a login that fails never replaces one that works.
 */
export async function trySaveLogin(real: string, d: Declaration, user: unknown, password: unknown, created = false, kind: LoginKind = 'read',
  check?: (trialCnf: string) => Promise<string | null>): Promise<LoginInfo> {
  const c = checkLogin(d, user, password);
  const dir = storeDir(true)!;
  const key = fileKey(real, d, kind);
  const trial = path.join(dir, `.${key}.${crypto.randomBytes(6).toString('hex')}.try.cnf`);
  const fd = fs.openSync(trial, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, c.cnf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    const r = await runMariadb(real, d, kind === 'restore' ? 'restore' : 'declared', 'SELECT 1', 1, trial);
    if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'sign-in');
    // A caller's own check of the login (its grants), from the same trial file: a refusal keeps nothing.
    const no = check ? await check(trial) : null;
    if (no) throw fail(400, no);
    fs.renameSync(trial, path.join(dir, `${key}.cnf`));
  } catch (e) { try { fs.unlinkSync(trial); } catch { /* gone */ } throw e; }
  return writeLoginInfo(dir, real, d, c.user, created, kind);
}

/** Forget the login (CodeWorks' copy; a login it created stays on the server until the owner drops it). */
export function forgetLogin(real: string, d: Declaration, kind: LoginKind = 'read'): void {
  const dir = storeDir(false);
  if (!dir) return;
  const key = fileKey(real, d, kind);
  for (const f of [`${key}.cnf`, `${key}.json`]) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* none */ } }
}

/** Every login kept for this project (its real path), without passwords: for Delete project and Take everything with me. */
export function loginsOfProject(project: string): Array<{ key: string; kind: LoginKind; engine: string; database: string; user: string; created: boolean }> {
  const dir = storeDir(false);
  if (!dir) return [];
  const out: Array<{ key: string; kind: LoginKind; engine: string; database: string; user: string; created: boolean }> = [];
  let real = project;
  try { real = fs.realpathSync(project); } catch { /* gone: its path as given */ }
  for (const n of fs.readdirSync(dir)) {
    const m = /^([0-9a-f]{40}(\.rw)?)\.json$/.exec(n);
    if (!m) continue;
    try {
      const v = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as Record<string, unknown>;
      if (v.project === project || v.project === real) out.push({ key: m[1], kind: m[2] ? 'restore' : 'read', engine: String(v.engine), database: String(v.database), user: String(v.user), created: v.created === true });
    } catch { /* unreadable: not this project's */ }
  }
  return out;
}

/**
 * Forget every login kept for this project (CodeWorks' copies; logins it created stay on the server). `keepLane` keeps the
 * copy-database login (Delete project, while a copy site whose database it couldn't drop is still recorded).
 */
export function forgetProjectLogins(project: string, o: { keepLane?: boolean } = {}): void {
  const dir = storeDir(false);
  if (!dir) return;
  for (const l of loginsOfProject(project)) for (const f of [`${l.key}.cnf`, `${l.key}.json`]) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* gone */ } }
  // The project's scratch login (database restore points) and copy-database login, when their record names this project.
  let real = project;
  try { real = fs.realpathSync(project); } catch { /* gone: its path as given */ }
  const tag = projectTag(real);
  for (const kind of o.keepLane ? ['scr'] : ['scr', 'lane']) forgetKind(dir, project, real, tag, kind);
}

/** Forget one kind of the project's logins under this tag. False only when one of its files is there and couldn't be removed. */
function forgetKind(dir: string, project: string, real: string, tag: string, kind: string): boolean {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, `${tag}.${kind}.json`), 'utf8')) as Record<string, unknown>;
    if (v.project !== project && v.project !== real) return true;
  } catch { return true; /* none, or unreadable: not this project's */ }
  let ok = true;
  for (const f of [`${tag}.${kind}.cnf`, `${tag}.${kind}.json`]) {
    try { fs.unlinkSync(path.join(dir, f)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') ok = false; }
  }
  return ok;
}

/**
 * Forget only the project's copy-database login (CodeWorks' copy; a login it created stays on the server), under the tag
 * of its real path and of the path as given (a folder moved or gone since). False when it is still stored (a file that
 * couldn't be removed), so a caller keeps its note to try again.
 */
export function forgetLaneLogin(project: string): boolean {
  const dir = storeDir(false);
  if (!dir) return false;
  let real = project;
  try { real = fs.realpathSync(project); } catch { /* gone: its path as given */ }
  const tags = [...new Set([projectTag(real), projectTag(project)])];
  return tags.map((tag) => forgetKind(dir, project, real, tag, 'lane')).every(Boolean);
}

/** The name of the read-only login CodeWorks creates for this project and database. */
export const createdUserOf = (real: string, d: Declaration) => `cw_ro_${loginKey(real, d).slice(0, 12)}`;

/**
 * What creating the read-only login runs, as the owner is shown it (the password as a placeholder), and the hash that
 * approves exactly that.
 */
export function loginPlan(real: string, d: Declaration): { user: string; sql: string; hash: string } {
  if (d.engine !== 'mariadb' || !d.database) throw fail(400, 'Only a MariaDB database has a login.');
  if (SYSTEM_DBS.has(d.database.toLowerCase())) throw fail(403, `${d.database} is MariaDB's own database: CodeWorks never makes a login for it.`);
  const user = createdUserOf(real, d);
  const sql = loginSql(user, d.database, '<a new random password, kept only by CodeWorks>');
  return { user, sql, hash: crypto.createHash('sha256').update(`${real}\0${d.id}\0${d.database}\0${sql}`).digest('hex') };
}
/**
 * In a GRANT, "_" and "%" in a database name are patterns (a_b would also match axb): each is escaped, so the grant is
 * for exactly the one database. (DB_RE allows no other special character, and no backtick.)
 */
export const grantName = (db: string) => db.replace(/[_%]/g, (c) => '\\' + c);
let escapeGrants = true;
/** Tests only: grant the name unescaped (to prove a login broader than its database is dropped again). */
export function setGrantEscapeForTests(on: boolean): void { escapeGrants = on; }
const loginSql = (user: string, db: string, password: string) =>
  `CREATE OR REPLACE USER '${user}'@'localhost' IDENTIFIED BY '${password}';\nGRANT SELECT, SHOW VIEW ON \`${escapeGrants ? grantName(db) : db}\`.* TO '${user}'@'localhost';\n`;

/* ---------------------------------------------------- running SQL ---------------------------------------------------- */

const hasExe = (p: string) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } };
let sandboxOverride: boolean | null = null;
/** Tests only: pretend bubblewrap is (true) or isn't (false) installed; null puts the real answer back. */
export function setDatabaseSandboxForTests(v: boolean | null): void { sandboxOverride = v; }
const bwrap = (): string | null => (sandboxOverride === false ? null : ['/usr/bin/bwrap', '/bin/bwrap'].find(hasExe) ?? null);
const prlimit = (): string | null => ['/usr/bin/prlimit', '/bin/prlimit'].find(hasExe) ?? null;

/** Why queries can't run on this server now, for this engine, or null. */
export function cantRun(engine: Engine): string | null {
  if (!bwrap()) return "Bubblewrap isn't installed on this server, so CodeWorks doesn't run database queries (it runs them only inside it).";
  if (engine === 'mariadb') {
    if (!hasExe(MARIADB_CLIENT)) return "MariaDB isn't installed on this server.";
    if (!lstatOr(socketPath())?.isSocket()) return "MariaDB isn't running on this server (its socket isn't there).";
  }
  return null;
}

interface Run { code: number | null; stdout: string; stderr: string; timedOut: boolean; tooBig: boolean; /** Stopped once a result set reached the rows asked for (runMariadb's stopAfterRows). */ rowCapped?: boolean }

interface SandboxOpts {
  /** Open files handed in as fd 3, 4 ... and bound read-only at these paths (never looked up by path again). */
  fdBinds?: Array<[number, string]>;
  /** Text on stdin; or `stdinFrom`, a stream (an import), piped in. */
  input?: string;
  stdinFrom?: NodeJS.ReadableStream;
  /** Write stdout to this stream instead of keeping it (a dump), up to `maxOut` bytes. */
  stdoutTo?: NodeJS.WritableStream;
  maxOut?: number;
  /** The time limit (default RUN_MS). */
  timeoutMs?: number;
  onOut?: (text: string) => void;
  beforeKill?: () => Promise<void>;
  /** Hands the caller a way to stop the run (a copy whose file can't be written). */
  stop?: (kill: () => void) => void;
}

/** Run a program under bubblewrap with only `binds` (host path → path inside, read-only). */
function sandboxed(cmd: string[], binds: Array<[string, string]>, o: SandboxOpts = {}): Promise<Run> {
  const bw = bwrap();
  if (!bw) return Promise.reject(fail(503, cantRun('sqlite')!));
  for (const d of [DATA_DIR, STATE_DIR]) if (within(path.resolve(os.tmpdir()), path.resolve(d))) return Promise.reject(fail(500, "The temp folder is inside CodeWorks' own data."));
  const fdBinds = o.fdBinds ?? [];
  const args = ['--die-with-parent', '--unshare-all', '--new-session', '--clearenv',
    '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'HOME', '/tmp', '--setenv', 'TMPDIR', '/tmp', '--setenv', 'LANG', 'C.UTF-8',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--proc', '/proc', '--dev', '/dev', '--size', String(64 * 1024 * 1024), '--tmpfs', '/tmp', '--dir', '/run/cw'];
  for (const [from, to] of binds) args.push('--ro-bind', from, to);
  fdBinds.forEach(([, to], i) => args.push('--ro-bind-fd', String(3 + i), to));
  const pl = prlimit();
  // No process-count limit: it counts every process of this account, and the sandbox's own pid namespace holds the run's.
  const argv = pl ? [pl, '--as=4294967296', '--fsize=16777216', '--', bw, ...args, ...cmd] : [bw, ...args, ...cmd];
  const maxOut = o.maxOut ?? MAX_OUTPUT_BYTES;
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: ['pipe', 'pipe', 'pipe', ...fdBinds.map(([fd]) => fd)], env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let bytes = 0;
    let timedOut = false;
    let tooBig = false;
    let done = false;
    const kill = () => {
      try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* gone */ }
      setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } }, KILL_GRACE_MS).unref();
    };
    // At the time limit: first the hook (the query stopped on the server), at most 3 s, then the process.
    o.stop?.(() => { if (!done) kill(); });
    const timer = setTimeout(() => {
      timedOut = true;
      void Promise.race([o.beforeKill?.().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]).finally(kill);
    }, o.timeoutMs ?? RUN_MS);
    child.stdout!.on('data', (b: Buffer) => {
      bytes += b.length;
      if (bytes > maxOut) { if (!tooBig) { tooBig = true; kill(); } return; }
      if (o.stdoutTo) { if (!o.stdoutTo.write(b)) { child.stdout!.pause(); o.stdoutTo.once('drain', () => child.stdout!.resume()); } }
      else { out.push(b); o.onOut?.(b.toString('utf8')); }
    });
    // stderr counts toward the same total as stdout (a run that floods it is stopped too); only its first 64 KB are kept.
    let errKept = 0;
    child.stderr!.on('data', (b: Buffer) => {
      bytes += b.length;
      if (bytes > maxOut) { if (!tooBig) { tooBig = true; kill(); } }
      if (errKept < 64 * 1024) { err.push(b); errKept += b.length; }
    });
    child.stdin!.on('error', () => undefined);
    child.on('error', (e) => { if (done) return; done = true; clearTimeout(timer); resolve({ code: null, stdout: '', stderr: e.message, timedOut, tooBig }); });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* all gone */ }
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut, tooBig });
    });
    if (o.stdinFrom) { o.stdinFrom.on('error', () => { try { child.stdin!.destroy(); } catch { /* gone */ } }); o.stdinFrom.pipe(child.stdin!); }
    else child.stdin!.end(o.input ?? '');
  });
}

/** Tests only: the sandboxed runner itself. */
export const sandboxedForTests = (cmd: string[], o: { timeoutMs?: number; maxOut?: number } = {}) => sandboxed(cmd, [], o);

/** Tests only: a run's error as the windows show it. */
export const runErrorForTests = (r: Run, what: string, o?: RunErrorOptions) => runError(r, what, o);

/** A run's error said plainly: masked first (it can quote the statement), then cut. */
// `limitMs`: the run's own time limit (a copy's or a put-back's minutes), said in its message; a query's 10 seconds
// when left out. `tooBigAdvice`: what to do about too much output ('' for none: a put-back has no rows to ask for).
type RunErrorOptions = { limitMs?: number; tooBigAdvice?: string };
const limitWords = (ms: number) => ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} minute${ms === 60_000 ? '' : 's'}` : `${Math.round(ms / 1000)} seconds`;
function runError(r: Run, what: string, o: RunErrorOptions = {}): HttpError {
  if (r.timedOut) return fail(408, `The ${what} took over ${limitWords(o.limitMs ?? QUERY_SECONDS * 1000)} and was stopped.`);
  const advice = o.tooBigAdvice ?? 'Ask for fewer rows or columns.';
  if (r.tooBig) return fail(413, `The ${what} gave over 8 MB of output, so it was stopped.${advice ? ` ${advice}` : ''}`);
  const line = r.stderr.split('\n').map((l) => l.trim()).filter(Boolean).find((l) => /^ERROR\b/.test(l)) ?? r.stderr.trim().split('\n').pop() ?? `it stopped with code ${r.code}`;
  const plain = maskSecrets(line.replace(/^ERROR (\d+) \([0-9A-Z]+\)(?: at line \d+)?: /, 'MariaDB error $1: ')).slice(0, 1000);
  return fail(400, looksSecret(plain) ? `The ${what} failed (the message was hidden: it looked like it held a secret).` : plain);
}

/** The MariaDB client's --xml output: each result set's columns and rows (NULL as null). */
export function parseXml(xml: string): Array<{ columns: string[]; rows: Array<Array<string | null>> }> {
  const unesc = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === 'lt') return '<'; if (k === 'gt') return '>'; if (k === 'amp') return '&'; if (k === 'quot') return '"'; if (k === 'apos') return "'";
    const n = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
  const sets: Array<{ columns: string[]; rows: Array<Array<string | null>> }> = [];
  for (const rs of xml.matchAll(/<resultset\b[^>]*?(?:\/>|>([\s\S]*?)<\/resultset>)/g)) {
    const columns: string[] = [];
    const rows: Array<Array<string | null>> = [];
    for (const row of (rs[1] ?? '').matchAll(/<row>([\s\S]*?)<\/row>/g)) {
      const vals: Array<string | null> = [];
      let i = 0;
      for (const f of row[1].matchAll(/<field name="([^"]*)"(\s+xsi:nil="true")?\s*(?:\/>|>([\s\S]*?)<\/field>)/g)) {
        if (rows.length === 0) columns.push(unesc(f[1]));
        vals[i++] = f[2] ? null : unesc(f[3] ?? '');
      }
      rows.push(vals);
    }
    sets.push({ columns, rows });
  }
  return sets;
}

/** The connection's id, printed first by every run with a declared login (so a run past its time can be stopped). */
const CONN_COL = 'cw_connection';

/**
 * The MariaDB client, under bubblewrap. `login`: 'declared' (the project's login for this database; `cnfPath` another
 * option file to try instead) or 'own' (this server account's own unix-socket login: creating a login). A declared run
 * prints its connection id first; when the run passes its time limit, the query is stopped on the server with KILL QUERY
 * (the same login may stop its own queries) before the client is killed.
 */
async function runMariadb(real: string, d: Declaration | null, login: 'declared' | DbLogin, sql: string, rowLimit: number, cnfPath?: string, database?: string | null, timeoutMs?: number, o: { stopAfterRows?: number } = {}): Promise<Run> {
  const { base, binds } = clientOf(MARIADB_CLIENT, real, d, login, cnfPath);
  const db = database === undefined ? d?.database : database;
  const cmd = [...base, '--binary-mode', '--sandbox', '--local-infile=0', '--xml', '--unbuffered', ...(db ? [`--database=${db}`] : [])];
  // Every run prints its connection id first, so a run past its time limit is stopped on the server too (KILL QUERY with
  // the same login: a login may stop its own queries). A declared (Database window) run is also read-only, with a
  // statement time limit and a row limit.
  const pre = login === 'declared'
    ? `SET SESSION TRANSACTION READ ONLY;\nSELECT CONNECTION_ID() AS ${CONN_COL};\nSET SESSION max_statement_time = ${QUERY_SECONDS};\nSET SESSION sql_select_limit = ${rowLimit};\n`
    : `SELECT CONNECTION_ID() AS ${CONN_COL};\n`;
  let seen = '';
  let conn: number | null = null;
  const killer = [...base, '--binary-mode', '--sandbox', '--local-infile=0'];
  // `stopAfterRows`: a statement's own LIMIT outranks sql_select_limit, so the rows of each result set are counted as they
  // come (a literal <row> or <resultset can't be inside a value or the statement: the XML escapes them) and the run is
  // stopped once one set has that many, instead of reading on to the 8 MB limit. The caller sets it above `rowLimit`, so
  // only a set past the session's row limit (its own LIMIT) stops the run. The output is then cut right after that row,
  // whatever else had already arrived, so the result is the same on every run.
  let tail = '';
  let rows = 0;
  let rowCapped = false;
  let stopRun: (() => void) | null = null;
  const run = await sandboxed(cmd, binds, {
    input: pre + sql + (sql.trimEnd().endsWith(';') ? '\n' : ';\n'),
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(o.stopAfterRows ? { stop: (k: () => void) => { stopRun = k; } } : {}),
    onOut: (t) => {
      if (o.stopAfterRows && !rowCapped) {
        const s = tail + t;
        // Only what ends past the last chunk's kept tail is new (a tag cut between two chunks is counted once).
        for (const m of s.matchAll(/<resultset\b|<\/row>/g)) {
          if (m.index + m[0].length <= tail.length) continue;
          if (m[0] === '</row>') rows++; else rows = 0;
          if (rows >= o.stopAfterRows) { rowCapped = true; stopRun?.(); break; }
        }
        tail = s.slice(-16);
      }
      if (conn !== null || seen.length > 4096) return;
      seen += t;
      const m = new RegExp(`<field name="${CONN_COL}">(\\d+)</field>`).exec(seen);
      if (m) conn = Number(m[1]);
    },
    beforeKill: async () => { if (conn !== null) await sandboxed(killer, binds, { input: `KILL QUERY ${conn};\n` }); },
  });
  if (!rowCapped || !o.stopAfterRows) return run;
  const at = rowCapAt(run.stdout, o.stopAfterRows);
  return { ...run, rowCapped, stdout: at < 0 ? run.stdout : `${run.stdout.slice(0, at)}\n</resultset>` };
}

/** Where the first result set to reach `n` rows has its n-th row end (-1: none did). */
function rowCapAt(out: string, n: number): number {
  let rows = 0;
  for (const m of out.matchAll(/<resultset\b|<\/row>/g)) {
    if (m[0] === '</row>') rows++; else rows = 0;
    if (rows >= n) return m.index + m[0].length;
  }
  return -1;
}

/**
 * A MariaDB program's start (the client or mariadb-dump) and its binds: the server's socket, and the login: 'declared'
 * (the Database window's read login), 'restore' (restore points' login, "<key>.rw.cnf"), or 'own' (this server
 * account's own unix-socket login). `cnfPath`: another option file to try instead.
 */
function clientOf(program: string, real: string, d: Declaration | null, login: 'declared' | DbLogin, cnfPath?: string): { base: string[]; binds: Array<[string, string]> } {
  const why = cantRun('mariadb');
  if (why) throw fail(503, why);
  const binds: Array<[string, string]> = [[socketPath(), '/run/cw/mysqld.sock']];
  const base = [program];
  if (login !== 'own') {
    const cnf = cnfPath ?? (login === 'scratch' ? path.join(storeDir(false) ?? '/nonexistent', scratchCnf(real)) : login === 'lane' ? path.join(storeDir(false) ?? '/nonexistent', laneCnf(real)) : path.join(storeDir(false) ?? '/nonexistent', `${fileKey(real, d!, login === 'restore' ? 'restore' : 'read')}.cnf`));
    if (!lstatOr(cnf)?.isFile()) throw fail(409, login === 'restore' ? 'No restore login is set up for this database yet.' : login === 'scratch' ? 'No scratch login is set up yet.' : login === 'lane' ? "No copy-database login is set up for this project yet." : 'No login is set up for this database yet.');
    binds.push([cnf, '/run/cw/my.cnf']);
    base.push('--defaults-file=/run/cw/my.cnf');
  } else base.push('--no-defaults', `--user=${os.userInfo().username}`);
  // mariadb-dump has no --connect-timeout; the client does.
  base.push('--socket=/run/cw/mysqld.sock', ...(program === MARIADB_CLIENT ? ['--connect-timeout=5'] : []));
  return { base, binds };
}

/** A declared run's result sets, without the connection id it printed first. */
function setsOf(r: Run): Array<{ columns: string[]; rows: Array<Array<string | null>> }> {
  const sets = parseXml(r.stdout);
  return sets[0]?.columns.length === 1 && sets[0].columns[0] === CONN_COL ? sets.slice(1) : sets;
}

/**
 * Open the SQLite file a declaration names, once, and its -wal and -shm files when it has them (a database in WAL mode
 * keeps its newest changes there; without them a read shows old data): every folder on the way a plain folder (never a
 * link), each file opened with O_NOFOLLOW, checked on the handle as a plain file with no other name (a hard link could be
 * CodeWorks' own database under another name), and the handle's own path (/proc/self/fd) checked to be that path in the
 * project. The handles are what the sandbox gets (--ro-bind-fd), so no path is looked up again. The caller closes them.
 */
function openSqlite(real: string, d: Declaration): Array<[number, string]> {
  let cur = real;
  const segs = d.file!.split('/');
  for (const s of segs.slice(0, -1)) {
    cur = path.join(cur, s);
    const st = lstatOr(cur);
    if (!st) throw fail(404, `${d.file} isn't there.`);
    if (st.isSymbolicLink()) throw fail(400, `${path.relative(real, cur)} is a link; CodeWorks never opens a database through a link.`);
    if (!st.isDirectory()) throw fail(400, `${d.file} isn't a plain file.`);
  }
  const file = path.join(cur, segs[segs.length - 1]);
  const opened: Array<[number, string]> = [];
  /** One file: its handle, or null when it isn't there (only the -wal and -shm files may be missing). */
  const openOne = (p: string, label: string, must: boolean): number | null => {
    let fd: number;
    try { fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' && !must) return null;
      if (code === 'ENOENT') throw fail(404, `${label} isn't there.`);
      if (code === 'ELOOP') throw fail(400, `${label} is a link; CodeWorks never opens a database through a link.`);
      throw fail(400, `${label} can't be opened (${code ?? (e as Error).message}).`);
    }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) throw fail(400, `${label} isn't a plain file.`);
      if (st.nlink !== 1) throw fail(400, `${label} has another name too (a hard link), so CodeWorks doesn't open it: it could be a file from outside the project.`);
      let at = '';
      try { at = fs.readlinkSync(`/proc/self/fd/${fd}`); } catch { /* checked below */ }
      if (at !== p || !within(at, real)) throw fail(400, `${label} changed while it was being opened; CodeWorks never opens a database through a link.`);
      return fd;
    } catch (e) { fs.closeSync(fd); throw e; }
  };
  try {
    const main = openOne(file, d.file!, true)!;
    opened.push([main, '/run/cw/db.sqlite']);
    const wal = openOne(`${file}-wal`, `${d.file}-wal`, false);
    if (wal !== null) opened.push([wal, '/run/cw/db.sqlite-wal']);
    const shm = openOne(`${file}-shm`, `${d.file}-shm`, false);
    if (shm !== null) opened.push([shm, '/run/cw/db.sqlite-shm']);
    // WAL mode (header bytes 18 and 19 are 2) with a -wal file but no -shm beside it: the newest changes can't be read
    // safely, and a read would show old data, so it is refused plainly.
    const head = Buffer.alloc(20);
    fs.readSync(main, head, 0, 20, 0);
    if (head[18] === 2 && head[19] === 2 && wal !== null && shm === null) {
      throw fail(409, `${d.file} is in WAL mode and its newest changes are in ${d.file}-wal, which can't be read without ${d.file}-shm, so it isn't shown (it would show old data). Close the program writing it, or open it again in a moment.`);
    }
    return opened;
  } catch (e) { for (const [fd] of opened) fs.closeSync(fd); throw e; }
}

/** The program the SQLite child runs (plain JavaScript, given with -e; nothing of CodeWorks' own). */
const SQLITE_CHILD = `
const D = require('/run/cw/bs3');
let input = '';
process.stdin.on('data', (b) => { input += b; });
process.stdin.on('end', () => {
  const out = (v) => process.stdout.write(JSON.stringify(v));
  try {
    const q = JSON.parse(input);
    const db = new D('/run/cw/db.sqlite', { readonly: true, fileMustExist: true });
    const val = (v) => v === null || v === undefined ? null : Buffer.isBuffer(v) ? '(binary, ' + v.length + ' bytes)' : String(v);
    const run = (sql, max) => {
      const st = db.prepare(sql);
      if (!st.reader) throw new Error('Only a statement that returns rows can run here (this window reads, it never writes).');
      st.raw(true);
      const columns = st.columns().map((c) => c.name);
      const rows = [];
      for (const r of st.iterate()) { if (rows.length >= max) break; rows.push(r.map(val)); }
      return { columns, rows };
    };
    if (q.kind === 'layout') {
      const tables = run("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name", 5000).rows.map((r) => r[0]);
      const t = tables.map((name) => ({ name,
        cols: db.prepare('SELECT name, type, pk FROM pragma_table_info(?)').raw(true).all(name).map((r) => [String(r[0]), String(r[1] || ''), r[2] ? 'PRI' : '']),
        fks: db.prepare('SELECT "from", "table" FROM pragma_foreign_key_list(?)').raw(true).all(name).map((r) => [String(r[0]), String(r[1])]) }));
      out({ ok: true, layout: t });
    } else out({ ok: true, sets: [run(q.sql, q.max)] });
  } catch (e) { out({ ok: false, error: String(e && e.message || e) }); }
});
`;

let bs3Dir: string | null = null;
const sqliteModule = (): string => {
  if (!bs3Dir) {
    const req = createRequire(import.meta.url);
    const main = req.resolve('better-sqlite3');
    let dir = path.dirname(main);
    while (path.basename(dir) !== 'better-sqlite3' && dir !== path.dirname(dir)) dir = path.dirname(dir);
    bs3Dir = dir;
  }
  return bs3Dir;
};

async function runSqlite(real: string, d: Declaration, q: { kind: 'query' | 'layout'; sql?: string; max?: number }): Promise<{ sets?: Array<{ columns: string[]; rows: Array<Array<string | null>> }>; layout?: Array<{ name: string; cols: string[][]; fks: string[][] }> }> {
  const why = cantRun('sqlite');
  if (why) throw fail(503, why);
  const fds = openSqlite(real, d);
  let r: Run;
  try { r = await sandboxed([NODE, '-e', SQLITE_CHILD], [[NODE, NODE], [sqliteModule(), '/run/cw/bs3']], { input: JSON.stringify(q), fdBinds: fds }); } finally { for (const [fd] of fds) fs.closeSync(fd); }
  if (r.timedOut || r.tooBig || r.code === null) throw runError(r, 'query');
  let v: { ok?: boolean; error?: string; sets?: Array<{ columns: string[]; rows: Array<Array<string | null>> }>; layout?: Array<{ name: string; cols: string[][]; fks: string[][] }> };
  try { v = JSON.parse(r.stdout); } catch { throw runError({ ...r, stderr: r.stderr || 'the SQLite reader gave no answer' }, 'query'); }
  if (!v.ok) {
    const msg = maskSecrets(`SQLite error: ${v.error ?? 'unknown'}`).slice(0, 1000);
    throw fail(400, looksSecret(msg) ? 'The query failed (the message was hidden: it looked like it held a secret).' : msg);
  }
  return v;
}

/* ------------------------------------------------ masking the results ------------------------------------------------ */

/**
 * Hide what looks secret, then cut: a column whose name looks like a password or key shows dots, and so does any value
 * that reads like one (lib/secretish.ts), unless `unmask` (the owner pressed Show hidden values). Long values are cut
 * after masking, never before.
 */
export function maskResult(set: { columns: string[]; rows: Array<Array<string | null>> }, maxRows: number, unmask: boolean): Result {
  const hideCol = set.columns.map((c) => secretColumn(c));
  let masked = 0;
  // A column's name or alias can carry a secret too (SELECT 'key' AS "sk-..."): hidden the same way.
  const columns = set.columns.map((c) => (!unmask && looksSecret(c) ? (masked++, MASK) : c));
  const rows = set.rows.slice(0, maxRows).map((r) => r.map((v, i) => {
    if (v === null) return null;
    if (!unmask && (hideCol[i] || looksSecret(v))) { masked++; return MASK; }
    return v.length > MAX_VALUE_CHARS ? v.slice(0, MAX_VALUE_CHARS) + '…' : v;
  }));
  return { columns, rows, truncated: set.rows.length > maxRows, masked, statements: 1 };
}

/* --------------------------------------------------- what the window asks ------------------------------------------------- */

const rowsWanted = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n > 0 ? Math.min(n, MAX_ROWS) : DEFAULT_ROWS);

/** Run one query the owner typed, read-only, on a declared database. */
export async function query(real: string, d: Declaration, sql: unknown, o: { maxRows?: unknown; unmask?: boolean } = {}): Promise<Result> {
  if (typeof sql !== 'string' || !sql.trim()) throw fail(400, 'Type a query.');
  if (Buffer.byteLength(sql) > MAX_SQL_BYTES) throw fail(400, 'A query may be at most 64 KB.');
  if (sql.includes('\0')) throw fail(400, 'A query cannot hold a NUL character.');
  const max = rowsWanted(o.maxRows);
  if (d.engine === 'sqlite') {
    const v = await runSqlite(real, d, { kind: 'query', sql, max: max + 1 });
    return maskResult(v.sets![0], max, o.unmask === true);
  }
  // The session's row limit is max + 1 (one more shows the rows were cut). Only a statement whose own LIMIT outranks it
  // can give more: the run is stopped at max + 2, so a query that just reaches the row limit runs all its statements.
  const r = await runMariadb(real, d, 'declared', sql, max + 1, undefined, undefined, undefined, { stopAfterRows: max + 2 });
  if (!r.rowCapped && (r.code !== 0 || r.timedOut || r.tooBig)) throw runError(r, 'query');
  // Stopped past the row limit: the sets read so far, the last one cut after that row (runMariadb did the cut).
  const sets = setsOf(r);
  const last = sets[sets.length - 1] ?? { columns: [], rows: [] };
  return { ...maskResult(last, max, o.unmask === true), statements: sets.length };
}

/** The tables (and views) of a declared database. */
export async function tables(real: string, d: Declaration): Promise<Array<{ name: string; type: string }>> {
  if (d.engine === 'sqlite') {
    const v = await runSqlite(real, d, { kind: 'query', sql: "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name", max: 5000 });
    return v.sets![0].rows.map((r) => ({ name: String(r[0]), type: r[1] === 'view' ? 'view' : 'table' }));
  }
  const r = await runMariadb(real, d, 'declared', 'SHOW FULL TABLES', 5000);
  if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'table list');
  const set = setsOf(r)[0] ?? { columns: [], rows: [] };
  return set.rows.map((x) => ({ name: String(x[0]), type: x[1] === 'VIEW' ? 'view' : 'table' }));
}

/** The first rows of one table. */
export async function tableRows(real: string, d: Declaration, table: unknown, o: { maxRows?: unknown; unmask?: boolean } = {}): Promise<Result> {
  if (typeof table !== 'string' || !TABLE_RE.test(table)) throw fail(400, 'That is not a table name this window can open.');
  return query(real, d, d.engine === 'sqlite' ? `SELECT * FROM "${table}"` : `SELECT * FROM \`${table}\``, o);
}

/** Create the read-only login (clean edition), exactly as `loginPlan` showed it (`hash`), and keep it. */
const creating = new Map<string, Promise<unknown>>();
export function createLogin(ctx: Ctx, real: string, d: Declaration, hash: unknown): Promise<LoginInfo> {
  // One at a time per login: two presses never interleave CREATE OR REPLACE, the check and a DROP.
  const key = d.engine === 'mariadb' ? loginKey(real, d) : '';
  const prev = creating.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => createLoginNow(ctx, real, d, hash));
  const tail = next.catch(() => undefined);
  creating.set(key, tail);
  void tail.then(() => { if (creating.get(key) === tail) creating.delete(key); });
  return next;
}
async function createLoginNow(ctx: Ctx, real: string, d: Declaration, hash: unknown): Promise<LoginInfo> {
  const plan = loginPlan(real, d);
  if (hash !== plan.hash) throw fail(409, 'What would run changed since it was shown. Look at it again.');
  const password = crypto.randomBytes(24).toString('hex');
  const r = await runMariadb(real, null, 'own', loginSql(plan.user, d.database!, password), 1);
  if (r.code !== 0) {
    const e = runError({ ...r, stderr: r.stderr.split(password).join(MASK) }, 'login set-up');
    throw fail(e.statusCode === 400 ? 409 : e.statusCode, `${e.message} (CodeWorks creates it with this server account's own MariaDB login; where that can't, name a login instead.)`);
  }
  // What the server now says the login may do: exactly USAGE, and SELECT and SHOW VIEW on the one database. Anything
  // broader, and the login is dropped again.
  const grants = await runMariadb(real, null, 'own', `SHOW GRANTS FOR '${plan.user}'@'localhost'`, 1);
  const lines = grants.code === 0 ? (setsOf(grants)[0]?.rows ?? []).map((r) => String(r[0] ?? '')) : null;
  const want = [`GRANT USAGE ON *.* TO \`${plan.user}\`@\`localhost\``, `GRANT SELECT, SHOW VIEW ON \`${grantName(d.database!)}\`.* TO \`${plan.user}\`@\`localhost\``];
  const ok = lines !== null && lines.length === 2 && lines.every((l) => want.includes(l.replace(/ IDENTIFIED BY PASSWORD '[^']*'/, '')));
  if (!ok) {
    const dropped = await runMariadb(real, null, 'own', `DROP USER IF EXISTS '${plan.user}'@'localhost'`, 1);
    if (dropped.code !== 0) throw fail(500, `The new login could do more than read ${d.database}, and removing it failed: run DROP USER '${plan.user}'@'localhost' as a MariaDB administrator. Nothing was kept.`);
    throw fail(409, `The new login could do more than read ${d.database}, so it was removed again and nothing was kept.`);
  }
  return trySaveLogin(real, d, plan.user, password, true);
}

/* ---------------------------------------------------- the layout ---------------------------------------------------- */

export const MAX_LAYOUT_BYTES = 512 * 1024;
/** A name Mermaid takes: letters, digits, "_" and "-", never starting with a digit. */
export const mermaidName = (s: string) => { const n = s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || '_'; return /^[0-9]/.test(n) ? `_${n}` : n; };

/** The database's tables, columns and keys as a Mermaid erDiagram (cut, with a note, past 512 KB). */
export async function layoutText(real: string, d: Declaration): Promise<{ text: string; tables: number; cut: boolean }> {
  let tablesOf: Array<{ name: string; cols: string[][]; fks: string[][] }>;
  if (d.engine === 'sqlite') tablesOf = (await runSqlite(real, d, { kind: 'layout' })).layout ?? [];
  else {
    const r = await runMariadb(real, d, 'declared',
      'SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_KEY FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION;\n'
      + 'SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL', 100_000);
    if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'layout');
    const [cols, fks] = setsOf(r);
    const by = new Map<string, { name: string; cols: string[][]; fks: string[][] }>();
    for (const c of cols?.rows ?? []) {
      const t = String(c[0]);
      if (!by.has(t)) by.set(t, { name: t, cols: [], fks: [] });
      by.get(t)!.cols.push([String(c[1]), String(c[2] ?? ''), String(c[3] ?? '')]);
    }
    for (const f of fks?.rows ?? []) by.get(String(f[0]))?.fks.push([String(f[1]), String(f[2])]);
    tablesOf = [...by.values()];
  }
  const lines = ['erDiagram', `    %% Drawn by CodeWorks from the database "${mermaidName(d.id)}" (Draw layout in the Database window). Drawing it again replaces this file.`];
  const rels: Array<{ to: string; line: string }> = [];
  const drawn = new Set<string>();
  // A running count of the bytes so far (lines and relations), so the cap check never re-joins the whole text.
  let bytes = lines.reduce((b, l) => b + Buffer.byteLength(l) + 1, 0);
  let cut = false;
  let n = 0;
  for (const t of tablesOf) {
    const fkCols = new Set(t.fks.map((f) => f[0]));
    const name = mermaidName(t.name);
    const block = [`    ${name} {`, ...t.cols.map(([c, type, key]) => `        ${mermaidName(type.split(/[\s(]/)[0] || 'value')} ${mermaidName(c)}${key === 'PRI' ? ' PK' : fkCols.has(c) ? ' FK' : ''}`), '    }'];
    const mine = t.fks.map(([c, to]) => ({ to: mermaidName(to), line: `    ${mermaidName(to)} ||--o{ ${name} : "${mermaidName(c)}"` }));
    const add = [...block, ...mine.map((r) => r.line)].reduce((b, l) => b + Buffer.byteLength(l) + 1, 0);
    if (bytes + add > MAX_LAYOUT_BYTES - 4096) { cut = true; break; }
    bytes += add;
    lines.push(...block);
    rels.push(...mine);
    drawn.add(name);
    n++;
  }
  if (cut) lines.push(`    %% Only the first ${n} of ${tablesOf.length} tables: the drawing stops at 512 KB.`);
  return { text: [...lines, ...rels.filter((r) => drawn.has(r.to)).map((r) => r.line)].join('\n') + '\n', tables: n, cut };
}

/** Write the layout to <project>/docs/diagrams/<id>-schema.mmd (replacing it: that is the point), never through a link. */
export function writeLayout(real: string, d: Declaration, text: string): string {
  let dir = real;
  for (const s of ['docs', 'diagrams']) {
    dir = path.join(dir, s);
    let st = lstatOr(dir);
    if (!st) {
      fs.mkdirSync(dir, { mode: 0o755 });
      // CodeWorks runs with umask 077; a folder it makes in a project is an ordinary one. Changed through the folder's
      // own handle (never by its path again, which a link could have taken meanwhile).
      const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      try { fs.fchmodSync(fd, 0o755); } finally { fs.closeSync(fd); }
      st = lstatOr(dir);
    }
    if (!st || st.isSymbolicLink() || !st.isDirectory()) throw fail(409, `${path.relative(real, dir)} isn't a plain folder, so the layout wasn't written.`);
  }
  const name = `${d.id}-schema.mmd`;
  const cur = lstatOr(path.join(dir, name));
  if (cur && !cur.isFile()) throw fail(409, `docs/diagrams/${name} isn't a plain file, so it wasn't replaced.`);
  atomicWrite(dir, name, text, 0o644);
  return `docs/diagrams/${name}`;
}

/* --------------------------------------- copying and putting back (restore points) --------------------------------------- */

/**
 * The login database restore points copy and put back a database with: on a clean server, this server
 * account's own unix-socket login (the client server's `dev`, which may do anything); at home, the restore login the owner
 * stored for this project and database ("<key>.rw.cnf"), or null while there is none.
 */
/**
 * The logins database restore points use: 'own' (this server account's own unix-socket login, clean edition), 'restore'
 * (the project's stored restore login for one database) and 'scratch' (one login, for every project, whose only rights
 * are on the scratch databases `cw\_restore\_%`: a put-back proves a copy in a scratch database with it, so nothing in
 * that load can reach a real database, whatever the copy holds).
 */
export type DbLogin = 'own' | 'restore' | 'scratch' | 'lane';
export function restoreLoginFor(real: string, d: Declaration): 'own' | 'restore' | null {
  if (d.engine !== 'mariadb') return null;
  if (isClean()) return 'own';
  return loginOf(real, d, 'restore') ? 'restore' : null;
}

/** Statements run with a restore login (no read-only session), in `database` (default the declared one; null: none). */
export async function sqlAs(real: string, d: Declaration, login: DbLogin, sql: string, database?: string | null, timeoutMs?: number): Promise<Array<{ columns: string[]; rows: Array<Array<string | null>> }>> {
  const r = await runMariadb(real, d, login, sql, 0, undefined, database, timeoutMs);
  // A step given its own limit (a copy's row counts: 5 minutes) says that limit when stopped, never a query's 10 seconds.
  if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'database step', timeoutMs ? { limitMs: timeoutMs } : {});
  return setsOf(r);
}

/** A name safe to write between backticks and between single quotes alike (MariaDB table names nearly always are). */
const plainName = (n: string) => n.length > 0 && n.length <= 64 && !/[`'\\\0]/.test(n);

/** Each table and view of `database`: its engine, estimated rows and bytes, and when it last changed (a cheap signature). */
export async function tableInfo(real: string, d: Declaration, login: DbLogin, database: string): Promise<Array<{ name: string; type: string; engine: string; bytes: number; sig: string }>> {
  if (!DB_RE.test(database)) throw fail(400, 'That is not a database name.');
  const [set] = await sqlAs(real, d, login, `SELECT TABLE_NAME, TABLE_TYPE, IFNULL(ENGINE, ''), IFNULL(DATA_LENGTH, 0) + IFNULL(INDEX_LENGTH, 0), CONCAT_WS('/', IFNULL(TABLE_ROWS, ''), IFNULL(DATA_LENGTH, ''), IFNULL(CREATE_TIME, ''), IFNULL(UPDATE_TIME, '')) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${database}' ORDER BY TABLE_NAME`, null);
  return (set?.rows ?? []).map((r) => ({ name: String(r[0]), type: r[1] === 'VIEW' ? 'view' : 'table', engine: String(r[2] ?? ''), bytes: Number(r[3] ?? 0), sig: String(r[4] ?? '') }));
}

/** Exact row counts of every table (not views) in `database`; a table whose name can't be written safely counts -1. */
export async function rowCounts(real: string, d: Declaration, login: DbLogin, database: string): Promise<Record<string, number>> {
  const info = (await tableInfo(real, d, login, database)).filter((t) => t.type === 'table');
  const out: Record<string, number> = {};
  const safe = info.filter((t) => plainName(t.name));
  for (const t of info) if (!plainName(t.name)) out[t.name] = -1;
  for (let i = 0; i < safe.length; i += 200) {
    const part = safe.slice(i, i + 200);
    // Counting a big table takes time: the copy's own time limit, and KILL QUERY past it.
    const [set] = await sqlAs(real, d, login, part.map((t) => `SELECT '${t.name}', COUNT(*) FROM \`${database}\`.\`${t.name}\``).join(' UNION ALL '), null, DUMP_MS);
    for (const r of set?.rows ?? []) out[String(r[0])] = Number(r[1]);
  }
  return out;
}

/** How long a copy may take (it holds the project's restore points queue meanwhile), a put-back, and the most a copy may be before compression. */
export const DUMP_MS = 5 * 60_000;
export const LOAD_MS = 10 * 60_000;
export const MAX_DUMP_BYTES = 2 * 1024 ** 3;

/**
 * Reads mariadb-dump's output line by line as bytes pass (never decoding a chunk on its own, so a character split across
 * two chunks is never changed, and never holding a long line: a row's INSERT line goes through as it comes, only its first
 * bytes are kept to read the table's name). It counts the tables the copy creates (`CREATE TABLE \`t\``) and the rows it
 * writes (one `INSERT INTO \`t\` VALUES (...);` line per row: the copy is made with --skip-extended-insert, and the dump
 * writes a line break inside a value as \n), never counting lines between `DELIMITER ;;` and `DELIMITER ;` (the bodies of
 * triggers, procedures and events). These are the copy's own counts: a put-back is proved against them, never against
 * counts taken in a separate query while the database was in use.
 *
 * With `emit` it also passes the text on: an INSERT line exactly as it is; any other line (whole, then decoded) through
 * `rewrite`, which may return the line changed, or null to leave it out. A line other than an INSERT longer than
 * MAX_OTHER_LINE is passed on unchanged (or left out when rewrite would drop its kind of line: inside a DELIMITER block
 * with dropBlocks), or, with refuseLong, stops the text with an error.
 */
const INSERT_HEAD = Buffer.from('INSERT INTO `');
const CREATE_HEAD = Buffer.from('CREATE TABLE `');
const HEAD_BYTES = 600;
const MAX_OTHER_LINE = 4 * 1024 * 1024;
export class DumpScanner {
  tables: Record<string, number> = {};
  /** Triggers the text creates (`/*!50003 CREATE*\/ /*!50017 DEFINER=...*\/ /*!50003 TRIGGER ...`). */
  triggers = 0;
  /** Inside DELIMITER ;; ... DELIMITER ; (a trigger, procedure or event). */
  private block = false;
  private head: Buffer[] = [];
  private headLen = 0;
  private kind: 'unknown' | 'insert' | 'other' | 'long' = 'unknown';
  private other: Buffer[] = [];
  private otherLen = 0;
  constructor(private o: { emit?: (b: Buffer) => void; rewrite?: (line: string, inBlock: boolean) => string | null; dropBlocks?: boolean; refuseLong?: boolean; insertBytes?: (b: Buffer) => void } = {}) {}

  push(chunk: Buffer): void {
    let pos = 0;
    while (pos < chunk.length) {
      const nl = chunk.indexOf(0x0a, pos);
      const seg = chunk.subarray(pos, nl < 0 ? chunk.length : nl);
      this.part(seg);
      if (nl < 0) return;
      this.endLine();
      pos = nl + 1;
    }
  }
  end(): void { if (this.headLen || this.kind !== 'unknown') this.endLine(false); }

  private name(b: Buffer, from: number): string | null {
    const text = b.subarray(from).toString('utf8');
    let out = '';
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '`') { if (text[i + 1] === '`') { out += '`'; i++; continue; } return out; }
      out += text[i];
    }
    return null;
  }
  /** Decide what this line is, from its first bytes (or all of it, when it ends sooner). */
  private decide(): void {
    const h = Buffer.concat(this.head);
    this.head = [h];
    if (!this.block && h.subarray(0, INSERT_HEAD.length).equals(INSERT_HEAD)) {
      const n = this.name(h, INSERT_HEAD.length);
      if (n !== null) this.tables[n] = (this.tables[n] ?? 0) + 1;
      this.kind = 'insert';
      this.o.insertBytes?.(h);
      this.o.emit?.(h);
    } else {
      if (!this.block && h.subarray(0, CREATE_HEAD.length).equals(CREATE_HEAD)) { const n = this.name(h, CREATE_HEAD.length); if (n !== null) this.tables[n] ??= 0; }
      this.kind = 'other';
      this.other = [h];
      this.otherLen = h.length;
    }
    this.head = [];
    this.headLen = 0;
  }
  private part(seg: Buffer): void {
    if (!seg.length) return;
    if (this.kind === 'unknown') {
      this.head.push(seg);
      this.headLen += seg.length;
      if (this.headLen >= HEAD_BYTES) this.decide();
      return;
    }
    if (this.kind === 'insert') { this.o.insertBytes?.(seg); this.o.emit?.(seg); return; }
    if (this.kind === 'long') { if (!(this.block && this.o.dropBlocks)) this.o.emit?.(seg); return; }
    this.other.push(seg);
    this.otherLen += seg.length;
    if (this.otherLen > MAX_OTHER_LINE) {
      if (this.o.refuseLong) throw new Error('the copy holds a line other than a row over 4 MB, which a scratch load does not pass on, so it was stopped');
      if (!(this.block && this.o.dropBlocks)) this.o.emit?.(Buffer.concat(this.other));
      this.other = []; this.otherLen = 0; this.kind = 'long';
    }
  }
  private endLine(newline = true): void {
    if (this.kind === 'unknown') this.decide();
    const nlb = newline ? Buffer.from('\n') : Buffer.alloc(0);
    if (this.kind === 'insert') this.o.emit?.(nlb);
    else if (this.kind === 'long') { if (!(this.block && this.o.dropBlocks)) this.o.emit?.(nlb); }
    else {
      if (this.o.refuseLong && this.otherLen > MAX_OTHER_LINE) throw new Error('the copy holds a line other than a row over 4 MB, which a scratch load does not pass on, so it was stopped');
      const line = Buffer.concat(this.other).toString('utf8');
      const t = line.replace(/\r$/, '').trim();
      if (this.block && /^\/\*!50003 CREATE\*\/ .*\/\*!50003 TRIGGER /.test(line)) this.triggers++;
      if (t === 'DELIMITER ;;') this.block = true; // the DELIMITER line itself belongs to its block
      const out = this.o.rewrite ? this.o.rewrite(line, this.block) : line;
      if (t === 'DELIMITER ;') this.block = false;
      if (out !== null && this.o.emit) this.o.emit(Buffer.from(out + (newline ? '\n' : ''), 'utf8'));
    }
    this.kind = 'unknown'; this.other = []; this.otherLen = 0; this.head = []; this.headLen = 0;
  }
}

/**
 * Copy the declared database into `file` (gzip, mode 600, made new: a file already there is an error), with mariadb-dump
 * under bubblewrap: --single-transaction (consistent for InnoDB tables), routines, events, triggers, one INSERT per row.
 * Returns its size and the rows per table the copy holds (DumpScanner). A copy that fails, can't be written (a full
 * disk) or passes `maxBytes` leaves nothing behind.
 */
export async function dumpDatabase(real: string, d: Declaration, login: 'own' | 'restore' | 'lane' | 'declared', file: string, maxBytes = MAX_DUMP_BYTES, o: { noData?: boolean; database?: string; objects?: boolean } = {}): Promise<{ bytes: number; tables: Record<string, number>; triggers: number }> {
  // Two files: the tables, views and rows (no trigger, procedure or event: the scratch load reads only this one, with no
  // DELIMITER block in it to follow), and beside it the triggers, procedures and events (objectsFile), loaded only into
  // the real database. `noData`: the tables' structure only (a copy's database, when the database is too big).
  // `database`: another database than the declared one (only a copy's own, with its login: lanes' final copy).
  if (o.database !== undefined && (login !== 'lane' || !laneNameRe(real).test(o.database))) throw fail(500, "Only a copy's own database is copied by its name, with its own login.");
  const rows = await dumpPart(real, d, login, file, maxBytes, ['--skip-triggers', ...(o.noData ? ['--no-data'] : [])], o.database);
  try {
    // `objects: false` (a read-only login, which may not read triggers and procedures): an empty objects file.
    if (o.objects === false) { fs.writeFileSync(objectsFile(file), zlib.gzipSync(Buffer.alloc(0)), { flag: 'wx', mode: 0o600 }); return { ...rows, triggers: 0 }; }
    const obj = await dumpPart(real, d, login, objectsFile(file), maxBytes, ['--no-create-info', '--no-data', '--triggers', '--add-drop-trigger', '--routines', '--events'], o.database);
    return { bytes: rows.bytes + obj.bytes, tables: rows.tables, triggers: obj.triggers };
  } catch (e) { try { fs.unlinkSync(file); } catch { /* gone */ } throw e; }
}
/** The triggers, procedures and events of a copy: `<id>-<db>.obj.sql.gz` beside `<id>-<db>.sql.gz`. */
export const objectsFile = (file: string) => file.replace(/\.sql\.gz$/, '.obj.sql.gz');

async function dumpPart(real: string, d: Declaration, login: 'own' | 'restore' | 'lane' | 'declared', file: string, maxBytes: number, what: string[], database?: string): Promise<{ bytes: number; tables: Record<string, number>; triggers: number }> {
  if (d.engine !== 'mariadb' || !d.database) throw fail(400, 'Only a MariaDB database can be copied.');
  const { base, binds } = clientOf(MARIADB_DUMP, real, d, login);
  const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.part`;
  const out = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 });
  const gz = zlib.createGzip({ level: 6 });
  const counter = new DumpScanner();
  let writeErr: Error | null = null;
  let stopRun: (() => void) | null = null;
  const onErr = (e: Error) => { writeErr ??= e; stopRun?.(); };
  // Handlers at once: a full disk or a read-only folder ends the copy, never CodeWorks (an unhandled 'error').
  out.on('error', onErr);
  gz.on('error', onErr);
  gz.pipe(out);
  const closed = new Promise<void>((res) => { out.on('close', () => res()); });
  const sink = { write: (b: Buffer) => { counter.push(b); return writeErr ? true : gz.write(b); }, once: (ev: string, fn: () => void) => gz.once(ev, fn) } as unknown as NodeJS.WritableStream;
  try {
    const r = await sandboxed([...base, '--single-transaction', '--hex-blob', '--skip-dump-date',
      '--skip-extended-insert', '--no-tablespaces', '--default-character-set=utf8mb4', ...what, database ?? d.database!], binds,
      { stdoutTo: sink, maxOut: maxBytes, timeoutMs: DUMP_MS, stop: (k) => { stopRun = k; } });
    counter.end();
    gz.end();
    await closed;
    if (writeErr) throw fail(507, `The copy couldn't be written: ${(writeErr as Error).message}`);
    if (r.tooBig) throw fail(413, `The database is over ${Math.round(maxBytes / 1024 ** 2)} MB before compression (the room the restore points store has left), so it wasn't copied.`);
    if (r.code !== 0 || r.timedOut) throw runError(r, 'copy', { limitMs: DUMP_MS });
    const fd = fs.openSync(tmp, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.linkSync(tmp, file); // never over a file already there
    fs.unlinkSync(tmp);
    return { bytes: fs.statSync(file).size, tables: counter.tables, triggers: counter.triggers };
  } catch (e) {
    gz.destroy(); out.destroy();
    try { fs.unlinkSync(tmp); } catch { /* none */ }
    throw e;
  }
}

/** A `user@host` as a DEFINER clause writes it. */
const DEFINER = String.raw`DEFINER=(?:` + '`' + String.raw`(?:[^` + '`' + String.raw`]|` + '``' + String.raw`)*` + '`' + String.raw`|'(?:[^'\\]|\\.)*'|[A-Za-z0-9_.$-]+)@(?:` + '`' + String.raw`(?:[^` + '`' + String.raw`]|` + '``' + String.raw`)*` + '`' + String.raw`|'(?:[^'\\]|\\.)*'|[A-Za-z0-9_.%-]+)`;
/**
 * The DEFINER clauses mariadb-dump writes, each only at the start of its own line:
 *   a view's      `/*!50013 DEFINER=u@h SQL SECURITY ... *\/`
 *   a trigger's or an event's  `/*!50003 CREATE*\/ /*!50017 DEFINER=u@h*\/ /*!50003 TRIGGER ...` (50106/50117 for events)
 *   a procedure's or a function's  `CREATE DEFINER=u@h PROCEDURE ...`
 */
const DEFINER_VIEW = new RegExp(String.raw`^(\/\*!50013 )` + DEFINER + String.raw`\s*`);
const DEFINER_OBJECT = new RegExp(String.raw`^(\/\*!\d{5} CREATE\*\/ \/\*!\d{5} )` + DEFINER + String.raw`\s*`);
const DEFINER_ROUTINE = new RegExp(String.raw`^CREATE ` + DEFINER + String.raw`\s+`);

/**
 * The copy's text on its way into MariaDB (DumpScanner, by bytes; an INSERT line is never changed).
 *  - `strip`: each DEFINER clause the dump writes is taken out (see above), so views, triggers, procedures and events are
 *    made with the loading login as their definer. Only for a login whose rights reach no further than the declared
 *    database (a home restore login, checked, or the scratch login): with this server account's own login (the clean
 *    edition) they are never taken out, so an object keeps exactly the rights it was made with.
 *  - `rename` (a scratch load): the database's own name, as a whole word, is swapped for the scratch database's in every
 *    line but a row's, so a view, trigger, procedure or event naming its own database is made in the scratch one. Only
 *    letters, digits and `_` are swapped for letters, digits and `_`: every quote, backtick, backslash, comment mark and
 *    semicolon stays exactly where it was, so the scratch load is split into the same statements as the real load
 *    (taking the name out instead could join or split statements: the re-check's case). That holds while statements end
 *    in `;` or `;;` and the client keeps one character set, so a scratch load stops on the word DELIMITER (but for the
 *    dump's own two lines) and on the client's \C command in a line other than a row's.
 *  - `refuseDelimiter`: a DELIMITER line stops the load (the scratch load of the file of tables, views and rows).
 *  - With `rename`, a line other than a row's over 4 MB stops the load too (it couldn't be swapped).
 */
export function stripDefiners(rename?: { from: string; to: string; qualified?: boolean }, strip = true, refuseDelimiter = !!rename): Transform {
  // `qualified` (a copy database's load): only the name where it qualifies another, `shop`.x or shop.x, and never
  // where it is itself qualified (`db`.`shop`: a table or column named like the database stays as it is).
  const swap = rename && DB_RE.test(rename.from) && DB_RE.test(rename.to)
    ? new RegExp(rename.qualified
      ? String.raw`(?<![\p{L}\p{N}_$.])(?<!\.` + '`' + String.raw`)` + rename.from + String.raw`(?=` + '`' + String.raw`?\.)`
      : String.raw`(?<![\p{L}\p{N}_$])` + rename.from + String.raw`(?![\p{L}\p{N}_$])`, 'gu')
    : null;
  if (rename && !swap) throw fail(500, 'That is not a database name.');
  const isDelimiter = (l: string) => /^\s*delimiter\b/i.test(l);
  // The swap keeps every statement where it was only while the statements end in `;` or `;;` (no letter, digit or `_`)
  // and the client reads the text in one character set: a line other than a row's holding the client's \C command (which
  // switches it; a database named like a character set, gbk or big5, would be swapped out of it in a scratch load only)
  // stops a scratch load.
  // so a scratch load is stopped by the word DELIMITER anywhere (the client may take it as a command in the middle of a
  // line), but for the dump's own `DELIMITER ;;` and `DELIMITER ;` lines in the file of triggers, procedures and events.
  const word = /delimiter/i;
  const wordStop = () => new Error("the copy holds the word DELIMITER somewhere other than the dump's own DELIMITER ;; and DELIMITER ; lines, so it can't be proved in a scratch database and the scratch load was stopped");
  let tail = '';
  const insertBytes = rename ? (b: Buffer) => { const t = tail + b.toString('latin1'); if (word.test(t)) throw wordStop(); tail = t.slice(-8); } : undefined;
  const fix = (line: string): string | null => {
    const t = strip ? line.replace(DEFINER_VIEW, '$1').replace(DEFINER_OBJECT, '$1').replace(DEFINER_ROUTINE, 'CREATE ') : line;
    const out = swap ? t.replace(swap, rename!.to) : t;
    tail = '';
    // The rows file holds tables, views and rows only: a DELIMITER line there (a trigger, procedure or event) is never
    // sent on in a scratch load, and the load stops (checked on the line as it came and as it goes on).
    if (refuseDelimiter && (isDelimiter(line) || isDelimiter(out))) throw new Error('the copy holds a DELIMITER block where only tables and rows belong, so the scratch load was stopped');
    if (rename && line.includes('\\C')) throw new Error("the copy holds the client's \\C command (it switches the character set), so it can't be proved in a scratch database and the scratch load was stopped");
    if (rename && (word.test(line) || word.test(out))) {
      const dumpsOwn = !refuseDelimiter && out === line && /^DELIMITER ;;?$/.test(line.replace(/\r$/, ''));
      if (!dumpsOwn) throw wordStop();
    }
    return out;
  };
  let scan: DumpScanner;
  return new Transform({
    construct(cb: (e?: Error | null) => void) { scan = new DumpScanner({ emit: (b) => this.push(b), rewrite: fix, refuseLong: !!rename, insertBytes }); cb(); },
    transform(chunk: Buffer, _enc: string, cb: (e?: Error | null) => void) { try { scan.push(chunk); cb(); } catch (e) { cb(e as Error); } },
    flush(cb: (e?: Error | null) => void) { try { scan.end(); cb(); } catch (e) { cb(e as Error); } },
  });
}

/** Both files of a copy are plain files (never a link): a copy counts only then. */
export function copyFilesThere(file: string): boolean {
  return [file, objectsFile(file)].every((f) => lstatOr(f)?.isFile() === true);
}

/**
 * Put a copy (from dumpDatabase) into a database, under bubblewrap.
 *  - `into: 'real'`: into the declared database with the restore login: its tables, views and rows, then its triggers,
 *    procedures and events (the objects file). Both files must be there, or nothing is loaded.
 *  - `into: <scratch name>`: the tables, views and rows only, with the project's scratch login (rights on its own scratch
 *    databases alone), to prove the copy. Its file holds no DELIMITER block; one that does is refused before it reaches
 *    MariaDB.
 * Each file is opened once (never through a link) and closed, with its unzip stream, when its load ends; a file that
 * can't be read or unzipped is an error, never a quiet half load.
 */
export async function importDump(real: string, d: Declaration, login: DbLogin, file: string, into: 'real' | string): Promise<void> {
  const scratch = into !== 'real';
  const database = scratch ? into : d.database!;
  if (!DB_RE.test(database)) throw fail(400, 'That is not a database name.');
  if (scratch && (login !== 'scratch' || !scratchNameOf(real).test(database))) throw fail(500, "A scratch load runs only into one of this project's scratch databases, with its scratch login.");
  if (!scratch && !copyFilesThere(file)) throw fail(409, "Nothing was put back: this copy's files aren't both there (its tables and rows, and its triggers, procedures and events).");
  await loadOne(real, d, login, { path: file }, database, scratch);
  if (!scratch) await loadOne(real, d, login, { path: objectsFile(file) }, database, false);
}

/** A put-back's own copy of a point's two files, and their sha256 (privateCopy). */
async function loadOne(real: string, d: Declaration, login: DbLogin, from: { path: string } | { fd: number; id: string; want: string }, database: string, scratch: boolean, refuseDelimiter = scratch): Promise<void> {
  const { base, binds } = clientOf(MARIADB_CLIENT, real, d, login);
  // A file by name is opened without following a link and without waiting (a pipe never holds CodeWorks up), checked on
  // the handle; a private copy's handle is read from its start and left open for its owner.
  const src = 'fd' in from ? fromStart(from.fd, from.id) : fs.createReadStream('', { fd: openPlain(from.path), autoClose: true });
  // What a private copy's load read is hashed as it goes: it must be what was copied, every time.
  const read = 'fd' in from ? crypto.createHash('sha256') : null;
  if (read) src.on('data', (c) => read.update(c as Buffer));
  const gunzip = zlib.createGunzip();
  // DEFINER kept with this server account's own login; taken out for the restore and scratch logins (both checked to
  // reach no further than their databases). Into the scratch database: its own name taken out of view bodies.
  const strip = stripDefiners(scratch ? { from: d.database!, to: database, ...(login === 'lane' ? { qualified: true } : {}) } : undefined, login !== 'own', refuseDelimiter);
  let readErr: Error | null = null;
  let stopRun: (() => void) | null = null;
  const onErr = (e: Error) => { readErr ??= e; stopRun?.(); };
  src.on('error', onErr); gunzip.on('error', onErr); strip.on('error', onErr);
  try {
    const r = await sandboxed([...base, '--binary-mode', '--sandbox', '--local-infile=0', `--database=${database}`], binds,
      { stdinFrom: src.pipe(gunzip).pipe(strip), timeoutMs: LOAD_MS, stop: (k) => { stopRun = k; } });
    if (readErr) throw fail(500, `The copy couldn't be read: ${(readErr as Error).message}`);
    if (r.code !== 0 || r.timedOut || r.tooBig) {
      // A view of the copy's that reads another database: the scratch login can't read it, so the copy can't be proved.
      const other = scratch ? /command denied to user .* for table `([^`]+)`\./.exec(r.stderr) : null;
      if (other && other[1] !== database) throw fail(409, `The copy can't be proved in a scratch database: something in it (a view, trigger, procedure or event) reads from the database ${other[1]}, which the scratch login may not reach. Nothing was put back.`);
      throw runError(r, 'put-back', { limitMs: LOAD_MS, tooBigAdvice: '' });
    }
    if (read && 'want' in from && read.digest('hex') !== from.want) throw fail(409, scratch ? 'Nothing was put back into the database: the copy changed while it was being proved in the scratch database.' : 'the copy changed while it was being loaded.');
  } finally {
    src.destroy(); gunzip.destroy(); strip.destroy();
  }
}

/**
 * A put-back's own copy of a point's two files: open read-only handles to files whose names are already gone (copied,
 * reopened, then unlinked with their folder), and their sha256. Nothing else can open them by a name any more, so the
 * scratch proof and the real load read exactly what was copied: each load hashes what it read and checks it against the
 * copy's hash, and checkPrivateCopy hashes the handles again from the start before the real load.
 * The caller closes them (closePrivateCopy).
 *
 * An accepted limit: a program running as this same server account can still reach the open copy through
 * /proc/<pid>/fd; such a program could reach the database's logins anyway (the hashes catch a change it makes, never one
 * it doesn't). The real guard of the real database is the loading login's own rights.
 */
export interface PrivateCopy { rows: number; objects: number; hashes: [string, string]; ids: [string, string] }

/** Open a file without following a link or waiting (a pipe), checked as a plain file on the handle. */
function openPlain(file: string): number {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try { if (!fs.fstatSync(fd).isFile()) throw fail(409, "That copy's file isn't a plain file, so nothing was loaded from it."); } catch (e) { fs.closeSync(fd); throw e; }
  return fd;
}
/**
 * A handle's whole content as a stream from its start, read through a handle of its own (the same file, reopened through
 * /proc/self/fd and checked to be the same file): the kept handle is never closed by a stream (destroy() closes the
 * handle it reads, whatever autoClose says).
 */
const fileId = (fd: number) => { const st = fs.fstatSync(fd); return `${st.dev}:${st.ino}`; };
function fromStart(fd: number, id: string): fs.ReadStream {
  const own = fs.openSync(`/proc/self/fd/${fd}`, fs.constants.O_RDONLY);
  if (fileId(own) !== id) { fs.closeSync(own); throw fail(500, "The put-back's own copy couldn't be read again."); }
  return fs.createReadStream('', { fd: own, start: 0, autoClose: true });
}
/** sha256 of a handle's whole content, read as a stream (never blocking the event loop). */
async function sha256OfFd(fd: number, id: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const chunk of fromStart(fd, id)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * At the start of a put-back: the point's two copy files copied once (each from a handle: no link, a plain file, no
 * waiting on a pipe), with streams, into a new private folder under `base` (mode 700, files 600; never in a project or
 * anything served), hashed as they are written, then each reopened read-only and kept open, and both names and the
 * folder removed at once.
 */
export async function privateCopy(source: string, base: string): Promise<PrivateCopy> {
  const dir = path.join(base, `putback-${Date.now().toString(16)}-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const opened: number[] = [];
  const hashes: string[] = [];
  const ids: string[] = [];
  try {
    for (const [from, name] of [[source, 'rows.sql.gz'], [objectsFile(source), 'objects.sql.gz']] as const) {
      const to = path.join(dir, name);
      const h = crypto.createHash('sha256');
      const rs = fs.createReadStream('', { fd: openPlain(from), autoClose: true }); // its handle closes with the stream
      rs.on('data', (c) => h.update(c as Buffer));
      await pipeline(rs, fs.createWriteStream(to, { flags: 'wx', mode: 0o600 }));
      const fd = fs.openSync(to, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      opened.push(fd);
      ids.push(fileId(fd)); // which file it is, kept from the start: every later read checks it reads that one
      fs.fchmodSync(fd, 0o400); // read-only for its owner too
      hashes.push(h.digest('hex'));
    }
  } catch (e) {
    for (const fd of opened) { try { fs.closeSync(fd); } catch { /* gone */ } }
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true }); // the names go: only the handles reach the copy now
  } catch (e) {
    for (const fd of opened) { try { fs.closeSync(fd); } catch { /* gone */ } }
    throw e;
  }
  return { rows: opened[0], objects: opened[1], hashes: [hashes[0], hashes[1]], ids: [ids[0], ids[1]] };
}

/** The private copy still hashes as it did when it was copied (and proved): else 409, nothing loaded. */
export async function checkPrivateCopy(c: PrivateCopy): Promise<void> {
  if (await sha256OfFd(c.rows, c.ids[0]) !== c.hashes[0] || await sha256OfFd(c.objects, c.ids[1]) !== c.hashes[1]) {
    throw fail(409, 'Nothing was put back into the database: the copy changed after it was proved in the scratch database.');
  }
}
export function closePrivateCopy(c: PrivateCopy): void {
  for (const fd of [c.rows, c.objects]) { try { fs.closeSync(fd); } catch { /* closed */ } }
}

/**
 * Load a private copy (its handles): into one of this project's scratch databases with its scratch login (the rows file,
 * then the objects file, both with the database's own name swapped for the scratch one's; the rows file may hold no
 * DELIMITER block), or into the real database with the restore login ('real'). Both from their start.
 */
export async function loadPrivate(real: string, d: Declaration, login: DbLogin, c: PrivateCopy, into: 'real' | string): Promise<void> {
  const scratch = into !== 'real';
  const database = scratch ? into : d.database!;
  if (!DB_RE.test(database)) throw fail(400, 'That is not a database name.');
  if (scratch && (login !== 'scratch' || !scratchNameOf(real).test(database))) throw fail(500, "A scratch load runs only into one of this project's scratch databases, with its scratch login.");
  await loadOne(real, d, login, { fd: c.rows, id: c.ids[0], want: c.hashes[0] }, database, scratch, scratch);
  await loadOne(real, d, login, { fd: c.objects, id: c.ids[1], want: c.hashes[1] }, database, scratch, false);
}

/* --------------------------------------------- the scratch login (per project) --------------------------------------------- */

/**
 * Each project has its own scratch login and its own scratch databases: `cw_restore_<p>_<t><r>`, where p is 12 hex
 * digits of the project (its real path's hash), t the time in hex and r 4 random hex digits. Its login's only rights are
 * on `cw\_restore\_<p>\_%` (escaped, so the pattern matches only those names), so no project's load can reach another
 * project's scratch database, or any real database.
 */
export const projectTag = (real: string) => crypto.createHash('sha256').update(real).digest('hex').slice(0, 12);
export const scratchNameOf = (real: string) => new RegExp(`^cw_restore_${projectTag(real)}_[0-9a-f]{11}[0-9a-f]{4}$`);
/** A new scratch database name for this project (the time in it lets start-up clean only older ones). */
export const newScratchName = (real: string) => `cw_restore_${projectTag(real)}_${Date.now().toString(16).padStart(11, '0')}${crypto.randomBytes(2).toString('hex')}`;
/** When a scratch name was made (ms), or NaN. */
export const scratchNameTime = (name: string) => parseInt(/^cw_restore_[0-9a-f]{12}_([0-9a-f]{11})[0-9a-f]{4}$/.exec(name)?.[1] ?? '', 16);
/** The grant target of a project's scratch databases, as SHOW GRANTS writes it. */
export const scratchTarget = (real: string) => `\`cw\\_restore\\_${projectTag(real)}\\_%\``;

const scratchCnf = (real: string) => `${projectTag(real)}.scr.cnf`;
const scratchJson = (real: string) => `${projectTag(real)}.scr.json`;

/** The project's scratch login (never its password), or null while there is none. */
export function scratchLoginOf(real: string): { user: string; created: boolean } | null {
  const dir = storeDir(false);
  if (!dir || !lstatOr(path.join(dir, scratchCnf(real)))?.isFile()) return null;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, scratchJson(real)), 'utf8')) as Record<string, unknown>;
    return typeof v.user === 'string' && v.project === real ? { user: v.user, created: v.created === true } : null;
  } catch { return null; }
}

/** The privilege names SHOW GRANTS may list for a login of ours (anything else, a column list included, is refused). */
const KNOWN_PRIVS = new Set(['ALL PRIVILEGES', 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES',
  'LOCK TABLES', 'CREATE VIEW', 'SHOW VIEW', 'TRIGGER', 'EVENT', 'CREATE ROUTINE', 'ALTER ROUTINE', 'SHOW CREATE ROUTINE',
  'CREATE TEMPORARY TABLES', 'EXECUTE', 'DELETE HISTORY']);

/**
 * An allow-list over a login's own SHOW GRANTS lines: each must be exactly `GRANT USAGE ON *.* TO <self>` (optionally
 * with its password hash) or `GRANT <privileges> ON <one allowed target>.* TO <self>`, with no grant option. Anything
 * else (a role granted to it, default or not, SET DEFAULT ROLE, EXECUTE on a procedure, a function or a package, another
 * database, a name it can't read) is refused. Returns why, or null.
 */
export function grantsOutside(lines: string[], user: string, targets: string[]): string | null {
  const self = '`' + user.replace(/`/g, '``') + '`@`localhost`';
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const usage = new RegExp(`^GRANT USAGE ON \\*\\.\\* TO ${esc(self)}(?: IDENTIFIED BY PASSWORD '[^']*')?$`);
  const onTarget = new RegExp(`^GRANT ([A-Z][A-Z ,]*[A-Z]) ON (${targets.map(esc).join('|')})\\.\\* TO ${esc(self)}$`);
  for (const l of lines) {
    if (usage.test(l)) continue;
    const m = onTarget.exec(l);
    if (m && m[1].split(',').every((p) => KNOWN_PRIVS.has(p.trim()))) continue;
    // Its own USAGE line with something besides a password hash: another way to sign in, or resource limits.
    if (l.startsWith(`GRANT USAGE ON *.* TO ${self}`)) return `Its sign-in isn't a plain password login (${l.slice(`GRANT USAGE ON *.* TO ${self}`.length).trim().slice(0, 120) || 'something else'}): CodeWorks uses only logins with a password and no other settings.`;
    return `It has a right CodeWorks doesn't allow it (only ${targets.join(' or ')}, never anything else): ${l.slice(0, 200)}`;
  }
  return null;
}

/**
 * What is wrong with a project's scratch login's grants (null: nothing): the allow-list (its own scratch databases only)
 * and what a load there needs.
 */
export function scratchGrantsProblem(lines: string[], user: string, real: string): string | null {
  const target = scratchTarget(real);
  const outside = grantsOutside(lines, user, [target]);
  if (outside) return `The scratch login may reach more than this project's scratch databases. ${outside}`;
  const ps = grantsByTarget(lines).get(`${target}.*`);
  const need = ['SELECT', 'INSERT', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES', 'LOCK TABLES', 'CREATE VIEW', 'SHOW VIEW'];
  const missing = need.filter((p) => !ps || !(ps.has('ALL PRIVILEGES') || ps.has(p)));
  return missing.length ? `The scratch login lacks on ${target}.*: ${missing.join(', ')}.` : null;
}

/** Read a project's scratch login's own grants (from `cnf`, the stored one by default) and check them: a problem refuses it. */
export async function checkScratchLogin(real: string, d: Declaration, user: string, cnf?: string): Promise<void> {
  const r = await runMariadb(real, d, 'scratch', 'SHOW GRANTS', 0, cnf, null);
  if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'scratch login check');
  const no = scratchGrantsProblem((setsOf(r)[0]?.rows ?? []).map((x) => String(x[0] ?? '')), user, real);
  if (no) throw fail(409, no);
}

/** Home edition: store the project's scratch login the owner made (tried, and its grants checked, before it is kept). */
export async function saveScratchLogin(real: string, d: Declaration, user: unknown, password: unknown): Promise<{ user: string }> {
  const c = checkLogin(d, user, password);
  const dir = storeDir(true)!;
  const trial = path.join(dir, `.${projectTag(real)}.${crypto.randomBytes(6).toString('hex')}.try.cnf`);
  const fd = fs.openSync(trial, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, c.cnf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    await checkScratchLogin(real, d, c.user, trial);
    fs.renameSync(trial, path.join(dir, scratchCnf(real)));
  } catch (e) { try { fs.unlinkSync(trial); } catch { /* gone */ } throw e; }
  atomicWrite(dir, scratchJson(real), JSON.stringify({ project: real, user: c.user, created: false, at: Date.now() }) + '\n', 0o600);
  return { user: c.user };
}

const makingScratch = new Map<string, Promise<void>>();
/**
 * The project's scratch login, ready to use: on a clean server CodeWorks makes it the first time (with this server
 * account's own login: rights on the project's scratch databases only; one making at a time), at home the owner stored it;
 * its grants are checked every time before use.
 */
export async function scratchLoginReady(real: string, d: Declaration): Promise<void> {
  if (!scratchLoginOf(real)) {
    if (!isClean()) throw fail(409, `No scratch login is set up for this project yet (Restore points tab › Database copies): it proves a copy in a scratch database before the real one is touched.`);
    const key = projectTag(real);
    const going = makingScratch.get(key) ?? (async () => {
      if (scratchLoginOf(real)) return;
      const dir = storeDir(true)!;
      const user = `cw_scr_${key}`;
      const password = crypto.randomBytes(24).toString('hex');
      const r = await runMariadb(real, null, 'own', `CREATE OR REPLACE USER '${user}'@'localhost' IDENTIFIED BY '${password}';\nGRANT ALL PRIVILEGES ON ${scratchTarget(real)}.* TO '${user}'@'localhost';\n`, 1);
      if (r.code !== 0) throw runError({ ...r, stderr: r.stderr.split(password).join(MASK) }, 'scratch login set-up');
      atomicWrite(dir, scratchCnf(real), checkLogin(d, user, password).cnf, 0o600);
      atomicWrite(dir, scratchJson(real), JSON.stringify({ project: real, user, created: true, at: Date.now() }) + '\n', 0o600);
    })().finally(() => makingScratch.delete(key));
    makingScratch.set(key, going);
    await going;
  }
  await checkScratchLogin(real, d, scratchLoginOf(real)!.user);
}

/* ------------------------------------- a copy's own database (own copies) ------------------------------------- */

/**
 * An own copy of a project may have its own copy of a declared database (features/lanes): `cw_lane_<p>_<copy>`,
 * where p is the project's 12 hex digits (projectTag) and copy the copy's name with "-" as "_" (copy names hold no "_", so
 * two copies never share a name). One login per project, the copy-database login, whose only rights are on
 * `cw\_lane\_<p>\_%` (escaped, so the pattern matches only those names): making, filling, copying and dropping a copy's
 * database runs with it alone, so no step of it can reach the real database or another project's, whatever the copy
 * holds. It is checked against that allow-list before every use. Clean edition: CodeWorks makes it with this server
 * account's own login, the first time; home: the owner makes it and stores it (Help: Own site per copy).
 */
export const laneTarget = (real: string) => `\`cw\\_lane\\_${projectTag(real)}\\_%\``;
/** The name of a copy's own database: only for a copy name own-copies allows (small letters, digits, "-"). */
export function laneDbName(real: string, copyName: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(copyName)) throw fail(400, "That isn't an own copy's name.");
  return `cw_lane_${projectTag(real)}_${copyName.replace(/-/g, '_')}`;
}
/** Every name a copy of this project's database may have (and nothing else may be made, filled or dropped as one). */
export const laneNameRe = (real: string) => new RegExp(`^cw_lane_${projectTag(real)}_[a-z0-9][a-z0-9_]{0,39}$`);

const laneCnf = (real: string) => `${projectTag(real)}.lane.cnf`;
const laneJson = (real: string) => `${projectTag(real)}.lane.json`;

/** The project's copy-database login (never its password), or null while there is none. */
export function laneLoginOf(real: string): { user: string; created: boolean } | null {
  const dir = storeDir(false);
  if (!dir || !lstatOr(path.join(dir, laneCnf(real)))?.isFile()) return null;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, laneJson(real)), 'utf8')) as Record<string, unknown>;
    return typeof v.user === 'string' && v.project === real ? { user: v.user, created: v.created === true } : null;
  } catch { return null; }
}

/** What is wrong with a copy-database login's grants (null: nothing): only this project's copy databases, and what a copy needs. */
export function laneGrantsProblem(lines: string[], user: string, real: string): string | null {
  const target = laneTarget(real);
  const outside = grantsOutside(lines, user, [target]);
  if (outside) return `The copy-database login may reach more than this project's copy databases. ${outside}`;
  const ps = grantsByTarget(lines).get(`${target}.*`);
  const need = ['SELECT', 'INSERT', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES', 'LOCK TABLES', 'CREATE VIEW', 'SHOW VIEW', 'TRIGGER', 'CREATE ROUTINE', 'ALTER ROUTINE', 'EVENT'];
  const missing = need.filter((p) => !ps || !(ps.has('ALL PRIVILEGES') || ps.has(p)));
  return missing.length ? `The copy-database login lacks on ${target}.*: ${missing.join(', ')}.` : null;
}

async function checkLaneLogin(real: string, user: string, cnf?: string): Promise<void> {
  const r = await runMariadb(real, null, 'lane', 'SHOW GRANTS', 0, cnf, null);
  if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'copy-database login check');
  const no = laneGrantsProblem((setsOf(r)[0]?.rows ?? []).map((x) => String(x[0] ?? '')), user, real);
  if (no) throw fail(409, no);
}

/** Home edition: store the project's copy-database login the owner made (tried, and its grants checked, before it is kept). */
export async function saveLaneLogin(real: string, d: Declaration, user: unknown, password: unknown): Promise<{ user: string }> {
  const c = checkLogin(d, user, password);
  const dir = storeDir(true)!;
  const trial = path.join(dir, `.${projectTag(real)}.${crypto.randomBytes(6).toString('hex')}.try.cnf`);
  const fd = fs.openSync(trial, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, c.cnf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    await checkLaneLogin(real, c.user, trial);
    fs.renameSync(trial, path.join(dir, laneCnf(real)));
  } catch (e) { try { fs.unlinkSync(trial); } catch { /* gone */ } throw e; }
  atomicWrite(dir, laneJson(real), JSON.stringify({ project: real, user: c.user, created: false, at: Date.now() }) + '\n', 0o600);
  return { user: c.user };
}

const makingLane = new Map<string, Promise<void>>();
/**
 * The copy-database login, ready: made the first time on a clean server (one making at a time), stored by the owner at
 * home; checked every time. Making it needs the declaration (`d`); with none, only a stored login can be used.
 */
export async function laneLoginReady(real: string, d: Declaration | null): Promise<void> {
  if (!laneLoginOf(real)) {
    if (!d) throw fail(409, "No copy-database login is stored for this project, and it no longer declares the database to make one with.");
    if (!isClean()) throw fail(409, "No copy-database login is set up for this project yet (the Changes window's Copy site tab says how): a copy's database is made and filled with it alone.");
    const key = projectTag(real);
    const going = makingLane.get(key) ?? (async () => {
      if (laneLoginOf(real)) return;
      const dir = storeDir(true)!;
      const user = `cw_lan_${key}`;
      const password = crypto.randomBytes(24).toString('hex');
      const r = await runMariadb(real, null, 'own', `CREATE OR REPLACE USER '${user}'@'localhost' IDENTIFIED BY '${password}';\nGRANT ALL PRIVILEGES ON ${laneTarget(real)}.* TO '${user}'@'localhost';\n`, 1);
      if (r.code !== 0) throw runError({ ...r, stderr: r.stderr.split(password).join(MASK) }, 'copy-database login set-up');
      atomicWrite(dir, laneCnf(real), checkLogin(d, user, password).cnf, 0o600);
      atomicWrite(dir, laneJson(real), JSON.stringify({ project: real, user, created: true, at: Date.now() }) + '\n', 0o600);
    })().finally(() => makingLane.delete(key));
    makingLane.set(key, going);
    await going;
  }
  await checkLaneLogin(real, laneLoginOf(real)!.user);
}

const laneName = (real: string, name: string) => { if (!laneNameRe(real).test(name) || !DB_RE.test(name)) throw fail(500, "That isn't one of this project's copy databases."); return name; };

/** Does this copy database exist? (Read with the copy-database login: it sees only its own.) */
export async function laneDbExists(real: string, name: string): Promise<boolean> {
  laneName(real, name);
  const r = await runMariadb(real, null, 'lane', `SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`, 1, undefined, null);
  if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'copy database check');
  return Number(setsOf(r)[0]?.rows[0]?.[0] ?? 0) > 0;
}

/** Make an empty copy database (refused, by MariaDB itself, when one by that name is there: never filled over). */
export async function createLaneDb(real: string, name: string): Promise<void> {
  laneName(real, name);
  const r = await runMariadb(real, null, 'lane', `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`, 0, undefined, null);
  if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'making the copy database');
}

/** Drop a copy database (only a name of this project's copy pattern, with the login that can reach only those). */
export async function dropLaneDb(real: string, name: string): Promise<void> {
  laneName(real, name);
  const r = await runMariadb(real, null, 'lane', `DROP DATABASE IF EXISTS \`${name}\``, 0, undefined, null, DUMP_MS);
  if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'dropping the copy database');
}

/**
 * Fill a new copy database from a copy of the declared one (dumpDatabase's two files), with the copy-database login: its
 * tables, views and rows as they are, then its triggers, procedures and events with the declared database's name swapped
 * for the copy's where it qualifies a name (`shop`.t, shop.t; a name it qualifies, `db`.`shop`, stays), and each DEFINER
 * taken out (made with the copy login, which reaches only copy databases). Accepted limit: in a trigger, procedure or
 * event body a table named like the database and written `shop`.col is taken for the database.
 */
export async function loadIntoLane(real: string, d: Declaration, file: string, name: string): Promise<void> {
  laneName(real, name);
  if (!copyFilesThere(file)) throw fail(409, "The database copy's files aren't both there, so nothing was loaded.");
  // Tables and views: no name swapped. The server writes a view's own database's tables without the database (only another
  // database is named), so a qualified `shop`.x there is a table named like the database, never the database.
  await loadOne(real, d, 'lane', { path: file }, name, false, true);
  // Triggers, procedures and events keep their bodies as written: the database's name is swapped where it qualifies a name.
  await loadOne(real, d, 'lane', { path: objectsFile(file) }, name, true, false);
}

/** What a restore login needs on the database to copy and put back (the scratch databases are the scratch login's). */
export const RESTORE_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES', 'LOCK TABLES',
  'CREATE VIEW', 'SHOW VIEW', 'TRIGGER', 'EVENT', 'CREATE ROUTINE', 'ALTER ROUTINE'] as const;

/** The privileges each `GRANT ... ON <target> TO ...` line gives, by target as written (`*.*`, `` `shop`.* ``...). */
export function grantsByTarget(lines: string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const l of lines) {
    const m = /^GRANT (.+?) ON (\S+) TO /.exec(l);
    if (!m) continue;
    const set = out.get(m[2]) ?? new Set<string>();
    for (const p of m[1].split(',')) set.add(p.trim().toUpperCase().replace(/\s*\(.*$/, ''));
    out.set(m[2], set);
  }
  return out;
}

/**
 * What is wrong with a restore login (home edition), read from its own SHOW GRANTS: rights anywhere but the declared
 * database (the allow-list: a DEFINER taken out on load makes objects run with this login's rights, so they must reach
 * no further), or rights it lacks there. Null: nothing.
 */
export function restoreGrantsMissing(lines: string[], database: string, user: string): string | null {
  // Which login this is must be known: without it no line can be its own, and nothing is allowed.
  if (!user) return "CodeWorks couldn't tell which login this is (its record is missing), so it isn't used. Store the restore login again.";
  // Only the escaped name: in a database-level grant `_` is a one-character pattern, so `shop_db`.* also reaches shopXdb.
  const targets = [`\`${database.replace(/_/g, '\\_')}\``];
  {
    const outside = grantsOutside(lines, user, targets);
    if (outside) return `This login may reach more than ${database}, so CodeWorks doesn't use it to put the database back (objects it loads would run with its rights). ${outside}`;
  }
  const g = grantsByTarget(lines);
  const has = (p: string) => targets.some((t) => { const s = g.get(`${t}.*`); return !!s && (s.has('ALL PRIVILEGES') || s.has(p)); });
  const onDb = RESTORE_PRIVILEGES.filter((p) => !has(p));
  if (!onDb.length) return null;
  return `This login can't copy and put back the database yet. It lacks on ${database}: ${onDb.join(', ')}. Help (Database restore points) has the GRANT line to run as a MariaDB administrator.`;
}

/** A restore login's own grants, read with an option file (trySaveLogin's check; the stored one before each use). */
export async function restoreGrantsProblem(real: string, d: Declaration, cnf?: string): Promise<string | null> {
  const r = await runMariadb(real, d, 'restore', 'SHOW GRANTS', 0, cnf, null);
  if (r.code !== 0 || r.timedOut || r.tooBig) throw runError(r, 'grants check');
  const user = (cnf ? /\nuser=([^\n]*)\n/.exec('\n' + fs.readFileSync(cnf, 'utf8'))?.[1] : undefined) ?? loginOf(real, d, 'restore')?.user;
  return restoreGrantsMissing((setsOf(r)[0]?.rows ?? []).map((x) => String(x[0] ?? '')), d.database!, user ?? '');
}
