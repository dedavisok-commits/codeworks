import crypto from 'node:crypto';

/**
 * The preview door's own login on a clean server. There the preview runs on an address of
 * its own (name-preview.example.com), a different site from CodeWorks' (name.example.com), so CodeWorks' login cookie
 * (cw_sid) never reaches it, which is the point: the site being built can't read it. The door instead keeps its own
 * cookie, cw_pv, which stands for a live CodeWorks login. It is handed over like this:
 *   1. a preview request without a good cw_pv is sent (302) to CodeWorks' /api/preview-pass?to=<path>;
 *   2. that route, under the normal login, makes a one-time token (60 s, kept only in memory) tied to the login and sends
 *      the browser on to the door's /__cw/pass?t=<token>&to=<path>;
 *   3. the door swaps the token for a cw_pv cookie (a new random id, kept in memory, mapped to the login) and sends the
 *      browser to the path.
 * When the login ends (sign-out, password change, a day away) its cw_pv stops working with it.
 */
/** __Host-: only this exact host can ever set it (every client server is under one domain, so another one, or a
 *  previewed site, could otherwise plant a cookie of this name for all of them). */
export const PV_COOKIE = '__Host-cw_pv';
export const TOKEN_TTL_MS = 60_000;
const MAX_TOKENS = 500;
const MAX_PASSES = 2000;

const tokens = new Map<string, { login: string; exp: number; port?: number }>();
/** Each pass: the login it stands for and, on a clean server, the preview's port (kept here, never in a cookie a
 *  previewed site could overwrite: one set for the parent domain, a different cookie to the browser, would win). */
const passes = new Map<string, { login: string; port?: number }>();

const randomId = () => crypto.randomBytes(32).toString('base64url');
const ID_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Step 2: a one-time token for `login`. `port`: the token also picks the preview's port (only GET /api/preview-open, opened
 * by CodeWorks' own page, makes such a token: on a clean server the door's /__cw/port/<n> takes nothing else but a typed
 * address, so the previewed site can't re-point the door at another local service).
 */
export function mintToken(login: string, now = Date.now(), port?: number): string {
  for (const [t, v] of tokens) if (v.exp <= now) tokens.delete(t);
  while (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value as string);
  const t = randomId();
  tokens.set(t, { login, exp: now + TOKEN_TTL_MS, ...(port ? { port } : {}) });
  return t;
}

/** Step 3: the token's login and the port it picks, if any, once (a second use, or one after 60 s, gets null). */
export function takeTokenPass(t: unknown, now = Date.now()): { login: string; port?: number } | null {
  if (typeof t !== 'string' || !ID_RE.test(t)) return null;
  const v = tokens.get(t);
  tokens.delete(t);
  return v && v.exp > now ? { login: v.login, ...(v.port ? { port: v.port } : {}) } : null;
}

/** takeTokenPass's login alone. */
export function takeToken(t: unknown, now = Date.now()): string | null { return takeTokenPass(t, now)?.login ?? null; }

/** Step 3: a new cw_pv id standing for `login`, showing `port` (from /api/preview-open's token) when given. */
export function newPass(login: string, port?: number): string {
  while (passes.size >= MAX_PASSES) passes.delete(passes.keys().next().value as string);
  const id = randomId();
  passes.set(id, { login, ...(port ? { port } : {}) });
  return id;
}

/** The login a cw_pv stands for (the caller checks that login is still live). */
export function passLogin(id: unknown): string | null {
  if (typeof id !== 'string' || !ID_RE.test(id)) return null;
  return passes.get(id)?.login ?? null;
}

/** The port a cw_pv shows, or null (none picked yet: open the page from CodeWorks' Preview window). */
export function passPort(id: unknown): number | null {
  if (typeof id !== 'string' || !ID_RE.test(id)) return null;
  return passes.get(id)?.port ?? null;
}

/** Forget the passes whose login has ended. */
export function prunePasses(live: (login: string) => boolean): void {
  for (const [id, p] of passes) if (!live(p.login)) passes.delete(id);
}

/** Tests: start empty. */
export function clearPreviewPasses(): void { tokens.clear(); passes.clear(); }
