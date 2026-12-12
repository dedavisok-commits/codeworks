import { ownDataDir, removeOwnDataDir } from './ownDataDir.js';
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { AccessVerifier, KEYS_MAX_AGE_MS, checkPass, parseAccessConfig, setAccessDepsForTests, testCertsFile } from '../src/lib/cfAccess.js';
import { ACCESS_JSON, APP_AUD, EMAIL, PREVIEW_AUD, TEAM, fakeFetch, jwks, keyPair, pass, writeAccess } from './accessKeys.js';

// Cloudflare Access's pass on a clean server: only a pass Cloudflare signed for this server's own
// application and the one email allowed gets in. Every check is made against keys made here; nothing reaches Cloudflare.
afterAll(() => removeOwnDataDir());

const k1 = keyPair('k1');
const k2 = keyPair('k2');
const want = { aud: APP_AUD, email: EMAIL };

function verifier(keys: () => unknown, now = () => Date.now()) {
  const f = fakeFetch(keys);
  return { v: new AccessVerifier(TEAM, { fetch: f.fn, now }), f };
}

describe('a pass', () => {
  it('a good pass is accepted, its email whatever its case', async () => {
    const { v, f } = verifier(() => jwks(k1));
    expect(await v.verify(pass(k1), want)).toEqual({ ok: true, email: EMAIL });
    expect(await v.verify(pass(k1, { email: 'Client@Example.COM' }), want)).toMatchObject({ ok: true });
    expect(f.calls).toEqual([`https://${TEAM}/cdn-cgi/access/certs`]); // fetched once, then kept
    expect(await v.verify(pass(k1, { aud: APP_AUD }), want)).toMatchObject({ ok: true }); // aud as a plain string
  });
  it('alg none, HS256 or anything but RS256 is refused, even with a good signature part', async () => {
    const { v } = verifier(() => jwks(k1));
    const good = pass(k1);
    const [, c, s] = good.split('.');
    for (const alg of ['none', 'HS256', 'RS512', 'PS256']) {
      const h = Buffer.from(JSON.stringify({ alg, kid: 'k1' })).toString('base64url');
      expect(await v.verify(`${h}.${c}.${s}`, want), alg).toEqual({ ok: false, reason: 'wrong algorithm' });
    }
    const hNone = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    expect((await v.verify(`${hNone}.${c}.`, want)).ok).toBe(false);
  });
  it('a changed claim breaks the signature', async () => {
    const { v } = verifier(() => jwks(k1));
    const [h, , s] = pass(k1).split('.');
    const forged = Buffer.from(JSON.stringify({ aud: [APP_AUD], email: 'someone@else.com', exp: Date.now() / 1000 + 3600, iss: `https://${TEAM}` })).toString('base64url');
    expect(await v.verify(`${h}.${forged}.${s}`, want)).toEqual({ ok: false, reason: 'bad signature' });
  });
  it('another application, email, issuer or a missing exp is refused', async () => {
    const { v } = verifier(() => jwks(k1));
    expect(await v.verify(pass(k1, { aud: [PREVIEW_AUD] }), want)).toEqual({ ok: false, reason: 'wrong application' });
    expect(await v.verify(pass(k1), { aud: PREVIEW_AUD, email: EMAIL })).toEqual({ ok: false, reason: 'wrong application' });
    expect(await v.verify(pass(k1, { email: 'someone@else.com' }), want)).toEqual({ ok: false, reason: 'wrong email' });
    expect(await v.verify(pass(k1, { email: undefined }), want)).toEqual({ ok: false, reason: 'wrong email' });
    expect(await v.verify(pass(k1, { iss: 'https://other.cloudflareaccess.com' }), want)).toEqual({ ok: false, reason: 'wrong issuer' });
    expect(await v.verify(pass(k1, { exp: undefined }), want)).toEqual({ ok: false, reason: 'expired' });
  });
  it('expired, or not valid yet, beyond 60 s of clock difference', async () => {
    const { v } = verifier(() => jwks(k1));
    const now = Math.floor(Date.now() / 1000);
    expect(await v.verify(pass(k1, { exp: now - 61 }), want)).toEqual({ ok: false, reason: 'expired' });
    expect((await v.verify(pass(k1, { exp: now - 30 }), want)).ok).toBe(true);
    expect(await v.verify(pass(k1, { nbf: now + 120 }), want)).toEqual({ ok: false, reason: 'not yet valid' });
    expect((await v.verify(pass(k1, { nbf: now + 30 }), want)).ok).toBe(true);
  });
  it('junk is refused without a fetch', async () => {
    const { v, f } = verifier(() => jwks(k1));
    for (const bad of [undefined, '', 'abc', 'a.b', 'a.b.c.d', '!!.??.**', 'x'.repeat(9000)]) expect((await v.verify(bad, want)).ok, String(bad).slice(0, 20)).toBe(false);
    expect(f.calls).toHaveLength(0);
  });
});

