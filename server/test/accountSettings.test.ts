import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { testProject } from './testProject.js';
import { profile } from '../src/profile/index.js';

// A throwaway projects folder with its "test" project (never a real folder of this machine).
const TP = testProject();

// Settings › Claude accounts (2026-10-18): names, the default start account, and the Sign in session.
const h = vi.hoisted(() => ({ second: true, login: { '1': true, '2': true } as Record<string, boolean>, plan: { '1': 'max', '2': 'pro' } as Record<string, string> }));
vi.mock('../src/services/accounts.js', async (orig) => {
  const real = await orig<typeof import('../src/services/accounts.js')>();
  return {
    ...real,
    accounts: () => (h.second ? [real.accountById('1'), real.accountById('2')] : [real.accountById('1')]),
    loginState: async (id: '1' | '2') => ({ loggedIn: h.login[id], plan: h.plan[id], at: Date.now() }),
  };
});

const { buildApp } = await import('../src/app.js');
const { makeCtx } = await import('./testctx.js');
const { noteTyped, clearTyped } = await import('../src/services/typing.js');
const { Sessions } = await import('../src/services/sessions.js');
const { accountById, accounts, clearAccountNames, loadAccountNames, renameAccount, SECOND } = await import('../src/services/accounts.js');
const { preferredAccount, readDefaultAccount, usedPercent } = await import('../src/services/accountChoice.js');
type TestCtx = ReturnType<typeof makeCtx>;

const kvOf = (init: Record<string, unknown> = {}) => {
  const store = new Map<string, unknown>(Object.entries(init));
  return { get: <T>(k: string, d: T) => (store.has(k) ? structuredClone(store.get(k)) as T : d), set: (k: string, v: unknown) => { store.set(k, structuredClone(v)); } };
};
beforeEach(() => { clearAccountNames(); h.second = true; h.login = { '1': true, '2': true }; });
afterEach(() => clearAccountNames());

describe('naming the accounts', () => {
  it('a name is trimmed, kept in the kv, and shown by accounts() and accountById(); the folder never changes', () => {
    const kv = kvOf();
    expect(renameAccount(kv, '2', '  Work  ')).toBe('Work');
    expect(kv.get('accountNames', {})).toEqual({ '2': 'Work' });
    expect(accountById('2').name).toBe('Work');
    expect(accountById('2').dir).toBe(SECOND.dir);
    expect(accounts(() => true).map((a) => a.name)).toEqual(['Main', 'Work']);
    expect(SECOND.name).toBe('claude2'); // the default stays what it was
  });

  it('blank goes back to the default name', () => {
    const kv = kvOf();
    renameAccount(kv, '1', 'Home');
    expect(accountById('1').name).toBe('Home');
    expect(renameAccount(kv, '1', '   ')).toBe('Main');
    expect(kv.get('accountNames', {})).toEqual({});
  });

  it('refuses more than 24 characters, control characters, non-text, and the other account\'s name', () => {
    const kv = kvOf();
    expect(() => renameAccount(kv, '1', 'x'.repeat(25))).toThrow(/24/);
    expect(renameAccount(kv, '1', 'x'.repeat(24))).toBe('x'.repeat(24));
    expect(() => renameAccount(kv, '1', 'a\u0007b')).toThrow(/ordinary/);
    expect(() => renameAccount(kv, '1', 42)).toThrow(/text/);
    expect(() => renameAccount(kv, '1', 'CLAUDE2')).toThrow(/already called/);
    clearAccountNames();
    expect(() => renameAccount(kv, '2', 'main')).toThrow(/already called/);
  });

  it('clearing a name checks the names as they would be after the change (rename 1 to claude2, then clear 2)', () => {
    const kv = kvOf();
    renameAccount(kv, '2', 'Work');
    renameAccount(kv, '1', 'claude2'); // free now: 2 is called Work
    expect(() => renameAccount(kv, '2', '')).toThrow(/clash/);
    expect(accountById('2').name).toBe('Work'); // nothing changed
    expect(kv.get('accountNames', {})).toEqual({ '1': 'claude2', '2': 'Work' });
    renameAccount(kv, '1', 'Main'); // rename the other first, then clearing works
    expect(renameAccount(kv, '2', '')).toBe('claude2');
  });

  it('loads the stored names again after a restart and ignores a bad record', () => {
    loadAccountNames(kvOf({ accountNames: { '1': 'Home', '2': 'Work' } }));
    expect(accounts(() => true).map((a) => a.name)).toEqual(['Home', 'Work']);
    loadAccountNames(kvOf({ accountNames: { '1': 5, '2': 'y'.repeat(40) } }));
    expect(accounts(() => true).map((a) => a.name)).toEqual(['Main', 'claude2']);
    loadAccountNames(kvOf({ accountNames: 'nope' }));
    expect(accountById('1').name).toBe('Main');
  });
});

