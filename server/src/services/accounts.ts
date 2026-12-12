import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from '../config.js';

/**
 * The Claude accounts on this server. Account 1 ("Main") is Claude Code's default config folder,
 * ~/.claude; account 2 ("claude2") is ~/.claude2, made by the owner's ~ session: its own login, with CLAUDE.md,
 * settings, hooks, projects (memory and transcripts), skills and plugins linked into ~/.claude, so either account can
 * resume the other's conversations. CLAUDE_CONFIG_DIR is the only switch: nothing here reads, moves or copies a login.
 * Sessions on other boxes use that box's own login and never take an account.
 */
export type AccountId = '1' | '2';
export interface Account { id: AccountId; name: string; dir: string }

/** The name every sign-in session starts with ("sign in · <the account's name>"): Settings › Claude accounts › Sign in. Continue last and typed-in tracking skip these (only real work counts). */
export const SIGNIN_PREFIX = 'sign in · ';

export const MAIN: Account = { id: '1', name: 'Main', dir: path.join(HOME, '.claude') };
export const SECOND: Account = { id: '2', name: 'claude2', dir: path.join(HOME, '.claude2') };

/**
 * The names the owner gave the accounts (Settings › Claude accounts; kv 'accountNames'). Only the shown name changes: an account's config folder never does. Kept here, set from the kv
 * when the server starts and on every rename, so accounts() and accountById() hand out the current name everywhere.
 */
export const ACCOUNT_NAME_MAX = 24;
export type AccountNames = Partial<Record<AccountId, string>>;
let customNames: AccountNames = {};
const named = (a: Account): Account => (customNames[a.id] ? { ...a, name: customNames[a.id]! } : a);
/** Read the stored names (a bad or missing record means the default names). */
export function loadAccountNames(kv: { get<T>(k: string, d: T): T }) {
  const raw = kv.get<unknown>('accountNames', {});
  const next: AccountNames = {};
  if (raw && typeof raw === 'object') for (const id of ['1', '2'] as const) {
    const v = (raw as Record<string, unknown>)[id];
    if (typeof v === 'string' && v.trim() && v.trim().length <= ACCOUNT_NAME_MAX) next[id] = v.trim();
  }
  customNames = next;
}
/**
 * Rename an account: the name is trimmed and must be 1-24 characters with no control characters; blank goes back to the
 * default name; two accounts never share a name (it would make the pickers useless). Throws an Error with a plain-words
 * reason, saves, and returns the account's new name.
 */
export function renameAccount(kv: { get<T>(k: string, d: T): T; set(k: string, v: unknown): void }, id: AccountId, raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('The name must be text.');
  const name = raw.trim();
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error('The name can only hold ordinary characters.');
  if (name.length > ACCOUNT_NAME_MAX) throw new Error(`The name can be at most ${ACCOUNT_NAME_MAX} characters.`);
  const next = { ...customNames };
  if (name) next[id] = name; else delete next[id];
  // Two accounts never share a name, checked on the names as they would be after this change (clearing a name goes back
  // to the default, which may be the other account's custom name).
  const eff = (x: AccountId) => next[x] ?? (x === '2' ? SECOND.name : MAIN.name);
  if (eff('1').toLowerCase() === eff('2').toLowerCase()) {
    const otherId: AccountId = id === '2' ? '1' : '2';
    throw new Error(name
      ? `The other account is already called ${eff(otherId)}: pick a different name.`
      : `Going back to the name ${eff(id)} would clash with the other account's name: rename the other account first.`);
  }
  kv.set('accountNames', next);
  customNames = next;
  return (id === '2' ? named(SECOND) : named(MAIN)).name;
}
/** Tests: forget the custom names. */
export function clearAccountNames() { customNames = {}; }

