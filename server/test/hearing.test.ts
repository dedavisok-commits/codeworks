import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { HOOK_TOKEN, PORT } from '../src/config.js';
import modRoutes from '../src/routes/mod.js';
import askClaudeRoutes from '../src/routes/askClaude.js';
import hearingRoutes from '../src/routes/hearing.js';
import hooksAdminRoutes from '../src/routes/hooksAdmin.js';
import { ALL_EVENTS, applyInstall, headerFilePath } from '../src/services/hookInstaller.js';
import { Hearing, QUIET_MS, REFUSED_WINDOW_MS, checkSettings, flagOf, hearing, keyFileOf, keyInFile } from '../src/services/hearing.js';
import { setClaudeVersionRunner } from '../src/services/claudeVersion.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { browserHeaders, viaTestHeader } from './helpers/featureSwitch.js';
import { setViaApacheForTests } from '../src/lib/viaApache.js';

// Every file here is a throwaway one in a temp folder: never ~/.claude/settings.json or CodeWorks' own key file.
const TOKEN = 'k'.repeat(48);
const MIN = 60_000;

let dir: string;
let settingsPath: string;
let keyFile: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhear-')));
  settingsPath = path.join(dir, 'settings.json');
  keyFile = path.join(dir, 'hook-auth-header');
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** Claude Code's settings with CodeWorks' hooks as the installer writes them, their key file moved to the temp one. */
function installed(token = TOKEN, port = PORT): Record<string, unknown> {
  const s = applyInstall({ theme: 'dark', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-own-guard.py' }] }] } }, token, { port });
  return JSON.parse(JSON.stringify(s).split(headerFilePath()).join(keyFile));
}
const writeSettings = (s: unknown) => fs.writeFileSync(settingsPath, JSON.stringify(s, null, 2), { mode: 0o600 });
const writeKey = (token: string) => fs.writeFileSync(keyFile, `Authorization: Bearer ${token}\n`, { mode: 0o600 });
const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f) : null);
const fileReader = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } };
const codes = (r: { problems: Array<{ code: string }> }) => r.problems.map((p) => p.code);

