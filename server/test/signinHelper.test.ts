import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { profile } from '../src/profile/index.js';

// The sign-in helper: reading Claude Code's login screen (the prompt waiting for a code, the
// sign-in address wrapped over several lines) and putting the code into the prompt, only for CodeWorks' own sign-in
// sessions. No real Claude login runs here: the screens are stand-ins with the same wording Claude Code prints.
const h = vi.hoisted(() => ({ login: { '1': true, '2': false } as Record<string, boolean> }));
vi.mock('../src/services/accounts.js', async (orig) => {
  const real = await orig<typeof import('../src/services/accounts.js')>();
  return { ...real, accounts: () => [real.accountById('1'), real.accountById('2')], loginState: async (id: '1' | '2') => ({ loggedIn: h.login[id], at: Date.now() }) };
});

const { readLoginScreen, signinUrlFrom, allowed } = await import('../src/services/signinHelper.js');
const { Sessions } = await import('../src/services/sessions.js');
const { buildApp } = await import('../src/app.js');
const { makeCtx } = await import('./testctx.js');

const URL_FULL = 'https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference&code_challenge=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde&code_challenge_method=S256&state=ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-xyzab';

/** Claude Code's login screen as tmux shows it: the address broken at `width` columns, one space of padding before each piece. */
function loginScreen(url = URL_FULL, width = 78, o: { typed?: string; before?: string[]; after?: string[]; border?: boolean } = {}): string {
  const pieces: string[] = [];
  for (let i = 0; i < url.length; i += width) pieces.push(url.slice(i, i + width));
  const edge = (l: string) => (o.border ? `│ ${l.padEnd(width + 1)}│` : ` ${l}`);
  return [
    ...(o.before ?? ['', ' Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.', '']),
    edge("Browser didn't open? Use the url below to sign in (c to copy)"),
    edge(''),
    ...pieces.map(edge),
    '',
    ...(o.after ?? []),
    ` Paste code here if prompted > ${o.typed ?? ''}`,
    '',
  ].join('\n');
}

describe('reading the login screen', () => {
  it('joins the address Claude Code wrapped over several lines', () => {
    for (const w of [40, 57, 78, 119, 200]) expect(readLoginScreen(loginScreen(URL_FULL, w))).toEqual({ waiting: true, typed: false, url: URL_FULL });
  });

  it('joins it inside a box border too, and with escape codes around the text', () => {
    expect(readLoginScreen(loginScreen(URL_FULL, 60, { border: true })).url).toBe(URL_FULL);
    const colored = loginScreen(URL_FULL, 60).replace(/https/, '\x1b[4mhttps').replace(/Paste/, '\x1b[1mPaste\x1b[0m');
    expect(readLoginScreen(colored).url).toBe(URL_FULL);
  });

  it('stops at the end of the address: a blank line, words, or a piece shorter than the line', () => {
    // Junk right under the address with no blank line between: a short last piece ends it.
    const short = URL_FULL.slice(0, 78 * 2 + 10);
    const lines = [` ${short.slice(0, 78)}`, ` ${short.slice(78, 156)}`, ` ${short.slice(156)}`, ' junkword', ' Paste code here >'];
    expect(readLoginScreen(lines.join('\n')).url).toBe(allowed(short));
    expect(signinUrlFrom([' https://claude.ai/oauth?x=1', ' (c to copy)', ' more'])).toBe('https://claude.ai/oauth?x=1');
    expect(signinUrlFrom(' visit: https://claude.ai/login.')).toBe('https://claude.ai/login');
  });

  it('takes the last sign-in address on the screen, above the prompt', () => {
    const s = loginScreen('https://claude.ai/oauth/authorize?state=new', 78, { before: [' old: https://claude.ai/oauth/authorize?state=old', ''] });
    expect(readLoginScreen(s).url).toBe('https://claude.ai/oauth/authorize?state=new');
  });

  it("offers only Claude's own sign-in hosts, over https, with no user, password or port", () => {
    for (const bad of ['http://claude.com/x', 'https://evil.com/x', 'https://claude.com.evil.com/x', 'https://evilclaude.com/x', 'https://user:pw@claude.com/x', 'https://claude.com:8443/x', 'https://anthropic.com/x', 'javascript:alert(1)']) {
      expect(allowed(bad)).toBeNull();
      expect(readLoginScreen(loginScreen(bad)).url).toBeNull();
    }
    for (const ok of ['https://claude.com/cai/oauth/authorize?a=1', 'https://claude.ai/oauth/authorize?a=1', 'https://platform.claude.com/oauth/authorize?a=1']) expect(allowed(ok)).toBe(ok);
    // An address on another host wrapped onto a line under it never becomes part of it.
    expect(signinUrlFrom([' https://evil.com/' + 'a'.repeat(60), ' https://claude.ai/ok'])).toBe('https://claude.ai/ok');
  });

  it('says whether the prompt waits, and whether something is typed at it (stars)', () => {
    expect(readLoginScreen('❯ hello\n────\n').waiting).toBe(false);
    expect(readLoginScreen(loginScreen(URL_FULL, 78, { typed: '' })).typed).toBe(false);
    expect(readLoginScreen(loginScreen(URL_FULL, 78, { typed: '*****' })).typed).toBe(true);
    expect(readLoginScreen(' Paste code here > ').waiting).toBe(true);
    expect(readLoginScreen(' Paste code here > ').url).toBeNull();
    expect(readLoginScreen(' Login successful. Press Enter to continue…').waiting).toBe(false);
  });
});

