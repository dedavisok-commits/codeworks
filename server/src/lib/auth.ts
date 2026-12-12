import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import argon2 from 'argon2';
import type { DB } from './db.js';
import { DATA_DIR } from '../config.js';
import { isClean, profile } from '../profile/index.js';

export const COOKIE = 'cw_sid';
/**
 * The login cookie's name: cw_sid at home; on a clean server __Host-cw_sid. Every client server is a subdomain of one
 * domain, so they count as one site to the browser, and a page on another of them (or a previewed site) could plant a
 * cw_sid for the whole domain; a __Host- cookie can only ever be set by this exact host (Secure, Path=/, no Domain).
 */
export const CLEAN_COOKIE = '__Host-cw_sid';
export function loginCookie(): string { return isClean() ? CLEAN_COOKIE : COOKIE; }
/** A login lasts 24 h after the device's last request: the password is asked
 *  again only "after a day away", never on a refresh, and closing and reopening CodeWorks the same day doesn't ask. */
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/** How often a busy session's expiry moves: once it is more than 5 min old (since it was made or last moved), the next
 *  request slides it to 24 h from then. A login so lasts 24 h after the last request, give or take 5 minutes, without
 *  a database write and a fresh cookie on every request. */
export const RENEW_STEP_MS = 5 * 60 * 1000;
const CRED_FILE = path.join(DATA_DIR, 'credentials');
const HASH_FILE = path.join(DATA_DIR, 'password.hash');

/**
 * Lockout policy: 5 attempts that are failing or still in flight within 15 min lock that client IP for 15 min, and 20
 * sign-ins from all addresses together lock every sign-in until the oldest of them is 15 min old.
 * The per-address limit alone can be dodged: Node trusts X-Forwarded-For from 127.0.0.1, so a program holding Apache's
 * stamp (the proxy secret) could give each guess a new address. An earlier fix removed a
 * global lockout because any LAN client could use it to lock the owner out; that no longer holds, because only stamped
 * requests (the trusted devices, routes/auth.ts) reach the sign-in's password check. 20 is four devices' worth: the
 * owner's typos never reach it, since each device stops itself at 5, while a guesser rotating addresses gets 20 guesses per 15 min in all
 * (80 an hour) instead of as many as argon2 can check. Such a guesser can also keep every sign-in locked, 20 failures at
 * a time; the way out is a new stamp, which its copy then lacks. Devices already signed in
 * carry on meanwhile, and Settings' password change checks only its own address (forAll: false): it needs a login and
 * the CSRF token, not the stamp, so it neither counts toward the cap nor waits for it. Still, replace the stamp first:
 * a password change signs every device out, and none could sign in again while the lock lasts.
 */
const WINDOW_MS = 15 * 60 * 1000;
const PER_IP = 5;
const ALL_IPS = 20;

export class Auth {
  private failures = new Map<string, number[]>();
  /** The same attempts from every address together (ALL_IPS). */
  private allFailures: number[] = [];
  /** Told when logins end early (onLoginsChanged). */
  private watchers = new Set<() => void>();

  constructor(private db: DB) {}

  /** Run `fn` whenever logins end before their time: a sign-out or a password change (routes/auth.ts calls
   *  loginsChanged() after each). ws.ts uses it to close those devices' open WebSockets at once, not at its next 30 s
   *  check. Returns the function that stops it. */
  onLoginsChanged(fn: () => void): () => void {
    this.watchers.add(fn);
    return () => { this.watchers.delete(fn); };
  }

  /** Logins just ended (see onLoginsChanged): tell every watcher. One that throws never fails the sign-out itself. */
  loginsChanged(): void {
    for (const fn of [...this.watchers]) { try { fn(); } catch { /* the logins are gone either way */ } }
  }

