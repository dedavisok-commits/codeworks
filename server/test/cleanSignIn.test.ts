import { ownDataDir, removeOwnDataDir } from './ownDataDir.js';
process.env.CODEWORKS_LOGINS_MARK_MS = '100'; // the running server notices logins the setup command ended within 0.1 s here
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { buildApp, isSignInDevice } from '../src/app.js';
import { attachWebSockets } from '../src/ws.js';
import modRoutes from '../src/routes/mod.js';
import { HOOK_TOKEN, PROXY_SECRET } from '../src/config.js';
import { setEditionForTests } from '../src/profile/index.js';
import { setAccessDepsForTests } from '../src/lib/cfAccess.js';
import { STARTER_CLAUDE_MD, TEMP_TTL_MS, newTemp, readSetup, setupFile } from '../src/lib/setup.js';
import { ClaudeLogin, setClaudeLoginForTests } from '../src/services/claudeLogin.js';
import { runSetupCli } from '../src/cli/setup.js';
import { WebSocket } from 'ws';
import { clearLoginCache } from '../src/services/accounts.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { APP_HOST, PREVIEW_AUD, fakeFetch, jwks, keyPair, pass, writeAccess } from './accessKeys.js';
import { GOOD_CODE, fakeClaude } from './fakeClaude.js';
import { owner } from '../src/lib/owner.js';

// The clean edition's sign-in: Cloudflare Access's pass on every visit, setup mode and the Welcome
// page's four steps, then the normal password sign-in with today's limits. The home edition is untouched (login.test.ts,
// security.test.ts and the rest still run as the home edition).
const key = keyPair('kc');
const PASS = pass(key);
const TEMP_USER = 'sam';
const TEMP_PW = 'temporary-pass-123';
const OWN_PW = 'my-own-password-456';

let t: TestCtx;
let app: Awaited<ReturnType<typeof buildApp>>;
let port = 0;
let restore: () => void;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cwclean-'));
const testHome = path.join(scratch, 'home');
const claude = fakeClaude(path.join(scratch, 'bin'));

beforeAll(async () => {
  restore = setEditionForTests('clean');
  setAccessDepsForTests({ fetch: fakeFetch(() => jwks(key)).fn });
  writeAccess(ownDataDir);
  setClaudeLoginForTests(new ClaudeLogin({ bin: claude.bin }));
  t = makeCtx();
  app = await buildApp(t.ctx, [modRoutes]);
  attachWebSockets(app, t.ctx);
  await app.listen({ host: '127.0.0.1', port: 0 });
  port = (app.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await app.close(); await t.cleanup();
  setClaudeLoginForTests(null); clearLoginCache();
  restore();
  removeOwnDataDir(); fs.rmSync(scratch, { recursive: true, force: true });
});

type Opts = { method?: 'GET' | 'POST'; body?: unknown; sid?: string; csrf?: string; pass?: string | null; headers?: Record<string, string> };
const call = (url: string, o: Opts = {}) => app.inject({
  method: o.method ?? (o.body !== undefined ? 'POST' : 'GET'), url, payload: o.body as object | undefined,
  headers: { ...(o.pass === null ? {} : { 'cf-access-jwt-assertion': o.pass ?? PASS }), ...(o.csrf ? { 'x-csrf-token': o.csrf } : {}), ...(o.headers ?? {}) },
  cookies: o.sid ? { '__Host-cw_sid': o.sid } : {},
});
const sidOf = (r: { headers: Record<string, unknown> }) => {
  const all = ([] as string[]).concat((r.headers['set-cookie'] as string[] | string | undefined) ?? []);
  return all.find((c) => c.startsWith('__Host-cw_sid='))?.match(/^__Host-cw_sid=([^;]+)/)?.[1];
};
const upgrade = (p: string, headers: Record<string, string>) => new Promise<number>((resolve) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } });
  req.on('upgrade', (_res, sock) => { sock.destroy(); resolve(101); });
  req.on('response', (res) => { res.resume(); resolve(res.statusCode ?? 0); });
  req.on('error', () => resolve(-1));
  req.end();
});

