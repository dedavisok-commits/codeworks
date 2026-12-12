import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import argon2 from 'argon2';
import { DATA_DIR } from '../config.js';
import { isClean, ownerFile } from '../profile/index.js';
import { safeEqual } from './auth.js';

/**
 * Setup mode of a clean server. The install script makes a temporary user
 * name and password (cli/setup.ts new-temp); the Welcome page (routes/setup.ts, web/src/shell/Welcome.tsx) takes them
 * once, then walks the owner through their own password, signing in to Claude and their first name. Until that is done
 * nothing else of CodeWorks opens (app.ts).
 *
 * No public page may make the top account. This one is allowed only because it sits
 * behind the Cloudflare Access pass (lib/cfAccess.ts), works once, locks after 5 wrong tries and expires after 72 hours.
 *
 * State: DATA_DIR/setup.json (0600, written whole through a temporary file and a rename). The temporary password is kept
 * only as an argon2id hash, and even that goes the moment the owner picks their own.
 */
/** `consent` is never written to setup.json: it is how a `claude` stage reads while an Education feature's notice still
 *  waits for the owner's agreement (setConsentGate below; features/consent). Older code never meets it in the file. */
export type SetupStage = 'welcome' | 'password' | 'consent' | 'claude' | 'name';
export interface SetupState {
  stage: SetupStage;
  /** The temporary user name and the hash of the temporary password: only until the password step. */
  user?: string;
  hash?: string;
  expiresAt: number;
  failures: number;
  /** The login the Welcome page made (auth_sessions id): only it may carry on with setup. */
  sessionId?: string;
}

export const TEMP_TTL_MS = 72 * 60 * 60 * 1000;
export const MAX_FAILURES = 5;
export const MIN_TEMP_PASSWORD = 12;
export const USER_RE = /^[A-Za-z][A-Za-z0-9._-]{0,31}$/;
/** The owner's first name: 1-40 letters, spaces, apostrophes, hyphens and dots, starting with a letter. */
export const NAME_RE = /^\p{L}[\p{L} '.-]{0,39}$/u;
/** The stages setup.json may hold (`consent` is read, never written: see readSetup). */
const STAGES: SetupStage[] = ['welcome', 'password', 'claude', 'name'];

/**
 * The consent step (features/consent), seen from here without naming the feature: while it is on, its
 * service hands in `wanted` (a notice is set up, so the Welcome page lists the step) and `pending` (it still waits for the
 * owner's agreement), and the setup routes it may use. Off, or never started: no consent step at all, at once.
 */
export interface ConsentGate { wanted(): boolean; pending(): boolean; routes: readonly string[]; recordRoutes: readonly string[] }
let consentGate: ConsentGate | null = null;
/** The consent feature's service sets its gate when it starts and takes it away (null) when it stops. */
export function setConsentGate(g: ConsentGate | null): void { consentGate = g; }
const gateSays = (f: (g: ConsentGate) => boolean): boolean => { try { return !!consentGate && f(consentGate); } catch { return false; } };
/** The Welcome page has a consent step on this server (a notice is set up and the feature is on). */
export function consentWanted(): boolean { return gateSays((g) => g.wanted()); }
/**
 * The routes the setup login may use at a stage besides app.ts's own list: the consent feature's at `consent`, and its
 * "my record" download from then on.
 */
export function setupRouteAllowed(stage: SetupStage, route: string): boolean {
  const g = consentGate;
  if (!g) return false;
  if (stage === 'consent' && g.routes.includes(route)) return true;
  return (stage === 'consent' || stage === 'claude' || stage === 'name') && g.recordRoutes.includes(route);
}

export const setupFile = (dataDir = DATA_DIR) => path.join(dataDir, 'setup.json');

/** Write a file whole (temporary file in the same folder, then a rename), owner-only. */
export function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to tidy */ } throw e; }
}

/** setup.json, checked; null when there is none. A file that can't be read or makes no sense still counts as setup not
 *  finished (pendingSetup), so a broken file never opens CodeWorks. */
export function readSetup(dataDir = DATA_DIR): SetupState | null | 'broken' {
  let text: string;
  try { text = fs.readFileSync(setupFile(dataDir), 'utf8'); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'broken'; }
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (!STAGES.includes(j.stage as SetupStage) || typeof j.expiresAt !== 'number' || typeof j.failures !== 'number') return 'broken';
    const s: SetupState = { stage: j.stage as SetupStage, expiresAt: j.expiresAt, failures: j.failures };
    // After the password (here or on the command line) and before Sign in to Claude, a notice still waiting for agreement.
    // A gate that can't say (its read failed) keeps the step: a notice set up is never skipped by an error.
    if (s.stage === 'claude' && consentGate) {
      let wait = true;
      try { wait = consentGate.pending(); } catch { /* fail closed: still at the notice */ }
      if (wait) s.stage = 'consent';
    }
    if (typeof j.user === 'string') s.user = j.user;
    if (typeof j.hash === 'string') s.hash = j.hash;
    if (typeof j.sessionId === 'string') s.sessionId = j.sessionId;
    return s;
  } catch { return 'broken'; }
}

