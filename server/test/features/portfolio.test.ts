import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { TokenUsage } from '../../src/services/tokenUsage.js';
import { feature } from '../../src/features/portfolio/index.js';
import { boardFor, DAY, NOTE } from '../../src/features/portfolio/service.js';
import { parseSettings } from '../../src/features/portfolio/settings.js';
import { browserHeaders, putFeatureSettings, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

vi.mock('../../src/lib/testRuns.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/testRuns.js')>()),
  isTestFolder: (cwd?: string) => !!cwd && cwd.split('/').includes('cw-test-leftout'),
}));

// The Portfolio board: rows from the scanner's reading, the Plan board file, the token slots and the sessions; the
// test folder is not a row (here any folder named cw-test-leftout stands in for it); files of different shapes never fail the table. Invented projects in a temp folder.
const NOW = Date.UTC(2026, 10, 9, 15, 0);
const iso = (ms: number) => new Date(ms).toISOString();
let t: TestCtx;
let app: FastifyInstance;
let restoreEdition: (() => void) | null = null;
let root: string;
const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
const mk = (name: string, files: Record<string, string> = {}) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  return dir;
};
const BOARD = '# Planned\n## One\n## Two\n\n# Building\n## Three\n\n# Done\n## Four\n';

beforeAll(async () => {
  t = makeCtx([]);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwpf-')));
  restoreEdition = setEditionForTests('home');
  setViaApacheForTests(viaTestHeader);
  const f = await loadFeatures(t.ctx);
  expect(f.problems.filter((p) => /portfolio/.test(p))).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
});
afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('settings', () => {
  it('quiet after 1 to 365 whole days, 14 to start', () => {
    expect(parseSettings({})).toEqual({ quietDays: 14 });
    expect(parseSettings({ quietDays: 30 })).toEqual({ quietDays: 30 });
    for (const bad of [0, 366, 1.5, '14', null]) expect(() => parseSettings({ quietDays: bad })).toThrow();
  });
});

describe('weekByProject', () => {
  it('sums the last 7 days of new tokens per project folder, the longest folder wins, other boxes and old days are left out', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwpf-tok-'));
    const proj = path.join(dir, '-x');
    fs.mkdirSync(proj);
    const line = (id: string, cwd: string, ago: number, sid: string) => JSON.stringify({ type: 'assistant', timestamp: iso(Date.now() - ago), cwd, sessionId: sid, message: { id, usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 5000, output_tokens: 30 } } });
    fs.writeFileSync(path.join(proj, 'a.jsonl'), [line('a1', '/srv/p/alpha', 1000, 'a'), line('a2', '/srv/p/alpha/sub', 2000, 'a'), line('a3', '/srv/p/alpha', 6 * DAY, 'a'), line('a4', '/srv/p/alpha', 7.5 * DAY, 'a')].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 'b.jsonl'), line('b1', '/srv/p/beta', 1000, 'b') + '\n');
    const u = new TokenUsage(dir);
    const m = await u.weekByProject(['/srv/p/alpha', '/srv/p/beta', '/srv/p/none', '/srv/p/alpha/sub']);
    // sub's own folder takes its file lines? one file, one cwd: the first line's cwd names the file, so all of a.jsonl is alpha's
    expect(m.get('/srv/p/alpha')).toBe(60 * 3); // a1, a2, a3 (a4 is older than 7 days); cache re-reads left out
    expect(m.get('/srv/p/beta')).toBe(60);
    expect(m.get('/srv/p/none')).toBe(0);
    expect(await u.weekSince('/srv/p/beta')).toBe(60);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('the rows', () => {
  it('is declared as the contract asks: Sessions and cost, both editions, on in both, nothing stored', () => {
    expect(feature).toMatchObject({ id: 'portfolio', group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, idea: 32, stores: [] });
    expect(featureOn('portfolio')).toBe(true);
  });
  it('builds a row per project from plan files of different shapes, none failing the table', async () => {
    const alpha = mk('alpha', { '.codeworks/plan/board.md': BOARD });
    const beta = mk('beta', { '.codeworks/plan/board.md': '\u0000\u0000 not a board <!-- never closed' });
    fs.utimesSync(path.join(beta, '.codeworks/plan/board.md'), new Date(NOW - 30 * DAY), new Date(NOW - 30 * DAY)); // a file's own time counts as activity
    const gamma = mk('gamma');
    const huge = mk('huge', { '.codeworks/plan/board.md': 'x'.repeat(300 * 1024) });
    const board = boardFor(t.ctx);
    board.usage = new TokenUsage(path.join(root, 'no-logs'));
    t.ctx.snapshot.projects = [
      { name: 'alpha', path: alpha, root, phase: 'Build', plan: { file: 'PLAN.md', done: 3, total: 8 }, lastCommit: { ts: NOW - 2 * DAY }, lastActivity: NOW - 2 * DAY },
      { name: 'beta', path: beta, root, lastActivity: NOW - 30 * DAY },
      { name: 'gamma', path: gamma, root, lastActivity: NOW - 20 * DAY },
      { name: 'huge', path: huge, root, lastActivity: NOW - 20 * DAY },
    ] as never;
    const r = await board.build(NOW);
    const by = (n: string) => r.rows.find((x) => x.name === n)!;
    expect(r.rows.map((x) => x.name)).toEqual(['alpha', 'beta', 'gamma', 'huge']);
    expect(by('alpha')).toMatchObject({ phase: 'Build', openSteps: 5, planned: 2, building: 1, boardNote: null, lastCommit: NOW - 2 * DAY, quiet: false });
    expect(by('beta')).toMatchObject({ planned: null, boardNote: 'unreadable', quiet: true });
    expect(by('gamma')).toMatchObject({ phase: null, openSteps: null, planned: null, building: null, boardNote: 'none', quiet: true });
    expect(by('huge')).toMatchObject({ planned: null, boardNote: 'unreadable' });
    expect(r.quietDays).toBe(14);
    expect(r.note).toBe(NOTE);
    expect(NOTE).not.toMatch(/\$|dollar|price/i);
  });
  it('the quiet flag follows the setting and counts a session\'s activity; a project with no known activity is not flagged', async () => {
    const delta = mk('delta');
    const none = mk('none');
    const board = boardFor(t.ctx);
    t.ctx.snapshot.projects = [{ name: 'delta', path: delta, root, lastActivity: NOW - 20 * DAY }, { name: 'none', path: none, root }] as never;
    expect((await board.build(NOW)).rows.map((x) => [x.name, x.quiet])).toEqual([['delta', true], ['none', false]]);
    const sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: NOW - DAY, session_id: sid, project: 'delta', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: delta } });
    const v = t.ctx.sessions.get(sid)!;
    v.lastEventAt = NOW - DAY;
    expect((await board.build(NOW)).rows[0]).toMatchObject({ quiet: false, sessions: 1 });
    v.status = 'failed'; // Claude exited: not running
    expect((await board.build(NOW)).rows[0]).toMatchObject({ sessions: 0 });
    v.status = 'done';
    expect((await putFeatureSettings(app, t, 'portfolio', { quietDays: 400 })).statusCode).toBe(400);
    expect((await putFeatureSettings(app, t, 'portfolio', { quietDays: 1 })).statusCode).toBe(200);
    expect((await board.build(NOW + 3 * DAY)).rows[0]).toMatchObject({ quiet: true, sessions: 0 });
  });
  it('the test folder is no row: counted, never named; a name or phase is shown as written', async () => {
    const testRoot = mk('cw-test-leftout');
    const ok = mk('fine', { '.codeworks/plan/board.md': BOARD });
    const named = mk('uses-leftout-data', { '.codeworks/plan/board.md': BOARD });
    const board = boardFor(t.ctx);
    t.ctx.snapshot.projects = [
      { name: 'cw-test-leftout', path: testRoot, root, phase: 'x' },
      { name: 'uses-leftout-data', path: named, root },
      { name: 'fine', path: ok, root, phase: 'about leftout stuff' },
    ] as never;
    const r = await board.build(NOW + 10 * 60_000);
    expect(r.rows.map((x) => x.name)).toEqual(['fine', 'uses-leftout-data']);
    expect(r.leftOut).toBe(1);
    expect(r.rows[0].phase).toBe('about leftout stuff');
    expect(JSON.stringify(r)).not.toMatch(/cw-test-leftout/);
  });
  it('a project that is a link into the test folder is left out on its real path', async () => {
    const testRoot = path.join(root, 'cw-test-leftout');
    const link = path.join(root, 'innocent-link');
    fs.symlinkSync(testRoot, link);
    t.ctx.snapshot.projects = [{ name: 'innocent-link', path: link, root }] as never;
    const r = await boardFor(t.ctx).build(NOW + 20 * 60_000);
    expect(r.rows).toEqual([]);
    expect(r.leftOut).toBe(1);
  });
});

