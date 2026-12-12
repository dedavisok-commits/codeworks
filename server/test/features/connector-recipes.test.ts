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
import { loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { RECIPES, recipeById, type Recipe } from '../../src/features/connector-recipes/recipes.js';
import { buildRecipe, RecipeError } from '../../src/features/connector-recipes/build.js';
import { ClaudeConfig, type Runner } from '../../src/services/control/claudeConfig.js';
import { keyHit, lineHit } from '../../src/lib/secretLine.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Connector recipes: the fixed list (every stdio recipe pinned exactly, no secret anywhere in it), how a recipe
// becomes form fields, that the form's fields go through the existing preview with nothing hidden or added, and the
// routes: only the person, off answers the marked 404.

const words = (r: Recipe) => [r.title, r.summary, r.name, r.command ?? '', ...(r.args ?? []), r.url ?? '', r.sendsOff, r.needs ?? '', r.signIn ?? '', r.cost.note,
  ...r.safeSettings, ...r.stillCan, ...r.doesNotStop, ...r.secrets.map((s) => s.name + s.why), ...r.blanks.map((b) => b.label + b.example)];

describe('the fixed list', () => {
  it('has three recipes with unique ids and plain required fields', () => {
    expect(RECIPES.map((r) => r.id).sort()).toEqual(['context7', 'github-readonly', 'sentry']);
    for (const r of RECIPES) {
      expect(r.id).toMatch(/^[a-z][a-z0-9-]+$/);
      for (const f of [r.title, r.summary, r.sendsOff]) expect(f.length).toBeGreaterThan(10);
      expect(r.stillCan.length).toBeGreaterThan(0);
      expect(r.doesNotStop.length).toBeGreaterThan(0);
      expect(r.checked.on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.checked.against.length).toBeGreaterThan(0);
      expect(r.docs).toMatch(/^https:\/\//);
    }
  });
  it('pins every program exactly: an exact package version or an image hash, never latest, and remote ones say they are not pinned', () => {
    for (const r of RECIPES) {
      if (r.type === 'http') { expect(r.pin.kind).toBe('remote'); expect(r.url).toMatch(/^https:\/\//); continue; }
      const args = r.args ?? [];
      const spec = args.find((a) => /^@?[\w./-]+@\d+\.\d+\.\d+$/.test(a)) ?? args.find((a) => /@sha256:[0-9a-f]{64}$/.test(a));
      expect([r.id, spec]).toEqual([r.id, expect.any(String)]);
      expect(args.join(' ')).not.toMatch(/latest|next/);
      expect(r.pin.kind).toBe(/sha256/.test(spec ?? '') ? 'digest' : 'version');
      expect(['npx', 'docker']).toContain(r.command);
    }
  });
  it('holds no secret: no key shape, no value after a key name, no login in an address; secret rows are names only', () => {
    for (const r of RECIPES) {
      for (const w of words(r)) {
        // the image hash is the only long hex run, and it is not a key
        // (and the plain list of tool group names, which the broad "random-looking string" check takes for one)
        const t = w.replace(/^[\w./-]+@sha256:[0-9a-f]{64}$/, 'image').replace(/sha256:[0-9a-f]{64}/g, 'sha256:HASH').replace(/GITHUB_TOOLSETS=[a-z_,]+/, 'GITHUB_TOOLSETS=groups');
        expect([r.id, t, keyHit(t)]).toEqual([r.id, t, null]);
      }
      for (const s of r.secrets) expect(s.name).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(JSON.stringify(r)).not.toMatch(/:\/\/[^/\s]*:[^/\s]*@/);
    }
  });
  it('the GitHub recipe is read only with limited groups of tools, and takes its token from a secret row', () => {
    const g = recipeById('github-readonly')!;
    expect(g.args).toEqual(expect.arrayContaining(['GITHUB_READ_ONLY=1', 'GITHUB_LOCKDOWN_MODE=1', 'GITHUB_TOOLSETS=repos,issues,pull_requests']));
    expect(g.secrets.map((s) => s.name)).toEqual(['GITHUB_PERSONAL_ACCESS_TOKEN']);
    expect(g.args).toContain('GITHUB_PERSONAL_ACCESS_TOKEN'); // passed through by name, no value
  });
  it('every recipe\'s cost line is honest: no number without a date and a Claude Code version', () => {
    for (const r of RECIPES) {
      if (r.cost.tokens === null) expect(r.cost.measuredOn).toBeNull();
      else { expect(r.cost.measuredOn).toMatch(/^\d{4}-\d{2}-\d{2}$/); expect(r.cost.claudeCode).toBeTruthy(); }
    }
  });
});

describe('building the form', () => {
  const projects = ['/srv/p/demo'];
  it('builds a command line the form reads back as the same words, and a Sentry address from the blanks', () => {
    const p = buildRecipe(recipeById('context7')!, {}, projects);
    expect(p).toMatchObject({ name: 'context7', scope: 'user', type: 'stdio', url: '', project: '', secretRows: [] });
    expect(p.commandLine).toBe('npx -y @upstash/context7-mcp@4.6.0');
    const s = buildRecipe(recipeById('sentry')!, { blanks: { org: 'my-team', project: 'my-app' }, scope: 'local', project: '/srv/p/demo' }, projects);
    expect(s).toMatchObject({ type: 'http', url: 'https://mcp.sentry.dev/mcp/my-team/my-app', scope: 'local', project: '/srv/p/demo', commandLine: '' });
  });
  it('refuses blanks that could change the address, and unknown scopes or projects', () => {
    const sentry = recipeById('sentry')!;
    for (const bad of ['', 'a/b', '../x', 'a?b=1', 'a b', 'A', 'x'.repeat(65), '-a', 'a#b', 'a@b']) {
      expect(() => buildRecipe(sentry, { blanks: { org: bad, project: 'ok' } }, projects), bad).toThrow(RecipeError);
    }
    expect(() => buildRecipe(sentry, { blanks: { org: 'a' } }, projects)).toThrow(/Project slug/);
    expect(() => buildRecipe(sentry, { blanks: { org: 'a', project: 'b' }, scope: 'galaxy' }, projects)).toThrow(/scope/);
    expect(() => buildRecipe(sentry, { blanks: { org: 'a', project: 'b' }, scope: 'local', project: '/etc' }, projects)).toThrow(/project folders/);
    expect(() => buildRecipe(recipeById('context7')!, { name: 'bad name!' }, projects)).toThrow(/name/);
  });
  it('never puts a key into a project file: a recipe with a secret row refuses project scope', () => {
    const g = recipeById('github-readonly')!;
    expect(() => buildRecipe(g, { scope: 'project', project: '/srv/p/demo' }, projects)).toThrow(/never written into a project/);
    expect(buildRecipe(g, { scope: 'local', project: '/srv/p/demo' }, projects).secretRows).toHaveLength(1);
    // one without a secret may go in a project file
    expect(buildRecipe(recipeById('context7')!, { scope: 'project', project: '/srv/p/demo' }, projects).scope).toBe('project');
  });
});

describe('through the existing preview: nothing is hidden, nothing is added', () => {
  let tmp: string;
  beforeAll(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrecipes-'))); fs.writeFileSync(path.join(tmp, '.claude.json'), '{}'); });
  afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
  const svc = () => new ClaudeConfig({
    home: tmp, projects: () => [], inventory: async () => null, bundledDescriptions: async () => new Map(), now: () => new Date(),
    hasSecond: () => false, run: (async () => ({ code: 0, stdout: '', stderr: '', timedOut: false })) as Runner,
  });
  const splitLike = (line: string) => line.split(' ');
  it.each(RECIPES.map((r) => [r.id]))('%s: the preview shows the pinned program in full and the secret as a mask', (id) => {
    const r = recipeById(id)!;
    const f = buildRecipe(r, { blanks: { org: 'my-team', project: 'my-app' } }, []);
    const body = f.type === 'stdio'
      ? { op: 'add', name: f.name, scope: f.scope, type: 'stdio', command: splitLike(f.commandLine)[0], args: splitLike(f.commandLine).slice(1), env: Object.fromEntries(f.secretRows.map((s) => [s.name, 'ghp_' + 'Zz9'.repeat(12)])) }
      : { op: 'add', name: f.name, scope: f.scope, type: 'http', url: f.url };
    const pv = svc().previewMcp(body, 'S1');
    // the whole of the recipe's program shows, including the image hash and the exact version
    const pin = (r.args ?? []).find((a) => /@sha256:|@\d+\.\d+\.\d+$/.test(a));
    if (pin) expect(pv.command).toContain(pin);
    if (r.type === 'http') expect(pv.command).toContain(f.url);
    expect(pv.command).not.toContain('Zz9Zz9');
    if (f.secretRows.length) expect(pv.command).toMatch(/-e GITHUB_PERSONAL_ACCESS_TOKEN=/);
    expect(pv.effect).toMatch(/Adds MCP server/);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx; let app: FastifyInstance; let restore: () => void;
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  beforeAll(async () => {
    t = makeCtx([]);
    restore = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /connector-recipes/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); });

  it('is an Add-ons feature, on by default; switched off, its routes answer the marked 404', async () => {
    const on = await app.inject({ method: 'GET', url: '/api/connector-recipes', headers: auth() });
    expect(on.statusCode).toBe(200);
    expect(on.json().recipes).toHaveLength(3);
    expect((await setFeature(app, t, 'connector-recipes', false)).statusCode).toBe(200);
    const off = await app.inject({ method: 'GET', url: '/api/connector-recipes', headers: auth() });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('connector-recipes');
    expect((await setFeature(app, t, 'connector-recipes', true)).statusCode).toBe(200);
  });
  it('builds a form for the person, and refuses a Claude session\'s programs', async () => {
    const post = (headers: Record<string, string>, payload: object) => app.inject({ method: 'POST', url: '/api/connector-recipes/build', headers, payload });
    const ok = await post(auth(), { id: 'context7' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().form.commandLine).toBe('npx -y @upstash/context7-mcp@4.6.0');
    expect((await post(auth(), { id: 'nope' })).statusCode).toBe(404);
    expect((await post(auth(), { id: 'sentry', blanks: { org: 'a/b', project: 'c' } })).statusCode).toBe(400);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'x' }));
    expect((await post(auth(), { id: 'context7' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/connector-recipes', headers: auth() })).statusCode).toBe(403);
    setCallingPane(null);
  });
  it('lineHit is not tripped by the recipe text a person is shown', () => {
    for (const r of RECIPES) for (const w of [r.summary, r.sendsOff, ...r.doesNotStop]) expect(lineHit(w, w)).toBeNull();
  });
});
