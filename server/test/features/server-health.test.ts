import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { feature } from '../../src/features/server-health/index.js';
import { Sampler, parseBoot, parseOomKill, serviceState, type Machine, type Sample } from '../../src/features/server-health/sample.js';
import { OOM_KEEP_MS, diskAlerts, diskTrend, newKills, reconcile, serviceAlerts, HOUR, MINUTE, type StoredAlert } from '../../src/features/server-health/rules.js';
import { historyOf } from '../../src/features/server-health/history.js';
import { pass } from '../../src/features/server-health/service.js';
import { SAMPLES, addSample, migrate, samplesSince, stores, storedAlerts } from '../../src/features/server-health/store.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Server health history and alerts: the readings, the three alert rules with their clear levels, the buckets, the
// pruning, the routes and the off state. Times are made up (T0), never the clock.
const T0 = Date.UTC(2026, 10, 9, 12, 0);
const sample = (minAgo: number, o: Partial<Sample> = {}): Sample => ({
  at: T0 - minAgo * MINUTE, cpu: 10, mem: 40, swap: 0, disks: { '/': 50 }, services: { apache2: 'running', mariadb: 'running', codeworks: 'running', tailscaled: null }, oom: 5, boot: 'boot-a', ...o,
});
/** A day of readings, oldest first, one every `every` minutes, the disk going from `from` to `to`. */
const ramp = (from: number, to: number, hours = 24, every = 5): Sample[] => {
  const n = Math.floor((hours * 60) / every);
  return Array.from({ length: n + 1 }, (_, i) => sample(hours * 60 - i * every, { disks: { '/': from + ((to - from) * i) / n } }));
};

describe('the readings', () => {
  it('reads oom_kill, and says nothing when the line is missing or odd', () => {
    expect(parseOomKill('nr_free_pages 1\noom_kill 7\npgfault 3\n')).toBe(7);
    expect(parseOomKill('nr_free_pages 1\n')).toBeNull();
    expect(parseOomKill('oom_kill lots\n')).toBeNull();
    expect(parseOomKill('')).toBeNull();
  });
  it('a service is running when its group has processes, stopped when it has none or no group, unknown without systemd groups', () => {
    expect(serviceState('populated 1\nfrozen 0\n', true)).toBe('running');
    expect(serviceState('populated 0\nfrozen 0\n', true)).toBe('stopped');
    expect(serviceState(null, true)).toBe('stopped');
    expect(serviceState(null, false)).toBeNull();
  });
  const files: Record<string, string> = {
    '/proc/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 250 kB\nSwapTotal: 200 kB\nSwapFree: 100 kB\n',
    '/proc/stat': 'cpu 100 0 100 800 0 0 0 0\n',
    '/proc/vmstat': 'oom_kill 2\n',
    '/sys/fs/cgroup/cgroup.controllers': 'cpu memory',
    '/sys/fs/cgroup/system.slice/cgroup.type': 'domain',
    '/sys/fs/cgroup/system.slice/apache2.service/cgroup.events': 'populated 1\n',
  };
  const machine = (f: Record<string, string>): Machine => ({
    read: (p) => f[p] ?? '', readOrNull: (p) => f[p] ?? null, disks: () => [{ path: '/', percent: 41.5 }], now: () => T0,
  });
  it('takes one reading from files only, and none when memory cannot be read', () => {
    const s = new Sampler(machine(files)).take();
    expect(s).toMatchObject({ at: T0, mem: 75, swap: 50, disks: { '/': 41.5 }, oom: 2, services: { apache2: 'running', mariadb: 'stopped', codeworks: 'stopped', tailscaled: 'stopped' } });
    expect(new Sampler(machine({ ...files, '/proc/meminfo': '' })).take()).toBeNull();
    const noGroups = new Sampler(machine({ '/proc/meminfo': files['/proc/meminfo'] })).take();
    expect(noGroups?.services).toEqual({ apache2: null, mariadb: null, codeworks: null, tailscaled: null });
    expect(noGroups?.oom).toBeNull();
  });
});