  /** End every login, once per `mark` (the marks done are kept in kv under 'loginsRevoked'), and say whether it did. For a
   *  change of sign-in rule: logins made under the old rule must not live on under the new one, which slides them for as
   *  long as they're used (2026-10-12: some were made by the old no-password stamp, and old e2e logins sat
   *  in readable test traces), or for logins that may have been copied. Every mark is remembered, so marks checked one
   *  after another at each start never end the logins again. */
  revokeAllOnce(kv: { get<T>(k: string, fallback: T): T; set(k: string, v: unknown): void }, mark: string): boolean {
    // A list since 2026-10-13; the one mark of 2026-10-12 was kept as a plain string.
    const done = ([] as unknown[]).concat(kv.get<unknown>('loginsRevoked', [])).filter((m): m is string => typeof m === 'string');
    if (done.includes(mark)) return false;
    this.db.prepare('DELETE FROM auth_sessions').run();
    kv.set('loginsRevoked', [...done, mark]);
    this.loginsChanged();
    return true;
  }

  /** Generate the install password once; the plain text goes only to ~/.codeworks/credentials (0600). A clean server
   *  makes none: it has no password until its owner picks one on the Welcome page (lib/setup.ts). */
  async ensurePassword(): Promise<void> {
    if (isClean()) return;
    if (fs.existsSync(HASH_FILE)) return;
    const password = crypto.randomBytes(18).toString('base64url');
    fs.writeFileSync(CRED_FILE, `user: ${profile().loginUser}\npassword: ${password}\n`, { mode: 0o600 });
    fs.writeFileSync(HASH_FILE, await argon2.hash(password, { type: argon2.argon2id }), { mode: 0o600 });
  }

  /** Whether `ip` may not try the password now: its own 5 (PER_IP), or for a sign-in (`forAll`, the default) also the 20
   *  from all addresses together (ALL_IPS). */
  isLocked(ip: string, now = Date.now(), { forAll = true }: { forAll?: boolean } = {}): boolean {
    if (this.failures.size > 1000) for (const [k, v] of this.failures) if (v.every((t) => now - t >= WINDOW_MS)) this.failures.delete(k); // bound memory
    const recent = (this.failures.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
    return recent.length >= PER_IP || (forAll && this.lockedForAll(now));
  }

  /** Too many failed sign-ins from all addresses together (ALL_IPS): nobody may try until the oldest is 15 min old. */
  lockedForAll(now = Date.now()): boolean {
    this.allFailures = this.allFailures.filter((t) => now - t < WINDOW_MS);
    return this.allFailures.length >= ALL_IPS;
  }

  /** Check the password for `ip`, counted against its limits (see isLocked; `forAll: false` leaves the count for all
   *  addresses alone, as Settings' password change does). False when locked, without checking. */
  async verify(ip: string, password: string, now = Date.now(), { forAll = true }: { forAll?: boolean } = {}): Promise<boolean> {
    if (this.isLocked(ip, now, { forAll })) return false;
    // Count the attempt *before* the slow argon2 check, so a burst of parallel guesses can't exceed either limit.
    const list = [...(this.failures.get(ip) ?? []).filter((t) => now - t < WINDOW_MS), now];
    this.failures.set(ip, list);
    if (forAll) this.allFailures.push(now);
    let ok: boolean;
    try {
      ok = typeof password === 'string' && password.length <= 1024 && (await argon2.verify(fs.readFileSync(HASH_FILE, 'utf8').trim(), password));
    } catch { ok = false; }
    if (ok) {
      this.failures.delete(ip);
      // Only this attempt leaves the count for all addresses: a guesser's failures stay counted after the owner signs in.
      const i = forAll ? this.allFailures.indexOf(now) : -1;
      if (i >= 0) this.allFailures.splice(i, 1);
    }
    return ok;
  }


  /** Whether a password has been set (a clean server has none until setup's password step). */
  hasPassword(): boolean { return fs.existsSync(HASH_FILE); }

  /** Set a new password and end every login, except `keep` (the Welcome page's own login, which carries on to the next
   *  step of setup). */
  async changePassword(next: string, { keep }: { keep?: string } = {}): Promise<void> {
    fs.writeFileSync(HASH_FILE, await argon2.hash(next, { type: argon2.argon2id }), { mode: 0o600 });
    fs.writeFileSync(CRED_FILE, `user: ${profile().loginUser}\npassword: (changed in the UI ${new Date().toISOString()}; not stored in plain text)\n`, { mode: 0o600 });
    if (keep) this.db.prepare('DELETE FROM auth_sessions WHERE id <> ?').run(keep);
    else this.db.prepare('DELETE FROM auth_sessions').run();
  }

  createSession(now = Date.now()): { id: string; csrf: string } {
    const id = crypto.randomBytes(32).toString('base64url');
    const csrf = crypto.randomBytes(24).toString('base64url');
    this.db.prepare('INSERT INTO auth_sessions (id, csrf, created, expires, real_login) VALUES (?,?,?,?,1)').run(id, csrf, now, now + SESSION_TTL_MS);
    this.db.prepare('DELETE FROM auth_sessions WHERE expires < ?').run(now);
    return { id, csrf };
  }

  /** Look up a session and, when its expiry was last set more than RENEW_STEP_MS ago, slide it to SESSION_TTL_MS from
   *  now. `renewed` says the expiry moved, so the caller must re-send the cookie: the browser's copy has its own Max-Age
   *  and would otherwise lapse 24 h after it was last set, however busy. Callers that can't set a cookie (the WebSocket
   *  upgrade, the preview proxy) pass slide=false, or they would move the expiry where the cookie can't follow and the
   *  next HTTP request would see nothing to renew. `testRun`: a login createSession didn't make, such as one an e2e run
   *  minted for itself (lib/testRuns.ts). */
  getSession(id: string | undefined, now = Date.now(), slide = true): { id: string; csrf: string; renewed?: boolean; testRun?: true } | null {
    if (!id) return null;
    const row = this.db.prepare('SELECT id, csrf, expires, real_login FROM auth_sessions WHERE id = ?').get(id) as { id: string; csrf: string; expires: number; real_login: number } | undefined;
    if (!row || row.expires < now) return null;
    const mark = row.real_login === 1 ? {} : { testRun: true as const };
    if (slide && row.expires - now < SESSION_TTL_MS - RENEW_STEP_MS) {
      this.db.prepare('UPDATE auth_sessions SET expires = ? WHERE id = ?').run(now + SESSION_TTL_MS, id);
      return { id: row.id, csrf: row.csrf, renewed: true, ...mark };
    }
    return { id: row.id, csrf: row.csrf, ...mark };
  }

  destroySession(id: string): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(id);
  }
}

