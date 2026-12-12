import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setClaudeVersionRunner } from '../../src/services/claudeVersion.js';
import { featureOn, loadFeatures, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { feature } from '../../src/features/box-doctor/index.js';
import { runChecks, updatesIn, type Reading, type Row } from '../../src/features/box-doctor/checks.js';
import { gather, type Machine } from '../../src/features/box-doctor/gather.js';
import { BundleRefused, buildBundle } from '../../src/features/box-doctor/bundle.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Box Doctor: each check in each state, the readings from files, the masked report and its refusal, the routes and
// the off state. No command is run and nothing is sent.
const good = (): Reading => ({
  hearing: { ok: true, problems: [], found: 12 },
  disks: [{ path: '/', percent: 40 }],
  tmux: { installed: true, sessions: 2 },
  claude: { version: '2.1.316 (Claude Code)', found: true, state: 'tested', tested: '2.1.316' },
  chrome: { chrome: true, screen: true },
  services: { apache2: { state: 'running', installed: true }, mariadb: { state: 'running', installed: true }, codeworks: { state: 'running', installed: true }, tailscaled: { state: 'stopped', installed: false } },
  tunnel: { state: null, installed: false },
  updatesText: '0 updates can be applied immediately.\n',
  rebootRequired: false,
});
const row = (rows: Row[], id: string) => rows.find((r) => r.id === id)!;

describe('the checks', () => {
  it('a healthy server is fine everywhere that can be checked, and backups and the tunnel say they cannot be seen', () => {
    const rows = runChecks(good());
    expect(rows.filter((r) => r.state === 'ok').map((r) => r.id)).toEqual(['hooks', 'disk', 'tmux', 'claude', 'chrome', 'services', 'updates']);
    expect(row(rows, 'tunnel').state).toBe('na');
    expect(row(rows, 'backups')).toMatchObject({ state: 'unknown' });
    expect(row(rows, 'backups').fix).toMatch(/Ask whoever runs this server/);
  });
  it('hooks: broken with the fixed reasons and a fix, unknown when it could not be read', () => {
    const r = good(); r.hearing = { ok: false, problems: ['some hooks are missing'], found: 3 };
    expect(row(runChecks(r), 'hooks')).toMatchObject({ state: 'broken', what: expect.stringContaining('some hooks are missing'), fix: expect.stringContaining('Reinstall') });
    r.hearing = null;
    expect(row(runChecks(r), 'hooks').state).toBe('unknown');
  });
  it('disk: worth a look from 85%, broken from 95%, naming the disks', () => {
    const r = good();
    r.disks = [{ path: '/', percent: 84.4 }]; expect(row(runChecks(r), 'disk')).toMatchObject({ state: 'ok', what: expect.stringContaining('/ 84%') });
    // The state follows the number shown: 84.6 shows as 85% and is worth a look; 94.6 shows as 95% and is broken.
    r.disks = [{ path: '/', percent: 84.6 }]; expect(row(runChecks(r), 'disk')).toMatchObject({ state: 'look', what: expect.stringContaining('/ 85%') });
    r.disks = [{ path: '/', percent: 94.6 }]; expect(row(runChecks(r), 'disk')).toMatchObject({ state: 'broken', what: expect.stringContaining('/ 95%') });
    r.disks = [{ path: '/', percent: 85 }, { path: '/data', percent: 10 }]; expect(row(runChecks(r), 'disk')).toMatchObject({ state: 'look', what: expect.stringContaining('/ 85%') });
    r.disks = [{ path: '/', percent: 98 }]; expect(row(runChecks(r), 'disk').state).toBe('broken');
    r.disks = []; expect(row(runChecks(r), 'disk').state).toBe('unknown');
  });
  it('tmux, Claude Code and Chrome rows', () => {
    const r = good();
    r.tmux = { installed: false, sessions: 0 }; expect(row(runChecks(r), 'tmux').state).toBe('broken');
    r.claude = { version: null, found: false, state: 'unknown', tested: null }; expect(row(runChecks(r), 'claude').state).toBe('broken');
    r.claude = { version: null, found: true, state: 'unknown', tested: null }; expect(row(runChecks(r), 'claude')).toMatchObject({ state: 'unknown', what: expect.stringContaining("hasn't been read yet") }); // slow under load is never "broken"
    r.claude = { version: '2.2.0 (Claude Code)', found: true, state: 'newer', tested: '2.1.316' }; expect(row(runChecks(r), 'claude')).toMatchObject({ state: 'look', what: expect.stringContaining('newer') });
    r.chrome = { chrome: false, screen: false }; expect(row(runChecks(r), 'chrome').state).toBe('look');
    r.chrome = { chrome: true, screen: false }; expect(row(runChecks(r), 'chrome').what).toMatch(/Xvfb/);
  });
  it('services: an installed one that is not running is broken; one that is not installed is never a problem; none reported is unknown', () => {
    const r = good();
    r.services.mariadb = { state: 'stopped', installed: true };
    expect(row(runChecks(r), 'services')).toMatchObject({ state: 'broken', what: expect.stringContaining('mariadb') });
    r.services.mariadb = { state: 'stopped', installed: false };
    expect(row(runChecks(r), 'services').state).toBe('ok');
    for (const k of Object.keys(r.services)) r.services[k] = { state: null, installed: true };
    expect(row(runChecks(r), 'services').state).toBe('unknown');
  });
  it('a service that is installed but not enabled is only worth a look; one that is enabled and stopped is broken', () => {
    const r = good();
    r.services.mariadb = { state: 'stopped', installed: true, enabled: false };
    expect(row(runChecks(r), 'services')).toMatchObject({ state: 'look', what: expect.stringContaining('not enabled') });
    r.services.mariadb = { state: 'stopped', installed: true, enabled: true };
    expect(row(runChecks(r), 'services').state).toBe('broken');
  });
  it('advice is generic where apt or systemctl is not there', () => {
    const r = good();
    r.tools = { apt: false, systemctl: false };
    r.services.mariadb = { state: 'stopped', installed: true, enabled: true };
    r.updatesText = '3 updates can be applied immediately.\n1 of these updates is a security update.\n';
    r.tmux = { installed: false, sessions: 0 };
    r.tunnel = { state: 'stopped', installed: true };
    const rows = runChecks(r);
    const advice = rows.map((x) => x.fix).join('\n');
    expect(advice).not.toMatch(/apt|systemctl/);
    expect(advice).toMatch(/package manager/);
    expect(advice).toMatch(/service manager/);
  });
  it('tunnel: running is fine, stopped is broken, no unit is nothing to check', () => {
    const r = good();
    r.tunnel = { state: 'running', installed: true }; expect(row(runChecks(r), 'tunnel').state).toBe('ok');
    r.tunnel = { state: 'stopped', installed: true }; expect(row(runChecks(r), 'tunnel')).toMatchObject({ state: 'broken', fix: expect.stringContaining('cloudflared') });
  });
  it('updates: security ones and a waiting restart are worth a look; a missing note is "can\'t tell"', () => {
    const r = good();
    r.updatesText = '12 updates can be applied immediately.\n3 of these updates are security updates.\n'; expect(row(runChecks(r), 'updates')).toMatchObject({ state: 'look', what: expect.stringContaining('3 security updates are waiting') });
    r.updatesText = null; expect(row(runChecks(r), 'updates').state).toBe('unknown');
    r.updatesText = '5 updates can be applied immediately.\n2 of these updates are standard security updates.\n'; r.rebootRequired = true;
    expect(row(runChecks(r), 'updates')).toMatchObject({ state: 'look', what: expect.stringMatching(/restart.*5 updates pending, 2 of them security/) });
    expect(updatesIn('1 update can be applied immediately.\n1 of these updates is a security update.\n')).toEqual({ pending: 1, security: 1 });
    // the real text Ubuntu writes: "standard" security updates, and the ESM lines
    const real = '\n6 updates can be applied immediately.\n4 of these updates are standard security updates.\nTo see these additional updates run: apt list --upgradable\n\n2 additional security updates can be applied with ESM Apps.\nLearn more about enabling ESM Apps service at https://ubuntu.com/esm\n';
    expect(updatesIn(real)).toEqual({ pending: 6, security: 4 });
    expect(updatesIn('10 updates can be applied immediately.\n')).toEqual({ pending: 10, security: 0 });
    expect(updatesIn('Some text about 10 updates elsewhere')).toBeNull(); // "0 updates" inside "10 updates" is not a zero
    expect(updatesIn('0 updates can be applied immediately.\n')).toEqual({ pending: 0, security: 0 });
    expect(updatesIn('nothing useful')).toBeNull();
    expect(updatesIn('x'.repeat(1_000_000))).toBeNull();
  });
});

describe('the readings', () => {
  let t: TestCtx;
  beforeAll(() => { t = makeCtx([]); setClaudeVersionRunner(null); });
  afterAll(async () => { await t.cleanup(); });
  const files: Record<string, string> = {
    '/sys/fs/cgroup/cgroup.controllers': 'cpu',
    '/sys/fs/cgroup/system.slice/apache2.service/cgroup.events': 'populated 1\n',
    '/sys/fs/cgroup/system.slice/mariadb.service/cgroup.events': 'populated 0\n',
    '/etc/systemd/system/apache2.service': '', '/lib/systemd/system/mariadb.service': '',
    '/usr/bin/tmux': '', '/usr/bin/Xvfb': '', '/usr/local/bin/claude': '', '/usr/bin/apt': '', '/etc/systemd/system/multi-user.target.wants/apache2.service': '', '/chrome': '', '/var/run/reboot-required': '',
    '/var/lib/update-notifier/updates-available': '5 updates can be applied immediately.\n2 of these updates are security updates.\n',
  };
  const machine = (f: Record<string, string>): Machine => ({
    exists: (p) => p in f || p === '/sys/fs/cgroup/system.slice', read: (p) => f[p] ?? null,
    disks: () => [{ path: '/', percent: 51.2 }], chromePath: () => '/chrome', pathDirs: () => ['/usr/local/bin'],
  });
  it('are files and what CodeWorks knows: services from control groups, unit files, updates note, reboot flag', async () => {
    const r = await gather(t.ctx, machine(files));
    expect(r.services.apache2).toEqual({ state: 'running', installed: true, enabled: true });
    expect(r.services.mariadb).toEqual({ state: 'stopped', installed: true, enabled: false });
    expect(r.services.tailscaled).toEqual({ state: 'stopped', installed: false, enabled: false });
    expect(r.tmux.installed).toBe(true);
    expect(r.chrome).toEqual({ chrome: true, screen: true });
    expect(r.rebootRequired).toBe(true);
    expect(r.services.apache2.enabled).toBe(true);
    expect(r.services.mariadb.enabled).toBe(false);
    expect(r.claude.found).toBe(true);
    expect(r.tools).toEqual({ apt: true, systemctl: false });
    expect(r.claude.version).toBeNull(); // only the cached answer is read: no command is run here
    expect(r.disks).toEqual([{ path: '/', percent: 51.2 }]);
    expect(r.hearing).not.toBeNull();
  });
  it('a service run in another slice is found there, not read as stopped', async () => {
    const f: Record<string, string> = {
      ...files,
      '/etc/systemd/system/multi-user.target.wants/mariadb.service': '',
      '/sys/fs/cgroup/custom.slice/db.slice/mariadb.service/cgroup.events': 'populated 1\n',
    };
    delete f['/sys/fs/cgroup/system.slice/mariadb.service/cgroup.events'];
    const dirs: Record<string, string[]> = { '/sys/fs/cgroup': ['system.slice', 'custom.slice', 'user.slice'], '/sys/fs/cgroup/custom.slice': ['db.slice'], '/sys/fs/cgroup/custom.slice/db.slice': ['mariadb.service'], '/sys/fs/cgroup/system.slice': ['apache2.service'] };
    const r = await gather(t.ctx, { ...machine(f), dirs: (p) => dirs[p] ?? [] });
    expect(r.services.mariadb).toEqual({ state: 'running', installed: true, enabled: true });
    expect(r.services.apache2.state).toBe('running');
    expect(row(runChecks(r), 'services').state).not.toBe('broken');
    // Not in any slice: stopped, as before.
    delete f['/sys/fs/cgroup/custom.slice/db.slice/mariadb.service/cgroup.events'];
    expect((await gather(t.ctx, { ...machine(f), dirs: (p) => dirs[p] ?? [] })).services.mariadb.state).toBe('stopped');
  });
  it('a server with no systemd groups and no files reports unknown, never a false "stopped"', async () => {
    const r = await gather(t.ctx, { exists: () => false, read: () => null, disks: () => [], chromePath: () => null, pathDirs: () => [] });
    expect(Object.values(r.services).every((s) => s.state === null)).toBe(true);
    expect(r.updatesText).toBeNull();
    expect(r.chrome).toEqual({ chrome: false, screen: false });
  });
});

describe('the report', () => {
  it('holds the rows and the not-checked list, with no project, session or path in it', () => {
    const text = buildBundle(runChecks(good()), Date.UTC(2026, 10, 9, 12, 0));
    expect(text).toMatch(/^CodeWorks Box Doctor report\nMade: 2026-11-09T12:00:00.000Z\nEdition: /);
    expect(text).toContain('[FINE] Disk space');
    expect(text).toContain('Not checked by this report:');
    expect(text).toContain('Nothing was sent anywhere');
    expect(text).not.toMatch(/\/home\/|\/srv\/|\.claude|\.codeworks/);
  });
  it('shows a home-style disk list by mount point and holds no other path', () => {
    const r = good();
    r.disks = [{ path: '/', percent: 41 }, { path: '/data', percent: 63.5 }, { path: '/backup/a', percent: 12 }];
    const text = buildBundle(runChecks(r), 1);
    expect(text).toContain('/ 41%, /data 64%, /backup/a 12%');
    expect(text).toContain("no paths other than the disks' mount points");
    const paths = text.match(/\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*/g) ?? [];
    expect(new Set(paths.filter((p) => p.length > 1 && !['/data', '/backup/a', '/api'].includes(p) && !/^\/(?:sudo|apt)$/.test(p)))).toEqual(new Set());
  });
  it('masks a secret that got into a row, and refuses the report when something secret-shaped is left', () => {
    const rows = runChecks(good());
    rows[0] = { ...rows[0], what: 'the key is Bearer abcdefghijklmnopqrstuvwxyz0123456789' };
    expect(buildBundle(rows, 1)).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    const tricky = runChecks(good());
    tricky[0] = { ...tricky[0], what: 'q'.repeat(1500) }; // one unbroken run of over 1 KB reads as a blob
    expect(() => buildBundle(tricky, 1)).toThrow(BundleRefused);
  });
  it('is quick on a very long row (no regex runs away)', () => {
    const rows = runChecks(good());
    rows[0] = { ...rows[0], what: 'a'.repeat(1_000_000) };
    const t0 = performance.now();
    try { buildBundle(rows, 1); } catch { /* refused is fine */ }
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('through the loader and the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: (() => void) | null = null;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  beforeAll(async () => {
    t = makeCtx([]);
    setClaudeVersionRunner(async () => '2.1.316 (Claude Code)');
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /box-doctor/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setClaudeVersionRunner(null); setViaApacheForTests(null); await stopFeatures(); restore?.(); await app.close(); await t.cleanup(); });

  it('is declared as the contract asks', () => {
    expect(feature).toMatchObject({ id: 'box-doctor', group: 'serv', edition: 'both', defaultOn: { home: true, clean: true }, idea: 76 });
    expect(featureOn('box-doctor')).toBe(true);
  });
  it('needs the login; the rows come with what is not checked; the report is a masked text download', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/box-doctor' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/box-doctor/bundle' })).statusCode).toBe(401);
    const r = (await get('/api/box-doctor')).json();
    expect(r.rows.map((x: Row) => x.id)).toEqual(['hooks', 'disk', 'tmux', 'claude', 'chrome', 'services', 'tunnel', 'updates', 'backups']);
    expect(r.notChecked.length).toBeGreaterThan(0);
    const b = await get('/api/box-doctor/bundle');
    expect(b.statusCode).toBe(200);
    expect(b.headers['content-type']).toMatch(/^text\/plain/);
    expect(b.headers['content-disposition']).toMatch(/^attachment; filename="box-doctor-\d{8}\.txt"$/);
    expect(b.headers['cache-control']).toBe('no-store');
    expect(b.body).toMatch(/^CodeWorks Box Doctor report/);
  });
  it('the report is made from the rows last checked, however old; a refused report is a 422 with the reason', async () => {
    const rows = (await get('/api/box-doctor')).json().rows as Row[];
    const b = await get('/api/box-doctor/bundle');
    expect(b.body).toContain(rows[0].title);
    expect([200, 422]).toContain(b.statusCode);
  });
  it('off: both routes answer the marked 404', async () => {
    expect((await setFeature(app, t, 'box-doctor', false)).statusCode).toBe(200);
    const r = await get('/api/box-doctor');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('box-doctor');
    expect((await get('/api/box-doctor/bundle')).statusCode).toBe(404);
    expect((await setFeature(app, t, 'box-doctor', true)).statusCode).toBe(200);
  });
});
