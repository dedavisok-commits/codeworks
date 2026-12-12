import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import modsRoutes, { parseQuery } from '../src/routes/mods.js';
import { Mods, resetModsService } from '../src/services/mods/index.js';
import type { CatalogueRow, Pin } from '../src/services/mods/types.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { setViaApacheForTests } from '../src/lib/viaApache.js';
import { browserHeaders, viaTestHeader } from './helpers/featureSwitch.js';

// The Mods window's routes: login and CSRF, every project a folder under the roots, the
// install-to-turn-on flow end to end over HTTP with a made-up mod, and Sessions.modsForLaunch wired.

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let proj: string;
const C1 = 'c'.repeat(40);
const pin: Pin = { repo: 'someone/demo-mod', commit: C1, path: '.' };
const row: CatalogueRow = {
  id: 'gh:someone/demo-mod:.', name: 'demo-mod', description: 'A demo', author: null, homepage: null, pin, stars: 1, installs: null, updatedAt: null,
  reach: null, check: 'passed', draws: [], calls: [], community: true, anthropic: null, license: null, archived: false, installable: true,
};
const verdict = {
  summary: 'Fine.', recommendation: 'ok' as const, reaches: Object.fromEntries(['files', 'programs', 'network', 'environment'].map((k) => [k, { uses: false, what: '', why: '' }])) as never,
  dataGoesTo: 'Nowhere off this computer', secrets: { touches: false, what: '' }, offLimits: { touches: false, what: '' }, changesClaude: '', concerns: [], filesRead: 1, needsColumns: null,
};
let mods: Mods;

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwmodsroutes-')));
  proj = path.join(root, 'projects', 'demo');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(path.join(root, 'outside'));
  t = makeCtx([path.join(root, 'projects')]);
  resetModsService();
  mods = new Mods({
    dir: path.join(root, 'mods'),
    catalogue: {
      rows: async () => ({ rows: [row], sources: { community: { ok: true, count: 1, fetchedAt: 1 }, anthropic: { ok: true, count: 0, fetchedAt: 1 } } }),
      page: async (q, installed) => ({ total: 1, offset: q.offset ?? 0, rows: [{ ...row, installedKey: installed.get(row.id) ?? null }], sources: { community: { ok: true, count: 1, fetchedAt: 1 }, anthropic: { ok: true, count: 0, fetchedAt: 1 } } }),
      row: async (id) => (id === row.id ? row : null),
    },
    sessions: () => [],
    killLeftovers: () => 0,
    // Never the real claude: the cost command is pretended.
    runDetails: async () => ({ code: 0, stdout: '2.1.321 (Claude Code)\ndemo-mod 1.0.0\n\nComponent inventory\n  Skills (1)  hello\n  Agents (0)\n  Hooks (1)  SessionStart  (harness-only — no model context cost)\n  MCP servers (0)\n  LSP servers (0)\n\nProjected token cost\n  Always-on:   ~30 tok   added to every session\n', stderr: '' }),
    store: {
      commitOnRepo: async () => ({ ok: true as const }),
      downloadPinned: async (_p: Pin, work: string) => {
        const x = path.join(work, 'x');
        fs.mkdirSync(path.join(x, '.claude-plugin'), { recursive: true });
        fs.writeFileSync(path.join(x, '.claude-plugin', 'plugin.json'), '{"name":"demo-mod"}');
        return x;
      },
    },
    review: {
      validatePlugin: async () => ({ ok: true, errors: [], warnings: [], notes: [] }),
      reviewMod: async () => ({ verdict, raw: '' }),
      secretPathsFor: () => [], offLimitsNames: () => [],
    },
  });
  app = await buildApp(t.ctx, [(a, c) => modsRoutes(a, c, () => mods)]);
});
afterAll(async () => {
  await app.close(); await t.cleanup(); resetModsService();
  const unlock = (d: string) => { try { fs.chmodSync(d, 0o700); for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.lstatSync(p).isDirectory()) unlock(p); } } catch { /* gone */ } };
  unlock(root);
  fs.rmSync(root, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST', url: string, payload?: unknown, o: { login?: boolean; csrf?: boolean } = {}) =>
  app.inject({ method, url, payload: payload as object, headers: o.login === false ? {} : { cookie: t.cookie, ...(o.csrf === false ? {} : { 'x-csrf-token': t.csrf }) } });

describe('Mods routes', () => {
  it('need a login, and a CSRF token to change anything', async () => {
    expect((await call('GET', '/api/mods/mine', undefined, { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/mods/install', { rowId: row.id, project: proj }, { csrf: false })).statusCode).toBe(403);
  });

  it('GET /api/mods/shelf lists the shipped Recommended list for a signed-in person only', async () => {
    expect((await call('GET', '/api/mods/shelf', undefined, { login: false })).statusCode).toBe(401);
    const r = (await call('GET', '/api/mods/shelf')).json();
    expect(r.entries.length).toBeGreaterThan(0);
    expect(r.entries[0]).toMatchObject({ rowId: expect.stringMatching(/^shelf:/), installedKey: null, installing: false });
  });

  it('GET /api/mods/languages needs a login and a project folder, and reports the project\'s languages', async () => {
    expect((await call('GET', `/api/mods/languages?project=${encodeURIComponent(proj)}`, undefined, { login: false })).statusCode).toBe(401);
    expect((await call('GET', '/api/mods/languages?project=relative')).statusCode).toBe(400);
    expect((await call('GET', `/api/mods/languages?project=${encodeURIComponent(path.join(root, 'outside'))}`)).statusCode).toBe(400);
    fs.writeFileSync(path.join(proj, 'x.py'), 'print(1)\n');
    const r = (await call('GET', `/api/mods/languages?project=${encodeURIComponent(proj)}`)).json();
    expect(r.languages.map((l: { id: string }) => l.id)).toContain('python');
    expect(r.languages[0].memory).toBe('not measured');
  });

  it('the behaviour-test routes need a login and CSRF, and a mod that is not in My mods is refused', async () => {
    expect((await call('GET', '/api/mods/eval?key=x', undefined, { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/mods/eval/run', { key: 'x' }, { csrf: false })).statusCode).toBe(403);
    const was = setViaApacheForTests(viaTestHeader);
    try {
      const asPerson = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: browserHeaders(t) });
      expect((await asPerson('POST', '/api/mods/eval/plan', { key: 'x', cases: [], runs: 1 })).statusCode).toBe(400);
      expect((await asPerson('POST', '/api/mods/eval/plan', { key: 'no-such-mod-111111111111-22222222', cases: [], runs: 1 })).statusCode).toBe(404);
      expect((await asPerson('GET', '/api/mods/eval?key=x')).statusCode).toBe(400);
    } finally { setViaApacheForTests(was); }
  });

  it('the behaviour-test routes are the person\'s own (lib/personCheck.ts): a login and CSRF alone, without the browser\'s way in, are refused', async () => {
    // Before a security fix these four only refused a call from a session's own programs; a call that could not be placed got through.
    for (const [m, u, b] of [['GET', '/api/mods/eval?key=x', undefined], ['POST', '/api/mods/eval/plan', { key: 'x', cases: [], runs: 1 }], ['POST', '/api/mods/eval/run', { key: 'x', cases: [], runs: 1, confirmRuns: 2 }], ['POST', '/api/mods/eval/cancel', { key: 'x' }]] as const) {
      const r = await call(m, u, b);
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toMatch(/by a person in the Mods window/);
    }
  });

  it('Run is held for every caller, the person included, while Show what it will use and the last result still answer', async () => {
    const was = setViaApacheForTests(viaTestHeader);
    try {
      const asPerson = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: browserHeaders(t) });
      const r = await asPerson('POST', '/api/mods/eval/run', { key: 'no-such-mod-111111111111-22222222', cases: [], runs: 1, confirmRuns: 2 });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toBe("Behaviour tests are held: a tested mod could read this account's Claude login. Waiting on a decision.");
      expect((await asPerson('POST', '/api/mods/eval/plan', { key: 'no-such-mod-111111111111-22222222', cases: [], runs: 1 })).statusCode).toBe(404);
    } finally { setViaApacheForTests(was); }
  });

  it('refuse a project outside the roots and a relative one', async () => {
    expect((await call('GET', `/api/mods/project?project=${encodeURIComponent(path.join(root, 'outside'))}`)).statusCode).toBe(400);
    expect((await call('GET', '/api/mods/project?project=demo')).statusCode).toBe(400);
    expect((await call('POST', '/api/mods/install', { rowId: row.id, project: '/etc' })).statusCode).toBe(400);
    // A subfolder means its project (where its sessions look mods up); the root itself is no project.
    fs.mkdirSync(path.join(proj, 'web'), { recursive: true });
    expect((await call('GET', `/api/mods/project?project=${encodeURIComponent(path.join(proj, 'web'))}`)).json().project).toBe(proj);
    expect((await call('GET', `/api/mods/project?project=${encodeURIComponent(path.join(root, 'projects'))}`)).statusCode).toBe(400);
  });

  it('read the catalogue query safely', () => {
    expect(parseQuery({ sort: 'stars', dir: 'desc', reach: ['1', '9', 'unknown'], check: 'passed,bogus', source: 'x', installed: '1', limit: '5000', offset: '-3' }))
      .toMatchObject({ sort: 'stars', dir: 'desc', reach: ['1', 'unknown'], check: ['passed'], source: 'all', installed: true, limit: 200, offset: 0 });
    expect(parseQuery({ sort: 'evil' }).sort).toBeUndefined();
  });

  it('Install, the check, Turn on for this project, then a launch of the project loads it', async () => {
    const j = await call('POST', '/api/mods/install', { rowId: row.id, project: proj });
    expect(j.statusCode).toBe(200);
    await mods.idle();
    const st = (await call('GET', `/api/mods/project?project=${encodeURIComponent(proj)}`)).json();
    expect(st.jobs[0]).toMatchObject({ stage: 'ready', turnOn: { allowed: true } });
    expect(t.ctx.sessions.modsForLaunch(proj).dirs).toEqual([]); // pending: not yet
    const a = await call('POST', '/api/mods/approve', { jobId: st.jobs[0].id, project: proj });
    expect(a.statusCode).toBe(200);
    expect(a.json().on[0].key).toBe(st.jobs[0].key);
    expect(t.ctx.sessions.modsForLaunch(proj).keys).toEqual([st.jobs[0].key]);
    const page = (await call('GET', '/api/mods/catalogue?sort=name')).json();
    expect(page.rows[0].installedKey).toBe(st.jobs[0].key);
    expect((await call('POST', '/api/mods/install', { rowId: row.id, project: proj })).statusCode).toBe(409);
    expect((await call('GET', `/api/mods/check?key=${st.jobs[0].key}`)).json().record.status).toBe('approved');
    expect((await call('GET', '/api/mods/check?key=../../etc')).statusCode).toBe(400);
    const off = await call('POST', '/api/mods/off', { project: proj, key: st.jobs[0].key });
    expect(off.json().on).toEqual([]);
    expect(t.ctx.sessions.modsForLaunch(proj).keys).toEqual([]);
    expect((await call('POST', '/api/mods/remove', { key: st.jobs[0].key })).json().mods).toEqual([]);
  });

  it('Restart session refuses a session that is not running in CodeWorks', async () => {
    expect((await call('POST', '/api/mods/restart', { tmux: 'cw-demo-9' })).statusCode).toBe(404);
    expect((await call('POST', '/api/mods/restart', {})).statusCode).toBe(400);
  });
});