describe('the default start account', () => {
  const win = (percent: number) => ({ percent, resetsAt: '2099-01-01T00:00:00Z' });
  const reading = (five: number | null, week: number | null) => ({ fiveHour: five === null ? null : win(five), week: week === null ? null : win(week) });
  const deps = (o: { choice?: unknown; main?: ReturnType<typeof reading> | null; second?: ReturnType<typeof reading> | null; login?: Record<string, boolean>; hasSecond?: boolean } = {}) => ({
    kv: kvOf(o.choice === undefined ? {} : { defaultAccount: o.choice }),
    limits: (id: '1' | '2') => (id === '1' ? o.main ?? null : o.second ?? null),
    login: async (id: '1' | '2') => ({ loggedIn: (o.login ?? { '1': true, '2': true })[id], at: 0 }),
    hasSecond: () => o.hasSecond !== false,
  });

  it('is Main unless set; a stored nonsense value means Main', () => {
    expect(readDefaultAccount(kvOf())).toBe('1');
    expect(readDefaultAccount(kvOf({ defaultAccount: 'both' }))).toBe('1');
    expect(readDefaultAccount(kvOf({ defaultAccount: 'room' }))).toBe('room');
  });

  it('1 and 2 mean those accounts; a signed-out or missing claude2 is never preferred', async () => {
    expect(await preferredAccount(deps({ choice: '1' }))).toBe('1');
    expect(await preferredAccount(deps({ choice: '2' }))).toBe('2');
    expect(await preferredAccount(deps({ choice: '2', login: { '1': true, '2': false } }))).toBe('1');
    expect(await preferredAccount(deps({ choice: '2', hasSecond: false }))).toBe('1');
    expect(await preferredAccount(deps({ choice: 'room', login: { '1': true, '2': false }, main: reading(90, 90), second: reading(0, 0) }))).toBe('1');
  });

  it('Main signed out: the first signed-in account (as the start pages always chose)', async () => {
    expect(await preferredAccount(deps({ choice: '1', login: { '1': false, '2': true } }))).toBe('2');
    expect(await preferredAccount(deps({ choice: 'room', login: { '1': false, '2': true } }))).toBe('2');
  });

  it("'room' picks the account whose higher percentage is lower; ties and missing readings go to Main", async () => {
    expect(await preferredAccount(deps({ choice: 'room', main: reading(80, 10), second: reading(20, 30) }))).toBe('2');
    expect(await preferredAccount(deps({ choice: 'room', main: reading(10, 20), second: reading(15, 60) }))).toBe('1');
    expect(await preferredAccount(deps({ choice: 'room', main: reading(40, 40), second: reading(40, 10) }))).toBe('1'); // tie
    expect(await preferredAccount(deps({ choice: 'room', main: reading(40, 40), second: null }))).toBe('1');
    expect(await preferredAccount(deps({ choice: 'room', main: null, second: reading(1, 1) }))).toBe('1');
    expect(await preferredAccount(deps({ choice: 'room', main: reading(40, 40), second: reading(null, null) }))).toBe('1');
    expect(usedPercent(reading(null, 33))).toBe(33);
  });
});

