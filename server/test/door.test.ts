import { ownDataDir, removeOwnDataDir } from './ownDataDir.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import { buildApp, clientIp } from '../src/app.js';
import { HOOK_TOKEN } from '../src/config.js';
import { setEditionForTests } from '../src/profile/index.js';
import { setViaApacheForTests } from '../src/lib/viaApache.js';
import {
  checkDoor, doorAddressAllowed, doorSites, doorTestEnv, frontDoorMarker, isStandalone, parseDoor, procAddress, readDoor, setDoorForTests,
  wideListeners, LISTEN_CHECK_MS,
} from '../src/lib/door.js';
import { previewOrigin } from '../src/routes/setup.js';
import { personRefusal } from '../src/lib/personCheck.js';
import { setCallingPane } from '../src/services/callerProcess.js';
import modRoutes from '../src/routes/mod.js';
import { validatePort } from '../src/services/previewProxy.js';
import { blockedPort } from '../src/services/browserProxy.js';
import { makeCtx, type TestCtx } from './testctx.js';

// lib/door.ts: a clean server's door without the owner's Cloudflare (a private network: Tailscale or an SSH tunnel), the
// checks every visit passes, and the refusal of program-only routes to anything that came through a door.
// npx vitest run server/test/door.test.ts

const APP_STAMP = 'a'.repeat(48);
const PREVIEW_STAMP = 'b'.repeat(48);
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const TS_APP = 'https://box.tail0000.ts.net:743';
const TS_PREVIEW = 'https://box.tail0000.ts.net:744';
// The server's side of the door is 743 and 744 (below 1024: root's only); a site given without one gets its usual one.
const withPort = (v: unknown, port: number) => (v && typeof v === 'object' && !Array.isArray(v) && !('listenPort' in v) ? { listenPort: port, ...v } : v);
const doorJson = (mode: 'tailscale' | 'ssh', over: Record<string, unknown> = {}) => JSON.stringify({
  mode,
  app: { origin: mode === 'ssh' ? 'http://localhost:7443' : TS_APP, listenPort: 743, stampSha256: sha(APP_STAMP) },
  preview: { origin: mode === 'ssh' ? 'http://localhost:7444' : TS_PREVIEW, listenPort: 744, stampSha256: sha(PREVIEW_STAMP) },
  ...over,
  ...('app' in over ? { app: withPort(over.app, 743) } : {}),
  ...('preview' in over ? { preview: withPort(over.preview, 744) } : {}),
});

const scratch = fs.mkdtempSync(path.join(ownDataDir, 'door-'));
const DOOR = path.join(scratch, 'door.json');
const PROC = path.join(scratch, 'proc');
fs.mkdirSync(path.join(PROC, 'net'), { recursive: true });

