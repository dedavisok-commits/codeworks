import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import argon2 from 'argon2';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../src/app.js';
import { attachWebSockets } from '../src/ws.js';
import { Auth } from '../src/lib/auth.js';
import { openDb } from '../src/lib/db.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Regression tests for the security review's findings H1 (encoded-path auth bypass), H2 (upgrade crash), M1 (lockout), M5 (the
// cap for all addresses together).
let t: TestCtx;
let app: Awaited<ReturnType<typeof buildApp>>;
let port = 0;

beforeAll(async () => {
  t = makeCtx(['/srv/www']);
  app = await buildApp(t.ctx);
  attachWebSockets(app, t.ctx);
  await app.listen({ host: '127.0.0.1', port: 0 });
  port = (app.server.address() as AddressInfo).port;
});
afterAll(async () => { await app.close(); await t.cleanup(); });

describe('auth gate cannot be bypassed with encoded paths', () => {
  for (const p of ['/%61pi/sessions', '/api/%73essions', '/%2561pi/sessions', '/api//sessions', '/%61pi/me']) {
    it(`GET ${p} without a cookie is refused`, async () => {
      const r = await app.inject({ method: 'GET', url: p });
      // Refused, or (for paths that match no route at all) the SPA's HTML shell: never API data.
      if (r.statusCode === 200) expect(r.body.toLowerCase()).toContain('<!doctype html>');
      else expect([400, 401, 404]).toContain(r.statusCode);
      expect(r.body).not.toContain('"sessions"');
      expect(r.body).not.toContain('csrf');
    });
  }
  it('POST /%61pi/logout without CSRF is refused', async () => {
    const r = await app.inject({ method: 'POST', url: '/%61pi/logout', headers: { cookie: t.cookie } });
    expect(r.statusCode).toBe(403);
  });
  it('a public route reached through an encoding is still gated', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/%6cogin', payload: { password: 'x' } });
    expect([401, 403, 404, 429]).toContain(r.statusCode);
  });
});

describe('malformed WebSocket upgrades never crash the process', () => {
  const upgrade = (path: string, cookie: string) => new Promise<number>((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'x3JJHMbDL1EzLkh9GBhXDQ==', Cookie: cookie, Origin: 'http://evil' } });
    req.on('response', (r) => { resolve(r.statusCode ?? 0); r.resume(); });
    req.on('upgrade', () => resolve(101));
    req.on('error', () => resolve(-1));
    req.end();
  });
  it('bad cookie encodings and odd paths get an HTTP error and the server keeps serving', async () => {
    for (const [p, c] of [['/ws', 'a=100%'], ['/ws', 'cw_sid=%E0%A4%A'], ['//[', 'x=1'], ['/ws/term?id=%', 'cw_sid=%']]) {
      const code = await upgrade(p, c);
      expect(code).not.toBe(101);
    }
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
  });
});

describe('login lockout is per IP, and parallel guesses are capped', () => {
  it('a burst of 20 parallel wrong guesses from one IP verifies at most 5', async () => {
    const auth = new Auth(openDb(':memory:'));
    await auth.ensurePassword();
    const results = await Promise.all(Array.from({ length: 20 }, () => auth.verify('10.0.0.9', 'wrong')));
    expect(results.every((r) => r === false)).toBe(true);
    expect(auth.isLocked('10.0.0.9')).toBe(true);
    expect(auth.isLocked('10.0.0.10')).toBe(false); // another client is not locked out
  });
});

describe('failed sign-ins from all addresses together are capped too', () => {
  // Node trusts X-Forwarded-For from 127.0.0.1, so a program holding Apache's stamp could give each guess a new address.
  afterEach(() => { vi.restoreAllMocks(); });
  const fresh = async () => { const auth = new Auth(openDb(':memory:')); await auth.ensurePassword(); return auth; };

  it('a guesser giving every try a new address gets 20 checks in 15 min, each counted before argon2', async () => {
    const auth = await fresh();
    const check = vi.spyOn(argon2, 'verify').mockResolvedValue(false);
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => auth.verify(`10.2.0.${i}`, 'wrong')));
    expect(results.every((r) => r === false)).toBe(true);
    expect(check).toHaveBeenCalledTimes(20); // the other 20 were refused before the slow check
    expect(auth.lockedForAll()).toBe(true);
    expect(auth.isLocked('100.64.0.11')).toBe(true); // every address, one that never failed included
  });
  it("the owner's typos never reach it: each device stops itself at 5, and three locked devices leave the rest open", async () => {
    const auth = await fresh();
    vi.spyOn(argon2, 'verify').mockResolvedValue(false);
    for (const ip of ['192.168.200.103', '100.64.0.11', '100.64.0.12']) for (let i = 0; i < 6; i++) await auth.verify(ip, 'typo');
    expect(auth.isLocked('192.168.200.103')).toBe(true); // that device, as before (M1)
    expect(auth.lockedForAll()).toBe(false); // 15: each device's 6th try was refused, not counted
    expect(auth.isLocked('100.64.0.14')).toBe(false); // the tablet may still try
  });
  it('the lock for everyone ends when the oldest failure it counted is 15 minutes old', async () => {
    const auth = await fresh();
    vi.spyOn(argon2, 'verify').mockResolvedValue(false);
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) await auth.verify(`10.3.0.${i}`, 'wrong', t0 + i * 1000);
    expect(auth.isLocked('10.3.1.1', t0 + 15 * 60_000 - 1)).toBe(true);
    expect(auth.isLocked('10.3.1.1', t0 + 15 * 60_000)).toBe(false); // 19 left
  });
  it("a successful sign-in takes only its own try out of the count: a guesser's failures stay", async () => {
    const auth = await fresh();
    const check = vi.spyOn(argon2, 'verify').mockResolvedValue(false);
    for (let i = 0; i < 19; i++) await auth.verify(`10.4.0.${i}`, 'wrong');
    check.mockResolvedValueOnce(true);
    expect(await auth.verify('100.64.0.15', 'stubbed-right')).toBe(true);
    expect(auth.lockedForAll()).toBe(false); // 19: a sign-in is not a failure
    await auth.verify('10.4.1.0', 'wrong');
    expect(auth.lockedForAll()).toBe(true); // and it didn't wipe the guesser's 19
  });
  it("Settings' password change (forAll: false) neither waits for the cap nor adds to it; its own address's 5 still hold", async () => {
    const auth = await fresh();
    const check = vi.spyOn(argon2, 'verify').mockResolvedValue(false);
    for (let i = 0; i < 19; i++) await auth.verify(`10.6.0.${i}`, 'wrong');
    for (let i = 0; i < 6; i++) await auth.verify('100.64.0.12', 'typo', Date.now(), { forAll: false });
    expect(check).toHaveBeenCalledTimes(24); // the 6th change was refused by that address's own 5
    expect(auth.isLocked('100.64.0.12', Date.now(), { forAll: false })).toBe(true);
    expect(auth.lockedForAll()).toBe(false); // still 19: the changes didn't count
    await auth.verify('10.6.1.0', 'wrong');
    expect(auth.lockedForAll()).toBe(true);
    check.mockResolvedValueOnce(true);
    expect(await auth.verify('100.64.0.15', 'stubbed-right', Date.now(), { forAll: false })).toBe(true); // not held by it
    expect(auth.isLocked('100.64.0.15')).toBe(true); // while a sign-in from there still is
    expect(auth.lockedForAll()).toBe(true); // and the change took nothing out of the count
  });
});
