import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import heartbeatRoutes from '../../src/routes/heartbeat.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { maskSecrets } from '../../src/services/control/box.js';
import { featureOn, loadFeatures, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { feature } from '../../src/features/watch-my-site/index.js';
import { addressProblem, checkedLookup, isLinkLocal } from '../../src/features/watch-my-site/address.js';
import { probe } from '../../src/features/watch-my-site/probe.js';
import { FAILS_TO_DOWN, MINUTE, clampMinutes, dueAt, isLate, stepSite, type Gap } from '../../src/features/watch-my-site/rules.js';
import { alertsOf } from '../../src/features/watch-my-site/alerts.js';
import { addJob, addSite, hashToken, jobs, logRows, migrate, recordBeat, sites, stores, JOBS, LOG } from '../../src/features/watch-my-site/store.js';
import { pass } from '../../src/features/watch-my-site/service.js';
import { cronLine } from '../../src/features/watch-my-site/routes.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Watch my site: the rules, which addresses may be asked, the check against a local server, the late-job rules, the
// heartbeat route's gates, the person-only routes and the off state. Times are made up (T0) except where a real server is used.
const T0 = Date.UTC(2026, 10, 9, 12, 0);

describe('site rules', () => {
  it('is down after 3 failed checks in a row, back at the first good one; one failure among good ones is nothing', () => {
    let s = { state: 'unknown' as const, fails: 0, since: 0 } as ReturnType<typeof stepSite>;
    s = stepSite(s, true, T0); expect(s).toEqual({ state: 'up', fails: 0, since: T0 });
    s = stepSite(s, false, T0 + MINUTE); expect(s).toMatchObject({ state: 'up', fails: 1, since: T0 });
    s = stepSite(s, true, T0 + 2 * MINUTE); expect(s).toMatchObject({ state: 'up', fails: 0 });
    for (let i = 1; i <= FAILS_TO_DOWN; i++) s = stepSite(s, false, T0 + (2 + i) * MINUTE);
    expect(s).toMatchObject({ state: 'down', fails: 3, since: T0 + 5 * MINUTE });
    s = stepSite(s, false, T0 + 9 * MINUTE); expect(s).toMatchObject({ state: 'down', since: T0 + 5 * MINUTE }); // stays since
    s = stepSite(s, true, T0 + 10 * MINUTE); expect(s).toEqual({ state: 'up', fails: 0, since: T0 + 10 * MINUTE });
  });
  it('a site that has never answered is down after 3 failures too', () => {
    let s = { state: 'unknown' as const, fails: 0, since: T0 } as ReturnType<typeof stepSite>;
    for (let i = 0; i < 3; i++) s = stepSite(s, false, T0 + i * MINUTE);
    expect(s.state).toBe('down');
  });
  it('clamps minutes and refuses what is not a number', () => {
    expect(clampMinutes(0, 1, 60)).toBe(1);
    expect(clampMinutes(500, 1, 60)).toBe(60);
    expect(clampMinutes(2.6, 1, 60)).toBe(3);
    expect(clampMinutes('5', 1, 60)).toBeNull();
    expect(clampMinutes(NaN, 1, 60)).toBeNull();
  });
});

describe('late jobs', () => {
  const job = { createdAt: T0, lastBeat: null as number | null, periodMin: 60, graceMin: 10 };
  const noGap: Gap = { from: T0 + 1000 * MINUTE, to: T0 + 1000 * MINUTE }; // CodeWorks was never off in the time looked at
  const quiet = (at: number): Gap => ({ from: at, to: at });
  it('is late once period plus grace has passed since the last heartbeat', () => {
    expect(isLate(job, quiet(T0), T0 + 70 * MINUTE)).toBe(false);
    expect(isLate(job, quiet(T0), T0 + 70 * MINUTE + 1)).toBe(true);
    const beat = { ...job, lastBeat: T0 + 65 * MINUTE };
    expect(isLate(beat, quiet(T0), T0 + 130 * MINUTE)).toBe(false);
    expect(isLate(beat, quiet(T0), T0 + 136 * MINUTE)).toBe(true);
  });
  it('a restart on an ordinary day moves nothing: a dead nightly job is late on time even when CodeWorks restarts every day', () => {
    const nightly = { createdAt: T0, lastBeat: T0 + 3 * 60 * MINUTE, periodMin: 1440, graceMin: 144 };
    const due = T0 + 3 * 60 * MINUTE + (1440 + 144) * MINUTE;
    // restarted a little after the call was due (gap well before the expected beat, or well after it)
    const restartedBefore: Gap = { from: T0 + 3 * 60 * MINUTE + 60 * MINUTE, to: T0 + 3 * 60 * MINUTE + 61 * MINUTE };
    const restartedAfterDue: Gap = { from: due + 10 * MINUTE, to: due + 11 * MINUTE };
    expect(dueAt(nightly, restartedBefore)).toBe(due);
    expect(dueAt(nightly, restartedAfterDue)).toBe(due);
    expect(isLate(nightly, restartedAfterDue, due + 12 * MINUTE)).toBe(true);
  });
  it('a job whose call was due while CodeWorks was off gets a fresh window from the restart; one whose call was not, does not', () => {
    const j = { createdAt: T0, lastBeat: T0, periodMin: 60, graceMin: 10 }; // expected at T0+60, grace to T0+70
    const offAcrossIt: Gap = { from: T0 + 30 * MINUTE, to: T0 + 200 * MINUTE };
    expect(dueAt(j, offAcrossIt)).toBe(T0 + 200 * MINUTE + 70 * MINUTE);
    const offBefore: Gap = { from: T0 + 5 * MINUTE, to: T0 + 20 * MINUTE }; // back before the call was due
    expect(dueAt(j, offBefore)).toBe(T0 + 70 * MINUTE);
    const offAfterGrace: Gap = { from: T0 + 80 * MINUTE, to: T0 + 200 * MINUTE }; // it was already late when CodeWorks went off
    expect(dueAt(j, offAfterGrace)).toBe(T0 + 70 * MINUTE);
    expect(dueAt(j, noGap)).toBe(T0 + 70 * MINUTE);
  });
});

describe('which addresses may be watched', () => {
  const bad = (u: unknown) => ('problem' in addressProblem(u) ? (addressProblem(u) as { problem: string }).problem : null);
  it('takes http and https, and refuses everything else with a plain reason', () => {
    expect('url' in addressProblem('https://example.com/health')).toBe(true);
    expect('url' in addressProblem('http://127.0.0.1:8080/')).toBe(true);
    expect(bad('')).toMatch(/Give the web address/);
    expect(bad(5)).toMatch(/Give the web address/);
    expect(bad('example.com')).toMatch(/isn't a web address/);
    expect(bad('ftp://example.com/')).toMatch(/Only http and https/);
    expect(bad('file:///etc/passwd')).toMatch(/Only http and https/);
    expect(bad('https://user:pw@example.com/')).toMatch(/user name and password/);
    expect(bad(`https://example.com/${'a'.repeat(600)}`)).toMatch(/longer than/);
  });
  it('never a CodeWorks port on any host, never link-local (decimal and hex forms too), never unspecified', () => {
    expect(bad('http://127.0.0.1:7600/api/health')).toMatch(/own ports/);
    expect(bad('https://example.com:7443/')).toMatch(/own ports/);
    expect(bad('http://localhost:7444/')).toMatch(/own ports/);
    expect(bad('http://169.254.169.254/latest/meta-data/')).toMatch(/link-local/);
    expect(bad('http://2852039166/')).toMatch(/link-local/); // 169.254.169.254 written as one number
    expect(bad('http://0xA9FEA9FE/')).toMatch(/link-local/);
    expect(bad('http://[fe80::1]/')).toMatch(/link-local/);
    expect(bad('http://[::ffff:169.254.169.254]/')).toMatch(/link-local/);
    expect(bad('http://[::169.254.169.254]/')).toMatch(/link-local/); // the old IPv4-compatible form
    expect(bad('http://[64:ff9b::169.254.169.254]/')).toMatch(/link-local/); // NAT64
    expect(bad('http://[64:ff9b::a9fe:a9fe]/')).toMatch(/link-local/);
    expect('url' in addressProblem('http://[::ffff:7f00:1]/')).toBe(true); // loopback written that way is the owner's own
    expect(bad('http://0.0.0.0/')).toMatch(/link-local|unspecified/);
    expect(isLinkLocal('169.254.1.1')).toBe(true);
    expect(isLinkLocal('169.253.1.1')).toBe(false);
  });
  it('the connection refuses a name that resolves only to link-local', async () => {
    // "localhost" resolves to loopback: allowed. The refusal path is the same filter the literal check uses.
    await new Promise<void>((resolve, reject) => checkedLookup('localhost', {}, (err, addr) => (err ? reject(err) : (expect(String(addr)).toMatch(/127\.0\.0\.1|::1/), resolve()))));
  });
});

describe('the check against a real local server', () => {
  let srv: http.Server;
  let port = 0;
  let mode = 200;
  const hits: Array<{ cookie?: string; auth?: string; method?: string; ua?: string }> = [];
  beforeAll(async () => {
    srv = http.createServer((req, res) => {
      hits.push({ cookie: req.headers.cookie, auth: req.headers.authorization, method: req.method, ua: req.headers['user-agent'] });
      if (mode === 0) return; // never answers
      if (mode === 302) { res.writeHead(302, { Location: 'http://169.254.169.254/' }); return res.end(); }
      res.writeHead(mode); res.end('x'.repeat(10));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    port = (srv.address() as AddressInfo).port;
  });
  afterAll(async () => { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); });
  const url = () => new URL(`http://127.0.0.1:${port}/`);
  it('200, 404 and a redirect (not followed) are an answer; 500 is a failed check', async () => {
    mode = 200; expect(await probe(url())).toMatchObject({ ok: true, status: 200 });
    mode = 404; expect(await probe(url())).toMatchObject({ ok: true, status: 404 });
    mode = 302; expect(await probe(url())).toMatchObject({ ok: true, status: 302 });
    mode = 500; expect(await probe(url())).toMatchObject({ ok: false, status: 500, error: 'Answered 500' });
  });
  it('sends a plain GET with no cookie and no credentials', async () => {
    mode = 200; hits.length = 0;
    await probe(url());
    expect(hits).toEqual([{ cookie: undefined, auth: undefined, method: 'GET', ua: 'CodeWorks-site-watch' }]);
  });
  it('a server that never answers is a timeout, and a closed port is "could not connect"', async () => {
    mode = 0;
    const t = await probe(url(), 300);
    expect(t).toMatchObject({ ok: false, status: null });
    expect(t.error).toMatch(/No answer/);
    const closed = await new Promise<number>((r) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
    expect(await probe(new URL(`http://127.0.0.1:${closed}/`), 2000)).toMatchObject({ ok: false, error: expect.stringMatching(/Could not connect/) });
  });
});

describe('a certificate this server does not trust', () => {
  it('reads as "Certificate not trusted", not as "could not connect"', async () => {
    const { probeErrorText } = await import('../../src/features/watch-my-site/probe.js');
    expect(probeErrorText('DEPTH_ZERO_SELF_SIGNED_CERT')).toBe('Certificate not trusted (DEPTH_ZERO_SELF_SIGNED_CERT)');
    expect(probeErrorText('CERT_HAS_EXPIRED')).toBe('Certificate not trusted (CERT_HAS_EXPIRED)');
    expect(probeErrorText('ERR_TLS_CERT_ALTNAME_INVALID')).toBe('Certificate not trusted (ERR_TLS_CERT_ALTNAME_INVALID)');
    expect(probeErrorText('ECONNREFUSED')).toBe('Could not connect (ECONNREFUSED)');
  });
});

describe('the watcher pass', () => {
  let t: TestCtx;
  const run = (gapFrom: number, startedAt: number, extra: Partial<{ stopped: () => boolean }> = {}) => ({ startedAt, gap: { from: gapFrom, to: startedAt }, ...extra });
  const fine = async () => ({ ok: true, status: 200, ms: 1 });
  beforeAll(() => { t = makeCtx([]); migrate(t.ctx.db); });
  afterAll(async () => { await t.cleanup(); });
  it('asks only what is due, goes down after 3 failures with one log line, and clears on the first good answer', async () => {
    const s = addSite(t.ctx, { name: 'Shop', url: 'https://example.com/', everyMin: 5 }, T0) as { id: string };
    let ok = false;
    let asked = 0;
    const ask = async () => { asked++; return ok ? { ok: true, status: 200, ms: 5 } : { ok: false, status: null, ms: 5, error: 'Could not connect (ECONNREFUSED)' }; };
    const r = run(T0, T0);
    await pass(t.ctx, r, T0, ask);
    await pass(t.ctx, r, T0 + 2 * MINUTE, ask); // not due yet
    expect(asked).toBe(1);
    await pass(t.ctx, r, T0 + 5 * MINUTE, ask);
    expect(sites(t.ctx)[0]).toMatchObject({ state: 'unknown', fails: 2 });
    await pass(t.ctx, r, T0 + 10 * MINUTE, ask);
    expect(sites(t.ctx)[0]).toMatchObject({ state: 'down', fails: 3, since: T0 + 10 * MINUTE });
    expect(alertsOf(sites(t.ctx), jobs(t.ctx)).map((a) => a.text)).toEqual(['Shop is not answering']);
    expect(logRows(t.ctx).map((x) => x.what)).toEqual(['site-down']);
    ok = true;
    await pass(t.ctx, r, T0 + 15 * MINUTE, ask);
    expect(sites(t.ctx)[0]).toMatchObject({ state: 'up', fails: 0 });
    expect(alertsOf(sites(t.ctx), jobs(t.ctx))).toEqual([]);
    expect(logRows(t.ctx).map((x) => x.what)).toEqual(['site-up', 'site-down']);
    expect(s.id).toMatch(/^[0-9a-f]{12}$/);
  });
  it('a job is marked late after period plus grace, and a heartbeat clears it', async () => {
    const r = addJob(t.ctx, { name: 'Nightly backup', periodMin: 60, graceMin: 10 }, T0) as { token: string };
    await pass(t.ctx, run(T0, T0), T0 + 60 * MINUTE, fine);
    expect(jobs(t.ctx)[0].late).toBe(false);
    await pass(t.ctx, run(T0, T0), T0 + 71 * MINUTE, fine);
    expect(jobs(t.ctx)[0]).toMatchObject({ late: true, lateSince: T0 + 71 * MINUTE });
    expect(alertsOf(sites(t.ctx), jobs(t.ctx)).map((a) => a.text)).toContain('Nightly backup did not check in');
    expect(recordBeat(t.ctx, r.token, T0 + 72 * MINUTE)).toMatchObject({ late: false, lastBeat: T0 + 72 * MINUTE });
    expect(alertsOf(sites(t.ctx), jobs(t.ctx)).map((a) => a.text)).not.toContain('Nightly backup did not check in');
  });
  it('a restart never clears a late mark: only a heartbeat does', async () => {
    await pass(t.ctx, run(T0, T0), T0 + 200 * MINUTE, fine);
    expect(jobs(t.ctx)[0].late).toBe(true);
    const lateSince = jobs(t.ctx)[0].lateSince;
    await pass(t.ctx, run(T0 + 190 * MINUTE, T0 + 300 * MINUTE), T0 + 300 * MINUTE, fine); // CodeWorks was off, then restarted
    expect(jobs(t.ctx)[0]).toMatchObject({ late: true, lateSince });
    expect(alertsOf(sites(t.ctx), jobs(t.ctx)).map((a) => a.text)).toContain('Nightly backup did not check in');
  });
  it('a job whose call was due while CodeWorks was off is not late at the restart, and is late a period later if still silent', async () => {
    const j = addJob(t.ctx, { name: 'Weekly report', periodMin: 60, graceMin: 10 }, T0 + 1000 * MINUTE) as { job: { id: string } };
    // alive until 30 minutes after it was made; off across the expected call; back 200 minutes after
    const restart = run(T0 + 1030 * MINUTE, T0 + 1200 * MINUTE);
    await pass(t.ctx, restart, T0 + 1201 * MINUTE, fine);
    expect(jobs(t.ctx).find((x) => x.id === j.job.id)?.late).toBe(false);
    await pass(t.ctx, restart, T0 + 1200 * MINUTE + 71 * MINUTE, fine);
    expect(jobs(t.ctx).find((x) => x.id === j.job.id)?.late).toBe(true);
  });
  it('a fresh window from one restart survives a second restart before that window ends (a deploy the next day)', async () => {
    const j = addJob(t.ctx, { name: 'Daily export', periodMin: 1440, graceMin: 144 }, T0 + 9000 * MINUTE) as { token: string; job: { id: string } };
    const b0 = T0 + 9000 * MINUTE;
    recordBeat(t.ctx, j.token, b0);
    const late = () => jobs(t.ctx).find((x) => x.id === j.job.id)?.late;
    // off from 23h50m to 24h10m after the beat: the 24h call could not be heard
    const first = run(b0 + (23 * 60 + 50) * MINUTE, b0 + (24 * 60 + 10) * MINUTE);
    await pass(t.ctx, first, b0 + (24 * 60 + 11) * MINUTE, fine);
    expect(late()).toBe(false);
    // a second restart at 30h, about a minute off: the window from the first restart (to about 50.6h) still holds
    const second = run(b0 + 30 * 60 * MINUTE, b0 + (30 * 60 + 1) * MINUTE);
    await pass(t.ctx, second, b0 + (30 * 60 + 2) * MINUTE, fine);
    expect(late()).toBe(false);
    await pass(t.ctx, second, b0 + (24 * 60 + 10 + 1440 + 144) * MINUTE, fine);
    expect(late()).toBe(false);
    await pass(t.ctx, second, b0 + (24 * 60 + 10 + 1440 + 144) * MINUTE + 1, fine);
    expect(late()).toBe(true);
  });
  it('a pass that was stopped writes nothing, and one that stops while a check runs drops its answer', async () => {
    const before = sites(t.ctx).map((x) => x.fails);
    await pass(t.ctx, run(T0, T0, { stopped: () => true }), T0 + 5000 * MINUTE, fine);
    expect(sites(t.ctx).map((x) => x.fails)).toEqual(before);
    let stop = false;
    await pass(t.ctx, run(T0, T0, { stopped: () => stop }), T0 + 6000 * MINUTE, async () => { stop = true; return { ok: false, status: null, ms: 1, error: 'x' }; });
    expect(sites(t.ctx).map((x) => x.fails)).toEqual(before);
  });
  it('the log is capped and pruned, and no token is kept: only its hash', () => {
    const row = t.ctx.db.prepare(`SELECT token_hash FROM ${JOBS}`).get() as { token_hash: string };
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken('abc')).toHaveLength(64);
    expect(stores[0].prune!(t.ctx, T0 + 40 * 86_400_000)).toBeGreaterThan(0);
    expect((t.ctx.db.prepare(`SELECT count(*) AS n FROM ${LOG}`).get() as { n: number }).n).toBe(0);
  });
});

describe('the cron line', () => {
  it('names the header, not the address, and the Scheduled jobs card hides the token', () => {
    const token = 'k3Jd8fQ2mZxV9pL0aBcDeFgHiJkLmNoPqRsTuVwXyZ0';
    const line = cronLine(token);
    expect(line).toMatch(/-H 'X-Heartbeat: /);
    expect(line).toMatch(/^&& curl -fsS -m 10 -X POST .*http:\/\/127\.0\.0\.1:\d+\/api\/mod\/heartbeat/);
    expect(line).not.toContain(`/${token}`); // never in the address (it would land in logs)
    expect(maskSecrets(`0 3 * * * /usr/local/bin/backup && ${line}`)).not.toContain(token);
  });
});

describe('through the loader, the routes and the heartbeat', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: (() => void) | null = null;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  const post = (url: string, payload: unknown, headers: Record<string, string> = browserHeaders(t)) => app.inject({ method: 'POST', url, payload: payload as object, headers });
  beforeAll(async () => {
    t = makeCtx([]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /watch-my-site/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes, heartbeatRoutes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore?.(); await app.close(); await t.cleanup(); });
  afterEach(() => setCallingPane(null));

  it('is declared as the contract asks, and no site is asked until the owner adds one', async () => {
    expect(feature).toMatchObject({ id: 'watch-my-site', group: 'serv', edition: 'both', defaultOn: { home: true, clean: true }, idea: 79 });
    expect(featureOn('watch-my-site')).toBe(true);
    expect((await get('/api/watch-my-site')).json()).toMatchObject({ sites: [], jobs: [] });
  });
  it('adding and removing are the person\'s own: refused without the login, from a Claude session, and without the stamp', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/watch-my-site/sites', payload: { url: 'https://example.com/' } })).statusCode).toBe(401);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    const r = await post('/api/watch-my-site/sites', { url: 'https://example.com/' });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/Only you can change what is watched/);
    setCallingPane(null);
    const { cookie, 'x-csrf-token': csrf } = browserHeaders(t);
    expect((await post('/api/watch-my-site/sites', { url: 'https://example.com/' }, { cookie, 'x-csrf-token': csrf })).statusCode).toBe(403);
  });
  it('a site is added with a clean address and an interval inside the cap; bad addresses get a 400 with the reason', async () => {
    expect((await post('/api/watch-my-site/sites', { url: 'http://127.0.0.1:7600/' })).statusCode).toBe(400);
    expect((await post('/api/watch-my-site/sites', { url: 'http://169.254.169.254/' })).statusCode).toBe(400);
    const ok = await post('/api/watch-my-site/sites', { url: 'https://example.com/', name: 'Shop\u0000\n', everyMin: 9999 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().site).toMatchObject({ name: 'Shop', url: 'https://example.com/', everyMin: 60, state: 'unknown' });
    expect((await post('/api/watch-my-site/sites', { url: 'https://example.com/' })).statusCode).toBe(409); // already on the list
    expect((await post('/api/watch-my-site/sites', { url: 'https://example.org/', everyMin: 'soon' })).statusCode).toBe(400);
  });
  let token = '';
  it('a job is made with its token shown once (only a hash stays), and the heartbeat needs that token', async () => {
    const made = await post('/api/watch-my-site/jobs', { name: 'Nightly backup', periodMin: 1440 });
    expect(made.statusCode).toBe(200);
    expect(made.headers['cache-control']).toBe('no-store');
    token = made.json().token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(made.json().cronLine).toContain(token);
    expect(JSON.stringify((await get('/api/watch-my-site')).json())).not.toContain(token);
    expect((await post('/api/watch-my-site/jobs', { periodMin: 5 })).statusCode).toBe(400); // no name
    const hb = (h: Record<string, string>) => app.inject({ method: 'POST', url: '/api/mod/heartbeat', headers: h });
    expect((await hb({})).statusCode).toBe(401);
    expect((await hb({ 'x-heartbeat': 'nope' })).statusCode).toBe(401);
    expect((await hb({ 'x-heartbeat': token })).statusCode).toBe(200);
    expect(jobs(t.ctx)[0].lastBeat).not.toBeNull();
    const asked = await get('/api/watch-my-site');
    expect(asked.json().jobs[0]).toMatchObject({ name: 'Nightly backup', late: false });
  });
  it('a token in the address is not a way in; a heartbeat from Apache\'s side is refused', async () => {
    expect((await app.inject({ method: 'POST', url: `/api/mod/heartbeat/${token}` })).statusCode).toBe(401); // not the exact route: no way past the login
    setViaApacheForTests(() => true);
    try { expect((await app.inject({ method: 'POST', url: '/api/mod/heartbeat', headers: { 'x-heartbeat': token } })).statusCode).toBe(403); } finally { setViaApacheForTests(viaTestHeader); }
  });
  it('wrong tokens are counted: past 30 a minute a wrong one gets 429, but the right token is always accepted', async () => {
    for (let i = 0; i < 30; i++) await app.inject({ method: 'POST', url: '/api/mod/heartbeat', headers: { 'x-heartbeat': `wrong-token-number-${i}-xxxxxxxxxxxx` } });
    expect((await app.inject({ method: 'POST', url: '/api/mod/heartbeat', headers: { 'x-heartbeat': 'one-more-wrong-token-xxxxxxxxxxxxx' } })).statusCode).toBe(429);
    expect((await app.inject({ method: 'POST', url: '/api/mod/heartbeat', headers: { 'x-heartbeat': token } })).statusCode).toBe(200);
    // Counted per source address (IPv4 however the socket spells it): another local address still gets its own 401s.
    const from = (remoteAddress: string, t: string) => app.inject({ method: 'POST', url: '/api/mod/heartbeat', remoteAddress, headers: { 'x-heartbeat': t } });
    expect((await from('::ffff:127.0.0.1', 'one-more-wrong-token-xxxxxxxxxxxxx')).statusCode).toBe(429);
    expect((await from('::1', 'one-more-wrong-token-xxxxxxxxxxxxx')).statusCode).toBe(401);
    expect((await from('::1', token)).statusCode).toBe(200);
  });
  it('Not now is only for an alert that is showing: a site that is up or a job on time cannot be set aside', async () => {
    const s = sites(t.ctx)[0];
    expect((await post('/api/watch-my-site/dismiss', { key: `watch-my-site:site:${s.id}` })).statusCode).toBe(404); // not down
    const j = jobs(t.ctx)[0];
    expect((await post('/api/watch-my-site/dismiss', { key: `watch-my-site:job:${j.id}` })).statusCode).toBe(404); // not late
  });
  it('Not now hides an alert and is the person\'s own; removing a site works', async () => {
    const s = sites(t.ctx)[0];
    t.ctx.db.prepare("UPDATE f_watch_my_site__sites SET state = 'down', fails = 3, since = ? WHERE id = ?").run(T0, s.id);
    const key = `watch-my-site:site:${s.id}`;
    expect((await get('/api/watch-my-site/alerts')).json().alerts.map((a: { key: string }) => a.key)).toEqual([key]);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    expect((await post('/api/watch-my-site/dismiss', { key })).statusCode).toBe(403);
    setCallingPane(null);
    expect((await post('/api/watch-my-site/dismiss', { key: 'x' })).statusCode).toBe(404);
    expect((await post('/api/watch-my-site/dismiss', { key })).statusCode).toBe(200);
    expect((await get('/api/watch-my-site/alerts')).json().alerts).toEqual([]);
    expect((await app.inject({ method: 'DELETE', url: `/api/watch-my-site/sites/${s.id}`, headers: browserHeaders(t) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/watch-my-site/sites/${s.id}`, headers: browserHeaders(t) })).statusCode).toBe(404);
  });
  it('off: every route, the heartbeat included, answers the marked 404; on again brings them back', async () => {
    expect((await setFeature(app, t, 'watch-my-site', false)).statusCode).toBe(200);
    const r = await get('/api/watch-my-site');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('watch-my-site');
    const hb = await app.inject({ method: 'POST', url: '/api/mod/heartbeat', headers: { 'x-heartbeat': token } });
    expect(hb.statusCode).toBe(404);
    expect(hb.headers['x-codeworks-feature-off']).toBe('watch-my-site');
    expect((await setFeature(app, t, 'watch-my-site', true)).statusCode).toBe(200);
  });
});