describe('the account routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  beforeAll(async () => { t = makeCtx([]); app = await buildApp(t.ctx); });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  const call = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });

  it('GET lists names, sign-in state, plan, the default and what it means now; no email', async () => {
    const r = (await call('GET', '/api/accounts')).json();
    expect(r.accounts).toEqual([{ id: '1', name: 'Main', loggedIn: true, plan: 'max' }, { id: '2', name: 'claude2', loggedIn: true, plan: 'pro' }]);
    expect(r.default).toBe('1');
    expect(r.preferred).toBe('1');
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });

  it('PUT name renames, blank resets, and refuses a bad name or an unknown account', async () => {
    let r = await call('PUT', '/api/accounts/2/name', { name: ' Work ' });
    expect(r.statusCode).toBe(200);
    expect(r.json().accounts.map((a: { name: string }) => a.name)).toEqual(['Main', 'Work']);
    expect(t.ctx.kv.get('accountNames', {})).toEqual({ '2': 'Work' });
    r = await call('PUT', '/api/accounts/2/name', { name: 'x'.repeat(30) });
    expect(r.statusCode).toBe(400);
    r = await call('PUT', '/api/accounts/1/name', { name: 'work' });
    expect(r.statusCode).toBe(400);
    expect((await call('PUT', '/api/accounts/3/name', { name: 'Nope' })).statusCode).toBe(404);
    r = await call('PUT', '/api/accounts/2/name', { name: '' });
    expect(r.json().accounts[1].name).toBe('claude2');
    h.second = false;
    expect((await call('PUT', '/api/accounts/2/name', { name: 'Ghost' })).statusCode).toBe(404);
    h.second = true;
  });

  it('PUT default stores 1, 2 or room and shows what it means; anything else is refused', async () => {
    t.ctx.snapshot.limits = { at: 1, fiveHour: { percent: 80, resetsAt: '2099-01-01T00:00:00Z' }, week: null };
    t.ctx.snapshot.limitsByAccount = { '2': { at: 1, fiveHour: { percent: 5, resetsAt: '2099-01-01T00:00:00Z' }, week: { percent: 9, resetsAt: '2099-01-01T00:00:00Z' } } };
    let r = await call('PUT', '/api/accounts/default', { default: 'room' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ default: 'room', preferred: '2' });
    expect(t.ctx.kv.get('defaultAccount', '1')).toBe('room');
    r = await call('PUT', '/api/accounts/default', { default: '2' });
    expect(r.json()).toMatchObject({ default: '2', preferred: '2' });
    h.login['2'] = false;
    expect((await call('GET', '/api/accounts')).json()).toMatchObject({ default: '2', preferred: '1' });
    h.login['2'] = true;
    expect((await call('PUT', '/api/accounts/default', { default: 'both' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/accounts/default', {})).statusCode).toBe(400);
    h.second = false;
    expect((await call('PUT', '/api/accounts/default', { default: 'room' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/accounts/default', { default: '1' })).statusCode).toBe(200);
    h.second = true;
    await call('PUT', '/api/accounts/default', { default: '1' });
  });

  it('a start that names no account runs on the default one; a named one, a resume and a restart do not move', async () => {
    await call('PUT', '/api/accounts/default', { default: '2' });
    expect(await t.ctx.sessions.preferredAccount()).toBe('2');
    await call('PUT', '/api/accounts/default', { default: '1' });
    expect(await t.ctx.sessions.preferredAccount()).toBe('1');
  });

  it('POST signin refuses an unknown account before anything starts, and starts the sign-in session otherwise', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'startSignin').mockResolvedValue({ tmux: 'cw-srv-1', sessionId: 'sid', cwd: profile().signinFolder });
    try {
      for (const id of ['3', 'x', '0']) expect((await call('POST', `/api/accounts/${id}/signin`, {})).statusCode).toBe(400);
      expect(start).not.toHaveBeenCalled();
      const r = await call('POST', '/api/accounts/2/signin', {});
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ tmux: 'cw-srv-1', sessionId: 'sid', cwd: profile().signinFolder });
      expect(start).toHaveBeenCalledWith('2');
    } finally { start.mockRestore(); }
  });

  it('POST /api/sessions can not ask for the signed-out skip: a body signin field is ignored', async () => {
    h.login['2'] = false;
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-x-1', sessionId: 'sid' });
    try {
      await call('POST', '/api/sessions', { project: `${TP.root}/x`, account: '2', signin: true });
      expect(start.mock.calls[0][0]).not.toHaveProperty('signin');
    } finally { start.mockRestore(); h.login['2'] = true; }
  });
});

describe('the sign-in session', () => {
  let tmp: string;
  beforeAll(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsignin-'))); });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** Sessions on a fake tmux whose pane is a Claude input box that takes pasted text and clears on Enter. */
  const fake = (o: { signedIn?: boolean; hold?: boolean } = {}) => {
    const launches: Array<{ name: string; cwd: string; argv: string[]; env: Record<string, string> }> = [];
    const typed: string[] = [];
    let buf = '';
    const settings = { projectRoots: [`${TP.root}`], allowBypass: false };
    const tmux = {
      nextName: async () => `cw-srv-${launches.length + 1}`,
      create: async (name: string, cwd: string, argv: string[], env: Record<string, string> = {}) => { launches.push({ name, cwd, argv, env }); },
      kill: async () => undefined,
      screen: async () => (o.hold ? 'Starting Claude Code…' : `\n${'─'.repeat(40)}\n❯ ${buf}\n${'─'.repeat(40)}\n`),
      paste: async (_n: string, text: string) => { buf += text; },
      sendKeys: async (_n: string, keys: string[]) => { if (keys.includes('Enter')) { typed.push(buf); buf = ''; } },
    };
    const store = new Map<string, unknown>();
    const kv = { get: (k: string, d: unknown) => (store.has(k) ? store.get(k) : d), set: (k: string, v: unknown) => { store.set(k, v); } };
    const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => settings } as never, path.join(tmp, 'state'));
    s.hasSecondAccount = () => true;
    const refreshed: string[] = [];
    s.accountLogin = async () => ({ loggedIn: o.signedIn !== false, at: Date.now() });
    s.accountRefresh = async (id) => { refreshed.push(id); return { loggedIn: o.signedIn !== false, at: Date.now() }; };
    s.signinTiming = { everyMs: 5, forMs: 3000, watchEveryMs: 20, watchForMs: 200 };
    return { s, launches, typed, refreshed, o };
  };

  it('a normal start on a signed-out claude2 is still refused; only a sign-in start skips that', async () => {
    const f = fake({ signedIn: false });
    await expect(f.s.start({ project: profile().signinFolder, allowFolder: true, account: '2' })).rejects.toMatchObject({ statusCode: 409 });
    expect(f.launches.length).toBe(0);
    const r = await f.s.startSignin('2');
    expect(r.cwd).toBe(profile().signinFolder);
    expect(f.launches.length).toBe(1);
    expect(f.launches[0].cwd).toBe(profile().signinFolder);
    expect(f.launches[0].env.CLAUDE_CONFIG_DIR).toBe(SECOND.dir);
    expect(f.s.get(r.sessionId)?.account).toBe('2');
  });

  it('is named "sign in · <the account name>" and is not given /login when the account is signed out', async () => {
    renameAccount(kvOf(), '2', 'Work');
    const f = fake({ signedIn: false });
    const r = await f.s.startSignin('2');
    expect(f.s.get(r.sessionId)?.name).toBe('sign in · Work');
    await new Promise((res) => setTimeout(res, 150));
    expect(f.typed).toEqual([]); // Claude's own login screen is what the pane shows
  });

  it('a signed-in account gets /login typed and submitted once its prompt is ready', async () => {
    const f = fake({ signedIn: true });
    const r = await f.s.startSignin('1');
    expect(f.s.get(r.sessionId)?.name).toBe('sign in · Main');
    expect(f.launches[0].env.CLAUDE_CONFIG_DIR).toBeUndefined();
    await vi.waitFor(() => expect(f.typed).toEqual(['/login']), { timeout: 3000 });
  });

  it('stops waiting to type /login once the owner has typed in the session himself', async () => {
    const f = fake({ signedIn: true, hold: true });
    const r = await f.s.startSignin('1');
    noteTyped(r.tmux); // he is using it now
    f.o.hold = false; // the prompt is ready and empty, but it is his session now
    await new Promise((res) => setTimeout(res, 150));
    expect(f.typed).toEqual([]);
    clearTyped();
  });

  it('opens the sign-in session that is already running instead of starting a second', async () => {
    const f = fake({ signedIn: false });
    const a = await f.s.startSignin('2');
    const b = await f.s.startSignin('2');
    expect(b).toMatchObject({ sessionId: a.sessionId, tmux: a.tmux, again: true });
    expect(f.launches.length).toBe(1);
  });

  it('reads the login state afresh before it starts and again while it is open', async () => {
    const f = fake({ signedIn: false });
    await f.s.startSignin('2');
    expect(f.refreshed.length).toBe(1);
    await vi.waitFor(() => expect(f.refreshed.length).toBeGreaterThan(2), { timeout: 2000 });
  });

  it('the default account is used only by a start that names none: a named account, a resume and a restart keep theirs', async () => {
    const f = fake();
    f.s.preferredAccount = async () => '2';
    await f.s.start({ project: `${TP.project}` });
    expect(f.launches[0].env.CLAUDE_CONFIG_DIR).toBe(SECOND.dir);
    await f.s.start({ project: `${TP.project}`, account: '1' });
    expect(f.launches[1].env.CLAUDE_CONFIG_DIR).toBeUndefined();
    await f.s.start({ project: `${TP.project}`, resume: '11111111-2222-3333-4444-555555555555' });
    expect(f.launches[2].env.CLAUDE_CONFIG_DIR).toBeUndefined();
    const main = await f.s.start({ project: `${TP.project}`, account: '1' });
    await f.s.restartWithBypass(main.tmux);
    expect(f.launches[4].env.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('refuses claude2 when there is no second account, before anything starts', async () => {
    const f = fake();
    f.s.hasSecondAccount = () => false;
    await expect(f.s.startSignin('2')).rejects.toMatchObject({ statusCode: 404 });
    await expect(f.s.startSignin('3' as never)).rejects.toMatchObject({ statusCode: 400 });
    expect(f.launches.length).toBe(0);
  });
});