describe('checkSettings: the hooks and both keys against CodeWorks\' own', () => {
  const check = (settings: Record<string, unknown> | null, o: Partial<Parameters<typeof checkSettings>[0]> = {}) =>
    checkSettings({ settings, token: TOKEN, port: PORT, readKeyFile: fileReader, ...o });

  it('all hooks there, the settings key and the key file both CodeWorks\' key: nothing wrong', () => {
    writeKey(TOKEN);
    const r = check(installed());
    expect(r.problems).toEqual([]);
    expect(r).toMatchObject({ settingsKey: 'match', fileKey: 'match', keyFile, otherPorts: [], hooks: { found: ALL_EVENTS.length, missing: [] } });
  });

  it('no CodeWorks hooks at all: one problem, "aren\'t in Claude Code\'s settings" (the keys aren\'t complained about too)', () => {
    const r = check({ theme: 'dark' });
    expect(r.problems).toEqual([{ code: 'no-hooks', text: "CodeWorks' hooks aren't in Claude Code's settings" }]);
    expect(r.fileKey).toBe('none');
  });

  it('three events lost their hook: "3 hooks missing", naming them', () => {
    writeKey(TOKEN);
    const s = installed() as { hooks: Record<string, unknown> };
    for (const ev of ['Stop', 'Notification', 'PostToolUse']) delete s.hooks[ev];
    const r = check(s);
    expect(r.problems).toEqual([{ code: 'hooks-missing', text: '3 hooks missing' }]);
    expect(r.hooks.missing.sort()).toEqual(['Notification', 'PostToolUse', 'Stop']);
  });

  it('the settings give the bridge another key, or none', () => {
    writeKey(TOKEN);
    expect(check(installed('other-key'.repeat(5))).problems.map((p) => p.text)).toContain("the key in Claude Code's settings isn't CodeWorks' key");
    const none = installed() as { env: Record<string, unknown> };
    delete none.env.CODEWORKS_HOOK_TOKEN;
    const r = check(none);
    expect(r.settingsKey).toBe('missing');
    expect(r.problems.map((p) => p.text)).toEqual(["Claude Code's settings have no key for CodeWorks"]);
  });

  it('the key file the hooks send: another key (the 2026-10-14 case), missing, empty, not a key, or unreadable', () => {
    writeKey('someone-elses-key');
    let r = check(installed());
    expect(r).toMatchObject({ fileKey: 'wrong', keyFile });
    expect(r.problems).toEqual([{ code: 'file-key', text: "the key file the hooks send doesn't hold CodeWorks' key" }]);

    fs.rmSync(keyFile);
    expect(check(installed()).fileKey).toBe('missing');
    fs.writeFileSync(keyFile, '\n');
    expect(check(installed()).fileKey).toBe('missing');
    fs.writeFileSync(keyFile, 'hello\n');
    expect(check(installed()).fileKey).toBe('wrong');
    r = check(installed(), { readKeyFile: () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); } });
    expect(r.fileKey).toBe('unreadable');
    expect(codes(r)).toEqual(['file-key']);
  });

  it('hooks that send to another port than this CodeWorks listens on', () => {
    writeKey(TOKEN);
    const r = check(installed(TOKEN, 7601), { port: 7600 });
    expect(r.otherPorts).toEqual([7601]);
    expect(r.problems).toEqual([{ code: 'port', text: 'the hooks send to port 7601, not 7600' }]);
  });

  it('keyFileOf gives the shared file for today\'s form and the plain file for the old form', () => {
    const cmd = (h: string) => `curl -s -m 1 -o /dev/null -X POST -H 'content-type: application/json' -H ${h} --data-binary @- http://127.0.0.1:7600/api/hooks || true  # codeworks`;
    expect(keyFileOf({ command: cmd('@"${CODEWORKS_KEY_FILE:-/x/hook-auth-header}"') })).toBe('/x/hook-auth-header');
    expect(keyFileOf({ command: cmd('@/x/hook-auth-header') })).toBe('/x/hook-auth-header');
  });

  it('hooks-old is reported for hooks of the old form only', () => {
    writeKey(TOKEN);
    expect(codes(check(installed()))).not.toContain('hooks-old');
    const old = JSON.parse(JSON.stringify(installed()).split('-H @\\"${CODEWORKS_KEY_FILE:-').join('-H @').split('}\\" --data-binary').join(' --data-binary'));
    expect(JSON.stringify(old)).not.toContain('CODEWORKS_KEY_FILE');
    const r = check(old);
    expect(codes(r)).toContain('hooks-old');
    expect(r.fileKey).toBe('match');
  });

  it('a settings file that can\'t be read says so', () => {
    expect(check(null, { settingsError: 'not valid JSON' }).problems).toEqual([{ code: 'settings-unreadable', text: "Claude Code's settings file can't be read (not valid JSON)" }]);
  });

  it('reads the key file from the hook\'s curl command, and the key from its line', () => {
    expect(keyFileOf({ command: `curl -s -m 1 -o /dev/null -X POST -H 'content-type: application/json' -H @/x/hook-auth-header --data-binary @- http://127.0.0.1:7600/api/hooks || true  # codeworks` })).toBe('/x/hook-auth-header');
    expect(keyFileOf({ type: 'http', url: 'http://127.0.0.1:7600/api/hooks' })).toBeNull();
    expect(keyInFile('Authorization: Bearer abc123\n')).toBe('abc123');
    expect(keyInFile('authorization:bearer   abc123')).toBe('abc123');
    expect(keyInFile('X-Other: 1')).toBeNull();
  });
});