describe('Cloudflare Access pass on every visit', () => {
  it('the page, its files and the API refuse a visit without a good pass', async () => {
    for (const url of ['/', '/assets/index.js', '/api/edition', '/api/me', '/api/sessions']) {
      expect((await call(url, { pass: null })).statusCode, url).toBe(401);
      expect((await call(url, { pass: pass(key, { aud: [PREVIEW_AUD] }) })).statusCode, url).toBe(403);
      expect((await call(url, { pass: pass(key, { email: 'someone@else.com' }) })).statusCode, url).toBe(403);
    }
    const r = await call('/', { pass: null });
    expect(r.headers['content-type']).toMatch(/text\/plain/);
    expect(r.body).toMatch(/Cloudflare Access/);
  });
  it('a missing access.json refuses everything with 503 (fails closed)', async () => {
    fs.renameSync(path.join(ownDataDir, 'access.json'), path.join(ownDataDir, 'access.json.off'));
    try {
      expect((await call('/')).statusCode).toBe(503);
      expect((await call('/api/edition')).statusCode).toBe(503);
    } finally { fs.renameSync(path.join(ownDataDir, 'access.json.off'), path.join(ownDataDir, 'access.json')); writeAccess(ownDataDir); }
  });
  it('the local ingest routes and the health check skip the pass (they check their own token)', async () => {
    expect((await call('/api/health', { pass: null })).statusCode).toBe(200);
    t.ctx.health.lastError = null;
    const h = await call('/api/hooks', { pass: null, body: { hook_event_name: 'Notification', session_id: 's1' }, headers: { authorization: `Bearer ${HOOK_TOKEN}` } });
    expect(h.statusCode).toBe(200);
    expect(t.ctx.health.lastError).toBeNull();
    const m = await call('/api/mod/usage', { pass: null, body: {} });
    expect(m.body).not.toMatch(/Cloudflare/);
  });
  it('a WebSocket without a pass is refused', async () => {
    expect(await upgrade('/ws', { Origin: `https://${APP_HOST}`, Host: APP_HOST, Cookie: `__Host-${t.cookie}` })).toBe(401);
    expect(await upgrade('/ws/term?session=x', { Origin: `https://${APP_HOST}`, Host: APP_HOST, Cookie: `__Host-${t.cookie}`, 'cf-access-jwt-assertion': pass(key, { aud: [PREVIEW_AUD] }) })).toBe(403);
  });
  it('the device stamp never counts on a clean server', () => {
    const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-cw-device': PROXY_SECRET } } as unknown as Parameters<typeof isSignInDevice>[0];
    expect(isSignInDevice(req)).toBe(false);
  });
});