/** The accounts on this box: Main always, claude2 while its folder exists. `exists` is for tests. */
export function accounts(exists: (p: string) => boolean = fs.existsSync): Account[] {
  return exists(SECOND.dir) ? [named(MAIN), named(SECOND)] : [named(MAIN)];
}
export const isAccountId = (x: unknown): x is AccountId => x === '1' || x === '2';
export const accountById = (id: AccountId | undefined): Account => named(id === '2' ? SECOND : MAIN);
/** The other account (moving a session, resuming it elsewhere). */
export const otherAccount = (id: AccountId | undefined): AccountId => (id === '2' ? '1' : '2');

/**
 * The environment a Claude process runs with on `id`: claude2 sets CLAUDE_CONFIG_DIR; Main removes it, so a CodeWorks
 * (or a test copy) that was itself started from a claude2 session never starts "Main" work on claude2. Setting it to
 * ~/.claude would not do for Main: Claude Code then reads ~/.claude/.claude.json instead of ~/.claude.json.
 */
export function accountEnv(id: AccountId | undefined, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  if (id === '2') env.CLAUDE_CONFIG_DIR = SECOND.dir;
  else delete env.CLAUDE_CONFIG_DIR;
  return env;
}

/**
 * The account of a running process, from its environment (/proc/<pid>/environ): claude2's folder → '2', anything else
 * (no CLAUDE_CONFIG_DIR, or ~/.claude) → '1'; null when the process is gone or can't be read.
 */
export function accountOfPid(pid: number | string, procDir = '/proc'): AccountId | null {
  let env: string[];
  try { env = fs.readFileSync(path.join(procDir, String(pid), 'environ'), 'utf8').split('\0'); } catch { return null; }
  const dir = env.find((e) => e.startsWith('CLAUDE_CONFIG_DIR='))?.slice('CLAUDE_CONFIG_DIR='.length);
  return dir && path.resolve(dir) === SECOND.dir ? '2' : '1';
}

export interface LoginState { loggedIn: boolean; email?: string; plan?: string; at: number }

/**
 * Whether `id` is signed in, from `claude auth status` (JSON) run on that account: only loggedIn, the email and the plan
 * are kept. Nothing else from it, and no login file, is ever read. Cached a minute (a start asks it every time).
 */
const logins = new Map<AccountId, { at: number; doneAt?: number; p: Promise<LoginState> }>();
/** A forced check this soon after the last finished one is answered from it (several windows polling together). */
export const FORCE_REUSE_MS = 3000;
export function loginState(id: AccountId, force = false, bin = 'claude'): Promise<LoginState> {
  const c = logins.get(id);
  const now = Date.now();
  if (c && c.doneAt === undefined) return c.p; // a check is already running (up to 20 s): everyone shares it, forced or not
  if (c && (force ? now - (c.doneAt ?? 0) < FORCE_REUSE_MS : now - c.at < 60_000)) return c.p;
  const entry: { at: number; doneAt?: number; p: Promise<LoginState> } = { at: now, p: undefined as unknown as Promise<LoginState> };
  entry.p = new Promise<LoginState>((resolve) => {
    execFile(bin, ['auth', 'status', '--json'], { env: accountEnv(id), cwd: HOME, timeout: 20_000, maxBuffer: 256 * 1024 }, (_err, stdout) => {
      entry.doneAt = Date.now();
      // A signed-out account answers {"loggedIn":false,...} and exits 1: the output decides, not the exit code.
      try {
        const j = JSON.parse(stdout) as { loggedIn?: unknown; email?: unknown; subscriptionType?: unknown };
        resolve({ loggedIn: j.loggedIn === true, email: typeof j.email === 'string' ? j.email : undefined, plan: typeof j.subscriptionType === 'string' ? j.subscriptionType : undefined, at: Date.now() });
      } catch { if (logins.get(id) === entry) logins.delete(id); resolve({ loggedIn: false, at: Date.now() }); } // not kept: the next ask tries again
    });
  });
  logins.set(id, entry);
  return entry.p;
}
/** Tests: forget the cached login states. */
export function clearLoginCache() { logins.clear(); }
