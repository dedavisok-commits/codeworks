import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import argon2 from 'argon2';
import { buildApp } from '../src/app.js';
import { PROXY_SECRET } from '../src/config.js';
import { RENEW_STEP_MS, SESSION_TTL_MS } from '../src/lib/auth.js';
import { makeCtx, type TestCtx } from './testctx.js';

// CodeWorks' login: only the trusted devices Apache stamps may sign in, with just the password, and the
// login lasts 24 h after the device's last request. The box itself can never sign in, so it can't guess the password.
// The right password is stubbed (verify/changePassword): every test file shares one throwaway data dir, and writing a
// real hash there could race security.test.ts. Wrong passwords use the real check; they fail whatever the hash is.
let t: TestCtx;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { t = makeCtx(['/srv/www']); app = await buildApp(t.ctx); });
afterAll(async () => { await app.close(); await t.cleanup(); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CANT = "This device can't sign in to CodeWorks.";

/** POST /api/login as Apache relays it: from 127.0.0.1, the device's address in X-Forwarded-For, stamped if a sign-in
 *  device (stamp null: no stamp, as from a program on the box). */
const login = (password: string, ip: string, stamp: string | null = PROXY_SECRET, remoteAddress = '127.0.0.1') =>
  app.inject({
    method: 'POST', url: '/api/login', remoteAddress, payload: { password },
    headers: { 'x-forwarded-for': ip, ...(stamp === null ? {} : { 'x-cw-device': stamp }) },
  });
const me = (sid: string) => app.inject({ method: 'GET', url: '/api/me', cookies: { cw_sid: sid } });
const cookieOf = (r: { headers: Record<string, unknown> }) => {
  const all = r.headers['set-cookie'];
  return (Array.isArray(all) ? all : all === undefined ? [] : [String(all)]).find((c: string) => c.startsWith('cw_sid='));
};
const expiresOf = (id: string) => (t.ctx.db.prepare('SELECT expires FROM auth_sessions WHERE id = ?').get(id) as { expires: number } | undefined)?.expires;

describe('only a stamped device may sign in', () => {
  it('without the stamp: 403 before the lockout and the password check, so no attempt is counted', async () => {
    const locked = vi.spyOn(t.ctx.auth, 'isLocked');
    const verify = vi.spyOn(t.ctx.auth, 'verify');
    for (let i = 0; i < 8; i++) {
      const r = await login(`guess${i}`, '192.168.200.100', null);
      expect(r.statusCode).toBe(403);
      expect(JSON.parse(r.body)).toEqual({ error: CANT });
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    expect(locked).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(t.ctx.auth.isLocked('192.168.200.100')).toBe(false);
  });
  it('naming a picked device in X-Forwarded-For does not help a program on the box', async () => {
    const verify = vi.spyOn(t.ctx.auth, 'verify');
    const r = await login('guess', '100.64.0.11', null);
    expect(r.statusCode).toBe(403);
    expect(verify).not.toHaveBeenCalled();
  });
  it('a wrong stamp, or the real one from a socket other than Apache\'s, is refused the same way', async () => {
    const verify = vi.spyOn(t.ctx.auth, 'verify');
    expect((await login('guess', '100.64.0.12', 'guess')).statusCode).toBe(403);
    expect((await login('guess', '100.64.0.12', PROXY_SECRET, '100.64.0.12')).statusCode).toBe(403);
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('a stamped device signs in with the password', () => {
  it('the right password gets a 24 h login cookie that works', async () => {
    vi.spyOn(t.ctx.auth, 'verify').mockResolvedValueOnce(true);
    const r = await login('stubbed-right', '100.64.0.13');
    expect(r.statusCode).toBe(200);
    const body = JSON.parse(r.body);
    expect(body).toMatchObject({ ok: true, user: 'owner' });
    const c = cookieOf(r)!;
    expect(c).toMatch(/Max-Age=86400(;|$)/);
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Secure/);
    expect(c).toMatch(/SameSite=Strict/);
    const sid = c.match(/^cw_sid=([^;]+)/)![1];
    const r2 = await me(sid);
    expect(r2.statusCode).toBe(200);
    expect(JSON.parse(r2.body).csrf).toBe(body.csrf);
  });
  it('a wrong password gets 401 and no cookie', async () => {
    const r = await login('definitely-not-it', '100.64.0.14');
    expect(r.statusCode).toBe(401);
    expect(JSON.parse(r.body)).toEqual({ error: 'Wrong password' });
    expect(cookieOf(r)).toBeUndefined();
  });
  it('5 wrong tries lock that device for 15 min (429), and no other device', async () => {
    for (let i = 0; i < 5; i++) expect((await login(`wrong${i}`, '100.64.0.15')).statusCode).toBe(401);
    const r = await login('wrong5', '100.64.0.15');
    expect(r.statusCode).toBe(429);
    expect(JSON.parse(r.body).error).toMatch(/Too many failed attempts/);
    expect((await login('wrong', '192.168.200.103')).statusCode).toBe(401);
  });
});

describe('a login lasts 24 h after the last request', () => {
  it('the cookie is renewed to 24 h once the session is more than 5 min old, and not before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();
    const s = t.ctx.auth.createSession(t0);
    vi.setSystemTime(t0 + RENEW_STEP_MS - 1000);
    const early = await me(s.id);
    expect(early.statusCode).toBe(200);
    expect(cookieOf(early)).toBeUndefined();
    expect(expiresOf(s.id)).toBe(t0 + SESSION_TTL_MS);

    const t1 = t0 + RENEW_STEP_MS + 1000;
    vi.setSystemTime(t1);
    const later = await me(s.id);
    expect(later.statusCode).toBe(200);
    expect(JSON.parse(later.body).csrf).toBe(s.csrf);
    const c = cookieOf(later)!;
    expect(c.startsWith(`cw_sid=${s.id};`)).toBe(true);
    expect(c).toMatch(/Max-Age=86400(;|$)/);
    expect(expiresOf(s.id)).toBe(t1 + SESSION_TTL_MS);

    const again = await me(s.id); // right after a renewal: nothing to re-send
    expect(cookieOf(again)).toBeUndefined();
  });
  it('a session with an hour left (as e2e mints them) is renewed on its next request', async () => {
    const now = Date.now();
    const s = t.ctx.auth.createSession(now - (DAY - HOUR));
    const r = await me(s.id);
    expect(r.statusCode).toBe(200);
    expect(cookieOf(r)).toMatch(/Max-Age=86400(;|$)/);
    expect(expiresOf(s.id)!).toBeGreaterThanOrEqual(now + SESSION_TTL_MS);
  });
  it('keeps going while the device is used, and ends after a day with no request', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();
    const s = t.ctx.auth.createSession(t0);
    vi.setSystemTime(t0 + 23 * HOUR); // the same device a day later, just inside the 24 h
    expect((await me(s.id)).statusCode).toBe(200);
    vi.setSystemTime(t0 + 23 * HOUR + DAY - 60_000); // almost a day after that last request: still signed in
    expect((await me(s.id)).statusCode).toBe(200);
    vi.setSystemTime(t0 + 23 * HOUR + DAY - 60_000 + DAY + 1000); // a day and a second with no request
    const r = await me(s.id);
    expect(r.statusCode).toBe(401);
    expect(JSON.parse(r.body)).toEqual({ error: 'Not logged in' });
    expect(cookieOf(r)).toBeUndefined();
  });
  it("a login CodeWorks' sign-in made is real; one minted straight into the table (an e2e run's, from any branch) is a test run", async () => {
    const now = Date.now();
    const own = t.ctx.auth.createSession(now);
    expect(t.ctx.auth.getSession(own.id, now)?.testRun).toBeUndefined();
    // As the e2e helpers of a branch from before the column mint a login: no real_login given, so 0.
    const minted = 'm'.repeat(43);
    t.ctx.db.prepare('INSERT INTO auth_sessions (id, csrf, created, expires) VALUES (?,?,?,?)').run(minted, 'c', now - RENEW_STEP_MS - 1000, now + HOUR);
    expect(t.ctx.auth.getSession(minted, now, false)?.testRun).toBe(true);
    expect(t.ctx.auth.getSession(minted, now)).toMatchObject({ renewed: true, testRun: true }); // still one when it is renewed
    // It signs in all the same: the mark only ever holds something back.
    expect((await me(minted)).statusCode).toBe(200);
    expect((await me(own.id)).statusCode).toBe(200);
  });
  it('checks that cannot set a cookie (WebSocket upgrade, preview proxy) leave the expiry alone', () => {
    const now = Date.now();
    const s = t.ctx.auth.createSession(now - RENEW_STEP_MS - 1000);
    const before = expiresOf(s.id);
    expect(t.ctx.auth.getSession(s.id, now, false)?.renewed).toBeUndefined();
    expect(expiresOf(s.id)).toBe(before);
    expect(t.ctx.auth.getSession(s.id, now)?.renewed).toBe(true);
    expect(expiresOf(s.id)).toBe(now + SESSION_TTL_MS);
  });
});

describe('failed sign-ins from all devices together are capped', () => {
  // Its own app: twenty failures lock every device, which must not reach the other tests here.
  let t2: TestCtx;
  let app2: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => { t2 = makeCtx(['/srv/www']); app2 = await buildApp(t2.ctx); });
  afterAll(async () => { await app2.close(); await t2.cleanup(); });
  const login2 = (password: string, ip: string) =>
    app2.inject({ method: 'POST', url: '/api/login', remoteAddress: '127.0.0.1', payload: { password }, headers: { 'x-forwarded-for': ip, 'x-cw-device': PROXY_SECRET } });

  it('a stamped guesser naming a new address each time gets 20 tries, then every device gets the same 429', async () => {
    const verify = vi.spyOn(t2.ctx.auth, 'verify');
    for (let i = 0; i < 20; i++) expect((await login2(`wrong${i}`, `10.5.0.${i}`)).statusCode).toBe(401);
    const r = await login2('wrong20', '10.5.1.0');
    expect(r.statusCode).toBe(429);
    expect(JSON.parse(r.body)).toEqual({ error: 'Too many failed attempts. Try again in 15 minutes.' });
    // A desktop, which never failed, waits too: until the oldest failure is 15 minutes old.
    const mine = await login2('stubbed-right', '192.168.200.103');
    expect(mine.statusCode).toBe(429);
    expect(mine.headers['set-cookie']).toBeUndefined();
    expect(verify).toHaveBeenCalledTimes(20); // the refused ones never reach the password check
  });

  // A signed-in device's password change, as Settings sends it through Apache (its address in X-Forwarded-For).
  const change2 = (current: string, ip: string) =>
    app2.inject({ method: 'POST', url: '/api/password', remoteAddress: '127.0.0.1', payload: { current, next: 'a-new-password' }, headers: { cookie: t2.cookie, 'x-csrf-token': t2.csrf, 'x-forwarded-for': ip } });
  /** The real lockout around a stubbed argon2: only 'stubbed-right' is the password (a hash file must exist to check). */
  const rightIs = async (password: string) => {
    await t2.ctx.auth.ensurePassword();
    vi.spyOn(argon2, 'verify').mockImplementation(async (_hash, plain) => plain === password);
    return vi.spyOn(t2.ctx.auth, 'changePassword').mockResolvedValue(undefined);
  };

  it('a signed-in device still changes the password while every sign-in is locked (the guesser above), typos and all', async () => {
    const save = await rightIs('stubbed-right');
    expect(t2.ctx.auth.lockedForAll()).toBe(true); // left by the guesser above
    const typo = await change2('stubbed-rihgt', '192.168.200.103');
    expect(typo.statusCode).toBe(401);
    expect(JSON.parse(typo.body)).toEqual({ error: 'Current password is wrong' }); // a real check, not the lock
    const r = await change2('stubbed-right', '192.168.200.103');
    expect(r.statusCode).toBe(200);
    expect(save).toHaveBeenCalledWith('a-new-password');
  });

  it("a device's own 5 still hold, said as a lock, not as a wrong password", async () => {
    const save = await rightIs('stubbed-right');
    for (let i = 0; i < 5; i++) expect((await change2(`wrong${i}`, '100.64.0.14')).statusCode).toBe(401);
    for (const current of ['wrong5', 'stubbed-right']) {
      const r = await change2(current, '100.64.0.14');
      expect(r.statusCode).toBe(429);
      expect(JSON.parse(r.body)).toEqual({ error: 'Too many failed attempts. Try again in 15 minutes.' });
    }
    expect(save).not.toHaveBeenCalled();
    expect((await change2('stubbed-right', '100.64.0.15')).statusCode).toBe(200); // another device is not held
  });
});

describe('Settings › change password', () => {
  const change = (current: string, next: string) =>
    app.inject({ method: 'POST', url: '/api/password', payload: { current, next }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
  it('refuses a new password shorter than 12 characters', async () => {
    vi.spyOn(t.ctx.auth, 'verify').mockResolvedValue(true);
    const save = vi.spyOn(t.ctx.auth, 'changePassword').mockResolvedValue(undefined);
    for (const next of ['', 'a', 'abc', 'elevenchars']) {
      const r = await change('stubbed-right', next);
      expect(r.statusCode, JSON.stringify(next)).toBe(400);
      expect(JSON.parse(r.body)).toEqual({ error: 'New password must be at least 12 characters' });
    }
    expect(save).not.toHaveBeenCalled();
  });
  it('takes one of exactly 12', async () => {
    vi.spyOn(t.ctx.auth, 'verify').mockResolvedValue(true);
    const save = vi.spyOn(t.ctx.auth, 'changePassword').mockResolvedValue(undefined);
    const r = await change('stubbed-right', 'twelve-chars');
    expect(r.statusCode).toBe(200);
    expect(save).toHaveBeenCalledWith('twelve-chars');
  });
  it('still needs the current password', async () => {
    const save = vi.spyOn(t.ctx.auth, 'changePassword').mockResolvedValue(undefined);
    const r = await app.inject({ method: 'POST', url: '/api/password', payload: { current: 'definitely-not-it', next: 'twelve-chars' }, remoteAddress: '127.0.0.1', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-forwarded-for': '100.64.0.12' } });
    expect(r.statusCode).toBe(401);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('another page can\'t try the password (a page previewed on :7444 is same-site to :7443)', () => {
  const blind = (ip: string, site = 'same-site', type = 'text/plain') => app.inject({
    method: 'POST', url: '/api/login', remoteAddress: '127.0.0.1', payload: 'x',
    headers: { 'x-forwarded-for': ip, 'x-cw-device': PROXY_SECRET, 'content-type': type, 'sec-fetch-site': site, 'sec-fetch-mode': 'no-cors' },
  });

  it('25 blind no-cors posts from a same-site page are refused before anything counts them: no device is locked', async () => {
    const verify = vi.spyOn(t.ctx.auth, 'verify');
    for (let i = 0; i < 25; i++) expect([403, 415]).toContain((await blind('100.64.0.11')).statusCode);
    expect((await blind('100.64.0.11', 'cross-site')).statusCode).toBe(403);
    expect((await blind('100.64.0.11', 'same-site', 'application/json')).statusCode).toBe(403);
    expect(verify).not.toHaveBeenCalled();
    expect(t.ctx.auth.isLocked('100.64.0.11')).toBe(false);
    expect(t.ctx.auth.lockedForAll()).toBe(false);
    // A text/plain body with no Sec-Fetch-Site (an old browser) is refused too: only JSON tries the password.
    expect((await blind('100.64.0.11', '', 'text/plain')).statusCode).toBe(415);
    expect(verify).not.toHaveBeenCalled();
  });

  it('CodeWorks\' own sign-in page and the phone page (JSON, same-origin, under any of its names) still sign in', async () => {
    vi.spyOn(t.ctx.auth, 'verify').mockResolvedValue(true);
    for (const site of ['same-origin', 'none', undefined]) {
      const r = await app.inject({
        method: 'POST', url: '/api/login', remoteAddress: '127.0.0.1', payload: { password: 'right' },
        headers: { 'x-forwarded-for': '192.168.200.103', 'x-cw-device': PROXY_SECRET, ...(site ? { 'sec-fetch-site': site } : {}) },
      });
      expect(r.statusCode, String(site)).toBe(200);
      expect(cookieOf(r)).toBeTruthy();
    }
  });

  it('Settings\' password change takes JSON from CodeWorks\' own page and refuses another page\'s, uncounted', async () => {
    const verify = vi.spyOn(t.ctx.auth, 'verify');
    const change = (site: string, type: string, payload: unknown) => app.inject({
      method: 'POST', url: '/api/password', payload: payload as string, remoteAddress: '127.0.0.1',
      headers: { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-forwarded-for': '100.64.0.12', 'content-type': type, 'sec-fetch-site': site },
    });
    expect((await change('same-site', 'application/json', JSON.stringify({ current: 'x', next: 'twelve-characters' }))).statusCode).toBe(403);
    expect((await change('same-origin', 'text/plain', 'x')).statusCode).toBe(415);
    expect(verify).not.toHaveBeenCalled();
    expect((await change('same-origin', 'application/json', JSON.stringify({ current: 'definitely-not-it', next: 'twelve-characters' }))).statusCode).toBe(401);
    expect(verify).toHaveBeenCalledTimes(1);
  });
});