describe('nested and stray cases', () => {
  it('a left-out project nested in a kept one takes its own numbers (its sessions still count under the folder they run in); a board with a stray block is unreadable', async () => {
    const outer = mk('outer', { '.codeworks/plan/board.md': '# Planned\n## One\n```\nnever closed\n' });
    const inner = path.join(outer, 'cw-test-leftout');
    fs.mkdirSync(inner);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwpf-nest-'));
    fs.mkdirSync(path.join(dir, '-x'));
    const line = (id: string, cwd: string) => JSON.stringify({ type: 'assistant', timestamp: iso(Date.now() - 1000), cwd, sessionId: id, message: { id, usage: { output_tokens: 100 } } });
    fs.writeFileSync(path.join(dir, '-x', 'o.jsonl'), line('o1', outer) + '\n');
    fs.writeFileSync(path.join(dir, '-x', 'i.jsonl'), line('i1', inner) + '\n');
    const board = boardFor(t.ctx);
    board.usage = new TokenUsage(dir);
    const sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'x', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: inner } });
    t.ctx.sessions.get(sid)!.lastEventAt = Date.now();
    t.ctx.snapshot.projects = [{ name: 'outer', path: outer, root }, { name: 'cw-test-leftout', path: inner, root: outer }] as never;
    const r = await board.build(Date.now() + 40 * 60_000);
    expect(r.rows.map((x) => x.name)).toEqual(['outer']);
    expect(r.rows[0].weekTokens).toBe(100); // not 200: the left-out project's tokens are not the outer row's
    expect(r.rows[0].sessions).toBe(1); // the session in the nested folder still counts under the folder it is in
    expect(r.rows[0]).toMatchObject({ planned: null, boardNote: 'unreadable' });
    expect(r.leftOut).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('the route', () => {
  it('needs a login and answers the rows with the quiet days now set', async () => {
    expect((await putFeatureSettings(app, t, 'portfolio', { quietDays: 3 })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/portfolio' })).statusCode).toBe(401);
    const r = await get('/api/portfolio');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ rows: expect.any(Array), leftOut: expect.any(Number), quietDays: 3 });
  });
});
