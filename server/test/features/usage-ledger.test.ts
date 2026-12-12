import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, quietRefusals, stopFeatures } from '../../src/features/loader.js';
import { runLaunch } from '../../src/features/launch.js';
import { HELPER_SCRIPT, endpointOf, ensureHelper, telemetrySettings, withLoopback } from '../../src/features/telemetry.js';
import { claimedSession, cleanName, parseLogs, parseMetrics } from '../../src/features/usage-ledger/otlp.js';
import { buildReport } from '../../src/features/usage-ledger/report.js';
import { TABLE, MAX_ROWS_PER_SESSION, migrate, prune, record, since, eraseProject, eraseAll, dayOf } from '../../src/features/usage-ledger/store.js';
import { parseSettings } from '../../src/features/usage-ledger/settings.js';
import { feature } from '../../src/features/usage-ledger/index.js';
import { hearing } from '../../src/services/hearing.js';
import { browserHeaders, putFeatureSettings, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import type { ServerFeature } from '../../src/features/types.js';

// The Usage ledger: the reading of Claude Code's OpenTelemetry export (invented sample, not yet checked against a real
// session's export), the table, the launch merge's telemetry, the listener behind the key check, and the off state.
const NOW = Date.UTC(2026, 10, 9, 15, 0);
const nano = (ms: number) => String(ms * 1e6);
const attr = (key: string, v: string | number) => ({ key, value: typeof v === 'string' ? { stringValue: v } : { intValue: String(v) } });
const SID = '11111111-2222-4333-8444-555555555555';
const metrics = (sid = SID, extra: unknown[] = []) => ({
  resourceMetrics: [{ resource: { attributes: [attr('service.name', 'claude-code')] }, scopeMetrics: [{ metrics: [
    { name: 'claude_code.token.usage', sum: { dataPoints: [
      { attributes: [attr('session.id', sid), attr('type', 'input'), attr('model', 'claude-opus-x')], asInt: '100', timeUnixNano: nano(NOW) },
      { attributes: [attr('session.id', sid), attr('type', 'output'), attr('model', 'claude-opus-x')], asInt: '40', timeUnixNano: nano(NOW) },
      { attributes: [attr('session.id', sid), attr('type', 'cacheRead'), attr('model', 'claude-opus-x')], asInt: '900', timeUnixNano: nano(NOW) },
      { attributes: [attr('session.id', sid), attr('type', 'cacheCreation'), attr('model', 'claude-opus-x')], asInt: '60', timeUnixNano: nano(NOW) },
    ] } },
    { name: 'claude_code.code_edit_tool.decision', sum: { dataPoints: [
      { attributes: [attr('session.id', sid), attr('decision', 'accept'), attr('tool_name', 'Edit')], asInt: '3', timeUnixNano: nano(NOW) },
      { attributes: [attr('session.id', sid), attr('decision', 'reject'), attr('tool_name', 'Edit')], asInt: '1', timeUnixNano: nano(NOW) },
    ] } },
    { name: 'claude_code.cost.usage', sum: { dataPoints: [{ attributes: [attr('session.id', sid)], asDouble: 0.42, timeUnixNano: nano(NOW) }] } },
    ...extra as never[],
  ] }] }],
});
const logs = (sid = SID) => ({ resourceLogs: [{ scopeLogs: [{ logRecords: [
  { timeUnixNano: nano(NOW), body: { stringValue: 'SECRET PROMPT TEXT' }, attributes: [attr('event.name', 'claude_code.skill_activated'), attr('session.id', sid), attr('skill.name', 'code-review'), attr('plugin.name', 'third-party'), attr('prompt', 'please do the secret thing')] },
  { timeUnixNano: nano(NOW), body: { stringValue: 'x' }, attributes: [attr('event.name', 'claude_code.user_prompt'), attr('session.id', sid), attr('prompt', 'hello')] },
] }] }] });

describe('reading the export', () => {
  it('takes tokens by kind and model and edits by decision, never cost, and finds the session it names', () => {
    expect(claimedSession(metrics())).toBe(SID);
    const p = parseMetrics(metrics(), SID, NOW);
    expect(p.deltas.map((d) => `${d.metric}:${d.name}:${d.value}`).sort()).toEqual([
      'edits:accept:Edit:3', 'edits:reject:Edit:1', 'tokens:cacheCreation:claude-opus-x:60', 'tokens:cacheRead:claude-opus-x:900', 'tokens:input:claude-opus-x:100', 'tokens:output:claude-opus-x:40',
    ]);
    expect(JSON.stringify(p)).not.toMatch(/0\.42|cost/);
  });
  it('skips points of another session, odd kinds and bad values; a skill event keeps only its name and plugin', () => {
    const other = parseMetrics(metrics('99999999-2222-4333-8444-555555555555'), SID, NOW);
    expect(other.deltas).toEqual([]);
    expect(other.skipped).toBeGreaterThan(0);
    const bad = parseMetrics({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'claude_code.token.usage', sum: { dataPoints: [{ attributes: [attr('session.id', SID), attr('type', 'weird')], asInt: '5' }, { attributes: [attr('session.id', SID), attr('type', 'input')], asInt: '-5' }] } }] }] }] }, SID, NOW);
    expect(bad.deltas).toEqual([]);
    const l = parseLogs(logs(), SID, NOW);
    expect(l.deltas).toEqual([{ session: SID, ts: NOW, metric: 'skill', name: 'code-review', plugin: 'third-party', value: 1 }]);
    expect(JSON.stringify(l)).not.toMatch(/SECRET|secret thing|hello/);
  });
  it('keeps no prompt text or secret: names are plain words, anything else becomes "other"', () => {
    expect(cleanName('claude-opus-4.5')).toBe('claude-opus-4.5');
    expect(cleanName('x'.repeat(81))).toBe('other');
    expect(cleanName(['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-'))).toBe('other'); // built here so no key-shaped text sits in the file
    expect(cleanName('rm -rf $(cat /etc/passwd)')).toBe('other');
    expect(cleanName('line one\nline two')).toBe('other');
    expect(cleanName(42)).toBe('');
    const m = parseMetrics(metrics(SID, [{ name: 'claude_code.code_edit_tool.decision', sum: { dataPoints: [{ attributes: [attr('session.id', SID), attr('decision', 'accept'), attr('tool_name', 'password=Hunter2!xq')], asInt: '1' }] } }]), SID, NOW);
    expect(m.deltas.some((d) => d.name === 'other' && d.metric === 'edits:accept')).toBe(true);
    expect(JSON.stringify(m)).not.toContain('Hunter2');
  });
  it('a 1 MB body or name is read in bounded time (points are capped, names cut before any pattern)', () => {
    const t0 = Date.now();
    expect(cleanName('a'.repeat(1_000_000))).toBe('other');
    expect(cleanName(`${'a '.repeat(500_000)}`)).toBe('other');
    const pts = Array.from({ length: 12_000 }, () => ({ attributes: [attr('session.id', SID), attr('type', 'input'), attr('model', 'm')], asInt: '1', timeUnixNano: nano(NOW) }));
    const big = { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'claude_code.token.usage', sum: { dataPoints: pts } }] }] }] };
    const p = parseMetrics(big, SID, NOW);
    expect(p.deltas.length).toBe(5000);
    expect(p.skipped).toBe(7000);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('a point dated far from now counts as now, a skill that folded to "other" has no plugin, and deltas of one key are summed', () => {
    const old = parseMetrics({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'claude_code.token.usage', sum: { dataPoints: [
      { attributes: [attr('session.id', SID), attr('type', 'input')], asInt: '1', timeUnixNano: nano(NOW - 30 * 86_400_000) },
      { attributes: [attr('session.id', SID), attr('type', 'input')], asInt: '1', timeUnixNano: nano(NOW + 3 * 86_400_000) },
      { attributes: [attr('session.id', SID), attr('type', 'input')], asInt: '1', timeUnixNano: nano(NOW - 3_600_000) },
    ] } }] }] }] }, SID, NOW);
    expect(old.deltas.map((d) => d.ts)).toEqual([NOW, NOW, NOW - 3_600_000]);
    const weird = { resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: nano(NOW), attributes: [attr('event.name', 'claude_code.skill_activated'), attr('session.id', SID), attr('skill.name', 'x'.repeat(90)), attr('plugin.name', 'some-plugin')] }] }] }] };
    expect(parseLogs(weird, SID, NOW).deltas[0]).toMatchObject({ name: 'other', plugin: '' });
  });
  it('tolerates junk', () => {
    for (const j of [null, 1, 'x', [], {}, { resourceMetrics: 'no' }, { resourceLogs: [null, 3] }]) {
      expect(parseMetrics(j, SID, NOW).deltas).toEqual([]);
      expect(parseLogs(j, SID, NOW).deltas).toEqual([]);
      expect(claimedSession(j)).toBe('');
    }
  });
});

