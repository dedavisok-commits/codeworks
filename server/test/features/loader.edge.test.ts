import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureInfos, featureOn, featureProblems, loadFeatures, loaderTimeouts, setFeatureOn, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Lane 1A, the review's cases: a feature that fails or hangs never stops CodeWorks or another feature (contract section 2).
// Fixture tree test/fixtures/loaderTreeOdd; home edition, where sw-late/-hang/-migslow start on and the service ones off.
const TREE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'loaderTreeOdd');
const g = globalThis as unknown as { __swAsync: { started: number; stopped: number }; __swReject: { tries: number }; __swHung?: string[] };
/** The fixtures that hang, in the order they started to hang (each pushes its id as it does). */
const hung = () => (g.__swHung ??= []);
const realTick = () => new Promise<void>((r) => setImmediate(r));

/*
 * The time limits run on a fake clock (only setTimeout/clearTimeout are faked): a limit runs out only when the test moves
 * the clock, and the test moves it only once a fixture that hangs has said it is hanging. A step that finishes (a module
 * import, a route probe) has all the real time it needs, so a busy box (load 30+) can slow these tests down but can't
 * make a step that finishes look like one that hangs; before, a 150 ms wall-clock limit gave up on sw-svcslow's import
 * on a busy landing run ("No such feature.", 2026-11-01).
 */
const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
/** Waits (in real time) for `p`, moving the fake clock on by `limit` each time another fixture starts to hang. */
async function drive<T>(p: Promise<T>, limit: number): Promise<T> {
  let done = false;
  void p.then(() => { done = true; }, () => { done = true; });
  let seen = hung().length;
  while (!done) {
    await realTick();
    for (; seen < hung().length; seen++) vi.advanceTimersByTime(limit);
  }
  return p;
}
/** Real event-loop turns until `ok()`, at most `turns` of them. */
async function until(ok: () => boolean, turns = 1000): Promise<void> {
  for (let i = 0; i < turns && !ok(); i++) await realTick();
  expect(ok()).toBe(true);
}

let t: TestCtx;
let app: FastifyInstance;
let restoreEdition: () => void;
let saved: typeof loaderTimeouts;

beforeAll(async () => {
  t = makeCtx();
  restoreEdition = setEditionForTests('home');
  saved = { ...loaderTimeouts };
  loaderTimeouts.step = 150; // the limits as the problems word them ("0.15 s"); the clock is fake while they matter
  loaderTimeouts.stop = 150;
  fakeClock();
  let f: Awaited<ReturnType<typeof loadFeatures>>;
  try { f = await drive(loadFeatures(t.ctx, { root: TREE }), loaderTimeouts.step); } finally { vi.useRealTimers(); }
  // The module import, migrate and route set-up that hang were each given up on (and nothing else was).
  expect([...hung()].sort()).toEqual(['sw-hang', 'sw-importhang', 'sw-migslow']);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  await app.ready(); // a feature that failed in the real app must not make this fail
  await startFeatureServices(t.ctx);
}, 20_000);
afterAll(async () => {
  await stopFeatures();
  Object.assign(loaderTimeouts, saved);
  restoreEdition();
  await app.close();
  await t.cleanup();
});

const info = (id: string) => featureInfos().find((f) => f.id === id)!;