describe('setup mode and the Welcome page', () => {
  let sid = '';
  let csrf = '';

  it('no setup and no password: the Welcome page says to ask for a temporary password; nothing else opens', async () => {
    const e = await call('/api/edition');
    expect(e.statusCode).toBe(200);
    expect(JSON.parse(e.body)).toEqual({ edition: 'clean', owner: 'the owner', version: expect.any(String), setup: { stage: 'missing' }, previewOrigin: 'https://owner-preview.example.test' });
    expect((await call('/api/me', { sid: t.cookie.slice(7) })).statusCode).toBe(403);
    expect(JSON.parse((await call('/api/login', { body: { password: 'x' } })).body)).toEqual({ error: 'Setup not finished' });
  });

  it('new-temp: setup.json (0600) keeps only a hash; the Welcome step is next', async () => {
    await newTemp(TEMP_USER, TEMP_PW);
    const raw = fs.readFileSync(setupFile(), 'utf8');
    expect(raw).not.toContain(TEMP_PW);
    expect(JSON.parse(raw)).toMatchObject({ stage: 'welcome', user: TEMP_USER, failures: 0 });
    expect(JSON.parse(raw).hash).toMatch(/^\$argon2id\$/);
    expect(fs.statSync(setupFile()).mode & 0o777).toBe(0o600);
    expect(JSON.parse((await call('/api/edition')).body).setup).toEqual({ stage: 'welcome' }); // never the user name before the welcome
  });

  it('every other route answers 403 Setup not finished, even with a login; so do the live connections', async () => {
    const old = t.cookie.slice(7);
    for (const url of ['/api/sessions', '/api/me', '/api/settings', '/api/claude-login/status']) {
      const r = await call(url, { sid: old });
      expect(r.statusCode, url).toBe(403);
      expect(JSON.parse(r.body), url).toEqual({ error: 'Setup not finished' });
    }
    expect((await call('/api/login', { body: { password: TEMP_PW } })).statusCode).toBe(403);
    expect(await upgrade('/ws', { Origin: `https://${APP_HOST}`, Host: APP_HOST, Cookie: `__Host-${t.cookie}`, 'cf-access-jwt-assertion': PASS })).toBe(403);
  });

  it('5 wrong tries lock the temporary password, the right one too after that', async () => {
    for (let i = 0; i < 4; i++) {
      const r = await call('/api/setup/welcome', { body: { user: TEMP_USER, password: `wrong-${i}` } });
      expect(r.statusCode).toBe(401);
    }
    const wrongUser = await call('/api/setup/welcome', { body: { user: 'someone', password: TEMP_PW } });
    expect(wrongUser.statusCode).toBe(401);
    expect(JSON.parse(wrongUser.body).error).toMatch(/locked\. Ask for a new temporary password/);
    const r = await call('/api/setup/welcome', { body: { user: TEMP_USER, password: TEMP_PW } });
    expect(r.statusCode).toBe(429);
    expect(JSON.parse(r.body).error).toMatch(/Ask for a new temporary password/);
    expect(sidOf(r)).toBeUndefined();
    expect(JSON.parse((await call('/api/edition')).body).setup).toEqual({ stage: 'welcome', locked: true });
  });

  it('expires after 72 hours', async () => {
    await newTemp(TEMP_USER, TEMP_PW, Date.now() - TEMP_TTL_MS - 1000);
    const r = await call('/api/setup/welcome', { body: { user: TEMP_USER, password: TEMP_PW } });
    expect(r.statusCode).toBe(403);
    expect(JSON.parse(r.body).error).toMatch(/expired.*Ask for a new temporary password/);
    expect(JSON.parse((await call('/api/edition')).body).setup).toEqual({ stage: 'welcome', expired: true });
  });

  it('step 1: a new temporary password works once and makes a login', async () => {
    await newTemp(TEMP_USER, TEMP_PW);
    const r = await call('/api/setup/welcome', { body: { user: ` ${TEMP_USER} `, password: TEMP_PW } });
    expect(r.statusCode).toBe(200);
    sid = sidOf(r)!;
    csrf = JSON.parse(r.body).csrf;
    expect(sid).toBeTruthy();
    expect(readSetup()).toMatchObject({ stage: 'password', sessionId: sid });
    const again = await call('/api/setup/welcome', { body: { user: TEMP_USER, password: TEMP_PW } });
    expect(again.statusCode).toBe(403);
    expect(JSON.parse(again.body).error).toMatch(/already been used/);
    // Only the Welcome page's own steps open, for its own login.
    expect((await call('/api/me', { sid })).statusCode).toBe(200);
    expect((await call('/api/sessions', { sid })).statusCode).toBe(403);
    expect((await call('/api/claude-login/status', { sid })).statusCode).toBe(403); // not at that step yet
    expect((await call('/api/setup/claude-done', { sid, csrf, body: {} })).statusCode).toBe(409);
  });

  it('a lost Welcome login at the password step: no password to sign in with yet, a new temporary password is needed; sign-out is not open during setup', async () => {
    const login = await call('/api/login', { body: { password: TEMP_PW } });
    expect(login.statusCode).toBe(403);
    expect(JSON.parse(login.body)).toEqual({ error: 'Setup not finished' });
    const w = await call('/api/setup/welcome', { body: { user: TEMP_USER, password: TEMP_PW } });
    expect(JSON.parse(w.body).error).toMatch(/already been used\. Ask for a new temporary password/);
    // Signing out would strand setup here: it is refused, and the login carries on.
    expect((await call('/api/logout', { sid, csrf, body: {} })).statusCode).toBe(403);
    expect((await call('/api/me', { sid })).statusCode).toBe(200);
  });

  it('step 2: the own password (12+), the temporary one deleted at that moment, the login carries on', async () => {
    expect((await call('/api/setup/password', { sid, body: { next: OWN_PW } })).statusCode).toBe(403); // no CSRF
    expect((await call('/api/setup/password', { sid: t.cookie.slice(7), csrf: t.csrf, body: { next: OWN_PW } })).statusCode).toBe(403); // not the Welcome login
    expect((await call('/api/setup/password', { sid, csrf, body: { next: 'short' } })).statusCode).toBe(400);
    const r = await call('/api/setup/password', { sid, csrf, body: { next: OWN_PW } });
    expect(r.statusCode).toBe(200);
    const s = readSetup();
    expect(s).toMatchObject({ stage: 'claude', sessionId: sid });
    expect(s).not.toHaveProperty('hash');
    expect(s).not.toHaveProperty('user');
    expect((await call('/api/me', { sid })).statusCode).toBe(200);
    expect(t.ctx.auth.getSession(t.cookie.slice(7))).toBeNull(); // every other login ended
    expect((await call('/api/setup/welcome', { body: { user: TEMP_USER, password: TEMP_PW } })).statusCode).toBe(403);
  });

  it('a lost Welcome login after the password step: the own password signs in again and becomes the setup login', async () => {
    expect((await call('/api/login', { body: { password: 'not' + '-my-password' } })).statusCode).toBe(401);
    const r = await call('/api/login', { body: { password: OWN_PW } });
    expect(r.statusCode).toBe(200);
    const sid2 = sidOf(r)!;
    expect(sid2).toBeTruthy();
    expect(readSetup()).toMatchObject({ stage: 'claude', sessionId: sid2 });
    // The lost one is ended; the new one carries on with setup, and only with setup.
    expect((await call('/api/me', { sid })).statusCode).toBe(401);
    expect((await call('/api/me', { sid: sid2 })).statusCode).toBe(200);
    expect((await call('/api/sessions', { sid: sid2 })).statusCode).toBe(403);
    expect(JSON.parse((await call('/api/setup/welcome', { body: { user: TEMP_USER, password: TEMP_PW } })).body).error).toMatch(/Sign in with the password you picked/);
    sid = sid2; csrf = JSON.parse(r.body).csrf;
  });

  it('step 3: Sign in to Claude opens at this step only; claude-done moves on', async () => {
    const st = await call('/api/claude-login/status', { sid });
    expect(st.statusCode).toBe(200);
    expect(JSON.parse(st.body)).toEqual({ running: false, signedIn: false });
    // School sign-in path: its Console choice is refused here, where no feature is loaded (fails closed), and a
    // mode outside the fixed list is refused; neither starts anything. Without the CSRF token, still the old refusal.
    const noCsrf = await call('/api/claude-login/start', { sid, body: { mode: 'console' } });
    expect(noCsrf.statusCode).toBe(403);
    expect(JSON.parse(noCsrf.body).error).not.toMatch(/School sign-in/); // refused by the CSRF check, before the route
    expect((await call('/api/claude-login/start', { sid, csrf, body: { mode: 'console' } })).statusCode).toBe(403);
    expect((await call('/api/claude-login/start', { sid, csrf, body: { mode: '--sso' } })).statusCode).toBe(400);
    expect(JSON.parse((await call('/api/claude-login/status', { sid })).body)).toEqual({ running: false, signedIn: false });
    const start = await call('/api/claude-login/start', { sid, csrf, body: {} });
    expect(JSON.parse(start.body).url).toMatch(/^https:\/\/claude\.com\//);
    const code = await call('/api/claude-login/code', { sid, csrf, body: { code: GOOD_CODE } });
    expect(JSON.parse(code.body)).toEqual({ ok: true });
    expect(JSON.parse((await call('/api/claude-login/status', { sid })).body)).toEqual({ running: false, signedIn: true, email: 'sam@example.com', plan: 'max' });
    expect((await call('/api/setup/claude-done', { sid, csrf, body: { skipped: false } })).statusCode).toBe(200);
    expect(readSetup()).toMatchObject({ stage: 'name' });
    expect((await call('/api/claude-login/status', { sid })).statusCode).toBe(403);
  });

  it('step 4: the first name writes owner.json and the starter CLAUDE.md; setup.json is gone for good', async () => {
    const before = process.env.HOME;
    process.env.HOME = testHome;
    try {
      for (const bad of ['', '   ', 'x'.repeat(41), '<script>', 'Bob1', '../etc']) expect((await call('/api/setup/name', { sid, csrf, body: { name: bad } })).statusCode, bad).toBe(400);
      const r = await call('/api/setup/name', { sid, csrf, body: { name: '  Sam  ' } });
      expect(r.statusCode).toBe(200);
      expect(JSON.parse(r.body)).toEqual({ ok: true, owner: 'Sam' });
    } finally { process.env.HOME = before; }
    expect(JSON.parse(fs.readFileSync(path.join(ownDataDir, 'owner.json'), 'utf8'))).toEqual({ name: 'Sam' });
    expect(fs.statSync(path.join(ownDataDir, 'owner.json')).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(path.join(testHome, '.claude', 'CLAUDE.md'), 'utf8')).toBe(STARTER_CLAUDE_MD);
    expect(fs.existsSync(setupFile())).toBe(false);
    const e = JSON.parse((await call('/api/edition')).body);
    expect(e).toMatchObject({ edition: 'clean', owner: 'Sam', setup: null });
    // Setup's routes are gone; CodeWorks opens for this login.
    expect((await call('/api/setup/name', { sid, csrf, body: { name: 'Other' } })).statusCode).toBe(409);
    expect((await call('/api/sessions', { sid })).statusCode).not.toBe(403);
    expect((await call('/api/setup/welcome', { body: { user: TEMP_USER, password: TEMP_PW } })).statusCode).toBe(403);
  });

  it('afterwards: the password sign-in, with the pass, counted per Cf-Connecting-Ip, no device stamp needed', async () => {
    const wrong = await call('/api/login', { body: { password: 'nope' }, headers: { 'cf-connecting-ip': '203.0.113.7' } });
    expect(wrong.statusCode).toBe(401);
    for (let i = 0; i < 4; i++) await call('/api/login', { body: { password: 'nope' }, headers: { 'cf-connecting-ip': '203.0.113.7' } });
    expect((await call('/api/login', { body: { password: OWN_PW }, headers: { 'cf-connecting-ip': '203.0.113.7' } })).statusCode).toBe(429);
    const ok = await call('/api/login', { body: { password: OWN_PW }, headers: { 'cf-connecting-ip': '198.51.100.2' } });
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ ok: true, user: 'owner' });
    const c = ([] as string[]).concat(ok.headers['set-cookie'] as string[]).find((x) => x.startsWith('__Host-cw_sid='))!;
    expect(c).toMatch(/Max-Age=86400/); expect(c).toMatch(/HttpOnly/); expect(c).toMatch(/Secure/); expect(c).toMatch(/SameSite=Strict/);
    // Without the pass, even the right password never reaches the check.
    expect((await call('/api/login', { pass: null, body: { password: OWN_PW } })).statusCode).toBe(401);
    // A WebSocket with the pass, the login and the right origin opens.
    const s2 = sidOf(ok)!;
    expect(await upgrade('/ws', { Origin: `https://${APP_HOST}`, Host: APP_HOST, Cookie: `__Host-cw_sid=${s2}`, 'cf-access-jwt-assertion': PASS })).toBe(101);
    expect(await upgrade('/ws', { Origin: 'https://evil.example', Host: APP_HOST, Cookie: `__Host-cw_sid=${s2}`, 'cf-access-jwt-assertion': PASS })).toBe(403);
  });

  it('a new temporary password starts setup again and ends every login', async () => {
    const live = t.ctx.auth.createSession();
    await newTemp(TEMP_USER, 'another-temp-pass-1');
    expect((await call('/api/sessions', { sid: live.id })).statusCode).toBe(403);
    expect(JSON.parse((await call('/api/edition')).body).setup).toEqual({ stage: 'welcome' });
  });
});

