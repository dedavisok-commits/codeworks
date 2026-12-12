import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import newProjectRoutes from '../../src/routes/newProject.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { EDU_DEFAULT } from '../../src/features/types.js';
import { projectTreeProblem } from '../../src/lib/safeTree.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { feature } from '../../src/features/role-presets/index.js';
import { ROLES, roleById } from '../../src/features/role-presets/roles.js';
import { parseRoleSettings } from '../../src/features/role-presets/state.js';
import { setPythonPathsForTests } from '../../src/features/role-presets/newProject.js';
import { STARTER_FILES, STARTER_NOTE, STARTER_PROMPT } from '../../src/features/role-presets/starter.js';
import { browserHeaders, setGroup, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Role presets and a first real project (Education group; assumptions in the pending note and the Help topic).
const MAIN = '# Main\n\n## HARD RULE: Off limits\n\nNever.\n\n**This rule spreads to every folder.** Every folder must carry this section in its\nCLAUDE.md, word for word.\n';
let tmp: string;
let t: TestCtx;
let app: FastifyInstance;
let root: string;
let restoreEdition: (() => void) | null = null;
const prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME;

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwroles-')));
  root = path.join(tmp, 'roots'); fs.mkdirSync(root);
  const home = path.join(tmp, 'home'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), MAIN);
  process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
  restoreEdition = setEditionForTests('home');
  t = makeCtx([root]);
  const f = await loadFeatures(t.ctx);
  app = await buildApp(t.ctx, [newProjectRoutes, featureRoutes, f.routes]);
});
afterAll(async () => {
  setPythonPathsForTests(null); setCallingPane(null);
  await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
});
const req = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
/** A call as the person's own browser makes it (the login, its token, Apache's stamp, counted as coming through Apache). */
async function asPerson(url: string, payload: unknown) {
  const was = setViaApacheForTests(viaTestHeader);
  try { return await app.inject({ method: 'POST', url, payload: payload as object, headers: browserHeaders(t) }); } finally { setViaApacheForTests(was); }
}
const settings = () => t.ctx.settings.get();

describe('the definition', () => {
  it('is an Education feature in both editions: on in the clean edition, off at home, one switch for the group', () => {
    expect(feature).toMatchObject({ id: 'role-presets', group: 'edu', edition: 'both', defaultOn: EDU_DEFAULT, idea: 25 });
    expect(EDU_DEFAULT).toEqual({ home: false, clean: true });
  });
  it('has two choices, Guide me and Show me everything, kept in one table; Guide me keeps the Terminal and the Preview', () => {
    expect(ROLES.map((r) => r.id)).toEqual(['guide', 'all']);
    const guide = roleById('guide')!;
    expect(guide.windows).toEqual(expect.arrayContaining(['conversation', 'terminal', 'preview', 'plan']));
    expect(guide.settings).toEqual({ defaultMode: 'acceptEdits', defaultModel: 'sonnet', allowBypass: false, coordinator: false });
    expect(roleById('all')).toMatchObject({ settings: null, windows: null, layout: null });
    expect(roleById('student')).toBeUndefined();
  });
  it('reads its saved value strictly', () => {
    expect(parseRoleSettings(undefined)).toEqual({ role: null, before: null, applied: null, firstProject: false });
    expect(parseRoleSettings({ role: 'guide', firstProject: true })).toMatchObject({ role: 'guide', firstProject: true });
    for (const bad of [{ role: 'teacher' }, 'guide', { firstProject: 'yes' }, { before: { defaultMode: 1 } }, []]) expect(() => parseRoleSettings(bad), JSON.stringify(bad)).toThrow();
  });
});

describe('off at home until the Education switch is on; then the choices', () => {
  it('answers 404 with the off marker while off, and works after the person turns the group on', async () => {
    expect(featureOn('role-presets')).toBe(false);
    const off = await req('GET', '/api/role-presets');
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('role-presets');
    expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
    expect(featureOn('role-presets')).toBe(true);
    const r = (await req('GET', '/api/role-presets')).json();
    expect(r).toMatchObject({ role: null, firstProject: false });
    expect(r.roles.map((x: { id: string }) => x.id)).toEqual(['guide', 'all']);
  });
});