describe('a feature that breaks does not stop the start', () => {
  it('routes that pass the probe but throw in the real app: ready() succeeds and the feature is refused and off', () => {
    expect(info('sw-late').problem).toMatch(/its routes couldn't be registered: .*cookies/i);
    expect(featureOn('sw-late')).toBe(false);
    expect(featureProblems().join('\n')).toMatch(/features\/sw-late: its routes couldn't be registered/);
  });

  it("the refused feature's bridge address answers the marked 404", async () => {
    const r = await app.inject({ method: 'POST', url: '/api/mod/sw-late/ping', payload: { sessionId: 'x' } });
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('sw-late');
  });

  it('routes set-up that never finishes is refused after the time limit', () => {
    expect(info('sw-hang').problem).toMatch(/its routes failed: its routes set-up took longer than/);
    expect(featureOn('sw-hang')).toBe(false);
  });

  it('a feature module that never finishes loading is given up on, listed, and the others load', () => {
    expect(featureProblems().join('\n')).toMatch(/features\/sw-importhang: it failed to load: its module took longer than 0.15 s/);
    expect(featureInfos().map((f) => f.id)).not.toContain('sw-importhang');
    expect(featureInfos().map((f) => f.id)).toContain('sw-late');
  });

  it('a migrate that never finishes is refused after the time limit, and its bridge address still answers the marked 404', async () => {
    expect(info('sw-migslow').problem).toMatch(/its migrate failed: its migrate took longer than/);
    // its routes() declares /api/mod/sw-migslow/ping and does finish, so the best-effort probe found it
    const r = await app.inject({ method: 'POST', url: '/api/mod/sw-migslow/ping', payload: { sessionId: 'x' } });
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('sw-migslow');
  });
});

describe('services', () => {
  it('a service that returns a promise of its stop function is awaited, and its stop function is kept and called', async () => {
    const before = { ...g.__swAsync };
    await setFeatureOn('sw-svcasync', true);
    expect(g.__swAsync.started).toBe(before.started + 1);
    expect(info('sw-svcasync').notRunning).toBeUndefined();
    await setFeatureOn('sw-svcasync', false);
    expect(g.__swAsync.stopped).toBe(before.stopped + 1);
  });

  it('a service that rejects: the switch stays on, the feature says it is not running, the problem is listed once however often it is tried', async () => {
    const tries = g.__swReject.tries;
    await setFeatureOn('sw-svcreject', true);
    expect(featureOn('sw-svcreject')).toBe(true);
    expect(info('sw-svcreject')).toMatchObject({ on: true, notRunning: 'no port' });
    await setFeatureOn('sw-svcreject', false);
    expect(info('sw-svcreject').notRunning).toBeUndefined();
    await setFeatureOn('sw-svcreject', true);
    await setFeatureOn('sw-svcreject', false);
    expect(g.__swReject.tries).toBe(tries + 2);
    expect(featureProblems().filter((p) => p.includes("sw-svcreject: its service didn't start"))).toHaveLength(1);
  });

  it('a service start that never finishes is given up on after the time limit; the others are not held up', async () => {
    const seen = hung().length;
    let done = false;
    fakeClock();
    try {
      const on = setFeatureOn('sw-svcslow', true).finally(() => { done = true; });
      await until(() => hung().length > seen); // its start has begun, and hangs
      vi.advanceTimersByTime(loaderTimeouts.step - 1);
      for (let i = 0; i < 20; i++) await realTick();
      expect(done).toBe(false); // not given up on before the limit
      vi.advanceTimersByTime(1);
      await on; // given up on when the limit is reached
    } finally { vi.useRealTimers(); }
    expect(info('sw-svcslow').notRunning).toMatch(/its service start took longer than 0.15 s/);
    await setFeatureOn('sw-svcslow', false); // the switches' queue is not held up by the start left behind
  });

  it('a stop that never finishes is given up on, and shutdown stops all services together', async () => {
    await setFeatureOn('sw-stophang', true);
    await setFeatureOn('sw-svcasync', true);
    const before = g.__swAsync.stopped;
    const seen = hung().length;
    let done = false;
    fakeClock();
    try {
      const all = stopFeatures().finally(() => { done = true; });
      await until(() => hung().length > seen); // sw-stophang's stop (first, A to Z) has begun, and hangs
      for (let i = 0; i < 20; i++) await realTick();
      // Together: sw-svcasync's stop (after it) has run while the hanging one still waits for its limit.
      expect(g.__swAsync.stopped).toBe(before + 1);
      vi.advanceTimersByTime(loaderTimeouts.stop - 1);
      for (let i = 0; i < 20; i++) await realTick();
      expect(done).toBe(false);
      vi.advanceTimersByTime(1);
      await all; // the hanging stop is given up on at its limit
    } finally { vi.useRealTimers(); }
    expect(hung().slice(seen)).toEqual(['sw-stophang']);
  });

  it('saves the switch before changing it in memory: a failed save leaves it as it was', async () => {
    await setFeatureOn('sw-svcasync', false);
    const real = t.ctx.kv.set.bind(t.ctx.kv);
    t.ctx.kv.set = () => { throw new Error('disk full'); };
    try {
      await expect(setFeatureOn('sw-svcasync', true)).rejects.toThrow('disk full');
      expect(featureOn('sw-svcasync')).toBe(false);
    } finally { t.ctx.kv.set = real; }
  });
});