describe('disk alerts', () => {
  it('start at 90, hold down to 85 and clear below it', () => {
    const key = 'server-health:disk-full:/';
    expect(diskAlerts([sample(0, { disks: { '/': 89.9 } })], new Set())).toEqual([]);
    expect(diskAlerts([sample(0, { disks: { '/': 90 } })], new Set())[0]).toMatchObject({ key, level: 'error', text: 'Disk / is 90% full' });
    expect(diskAlerts([sample(0, { disks: { '/': 87 } })], new Set([key]))).toHaveLength(1);
    expect(diskAlerts([sample(0, { disks: { '/': 84.9 } })], new Set([key]))).toEqual([]);
  });
  it('a steady rise that reaches 100 inside 3 days is a warning; a flat or slow one, a short history, or a nearly empty disk is not', () => {
    const rising = ramp(60, 80); // 20 points a day: 1 day left
    expect(diskAlerts(rising, new Set())[0]).toMatchObject({ level: 'warn', text: expect.stringMatching(/will be full in about \d+ hours/) });
    expect(diskAlerts(ramp(60, 60.5), new Set())).toEqual([]);
    expect(diskAlerts(ramp(60, 62), new Set())).toEqual([]); // 2 points a day: 19 days
    expect(diskAlerts(ramp(10, 30), new Set())).toEqual([]); // under 50% full
    expect(diskAlerts(ramp(60, 62, 3), new Set())).toEqual([]); // 3 hours of history
    expect(diskTrend(ramp(60, 80), '/')?.perHour).toBeCloseTo(20 / 24, 1);
  });
  it('a trend warning clears only when the course is past 4 days, not at 3 (no flapping)', () => {
    const key = 'server-health:disk-trend:/';
    // 18 points a day from 70: 30/18 = 1.67 days = 40 h at the end... use a slower one: reaches full in ~3.5 days
    const slow = ramp(70, 78.5); // 8.5 a day, at 78.5 -> 21.5/8.5 = 2.5 days, on
    expect(diskAlerts(slow, new Set())).toHaveLength(1);
    const slower = ramp(70, 76.5); // 6.5 a day, at 76.5 -> 3.6 days: not on, but kept when already on
    expect(diskAlerts(slower, new Set())).toEqual([]);
    expect(diskAlerts(slower, new Set([key]))).toHaveLength(1);
  });
  it('the warning and the red alert are different alerts: a Not now on one cannot hide the other', () => {
    const warn = diskAlerts(ramp(60, 80), new Set())[0];
    expect(warn.key).toBe('server-health:disk-trend:/');
    const red = diskAlerts([sample(0, { disks: { '/': 91 } })], new Set([warn.key]))[0];
    expect(red.key).toBe('server-health:disk-full:/');
    // reconcile: the dismissed warning goes when the red one takes over, and the red one starts undismissed
    const list = reconcile([{ ...warn, since: T0, updated: T0, dismissed: true, count: 0 }], [red], 0, T0 + MINUTE);
    expect(list.map((a) => [a.key, a.dismissed])).toEqual([[red.key, false]]);
  });
  it('one big write does not make a steady disk look like a fast climb', () => {
    const day = ramp(60, 60.2).map((x, i, all) => (i >= all.length - 3 ? { ...x, disks: { '/': 75 } } : x)); // +15 in the last 15 minutes
    expect(diskAlerts(day, new Set())).toEqual([]);
  });
});

describe('service alerts', () => {
  const stopped = (n: number, name = 'mariadb') => Array.from({ length: n }, (_, i) => sample(n - 1 - i, { services: { ...sample(0).services, [name]: 'stopped' } }));
  it('needs 3 stopped readings in a row, and the service to have been seen running', () => {
    const seen = new Set(['mariadb']);
    expect(serviceAlerts(stopped(2), seen)).toEqual([]);
    expect(serviceAlerts(stopped(3), seen)[0]).toMatchObject({ key: 'server-health:service:mariadb', text: 'mariadb has stopped' });
    expect(serviceAlerts(stopped(3), new Set())).toEqual([]); // never installed here
    const back = [...stopped(2), sample(0)];
    expect(serviceAlerts(back, seen)).toEqual([]); // running again: clears at once
  });
  it('an unknown state (no service reporting on this server) never counts as stopped', () => {
    const unknown = Array.from({ length: 3 }, (_, i) => sample(2 - i, { services: { apache2: null, mariadb: null, codeworks: null, tailscaled: null } }));
    expect(serviceAlerts(unknown, new Set(['apache2', 'mariadb']))).toEqual([]);
  });
});