/** Write setup.json whole. A `consent` stage (read, never stored) is written as the `claude` it stands for. */
export function writeSetup(s: SetupState, dataDir = DATA_DIR): void {
  const stored = s.stage === 'consent' ? { ...s, stage: 'claude' as SetupStage } : s;
  writeAtomic(setupFile(dataDir), JSON.stringify(stored) + '\n');
}
export function deleteSetup(dataDir = DATA_DIR): void { fs.rmSync(setupFile(dataDir), { force: true }); }

/**
 * Whether setup is not finished on this clean server: a setup.json is there (or is broken), or no password has been set
 * yet. Always false at home.
 */
export function setupPending(hasPassword: () => boolean, dataDir = DATA_DIR): boolean {
  if (!isClean()) return false;
  return readSetup(dataDir) !== null || !hasPassword();
}

/** The setup state the Welcome page is told (GET /api/edition): never the hash, the user name only after the welcome. */
/** `consent: true`: the Welcome page has a consent step on this server (it lists it among the steps from the start). */
export type SetupView = { stage: SetupStage | 'missing'; user?: string; expired?: boolean; locked?: boolean; consent?: true };
export function setupView(hasPassword: () => boolean, now = Date.now(), dataDir = DATA_DIR): SetupView | null {
  if (!isClean()) return null;
  const s = readSetup(dataDir);
  if (s === null) return hasPassword() ? null : { stage: 'missing' };
  if (s === 'broken') return { stage: 'missing' };
  const v: SetupView = { stage: s.stage };
  if (s.stage === 'welcome') {
    if (now > s.expiresAt) v.expired = true;
    if (s.failures >= MAX_FAILURES) v.locked = true;
  } else if (s.user) v.user = s.user;
  if (consentWanted()) v.consent = true;
  return v;
}

/** cli/setup.ts new-temp: a fresh temporary login (the old one stops working at once). */
export async function newTemp(user: string, password: string, now = Date.now(), dataDir = DATA_DIR): Promise<SetupState> {
  if (!USER_RE.test(user)) throw new Error('The user name must start with a letter and hold only letters, digits, dot, dash or underscore (up to 32).');
  if (password.length < MIN_TEMP_PASSWORD || password.length > 1024) throw new Error(`The temporary password must be ${MIN_TEMP_PASSWORD} to 1024 characters.`);
  if (/[\x00-\x1f\x7f]/.test(password)) throw new Error('The temporary password cannot hold control characters.');
  const s: SetupState = { stage: 'welcome', user, hash: await argon2.hash(password, { type: argon2.argon2id }), expiresAt: now + TEMP_TTL_MS, failures: 0 };
  writeSetup(s, dataDir);
  return s;
}

/**
 * The first account on a standalone install, made on the server's command line (cli/setup.ts set-password; a public page never makes the top account): the owner's password is set, and setup goes on at the Sign in to Claude step,
 * which the Welcome page reaches by signing in with that password. With setup already finished it only sets the password.
 * The caller ends every login.
 */
export function passwordSetOnServer(hadPassword: boolean, now = Date.now(), dataDir = DATA_DIR): SetupState | null {
  const s = readSetup(dataDir);
  if (s === null && hadPassword) return null;
  // A setup already at its last step stays there; anything else (none yet, the temporary login, a broken file) goes to step 3.
  const next: SetupState = { stage: s && s !== 'broken' && s.stage === 'name' ? 'name' : 'claude', expiresAt: now, failures: 0 };
  writeSetup(next, dataDir);
  return next;
}

export const ASK_NEW = 'Ask for a new temporary password.';
export type WelcomeResult = { ok: true } | { ok: false; code: number; error: string };

/** Compare without saying, by time taken, how much matched or how long the right one is. */
const sameText = (a: string, b: string) => safeEqual(crypto.createHash('sha256').update(a).digest('hex'), crypto.createHash('sha256').update(b).digest('hex'));

/**
 * Check the temporary user name and password. Each try is counted in setup.json before the slow check, so parallel
 * guesses can't get past the 5. On success the caller makes the login and calls welcomeDone. Says plainly when the
 * temporary password is used, expired or locked.
 */