/** A /proc/net/tcp table with these listeners (address in /proc's hex, port). */
const tcpTable = (rows: Array<[string, number] | [string, number, number]>) => ['  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  ...rows.map(([hex, port, uid = 0], i) => `   ${i}: ${hex}:${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 0A 00000000:00000000 00:00000000 00000000  ${String(uid).padStart(4)}        0 ${1000 + i} 1 0 100 0 0 10 0`)].join('\n') + '\n';
const LOOP4 = '0100007F';
const ANY4 = '00000000';
const TS4 = '0A01403F'; // 63.64.1.10 (little-endian): outside the tailnet range
const tailnetHex = (a: string) => Buffer.from(a.split('.').map(Number).reverse()).toString('hex').toUpperCase();
const setProc = (rows: Array<[string, number] | [string, number, number]>, rows6: Array<[string, number] | [string, number, number]> = []) => {
  fs.writeFileSync(path.join(PROC, 'net', 'tcp'), tcpTable(rows));
  fs.writeFileSync(path.join(PROC, 'net', 'tcp6'), tcpTable(rows6));
};

let restoreEdition: (() => void) | null = null;
let clock = 1_000_000;
const useDoor = (text: string | null, opts: { proc?: string } = {}) => {
  if (text === null) fs.rmSync(DOOR, { force: true }); else fs.writeFileSync(DOOR, text);
  setDoorForTests({ file: DOOR, proc: opts.proc ?? PROC, now: () => clock });
};
const req = (headers: Record<string, string | string[] | undefined>) => ({ headers, socket: { remoteAddress: '127.0.0.1', remotePort: 40000, localPort: 7600 } });

const TAILNET4 = tailnetHex('100.64.0.6');
const sshProc = () => setProc([[LOOP4, 743], [LOOP4, 744]]);
const tsProc = () => setProc([[TAILNET4, 743], [TAILNET4, 744]]);
beforeAll(() => { restoreEdition = setEditionForTests('clean'); sshProc(); });
afterEach(() => { setViaApacheForTests(null); clock += LISTEN_CHECK_MS + 1; });
afterAll(() => { setDoorForTests({}); restoreEdition?.(); removeOwnDataDir(); });

describe('door.json', () => {
  it('reads a tailscale, an ssh and a cloudflare door', () => {
    const ts = parseDoor(doorJson('tailscale'));
    expect(ts).toMatchObject({ door: { mode: 'tailscale', standalone: true, app: { origin: TS_APP, host: 'box.tail0000.ts.net:743', port: 743 }, preview: { port: 744 } } });
    // an ssh door: the browser's end of the tunnel is localhost:7443, Apache's end on the server is 743
    expect(parseDoor(doorJson('ssh'))).toMatchObject({ door: { mode: 'ssh', app: { origin: 'http://localhost:7443', host: 'localhost:7443', port: 743 }, preview: { port: 744 } } });
    expect(parseDoor('{"mode":"cloudflare"}')).toEqual({ door: { mode: 'cloudflare', standalone: true } });
  });

  it('refuses anything off, saying why, never a half-made door', () => {
    const bad: Array<[string, RegExp]> = [
      ['not json', /not valid JSON/],
      ['[]', /must be an object/],
      ['{"mode":"open"}', /mode must be/],
      ['{"mode":"cloudflare","app":{}}', /holds only "mode"/],
      [doorJson('tailscale', { extra: 1 }), /something other than/],
      [doorJson('tailscale', { preview: { origin: TS_APP, listenPort: 743, stampSha256: sha(PREVIEW_STAMP) } }), /different addresses/],
      [doorJson('tailscale', { preview: { origin: TS_PREVIEW, stampSha256: sha(APP_STAMP) } }), /different stamps/],
      [doorJson('tailscale', { app: { origin: 'http://box.tail0000.ts.net:743', stampSha256: sha(APP_STAMP) } }), /https:\/\/<the server's tailnet name>/],
      [doorJson('tailscale', { app: { origin: 'https://100.64.0.7:7443', stampSha256: sha(APP_STAMP) } }), /tailnet name/],
      [doorJson('ssh', { app: { origin: 'http://example.com:7443', stampSha256: sha(APP_STAMP) } }), /http:\/\/localhost/],
      [doorJson('ssh', { app: { origin: 'https://localhost:7443', stampSha256: sha(APP_STAMP) } }), /http:\/\/localhost/],
      [doorJson('tailscale', { app: { origin: 'https://box.tail0000.ts.net', stampSha256: sha(APP_STAMP) } }), /name its port/],
      [doorJson('tailscale', { app: { origin: 'https://box.tail0000.ts.net:743/x', stampSha256: sha(APP_STAMP) } }), /only a scheme/],
      [doorJson('tailscale', { app: { origin: 'https://Box.tail0000.ts.net:7443', stampSha256: sha(APP_STAMP) } }), /written plainly/],
      [doorJson('tailscale', { app: { origin: TS_APP, stampSha256: 'ABC' } }), /64 lower-case hex/],
      [doorJson('tailscale', { app: { origin: TS_APP, stampSha256: sha(APP_STAMP), other: 1 } }), /other than origin/],
      [doorJson('ssh', { app: { origin: 'http://localhost:7443', listenPort: 7443, stampSha256: sha(APP_STAMP) } }), /below 1024/],
      [doorJson('ssh', { app: { origin: 'http://localhost:7443', listenPort: '743', stampSha256: sha(APP_STAMP) } }), /below 1024/],
      [doorJson('tailscale', { app: { origin: TS_APP, listenPort: 745, stampSha256: sha(APP_STAMP) } }), /origin's own port/],
    ];
    for (const [text, why] of bad) {
      const r = parseDoor(text);
      expect('error' in r ? r.error : 'accepted', text).toMatch(why);
    }
  });

  it('no door.json is a rented server (cloudflare); one that is broken or not a file closes the door (503)', async () => {
    useDoor(null);
    expect(readDoor()).toEqual({ door: { mode: 'cloudflare', standalone: false } });
    expect(isStandalone()).toBe(false);
    useDoor('{ broken');
    expect('error' in readDoor()).toBe(true);
    expect(isStandalone()).toBe(true); // a broken door never opens the rented-only temporary login
    expect(await checkDoor(req({}), 'app')).toMatchObject({ ok: false, code: 503 });
    fs.rmSync(DOOR, { force: true });
    fs.mkdirSync(DOOR);
    setDoorForTests({ file: DOOR, proc: PROC });
    expect(readDoor()).toEqual({ error: 'door.json is not a plain file' });
    fs.rmSync(DOOR, { recursive: true });
  });

  it('a test copy names its door file and Apache user only with every test setting, never as installed', () => {
    const base = { CODEWORKS_DOOR_TEST: '1', CODEWORKS_DATA_DIR: '/tmp/x', CODEWORKS_DOOR_FILE: '/tmp/x/door.json', CODEWORKS_DOOR_TEST_APACHE_USER: 'someone' };
    const none = () => false;
    expect(doorTestEnv(base, none)).toEqual({ file: '/tmp/x/door.json', apacheUser: 'someone' });
    expect(doorTestEnv({ ...base, CODEWORKS_DOOR_TEST: undefined }, none)).toEqual({});
    expect(doorTestEnv({ ...base, CODEWORKS_DATA_DIR: undefined }, none)).toEqual({});
    expect(doorTestEnv({ ...base, NODE_ENV: 'production' }, none)).toEqual({});
    // a server with an installed door.json is never a test copy, whatever its environment says
    expect(doorTestEnv(base, () => true)).toEqual({});
  });
});

describe('what listens on the door\'s ports', () => {
  it('reads /proc addresses, IPv4 and IPv6', () => {
    expect(procAddress(LOOP4)).toBe('127.0.0.1');
    expect(procAddress(ANY4)).toBe('0.0.0.0');
    expect(procAddress('00000000000000000000000001000000')).toBe('0000:0000:0000:0000:0000:0000:0000:0001');
    expect(procAddress('0000000000000000FFFF00000100007F')).toBe('0000:0000:0000:0000:0000:ffff:7f00:0001');
    expect(procAddress('zz')).toBeNull();
  });

  it('allows loopback for both kinds, and the tailnet ranges only for tailscale', () => {
    expect(doorAddressAllowed('127.0.0.1', 'ssh')).toBe(true);
    // ::1 is never the ssh door's: Apache listens on 127.0.0.1, so a listener on [::1] is someone else's
    expect(doorAddressAllowed('0000:0000:0000:0000:0000:0000:0000:0001', 'ssh')).toBe(false);
    expect(doorAddressAllowed('127.0.0.1', 'tailscale')).toBe(false);
    expect(doorAddressAllowed('0000:0000:0000:0000:0000:ffff:7f00:0001', 'ssh')).toBe(true);
    expect(doorAddressAllowed('100.64.0.4', 'ssh')).toBe(false);
    expect(doorAddressAllowed('100.64.0.4', 'tailscale')).toBe(true);
    expect(doorAddressAllowed('100.128.0.1', 'tailscale')).toBe(false); // just past 100.x.y.z/10
    expect(doorAddressAllowed('fd7a:115c:a1e0:0000:0000:0000:0000:0001', 'tailscale')).toBe(true);
    expect(doorAddressAllowed('fd7a:115c:a1e0:0000:0000:0000:0000:0001', 'ssh')).toBe(false);
    expect(doorAddressAllowed('0.0.0.0', 'tailscale')).toBe(false);
    expect(doorAddressAllowed('0000:0000:0000:0000:0000:0000:0000:0000', 'tailscale')).toBe(false);
    expect(doorAddressAllowed('192.168.203.100', 'tailscale')).toBe(false);
  });

  it('lists only the door\'s own ports on an address the kind may not use', () => {
    const t = tcpTable([[LOOP4, 743], [ANY4, 744], [ANY4, 22], [TAILNET4, 743], [TS4, 743]]);
    expect(wideListeners([t], [743, 744], 'tailscale')).toEqual(['0.0.0.0:744', '127.0.0.1:743', '63.64.1.10:743']);
    expect(wideListeners([t], [743, 744], 'ssh')).toEqual(['0.0.0.0:744', '100.64.0.6:743', '63.64.1.10:743']);
    const t6 = tcpTable([['00000000000000000000000001000000', 743]]);
    expect(wideListeners([t6], [743], 'ssh')).toEqual(['0000:0000:0000:0000:0000:0000:0000:0001:743']);
  });

  it('a listener on the door\'s port that isn\'t root\'s is refused, whatever its address (it would catch the visits)', () => {
    const t = tcpTable([[LOOP4, 743, 33], [LOOP4, 744, 0]]);
    expect(wideListeners([t], [743, 744], 'ssh')).toEqual(['127.0.0.1:743 owned by uid 33']);
    expect(wideListeners([t], [743, 744], 'ssh', 33)).toEqual(['127.0.0.1:744 owned by uid 0']);
  });
});

describe('checkDoor on a private door', () => {
  const ok = (host: string, stamp = APP_STAMP) => req({ 'x-cw-door': stamp, host });

  it('lets a visit through only with the stamp, from Apache, for the door\'s own host', async () => {
    tsProc();
    useDoor(doorJson('tailscale'));
    setViaApacheForTests(() => true);
    const good = await checkDoor(ok('box.tail0000.ts.net:743'), 'app');
    expect(good).toEqual({ ok: true, sites: { app: { origin: TS_APP, host: 'box.tail0000.ts.net:743' }, preview: { origin: TS_PREVIEW, host: 'box.tail0000.ts.net:744' } } });
    expect(await checkDoor(req({ host: 'box.tail0000.ts.net:743' }), 'app')).toMatchObject({ ok: false, code: 401 });
    expect(await checkDoor(ok('box.tail0000.ts.net:743', 'wrong'), 'app')).toMatchObject({ ok: false, code: 403 });
    expect(await checkDoor(req({ 'x-cw-door': [APP_STAMP, APP_STAMP], host: 'box.tail0000.ts.net:743' }), 'app')).toMatchObject({ ok: false, code: 401 });
    // the preview door's stamp never opens the app, and the other way round
    expect(await checkDoor(ok('box.tail0000.ts.net:743', PREVIEW_STAMP), 'app')).toMatchObject({ ok: false, code: 403 });
    expect(await checkDoor(ok('box.tail0000.ts.net:744', APP_STAMP), 'preview')).toMatchObject({ ok: false, code: 403 });
    expect(await checkDoor(ok('box.tail0000.ts.net:744', PREVIEW_STAMP), 'preview')).toMatchObject({ ok: true });
    // DNS rebinding: Apache let it in, but the Host is someone else's name
    expect(await checkDoor(ok('evil.example.com:7443'), 'app')).toMatchObject({ ok: false, code: 403 });
    expect(await checkDoor(ok('box.tail0000.ts.net:744'), 'app')).toMatchObject({ ok: false, code: 403 });
    // not from Apache: a program on the server that knows the stamp still can't use it
    setViaApacheForTests(() => false);
    expect(await checkDoor(ok('box.tail0000.ts.net:743'), 'app')).toMatchObject({ ok: false, code: 403 });
  });

  it('closes (503) while the door listens wider than its kind allows, on [::1], or not as root, or what listens can\'t be read', async () => {
    sshProc();
    useDoor(doorJson('ssh'));
    setViaApacheForTests(() => true);
    expect(await checkDoor(ok('localhost:7443'), 'app')).toMatchObject({ ok: true });
    for (const [rows, rows6] of [
      [[[LOOP4, 743, 33], [LOOP4, 744]], []],
      [[[LOOP4, 743], [LOOP4, 744]], [['00000000000000000000000001000000', 743, 33]]],
    ] as Array<[Array<[string, number] | [string, number, number]>, Array<[string, number] | [string, number, number]>]>) {
      setProc(rows, rows6);
      clock += LISTEN_CHECK_MS + 1;
      expect(await checkDoor(ok('localhost:7443'), 'app')).toMatchObject({ ok: false, code: 503 });
    }
    setProc([[ANY4, 743], [LOOP4, 744]]);
    clock += LISTEN_CHECK_MS + 1;
    const wide = await checkDoor(ok('localhost:7443'), 'app');
    expect(wide).toMatchObject({ ok: false, code: 503 });
    expect(wide.ok ? '' : wide.message).toMatch(/wider than its settings allow/);
    sshProc();
    clock += LISTEN_CHECK_MS + 1;
    expect(await checkDoor(ok('localhost:7443'), 'app')).toMatchObject({ ok: true });
    useDoor(doorJson('ssh'), { proc: path.join(scratch, 'no-proc') });
    expect(await checkDoor(ok('localhost:7443'), 'app')).toMatchObject({ ok: false, code: 503 });
    useDoor(doorJson('ssh'));
  });

  it('a rented server (no door.json) still checks Cloudflare Access\'s pass: none there, so 503', async () => {
    useDoor(null);
    expect(await checkDoor(req({ 'x-cw-door': APP_STAMP, host: 'localhost:7443' }), 'app')).toMatchObject({ ok: false, code: 503 });
  });

  it('gives the door\'s addresses to the setup routes and the preview door', () => {
    useDoor(doorJson('tailscale'));
    expect(doorSites()?.preview.origin).toBe(TS_PREVIEW);
    expect(previewOrigin()).toBe(TS_PREVIEW);
  });
});

describe('CodeWorks\' own tools never open the door', () => {
  it('the preview and the server\'s browser refuse the door\'s ports, both sides', () => {
    for (const p of [743, 744, 7443, 7444]) {
      expect(validatePort(p), `preview ${p}`).toBeNull();
      expect(blockedPort(p), `browser ${p}`).toBe(true);
    }
    expect(validatePort(5173)).toBe(5173);
    expect(blockedPort(5173)).toBe(false);
  });
});

describe('front-door markers', () => {
  it('the stamp and Cloudflare\'s headers mark a visit from outside', () => {
    expect(frontDoorMarker({})).toBe(false);
    for (const h of ['x-cw-door', 'cf-access-jwt-assertion', 'cf-connecting-ip', 'cf-ray']) expect(frontDoorMarker({ [h]: 'x' }), h).toBe(true);
  });
});

describe('the app behind a private door', () => {
  let t: TestCtx;
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeAll(async () => { t = makeCtx(); app = await buildApp(t.ctx, [modRoutes]); });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  const call = (url: string, headers: Record<string, string>, method: 'GET' | 'POST' = 'GET', payload?: object) =>
    app.inject({ method, url, headers, payload, remoteAddress: '127.0.0.1' });
  const door = { 'x-cw-door': APP_STAMP, host: 'box.tail0000.ts.net:743' };

  it('every visit needs the door (the page, the API), and the standalone setup says the account is made on the server', async () => {
    tsProc();
    clock += LISTEN_CHECK_MS + 1;
    useDoor(doorJson('tailscale'));
    setViaApacheForTests(() => true);
    const ed = await call('/api/edition', door);
    expect(ed.statusCode).toBe(200);
    expect(ed.json().setup).toMatchObject({ stage: 'missing', firstAccount: 'server' });
    expect(ed.json().previewOrigin).toBe(TS_PREVIEW);
    expect((await call('/api/edition', { host: door.host })).statusCode).toBe(401);
    expect((await call('/', { host: door.host })).statusCode).toBe(401);
    expect((await call('/api/edition', { ...door, host: 'evil.example.com' })).statusCode).toBe(403);
    // no temporary web login on a standalone install, whatever is sent
    const w = await call('/api/setup/welcome', { ...door, 'content-type': 'application/json' }, 'POST', { user: 'x', password: 'y'.repeat(20) });
    expect([401, 404]).toContain(w.statusCode);
    // nothing opens until the password is set on the server
    const tryIt = { password: 'x'.repeat(16) };
    expect((await call('/api/login', { ...door, 'content-type': 'application/json' }, 'POST', tryIt)).statusCode).toBe(403);
  });

  it('a program-only route refuses anything that came through a door, whatever the door', async () => {
    tsProc();
    useDoor(doorJson('tailscale'));
    setViaApacheForTests(() => true);
    for (const [url, extra] of [
      ['/api/mod/usage', { 'x-cw-door': APP_STAMP }],
      ['/api/mod/note', { 'cf-access-jwt-assertion': 'x.y.z' }],
      ['/api/hooks', { 'cf-connecting-ip': '1.2.3.4' }],
      ['/api/editor/report', { 'cf-ray': 'abc' }],
      ['//api//mod/usage', { 'x-cw-door': 'anything' }],
      ['/API/MOD/usage', { 'x-cw-door': 'anything' }],
    ] as Array<[string, Record<string, string>]>) {
      const r = await call(url, { ...extra, host: door.host, authorization: `Bearer ${HOOK_TOKEN}`, 'content-type': 'application/json' }, 'POST', {});
      expect(r.statusCode, url).toBe(403);
      expect(r.json().error, url).toBe('Only programs on this server may use this.');
    }
    // a program on the server (no marker) reaches the route, which does its own checks
    const local = await call('/api/mod/usage', { host: '127.0.0.1:7600', 'content-type': 'application/json' }, 'POST', {});
    expect(local.json().error ?? '').not.toBe('Only programs on this server may use this.');
    // the signed-in admin routes under /api/hooks/ are not program-only
    expect((await call('/api/hooks/status', door)).json().error ?? '').not.toBe('Only programs on this server may use this.');
  });

  it('counts sign-in tries by the visitor\'s own address on a private door, by Cloudflare\'s on a Cloudflare door', () => {
    useDoor(doorJson('tailscale'));
    const r = { ip: '100.64.0.6', headers: { 'cf-connecting-ip': '9.9.9.9' } } as unknown as FastifyRequest;
    expect(clientIp(r)).toBe('100.64.0.6');
    useDoor('{"mode":"cloudflare"}');
    expect(clientIp(r)).toBe('9.9.9.9');
  });

  it('a person-only action on a private door needs the door too (personCheck)', async () => {
    tsProc();
    useDoor(doorJson('tailscale'));
    setCallingPane(async () => null);
    try {
      const sess = t.ctx.auth.createSession();
      const p = (headers: Record<string, string>) => ({ cwSession: { id: sess.id, csrf: sess.csrf }, headers: { 'x-csrf-token': sess.csrf, ...headers }, socket: { remoteAddress: '127.0.0.1', remotePort: 1, localPort: 7600 } }) as unknown as FastifyRequest;
      setViaApacheForTests(() => true);
      expect(await personRefusal(t.ctx, p(door))).toBeNull();
      expect(await personRefusal(t.ctx, p({ host: door.host }))).toMatch(/door/);
      setViaApacheForTests(() => false);
      expect(await personRefusal(t.ctx, p(door))).toMatch(/door/);
    } finally { setCallingPane(null); }
  });
});