describe('the table and the report', () => {
  let t: TestCtx;
  beforeAll(() => { t = makeCtx([]); migrate(t.ctx.db); });
  afterAll(async () => { await t.cleanup(); });
  it('adds up deltas by day, session, kind and name; caps the names a session may add in a day', () => {
    record(t.ctx.db, parseMetrics(metrics(), SID, NOW).deltas, '/srv/alpha', '1', NOW);
    record(t.ctx.db, parseMetrics(metrics(), SID, NOW).deltas, '/srv/alpha', '1', NOW);
    const rows = since(t.ctx.db, dayOf(NOW));
    expect(rows.find((r) => r.metric === 'tokens:input')).toMatchObject({ value: 200, project: '/srv/alpha', account: '1' });
    const many = Array.from({ length: 230 }, (_, i) => ({ session: 'cap', ts: NOW, metric: 'skill' as const, name: `skill-${i}`, plugin: '', value: 1 }));
    record(t.ctx.db, many, '/srv/beta', '', NOW);
    const names = since(t.ctx.db, dayOf(NOW)).filter((r) => r.session === 'cap');
    expect(new Set(names.map((r) => r.name)).size).toBeLessThanOrEqual(201);
    expect(names.find((r) => r.name === 'other')?.value).toBe(30);
  });
  it('clamps point times to the server clock, caps (name, plugin) pairs a day and rows a session', () => {
    // A point dated a year ahead (or back) is filed under now's day, never under its own.
    record(t.ctx.db, [{ session: 'clock', ts: NOW + 365 * 86_400_000, metric: 'tokens:input', name: 'm', plugin: '', value: 1 },
      { session: 'clock', ts: NOW - 365 * 86_400_000, metric: 'tokens:input', name: 'm', plugin: '', value: 1 },
      { session: 'clock', ts: NOW + 30 * 60_000, metric: 'tokens:input', name: 'm', plugin: '', value: 1 }], '/srv/clock', '', NOW);
    expect(since(t.ctx.db, '2000-01-01').filter((r) => r.session === 'clock').map((r) => [r.day, r.value])).toEqual([[dayOf(NOW), 3]]);
    // One name under many plugin values is many pairs: past the cap they fold into "other".
    const plugins = Array.from({ length: 230 }, (_, i) => ({ session: 'pairs', ts: NOW, metric: 'skill' as const, name: 'same', plugin: `p-${i}`, value: 1 }));
    record(t.ctx.db, plugins, '/srv/pairs', '', NOW);
    const got = since(t.ctx.db, dayOf(NOW)).filter((r) => r.session === 'pairs');
    expect(got.length).toBeLessThanOrEqual(201);
    expect(got.find((r) => r.name === 'other' && r.plugin === '')?.value).toBe(30);
    // A session already holding MAX_ROWS_PER_SESSION rows adds no new key: its points go to an "other" row that is there, or nowhere.
    const fill = t.ctx.db.prepare(`INSERT INTO ${TABLE} (day, session_id, project, account, metric, name, plugin, value) VALUES (?, 'full', '/srv/full', '', 'skill', ?, '', 1)`);
    t.ctx.db.transaction(() => { for (let i = 0; i < MAX_ROWS_PER_SESSION; i++) fill.run(`1999-01-${String((i % 28) + 1).padStart(2, '0')}`, `n${i}`); })();
    expect(record(t.ctx.db, [{ session: 'full', ts: NOW, metric: 'skill', name: 'fresh', plugin: '', value: 1 }], '/srv/full', '', NOW)).toBe(0);
    expect((t.ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE session_id = 'full'`).get() as { n: number }).n).toBe(MAX_ROWS_PER_SESSION);
    t.ctx.db.prepare(`DELETE FROM ${TABLE} WHERE session_id IN ('full', 'clock', 'pairs')`).run();
  });
  it('one export with many points of one key becomes one row', () => {
    const many = Array.from({ length: 500 }, () => ({ session: 'sum', ts: NOW, metric: 'tokens:input' as const, name: 'm', plugin: '', value: 2 }));
    expect(record(t.ctx.db, many, '/srv/sum', '', NOW)).toBe(1);
    expect(since(t.ctx.db, dayOf(NOW)).find((r) => r.session === 'sum')!.value).toBe(1000);
    expect(eraseProject(t.ctx.db, '/srv/sum')).toBe(1);
  });
  it('the report leads with shares of new tokens and says cache hits and edits; no money', () => {
    record(t.ctx.db, parseMetrics(metrics('aaaaaaaa-2222-4333-8444-555555555555'), 'aaaaaaaa-2222-4333-8444-555555555555', NOW).deltas, '/srv/gamma', '2', NOW);
    const r = buildReport(since(t.ctx.db, dayOf(NOW)), 7, dayOf(NOW), dayOf(NOW));
    expect(r.newTokens).toBe(2 * 200 + 200);
    const alpha = r.byProject.find((p) => p.name === '/srv/alpha')!;
    const gamma = r.byProject.find((p) => p.name === '/srv/gamma')!;
    expect(alpha.tokens).toBe(2 * 200);
    expect(gamma.tokens).toBe(200);
    expect(Math.round((alpha.share + gamma.share) * 10) / 10).toBe(100);
    expect(r.cacheHit).not.toBeNull();
    expect(r.edits.accept).toBeGreaterThan(0);
    expect(JSON.stringify(r)).not.toMatch(/cost|dollar|\$/i);
  });
  it('prune removes old days only, and erase removes a project or everything', () => {
    // record clamps a point's time to the server's clock, so an old (or future) day can only be there from before: put them in by hand.
    const put = t.ctx.db.prepare(`INSERT INTO ${TABLE} (day, session_id, project, account, metric, name, plugin, value) VALUES (?, ?, '/srv/old', '', 'tokens:input', 'm', '', 5)`);
    put.run(dayOf(NOW - 100 * 86_400_000), 'old');
    expect(prune(t.ctx.db, NOW, 90)).toBe(1);
    expect(prune(t.ctx.db, NOW, 0)).toBe(0);
    // Rows of a day after tomorrow are removed whatever the keeping setting (0 keeps every past day, never a future one).
    put.run(dayOf(NOW + 3 * 86_400_000), 'future');
    put.run(dayOf(NOW + 86_400_000), 'tomorrow');
    expect(prune(t.ctx.db, NOW, 0)).toBe(1);
    expect(since(t.ctx.db, '2000-01-01').map((r) => r.session)).toContain('tomorrow');
    expect(since(t.ctx.db, '2000-01-01').map((r) => r.session)).not.toContain('future');
    expect(eraseProject(t.ctx.db, '/srv/alpha')).toBeGreaterThan(0);
    expect(since(t.ctx.db, '2000-01-01').some((r) => r.project === '/srv/alpha')).toBe(false);
    expect(eraseAll(t.ctx.db)).toBeGreaterThan(0);
    expect((t.ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get() as { n: number }).n).toBe(0);
  });
  it("Delete project and the project's export find the rows by the folder path they are given (rows are saved under the project's name)", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwledger-')));
    const t2 = makeCtx([root]);
    try {
      migrate(t2.ctx.db);
      for (const d of ['alpha', 'beta']) fs.mkdirSync(path.join(root, d));
      const store = feature.stores![0];
      // What the listener saves: the session's project as CodeWorks names it (the folder's name under a root).
      record(t2.ctx.db, parseMetrics(metrics(), SID, NOW).deltas, 'alpha', '1', NOW);
      record(t2.ctx.db, parseMetrics(metrics(SID.replace('1111', '9999')), SID.replace('1111', '9999'), NOW).deltas, 'beta', '1', NOW);
      const files = await store.exportProject(t2.ctx, path.join(root, 'alpha'));
      expect(files.map((f) => f.path)).toEqual(['usage-ledger.json']);
      expect(JSON.parse(files[0].data).rows.every((r: { project: string }) => r.project === 'alpha')).toBe(true);
      await store.eraseProject(t2.ctx, path.join(root, 'alpha'));
      const left = since(t2.ctx.db, '2000-01-01');
      expect(left.some((r) => r.project === 'alpha')).toBe(false);
      expect(left.some((r) => r.project === 'beta')).toBe(true); // another project's rows stay
    } finally { await t2.cleanup(); fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('a project whose folder name another project shares keeps the rows saved under that name (they cannot be told apart)', async () => {
    const a = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwledger-a-')));
    const b = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwledger-b-')));
    const t2 = makeCtx([a, b]);
    try {
      migrate(t2.ctx.db);
      fs.mkdirSync(path.join(a, 'twin')); fs.mkdirSync(path.join(b, 'twin'));
      record(t2.ctx.db, parseMetrics(metrics(), SID, NOW).deltas, 'twin', '1', NOW);
      await feature.stores![0].eraseProject(t2.ctx, path.join(a, 'twin'));
      expect(since(t2.ctx.db, '2000-01-01').some((r) => r.project === 'twin')).toBe(true);
    } finally { await t2.cleanup(); fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); }
  });
  it('the keeping setting is 7 to 730 whole days', () => {
    expect(parseSettings({})).toEqual({ keepDays: 90 });
    expect(parseSettings({ keepDays: 30 })).toEqual({ keepDays: 30 });
    for (const bad of [0, 6, 731, 1.5, '30', null]) expect(() => parseSettings({ keepDays: bad })).toThrow();
  });
});

describe('the launch merge adds telemetry from fixed values, and only for this feature', () => {
  let t: TestCtx;
  let dir: string;
  beforeAll(() => { t = makeCtx([]); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwul-')); fs.mkdirSync(path.join(dir, 'launch')); });
  afterAll(async () => { await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });
  const input = { sessionId: '2aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', cwd: '/srv/p', project: '/srv/p', kind: 'project' as const, account: '1' as const, resume: false, restart: false, coordinator: false, parts: {} };
  const handle = (id: string) => ({ id, isOn: () => true, settings: () => ({}) });
  const fake = (id: string, piece: unknown): ServerFeature => ({ id, title: id, description: id, group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, launch: () => piece as never });
  it('usage-ledger gets the fixed endpoint, exporters, the four content switches at 0 and the headers helper; nothing about hooks or permissions', async () => {
    const r = await runLaunch(t.ctx, input, [{ feature, handle: handle('usage-ledger') as never }], { dir: path.join(dir, 'launch') });
    expect(r.skipped).toEqual([]);
    expect(r.env).toEqual({}); // nothing in the pane's environment: the settings file's env only
    const env = (JSON.parse(fs.readFileSync(r.settingsFile!, 'utf8')) as { env: Record<string, string> }).env;
    expect(env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT).toBe(endpointOf('metrics'));
    expect(env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/mod\/usage-ledger\/metrics$/);
    for (const k of ['OTEL_LOG_USER_PROMPTS', 'OTEL_LOG_TOOL_CONTENT', 'OTEL_LOG_TOOL_DETAILS', 'OTEL_LOG_RAW_API_BODIES']) expect(env[k]).toBe('0');
    for (const k of ['OTEL_EXPORTER_OTLP_PROTOCOL', 'OTEL_EXPORTER_OTLP_METRICS_PROTOCOL', 'OTEL_EXPORTER_OTLP_LOGS_PROTOCOL']) expect(env[k]).toBe('http/json');
    expect(env.NO_PROXY.split(',')).toEqual(expect.arrayContaining(['127.0.0.1', 'localhost']));
    expect(env.no_proxy).toBe(env.NO_PROXY);
    expect(Object.values(env).join(' ')).not.toMatch(/Bearer|Authorization|key/i);
    const s = JSON.parse(fs.readFileSync(r.settingsFile!, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(s).sort()).toEqual(['env', 'otelHeadersHelper']);
    expect(s.env).toEqual((telemetrySettings(s.otelHeadersHelper as string, undefined, process.env.NO_PROXY ?? process.env.no_proxy) as { env: unknown }).env);
    const helper = s.otelHeadersHelper as string;
    expect(helper).toBe(path.join(dir, 'usage-ledger', 'otel-headers.sh'));
    expect((fs.statSync(helper).mode & 0o777)).toBe(0o700);
    expect(fs.readFileSync(helper, 'utf8')).toBe(HELPER_SCRIPT);
  });
  it('NO_PROXY keeps what was there and adds the loopback names once', () => {
    expect(withLoopback(undefined)).toBe('127.0.0.1,localhost');
    expect(withLoopback('.corp.example, 10.0.0.0/8')).toBe('.corp.example,10.0.0.0/8,127.0.0.1,localhost');
    expect(withLoopback('localhost,127.0.0.1')).toBe('localhost,127.0.0.1');
    const s = telemetrySettings('/x/h.sh', 7600, 'a.example') as { env: Record<string, string> };
    expect(s.env.NO_PROXY).toBe('a.example,127.0.0.1,localhost');
  });
  it('another feature asking for telemetry is skipped whole, and so is a value other than true', async () => {
    const r = await runLaunch(t.ctx, input, [{ feature: fake('lp-other', { telemetry: true, args: ['--verbose'] }), handle: handle('lp-other') as never }, { feature: fake('usage-ledger', { telemetry: 'yes' }), handle: handle('usage-ledger') as never }], { dir: path.join(dir, 'launch') });
    expect(r.skipped.map((x) => x.id).sort()).toEqual(['lp-other', 'usage-ledger']);
    expect(r.skipped[0].why).toMatch(/only the feature usage-ledger/);
    expect(r.env).toEqual({});
    expect(r.args).toEqual([]);
  });
  it('a feature still cannot set the telemetry variables or the helper itself', async () => {
    for (const piece of [{ env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1' } }, { env: { OTEL_LOG_USER_PROMPTS: '1' } }, { env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example' } }, { settings: { otelHeadersHelper: '/bin/x' } }, { settings: { env: { OTEL_LOG_USER_PROMPTS: '1' } } }]) {
      const r = await runLaunch(t.ctx, input, [{ feature: fake('lp-x', piece), handle: handle('lp-x') as never }], { dir: path.join(dir, 'launch') });
      expect(r.skipped).toHaveLength(1);
    }
  });
  it('the helper is rewritten when it is a link or has the wrong mode, and a link in place of its folder is refused', () => {
    const d = path.join(dir, 'h2');
    const file = ensureHelper(d);
    const evil = path.join(dir, 'evil.sh');
    fs.writeFileSync(evil, 'echo hi\n');
    fs.rmSync(file);
    fs.symlinkSync(evil, file);
    expect(ensureHelper(d)).toBe(file);
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(HELPER_SCRIPT);
    expect(fs.readFileSync(evil, 'utf8')).toBe('echo hi\n'); // the link's target was not written through
    fs.chmodSync(file, 0o755);
    ensureHelper(d);
    expect(fs.statSync(file).mode & 0o777).toBe(0o700);
    const real = path.join(dir, 'real-dir');
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(dir, 'linked'));
    expect(() => ensureHelper(path.join(dir, 'linked'))).toThrow(/link/);
  });
  it('the helper prints the session key as a header from the key file, and nothing for a bad file', () => {
    const helper = ensureHelper(path.join(dir, 'h'));
    const key = path.join(dir, 'k.key');
    fs.writeFileSync(key, 'Authorization: Bearer abc123DEF\n', { mode: 0o600 });
    const run = (env: Record<string, string>) => { try { return execFileSync('/bin/sh', [helper], { env, encoding: 'utf8' }); } catch { return null; } };
    expect(JSON.parse(run({ CODEWORKS_KEY_FILE: key })!)).toEqual({ Authorization: 'Bearer abc123DEF' });
    expect(JSON.parse(run({ CODEWORKS_COPY_KEY_FILE: key })!)).toEqual({ Authorization: 'Bearer abc123DEF' });
    expect(run({})).toBeNull();
    expect(run({ CODEWORKS_KEY_FILE: path.join(dir, 'nope') })).toBeNull();
    fs.writeFileSync(key, 'Authorization: Bearer a"b\n');
    expect(run({ CODEWORKS_KEY_FILE: key })).toBeNull();
    fs.writeFileSync(key, 'X-Other: thing\n');
    expect(run({ CODEWORKS_KEY_FILE: key })).toBeNull();
  });
});

describe('through the loader and the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restoreEdition: (() => void) | null = null;
  const sid = crypto.randomUUID();
  const mod = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, payload: body as object, headers: { authorization: `Bearer ${HOOK_TOKEN}`, ...headers }, remoteAddress: '127.0.0.1' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  beforeAll(async () => {
    t = makeCtx([]);
    restoreEdition = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /usage-ledger/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: '/tmp' } });
    t.ctx.sessions.get(sid)!.tmux = `cw-demo-${sid.slice(0, 4)}`;
  });
  afterAll(async () => { setViaApacheForTests(null); setCallingPane(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); });

  it('is declared as the contract asks: Sessions and cost, both editions, off in both, keyed to a session by its attribute', () => {
    expect(feature).toMatchObject({ id: 'usage-ledger', group: 'sess', edition: 'both', defaultOn: { home: false, clean: false }, idea: 27 });
    expect(feature.stores?.every((s) => s.perProject)).toBe(true);
    expect(featureOn('usage-ledger')).toBe(false);
  });
  it('off: the listener and the report answer the marked 404', async () => {
    const r = await mod('/api/mod/usage-ledger/metrics', metrics(sid));
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('usage-ledger');
    expect((await get('/api/usage-ledger')).headers['x-codeworks-feature-off']).toBe('usage-ledger');
  });
  it('on: the key, the session and the local socket are checked before anything is read; a good export is stored', async () => {
    expect((await setFeature(app, t, 'usage-ledger', true)).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/mod/usage-ledger/metrics', payload: metrics(sid), remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    expect((await mod('/api/mod/usage-ledger/metrics', metrics(sid), { authorization: 'Bearer wrong' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/mod/usage-ledger/metrics', payload: metrics(sid), headers: { authorization: `Bearer ${HOOK_TOKEN}`, 'x-forwarded-for': '1.2.3.4' }, remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    expect((await mod('/api/mod/usage-ledger/metrics', metrics(crypto.randomUUID()))).statusCode).toBe(403); // a session CodeWorks doesn't know
    expect((await mod('/api/mod/usage-ledger/metrics', { resourceMetrics: [] })).statusCode).toBe(403); // names no session
    expect(since(t.ctx.db, '2000-01-01')).toEqual([]);
    const ok = await mod('/api/mod/usage-ledger/metrics', metrics(sid));
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({});
    expect((await mod('/api/mod/usage-ledger/logs', logs(sid))).statusCode).toBe(200);
    const rows = since(t.ctx.db, '2000-01-01');
    expect(rows.find((r) => r.metric === 'tokens:input')).toMatchObject({ project: 'demo', value: 100 });
    expect(rows.find((r) => r.metric === 'skill')).toMatchObject({ name: 'code-review' });
    expect(JSON.stringify(rows)).not.toMatch(/SECRET|secret thing|hello|0\.42/);
  });
  it('a call with no key is turned away quietly: 401, not counted as a wrong key in the hearing figures, counted for the card', async () => {
    const before = hearing(t.ctx).check().refused.bridge;
    const q0 = quietRefusals('usage-ledger');
    expect((await app.inject({ method: 'POST', url: '/api/mod/usage-ledger/metrics', payload: metrics(sid), remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    expect((await mod('/api/mod/usage-ledger/logs', logs(sid), { authorization: 'Bearer wrong' })).statusCode).toBe(401);
    expect(hearing(t.ctx).check().refused.bridge).toBe(before);
    expect(quietRefusals('usage-ledger')).toBe(q0 + 2);
    expect((await get('/api/usage-ledger')).json().refused).toBe(q0 + 2);
  });
  it('a body over 1 MB is refused before it is read', async () => {
    const big = { resourceMetrics: [], pad: 'x'.repeat(1_100_000) };
    expect((await mod('/api/mod/usage-ledger/metrics', big)).statusCode).toBe(413);
  });
  it('the report needs a login and gives shares; the period is 7, 30 or 90', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/usage-ledger' })).statusCode).toBe(401);
    const r = (await get('/api/usage-ledger?days=30')).json();
    expect(r).toMatchObject({ days: 30, sessions: 1, byProject: [{ name: 'demo', share: 100 }] });
    expect((await get('/api/usage-ledger?days=5')).json().days).toBe(7);
  });
  it('a period with more than 50,000 rows still counts its newest day (the report is summed whole, never cut)', async () => {
    const yesterday = dayOf(Date.now() - 86_400_000);
    const fill = t.ctx.db.prepare(`INSERT INTO ${TABLE} (day, session_id, project, account, metric, name, plugin, value) VALUES (?, ?, '/srv/busy', '', 'tokens:input', 'm', '', 1)`);
    t.ctx.db.transaction(() => { for (let i = 0; i < 50_001; i++) fill.run(yesterday, `busy-${i}`); })();
    try {
      const r = (await get('/api/usage-ledger?days=7')).json();
      expect(r.newTokens).toBe(50_001 + 200);
      expect(r.byProject.map((p: { name: string }) => p.name)).toContain('demo');
      expect(r.sessions).toBe(50_002);
    } finally { t.ctx.db.prepare(`DELETE FROM ${TABLE} WHERE project = '/srv/busy'`).run(); }
  });
  it("delete is the person's: refused from a Claude session and without the stamp", async () => {
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    try {
      const r = await app.inject({ method: 'DELETE', url: '/api/usage-ledger', headers: browserHeaders(t) });
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toMatch(/Only you can delete/);
    } finally { setCallingPane(null); }
    const { cookie, 'x-csrf-token': csrf } = browserHeaders(t);
    expect((await app.inject({ method: 'DELETE', url: '/api/usage-ledger', headers: { cookie, 'x-csrf-token': csrf } })).statusCode).toBe(403);
    expect(since(t.ctx.db, '2000-01-01').length).toBeGreaterThan(0);
    const del = await app.inject({ method: 'DELETE', url: '/api/usage-ledger', headers: browserHeaders(t) });
    expect(del.statusCode).toBe(200);
    expect(since(t.ctx.db, '2000-01-01')).toEqual([]);
  });
  it('keeping days can be set through the settings route', async () => {
    expect((await putFeatureSettings(app, t, 'usage-ledger', { keepDays: 30 })).statusCode).toBe(200);
    expect((await putFeatureSettings(app, t, 'usage-ledger', { keepDays: 3 })).statusCode).toBe(400);
  });
  it('after the keep setting removes old days, the report says from when days were removed, so a long period never reads as complete', async () => {
    expect((await putFeatureSettings(app, t, 'usage-ledger', { keepDays: 30 })).statusCode).toBe(200);
    const put = t.ctx.db.prepare(`INSERT INTO ${TABLE} (day, session_id, project, account, metric, name, plugin, value) VALUES (?, ?, '/srv/kept', '', 'tokens:input', 'm', '', 5)`);
    const now = Date.now();
    put.run(dayOf(now - 60 * 86_400_000), 'long-ago');
    put.run(dayOf(now - 2 * 86_400_000), 'recent');
    expect((await get('/api/usage-ledger?days=90')).json()).toMatchObject({ firstDay: dayOf(now - 60 * 86_400_000), removedBefore: null });
    expect(await feature.stores![0].prune!(t.ctx, now)).toBe(1);
    const r = (await get('/api/usage-ledger?days=90')).json();
    expect(r).toMatchObject({ firstDay: dayOf(now - 2 * 86_400_000), removedBefore: dayOf(now - 30 * 86_400_000) });
    // A longer keep setting afterwards removes older days than the mark: the mark stays where it was, never moving back.
    expect((await putFeatureSettings(app, t, 'usage-ledger', { keepDays: 90 })).statusCode).toBe(200);
    put.run(dayOf(now - 100 * 86_400_000), 'imported-old');
    expect(await feature.stores![0].prune!(t.ctx, now)).toBe(1);
    expect((await get('/api/usage-ledger?days=90')).json().removedBefore).toBe(dayOf(now - 30 * 86_400_000));
    // Deleting the ledger starts it over: nothing is said to be removed any more.
    expect((await app.inject({ method: 'DELETE', url: '/api/usage-ledger', headers: browserHeaders(t) })).statusCode).toBe(200);
    expect((await get('/api/usage-ledger?days=90')).json().removedBefore).toBeNull();
  });
});
