// The only way this extension talks to CodeWorks: a POST to CodeWorks on this server, outward only. It never listens and
// never acts on a reply: it reads `ok`, `message` and `error` and nothing else. Failures are quiet (they come back as a
// reason for the status bar), and every request gives up after 3 seconds.
import { TIMEOUT_MS, clip } from './caps';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: 'error' }) => Promise<{ status: number; text(): Promise<string> }>;

export interface PostResult {
  /** True when CodeWorks answered 2xx with `ok: true`. */
  ok: boolean;
  /** CodeWorks' message for the user (on success), or its error (on a refusal). */
  message?: string;
  /** Why it failed, in a few words, for the status bar (absent on success). */
  reason?: string;
}

const MAX_SHOWN = 500;

/** Reads only `ok`, `message` and `error` from a reply; anything else in it is ignored. */
export function readReply(status: number, text: string): PostResult {
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  const obj = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const message = typeof obj.message === 'string' ? clip(obj.message, MAX_SHOWN) : undefined;
  const error = typeof obj.error === 'string' ? clip(obj.error, MAX_SHOWN) : undefined;
  if (status >= 200 && status < 300 && obj.ok === true) return { ok: true, ...(message !== undefined ? { message } : {}) };
  if (status === 401 || status === 403) return { ok: false, reason: 'CodeWorks refused the editor key', ...(error ? { message: error } : {}) };
  return { ok: false, reason: error ?? `CodeWorks answered ${status}`, ...(error ? { message: error } : {}) };
}

export async function post(
  baseUrl: string,
  route: '/api/editor/report' | '/api/editor/ask',
  key: string,
  body: unknown,
  opts: { fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<PostResult> {
  const doFetch: FetchLike | undefined = opts.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
  if (!doFetch) return { ok: false, reason: 'this editor has no way to make requests' };
  try {
    const res = await doFetch(baseUrl + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
      redirect: 'error',
    });
    return readReply(res.status, await res.text());
  } catch (e) {
    const name = e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : '';
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, reason: 'CodeWorks did not answer in time' };
    return { ok: false, reason: 'CodeWorks is not running or cannot be reached' };
  }
}