describe('kernel kills', () => {
  it('counts a rise, never a fall (a restart) or an unknown count', () => {
    expect(newKills(sample(1, { oom: 5 }), sample(0, { oom: 7 }))).toBe(2);
    expect(newKills(sample(1, { oom: 5 }), sample(0, { oom: 5 }))).toBe(0);
    expect(newKills(sample(1, { oom: 9 }), sample(0, { oom: 0 }))).toBe(0);
    expect(newKills(sample(1, { oom: null }), sample(0, { oom: 3 }))).toBe(0);
    expect(newKills(null, sample(0, { oom: 3 }))).toBe(0);
    expect(newKills(sample(1, { oom: 1, boot: 'boot-a' }), sample(0, { oom: 4, boot: 'boot-b' }))).toBe(0); // another boot: can't compare
    expect(parseBoot('3f2c9a1e-0000-4000-8000-123456789abc\n')).toBe('3f2c9a1e-0000-4000-8000-123456789abc');
    expect(parseBoot('')).toBeNull();
  });
  it('the alert gathers kills, stays a day, comes back after Not now on a new kill, and goes after a day', () => {
    let list: StoredAlert[] = reconcile([], [], 1, T0);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ level: 'warn', text: 'A program was stopped for using too much memory', count: 1, dismissed: false });
    list = reconcile(list.map((a) => ({ ...a, dismissed: true })), [], 0, T0 + HOUR);
    expect(list[0].dismissed).toBe(true); // kept, and Not now holds
    list = reconcile(list, [], 2, T0 + 2 * HOUR);
    expect(list[0]).toMatchObject({ count: 3, dismissed: false, text: '3 programs were stopped for using too much memory', since: T0 });
    expect(reconcile(list, [], 0, T0 + 2 * HOUR + OOM_KEEP_MS - 1)).toHaveLength(1);
    expect(reconcile(list, [], 0, T0 + 2 * HOUR + OOM_KEEP_MS)).toEqual([]);
  });
  it('a disk or service alert that stops holding is removed, with its Not now', () => {
    const f = { key: 'server-health:disk-full:/', kind: 'disk' as const, level: 'error' as const, text: 't', detail: 'd' };
    const one = reconcile([], [f], 0, T0);
    const dismissed = reconcile(one.map((a) => ({ ...a, dismissed: true })), [f], 0, T0 + MINUTE);
    expect(dismissed[0]).toMatchObject({ dismissed: true, since: T0 });
    expect(reconcile(dismissed, [], 0, T0 + 2 * MINUTE)).toEqual([]);
    expect(reconcile(dismissed, [f], 0, T0 + 3 * MINUTE)).toHaveLength(1); // a new alert only after it was removed once
  });
});

describe('the history buckets', () => {
  it('averages readings into steps inside the database, leaves null where none was taken, and counts the kills in range', () => {
    const t = makeCtx([]);
    try {
      migrate(t.ctx.db);
      for (const x of [sample(120, { oom: 1, cpu: 10 }), sample(119, { oom: 1, cpu: 30 }), sample(30, { oom: 4, cpu: 50 })]) addSample(t.ctx, x);
      const h = historyOf(t.ctx, 'day', T0);
      expect(h.step).toBe(5 * MINUTE);
      expect(h.readings).toBe(3);
      const filled = h.points.filter(Boolean);
      expect(filled).toHaveLength(2);
      expect(filled[0]?.cpu).toBe(20);
      expect(filled[0]?.disks).toEqual({ '/': 50 });
      expect(h.points.filter((p) => p === null).length).toBeGreaterThan(200); // gaps stay gaps
      expect(h.kernelKills).toBe(3);
      addSample(t.ctx, sample(5, { oom: 0, boot: 'boot-b' })); // a restart: the count fell, and is not a kill
      addSample(t.ctx, sample(4, { oom: 9, boot: 'boot-c' })); // another boot: can't compare
      expect(historyOf(t.ctx, 'day', T0 + 31_000).kernelKills).toBe(3);
      const t2 = makeCtx([]);
      try {
        migrate(t2.ctx.db);
        addSample(t2.ctx, sample(1, { oom: null, boot: null }));
        expect(historyOf(t2.ctx, 'week', T0).kernelKills).toBeNull(); // can't tell, never "0"
      } finally { void t2.cleanup(); }
    } finally { void t.cleanup(); }
  });
  it('a month of one-minute readings (43,200 rows) is averaged in well under a second', () => {
    const t = makeCtx([]);
    try {
      migrate(t.ctx.db);
      const ins = t.ctx.db.prepare(`INSERT INTO ${SAMPLES} (at, cpu, mem, swap, disks, services, oom, boot) VALUES (?, 10, 40, 0, '{"/":50,"/data":60}', '{}', 5, 'boot-a')`);
      t.ctx.db.transaction(() => { for (let i = 0; i < 43_200; i++) ins.run(T0 - i * MINUTE); })();
      const t0 = performance.now();
      const h = historyOf(t.ctx, 'month', T0);
      const ms = performance.now() - t0;
      expect(h.readings).toBe(43_200);
      expect(h.points.filter(Boolean).at(-2)?.disks).toEqual({ '/': 50, '/data': 60 });
      expect(ms).toBeLessThan(1000);
    } finally { void t.cleanup(); }
  });
});

