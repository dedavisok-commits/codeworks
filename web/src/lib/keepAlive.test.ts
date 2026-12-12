import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, setCsrf } from './api';
import { KEEP_ALIVE_MS, checkLogin, keepLoginFresh, resumeLogin } from './keepAlive';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A stand-in server: /api/me answers with whatever `me` gives now; every request is recorded with its CSRF header.
let me: () => Response | Promise<Response>;
const calls: Array<{ path: string; token?: string }> = [];
const meCalls = () => calls.filter((c) => c.path === '/api/me').length;
const flush = () => new Promise((r) => setTimeout(r, 0));
const show = (v: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  calls.length = 0;
  me = () => json(200, { user: 'owner', csrf: 'tok' });
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    calls.push({ path, token: (init?.headers as Record<string, string> | undefined)?.['x-csrf-token'] });
    return path === '/api/me' ? me() : json(200, { ok: true });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (document as unknown as { visibilityState?: string }).visibilityState; // back to jsdom's own
});

describe('keeping the login fresh while CodeWorks is open', () => {
  it('checks every 10 minutes, and stops when the app says so', async () => {
    expect(KEEP_ALIVE_MS).toBe(10 * 60 * 1000);
    vi.useFakeTimers();
    const stop = keepLoginFresh();
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS - 1000);
    expect(meCalls()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(meCalls()).toBe(1);
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS);
    expect(meCalls()).toBe(2);
    stop();
    await vi.advanceTimersByTimeAsync(3 * KEEP_ALIVE_MS);
    expect(meCalls()).toBe(2);
  });

  it('checks right away when the window shows again (not when it hides), until stopped', async () => {
    const stop = keepLoginFresh();
    show('hidden');
    await flush();
    expect(meCalls()).toBe(0);
    show('visible');
    await vi.waitFor(() => expect(meCalls()).toBe(1));
    stop();
    show('hidden');
    show('visible');
    await flush();
    expect(meCalls()).toBe(1);
  });

  it('a login that has run out brings up the sign-in page; offline or a restarting CodeWorks does not', async () => {
    const seen: Event[] = [];
    const h = (e: Event) => seen.push(e);
    window.addEventListener('cw-logged-out', h);
    me = () => { throw new TypeError('Failed to fetch'); };
    await expect(checkLogin()).resolves.toBeUndefined();
    me = () => new Response('<html>Proxy Error</html>', { status: 502, statusText: 'Bad Gateway' });
    await expect(checkLogin()).resolves.toBeUndefined();
    expect(seen).toHaveLength(0);
    me = () => json(401, { error: 'Not logged in' });
    await expect(checkLogin()).resolves.toBeUndefined();
    expect(seen).toHaveLength(1);
    window.removeEventListener('cw-logged-out', h);
  });

  it('keeps this page\'s CSRF token current', async () => {
    setCsrf('old');
    me = () => json(200, { user: 'owner', csrf: 'current' });
    await checkLogin();
    await api('/api/sessions/cw-x/input', { body: { text: 'hi' } });
    expect(calls.at(-1)).toEqual({ path: '/api/sessions/cw-x/input', token: 'current' });
  });

  it('runs one check at a time, and none within the gap the caller asks for', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let release!: () => void;
    me = () => new Promise<Response>((r) => { release = () => r(json(200, { csrf: 't' })); });
    const a = checkLogin();
    const b = checkLogin(); // the same check, not a second request
    expect(b).toBe(a);
    expect(meCalls()).toBe(1);
    release();
    await a;
    me = () => json(200, { csrf: 't' });
    await checkLogin(30_000); // the WebSocket dropping again within 30 s: skipped
    expect(meCalls()).toBe(1);
    vi.setSystemTime(Date.now() + 31_000);
    await checkLogin(30_000);
    expect(meCalls()).toBe(2);
  });
});

describe('carrying on with a login another window made', () => {
  it('finds it (and uses its token), or says there is none', async () => {
    me = () => json(200, { user: 'owner', csrf: 'from-the-other-window' });
    expect(await resumeLogin()).toBe(true);
    await api('/api/x', { body: {} });
    expect(calls.at(-1)?.token).toBe('from-the-other-window');
    me = () => json(401, { error: 'Not logged in' });
    expect(await resumeLogin()).toBe(false);
  });
});
