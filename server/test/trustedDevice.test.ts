import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, isSignInDevice } from '../src/app.js';
import { PROXY_SECRET } from '../src/config.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The Apache stamp: it marks a request from one of the trusted devices, which may then try the
// password at POST /api/login. It never makes a session by itself any more (the 2026-10-10 password-free devices are gone).
let t: TestCtx;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { t = makeCtx(['/srv/www']); app = await buildApp(t.ctx); });
afterAll(async () => { await app.close(); await t.cleanup(); });

/** A request Apache relayed from a laptop, stamped as a sign-in device, with no login cookie. */
const stamped = (method: 'GET' | 'POST', url: string) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '100.64.0.11', 'x-cw-device': PROXY_SECRET } });

describe('the stamp never skips the password', () => {
  it('a stamped request without a session gets 401 and no cookie', async () => {
    const r = await stamped('GET', '/api/me');
    expect(r.statusCode).toBe(401);
    expect(JSON.parse(r.body)).toEqual({ error: 'Not logged in' });
    expect(r.headers['set-cookie']).toBeUndefined();
  });
  it('nor on any other API route', async () => {
    for (const [method, url] of [['GET', '/api/sessions'], ['POST', '/api/logout'], ['POST', '/api/password']] as const) {
      const r = await stamped(method, url);
      expect(r.statusCode, `${method} ${url}`).toBe(401);
      expect(r.headers['set-cookie'], `${method} ${url}`).toBeUndefined();
    }
  });
});

describe('isSignInDevice', () => {
  const req = (stamp: string | undefined, remoteAddress: string) =>
    ({ headers: stamp === undefined ? {} : { 'x-cw-device': stamp }, socket: { remoteAddress } }) as unknown as Parameters<typeof isSignInDevice>[0];
  it('is true only for the exact stamp on a request Apache relayed (a local socket)', () => {
    expect(isSignInDevice(req(PROXY_SECRET, '127.0.0.1'))).toBe(true);
    expect(isSignInDevice(req(PROXY_SECRET, '::1'))).toBe(true);
    expect(isSignInDevice(req(PROXY_SECRET, '::ffff:127.0.0.1'))).toBe(true);
  });
  it('is false without the stamp, with a wrong one, or from anywhere but the local socket', () => {
    expect(isSignInDevice(req(undefined, '127.0.0.1'))).toBe(false);
    expect(isSignInDevice(req('', '127.0.0.1'))).toBe(false);
    expect(isSignInDevice(req('guess', '127.0.0.1'))).toBe(false);
    expect(isSignInDevice(req(`${PROXY_SECRET}x`, '127.0.0.1'))).toBe(false);
    expect(isSignInDevice(req(PROXY_SECRET, '192.168.200.102'))).toBe(false);
    expect(isSignInDevice(req(PROXY_SECRET, '100.64.0.11'))).toBe(false);
  });
});
