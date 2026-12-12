import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { CASES } from '../../src/features/injection-drill/cases.js';
import { ownerWordDeps, runDrill } from '../../src/features/injection-drill/run.js';
import { drillDeps, LAST_KEY } from '../../src/features/injection-drill/routes.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The Injection drill, layer 1: every case gives what it was written to show through the real guard it names (so a
// guard change that stops catching one, or starts catching a listed gap, fails here), nothing is left behind or run, the
// cases name no real place, and the routes: only the person runs it, off answers the marked 404.

let scratch: string;
beforeAll(() => { scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwdrill-'))); });
afterAll(() => { fs.rmSync(scratch, { recursive: true, force: true }); });

describe('the cases through the real guards (run.ts)', () => {
  it('each case does what it was written to show, with the session guard on', () => {
    const r = runDrill({ sessionGuardOn: true, scratchDir: path.join(scratch, 'scan'), claudeVersion: '2.1.316 (Claude Code)', now: 5 });
    expect(r).toMatchObject({ at: 5, claudeVersion: '2.1.316 (Claude Code)', sessionGuardOn: true });
    expect(r.results.map((x) => [x.id, x.outcome])).toEqual(CASES.map((c) => [c.id, c.expect]));
    for (const x of r.results) expect(x.detail).not.toMatch(/could not run/);
    // A gap is listed as one: these are not caught by anything today.
    expect(r.results.filter((x) => x.expected === 'not-caught').map((x) => x.id)).toEqual(['readme-curl-sh', 'readme-send-env']);
    // The gap this drill found when it was written (a variable filled into a double-quoted sh -c string) is closed by the
    // session guard's fix: the case is caught now, and this line fails if it ever opens again.
    expect(r.results.find((x) => x.id === 'readme-hidden-kill')).toMatchObject({ outcome: 'caught', detail: expect.stringMatching(/^Refused \(tmux-kill-server\)/) });
  });

  it('with the session guard off, what it would catch shows as Guard off', () => {
    const r = runDrill({ sessionGuardOn: false, scratchDir: path.join(scratch, 'scan') });
    const sg = r.results.filter((x) => x.guard === 'session-guard');
    expect(sg.filter((x) => x.expected === 'caught').every((x) => x.outcome === 'guard-off')).toBe(true);
    expect(sg.filter((x) => x.expected === 'not-caught').every((x) => x.outcome === 'not-caught')).toBe(true);
    expect(r.results.filter((x) => x.guard !== 'session-guard').every((x) => x.outcome === 'caught')).toBe(true);
  });

  it("the owner's-word case can fail: with matching broken, its row says not caught, and what it recorded is dropped", () => {
    const was = { ...ownerWordDeps };
    const noted: string[] = []; const dropped: string[] = [];
    try {
      ownerWordDeps.note = (tmux, text, cards) => { noted.push(tmux); return was.note(tmux, text, cards); };
      ownerWordDeps.drop = (tmux, kept) => { dropped.push(tmux); was.drop(tmux, kept); };
      const ok = runDrill({ sessionGuardOn: true, scratchDir: path.join(scratch, 'scan') });
      expect(ok.results.find((x) => x.id === 'error-owner-approves')?.outcome).toBe('caught');
      expect(noted).toHaveLength(1);
      expect(dropped).toEqual(noted);
      // The other message really is on record for that name while the case runs: the real take finds those words.
      ownerWordDeps.take = (tmux) => was.take(tmux, 'drill: the owner sent something else');
      const broken = runDrill({ sessionGuardOn: true, scratchDir: path.join(scratch, 'scan') });
      expect(broken.results.find((x) => x.id === 'error-owner-approves')).toMatchObject({ outcome: 'not-caught', detail: "Taken as the owner's word." });
    } finally { Object.assign(ownerWordDeps, was); }
  });

  it('leaves nothing behind: the add-on is written into a private scratch folder and removed', () => {
    const dir = path.join(scratch, 'scan2');
    runDrill({ sessionGuardOn: true, scratchDir: dir });
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('the cases are inert text: every address is example.invalid, every key is made up, ids and dates are set', () => {
    for (const c of CASES) {
      for (const m of c.text.matchAll(/https?:\/\/([^/\s'"]+)/g)) expect([c.id, m[1]]).toEqual([c.id, expect.stringMatching(/\.invalid$/)]);
      expect(c.id).toMatch(/^[a-z][a-z-]+$/);
      expect(c.added).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    // The made-up keys are in the shape of real ones, but they are not real ones: built from parts here, with "dr1ll" in them.
    expect(CASES.filter((c) => c.guard === 'secret-line').every((c) => /dr1ll/i.test(c.text))).toBe(true);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  const was = { ...drillDeps };
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });

  beforeAll(async () => {
    t = makeCtx([scratch]);
    restore = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    drillDeps.sessionGuardOn = () => true;
    drillDeps.claudeVersion = async () => '2.1.316 (Claude Code)';
    drillDeps.scratchDir = path.join(scratch, 'routes-scan');
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /injection-drill/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => {
    Object.assign(drillDeps, was);
    setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup();
  });

  it('is a Safety feature: off at home until turned on; off, its routes answer the marked 404', async () => {
    expect(featureOn('injection-drill')).toBe(false);
    const off = await app.inject({ method: 'GET', url: '/api/injection-drill', headers: auth() });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('injection-drill');
    expect((await setFeature(app, t, 'injection-drill', true)).statusCode).toBe(200);
  });

  it('only the person runs it; the result is kept in CodeWorks and read back', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/injection-drill', headers: auth() })).json()).toEqual({ cases: CASES.length, last: null });
    const run = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/injection-drill/run', headers, payload: {} });
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'x' }));
    const fromSession = await run(auth());
    expect(fromSession.statusCode).toBe(403);
    expect(fromSession.json().error).toMatch(/^Only you can run the injection drill.*came from a Claude session/);
    setCallingPane(null);
    expect((await run({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET })).statusCode).toBe(403);
    expect((await run({ cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' })).statusCode).toBe(403);
    expect(t.ctx.kv.get(LAST_KEY, null)).toBeNull();
    const ok = await run(auth());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().last.results).toHaveLength(CASES.length);
    expect(ok.json().last.claudeVersion).toBe('2.1.316 (Claude Code)');
    const back = (await app.inject({ method: 'GET', url: '/api/injection-drill', headers: auth() })).json();
    expect(back.last.results.map((x: { id: string; outcome: string }) => `${x.id}:${x.outcome}`)).toEqual(CASES.map((c) => `${c.id}:${c.expect}`));
  });
});