describe('the keys', () => {
  it('a pass with a new key id fetches the keys again, at most once a minute', async () => {
    let now = Date.now();
    let served = jwks(k1);
    const { v, f } = verifier(() => served, () => now);
    expect((await v.verify(pass(k1), want)).ok).toBe(true);
    expect(f.calls).toHaveLength(1);
    // Cloudflare rotated its keys, but less than a minute ago we fetched: no new fetch, refused.
    served = jwks(k1, k2);
    expect(await v.verify(pass(k2), want)).toEqual({ ok: false, reason: 'unknown key' });
    expect(f.calls).toHaveLength(1);
    now += 61_000;
    expect((await v.verify(pass(k2), want)).ok).toBe(true);
    expect(f.calls).toHaveLength(2);
    // An unknown key id again within the minute: no fetch.
    const k3 = keyPair('k3');
    expect((await v.verify(pass(k3), want)).ok).toBe(false);
    expect(f.calls).toHaveLength(2);
  });
  it('a key seen is kept an hour, then fetched again', async () => {
    let now = Date.now();
    const { v, f } = verifier(() => jwks(k1), () => now);
    await v.verify(pass(k1), want);
    now += 30 * 60_000;
    await v.verify(pass(k1, {}, {}, Math.floor(now / 1000)), want);
    expect(f.calls).toHaveLength(1);
    now += 31 * 60_000;
    expect((await v.verify(pass(k1, {}, {}, Math.floor(now / 1000)), want)).ok).toBe(true);
    expect(f.calls).toHaveLength(2);
  });
  it('when a fetch fails the keys already held keep working', async () => {
    let now = Date.now();
    const { v, f } = verifier(() => jwks(k1), () => now);
    expect((await v.verify(pass(k1), want)).ok).toBe(true);
    f.state.fail = true;
    now += 2 * 60 * 60_000; // keys stale: a fetch is tried, fails
    expect((await v.verify(pass(k1, {}, {}, Math.floor(now / 1000)), want)).ok).toBe(true);
    expect(f.calls).toHaveLength(2);
  });
  it('with no keys at all, every pass is refused', async () => {
    const { v, f } = verifier(() => jwks(k1));
    f.state.fail = true;
    expect(await v.verify(pass(k1), want)).toEqual({ ok: false, reason: 'unknown key' });
    const bad = verifier(() => ({ keys: [{ kty: 'EC', kid: 'k1' }] })).v; // nothing usable served
    expect((await bad.verify(pass(k1), want)).ok).toBe(false);
  });
});

