import { api, setCsrf, signedIn } from './api';

/**
 * Keeping the login fresh while CodeWorks is open: the password is asked only after a day away,
 * never on a refresh. A login lasts 24 hours after the last request (server/src/lib/auth.ts), so an open window,
 * even one nobody touches, confirms it every 10 minutes and the server slides it forward and re-sends the cookie.
 */
export const KEEP_ALIVE_MS = 10 * 60 * 1000;

let inFlight: Promise<void> | null = null;
let lastAt = 0;

/**
 * GET /api/me. A login that has run out answers 401 "Not logged in", and api() fires 'cw-logged-out' (App puts the
 * sign-in page over the app). Anything else that fails (offline, CodeWorks restarting) waits for the next check.
 * `minGapMs`: skip it when a check started that recently. Only one check runs at a time.
 */
export function checkLogin(minGapMs = 0): Promise<void> {
  if (inFlight) return inFlight;
  const now = Date.now();
  if (minGapMs > 0 && now - lastAt < minGapMs) return Promise.resolve();
  lastAt = now;
  const p: Promise<void> = api<{ csrf?: string }>('/api/me')
    .then((r) => { if (r?.csrf) setCsrf(r.csrf); })
    .catch(() => undefined)
    .finally(() => { if (inFlight === p) inFlight = null; });
  inFlight = p;
  return p;
}

/** While the app is signed in: a check every 10 minutes, and one right away whenever the window shows again
 *  (a computer that slept through the night). Returns the function that stops both. */
export function keepLoginFresh(): () => void {
  const timer = setInterval(() => void checkLogin(), KEEP_ALIVE_MS);
  const onShow = () => { if (document.visibilityState === 'visible') void checkLogin(); };
  document.addEventListener('visibilitychange', onShow);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onShow); };
}

/** Signed out, but another window of this browser may have signed in since (they share the cookie): true, and its
 *  token is in use, when there is a login after all. */
export async function resumeLogin(): Promise<boolean> {
  try {
    const r = await api<{ csrf: string }>('/api/me');
    signedIn(r.csrf);
    return true;
  } catch { return false; }
}
