import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { profile } from './profile/index.js';

/** Runtime config. Secrets and state live in ~/.codeworks (outside every web root). */
export const HOME = os.homedir();
export const DATA_DIR = process.env.CODEWORKS_DATA_DIR ?? path.join(HOME, '.codeworks');
/**
 * The browser's profile (logins of the Browser window and the console helper). The live CodeWorks uses ~/.codeworks/browser-profile;
 * an instance with its own data folder (CODEWORKS_DATA_DIR: a test copy, the tests) keeps its own beside its other data, so its
 * Chrome can never meet the live one's profile (nor reap its processes).
 */
export const BROWSER_PROFILE_DIR = process.env.CODEWORKS_DATA_DIR ? path.join(path.resolve(DATA_DIR), 'browser-profile') : path.join(HOME, '.codeworks', 'browser-profile');
export const PORT = Number(process.env.CODEWORKS_PORT ?? 7600);
export const HOST = '127.0.0.1';
/**
 * Whether the data this CodeWorks reads is its own to act on at a start (ctx.ownsData: start work that acts on the data's
 * jobs, such as the Client servers recovery and the Exam mode timer): the real service on its own port (`defaultPort`), or a
 * copy with a data folder of its own (CODEWORKS_DATA_DIR). A copy started by hand on the live data with another port is
 * neither: holding a port isn't owning the data.
 */
export function ownsItsData(dataDir: string | undefined, port: number, defaultPort: number): boolean {
  return !!dataDir || port === defaultPort;
}
export const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
/**
 * The built web app the server hands out (the page for every non-API address, and its files). CODEWORKS_WEB_DIST moves it:
 * the server tests point it at a folder that never exists (vitest.config.ts), so they answer the same whether or not a web
 * build is on disk; the live server and test copies leave it unset.
 */
export const WEB_DIST = process.env.CODEWORKS_WEB_DIST ? path.resolve(process.env.CODEWORKS_WEB_DIST) : path.join(REPO_ROOT, 'web', 'dist');
export const CLAUDE_DIR = path.join(HOME, '.claude');
export const TRANSCRIPTS_DIR = process.env.CODEWORKS_TRANSCRIPTS_DIR ?? path.join(CLAUDE_DIR, 'projects');
/**
 * CodeWorks' own state outside DATA_DIR (which holds its secrets). Folder sessions (a session started in a folder that
 * isn't a project) keep their step checklist and the files the owner sends in FOLDER_SESSIONS_DIR/<session id>/, never in
 * the folder itself. CODEWORKS_STATE_DIR moves it; an instance with its own data folder (CODEWORKS_DATA_DIR, as the
 * tests run) keeps it beside that folder, so it never writes in the real ~/.local/state.
 */
export const STATE_DIR = process.env.CODEWORKS_STATE_DIR
  ?? (process.env.CODEWORKS_DATA_DIR ? `${path.resolve(DATA_DIR)}-state` : path.join(HOME, '.local', 'state', 'codeworks'));
export const FOLDER_SESSIONS_DIR = path.join(STATE_DIR, 'folder-sessions');
/**
 * Restore points' hidden git stores (services/restorePoints.ts). On ~, beside the projects, not in ~/.codeworks: the
 * root disk's LVM snapshots fill with every write there, and the stores churn with each prompt and a daily gc.
 * CODEWORKS_RESTORE_DIR moves it; an instance with its own data folder keeps it beside that folder.
 */
export const RESTORE_DIR = process.env.CODEWORKS_RESTORE_DIR
  ?? (process.env.CODEWORKS_DATA_DIR ? `${path.resolve(DATA_DIR)}-restore` : profile().restoreDir);
/**
 * The Mods window's store (services/mods/): frozen mods, their checks and the catalogue caches. On ~ at home (like the
 * restore points). CODEWORKS_MODS_DIR moves it; an instance with its own data folder keeps it beside that folder.
 */
export const MODS_DIR = process.env.CODEWORKS_MODS_DIR
  ?? (process.env.CODEWORKS_DATA_DIR ? `${path.resolve(DATA_DIR)}-mods` : profile().modsDir);
/**
 * Own-copy sessions' copies (features/own-copies): a folder per project, then one per copy. Beside the restore points at home;
 * in the clean edition a plain folder in the home folder (profile copiesDir). CODEWORKS_COPIES_DIR moves it; an instance
 * with its own data folder keeps it beside that folder.
 */
