import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { setEditionForTests } from '../../src/profile/index.js';
import { featureOn, loadFeatures, setGroupOn, stopFeatures } from '../../src/features/loader.js';
import setupRoutes from '../../src/routes/setup.js';
import { ClaudeLogin, LOGIN_ARGS, setClaudeLoginForTests } from '../../src/services/claudeLogin.js';
import { clearLoginCache } from '../../src/services/accounts.js';
import { SCHOOL_SIGNIN_ASSUMPTIONS } from '../../src/features/school-signin/assumptions.js';
import { signInModeFor } from '../../src/features/school-signin/mode.js';
import { feature } from '../../src/features/school-signin/index.js';
import { EDU_DEFAULT } from '../../src/features/types.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { GOOD_CODE, fakeClaude } from '../fakeClaude.js';

// School sign-in path: the Console sign-in is a second, fixed choice that only adds to the Claude account
// sign-in. No mode is the old sign-in exactly; the Console one runs only while the Education switch is on; anything else,
// and a feature that isn't loaded, is refused before anything runs. Against a pretend `claude` (fakeClaude.ts): never the
// real Claude Code, never a real login, no school or identity provider contacted. The login, CSRF and setup-stage checks in
// front of these routes are the app's (cleanSignIn.test.ts runs the same route through them); this file tests the route's
// own choice with the setup routes alone.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cwschoolsignin-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe('the definition and the assumptions', () => {
  it('is an Education feature for both editions, on in clean and off at home', () => {
    expect(feature).toMatchObject({ id: 'school-signin', group: 'edu', edition: 'both', idea: 113 });
    expect(feature.defaultOn).toEqual(EDU_DEFAULT);
    expect(feature.routes).toBeUndefined(); // no routes of its own: the core route asks mode.ts
  });
  it('the written assumptions: Console offered; no --sso, no --email, no login-limiting settings, door unchanged', () => {
    expect(SCHOOL_SIGNIN_ASSUMPTIONS).toEqual({ consoleChoice: true, forceSso: false, emailPrefill: false, writesLoginSettings: false, gateUnchanged: true });
    expect(Object.isFrozen(SCHOOL_SIGNIN_ASSUMPTIONS)).toBe(true);
  });
  it('the arguments are a fixed list: exactly two sign-ins, nothing typed joins them, never --sso or --email', () => {
    expect(LOGIN_ARGS).toEqual({ claudeai: ['auth', 'login', '--claudeai'], console: ['auth', 'login', '--console'] });
    for (const args of Object.values(LOGIN_ARGS)) for (const bad of ['--sso', '--email']) expect(args).not.toContain(bad);
    expect(Object.isFrozen(LOGIN_ARGS) && Object.isFrozen(LOGIN_ARGS.console)).toBe(true);
  });
});

describe('signInModeFor', () => {
  it('no mode, or claudeai, is the Claude account sign-in whether the feature is on or off', () => {
    for (const on of [true, false]) {
      expect(signInModeFor(undefined, on)).toEqual({ mode: 'claudeai' });
      expect(signInModeFor('claudeai', on)).toEqual({ mode: 'claudeai' });
    }
  });
  it('console only while on; off is a 403', () => {
    expect(signInModeFor('console', true)).toEqual({ mode: 'console' });
    expect(signInModeFor('console', false)).toMatchObject({ status: 403, error: expect.stringMatching(/turned off/) });
  });
  it('anything else is a 400, on or off: other words, other case, padding, numbers, null, objects, arrays', () => {
    for (const bad of ['', 'Console', 'CONSOLE', ' console', 'console ', 'sso', '--sso', '--console', 'console --email x@y.z', 'api', 'toString', '__proto__', 'hasOwnProperty', 1, 0, null, true, {}, ['console'], { mode: 'console' }]) {
      for (const on of [true, false]) expect(signInModeFor(bad, on), `${JSON.stringify(bad)} ${on}`).toMatchObject({ status: 400 });
    }
  });
});