/**
 * Set the password from the server's command line (cli/setup.ts set-password, clean edition), while CodeWorks may be running:
 * the hash is written whole (a temporary file, then a rename), owner-only. The caller ends the logins.
 */
export async function writePasswordFile(next: string, dataDir = DATA_DIR): Promise<void> {
  const file = path.join(dataDir, 'password.hash');
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, await argon2.hash(next, { type: argon2.argon2id }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to tidy */ } throw e; }
  fs.writeFileSync(path.join(dataDir, 'credentials'), `user: ${profile().loginUser}\npassword: (set on the command line ${new Date().toISOString()}; not stored in plain text)\n`, { mode: 0o600 });
}

/**
 * Logins ended by another program on the server (cli/setup.ts new-temp deletes them in the database): it writes this file,
 * and the running server, which checks it every 2 s (watchLoginsMark), closes those logins' open WebSockets and preview
 * tunnels at once instead of at its next 30 s check. Clean edition only (the command refuses to run at home).
 */
export const loginsEndedFile = (dataDir = DATA_DIR) => path.join(dataDir, 'logins-ended');
export function markLoginsEnded(dataDir = DATA_DIR): void {
  fs.writeFileSync(loginsEndedFile(dataDir), `${Date.now()} ${crypto.randomBytes(6).toString('hex')}\n`, { mode: 0o600 });
}
/** Watch loginsEndedFile and tell `auth`'s watchers (Auth.loginsChanged) whenever it changes. Returns the stop. */
export function watchLoginsMark(auth: Pick<Auth, 'loginsChanged'>, dataDir = DATA_DIR, everyMs = Number(process.env.CODEWORKS_LOGINS_MARK_MS) || 2000): () => void {
  const read = () => { try { return fs.readFileSync(loginsEndedFile(dataDir), 'utf8').slice(0, 200); } catch { return ''; } };
  let seen = read();
  const t = setInterval(() => { const now = read(); if (now !== seen) { seen = now; auth.loginsChanged(); } }, everyMs);
  t.unref();
  return () => clearInterval(t);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