export async function checkWelcome(user: unknown, password: unknown, now = Date.now(), dataDir = DATA_DIR): Promise<WelcomeResult> {
  const s = readSetup(dataDir);
  if (s === null || s === 'broken') return { ok: false, code: 403, error: `Setup has not been started on this server. ${ASK_NEW}` };
  if (s.stage === 'consent' || s.stage === 'claude' || s.stage === 'name') return { ok: false, code: 403, error: 'This temporary password has already been used. Sign in with the password you picked to carry on.' };
  if (s.stage !== 'welcome' || !s.hash || !s.user) return { ok: false, code: 403, error: `This temporary password has already been used. ${ASK_NEW}` };
  if (now > s.expiresAt) return { ok: false, code: 403, error: `This temporary password has expired (it lasts 72 hours). ${ASK_NEW}` };
  if (s.failures >= MAX_FAILURES) return { ok: false, code: 429, error: `Too many wrong tries: this temporary password is locked. ${ASK_NEW}` };
  writeSetup({ ...s, failures: s.failures + 1 }, dataDir);
  const u = typeof user === 'string' ? user.trim() : '';
  const p = typeof password === 'string' ? password : '';
  let ok: boolean;
  const userOk = sameText(u, s.user);
  try { ok = p.length > 0 && p.length <= 1024 && (await argon2.verify(s.hash, p)) && userOk; } catch { ok = false; }
  if (!ok) {
    const left = MAX_FAILURES - (s.failures + 1);
    return { ok: false, code: 401, error: left > 0 ? `Wrong user name or temporary password. ${left} ${left === 1 ? 'try' : 'tries'} left.` : `Wrong user name or temporary password. It is now locked. ${ASK_NEW}` };
  }
  // Two right tries at once: only the first moves setup on.
  const after = readSetup(dataDir);
  if (!after || after === 'broken' || after.stage !== 'welcome' || after.hash !== s.hash) return { ok: false, code: 403, error: `This temporary password has already been used. ${ASK_NEW}` };
  return { ok: true };
}

/** The welcome worked: remember its login and go on to the password step. */
export function welcomeDone(sessionId: string, dataDir = DATA_DIR): void {
  const s = readSetup(dataDir);
  if (!s || s === 'broken') throw new Error('Setup is gone');
  writeSetup({ ...s, stage: 'password', failures: 0, sessionId }, dataDir);
}

/** The owner picked their password: the temporary login is gone from this moment. */
export function passwordDone(dataDir = DATA_DIR): void {
  const s = readSetup(dataDir);
  if (!s || s === 'broken') throw new Error('Setup is gone');
  const { user: _u, hash: _h, ...rest } = s;
  void _u; void _h;
  writeSetup({ ...rest, stage: 'claude' }, dataDir);
}

/** The stages at which the owner's own password signs in again (POST /api/login): a lost Welcome login is made again. */
export const RESUMABLE: readonly SetupStage[] = ['consent', 'claude', 'name'];
export function resumable(dataDir = DATA_DIR): boolean {
  const s = readSetup(dataDir);
  return !!s && s !== 'broken' && RESUMABLE.includes(s.stage);
}

/**
 * The owner signed in with their own password at the Sign in to Claude or first-name step (routes/auth.ts): that login is
 * the setup login from now on. Returns the one it replaces (the caller ends it), or false when setup is no longer at
 * one of those steps (the caller then makes no login at all).
 */
export function resumeSetupLogin(sessionId: string, dataDir = DATA_DIR): string | undefined | false {
  const s = readSetup(dataDir);
  if (!s || s === 'broken' || !RESUMABLE.includes(s.stage)) return false;
  writeSetup({ ...s, sessionId }, dataDir);
  return s.sessionId;
}

export function claudeDone(dataDir = DATA_DIR): void {
  const s = readSetup(dataDir);
  if (!s || s === 'broken') throw new Error('Setup is gone');
  writeSetup({ ...s, stage: 'name' }, dataDir);
}

/** The starter rules a clean server's Claude gets: short, plain safety basics, nothing of anyone's. */
export const STARTER_CLAUDE_MD = `# Standing instructions

- Ask before deleting anything: files, folders, databases, branches or accounts.
- Never put secrets, keys or passwords in logs, commits or chat.
- Nothing goes public without the owner's say-so: no opened ports, no sharing links, no deploys.
- Before a big change, make a restore point or a git commit, so it can be undone.
- Explain things in plain words.
`;

/**
 * The last step: the owner's first name goes in DATA_DIR/owner.json (the wording everywhere reads it), the starter
 * ~/.claude/CLAUDE.md is written if there is none, and setup.json goes: the Welcome page is gone for good.
 * `claudeDir` defaults to the home folder's .claude, read when called (tests use their own HOME).
 */
export function nameDone(name: string, { dataDir = DATA_DIR, claudeDir = path.join(os.homedir(), '.claude') }: { dataDir?: string; claudeDir?: string } = {}): void {
  writeAtomic(ownerFile(dataDir), JSON.stringify({ name }) + '\n');
  const md = path.join(claudeDir, 'CLAUDE.md');
  try {
    fs.mkdirSync(claudeDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(md, STARTER_CLAUDE_MD, { flag: 'wx', mode: 0o644 }); // 'wx': never over one that is there
  } catch { /* one is there already (or the folder can't be written): setup finishes either way */ }
  deleteSetup(dataDir);
}

/** Check a first name as typed: trimmed, 1-40 characters, letters, spaces and ' - . only. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const n = raw.trim().replace(/\s+/g, ' ');
  return NAME_RE.test(n) ? n : null;
}