describe('sending the login code', () => {
  let tmp: string;
  beforeAll(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsignhelp-'))); });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  beforeEach(() => { h.login = { '1': true, '2': false }; });

  /** Sessions on a fake tmux whose pane shows Claude Code's login screen; a paste lands at the prompt, Enter submits it. */
  const fake = () => {
    const pasted: string[] = [];
    const keys: string[] = [];
    const events: object[] = [];
    let screen = loginScreen();
    const tmux = {
      nextName: async () => `cw-srv-${pasted.length + keys.length + Math.floor(Math.random() * 1e6)}`,
      create: async () => undefined,
      kill: async () => undefined,
      screen: async () => screen,
      paste: async (_n: string, text: string) => { pasted.push(text); screen = loginScreen(URL_FULL, 78, { typed: '*'.repeat(text.length) }); },
      sendKeys: async (_n: string, k: string[]) => { keys.push(...k); if (k.includes('Enter')) screen = ' Login successful. Press Enter to continue…\n'; },
    };
    const store = new Map<string, unknown>();
    const kv = { get: (k: string, d: unknown) => (store.has(k) ? store.get(k) : d), set: (k: string, v: unknown) => { store.set(k, v); } };
    const s = new Sessions({ add: (e: object) => { events.push(e); return { ...e, id: events.length }; } } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [tmp], allowBypass: false }) } as never, path.join(tmp, `state-${Math.random()}`));
    s.hasSecondAccount = () => true;
    s.accountLogin = async () => ({ loggedIn: false, at: Date.now() });
    const refreshed: string[] = [];
    s.accountRefresh = async (id) => { refreshed.push(id); return { loggedIn: false, at: Date.now() }; };
    s.signinTiming = { everyMs: 5, forMs: 200, watchEveryMs: 10_000, watchForMs: 20 };
    s.signinCodeTiming = { settleMs: 1, checksMs: [5, 10] };
    return { s, pasted, keys, events, store, refreshed, setScreen: (x: string) => { screen = x; } };
  };

  it("serves only CodeWorks' own sign-in sessions", async () => {
    const f = fake();
    const sign = await f.s.startSignin('2');
    const other = await f.s.start({ project: profile().signinFolder, allowFolder: true, account: '1', name: 'my work' });
    expect(f.s.signinAccount(sign.tmux)).toBe('2');
    expect(f.s.signinAccount(other.tmux)).toBeNull();
    expect(f.s.signinAccount('cw-nothing-1')).toBeNull();
    expect(await f.s.signinScreen(other.tmux)).toBeNull();
    expect(await f.s.signinScreen(sign.tmux)).toEqual({ waiting: true, typed: false, url: URL_FULL });
    expect(await f.s.sendSigninCode(other.tmux, 'abc')).toMatchObject({ ok: false, status: 404 });
    expect(f.pasted).toEqual([]);
  });

  it("reads the screen with tmux's own line wraps joined when its tmux can (a pane made narrower after Claude Code drew)", async () => {
    const f = fake();
    const sign = await f.s.startSignin('2');
    const t = (f.s as never as { tmuxOf: (n: string) => Record<string, unknown> }).tmuxOf(sign.tmux);
    // tmux re-wrapped each 78-column piece into 49 + 29 columns; -J gives the pieces back as drawn.
    t.screen = async () => loginScreen().split('\n').flatMap((l) => (l.length > 50 ? [l.slice(0, 49), l.slice(49)] : [l])).join('\n');
    t.screenJoined = async () => loginScreen();
    expect((await f.s.signinScreen(sign.tmux))?.url).toBe(URL_FULL);
    delete t.screenJoined;
    expect((await f.s.signinScreen(sign.tmux))?.url).not.toBe(URL_FULL); // why the joined screen is read
  });

  it('pastes the code at the waiting prompt, presses Enter, then reads the login again', async () => {
    const f = fake();
    const sign = await f.s.startSignin('2');
    const code = 'Zq9-code_ABC#xyz123';
    expect(await f.s.sendSigninCode(sign.tmux, `  ${code}\n`)).toEqual({ ok: true });
    expect(f.pasted).toEqual([code]);
    expect(f.keys).toEqual(['Enter']);
    const before = f.refreshed.length;
    await vi.waitFor(() => expect(f.refreshed.length).toBeGreaterThanOrEqual(before + 2));
    expect(f.refreshed.every((id) => id === '2')).toBe(true);
  });

  // A review's finding: a sign-in session the owner goes on using as an ordinary one must never get the bar back (or be
  // typed into by Send) when "Paste code here if prompted >" shows on its screen later.
  it('once the account is signed in and the prompt is gone, the session is an ordinary one: no helper, Send refused', async () => {
    const f = fake();
    const sign = await f.s.startSignin('2');
    f.s.accountRefresh = async (id) => { f.refreshed.push(id); return { loggedIn: true, at: Date.now() }; };
    expect(await f.s.sendSigninCode(sign.tmux, 'good-code-1')).toEqual({ ok: true });
    await vi.waitFor(() => expect(f.s.signinAccount(sign.tmux)).toBeNull());
    f.setScreen(loginScreen()); // the words again later, in the owner's own use of the session
    expect(await f.s.signinScreen(sign.tmux)).toBeNull();
    expect(await f.s.sendSigninCode(sign.tmux, 'other-code')).toMatchObject({ ok: false, status: 404 });
    expect(f.pasted).toEqual(['good-code-1']);
  });

  it('a wrong code (still signed out) keeps the helper for another try', async () => {
    const f = fake();
    const sign = await f.s.startSignin('2');
    expect(await f.s.sendSigninCode(sign.tmux, 'wrong-code')).toEqual({ ok: true });
    f.setScreen(loginScreen());
    const before = f.refreshed.length;
    await vi.waitFor(() => expect(f.refreshed.length).toBeGreaterThanOrEqual(before + 2));
    expect(f.s.signinAccount(sign.tmux)).toBe('2');
    expect((await f.s.signinScreen(sign.tmux))?.waiting).toBe(true);
  });

  it('signed in while the prompt still shows (another login elsewhere): the helper stays until the prompt goes', async () => {
    const f = fake();
    const sign = await f.s.startSignin('2');
    f.s.accountRefresh = async (id) => { f.refreshed.push(id); return { loggedIn: true, at: Date.now() }; };
    expect(await f.s.sendSigninCode(sign.tmux, 'some-code')).toEqual({ ok: true });
    f.setScreen(loginScreen()); // the prompt back on the screen before the checks run
    const before = f.refreshed.length;
    await vi.waitFor(() => expect(f.refreshed.length).toBeGreaterThanOrEqual(before + 2));
    expect(f.s.signinAccount(sign.tmux)).toBe('2');
  });

  it('a code typed by hand: the watch that sees a signed-out account signed in ends the helper too', async () => {
    const f = fake();
    f.s.signinTiming = { everyMs: 5, forMs: 200, watchEveryMs: 5, watchForMs: 2000 };
    const sign = await f.s.startSignin('2'); // signed out when it started
    expect(f.s.signinAccount(sign.tmux)).toBe('2');
    f.setScreen(' Login successful. Press Enter to continue…\n');
    f.s.accountRefresh = async (id) => { f.refreshed.push(id); return { loggedIn: true, at: Date.now() }; };
    await vi.waitFor(() => expect(f.s.signinAccount(sign.tmux)).toBeNull());
  });

  it('refuses a bad code, a prompt that is not waiting, and a prompt with something typed already', async () => {
    const f = fake();
    const sign = await f.s.startSignin('2');
    for (const bad of ['', '   ', 'two words', 'a\nb', 'x'.repeat(3000), 42, null]) expect(await f.s.sendSigninCode(sign.tmux, bad)).toMatchObject({ ok: false, status: 400 });
    f.setScreen('❯ \n');
    expect(await f.s.sendSigninCode(sign.tmux, 'abc')).toMatchObject({ ok: false, status: 409 });
    f.setScreen(loginScreen(URL_FULL, 78, { typed: '***' }));
    expect(await f.s.sendSigninCode(sign.tmux, 'abc')).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/already typed/) });
    expect(f.pasted).toEqual([]);
    expect(f.keys).toEqual([]);
  });

  it('never records the code: no event, nothing kept, no answer or error carries it', async () => {
    const f = fake();
    const sign = await f.s.startSignin('2');
    const code = 'SECRET-one-time-code-7f3a9';
    const log = vi.spyOn(console, 'log'); const warn = vi.spyOn(console, 'warn'); const err = vi.spyOn(console, 'error');
    try {
      const r = await f.s.sendSigninCode(sign.tmux, code);
      expect(JSON.stringify(r)).not.toContain(code);
      f.setScreen('❯ \n');
      expect(JSON.stringify(await f.s.sendSigninCode(sign.tmux, code))).not.toContain(code);
      expect(JSON.stringify(f.events)).not.toContain(code);
      expect(JSON.stringify([...f.store.entries()])).not.toContain(code);
      for (const s of [log, warn, err]) expect(JSON.stringify(s.mock.calls)).not.toContain(code);
    } finally { log.mockRestore(); warn.mockRestore(); err.mockRestore(); }
  });
});