describe('pages on other addresses of the same domain (a previewed site, another client server)', () => {
  // What such a page can send with the owner's own pass and cookies: blind no-cors POSTs, which carry text/plain (or a
  // form) and say Sec-Fetch-Site: same-site. None of it may count toward a lockout or a temporary-password try.
  const blind = (url: string, h: Record<string, string>, ip = '203.0.113.50') => app.inject({
    method: 'POST', url, payload: 'password=x&user=x', cookies: {},
    headers: { 'cf-access-jwt-assertion': PASS, 'cf-connecting-ip': ip, ...h },
  });
  let sid = '';
  let csrf = '';

  it('5 blind tries at the Welcome page never touch the temporary password (refused before they are counted)', async () => {
    await newTemp(TEMP_USER, TEMP_PW);
    for (let i = 0; i < 5; i++) {
      expect((await blind('/api/setup/welcome', { 'content-type': 'text/plain;charset=UTF-8', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' })).statusCode).toBe(403);
      expect((await blind('/api/setup/welcome', { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' })).statusCode).toBe(403);
      // A browser that sends no Sec-Fetch-Site still can't send JSON from another page without a CORS check: refused too.
      expect((await blind('/api/setup/welcome', { 'content-type': 'text/plain' })).statusCode).toBe(415);
    }
    // JSON from a same-site page (it would need CORS, but even so): refused.
    expect((await call('/api/setup/welcome', { body: { user: TEMP_USER, password: 'x' }, headers: { 'sec-fetch-site': 'same-site' } })).statusCode).toBe(403);
    expect(readSetup()).toMatchObject({ stage: 'welcome', failures: 0 });
    expect(JSON.parse((await call('/api/edition')).body).setup).toEqual({ stage: 'welcome' });
    // The owner's own page still gets in.
    const r = await call('/api/setup/welcome', { body: { user: TEMP_USER, password: TEMP_PW }, headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' } });
    expect(r.statusCode).toBe(200);
    sid = sidOf(r)!; csrf = JSON.parse(r.body).csrf;
  });

  it('finishing setup again (the owner\'s own page)', async () => {
    const before = process.env.HOME;
    process.env.HOME = testHome;
    try {
      expect((await call('/api/setup/password', { sid, csrf, body: { next: OWN_PW } })).statusCode).toBe(200);
      expect((await call('/api/setup/claude-done', { sid, csrf, body: { skipped: true } })).statusCode).toBe(200);
      expect((await call('/api/setup/name', { sid, csrf, body: { name: 'Sam' } })).statusCode).toBe(200);
    } finally { process.env.HOME = before; }
    expect(readSetup()).toBeNull();
  });

  it('20 blind sign-in tries never lock the owner out', async () => {
    for (let i = 0; i < 20; i++) {
      const ip = `203.0.113.${60 + i}`;
      expect((await blind('/api/login', { 'content-type': 'text/plain;charset=UTF-8', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' }, ip)).statusCode).toBe(403);
      expect((await blind('/api/login', { 'content-type': 'multipart/form-data; boundary=x', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' }, ip)).statusCode).toBe(403);
      expect((await blind('/api/login', { 'content-type': 'text/plain' }, ip)).statusCode).toBe(415);
    }
    expect(t.ctx.auth.lockedForAll()).toBe(false);
    // Every other /api route refuses such pages too, GETs included.
    for (const url of ['/api/edition', '/api/me', '/api/sessions']) expect((await call(url, { sid, headers: { 'sec-fetch-site': 'same-site' } })).statusCode, url).toBe(403);
    const ok = await call('/api/login', { body: { password: OWN_PW }, headers: { 'cf-connecting-ip': '203.0.113.60', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' } });
    expect(ok.statusCode).toBe(200);
    sid = sidOf(ok)!; csrf = JSON.parse(ok.body).csrf;
  });

  it('a sign-out clears the __Host- cookie with Secure (a browser ignores the clear otherwise)', async () => {
    const s = t.ctx.auth.createSession();
    const r = await call('/api/logout', { sid: s.id, csrf: s.csrf, body: {} });
    expect(r.statusCode).toBe(200);
    const c = ([] as string[]).concat(r.headers['set-cookie'] as string[]).find((x) => x.startsWith('__Host-cw_sid='))!;
    expect(c).toMatch(/Secure/); expect(c).toMatch(/Path=\//); expect(c).not.toMatch(/Domain=/i);
  });

  it('the Android live connections (Logcat, the live screen) are not there on a clean server', async () => {
    const h = { Origin: `https://${APP_HOST}`, Host: APP_HOST, Cookie: `__Host-cw_sid=${sid}`, 'cf-access-jwt-assertion': PASS };
    expect(await upgrade('/ws/logcat?serial=emulator-5554', h)).toBe(404);
    expect(await upgrade('/ws/mirror?serial=emulator-5554', h)).toBe(404);
    expect(await upgrade('/ws', h)).toBe(101);
  });

  it('a new temporary password from the command line closes open connections within seconds, not 30', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: `https://${APP_HOST}`, Host: APP_HOST, Cookie: `__Host-cw_sid=${sid}`, 'cf-access-jwt-assertion': PASS } });
    await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    const out: string[] = [];
    const code = await runSetupCli(['new-temp', '--user', TEMP_USER], async () => 'yet-another-temp-pass\n', (x) => out.push(x), path.join(t.dir, 'test.db'));
    expect(code, out.join('\n')).toBe(0);
    const at = Date.now();
    expect(await Promise.race([closed, new Promise<number>((r) => setTimeout(() => r(-1), 3000))])).toBe(4401);
    expect(Date.now() - at).toBeLessThan(3000);
    expect((await call('/api/me', { sid })).statusCode).toBe(401);
  });
});

describe('the home edition is unchanged', () => {
  it('/api/edition at home; setup routes do not exist there', async () => {
    const back = setEditionForTests('home');
    try {
      // Not public at home (the web app there never asks it): no login, no answer; signed in, the home edition's.
      expect((await app.inject({ method: 'GET', url: '/api/edition' })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/api/setup/welcome', payload: { user: TEMP_USER, password: TEMP_PW } })).statusCode).toBe(401);
      const s = t.ctx.auth.createSession();
      const e = JSON.parse((await app.inject({ method: 'GET', url: '/api/edition', cookies: { cw_sid: s.id } })).body);
      expect(e).toEqual({ edition: 'home', owner: owner(), version: expect.any(String), setup: null, previewOrigin: null });
      const r = await app.inject({ method: 'POST', url: '/api/setup/welcome', payload: {}, cookies: { cw_sid: s.id }, headers: { 'x-csrf-token': s.csrf } });
      expect(r.statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/api/claude-login/status', cookies: { cw_sid: s.id } })).statusCode).toBe(404);
      // No pass needed at home, and the setup lock doesn't apply.
      expect((await app.inject({ method: 'GET', url: '/api/me', cookies: { cw_sid: s.id } })).statusCode).toBe(200);
    } finally { back(); }
  });
});