describe('Hearing.check: the regular look at the real files (here temp ones), read-only', () => {
  let t: TestCtx;
  let sent: Array<Record<string, unknown>>;
  let now: number;
  let h: Hearing;
  beforeEach(() => {
    t = makeCtx();
    sent = [];
    t.ctx.bus.on('broadcast', (m: Record<string, unknown>) => { if (m.t === 'hearing') sent.push(m); });
    now = Date.UTC(2026, 9, 15, 3, 0);
    h = new Hearing(t.ctx, { settingsPath, token: TOKEN, port: PORT, now: () => now });
  });
  afterEach(async () => { await t.cleanup(); });

  it('never writes the settings or the key file: same bytes, same times, nothing new in their folder', () => {
    writeSettings(installed());
    writeKey('someone-elses-key');
    const past = new Date(Date.UTC(2026, 0, 1));
    fs.utimesSync(settingsPath, past, past);
    fs.utimesSync(keyFile, past, past);
    const before = { s: read(settingsPath), k: read(keyFile), sm: fs.statSync(settingsPath).mtimeMs, km: fs.statSync(keyFile).mtimeMs, mode: fs.statSync(settingsPath).mode, ls: fs.readdirSync(dir).sort() };
    for (let i = 0; i < 3; i++) h.check();
    expect(h.state?.ok).toBe(false);
    expect(read(settingsPath)).toEqual(before.s);
    expect(read(keyFile)).toEqual(before.k);
    expect(fs.statSync(settingsPath).mtimeMs).toBe(before.sm);
    expect(fs.statSync(keyFile).mtimeMs).toBe(before.km);
    expect(fs.statSync(settingsPath).mode).toBe(before.mode);
    expect(fs.readdirSync(dir).sort()).toEqual(before.ls);
  });

  it('a wrong key file shows up with the time it was first seen, stays with that time, and clears once the file is right', () => {
    writeSettings(installed());
    writeKey(TOKEN);
    expect(h.check()).toMatchObject({ ok: true, problems: [], since: null });
    writeKey('someone-elses-key');
    now += MIN;
    const first = now;
    expect(h.check()).toMatchObject({ ok: false, since: first, fileKey: 'wrong' });
    now += 5 * MIN;
    expect(h.check().since).toBe(first);
    writeKey(TOKEN);
    now += MIN;
    expect(h.check()).toMatchObject({ ok: true, problems: [], since: null });
  });

  it('a missing settings file reads as no hooks; an unreadable one says so', () => {
    expect(h.check().problems.map((p) => p.code)).toEqual(['no-hooks']);
    fs.writeFileSync(settingsPath, '{ not json');
    expect(h.check().problems).toEqual([{ code: 'settings-unreadable', text: "Claude Code's settings file can't be read (not valid JSON)" }]);
  });

  it('tells every window (broadcast and the hello snapshot) when it changes, and only then', () => {
    writeSettings(installed());
    writeKey(TOKEN);
    h.check();
    expect(sent).toHaveLength(1);
    expect(t.ctx.snapshot.hearing).toMatchObject({ ok: true });
    now += MIN; h.check(); now += MIN; h.check();
    expect(sent).toHaveLength(1); // nothing changed but the time
    writeKey('someone-elses-key');
    h.check();
    expect(sent).toHaveLength(2);
    expect((sent[1].hearing as { ok: boolean }).ok).toBe(false);
    expect(t.ctx.snapshot.hearing).toBe(h.state);
  });

  it('refused calls reach the windows within 2 seconds; one before the first look at the files says nothing about the files', () => {
    vi.useFakeTimers();
    try {
      h.noteRefused('hooks');
      h.noteRefused('hooks');
      expect(sent).toHaveLength(0);
      vi.advanceTimersByTime(2100);
      expect(sent).toHaveLength(1);
      expect((sent[0].hearing as { problems: unknown }).problems).toEqual([{ code: 'refused', text: '2 calls refused for a wrong key' }]);
    } finally { vi.useRealTimers(); }
  });

  it('refused calls: counted, shown as "N calls refused for a wrong key" for 10 minutes after the last, never tied to a session', () => {
    writeSettings(installed());
    writeKey(TOKEN);
    h.check();
    const id = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: now, session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: dir } });
    const start = now;
    h.noteRefused('bridge');
    now += MIN;
    h.noteRefused('hooks');
    let s = h.current();
    expect(s).toMatchObject({ ok: false, since: start, refused: { hooks: 1, bridge: 1, recent: 2, recentSince: start, lastAt: now, sessions: [] } });
    expect(h.session(id)).toEqual({ hookAt: null, bridgeAt: null, hookRefusedAt: null, bridgeRefusedAt: null, flag: null });
    expect(s.problems).toEqual([{ code: 'refused', text: '2 calls refused for a wrong key' }]);
    now += REFUSED_WINDOW_MS + 1;
    s = h.current();
    expect(s).toMatchObject({ ok: true, problems: [], since: null, refused: { hooks: 1, bridge: 1, recent: 0, sessions: [] } });
    // A new run of refusals counts from 1 again; the totals since CodeWorks started go on.
    h.noteRefused('hooks');
    expect(h.current()).toMatchObject({ refused: { hooks: 2, recent: 1, recentSince: now } });
  });
});

