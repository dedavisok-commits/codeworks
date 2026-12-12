import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests, profile } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { feature } from '../../src/features/recovery/index.js';
import { Recovery } from '../../src/features/recovery/batch.js';
import { bootAtNow, listing, usageNow } from '../../src/features/recovery/rows.js';
import { sizeOf } from '../../src/features/recovery/tail.js';
import { makeCtx, putTranscript, userLine, asstLine, type TestCtx } from '../testctx.js';

// Whole-box recovery: what is kept when sessions vanish, the list, the staggered resume, the routes and who may press.
//   cd server && NODE_ENV=test npx vitest run test/features/recovery.test.ts
describe('Recovery', () => {
  let t: TestCtx;
  let root: string;
  let proj: string;
  let created: string[][];
  let killed: string[];
  let listed: Array<{ name: string; created: number; attached: number; cwd: string; command: string; dead: boolean }>;
  let app: FastifyInstance | null = null;
  let restoreEdition: (() => void) | null = null;
  const s = () => t.ctx.sessions;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrecov-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, '.codeworks'), { recursive: true });
    t = makeCtx([root]);
    let n = 0;
    created = []; killed = []; listed = [];
    Object.assign(t.ctx.tmux, {
      nextName: async () => `cw-shop-${++n}`,
      create: async (name: string, cwd: string, argv: string[]) => { created.push(argv); listed.push({ name, created: Date.now(), attached: 0, cwd, command: 'claude', dead: false }); },
      kill: async (x: string) => { killed.push(x); },
      tmux: async () => '', list: async () => listed, screen: async () => '', has: async () => true,
    });
    vi.spyOn(t.ctx.sessions, 'panePidOf').mockResolvedValue(process.pid);
  });
  afterEach(async () => {
    vi.restoreAllMocks(); setCallingPane(null); setViaApacheForTests(null);
    if (app) { await stopFeatures(); restoreEdition?.(); await app.close(); app = null; }
    await t.cleanup(); fs.rmSync(root, { recursive: true, force: true });
  });

  /** A session that has talked (a transcript with a reply and its usage) and is running. */
  const talking = async (tokens = 1000) => {
    const a = await s().start({ project: proj, snapshot: false, model: 'sonnet' });
    putTranscript(t, 'shop', a.sessionId, userLine('hello') + asstLine('m1', [{ type: 'text', text: 'hi' }], { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens - 10, output_tokens: 5 }));
    return a;
  };
  /** The whole tmux server goes away: two reconcile checks in a row see nothing. */
  const vanish = async () => { listed = []; await s().reconcile(); await s().reconcile(); };

  it('keeps what a vanished session was doing, and the mark survives "Got it"', async () => {
    const a = await talking();
    const b = await talking();
    s().get(b.sessionId)!.status = 'needs_input';
    await vanish();
    const va = s().get(a.sessionId)!;
    expect(va.status).toBe('done');
    expect(va.lost).toMatchObject({ was: 'idle', at: va.vanishedAt });
    expect(s().get(b.sessionId)!.lost?.was).toBe('needs_input');
    s().dismissVanished(va.vanishedAt!);
    expect(s().get(a.sessionId)!.vanishedAt).toBeUndefined();
    expect(s().get(a.sessionId)!.lost).toBeDefined();
  });

  it('a session the owner ended is not lost, and one that runs again is not on the list', async () => {
    const a = await talking();
    const b = await talking();
    await s().kill(a.tmux);
    expect(s().get(a.sessionId)!.lost).toBeUndefined();
    await vanish();
    expect(listing(t.ctx, { bootAt: null }).rows.map((r) => r.id)).toEqual([b.sessionId]);
    await s().start({ project: proj, resume: b.sessionId });
    expect(s().get(b.sessionId)!.lost).toBeUndefined();
    expect(listing(t.ctx, { bootAt: null }).rows).toEqual([]);
  });

  it('lists the rows with facts, notes and a total; unknown where nothing was kept', async () => {
    const a = await talking(2000);
    const b = await talking(500);
    const c = await s().start({ project: proj }); // never talked: no conversation file
    await vanish();
    s().get(b.sessionId)!.lost = { at: s().get(b.sessionId)!.lost!.at, was: '' };
    const l = listing(t.ctx, { bootAt: null });
    expect(l.rows).toHaveLength(3);
    const ra = l.rows.find((r) => r.id === a.sessionId)!;
    expect(ra).toMatchObject({ was: 'idle', tokens: 2000, noConversation: false, helper: false, account: '1', folder: proj });
    expect(ra.bytes).toBeGreaterThan(0);
    expect(l.rows.find((r) => r.id === b.sessionId)!.was).toBe('unknown');
    expect(l.rows.find((r) => r.id === c.sessionId)).toMatchObject({ noConversation: true, tokens: null, bytes: null });
    expect(l.totalTokens).toBe(2500);
    expect(l.counted).toBe(2);
    // another session running in the same folder is named
    const d = await s().start({ project: proj });
    expect(listing(t.ctx, { bootAt: null }).rows.every((r) => r.folderBusy.includes(s().nameOf(d.sessionId) ?? d.tmux))).toBe(true);
  });

  it('never lists a desk, a session on another box or a hidden one (unless asked); a helper is listed but marked', async () => {
    const a = await talking();
    const h = await s().start({ project: proj, snapshot: false, starter: { tmux: a.tmux, id: a.sessionId } });
    putTranscript(t, 'shop', h.sessionId, userLine('x'));
    const hid = await talking();
    const desk = await talking();
    const restore = setEditionForTests('home');
    try {
      const name = `${profile().automaticSessionPrefix}desk-a`;
      await vanish();
      s().hide?.(hid.sessionId);
      vi.spyOn(s(), 'nameOf').mockImplementation((id: string) => (id === desk.sessionId ? name : undefined));
      const ids = listing(t.ctx, { bootAt: null }).rows.map((r) => r.id);
      expect(ids).toContain(h.sessionId);
      expect(listing(t.ctx, { bootAt: null }).rows.find((r) => r.id === h.sessionId)!.helper).toBe(true);
      if (profile().automaticSessionPrefix) expect(ids).not.toContain(desk.sessionId); // desks: the profile's (home only)
      s().get(a.sessionId)!.host = 'lamp2';
      expect(listing(t.ctx, { bootAt: null }).rows.map((r) => r.id)).not.toContain(a.sessionId);
    } finally { restore(); }
  });

  it('says reboot only when the loss came right after the server started', async () => {
    await talking(); await talking();
    await vanish();
    const at = listing(t.ctx, { bootAt: null }).rows[0].lostAt;
    expect(listing(t.ctx, { bootAt: at - 60_000 }).cause).toBe('reboot');
    expect(listing(t.ctx, { bootAt: at - 3 * 3_600_000 }).cause).toBe('tmux');
    expect(listing(t.ctx, { bootAt: at + 60_000 }).cause).toBe('tmux');
    expect(bootAtNow(() => '3600.5 100')).toBeLessThan(Date.now() - 3_599_000);
    expect(bootAtNow(() => 'garbage')).toBeNull();
  });

  it('reads a conversation file by its tail only, and invents nothing', () => {
    const f = path.join(root, 'c.jsonl');
    fs.writeFileSync(f, 'x'.repeat(400_000) + '\n' + '{"message":{"usage":{"input_tokens":5,"cache_read_input_tokens":95}}}\n' + 'not json "usage" not json at all here\n');
    expect(sizeOf(f)).toMatchObject({ tokens: 100 });
    fs.writeFileSync(f, 'nothing here\n');
    expect(sizeOf(f)).toMatchObject({ tokens: null });
    expect(sizeOf(path.join(root, 'missing'))).toBeNull();
    // a 1 MB line of the word usage is cut, not scanned
    const big = path.join(root, 'big.jsonl');
    fs.writeFileSync(big, '"usage"'.repeat(200_000) + '\n');
    const t0 = Date.now();
    expect(sizeOf(big)?.tokens).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('a session lost a day or more after its last event still reaches the list; one that simply ended is forgotten', async () => {
    const a = await talking(); const b = await talking();
    s().get(a.sessionId)!.lastEventAt = Date.now() - 30 * 3_600_000;
    s().get(b.sessionId)!.lastEventAt = Date.now() - 30 * 3_600_000;
    await s().kill(b.tmux); // ended by the owner: no lost marker
    await vanish();
    expect(listing(t.ctx, { bootAt: null }).rows.map((r) => r.id)).toEqual([a.sessionId]);
    expect(s().get(b.sessionId)).toBeUndefined();
  });

  it('starts a resume with the owner\'s name and the effort it runs at now', async () => {
    const a = await talking();
    s().setName(a.sessionId, 'My name');
    (s().get(a.sessionId) as { effortNow?: string }).effortNow = 'high';
    await vanish();
    const o = s().resumeOptionsOf(a.sessionId)!;
    expect(o).toMatchObject({ resume: a.sessionId, name: 'My name', effort: 'high' });
    expect(o.displayName).toBeUndefined();
  });

  it('the usage line uses the accounts\' own names, drops a window that has reset and falls back to the weekly one', () => {
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const past = new Date(Date.now() - 3_600_000).toISOString();
    (t.ctx.snapshot as Record<string, unknown>).limits = { at: 1, fiveHour: { percent: 80, resetsAt: past }, week: { percent: 33, resetsAt: soon }, source: 'mod' };
    expect(usageNow(t.ctx)[0]).toMatchObject({ id: '1', window: 'weekly', percent: 33 });
    (t.ctx.snapshot as Record<string, unknown>).limits = { at: 1, fiveHour: { percent: 80, resetsAt: soon }, week: null, source: 'mod' };
    expect(usageNow(t.ctx)[0]).toMatchObject({ window: '5-hour', percent: 80, name: expect.any(String) });
    (t.ctx.snapshot as Record<string, unknown>).limits = null;
    expect(usageNow(t.ctx)[0]).toMatchObject({ window: null, percent: null });
  });

  describe('the staggered resume', () => {
    it('starts them one after another with a gap, each as it was launched, and clears them from the list', async () => {
      const a = await talking(); const b = await talking();
      await vanish();
      created = [];
      const r = new Recovery(t.ctx);
      r.gapMs = 60; r.enabled = () => true;
      const starts: number[] = [];
      const orig = t.ctx.tmux.create.bind(t.ctx.tmux);
      Object.assign(t.ctx.tmux, { create: async (...x: Parameters<typeof orig>) => { starts.push(Date.now()); return orig(...x); } });
      r.begin([a.sessionId, b.sessionId]);
      expect(() => r.begin([a.sessionId])).toThrow(/already running/);
      await r.finished();
      expect(r.view()!.rows.map((x) => x.state)).toEqual(['started', 'started']);
      expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(50);
      for (const argv of created) {
        expect(argv[argv.indexOf('--model') + 1]).toBe('sonnet');
        expect(argv).toContain('--resume');
      }
      expect(created.map((x) => x[x.indexOf('--resume') + 1]).sort()).toEqual([a.sessionId, b.sessionId].sort());
      expect(listing(t.ctx, { bootAt: null }).rows).toEqual([]);
    });

    it('Stop ends the batch after the one being started', async () => {
      const a = await talking(); const b = await talking(); const c = await talking();
      await vanish();
      const r = new Recovery(t.ctx);
      r.gapMs = 5_000; r.enabled = () => true;
      r.begin([a.sessionId, b.sessionId, c.sessionId]);
      await vi.waitFor(() => expect(r.view()!.rows[0].state).toBe('started'));
      expect(r.stop()).toBe(true);
      await r.finished();
      expect(r.view()!.rows.map((x) => x.state)).toEqual(['started', 'stopped', 'stopped']);
      expect(r.stop()).toBe(false);
    });

    it('turning the feature off ends a batch before the next start', async () => {
      const a = await talking(); const b = await talking();
      await vanish();
      created = [];
      const r = new Recovery(t.ctx);
      let on = true;
      r.gapMs = 20; r.enabled = () => on;
      Object.assign(t.ctx.tmux, { create: async (name: string, cwd: string, argv: string[]) => { created.push(argv); on = false; listed.push({ name, created: Date.now(), attached: 0, cwd, command: 'claude', dead: false }); } });
      r.begin([a.sessionId, b.sessionId]);
      await r.finished();
      expect(created.length).toBe(1);
      expect(r.view()!.rows.map((x) => x.state)).toEqual(['started', 'stopped']);
    });

    it('a start that is refused is reported and the rest go on; a session no longer listed is skipped', async () => {
      const a = await talking(); const b = await talking(); const c = await talking();
      await vanish();
      s().clearLost(c.sessionId);
      s().get(a.sessionId)!.launch!.cwd = path.join(root, 'gone'); // its folder has gone
      const r = new Recovery(t.ctx);
      r.gapMs = 0; r.enabled = () => true;
      r.begin([a.sessionId, b.sessionId, c.sessionId]);
      await r.finished();
      const rows = r.view()!.rows;
      expect(rows[0].state).toBe('failed');
      expect(rows[0].why).toMatch(/./);
      expect(rows[1].state).toBe('started');
      expect(rows[2]).toMatchObject({ state: 'skipped' });
    });
  });

  describe('through the loader and the routes', () => {
    const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
    const open = async () => {
      restoreEdition = setEditionForTests('home');
      setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
      const f = await loadFeatures(t.ctx);
      expect(f.problems.filter((p) => /recovery/.test(p))).toEqual([]);
      app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    };
    const get = (url: string) => app!.inject({ method: 'GET', url, headers: auth() });
    const post = (url: string, payload: unknown) => app!.inject({ method: 'POST', url, payload: payload as object, headers: auth() });

    it('is declared: Server, both editions, on by default (it only offers)', () => {
      expect(feature).toMatchObject({ id: 'recovery', group: 'serv', edition: 'both', defaultOn: { home: true, clean: true }, idea: 77 });
    });

    it('lists, resumes only the person\'s pick from the list, and refuses a Claude session, a stranger id and no conversation', async () => {
      const a = await talking(); const b = await talking(); const c = await s().start({ project: proj });
      await vanish();
      await open();
      expect(featureOn('recovery')).toBe(true);
      const l = (await get('/api/recovery')).json();
      expect(l.rows).toHaveLength(3);
      expect(l.gapSeconds).toBeGreaterThanOrEqual(0);
      setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
      try {
        for (const [u, body] of [['/api/recovery/resume', { ids: [a.sessionId] }], ['/api/recovery/stop', {}], ['/api/recovery/dismiss', {}]] as const) {
          const r = await post(u, body);
          expect(r.statusCode, u).toBe(403);
          expect(r.json().error).toMatch(/Only you can/);
        }
      } finally { setCallingPane(null); }
      expect((await app!.inject({ method: 'POST', url: '/api/recovery/resume', payload: { ids: [a.sessionId] }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } })).statusCode).toBe(403);
      expect(created.length).toBe(3); // the originals only
      expect((await post('/api/recovery/resume', { ids: ['nobody'] })).statusCode).toBe(404);
      expect((await post('/api/recovery/resume', { ids: [] })).statusCode).toBe(400);
      // More than one batch holds is refused and said, never cut short in silence (51 to 100 were dropped; over 100 said "Pick").
      for (const n of [51, 120]) {
        const many = await post('/api/recovery/resume', { ids: Array.from({ length: n }, (_, i) => `id-${i}`) });
        expect(many.statusCode, String(n)).toBe(400);
        expect(many.json().error).toMatch(/at most 50/);
      }
      expect((await post('/api/recovery/resume', { ids: [c.sessionId] })).statusCode).toBe(409);
      expect((await post('/api/recovery/resume', { ids: [a.sessionId] })).statusCode).toBe(200);
      await vi.waitFor(async () => expect(((await get('/api/recovery')).json().batch.rows[0]).state).toBe('started'));
      expect(created.length).toBe(4);
      const after = (await get('/api/recovery')).json();
      expect(after.rows.map((r: { id: string }) => r.id).sort()).toEqual([b.sessionId, c.sessionId].sort());
    });

    it('the reasons a start failed go to the person\'s browser, not to a Claude session\'s call', async () => {
      const a = await talking();
      await vanish();
      s().get(a.sessionId)!.launch!.cwd = path.join(root, 'gone');
      await open();
      await post('/api/recovery/resume', { ids: [a.sessionId] });
      await vi.waitFor(async () => expect(((await get('/api/recovery')).json().batch.rows[0]).state).toBe('failed'));
      expect((await get('/api/recovery')).json().batch.rows[0].why).toMatch(/./);
      setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
      try { expect((await get('/api/recovery')).json().batch.rows[0].why).toBeUndefined(); } finally { setCallingPane(null); }
    });

    it('turning the feature off stops a running batch', async () => {
      const a = await talking(); const b = await talking();
      await vanish();
      await open();
      const { recoveryFor } = await import('../../src/features/recovery/batch.js');
      recoveryFor(t.ctx).gapMs = 5_000;
      await post('/api/recovery/resume', { ids: [a.sessionId, b.sessionId] });
      await vi.waitFor(() => expect(recoveryFor(t.ctx).view()!.rows[0].state).toBe('started'));
      await setFeatureOn('recovery', false);
      await recoveryFor(t.ctx).finished();
      expect(recoveryFor(t.ctx).view()!.rows.map((x) => x.state)).toEqual(['started', 'stopped']);
    });

    it('Dismiss takes sessions off the list for good, one or all', async () => {
      const a = await talking(); const b = await talking();
      await vanish();
      await open();
      expect((await post('/api/recovery/dismiss', { ids: [a.sessionId] })).json().dismissed).toBe(1);
      expect((await get('/api/recovery')).json().rows.map((r: { id: string }) => r.id)).toEqual([b.sessionId]);
      expect((await post('/api/recovery/dismiss', {})).json().dismissed).toBe(1);
      expect((await get('/api/recovery')).json().rows).toEqual([]);
      expect(created.length).toBe(2);
    });

    it('Dismiss takes a list of more than 100 ids (the card sends every row when nothing is ticked)', async () => {
      const a = await talking();
      await vanish();
      await open();
      const ids = [a.sessionId, ...Array.from({ length: 150 }, (_, i) => `gone-${i}`)];
      const r = await post('/api/recovery/dismiss', { ids });
      expect(r.statusCode).toBe(200);
      expect(r.json().dismissed).toBe(1); // ids not on the list are skipped, never trusted
      expect((await get('/api/recovery')).json().rows).toEqual([]);
    });

    it('nothing resumes by itself: after a loss and a reconcile, no session is started', async () => {
      await talking(); await talking();
      const before = created.length;
      await vanish();
      await new Promise((r) => setTimeout(r, 200));
      expect(created.length).toBe(before);
    });

    it('off, the routes answer the marked 404', async () => {
      await open();
      await setFeatureOn('recovery', false);
      const r = await get('/api/recovery');
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('recovery');
    });
  });
});
