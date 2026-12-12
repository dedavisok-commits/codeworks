import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { checkOf } from '../../src/features/handoff-check/hold.js';
import { featureOn, loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { FIX_START } from '../../src/features/handoff-check/words.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The handoff check through the loader and the routes: off answers the marked 404, on it reads, and only the person clears a held handoff.
describe('Handoff check routes', () => {
  let pasted: string[] = [];
  let t: TestCtx; let app: FastifyInstance; let dir: string; let restore: () => void;
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: auth() });
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhcr-'));
    fs.mkdirSync(path.join(dir, '.codeworks'));
    t = makeCtx([]);
    pasted = [];
    let text = '';
    Object.assign(t.ctx.tmux, {
      has: async () => true, tmux: async () => '', list: async () => [],
      screen: async () => `out\n${'─'.repeat(40)}\n❯ ${text}\n${'─'.repeat(40)}\n  ? for shortcuts`,
      paste: async (_n: string, x: string) => { text += x; pasted.push(x); }, sendKeys: async (_n: string, keys: string[]) => { if (keys.includes('Enter')) text = ''; },
    });
    restore = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /handoff-check/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  });
  afterEach(async () => { setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });

  /** The version of the file the person's window shows (mtime and size from the findings on the record). */
  const ver = (id: string) => { const c = (t.ctx.sessions.get(id)!.handoff!.check) ?? JSON.parse(JSON.stringify({})); return { mtime: c.mtime as number, size: c.size as number }; };

  function held() {
    const id = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: 's', payload: { hook_event_name: 'session_start', cwd: dir } });
    const file = path.join(dir, '.codeworks', 'handoff-2026-10-18-1000.md');
    fs.writeFileSync(file, '# Handoff\nnothing much\n');
    const tmux = `cw-demo-${id.slice(0, 4)}`;
    (t.ctx.sessions as unknown as { tmuxMap: Record<string, string> }).tmuxMap[tmux] = id;
    Object.assign(t.ctx.sessions.get(id)!, { cwd: dir, tmux, status: 'idle' });
    t.ctx.sessions.setHandoff(id, { file, askedAt: Date.now() - 60_000, writtenAt: Date.now(), mode: 'fresh' });
    checkOf(t.ctx, t.ctx.sessions.get(id)!); // the service's look, so the record carries the findings the window shows
    return id;
  }

  it('on by default; reads the findings; only the person can clear anyway', async () => {
    expect(featureOn('handoff-check')).toBe(true);
    const id = held();
    const r = (await get(`/api/handoff-check?session=${id}`)).json();
    expect(r.check.blocks.join(' ')).toMatch(/too short/);
    expect((await get('/api/handoff-check?session=nobody')).statusCode).toBe(404);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    try {
      const no = await post('/api/handoff-check/override', { session: id, ...ver(id) });
      expect((await post('/api/handoff-check/fix', { session: id, ...ver(id) })).statusCode).toBe(403);
      expect(pasted).toEqual([]);
      expect(no.statusCode).toBe(403);
      expect(no.json().error).toMatch(/Only you can/);
    } finally { setCallingPane(null); }
    expect((await app.inject({ method: 'POST', url: '/api/handoff-check/override', payload: { session: id, ...ver(id) }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } })).statusCode).toBe(403);
    expect(t.ctx.sessions.get(id)!.handoff!.check!.override).toBeUndefined();
    expect((await post('/api/handoff-check/override', { session: id, ...ver(id) })).json()).toEqual({ ok: true });
    expect(t.ctx.sessions.get(id)!.handoff!.check!.override).toBe(true);
    expect((await post('/api/handoff-check/override', { session: 'nobody' })).statusCode).toBe(404);
  });

  it('Ask Claude to fix it types the message from the server, records the press, and is refused for a stale version or a handoff no longer waiting', async () => {
    const id = held();
    const v = ver(id);
    expect((await post('/api/handoff-check/fix', { session: id, mtime: v.mtime + 1, size: v.size })).statusCode).toBe(409);
    expect(pasted).toEqual([]);
    const r = await post('/api/handoff-check/fix', { session: id, ...v });
    expect(r.json()).toEqual({ ok: true });
    expect(pasted).toHaveLength(1);
    expect(pasted[0].startsWith(FIX_START)).toBe(true);
    expect(pasted[0]).toMatch(/too short/);
    expect(t.ctx.sessions.get(id)!.handoff!.check!.fixAts).toHaveLength(1);
    // it did not count as the person typing
    expect(t.ctx.sessions.get(id)!.handoff!.saidAt).toBeUndefined();
    // a handoff that failed, was done or is a day old is no longer waiting: both buttons answer 409 with the reason
    for (const mutate of [(h: Record<string, unknown>) => ({ ...h, fresh: { state: 'failed', at: 1, why: 'x' } }), (h: Record<string, unknown>) => ({ ...h, fresh: { state: 'done', at: 1 } }), (h: Record<string, unknown>) => ({ ...h, askedAt: Date.now() - 25 * 3_600_000 }), (h: Record<string, unknown>) => ({ ...h, mode: 'new' })]) {
      const sid = held();
      const ver2 = ver(sid);
      t.ctx.sessions.setHandoff(sid, mutate(t.ctx.sessions.get(sid)!.handoff!));
      for (const url of ['/api/handoff-check/override', '/api/handoff-check/fix']) {
        const x = await post(url, { session: sid, ...ver2 });
        expect(x.statusCode, url).toBe(409);
        expect(x.json().error).toMatch(/no longer waiting/);
      }
    }
  });

  it('Ask Claude to fix it never carries the owner\'s unsent words along, waits for an idle session, and a failed send takes back only its own press', async () => {
    const id = held();
    const v = ver(id);
    const box = (draft: string) => `out\n${'─'.repeat(40)}\n❯ ${draft}\n${'─'.repeat(40)}\n  ? for shortcuts`;
    const orig = t.ctx.tmux.screen.bind(t.ctx.tmux);
    Object.assign(t.ctx.tmux, { screen: async () => box('half a sentence I was typing') });
    const r1 = await post('/api/handoff-check/fix', { session: id, ...v });
    expect(r1.statusCode).toBe(409);
    expect(r1.json().error).toMatch(/unsent words/);
    Object.assign(t.ctx.tmux, { screen: async () => 'Do you want to proceed?\n❯ 1. Yes\n  2. No' });
    expect((await post('/api/handoff-check/fix', { session: id, ...v })).statusCode).toBe(409);
    expect(pasted).toEqual([]);
    expect(t.ctx.sessions.get(id)!.handoff!.check!.fixAts).toBeUndefined(); // refused before anything was recorded
    Object.assign(t.ctx.tmux, { screen: orig });
    t.ctx.sessions.get(id)!.status = 'working';
    const r2 = await post('/api/handoff-check/fix', { session: id, ...v });
    expect(r2.statusCode).toBe(409);
    expect(r2.json().error).toMatch(/not idle/);
    t.ctx.sessions.get(id)!.status = 'idle';
    // a send that fails: only this press comes off the record as it is now, an earlier press stays
    const h = t.ctx.sessions.get(id)!.handoff!;
    t.ctx.sessions.setHandoff(id, { ...h, check: { ...h.check!, fixAts: [111] } });
    Object.assign(t.ctx.tmux, { paste: async () => { throw new Error('tmux said no'); } });
    expect((await post('/api/handoff-check/fix', { session: id, ...v })).statusCode).toBe(500);
    expect(t.ctx.sessions.get(id)!.handoff!.check!.fixAts).toEqual([111]);
  });

  it('Clear anyway names the version the person saw: a rewritten file is a 409 and takes the override away', async () => {
    const id = held();
    const v = ver(id);
    fs.writeFileSync(path.join(dir, '.codeworks', 'handoff-2026-10-18-1000.md'), '# Handoff\nstill nothing much\n');
    const later = new Date(Date.now() + 9000); fs.utimesSync(path.join(dir, '.codeworks', 'handoff-2026-10-18-1000.md'), later, later);
    const r = await post('/api/handoff-check/override', { session: id, ...v });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/file changed/);
    expect(t.ctx.sessions.get(id)!.handoff!.check!.override).toBeUndefined();
  });

  it('off, the routes answer the marked 404', async () => {
    await setFeatureOn('handoff-check', false);
    const r = await get('/api/handoff-check?session=x');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('handoff-check');
  });
});