describe('flagOf: a session whose hooks or bridge looks broken', () => {
  const T = Date.UTC(2026, 9, 15, 3, 0);
  it('nothing heard, both coming, or both quiet (an idle or ended session): no flag', () => {
    expect(flagOf(undefined, T)).toBeNull();
    expect(flagOf({ first: T - 10 * MIN, hookAt: T - 5_000, bridgeAt: T - 12_000, bridgeBusyAt: T - 12_000 }, T)).toBeNull();
    expect(flagOf({ first: T - 60 * MIN, hookAt: T - 30 * MIN, bridgeAt: T - 30 * MIN, bridgeBusyAt: T - 30 * MIN }, T)).toBeNull();
  });
  it('the bridge says Claude is working but no hook for 3 minutes: hooks silent', () => {
    const f = flagOf({ first: T - 10 * MIN, hookAt: T - 4 * MIN, bridgeAt: T - 10_000, bridgeBusyAt: T - 10_000 }, T);
    expect(f).toMatchObject({ which: 'hooks', why: 'silent' });
    expect(f!.text).toBe('No hooks for 4 min while the bridge keeps calling.');
    // ...and never heard at all, for 3 minutes of working bridge calls
    expect(flagOf({ first: T - 4 * MIN, bridgeAt: T - 10_000, bridgeBusyAt: T - 10_000 }, T)).toMatchObject({ which: 'hooks', why: 'silent' });
    expect(flagOf({ first: T - 2 * MIN, bridgeAt: T - 10_000, bridgeBusyAt: T - 10_000 }, T)).toBeNull();
  });
  it('only the bridge\'s idle checks coming (an idle session sends no hooks): no flag', () => {
    expect(flagOf({ first: T - 60 * MIN, hookAt: T - 20 * MIN, bridgeAt: T - 5_000, bridgeBusyAt: T - 20 * MIN }, T)).toBeNull();
  });
  it('hooks keep coming but the bridge, heard before, has been quiet 3 minutes: bridge silent', () => {
    expect(flagOf({ first: T - 10 * MIN, hookAt: T - 3_000, bridgeAt: T - QUIET_MS - 5_000 }, T)).toMatchObject({ which: 'bridge', why: 'silent', text: 'The bridge has been quiet for 3 min while hooks keep coming. If the title bar says calls are refused for a wrong key, restart this session: its bridge keeps the key it started with.' });
    // never heard from the bridge (a session started outside CodeWorks): nothing to miss
    expect(flagOf({ first: T - 10 * MIN, hookAt: T - 3_000 }, T)).toBeNull();
  });
  it('a session whose bridge kept an old key shows from calls that were let in: hooks coming, bridge quiet since', () => {
    // Its bridge was heard before the key changed; its hooks (which read the key file) keep coming.
    expect(flagOf({ first: T - 30 * MIN, hookAt: T - 2_000, bridgeAt: T - 10 * MIN, bridgeBusyAt: T - 10 * MIN }, T)).toMatchObject({ which: 'bridge', why: 'silent' });
  });
});