describe('ClaudeLogin.start(mode)', () => {
  it('runs the exact arguments for each mode; a waiting sign-in of the other kind is replaced, not reused', async () => {
    const f = fakeClaude(path.join(scratch, 'svc'));
    const c = new ClaudeLogin({ bin: f.bin });
    try {
      await c.start('console');
      expect(JSON.parse(fs.readFileSync(`${f.state}.env`, 'utf8')).args).toEqual(['auth', 'login', '--console']);
      expect(await c.status()).toMatchObject({ running: true, mode: 'console' });
      await c.start('claudeai');
      expect(JSON.parse(fs.readFileSync(`${f.state}.env`, 'utf8')).args).toEqual(['auth', 'login', '--claudeai']);
      expect(await c.status()).toMatchObject({ running: true, mode: 'claudeai' });
      expect(await c.code(GOOD_CODE)).toEqual({ ok: true });
      const done = await c.status();
      expect(done).toEqual({ running: false, signedIn: true, email: 'sam@example.com', plan: 'max' });
    } finally { c.stop(); clearLoginCache(); }
  });
  it('refuses a mode outside the list itself, before anything runs', async () => {
    const f = fakeClaude(path.join(scratch, 'svc2'));
    const c = new ClaudeLogin({ bin: f.bin });
    for (const bad of ['sso', 'toString', '__proto__', '']) {
      await expect(c.start(bad as never)).rejects.toThrow(/Pick Claude account/);
    }
    expect(fs.existsSync(`${f.state}.env`)).toBe(false);
    expect(c.running()).toBe(false);
  });
});

describe('POST /api/claude-login/start, by the switch', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  const f = fakeClaude(path.join(scratch, 'route'));
  const argsRun = () => (fs.existsSync(`${f.state}.env`) ? JSON.parse(fs.readFileSync(`${f.state}.env`, 'utf8')).args : null);
  const start = (body?: unknown) => app.inject({ method: 'POST', url: '/api/claude-login/start', ...(body === undefined ? {} : { payload: body as object }) });
  const forget = () => { fs.rmSync(`${f.state}.env`, { force: true }); };

  beforeAll(async () => {
    t = makeCtx();
    restore = setEditionForTests('clean');
    setClaudeLoginForTests(new ClaudeLogin({ bin: f.bin }));
    app = Fastify();
    await app.register(async (a) => setupRoutes(a, t.ctx));
    await app.ready();
  });
  afterAll(async () => {
    await stopFeatures();
    setClaudeLoginForTests(null); clearLoginCache();
    restore(); await app.close(); await t.cleanup();
  });

  it('before the features are loaded the Console sign-in is refused (fails closed); the Claude one works as before', async () => {
    expect(featureOn('school-signin')).toBe(false);
    const r = await start({ mode: 'console' });
    expect(r.statusCode).toBe(403);
    expect(argsRun()).toBeNull();
    expect((await start({})).statusCode).toBe(200);
    expect(argsRun()).toEqual(['auth', 'login', '--claudeai']);
    forget();
    expect((await start()).statusCode).toBe(200); // no body at all: the same sign-in still waiting
  });

  it('on in clean by default: the Console sign-in runs with exactly --console', async () => {
    const loaded = await loadFeatures(t.ctx);
    expect(loaded.problems.filter((p) => p.includes('school-signin'))).toEqual([]);
    expect(featureOn('school-signin')).toBe(true);
    forget();
    const r = await start({ mode: 'console' });
    expect(r.statusCode).toBe(200);
    expect(r.json().url).toMatch(/^https:\/\/claude\.com\//);
    expect(argsRun()).toEqual(['auth', 'login', '--console']);
  });

  it('a mode outside the list is a 400 and runs nothing, even while on', async () => {
    forget();
    for (const mode of ['sso', 'Console', 1, null, ['console']]) {
      const r = await start({ mode });
      expect(r.statusCode, JSON.stringify(mode)).toBe(400);
    }
    expect(argsRun()).toBeNull();
  });

  it('with the Education switch off the Console sign-in is a 403 again; the Claude one is untouched', async () => {
    await setGroupOn('edu', false);
    expect(featureOn('school-signin')).toBe(false);
    forget();
    expect((await start({ mode: 'console' })).statusCode).toBe(403);
    expect(argsRun()).toBeNull();
    expect((await start({ mode: 'claudeai' })).statusCode).toBe(200);
    expect(argsRun()).toEqual(['auth', 'login', '--claudeai']);
  });

  it('at home the route is not there at all, whatever the mode', async () => {
    const back = setEditionForTests('home');
    try {
      for (const body of [{}, { mode: 'console' }, { mode: 'claudeai' }]) expect((await start(body)).statusCode).toBe(404);
    } finally { back(); }
  });
});
