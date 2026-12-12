import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { MAX_KINDS, all, count, isKind, reset, COUNTS } from '../../src/features/window-use/store.js';
import { PER_MINUTE } from '../../src/features/window-use/routes.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { expectFast, expectLinear } from '../helpers/timing.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Window use: a count of which kinds of window get opened, on this server only. What is kept, what is refused, the
// cap, the person-only calls, and the switch (off answers the marked 404; clean starts off).

describe('what a kind looks like', () => {
  it('lower-case letters and digits, 2 to 24, and nothing else', () => {
    for (const k of ['files', 'askclaude', 'waitingonyou', 'b2', 'x'.repeat(24)]) expect(isKind(k), k).toBe(true);
    for (const k of ['', 'a', 'Files', '1files', 'a-b', 'a b', 'a_b', '../x', 'x'.repeat(25), 'été', '__proto__', null, 7, {}]) expect(isKind(k as never), String(k)).toBe(false);
  });
  it('a huge value is refused by its length, never read by the pattern', () => {
    const big = 'a'.repeat(1_000_000);
    expectFast('a 1 MB kind', () => isKind(big), 5);
    expectLinear('isKind', (n) => { const s = `${'a'.repeat(n)}!`; return () => isKind(s); }, 50_000);
  });
});

describe('the table', () => {
  const t = makeCtx();
  afterAll(async () => { await t.cleanup(); });
  beforeAll(async () => { const { migrate } = await import('../../src/features/window-use/store.js'); migrate(t.ctx.db); });

  it('counts by how, with first and last time, one row per kind', () => {
    expect(count(t.ctx.db, 'files', 'hand', 100)).toBe(true);
    count(t.ctx.db, 'files', 'hand', 200); count(t.ctx.db, 'files', 'front', 300); count(t.ctx.db, 'files', 'group', 400); count(t.ctx.db, 'files', 'link', 500);
    expect(all(t.ctx.db)).toEqual([{ kind: 'files', hand: 2, group: 1, link: 1, front: 1, first: 100, last: 500 }]);
  });

  it('keeps at most MAX_KINDS kinds; a kind already counted still counts', () => {
    reset(t.ctx.db);
    for (let i = 0; i < MAX_KINDS; i++) expect(count(t.ctx.db, `k${i}`, 'hand', i)).toBe(true);
    expect(count(t.ctx.db, 'onetoomany', 'hand', 1)).toBe(false);
    expect(count(t.ctx.db, 'k3', 'front', 2)).toBe(true);
    expect(all(t.ctx.db).length).toBe(MAX_KINDS);
  });

  it('keeps only counts and times: no column for a project, session, folder or text', () => {
    const cols = (t.ctx.db.prepare(`PRAGMA table_info(${COUNTS})`).all() as Array<{ name: string }>).map((c) => c.name).sort();
    expect(cols).toEqual(['first_at', 'front', 'grp', 'hand', 'kind', 'last_at', 'link']);
  });

  it('reset forgets everything', () => {
    expect(reset(t.ctx.db)).toBeGreaterThan(0);
    expect(all(t.ctx.db)).toEqual([]);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  const person = () => browserHeaders(t);
  const post = (payload: unknown, headers: Record<string, string> = person()) => app.inject({ method: 'POST', url: '/api/window-use', payload: payload as object, headers });

  beforeAll(async () => {
    t = makeCtx();
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); });

  it('is on at home (and starts off in the clean edition)', async () => {
    expect(featureOn('window-use')).toBe(true);
    const { feature } = await import('../../src/features/window-use/index.js');
    expect(feature.defaultOn).toEqual({ home: true, clean: false });
  });

  it('counts a window, lists it, and refuses a bad kind or how without writing anything', async () => {
    expect((await post({ kind: 'files', how: 'hand' })).json()).toEqual({ counted: true });
    expect((await post({ kind: 'files', how: 'front' })).json()).toEqual({ counted: true });
    for (const bad of [{ kind: 'Files', how: 'hand' }, { kind: 'files', how: 'sneeze' }, { kind: '../x', how: 'hand' }, { how: 'hand' }, { kind: 'files' }, {}, { kind: 'x'.repeat(100_000), how: 'hand' }]) {
      expect((await post(bad)).statusCode, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
    const r = (await app.inject({ method: 'GET', url: '/api/window-use', headers: person() })).json() as { kinds: Array<{ kind: string; hand: number; front: number }> };
    expect(r.kinds).toHaveLength(1);
    expect(r.kinds[0]).toMatchObject({ kind: 'files', hand: 1, front: 1 });
  });

  it('extra fields in the body are ignored and kept nowhere', async () => {
    await post({ kind: 'changes', how: 'link', project: '/home/dev/projects/secret', text: 'my password', session: 's1' });
    const row = t.ctx.db.prepare(`SELECT * FROM ${COUNTS} WHERE kind = 'changes'`).get() as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toMatch(/secret|password|s1/);
  });

  it('counting and resetting are the person\'s own: a call without the browser\'s stamp or the login is refused', async () => {
    const noStamp = { cookie: t.cookie, 'x-csrf-token': t.csrf }; // the login and its token only, as a session's own program could send
    expect((await post({ kind: 'files', how: 'hand' }, noStamp)).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: '/api/window-use', headers: noStamp })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/window-use', payload: { kind: 'files', how: 'hand' } })).statusCode).toBe(401);
    const row = t.ctx.db.prepare(`SELECT hand FROM ${COUNTS} WHERE kind = 'files'`).get() as { hand: number };
    expect(row.hand).toBe(1);
  });

  it('Reset (DELETE) clears the counts', async () => {
    const r = await app.inject({ method: 'DELETE', url: '/api/window-use', headers: person() });
    expect(r.statusCode).toBe(200);
    expect(all(t.ctx.db)).toEqual([]);
  });

  it('while it is off every route answers the marked 404 and nothing is counted; on again it counts', async () => {
    expect((await setFeature(app, t, 'window-use', false)).statusCode).toBe(200);
    const off = await post({ kind: 'files', how: 'hand' });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('window-use');
    expect((await app.inject({ method: 'GET', url: '/api/window-use', headers: person() })).statusCode).toBe(404);
    expect(all(t.ctx.db)).toEqual([]);
    expect((await setFeature(app, t, 'window-use', true)).statusCode).toBe(200);
    expect((await post({ kind: 'files', how: 'hand' })).statusCode).toBe(200);
  });

  it('answers 429 past PER_MINUTE counts in a minute', async () => {
    let last = 0;
    for (let i = 0; i < PER_MINUTE + 5; i++) last = (await post({ kind: 'files', how: 'front' })).statusCode;
    expect(last).toBe(429);
  }, 60_000);
});
