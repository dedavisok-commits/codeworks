import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN, PROXY_SECRET } from '../../src/config.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featurePut, viaTestHeader } from '../helpers/featureSwitch.js';
import {
  allFeatures, featureHandle, featureInfos, featureOn, featureProblems, featureStores, loadFeatures, onFeatureChange,
  pruneFeatureStores, startFeatureServices, stopFeatures,
} from '../../src/features/loader.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Lane 1A: the feature loader and the switches, against the fixture tree
// test/fixtures/loaderTree (sw-eng: a switch, routes, a service, a table, a store, settings; two Education features; an
// always-on one; and three that must be refused).
const TREE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'loaderTree');
const counters = (globalThis as unknown as { __swEng: { started: number; stopped: number; pruned: number } });

let t: TestCtx;
let app: FastifyInstance;
let problems: string[];
let restoreEdition: (() => void) | null = null;

async function boot(edition: 'home' | 'clean' = 'home', extra: Array<(a: FastifyInstance) => Promise<void>> = []) {
  restoreEdition?.();
  restoreEdition = setEditionForTests(edition);
  if (app) await app.close();
  const f = await loadFeatures(t.ctx, { root: TREE });
  problems = f.problems;
  app = await buildApp(t.ctx, [...extra.map((e) => async (a: FastifyInstance) => e(a)), featureRoutes, f.routes]);
  await startFeatureServices(t.ctx);
}

