import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, setCsrf, signedIn } from './api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

describe('stale CSRF token', () => {
  it('re-reads the token once and retries the write', async () => {
    setCsrf('old');
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/me') return json(200, { csrf: 'new' });
      const tok = (init?.headers as Record<string, string>)['x-csrf-token'];
      sent.push(tok);
      return tok === 'new' ? json(200, { ok: true }) : json(403, { error: 'Bad CSRF token' });
    }));
    expect(await api('/api/sessions', { body: { a: 1 } })).toEqual({ ok: true });
    expect(sent).toEqual(['old', 'new']);
  });
  it('does not retry other 403s', async () => {
    setCsrf('t');
    const f = vi.fn(async () => json(403, { error: 'Forbidden path' }));
    vi.stubGlobal('fetch', f);
    await expect(api('/api/x', { body: {} })).rejects.toThrow('Forbidden path');
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('keepalive (a save sent while the page goes away)', () => {
  it('reaches fetch when asked for, also on the retry with a fresh token', async () => {
    setCsrf('old');
    const inits: Array<{ path: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
      inits.push({ path, init });
      if (path === '/api/me') return json(200, { csrf: 'new' });
      return (init.headers as Record<string, string>)['x-csrf-token'] === 'new' ? json(200, { ok: true }) : json(403, { error: 'Bad CSRF token' });
    }));
    expect(await api('/api/layouts', { method: 'PUT', body: { folder: '/p', layout: null }, keepalive: true })).toEqual({ ok: true });
    expect(inits.map((c) => [c.path, c.init.keepalive])).toEqual([['/api/layouts', true], ['/api/me', undefined], ['/api/layouts', true]]);
  });
  it('is left out otherwise', async () => {
    const inits: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_p: string, init: RequestInit = {}) => { inits.push(init); return json(200, { ok: true }); }));
    await api('/api/layouts', { method: 'PUT', body: { folder: '/p', layout: null } });
    await api('/api/layouts', { method: 'PUT', body: { folder: '/p', layout: null }, keepalive: false });
    await api('/api/layouts?folder=%2Fp');
    expect(inits).toHaveLength(3);
    expect(inits.some((i) => 'keepalive' in i)).toBe(false);
  });
});

describe('signal (a request given up)', () => {
  it('reaches fetch when given, also on the retry with a fresh token; left out otherwise', async () => {
    setCsrf('old');
    const inits: Array<{ path: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
      inits.push({ path, init });
      if (path === '/api/me') return json(200, { csrf: 'new' });
      return init.method === 'GET' || (init.headers as Record<string, string>)['x-csrf-token'] === 'new' ? json(200, { ok: true }) : json(403, { error: 'Bad CSRF token' });
    }));
    const ac = new AbortController();
    await api('/api/layouts', { method: 'PUT', body: { folder: '/p', layout: null }, signal: ac.signal });
    await api('/api/layouts?folder=%2Fp');
    expect(inits.map((c) => [c.path, c.init.signal === ac.signal])).toEqual([['/api/layouts', true], ['/api/me', false], ['/api/layouts', true], ['/api/layouts?folder=%2Fp', false]]);
    expect('signal' in inits[3].init).toBe(false);
  });

  it('aborting it ends the call with the AbortError', async () => {
    vi.stubGlobal('fetch', vi.fn((_p: string, init: RequestInit = {}) => new Promise<Response>((_, fail) => init.signal?.addEventListener('abort', () => fail(new DOMException('The operation was aborted.', 'AbortError'))))));
    const ac = new AbortController();
    const call = api('/api/layouts?folder=%2Fp', { signal: ac.signal });
    ac.abort();
    await expect(call).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('a login that is gone', () => {
  // Counts the 'cw-logged-out' events (App answers each with the sign-in page).
  const watchOut = () => {
    const seen: string[] = [];
    const h = () => seen.push('out');
    window.addEventListener('cw-logged-out', h);
    return { seen, off: () => window.removeEventListener('cw-logged-out', h) };
  };

  it('the server gate\'s 401 "Not logged in" tells the app', async () => {
    const w = watchOut();
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: 'Not logged in' })));
    await expect(api('/api/sessions')).rejects.toMatchObject({ status: 401, message: 'Not logged in' });
    expect(w.seen).toEqual(['out']);
    w.off();
  });

  it('other 401s do not: a wrong current password in Settings, a wrong password at sign-in', async () => {
    const w = watchOut();
    vi.stubGlobal('fetch', vi.fn(async (path: string) => json(401, { error: path === '/api/login' ? 'Wrong password' : 'Current password is wrong' })));
    await expect(api('/api/password', { body: { current: 'aaaa', next: 'bbbb' } })).rejects.toThrow('Current password is wrong');
    await expect(api('/api/login', { body: { password: 'aaaa' } })).rejects.toThrow('Wrong password');
    expect(w.seen).toEqual([]);
    w.off();
  });

  it('a 401 for a request sent before the latest sign-in is stale and changes nothing', async () => {
    const w = watchOut();
    let answer!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    const late = api('/api/sessions/cw-x/screen'); // a poll, still on its way while the owner signs in
    signedIn('fresh');
    answer(json(401, { error: 'Not logged in' }));
    await expect(late).rejects.toThrow('Not logged in');
    expect(w.seen).toEqual([]);
    // A request sent after the sign-in still reports a login that is gone.
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: 'Not logged in' })));
    await expect(api('/api/sessions')).rejects.toThrow('Not logged in');
    expect(w.seen).toEqual(['out']);
    w.off();
  });

  it('signedIn() puts the new login\'s token on writes', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_p: string, init?: RequestInit) => { sent.push((init?.headers as Record<string, string>)['x-csrf-token']); return json(200, { ok: true }); }));
    signedIn('after-password');
    await api('/api/sessions/cw-x/input', { body: { text: 'hi' } });
    expect(sent).toEqual(['after-password']);
  });
});

describe('the token on reads (the person check on owner-only reads, server/src/lib/personCheck.ts)', () => {
  it('a GET carries the login\'s token once there is one, and none before', async () => {
    const sent: Array<string | undefined> = [];
    vi.stubGlobal('fetch', vi.fn(async (_p: string, init?: RequestInit) => { sent.push((init?.headers as Record<string, string>)['x-csrf-token']); return json(200, { ok: true }); }));
    setCsrf('');
    await api('/api/sessions');
    setCsrf('tok');
    await api('/api/database?folder=%2Fp');
    expect(sent).toEqual([undefined, 'tok']);
  });
  it('a 403 from the person check about the token re-reads it once and retries, for a GET too; its other refusals are not retried', async () => {
    setCsrf('old');
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/me') return json(200, { csrf: 'new' });
      const tok = (init?.headers as Record<string, string>)['x-csrf-token'];
      sent.push(`${path} ${tok}`);
      if (path.startsWith('/api/other')) return json(403, { error: "Only you can use the Database window, from your browser. The call did not come through Apache (the program on the other end of the connection is not Apache's)." });
      return tok === 'new' ? json(200, { ok: true }) : json(403, { error: "Only you can use the Database window, from your browser. The call does not carry this login's CSRF token." });
    }));
    expect(await api('/api/database?folder=%2Fp')).toEqual({ ok: true });
    await expect(api('/api/other')).rejects.toThrow(/did not come through Apache/);
    expect(sent).toEqual(['/api/database?folder=%2Fp old', '/api/database?folder=%2Fp new', '/api/other new']);
  });
});