describe('access.json', () => {
  it('a good file is read', () => {
    const r = parseAccessConfig(JSON.stringify(ACCESS_JSON));
    expect(r).toEqual({ config: ACCESS_JSON });
  });
  it('anything off is refused', () => {
    const bad: unknown[] = [
      'not json', '[]', '{}',
      { ...ACCESS_JSON, teamDomain: 'evil.com' },
      { ...ACCESS_JSON, teamDomain: 'cloudflareaccess.com' },
      { ...ACCESS_JSON, teamDomain: 'x.cloudflareaccess.com.evil.com' },
      { ...ACCESS_JSON, email: 'nope' },
      { ...ACCESS_JSON, app: { hostname: 'https://owner.example.test', aud: APP_AUD } },
      { ...ACCESS_JSON, app: { hostname: 'owner.example.test/x', aud: APP_AUD } },
      { ...ACCESS_JSON, app: { hostname: 'owner.example.test', aud: 'short' } },
      { ...ACCESS_JSON, preview: { hostname: 'owner.example.test', aud: PREVIEW_AUD } },
      { ...ACCESS_JSON, preview: undefined },
    ];
    for (const b of bad) expect('error' in parseAccessConfig(typeof b === 'string' ? b : JSON.stringify(b)), JSON.stringify(b)).toBe(true);
  });
  it('one AUD tag for both addresses is refused (a preview pass would open CodeWorks itself)', () => {
    const r = parseAccessConfig(JSON.stringify({ ...ACCESS_JSON, preview: { ...ACCESS_JSON.preview, aud: APP_AUD } }));
    expect(r).toEqual({ error: 'app and preview must have different AUD tags' });
  });
  it('checkPass: missing or bad file refuses every visit with 503; no pass 401; a bad pass 403; a good pass ok', async () => {
    const f = fakeFetch(() => jwks(k1));
    setAccessDepsForTests({ fetch: f.fn });
    fs.rmSync(path.join(ownDataDir, 'access.json'), { force: true });
    expect(await checkPass(ownDataDir, pass(k1), 'app')).toMatchObject({ ok: false, code: 503 });
    writeAccess(ownDataDir, '{"teamDomain":"evil.com"}');
    expect(await checkPass(ownDataDir, pass(k1), 'app')).toMatchObject({ ok: false, code: 503 });
    writeAccess(ownDataDir);
    expect(await checkPass(ownDataDir, undefined, 'app')).toMatchObject({ ok: false, code: 401 });
    expect(await checkPass(ownDataDir, pass(k1, { aud: [PREVIEW_AUD] }), 'app')).toMatchObject({ ok: false, code: 403 });
    expect(await checkPass(ownDataDir, pass(k1), 'app')).toMatchObject({ ok: true, email: EMAIL });
    expect(await checkPass(ownDataDir, pass(k1, { aud: [PREVIEW_AUD] }), 'preview')).toMatchObject({ ok: true });
    expect(await checkPass(ownDataDir, pass(k1), 'preview')).toMatchObject({ ok: false, code: 403 });
  });
  it('CODEWORKS_ACCESS_CERTS_FILE supplies the keys for a test copy, and passes are still checked', async () => {
    const certs = path.join(ownDataDir, 'certs.json');
    fs.writeFileSync(certs, JSON.stringify(jwks(k2)));
    process.env.CODEWORKS_ACCESS_CERTS_FILE = certs;
    process.env.CODEWORKS_ACCESS_TEST_KEYS = '1';
    const f = fakeFetch(() => jwks(k1));
    setAccessDepsForTests({ fetch: f.fn });
    try {
      writeAccess(ownDataDir);
      expect(await checkPass(ownDataDir, pass(k2), 'app')).toMatchObject({ ok: true });
      expect(await checkPass(ownDataDir, pass(k1), 'app')).toMatchObject({ ok: false, code: 403 });
      expect(await checkPass(ownDataDir, pass(k2, { email: 'x@y.com' }), 'app')).toMatchObject({ ok: false, code: 403 });
      expect(f.calls).toHaveLength(0);
    } finally { delete process.env.CODEWORKS_ACCESS_CERTS_FILE; delete process.env.CODEWORKS_ACCESS_TEST_KEYS; setAccessDepsForTests({}); }
  });
});

describe('keys that can no longer be renewed, and the test-copy key file', () => {
  it('keeps using held keys while Cloudflare can\'t be reached, but not past a day: then every pass is refused', async () => {
    let clock = Date.now();
    const { v, f } = verifier(() => jwks(k1), () => clock);
    expect(await v.verify(pass(k1, {}, {}, Math.floor(clock / 1000)), want)).toMatchObject({ ok: true });
    f.state.fail = true;
    clock += 2 * 3600_000; // keys over an hour old: a renewal is tried and fails, the held ones still count
    expect(await v.verify(pass(k1, {}, {}, Math.floor(clock / 1000)), want)).toMatchObject({ ok: true });
    clock += KEYS_MAX_AGE_MS;
    expect(await v.verify(pass(k1, {}, {}, Math.floor(clock / 1000)), want)).toMatchObject({ ok: false });
    f.state.fail = false;
    clock += 61_000; // Cloudflare back: fresh keys, accepted again
    expect(await v.verify(pass(k1, {}, {}, Math.floor(clock / 1000)), want)).toMatchObject({ ok: true });
  });

  it('CODEWORKS_ACCESS_CERTS_FILE counts only with CODEWORKS_ACCESS_TEST_KEYS=1 and a data folder of its own', () => {
    expect(testCertsFile({ CODEWORKS_ACCESS_CERTS_FILE: '/x' })).toBeUndefined();
    expect(testCertsFile({ CODEWORKS_ACCESS_CERTS_FILE: '/x', CODEWORKS_ACCESS_TEST_KEYS: '1' })).toBeUndefined();
    expect(testCertsFile({ CODEWORKS_ACCESS_CERTS_FILE: '/x', CODEWORKS_DATA_DIR: '/d' })).toBeUndefined();
    expect(testCertsFile({ CODEWORKS_ACCESS_CERTS_FILE: '/x', CODEWORKS_ACCESS_TEST_KEYS: '1', CODEWORKS_DATA_DIR: '/d' })).toBe('/x');
  });
});