/** A call as the browser of one of the devices makes it: the login, its CSRF token, and Apache's device stamp (through Apache). */
const auth = (extra: Record<string, string> = {}) => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache', ...extra });
const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
/** The switch and settings PUTs, as the browser makes them (helpers/featureSwitch.ts). */
const put = (url: string, payload: unknown) => featurePut(app, t, url, payload);
const mod = (url: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}`, ...headers }, remoteAddress: '127.0.0.1' });
function runningSession(): string {
  const id = crypto.randomUUID();
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'p', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: '/tmp' } });
  t.ctx.sessions.get(id)!.tmux = `cw-x-${id.slice(0, 4)}`;
  return id;
}

// inject() has no real connection to look up: a request counts as Apache's when it says so (done-gate.test.ts tries the real lookup)
beforeAll(async () => { setViaApacheForTests(viaTestHeader); t = makeCtx(); await boot('home'); });
afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); });

describe('the loader', () => {
  it('lists the features of this edition A to Z and refuses the broken ones, saying why', () => {
    expect(allFeatures().map((f) => f.id)).toEqual(['sw-always', 'sw-edu-a', 'sw-edu-b', 'sw-eng']);
    expect(featureInfos().map((f) => f.id)).toEqual(['sw-always', 'sw-badroute', 'sw-edu-a', 'sw-edu-b', 'sw-eng', 'sw-migfail', 'sw-modget', 'sw-zdup']);
    const all = problems.join('\n');
    expect(all).toMatch(/features\/sw-badroute: \/api\/sessions\/mine: a feature's routes are/);
    expect(all).toMatch(/features\/sw-migfail: its migrate failed: disk full/);
    expect(all).toMatch(/features\/sw-modget: \/api\/mod\/sw-modget\/list: a bridge route is POST only \(it was GET\)/);
    expect(all).toMatch(/features\/sw-zdup: its routes failed: .*already declared/);
    expect(featureProblems()).toBe(problems);
    const info = Object.fromEntries(featureInfos().map((f) => [f.id, f]));
    expect(info['sw-badroute']).toMatchObject({ on: false, switchable: false });
    expect(info['sw-badroute'].problem).toMatch(/feature's routes are/);
  });

  it('computes switchable: false for always-on and Education, true for the rest', () => {
    const sw = Object.fromEntries(featureInfos().map((f) => [f.id, f.switchable]));
    expect(sw['sw-always']).toBe(false);
    expect(sw['sw-edu-a']).toBe(false);
    expect(sw['sw-eng']).toBe(true);
  });

  it('runs migrate at start', () => {
    expect(t.ctx.db.prepare("SELECT name FROM sqlite_master WHERE name = 'f_sw_eng__rows'").get()).toBeTruthy();
  });

  it('starting state follows the edition: off at home, on in clean; Education follows EDU_DEFAULT', async () => {
    expect(featureOn('sw-eng')).toBe(false);
    expect(featureOn('sw-edu-a')).toBe(false);
    expect(featureOn('sw-always')).toBe(true);
    expect(featureOn('nope')).toBe(false);
    expect(featureOn('sw-migfail')).toBe(false);
    await boot('clean');
    expect(featureOn('sw-eng')).toBe(true);
    expect(featureOn('sw-edu-a')).toBe(true);
    await boot('home');
  });
});

describe('off: routes 404, service stopped; on: they answer', () => {
  it('a feature that is off answers every route 404 before its handler, and runs no service', async () => {
    expect(featureOn('sw-eng')).toBe(false);
    expect((await get('/api/sw-eng/hello')).statusCode).toBe(404);
    const sid = runningSession();
    expect((await mod('/api/mod/sw-eng/ping', { sessionId: sid })).statusCode).toBe(404);
    expect(counters.__swEng.started).toBe(counters.__swEng.stopped);
  });

  it('always-on routes answer', async () => { expect((await get('/api/sw-always')).statusCode).toBe(200); });

  it('PUT /api/features turns it on at once: routes answer, the service starts, listeners and the browsers are told', async () => {
    const heard: string[] = [];
    const off = onFeatureChange((id, on) => heard.push(`${id}:${on}`));
    const msgs: unknown[] = [];
    t.ctx.bus.on('broadcast', (m) => msgs.push(m));
    const before = counters.__swEng.started;
    const r = await put('/api/features', { id: 'sw-eng', on: true });
    expect(r.statusCode).toBe(200);
    expect(r.json().features.find((f: { id: string }) => f.id === 'sw-eng').on).toBe(true);
    expect(featureOn('sw-eng')).toBe(true);
    expect(counters.__swEng.started).toBe(before + 1);
    expect(heard).toEqual(['sw-eng:true']);
    expect(msgs).toContainEqual({ t: 'features' });
    expect(await (await get('/api/sw-eng/hello')).json()).toEqual({ text: 'hi' });
    // saved: only the changed value
    expect(t.ctx.kv.get('features', null)).toEqual({ on: { 'sw-eng': true }, groups: {} });
    off();
  });

  it("a bridge route needs the hook key (401) and a running session (403), and works once both hold", async () => {
    expect((await mod('/api/mod/sw-eng/ping', { sessionId: runningSession() }, { authorization: 'Bearer wrong' })).statusCode).toBe(401);
    expect((await mod('/api/mod/sw-eng/ping', { sessionId: 'not-a-session' })).statusCode).toBe(403);
    const r = await mod('/api/mod/sw-eng/ping', { sessionId: runningSession() });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
  });

  it("a refused bridge call never reaches the feature's own hook or handler (401 and 403 stop the chain)", async () => {
    const c = counters.__swEng;
    const sid = runningSession();
    const before = { pings: c.pings, hooks: c.ownHook };
    // 401: no key, a wrong key, and a call from outside this box. The feature's own onRequest hook must not run either.
    expect((await app.inject({ method: 'POST', url: '/api/mod/sw-eng/ping', payload: { sessionId: sid } })).statusCode).toBe(401);
    expect((await mod('/api/mod/sw-eng/ping', { sessionId: sid }, { authorization: 'Bearer wrong' })).statusCode).toBe(401);
    expect((await mod('/api/mod/sw-eng/ping', { sessionId: sid }, { 'x-forwarded-for': '192.168.200.103' })).statusCode).toBe(401);
    expect({ pings: c.pings, hooks: c.ownHook }).toEqual(before);
    // 403: the key is right but the session is unknown / not ours. The handler still must not run.
    expect((await mod('/api/mod/sw-eng/ping', { sessionId: 'nobody' })).statusCode).toBe(403);
    expect((await mod('/api/mod/sw-eng/ping', {})).statusCode).toBe(403);
    expect(c.pings).toBe(before.pings);
    // and with both right it runs once
    expect((await mod('/api/mod/sw-eng/ping', { sessionId: sid })).statusCode).toBe(200);
    expect(c.pings).toBe(before.pings + 1);
  });

  it('turning it off stops the service and the routes answer 404 again; the data stays', async () => {
    const stopped = counters.__swEng.stopped;
    expect((await put('/api/features', { id: 'sw-eng', on: false })).statusCode).toBe(200);
    expect(counters.__swEng.stopped).toBe(stopped + 1);
    expect((await get('/api/sw-eng/hello')).statusCode).toBe(404);
    expect(t.ctx.kv.get('features', null)).toEqual({ on: {}, groups: {} }); // back at its starting state: nothing saved
    expect(t.ctx.db.prepare("SELECT name FROM sqlite_master WHERE name = 'f_sw_eng__rows'").get()).toBeTruthy();
  });

  it('refuses a switch that does not exist, is always on, is Education, or is refused', async () => {
    expect((await put('/api/features', { id: 'nope', on: true })).statusCode).toBe(404);
    expect((await put('/api/features', { id: 'sw-always', on: false })).json().error).toMatch(/always on/);
    expect((await put('/api/features', { id: 'sw-edu-a', on: true })).json().error).toMatch(/one switch for all/);
    expect((await put('/api/features', { id: 'sw-migfail', on: true })).statusCode).toBe(400);
    expect((await put('/api/features', { id: 'sw-eng' })).statusCode).toBe(400);
    expect((await put('/api/features', { group: 'safety', on: true })).statusCode).toBe(400);
  });

  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/features' })).statusCode).toBe(401);
  });

  it('the two PUT routes: no cookie is 401, a cookie without the CSRF token is 403', async () => {
    await put('/api/features', { id: 'sw-eng', on: true });
    for (const [url, payload] of [['/api/features', { id: 'sw-eng', on: false }], ['/api/features/sw-eng/settings', { greeting: 'x' }]] as const) {
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode, `${url} no cookie`).toBe(401);
      expect((await app.inject({ method: 'PUT', url, payload, headers: { cookie: t.cookie } })).statusCode, `${url} no CSRF`).toBe(403);
    }
    expect(featureOn('sw-eng')).toBe(true);
    expect(featureHandle('sw-eng').settings()).toEqual({ greeting: 'hi' });
    await put('/api/features', { id: 'sw-eng', on: false });
  });
});

describe('the off marker (contract section 3): status 404, header x-codeworks-feature-off, body featureOff', () => {
  const marked = (r: { statusCode: number; headers: Record<string, unknown>; body: string }, id: string) => {
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe(id);
    return r;
  };

  it('GET, HEAD and the bridge route of a feature that is off carry it', async () => {
    expect(featureOn('sw-eng')).toBe(false);
    expect(marked(await get('/api/sw-eng/hello'), 'sw-eng').body).toBe(JSON.stringify({ error: 'Not found', featureOff: 'sw-eng' }));
    marked(await app.inject({ method: 'HEAD', url: '/api/sw-eng/hello', headers: auth() }), 'sw-eng');
    const r = marked(await mod('/api/mod/sw-eng/ping', { sessionId: runningSession() }), 'sw-eng');
    expect(r.json()).toEqual({ error: 'Not found', featureOff: 'sw-eng' });
  });

  it("a refused feature's bridge address answers the marked 404 too, not a plain miss", async () => {
    expect(featureInfos().find((f) => f.id === 'sw-migfail')?.problem).toMatch(/migrate failed/);
    marked(await mod('/api/mod/sw-migfail/ping', { sessionId: runningSession() }), 'sw-migfail');
  });

  it("a feature's own 404 (while on) never carries it", async () => {
    await put('/api/features', { id: 'sw-eng', on: true });
    const r = await get('/api/sw-eng/missing');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBeUndefined();
    expect(r.json()).toEqual({ error: 'No such item' });
    await put('/api/features', { id: 'sw-eng', on: false });
  });
});

describe('the off gate holds for every way of writing the address', () => {
  it('HEAD, a trailing slash, other case and an encoded path never reach the handler while the feature is off', async () => {
    expect(featureOn('sw-eng')).toBe(false);
    for (const url of ['/api/sw-eng/hello', '/api/sw-eng/hello/', '/API/sw-eng/hello', '/api/SW-ENG/hello', '/api/sw%2Deng/hello', '/api/sw-eng/%68ello', '/api//sw-eng/hello', '/api/sw-eng/./hello']) {
      for (const method of ['GET', 'HEAD'] as const) {
        const r = await app.inject({ method, url, headers: auth() });
        expect(r.statusCode, `${method} ${url}`).toBe(404);
        expect(r.body, `${method} ${url}`).not.toContain('"text"');
      }
    }
  });

  it('while on, the plain address answers and none of the odd ones gets past a login or the route table', async () => {
    await put('/api/features', { id: 'sw-eng', on: true });
    expect((await get('/api/sw-eng/hello')).statusCode).toBe(200);
    expect((await get('/api/sw-eng/hello/')).statusCode).toBe(404);
    expect((await get('/API/sw-eng/hello')).statusCode).toBe(404);
    for (const url of ['/api/sw-eng/hello', '/api/sw%2Deng/hello', '/api/sw-eng/%68ello']) expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(401); // no login: refused whichever way it is written
    await put('/api/features', { id: 'sw-eng', on: false });
  });
});

describe('switches and settings need the CSRF token', () => {
  it('PUT /api/features and PUT /api/features/:id/settings without it are 403 and change nothing', async () => {
    const noCsrf = { cookie: t.cookie };
    const a = await app.inject({ method: 'PUT', url: '/api/features', payload: { id: 'sw-eng', on: true }, headers: noCsrf });
    expect(a.statusCode).toBe(403);
    expect(featureOn('sw-eng')).toBe(false);
    await put('/api/features', { id: 'sw-eng', on: true });
    const b = await app.inject({ method: 'PUT', url: '/api/features/sw-eng/settings', payload: { greeting: 'sneaky' }, headers: noCsrf });
    expect(b.statusCode).toBe(403);
    expect(featureHandle('sw-eng').settings()).toEqual({ greeting: 'hi' });
    await put('/api/features', { id: 'sw-eng', on: false });
  });
});

describe('switches and settings are the person\'s own', () => {
  const sw = { id: 'sw-eng', on: true };
  const settings = { greeting: 'sneaky' };
  const call = (url: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'PUT', url, payload, headers, remoteAddress: '127.0.0.1' });

  it('a Claude session\'s call to change a switch, the Education switch or a setting is refused (403) and changes nothing', async () => {
    setCallingPane(async () => ({ tmux: 'cw-x-1', id: 'S' }));
    try {
      for (const [url, payload] of [['/api/features', sw], ['/api/features', { group: 'edu', on: true }]] as const) {
        const r = await put(url, payload);
        expect(r.statusCode, JSON.stringify(payload)).toBe(403);
        expect(r.json().error).toMatch(/Only you can change this.*Claude session/);
      }
      expect(featureOn('sw-eng')).toBe(false);
      expect(featureOn('sw-edu-a')).toBe(false);
    } finally { setCallingPane(null); }
    await put('/api/features', sw);
    setCallingPane(async () => ({ tmux: 'cw-x-1', id: 'S' }));
    try {
      const off = await put('/api/features', { id: 'sw-eng', on: false });
      expect(off.statusCode).toBe(403);
      expect(featureOn('sw-eng')).toBe(true); // a session can't switch off what holds it
      const r = await put('/api/features/sw-eng/settings', settings);
      expect(r.statusCode).toBe(403);
      expect(featureHandle('sw-eng').settings()).toEqual({ greeting: 'hi' });
    } finally { setCallingPane(null); }
    await put('/api/features', { id: 'sw-eng', on: false });
  });

  it('a call without positive proof it came from the browser is refused for both routes: no stamp, a wrong stamp, not through Apache', async () => {
    await put('/api/features', sw);
    for (const [url, payload] of [['/api/features', { id: 'sw-eng', on: false }], ['/api/features/sw-eng/settings', settings]] as const) {
      const noStamp = await call(url, payload, { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-test-via': 'apache' });
      expect(noStamp.statusCode, `${url} no stamp`).toBe(403);
      expect(noStamp.json().error).toMatch(/Apache's stamp is missing/);
      expect((await call(url, payload, { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': 'guess', 'x-test-via': 'apache' })).statusCode, `${url} wrong stamp`).toBe(403);
      // the stamp, the login and the token, read from the data folder by a session's program: the connection isn't Apache's
      const notApache = await call(url, payload, { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET });
      expect(notApache.statusCode, `${url} not apache`).toBe(403);
      expect(notApache.json().error).toMatch(/not Apache's/);
    }
    expect(featureOn('sw-eng')).toBe(true);
    expect(featureHandle('sw-eng').settings()).toEqual({ greeting: 'hi' });
    // a proper browser call works
    const ok = await put('/api/features/sw-eng/settings', { greeting: 'mine' });
    expect(ok.statusCode).toBe(200);
    expect(featureHandle('sw-eng').settings()).toEqual({ greeting: 'mine' });
    t.ctx.kv.set('feature:sw-eng:settings', { greeting: 'hi' });
    expect((await put('/api/features', { id: 'sw-eng', on: false })).statusCode).toBe(200);
    expect(featureOn('sw-eng')).toBe(false);
  });

  it('reading the list and the settings is not limited to the browser, and the bridge\'s read stays key-checked', async () => {
    setCallingPane(async () => ({ tmux: 'cw-x-1', id: 'S' }));
    try {
      expect((await app.inject({ method: 'GET', url: '/api/features', headers: { cookie: t.cookie } })).statusCode).toBe(200);
      expect((await mod('/api/mod/features', { sessionId: runningSession() })).statusCode).toBe(200);
      expect((await mod('/api/mod/features', { sessionId: runningSession() }, { authorization: 'Bearer wrong' })).statusCode).toBe(401);
    } finally { setCallingPane(null); }
  });
});

describe('a restart', () => {
  it('loadFeatures again on the same data keeps the switches and the settings', async () => {
    await put('/api/features', { id: 'sw-eng', on: true });
    await put('/api/features', { group: 'edu', on: true });
    await put('/api/features/sw-eng/settings', { greeting: 'kept' });
    await boot('home'); // a new loader, a new app, the same kv
    expect(featureOn('sw-eng')).toBe(true);
    expect(featureOn('sw-edu-a')).toBe(true);
    expect(featureHandle('sw-eng').settings()).toEqual({ greeting: 'kept' });
    expect(await (await get('/api/sw-eng/hello')).json()).toEqual({ text: 'kept' });
    await put('/api/features', { id: 'sw-eng', on: false });
    await put('/api/features', { group: 'edu', on: false });
    t.ctx.kv.set('feature:sw-eng:settings', { greeting: 'hi' });
  });
});

describe('Education has one switch', () => {
  it('flips every Education feature together', async () => {
    const heard: string[] = [];
    const off = onFeatureChange((id, on) => heard.push(`${id}:${on}`));
    expect((await put('/api/features', { group: 'edu', on: true })).statusCode).toBe(200);
    expect(featureOn('sw-edu-a') && featureOn('sw-edu-b')).toBe(true);
    expect(heard).toEqual(['sw-edu-a:true', 'sw-edu-b:true']);
    expect(t.ctx.kv.get('features', null)).toEqual({ on: {}, groups: { edu: true } });
    await put('/api/features', { group: 'edu', on: false });
    expect(featureOn('sw-edu-a') || featureOn('sw-edu-b')).toBe(false);
    off();
  });
});

describe('settings', () => {
  it('are refused while the feature is off, read and saved through its parse while on', async () => {
    expect((await get('/api/features/sw-eng/settings')).statusCode).toBe(404);
    await put('/api/features', { id: 'sw-eng', on: true });
    expect((await get('/api/features/sw-eng/settings')).json()).toEqual({ value: { greeting: 'hi' }, defaults: { greeting: 'hi' } });
    const bad = await put('/api/features/sw-eng/settings', { greeting: '' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('The greeting must be some text.');
    expect((await put('/api/features/sw-eng/settings', { greeting: 'hello' })).json()).toEqual({ value: { greeting: 'hello' } });
    expect(featureHandle('sw-eng').settings()).toEqual({ greeting: 'hello' });
    expect(await (await get('/api/sw-eng/hello')).json()).toEqual({ text: 'hello' });
    expect(t.ctx.kv.get('feature:sw-eng:settings', null)).toEqual({ greeting: 'hello' });
    expect((await get('/api/features/sw-always/settings')).statusCode).toBe(404); // no settings of its own
    // settings are capped at 64 KB of JSON: 413 from the route's body limit, and from the check on what was parsed
    const big = (n: number) => ({ greeting: 'g'.repeat(n) });
    expect((await put('/api/features/sw-eng/settings', big(70 * 1024))).statusCode).toBe(413);
    const mid = await put('/api/features/sw-eng/settings', big(64 * 1024 + 100));
    expect(mid.statusCode).toBe(413);
    expect(mid.json().error).toMatch(/too big: the most is 64 KB/);
    expect((await put('/api/features/sw-eng/settings', big(60 * 1024))).statusCode).toBe(200);
    expect(featureHandle('sw-eng').settings()).toEqual(big(60 * 1024));
    await put('/api/features/sw-eng/settings', { greeting: 'hello' });
    await put('/api/features', { id: 'sw-eng', on: false });
  });
});

describe('stores and the hourly prune', () => {
  it('lists every loaded feature\'s stores and prunes them', async () => {
    expect(featureStores().map((s) => `${s.feature}:${s.store.name}`)).toEqual(['sw-eng:Test rows']);
    const before = counters.__swEng.pruned;
    expect(await pruneFeatureStores()).toEqual([{ feature: 'sw-eng', store: 'Test rows', removed: 2 }]);
    expect(counters.__swEng.pruned).toBe(before + 1);
  });
  it('prunes once soon after a start too, so a CodeWorks restarted more often than hourly still prunes', async () => {
    await stopFeatures();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      await startFeatureServices(t.ctx);
      const before = counters.__swEng.pruned;
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(counters.__swEng.pruned).toBe(before + 1);
      // Stopped before that first prune (a quick restart): nothing is left to fire later.
      await stopFeatures();
      await startFeatureServices(t.ctx);
      await stopFeatures();
      await vi.advanceTimersByTimeAsync(2 * 3600_000);
      expect(counters.__swEng.pruned).toBe(before + 1);
    } finally {
      vi.useRealTimers();
      await startFeatureServices(t.ctx);
    }
  });
});

describe('POST /api/mod/features', () => {
  it('answers the features that are on, to a caller with the hook key', async () => {
    expect((await mod('/api/mod/features', { sessionId: 'x' }, { authorization: 'Bearer wrong' })).statusCode).toBe(401);
    expect((await mod('/api/mod/features', { sessionId: runningSession() })).json()).toEqual({ on: ['sw-always'] });
    await put('/api/features', { id: 'sw-eng', on: true });
    expect((await mod('/api/mod/features', { sessionId: runningSession() })).json()).toEqual({ on: ['sw-always', 'sw-eng'] });
    await put('/api/features', { id: 'sw-eng', on: false });
  });
});

describe('a route CodeWorks already has', () => {
  it('refuses the feature that declares it; nothing reaches Fastify twice', async () => {
    await boot('home', [async (a) => { a.get('/api/sw-eng/hello', async () => ({ core: true })); }]);
    expect(problems.join('\n')).toMatch(/features\/sw-eng: GET \/api\/sw-eng\/hello is already a route of CodeWorks/);
    expect(featureOn('sw-eng')).toBe(false);
    expect((await put('/api/features', { id: 'sw-eng', on: true })).statusCode).toBe(400);
    await boot('home');
  });
});

describe('the launch starting point (lane 1C fills buildLaunch in)', () => {
  it('Sessions.launchParts defaults to the empty launch, and so does buildLaunch for now', async () => {
    const { emptyLaunch, buildLaunch } = await import('../../src/features/launch.js');
    const input = { sessionId: 's', cwd: '/x', project: null, kind: 'folder' as const, account: '1' as const, resume: false, restart: false, coordinator: false, parts: {} };
    expect(await t.ctx.sessions.launchParts(input)).toEqual(emptyLaunch());
    expect(await buildLaunch(t.ctx, input)).toEqual(emptyLaunch());
    expect(emptyLaunch()).toEqual({ args: [], env: {}, settingsFile: null, promptNote: '', pluginDirs: [], addDirs: [], parts: {}, skipped: [], conflicts: [] });
  });
});

describe('loadFeaturesSafely', () => {
  it('a loader that throws leaves CodeWorks with no features, a logged problem and a route plugin that adds nothing', async () => {
    const { loadFeaturesSafely, allFeatures } = await import('../../src/features/loader.js');
    const real = t.ctx.kv.get.bind(t.ctx.kv);
    t.ctx.kv.get = () => { throw new Error('kv gone'); };
    try {
      const r = await loadFeaturesSafely(t.ctx, { root: TREE });
      expect(r.problems).toEqual(["Features couldn't be loaded, so CodeWorks starts without any: kv gone"]);
      expect(allFeatures()).toEqual([]);
      expect(featureOn('sw-always')).toBe(false);
      expect(t.ctx.health.lastError?.message).toMatch(/kv gone/);
      t.ctx.kv.get = real;
      const bare = await buildApp(t.ctx, [r.routes]);
      await bare.ready();
      await bare.close();
    } finally { t.ctx.kv.get = real; }
    await boot('home');
  });
});

describe('the real tree', () => {
  it('loads with no problems in both editions (a feature that breaks the contract fails the check here)', async () => {
    for (const ed of ['home', 'clean'] as const) {
      const back = setEditionForTests(ed);
      try {
        const r = await loadFeatures(t.ctx);
        expect(r.problems, ed).toEqual([]);
      } finally { back(); }
    }
    await boot('home'); // put the fixture tree back for any test after this
  });
});
