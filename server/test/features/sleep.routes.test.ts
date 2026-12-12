import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import upNextRoutes from '../../src/routes/upNext.js';
import handoffRoutes from '../../src/routes/handoffs.js';
import { upNext } from '../../src/services/upNext.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { feature } from '../../src/features/sleep/index.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';

// Sleep through the feature loader and its routes: declared as the contract asks, off answers the marked 404, on it works,
// and only the person sleeps, wakes or pins.   cd server && NODE_ENV=test npx vitest run test/features/sleep.routes.test.ts
const IDLE = '\nsome output\n\n────────────────────────────────────────\n❯ \n────────────────────────────────────────\n  ? for shortcuts';

describe('Sleep through the loader and the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let proj: string;
  let restoreEdition: (() => void) | null = null;
  const killed: string[] = [];
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: auth() });

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsleepr-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, '.codeworks'), { recursive: true });
    t = makeCtx([root]);
    let n = 0;
    Object.assign(t.ctx.tmux, {
      nextName: async () => `cw-shop-${++n}`, create: async () => undefined, kill: async (x: string) => { killed.push(x); },
      tmux: async () => '', list: async () => [], screen: async () => IDLE, has: async () => true, sendKeys: async () => undefined, paste: async () => undefined,
    });
    t.ctx.sessions.panePidOf = async () => process.pid;
    restoreEdition = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /sleep/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, upNextRoutes, handoffRoutes, f.routes]);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  afterEach(() => setCallingPane(null));

  /** A session of the owner's that has said something and finished a turn, an hour idle. */
  const ordinary = async () => {
    const a = await t.ctx.sessions.start({ project: proj, snapshot: false });
    putTranscript(t, 'shop', a.sessionId, userLine('hello'));
    t.ctx.sessions.ingest({ ts: Date.now() - 3_600_000, session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: { background_tasks: [] } });
    const v = t.ctx.sessions.get(a.sessionId)!;
    v.since = v.lastEventAt = v.turnEndedAt = Date.now() - 3_600_000;
    return a;
  };

  it('is declared as the contract asks: Sessions and cost, both editions, off at home and in clean', () => {
    expect(feature).toMatchObject({ id: 'sleep', group: 'sess', edition: 'both', defaultOn: { home: false, clean: false }, idea: 82 });
    expect(feature.stores?.every((s) => s.perProject === false)).toBe(true);
    expect(feature.settings?.defaults.auto).toBe(false); // the timer is the owner's separate yes
  });

  it('off (the default): every route answers the marked 404', async () => {
    expect(featureOn('sleep')).toBe(false);
    const r = await get('/api/sleep');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('sleep');
    expect((await post('/api/sleep/now', { id: 'x' })).statusCode).toBe(404);
  });

  it('on: the status says what Sleep now will do before it does it; the person sleeps, pins and wakes', async () => {
    await setFeatureOn('sleep', true);
    const a = await ordinary();
    const st = (await get(`/api/sleep?id=${a.sessionId}`)).json();
    expect(st.session).toMatchObject({ id: a.sessionId, canSleep: true });
    expect(st.session.text).toMatch(/closes Claude Code in it/);
    expect(st.session.text).toMatch(/re-reads the whole conversation/);
    expect(st.settings).toEqual({ auto: false, idleMinutes: 30, memoryUnderPercent: null });
    // pinned: it stays awake and says why
    expect((await post('/api/sleep/pin', { id: a.sessionId, pinned: true })).json().pinned).toEqual([a.sessionId]);
    const pinned = (await get(`/api/sleep?id=${a.sessionId}`)).json().session;
    expect(pinned).toMatchObject({ canSleep: false, why: 'pinned' });
    const refused = await post('/api/sleep/now', { id: a.sessionId });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/pinned awake/);
    expect(killed).toEqual([]);
    await post('/api/sleep/pin', { id: a.sessionId, pinned: false });
    expect((await post('/api/sleep/now', { id: a.sessionId })).json()).toEqual({ ok: true });
    expect(killed).toEqual([a.tmux]);
    expect((await get('/api/sleep')).json().asleep).toMatchObject([{ id: a.sessionId, auto: false }]);
    const woke = await post('/api/sleep/wake', { id: a.sessionId });
    expect(woke.json()).toMatchObject({ ok: true, tmux: expect.stringMatching(/^cw-shop-/) });
    expect((await get('/api/sleep')).json().asleep).toEqual([]);
    expect((await post('/api/sleep/wake', { id: a.sessionId })).statusCode).toBe(404); // not asleep any more
  });

  it('only the person sleeps, wakes or pins: a Claude session, no stamp or no token is refused', async () => {
    const a = await ordinary();
    for (const [url, body] of [['/api/sleep/now', { id: a.sessionId }], ['/api/sleep/wake', { id: a.sessionId }], ['/api/sleep/pin', { id: a.sessionId, pinned: true }]] as const) {
      setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
      try {
        const r = await post(url, body);
        expect(r.statusCode, url).toBe(403);
        expect(r.json().error).toMatch(/Only you can/);
      } finally { setCallingPane(null); }
      expect((await app.inject({ method: 'POST', url, payload: body })).statusCode, `${url} no login`).toBe(401);
      expect((await app.inject({ method: 'POST', url, payload: body, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } })).statusCode, `${url} no stamp`).toBe(403);
      expect((await app.inject({ method: 'POST', url, payload: body, headers: { cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' } })).statusCode, `${url} no csrf`).toBe(403);
    }
    expect(t.ctx.sessions.get(a.sessionId)!.asleep).toBeUndefined();
  });

  it('Up next records who lined a job up: the person\'s browser sets byPerson, a Claude session\'s call does not', async () => {
    const a = await ordinary();
    const jobs = () => upNext(t.ctx).read(upNext(t.ctx).fileOf(t.ctx.sessions.get(a.sessionId)!)!).jobs;
    expect((await post(`/api/sessions/${a.sessionId}/up-next`, { text: 'from the person' })).statusCode).toBe(200);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    try { expect((await post(`/api/sessions/${a.sessionId}/up-next`, { text: 'from a session' })).statusCode).toBe(200); } finally { setCallingPane(null); }
    const noStamp = await app.inject({ method: 'POST', url: `/api/sessions/${a.sessionId}/up-next`, payload: { text: 'no stamp' }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
    expect(noStamp.statusCode).toBe(200);
    expect(jobs().map((j) => [j.text, j.byPerson === true])).toEqual([['from the person', true], ['from a session', false], ['no stamp', false]]);
  });

  it('the person\'s change to their own job keeps the mark', async () => {
    const a = await ordinary();
    const jobs = () => upNext(t.ctx).read(upNext(t.ctx).fileOf(t.ctx.sessions.get(a.sessionId)!)!).jobs;
    const j = (await post(`/api/sessions/${a.sessionId}/up-next`, { text: 'mine' })).json().job;
    expect(jobs().find((x) => x.id === j.id)?.byPerson).toBe(true);
    const r = await app.inject({ method: 'PUT', url: `/api/sessions/${a.sessionId}/up-next/${j.id}`, payload: { text: 'mine, edited' }, headers: auth() });
    expect(r.statusCode).toBe(200);
    expect(jobs().find((x) => x.id === j.id)).toMatchObject({ text: 'mine, edited', byPerson: true });
  });

  describe('a job the person lined up is changed only from the person\'s browser', () => {
    const asSession = async <T>(f: () => Promise<T>) => { setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' })); try { return await f(); } finally { setCallingPane(null); } };
    const setup = async () => {
      const a = await ordinary();
      const u = upNext(t.ctx);
      const file = () => u.fileOf(t.ctx.sessions.get(a.sessionId)!)!;
      const jobs = () => u.read(file()).jobs;
      const mine = (await post(`/api/sessions/${a.sessionId}/up-next`, { text: 'mine', paused: true })).json().job as { id: string };
      const other = (await post(`/api/sessions/${a.sessionId}/up-next`, { text: 'other' })).json().job as { id: string };
      expect(jobs().find((x) => x.id === mine.id)?.byPerson).toBe(true);
      return { a, u, file, jobs, mine, other };
    };
    /** Each change route, as [method, path after the job id, body]. Retry needs a failed job: set below. */
    const ROUTES = [
      ['PUT', '', { text: 'rewritten by a session' }],
      ['POST', '/pause', { paused: false }],
      ['POST', '/pause', { paused: true }],
      ['POST', '/move', { to: 1 }],
      ['POST', '/retry', {}],
      ['DELETE', '', undefined],
    ] as const;
    const call = (sid: string, jid: string, method: string, tail: string, body: unknown, headers: Record<string, string>) =>
      app.inject({ method: method as 'PUT', url: `/api/sessions/${sid}/up-next/${jid}${tail}`, ...(body === undefined ? {} : { payload: body as object }), headers });
    const failIt = (s: { u: ReturnType<typeof upNext>; file: () => string }, jid: string) => {
      const data = s.u.read(s.file());
      const j = data.jobs.find((x) => x.id === jid)!;
      j.status = 'failed'; j.error = 'test';
      (s.u as unknown as { write: (f: string, d: unknown) => void }).write(s.file(), data);
    };

    it('a Claude session gets 403 on edit, pause, resume, move, retry and delete, and the job is untouched', async () => {
      const s = await setup();
      failIt(s, s.mine.id); // so retry has something to retry
      const before = JSON.stringify(s.jobs());
      for (const [method, tail, body] of ROUTES) {
        const r = await asSession(() => call(s.a.sessionId, s.mine.id, method, tail, body, auth()));
        expect(r.statusCode, `${method} ${tail}`).toBe(403);
        expect(r.json().error, `${method} ${tail}`).toMatch(/Only you can change a job you lined up/);
      }
      expect(JSON.stringify(s.jobs())).toBe(before);
    });

    it('fails closed: no device stamp, no CSRF token or not through Apache is refused the same way', async () => {
      const s = await setup();
      failIt(s, s.mine.id);
      const bad: Record<string, Record<string, string>> = {
        'no stamp': { cookie: t.cookie, 'x-csrf-token': t.csrf },
        'no csrf': { cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' },
        'not via apache': { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET },
      };
      const before = JSON.stringify(s.jobs());
      for (const [why, headers] of Object.entries(bad)) for (const [method, tail, body] of ROUTES) {
        expect((await call(s.a.sessionId, s.mine.id, method, tail, body, headers)).statusCode, `${why}: ${method} ${tail}`).toBe(403);
      }
      expect(JSON.stringify(s.jobs())).toBe(before);
      // no login at all never reaches the route
      expect((await call(s.a.sessionId, s.mine.id, 'DELETE', '', undefined, {})).statusCode).toBe(401);
    });

    it('the person still edits, pauses, resumes, moves, retries and deletes it', async () => {
      const s = await setup();
      const go = (method: string, tail: string, body: unknown) => call(s.a.sessionId, s.mine.id, method, tail, body, auth());
      expect((await go('PUT', '', { text: 'mine, edited' })).statusCode).toBe(200);
      expect((await go('POST', '/pause', { paused: false })).json().job).toMatchObject({ paused: false, byPerson: true });
      expect((await go('POST', '/pause', { paused: true })).json().job).toMatchObject({ paused: true, byPerson: true });
      expect((await go('POST', '/move', { to: 1 })).statusCode).toBe(200);
      expect(s.jobs().filter((j) => j.status !== 'sent').map((j) => j.id)).toEqual([s.other.id, s.mine.id]);
      failIt(s, s.mine.id);
      expect((await go('POST', '/retry', {})).json().job).toMatchObject({ status: 'waiting', byPerson: true });
      expect((await go('DELETE', '', undefined)).statusCode).toBe(200);
      expect(s.jobs().find((j) => j.id === s.mine.id)).toBeUndefined();
    });

    it('a session still changes a job a session lined up (the mark-free kind), and its changes leave no mark', async () => {
      const s = await setup();
      const own = (await asSession(() => post(`/api/sessions/${s.a.sessionId}/up-next`, { text: 'a session\'s own' }))).json().job as { id: string };
      expect(s.jobs().find((j) => j.id === own.id)?.byPerson).toBeUndefined();
      const go = (method: string, tail: string, body: unknown) => asSession(() => call(s.a.sessionId, own.id, method, tail, body, auth()));
      expect((await go('PUT', '', { text: 'edited by the session' })).statusCode).toBe(200);
      expect((await go('POST', '/pause', { paused: true })).statusCode).toBe(200);
      expect((await go('POST', '/pause', { paused: false })).statusCode).toBe(200);
      expect((await go('POST', '/move', { to: 0 })).statusCode).toBe(200);
      failIt(s, own.id);
      expect((await go('POST', '/retry', {})).statusCode).toBe(200);
      expect(s.jobs().find((j) => j.id === own.id)).toMatchObject({ text: 'edited by the session' });
      expect(s.jobs().find((j) => j.id === own.id)?.byPerson).toBeUndefined();
      expect((await go('DELETE', '', undefined)).statusCode).toBe(200);
      // the person's job sat through all of it untouched
      expect(s.jobs().find((j) => j.id === s.mine.id)).toMatchObject({ text: 'mine', paused: true, byPerson: true });
    });

    it('a session\'s change to the Temp space request is allowed and takes its mark off', async () => {
      const s = await setup();
      const v = t.ctx.sessions.get(s.a.sessionId)!;
      const req = s.u.add(v, { text: 'clean up your temp files' }, { tempCleanup: true });
      expect(s.jobs().find((j) => j.id === req.id)?.tempCleanup).toBe(true);
      const r = await asSession(() => call(s.a.sessionId, req.id, 'PUT', '', { text: 'something else' }, auth()));
      expect(r.statusCode).toBe(200);
      const after = s.jobs().find((j) => j.id === req.id)!;
      expect(after.text).toBe('something else');
      expect(after.tempCleanup).toBeUndefined();
      expect(after.byPerson).toBeUndefined();
    });

    describe('a handoff carrying on (POST /handoff/continued) moves the person\'s jobs only from the person\'s browser', () => {
      const handedOff = async () => {
        const s = await setup();
        // setup's two jobs are both the person's ('mine' paused, 'other' waiting); add a failed one of the person's and a session's own, failed
        const v = t.ctx.sessions.get(s.a.sessionId)!;
        const minesFailed = s.u.add(v, { text: 'mine, failed' }, { byPerson: true });
        failIt(s, minesFailed.id);
        const own = s.u.add(v, { text: 'a session\'s own' });
        failIt(s, own.id);
        t.ctx.sessions.setHandoff(s.a.sessionId, { file: path.join(proj, '.codeworks', 'handoff-2026-11-09-2200.md'), askedAt: Date.now(), writtenAt: Date.now() });
        const b = await ordinary();
        const jobsOf = (id: string) => upNext(t.ctx).read(upNext(t.ctx).fileOf(t.ctx.sessions.get(id)!)!).jobs;
        return { ...s, b, jobsOf, minesFailed };
      };
      const carry = (from: string, to: string, headers: Record<string, string>) => app.inject({ method: 'POST', url: `/api/sessions/${from}/handoff/continued`, payload: { to }, headers });

      it('from a Claude session: the person\'s jobs stay in the old session, still marked; the rest move; the answer says why', async () => {
        const h = await handedOff();
        const r = await asSession(() => carry(h.a.sessionId, h.b.sessionId, auth()));
        expect(r.statusCode, r.body).toBe(200);
        expect(r.json().jobs).toEqual({ moved: 1, left: 3, yours: 3 });
        expect(h.jobsOf(h.a.sessionId).map((j) => [j.id, j.byPerson === true])).toEqual([[h.mine.id, true], [h.other.id, true], [h.minesFailed.id, true]]);
        expect(h.jobsOf(h.b.sessionId).map((j) => [j.text, j.status, j.byPerson === true])).toEqual([["a session's own", 'failed', false]]);
        // and so they can't be edited or deleted in the new session, nor in the old one
        expect((await asSession(() => call(h.a.sessionId, h.mine.id, 'DELETE', '', undefined, auth()))).statusCode).toBe(403);
      });

      it('fails closed: no device stamp leaves them too', async () => {
        const h = await handedOff();
        const r = await carry(h.a.sessionId, h.b.sessionId, { cookie: t.cookie, 'x-csrf-token': t.csrf });
        expect(r.statusCode, r.body).toBe(200);
        expect(r.json().jobs).toMatchObject({ moved: 1, yours: 3 });
        expect(h.jobsOf(h.a.sessionId).every((j) => j.byPerson === true)).toBe(true);
      });

      it('from the person\'s browser: every job moves, and the person\'s keep their mark (waiting and failed alike)', async () => {
        const h = await handedOff();
        const r = await carry(h.a.sessionId, h.b.sessionId, auth());
        expect(r.statusCode, r.body).toBe(200);
        expect(r.json().jobs).toEqual({ moved: 4, left: 0 });
        expect(h.jobsOf(h.a.sessionId)).toEqual([]);
        expect(h.jobsOf(h.b.sessionId).map((j) => [j.text, j.status, j.byPerson === true])).toEqual([
          ['mine', 'waiting', true], ['other', 'waiting', true], ['mine, failed', 'failed', true], ["a session's own", 'failed', false],
        ]);
        // in the new session they are still the person's: a session is refused there
        const moved = h.jobsOf(h.b.sessionId).find((j) => j.text === 'mine')!;
        expect((await asSession(() => call(h.b.sessionId, moved.id, 'PUT', '', { text: 'x' }, auth()))).statusCode).toBe(403);
      });
    });

    it('an unknown job still answers 404 to a session, not 403', async () => {
      const s = await setup();
      expect((await asSession(() => call(s.a.sessionId, 'j99999', 'PUT', '', { text: 'x' }, auth()))).statusCode).toBe(404);
    });
  });

  it('plain errors for bad input', async () => {
    expect((await post('/api/sleep/now', {})).statusCode).toBe(400);
    expect((await post('/api/sleep/pin', { id: 'nobody', pinned: true })).statusCode).toBe(404);
    const a = await ordinary();
    expect((await post('/api/sleep/pin', { id: a.sessionId, pinned: 'yes' })).statusCode).toBe(400);
    expect((await post('/api/sleep/wake', { id: a.sessionId, text: 'x'.repeat(20_001) })).statusCode).toBe(400);
  });

  it('turned off again, a sleeping session counts as ended and the routes stop', async () => {
    await setFeatureOn('sleep', true);
    const a = await ordinary();
    expect((await post('/api/sleep/now', { id: a.sessionId })).json()).toEqual({ ok: true });
    expect(t.ctx.sessions.get(a.sessionId)!.asleep).toBeTruthy();
    const job = (await post(`/api/sessions/${a.sessionId}/up-next`, { text: 'lined up while it slept' })).json().job;
    const list = () => upNext(t.ctx).read(upNext(t.ctx).fileOf(t.ctx.sessions.get(a.sessionId)!)!);
    const started = t.ctx.sessions.list().length;
    expect(list().endedSeen).toBeUndefined(); // asleep, not ended
    await setFeatureOn('sleep', false); // through the switch, with a real sleeping session
    await upNext(t.ctx).check();
    // off: Up next takes it as ended (its end is noted, as for any ended session) and nothing starts it to send the job,
    // which waits as the person's own say-so for the next start
    expect(list().endedSeen).toEqual(expect.any(Number));
    expect(list().jobs.find((j) => j.id === job.id)).toMatchObject({ status: 'waiting' });
    expect(t.ctx.sessions.list().length).toBe(started);
    expect((await get('/api/sleep')).statusCode).toBe(404);
  });
});