describe('choosing', () => {
  it('Guide me writes the defaults (a cheaper model, accept edits, Bypass off, no Coordinator) and remembers what they were', async () => {
    t.ctx.settings.update({ defaultMode: 'auto', defaultModel: 'opus', allowBypass: true, coordinator: true });
    const r = await asPerson('/api/role-presets/choose', { role: 'guide' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ role: 'guide' });
    expect(settings()).toMatchObject({ defaultMode: 'acceptEdits', defaultModel: 'sonnet', allowBypass: false, coordinator: false });
    const saved = parseRoleSettings(t.ctx.kv.get('feature:role-presets:settings', null));
    expect(saved).toMatchObject({ role: 'guide', before: { defaultMode: 'auto', defaultModel: 'opus', allowBypass: true, coordinator: true }, applied: { defaultModel: 'sonnet' } });
  });
  it('tells every open page that the settings changed, only when a default changed', async () => {
    const heard: unknown[] = [];
    const listen = (m: unknown) => heard.push(m);
    t.ctx.bus.on('broadcast', listen);
    try {
      await asPerson('/api/role-presets/choose', { role: 'guide' });
      expect(heard).toContainEqual({ t: 'settings' });
      heard.length = 0;
      await asPerson('/api/role-presets/choose', { role: 'guide' }); // already in place: the same values are written again
      expect(heard.filter((m) => (m as { t: string }).t === 'settings').length).toBeLessThanOrEqual(1);
    } finally { t.ctx.bus.removeListener('broadcast', listen); }
  });
  it('Show me everything puts back what Guide me wrote, but not a default the person changed since', async () => {
    t.ctx.settings.update({ defaultModel: 'haiku' }); // the person's own change after Guide me
    const r = await asPerson('/api/role-presets/choose', { role: 'all' });
    expect(r.json()).toMatchObject({ role: 'all' });
    expect(settings()).toMatchObject({ defaultMode: 'auto', defaultModel: 'haiku', allowBypass: true, coordinator: true });
    expect(parseRoleSettings(t.ctx.kv.get('feature:role-presets:settings', null))).toMatchObject({ role: 'all', before: null, applied: null });
  });
  it('Show me everything on its own changes no setting', async () => {
    const before = { ...settings() };
    await asPerson('/api/role-presets/choose', { role: 'all' });
    expect(settings()).toEqual(before);
  });
  it('is only the person\'s: a call without the browser\'s stamp or from a Claude session is refused, and nothing changes', async () => {
    const before = { ...settings() };
    const noStamp = await req('POST', '/api/role-presets/choose', { role: 'guide' });
    expect(noStamp.statusCode).toBe(403);
    expect(noStamp.json().error).toMatch(/Only you can choose a starting role/);
    setCallingPane(async () => ({ tmux: 'cw-x-1', id: 'sid' }));
    try { expect((await asPerson('/api/role-presets/choose', { role: 'guide' })).statusCode).toBe(403); } finally { setCallingPane(null); }
    expect(settings()).toEqual(before);
    expect((await asPerson('/api/role-presets/choose', { role: 'teacher' })).statusCode).toBe(400);
    expect((await asPerson('/api/role-presets/choose', {})).statusCode).toBe(400);
  });
});

describe('the guided first project', () => {
  const start = () => vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-x-1', sessionId: 'sid' });
  it('the starter is plain files with one bug, and nothing the new project\'s tree refuses', () => {
    expect(Object.keys(STARTER_FILES).sort()).toEqual(['index.html', 'script.js', 'style.css']);
    for (const p of Object.keys(STARTER_FILES)) expect(projectTreeProblem(p), p).toBeNull();
    // the bug: the page's button has one id, the script looks for another
    expect(STARTER_FILES['index.html']).toContain('id="greet-button"');
    expect(STARTER_FILES['script.js']).toContain("getElementById('greetButton')");
    expect(STARTER_FILES['index.html']).not.toContain('greetButton');
  });
  it('the first message asks one multiple-choice question first, and the note speaks to a beginner', () => {
    expect(STARTER_PROMPT).toMatch(/ONE multiple-choice question/);
    expect(STARTER_PROMPT).toMatch(/python3 -m http\.server/);
    expect(STARTER_PROMPT).toContain('--bind 127.0.0.1'); // never a port open to the network
    expect(STARTER_NOTE).toMatch(/plain words/);
  });
  it('makes the folder with the starter in the first commit, the note in CLAUDE.md, the message to the session, and remembers it was made', async () => {
    const sp = start();
    try {
      const r = await req('POST', '/api/projects/new', { root, name: 'my-first-page', parts: { 'role-presets': { first: true } }, session: { snapshot: false } });
      expect(r.statusCode).toBe(200);
      const dir = r.json().dir as string;
      expect(execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8' }).split('\n').filter(Boolean).sort()).toEqual(['CLAUDE.md', 'index.html', 'script.js', 'style.css']);
      expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')).toContain(STARTER_NOTE);
      expect(sp).toHaveBeenCalledWith(expect.objectContaining({ project: dir, prompt: STARTER_PROMPT }));
      expect((await req('GET', '/api/role-presets')).json().firstProject).toBe(true);
    } finally { sp.mockRestore(); }
  });
  it('a message the person typed wins over the starter\'s', async () => {
    const sp = start();
    try {
      const r = await req('POST', '/api/projects/new', { root, name: 'my-first-page-2', parts: { 'role-presets': { first: true } }, session: { snapshot: false, prompt: 'Hello Claude' } });
      expect(r.statusCode).toBe(200);
      expect(sp).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Hello Claude' }));
    } finally { sp.mockRestore(); }
  });
  it('refuses before anything is made on a server with no Python 3, or a value that is not the choice', async () => {
    const sp = start();
    try {
      setPythonPathsForTests([path.join(tmp, 'no-python')]);
      const r = await req('POST', '/api/projects/new', { root, name: 'no-python', parts: { 'role-presets': { first: true } } });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/no Python 3/);
      expect(fs.existsSync(path.join(root, 'no-python'))).toBe(false);
      setPythonPathsForTests(null);
      for (const [i, v] of [{ first: false }, 'yes', {}, [], { first: 1 }].entries()) {
        expect((await req('POST', '/api/projects/new', { root, name: `bad-first-${i}`, parts: { 'role-presets': v } })).statusCode, JSON.stringify(v)).toBe(400);
        expect(fs.existsSync(path.join(root, `bad-first-${i}`))).toBe(false);
      }
    } finally { setPythonPathsForTests(null); sp.mockRestore(); }
  });
  it('is refused while the switch is off, and nothing is made', async () => {
    expect((await setGroup(app, t, 'edu', false)).statusCode).toBe(200);
    const sp = start();
    try {
      const r = await req('POST', '/api/projects/new', { root, name: 'off-first', parts: { 'role-presets': { first: true } } });
      expect(r.statusCode).toBe(409);
      expect(fs.existsSync(path.join(root, 'off-first'))).toBe(false);
      expect((await req('GET', '/api/role-presets')).statusCode).toBe(404);
    } finally { sp.mockRestore(); await setGroup(app, t, 'edu', true); }
  });
});