describe('the pass, the pruning and the database', () => {
  let t: TestCtx;
  beforeAll(() => { t = makeCtx([]); migrate(t.ctx.db); });
  afterAll(async () => { await t.cleanup(); });
  it('a pass stores a reading and raises a full-disk alert; the store prunes past 30 days only', () => {
    const files: Record<string, string> = { '/proc/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 500 kB\n', '/proc/stat': 'cpu 1 0 1 8 0 0 0 0\n', '/proc/vmstat': 'oom_kill 0\n' };
    let now = T0;
    const m: Machine = { read: (p) => files[p] ?? '', readOrNull: (p) => files[p] ?? null, disks: () => [{ path: '/', percent: 95 }], now: () => now };
    const sampler = new Sampler(m);
    now = T0 + MINUTE;
    pass(t.ctx, sampler);
    expect(samplesSince(t.ctx, 0)).toHaveLength(1);
    expect(storedAlerts(t.ctx).map((a) => a.text)).toEqual(['Disk / is 95% full']);
    // a kill between two passes
    files['/proc/vmstat'] = 'oom_kill 2\n';
    now += MINUTE;
    pass(t.ctx, sampler);
    expect(storedAlerts(t.ctx).map((a) => a.kind).sort()).toEqual(['disk', 'oom']);
    addSample(t.ctx, sample(60 * 24 * 31));
    const prune = stores[0].prune!;
    expect(prune(t.ctx, now)).toBe(1); // the one 31 days old goes, the two new ones stay
  });
  it('prune removes what is older than 30 days and keeps the rest', () => {
    const before = (t.ctx.db.prepare(`SELECT count(*) AS n FROM ${SAMPLES}`).get() as { n: number }).n;
    const removed = stores[0].prune!(t.ctx, Date.now() + 60 * 86_400_000);
    expect(removed).toBe(before);
    expect((t.ctx.db.prepare(`SELECT count(*) AS n FROM ${SAMPLES}`).get() as { n: number }).n).toBe(0);
  });
});

describe('through the loader and the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restoreEdition: (() => void) | null = null;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  const post = (url: string, payload: unknown, headers = browserHeaders(t)) => app.inject({ method: 'POST', url, payload: payload as object, headers });
  beforeAll(async () => {
    t = makeCtx([]);
    restoreEdition = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /server-health/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); });

  it('is declared as the contract asks: Server group, both editions, on in both, no per-project data', () => {
    expect(feature).toMatchObject({ id: 'server-health', group: 'serv', edition: 'both', defaultOn: { home: true, clean: true }, idea: 78 });
    expect(feature.stores?.every((s) => s.perProject === false)).toBe(true);
    expect(featureOn('server-health')).toBe(true);
  });
  it('history and alerts need the login; a bad range is a 400', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/server-health/alerts' })).statusCode).toBe(401);
    expect((await get('/api/server-health/history?range=year')).statusCode).toBe(400);
    const h = (await get('/api/server-health/history?range=week')).json();
    expect(h).toMatchObject({ range: 'week', step: 30 * MINUTE });
  });
  it('Not now hides an alert, is the person\'s own, and a second call finds nothing', async () => {
    const files: Record<string, string> = { '/proc/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 500 kB\n', '/proc/stat': 'cpu 1 0 1 8 0 0 0 0\n' };
    const m: Machine = { read: (p) => files[p] ?? '', readOrNull: () => null, disks: () => [{ path: '/', percent: 99 }], now: Date.now };
    pass(t.ctx, new Sampler(m));
    const key = 'server-health:disk-full:/';
    expect((await get('/api/server-health/alerts')).json().alerts.map((a: { key: string }) => a.key)).toEqual([key]);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    try { expect((await post('/api/server-health/dismiss', { key })).statusCode).toBe(403); } finally { setCallingPane(null); }
    expect((await post('/api/server-health/dismiss', { key }, {})).statusCode).toBe(401);
    expect((await post('/api/server-health/dismiss', { key: 3 })).statusCode).toBe(400);
    expect((await post('/api/server-health/dismiss', { key })).statusCode).toBe(200);
    expect((await get('/api/server-health/alerts')).json().alerts).toEqual([]);
    expect((await post('/api/server-health/dismiss', { key: 'nope' })).statusCode).toBe(404);
  });
  it('off: every route answers the marked 404', async () => {
    expect((await setFeature(app, t, 'server-health', false)).statusCode).toBe(200);
    const r = await get('/api/server-health/alerts');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('server-health');
    expect((await setFeature(app, t, 'server-health', true)).statusCode).toBe(200);
  });
});