export const COPIES_DIR = process.env.CODEWORKS_COPIES_DIR
  ?? (process.env.CODEWORKS_DATA_DIR ? `${path.resolve(DATA_DIR)}-copies` : profile().copiesDir);
/** Dedicated tmux socket (`tmux -L codeworks`): CodeWorks sessions never share a server with the owner's own tmux. */
export const TMUX_SOCKET = process.env.CODEWORKS_TMUX_SOCKET ?? 'codeworks';
/** The temp space the Temp gauge measures (services/tempSpace.ts); a test copy measures a made-up one of its own. */
export const TEMP_ROOT = process.env.CODEWORKS_TEMP_ROOT ?? '/tmp';
export const RAW_HOOK_LOG = process.env.CODEWORKS_RAW_HOOK_LOG ?? '';

// A test run never uses the real data folder. vitest.config.ts gives every run a throwaway one; a copy of the tests run
// without that config (a helper's scratch copy, once) read the real ~/.codeworks, rewrote the live hook-auth-header with
// a test token (the real hooks were refused until it was put back) and replaced CodeWorks' SSH key.
if (process.env.VITEST && !process.env.CODEWORKS_DATA_DIR) {
  throw new Error('Refusing to run tests against the real CodeWorks data folder: set CODEWORKS_DATA_DIR (vitest.config.ts does)');
}

process.umask(0o077);
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

/** How long ensureSecret waits for a secret file another process has made but not yet written (ms), in all. */
export const SECRET_WAIT_MS = 5_000;
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The secret in `file`, or null when there is no such file. An empty file is one another process made a moment ago
 *  and is writing: it is read again until it holds a value, and after SECRET_WAIT_MS it is an error, never ''. */
function readSecret(file: string): string | null {
  const until = Date.now() + SECRET_WAIT_MS;
  for (;;) {
    let value: string;
    try { value = fs.readFileSync(file, 'utf8').trim(); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
    if (value) return value;
    if (Date.now() >= until) throw new Error(`The secret file ${file} is empty. Remove it and CodeWorks makes a new one.`);
    pause(25);
  }
}

/**
 * Read a secret file, creating it with a random value (chmod 600) when absent. Several processes may make the same file
 * at once (each vitest file loads this module in its own process against the run's one data folder; a script started
 * beside the service's first start): only one creates it ('wx'), every other reads the value that one wrote, so all of
 * them hold the same secret. Before, each wrote its own value over the others' and a process
 * could read the file between another's create and write and take '' as its key: the hook key of a busy test run was
 * then '' and waitingOnYou.test.ts's mod calls were refused with 401.
 */
export function ensureSecret(name: string, bytes = 32, dir = DATA_DIR): string {
  const file = path.join(dir, name);
  const found = readSecret(file);
  if (found !== null) return found;
  const value = crypto.randomBytes(bytes).toString('base64url');
  let fd: number;
  try { fd = fs.openSync(file, 'wx', 0o600); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    // Another process made it first: its value is the one.
    const theirs = readSecret(file);
    if (theirs !== null) return theirs;
    throw new Error(`The secret file ${file} went away while it was being made`, { cause: e });
  }
  try { fs.writeSync(fd, value + '\n'); } finally { fs.closeSync(fd); }
  return value;
}

/** The stamp of a device that may sign in with the password (every device signs in with the
 *  password; it replaces an older stamp that let some devices in without one). Apache admits only the devices picked at
 *  setup and the box itself, and stamps every request it relays from them with this secret (copied into /etc/apache2/codeworks-proxy-secret.conf, root-only), stripping any copy a client
 *  sent. The stamp only lets POST /api/login try the password (app.ts isSignInDevice); it never skips the password.
 *  Programs on this box (openclaw, www-data) can't read the secret, so they can't sign in at all, and so can't guess the
 *  password. */
export const PROXY_SECRET = ensureSecret('proxy-secret');

export const HOOK_TOKEN = process.env.CODEWORKS_HOOK_TOKEN_OVERRIDE ?? ensureSecret('hook-token');

/** The Code window's editor extension (extensions/codeworks-editor) sends its reports with this key, and nothing else
 *  takes it (routes/editor.ts). It is not the hook key: a session's tools never get it, and it lets in only the editor's
 *  two routes. */
export const EDITOR_TOKEN = process.env.CODEWORKS_EDITOR_TOKEN_OVERRIDE ?? ensureSecret('editor-token');