describe('the sign-in helper routes', () => {
  let t: ReturnType<typeof makeCtx>;
  let app: FastifyInstance;
  beforeAll(async () => { t = makeCtx([]); app = await buildApp(t.ctx); });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown, csrf = true) =>
    app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: { cookie: t.cookie, ...(csrf ? { 'x-csrf-token': t.csrf } : {}) } });

  it('answer 404 for any session that is not a sign-in session, and never type into it', async () => {
    const send = vi.spyOn(t.ctx.sessions, 'sendSigninCode');
    try {
      expect((await call('GET', '/api/sessions/cw-test-1/signin-helper')).statusCode).toBe(404);
      expect((await call('POST', '/api/sessions/cw-test-1/signin-code', { code: 'abc' })).statusCode).toBe(404);
      expect((await call('GET', '/api/sessions/not%20tmux/signin-helper')).statusCode).toBe(404);
      expect(send).not.toHaveBeenCalled();
    } finally { send.mockRestore(); }
  });

  it('read the screen and send the code for a sign-in session; the code lands nowhere in the data folder', async () => {
    const pasted: string[] = [];
    let screen = loginScreen();
    const fakeTmux = { screen: async () => screen, paste: async (_n: string, c: string) => { pasted.push(c); }, sendKeys: async () => { screen = ' Login successful.\n'; } };
    const acct = vi.spyOn(t.ctx.sessions, 'signinAccount').mockReturnValue('2');
    const tm = vi.spyOn(t.ctx.sessions as never as { tmuxOf: (n: string) => unknown }, 'tmuxOf').mockReturnValue(fakeTmux);
    t.ctx.sessions.signinCodeTiming = { settleMs: 1, checksMs: [] };
    const code = 'ROUTE-secret-code-91c2e';
    try {
      const g = await call('GET', '/api/sessions/cw-srv-7/signin-helper');
      expect(g.statusCode).toBe(200);
      expect(g.headers['cache-control']).toBe('no-store');
      expect(g.json()).toEqual({ waiting: true, typed: false, url: URL_FULL });
      expect((await call('POST', '/api/sessions/cw-srv-7/signin-code', { code }, false)).statusCode).toBe(403); // CSRF
      const p = await call('POST', '/api/sessions/cw-srv-7/signin-code', { code });
      expect(p.statusCode).toBe(200);
      expect(p.body).not.toContain(code);
      expect(pasted).toEqual([code]);
      expect((await call('GET', '/api/sessions/cw-srv-7/signin-helper')).json()).toEqual({ waiting: false, typed: false, url: null });
      const again = await call('POST', '/api/sessions/cw-srv-7/signin-code', { code });
      expect(again.statusCode).toBe(409);
      expect(again.body).not.toContain(code);
      // Nothing of the code in the database, its write-ahead log, or any other file of the data folder.
      const files: string[] = [];
      const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p2 = path.join(d, e.name); if (e.isDirectory()) walk(p2); else files.push(p2); } };
      walk(t.dir);
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) expect(fs.readFileSync(f).includes(Buffer.from(code))).toBe(false);
      expect(JSON.stringify(t.ctx.events.query({ limit: 1000 }))).not.toContain(code);
    } finally { acct.mockRestore(); tm.mockRestore(); }
  });
});