describe('the routes: refused calls counted, heard times kept, and what the windows read', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let id: string;
  beforeEach(async () => {
    t = makeCtx();
    hearing(t.ctx, { settingsPath, token: HOOK_TOKEN, port: PORT });
    app = await buildApp(t.ctx, [modRoutes, askClaudeRoutes, hearingRoutes]);
    id = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: dir } });
  });
  afterEach(async () => { await app.close(); await t.cleanup(); });
  const hook = (auth: string | null, extra: Record<string, string> = {}) => app.inject({
    method: 'POST', url: '/api/hooks', remoteAddress: '127.0.0.1',
    headers: { ...(auth === null ? {} : { authorization: auth }), ...extra },
    payload: { hook_event_name: 'PreToolUse', session_id: id, cwd: dir, tool_name: 'Bash', tool_input: { command: 'ls' } },
  });
  const bridge = (route: string, body: Record<string, unknown>, auth = `Bearer ${HOOK_TOKEN}`) =>
    app.inject({ method: 'POST', url: route, remoteAddress: '127.0.0.1', headers: { authorization: auth }, payload: body });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });

  it('a hook with a wrong or no key: still answered {} (Claude is never steered), counted, and never tied to the session it names', async () => {
    for (const auth of ['Bearer wrong', null, 'Bearer ']) {
      const r = await hook(auth);
      expect(r.statusCode).toBe(200);
      expect(r.body).toBe('{}');
    }
    const s = hearing(t.ctx).current();
    expect(s.refused).toMatchObject({ hooks: 3, bridge: 0, recent: 3, sessions: [] });
    expect(t.ctx.health.hookEvents).toBe(0);
    // Anyone on this box can send that without the key: the session it names (a healthy one) is not flagged.
    expect((await get(`/api/hearing/sessions/${id}`)).json()).toMatchObject({ hookAt: null, hookRefusedAt: null, flag: null });
  });

  it('a hook from outside this box (relayed by Apache) isn\'t a wrong key: not counted', async () => {
    await hook(`Bearer ${HOOK_TOKEN}`, { 'x-forwarded-for': '192.168.200.105' });
    await hook('Bearer wrong', { 'x-forwarded-for': '192.168.200.105' });
    expect(hearing(t.ctx).current().refused).toMatchObject({ hooks: 0, bridge: 0, recent: 0 });
  });

  it('a hook with the right key: heard, for its session', async () => {
    await hook(`Bearer ${HOOK_TOKEN}`);
    const r = (await get(`/api/hearing/sessions/${id}`)).json();
    expect(r.hookAt).toBeGreaterThan(Date.now() - 5_000);
    expect(r).toMatchObject({ bridgeAt: null, flag: null });
  });

  it('the bridge mod\'s calls: a wrong key refused (401) and counted, but never for the session it names; the right key heard', async () => {
    expect((await bridge('/api/mod/checklist', { sessionId: id }, 'Bearer old-key')).statusCode).toBe(401);
    expect((await bridge('/api/mod/ask-claude/next', { sessionId: id, at: 'tool' }, 'Bearer old-key')).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/mod/ask-claude/next', remoteAddress: '127.0.0.1', payload: { sessionId: id } })).statusCode).toBe(401);
    expect(hearing(t.ctx).current().refused).toMatchObject({ hooks: 0, bridge: 3, sessions: [] });
    // No key, so no proof it came from that session: a healthy session never gets "Restart this session" from it.
    expect((await get(`/api/hearing/sessions/${id}`)).json()).toMatchObject({ bridgeAt: null, bridgeRefusedAt: null, flag: null });

    expect((await bridge('/api/mod/ask-claude/next', { sessionId: id, at: 'idle' })).statusCode).toBe(200);
    const r = (await get(`/api/hearing/sessions/${id}`)).json();
    expect(r.bridgeAt).toBeGreaterThan(Date.now() - 5_000);
    expect(r.flag).toBeNull();
  });

  it('the bridge\'s idle check is heard but doesn\'t count as Claude working; a tool-time one does', async () => {
    const h = hearing(t.ctx);
    await bridge('/api/mod/ask-claude/next', { sessionId: id, at: 'idle' });
    const heard = (h as unknown as { heard: Map<string, { bridgeAt?: number; bridgeBusyAt?: number }> }).heard.get(id)!;
    expect(heard.bridgeAt).toBeDefined();
    expect(heard.bridgeBusyAt).toBeUndefined();
    await bridge('/api/mod/ask-claude/next', { sessionId: id, at: 'tool' });
    expect(heard.bridgeBusyAt).toBeDefined();
    await bridge('/api/mod/usage', { sessionId: id, contextTokens: 1000 });
    expect(heard.bridgeBusyAt).toBeGreaterThanOrEqual(heard.bridgeAt! - 1);
  });

  it('GET /api/hearing needs a signed-in CodeWorks, and recheck=1 reads the files again', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/hearing' })).statusCode).toBe(401);
    expect((await get('/api/hearing')).json()).toMatchObject({ ok: false, problems: [{ code: 'no-hooks' }] });
    writeSettings(installed(HOOK_TOKEN));
    writeKey(HOOK_TOKEN);
    expect((await get('/api/hearing')).json().problems[0].code).toBe('no-hooks'); // as of the last look
    expect((await get('/api/hearing?recheck=1')).json()).toMatchObject({ ok: true, problems: [], fileKey: 'match', settingsKey: 'match' });
  });
});

