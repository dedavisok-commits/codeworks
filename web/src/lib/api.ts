let csrf = '';
export function setCsrf(v: string) { csrf = v; }

/** The server's answer to any /api call made without a valid login (the onRequest gate in server/src/app.ts). */
export const NOT_LOGGED_IN = 'Not logged in';

/** Bumped by every sign-in (see signedIn). A request records it when sent, so a late answer can be told apart. */
let signIns = 0;

/**
 * A login was just made (the password) or found again (another window of this browser signed in): use its token.
 * Requests sent before it can still come back 401 from the old login (the app polls every few seconds while the
 * sign-in page is up); those answers are stale and must not put the sign-in page back over the app.
 */
export function signedIn(token: string) { csrf = token; signIns++; }

export class ApiError extends Error {
  /** `code`: the server's machine-readable reason, when it gives one ({ error, code }), so callers needn't match the message. */
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

/** A 403 that says the call's CSRF token is not this login's: the write gate's words, or the person check's (any method). */
const staleToken = (error: unknown, method: string): boolean =>
  (error === 'Bad CSRF token' && method !== 'GET') || (typeof error === 'string' && error.includes("does not carry this login's CSRF token"));

/**
 * fetch wrapper: JSON in/out, the CSRF header on every call (writes need it; the owner-only reads, such as the Database
 * window's, check it as part of the person check, server/src/lib/personCheck.ts), throws ApiError with the server's message.
 * A 401 "Not logged in" also fires the window event 'cw-logged-out' (App then shows the sign-in page); other 401s
 * (a wrong password, or a wrong *current* password in Settings) don't mean the login is gone.
 * `keepalive` lets the request outlive the page (a layout save sent while the window closes or reloads).
 * `signal` gives the request up when it is aborted (it then throws the browser's AbortError, and its connection is free).
 */
export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; raw?: boolean; keepalive?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET');
  const sentAfter = signIns;
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body); }
  if (csrf || method !== 'GET') headers['x-csrf-token'] = csrf;
  const keep = { ...(opts.keepalive ? { keepalive: true } : {}), ...(opts.signal ? { signal: opts.signal } : {}) };
  let res = await fetch(path, { method, headers, body, credentials: 'same-origin', ...keep });
  // The login cookie can change under an open page (the owner signed in again in another window of this browser),
  // leaving this page's token stale. Re-read the token for the current cookie and try once more.
  // The person check (personRefusal) says so in its own words, for reads too.
  if (res.status === 403 && staleToken((await res.clone?.().json().catch(() => ({})))?.error, method)) {
    const me = await fetch('/api/me', { credentials: 'same-origin' });
    if (me.ok) {
      csrf = ((await me.json()) as { csrf: string }).csrf;
      headers['x-csrf-token'] = csrf;
      res = await fetch(path, { method, headers, body, credentials: 'same-origin', ...keep });
    }
  }
  if (!res.ok) {
    let msg = res.statusText, code: string | undefined;
    try { const j = await res.json(); msg = j.error ?? msg; if (typeof j.code === 'string') code = j.code; } catch { /* not json */ }
    if (res.status === 401 && msg === NOT_LOGGED_IN && sentAfter === signIns) window.dispatchEvent(new Event('cw-logged-out'));
    throw new ApiError(res.status, msg, code);
  }
  if (opts.raw) return res as unknown as T;
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('json') ? await res.json() : await res.text()) as T;
}