describe('Settings › Claude Code hooks › Install looks again at once', () => {
  // Install writes ~/.claude/settings.json: here HOME is a temp folder for the length of this test, checked before
  // anything is written, so the real settings are never touched.
  let t: TestCtx;
  let app: FastifyInstance;
  const realHome = process.env.HOME;
  beforeEach(async () => {
    process.env.HOME = dir;
    if (os.homedir() !== dir) throw new Error('HOME override did not take: refusing to run the installer');
    // The real `claude --version` is never run by a test.
    setClaudeVersionRunner(async () => '2.1.316 (Claude Code)\n');
    t = makeCtx();
    hearing(t.ctx, { settingsPath: path.join(dir, '.claude', 'settings.json'), token: HOOK_TOKEN, port: PORT });
    app = await buildApp(t.ctx, [hooksAdminRoutes, hearingRoutes]);
  });
  afterEach(async () => { process.env.HOME = realHome; setClaudeVersionRunner(null); await app.close(); await t.cleanup(); });

  it('the alert goes as soon as Install has put the hooks in, and comes back right after Remove', async () => {
    const sent: Array<{ ok: boolean }> = [];
    t.ctx.bus.on('broadcast', (m: Record<string, unknown>) => { if (m.t === 'hearing') sent.push(m.hearing as { ok: boolean }); });
    const post = (url: string) => app.inject({ method: 'POST', url, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: {} });
    expect(hearing(t.ctx).check().problems.map((p) => p.code)).toEqual(['no-hooks']);
    expect((await post('/api/hooks/install')).statusCode).toBe(200);
    expect(fs.existsSync(path.join(dir, '.claude', 'settings.json'))).toBe(true);
    // the stubbed Claude Code 2.1.316 knows the five newer events, and Hooks health has nothing to say about them
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8')).hooks)).toContain('Elicitation');
    expect(sent.at(-1)).toMatchObject({ ok: true });
    expect(hearing(t.ctx).state).toMatchObject({ ok: true, settingsKey: 'match', fileKey: 'match' });
    // Remove is the owner's only (personRefusal): a session-style call (the login and its token, no Apache) is refused and
    // the hooks stay; the browser's call (the login, its token, Apache's stamp on Apache's connection) removes them.
    const refused = await post('/api/hooks/uninstall');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toMatch(/^Only you can remove this, in Settings, from your browser\. .*Apache/);
    expect(hearing(t.ctx).state).toMatchObject({ ok: true });
    const was = setViaApacheForTests(viaTestHeader);
    try {
      expect((await app.inject({ method: 'POST', url: '/api/hooks/uninstall', headers: browserHeaders(t), payload: {} })).statusCode).toBe(200);
    } finally { setViaApacheForTests(was); }
    expect(sent.at(-1)).toMatchObject({ ok: false });
  });
});
