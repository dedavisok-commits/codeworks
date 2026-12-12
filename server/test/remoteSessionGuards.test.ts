import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { Health } from '../src/ctx.js';
import type { NewCwEvent } from '../src/lib/events.js';
import { parsePrompt } from '../src/lib/prompt.js';
import { BOX_WAITING } from '../src/lib/state.js';
import androidRoutes from '../src/routes/android.js';
import commandRoutes from '../src/routes/commands.js';
import historyRoutes from '../src/routes/history.js';
import v2Routes from '../src/routes/v2.js';
import type { Box } from '../src/services/remote/boxes.js';
import { boxOfRequest, boxOfSession } from '../src/services/remote/boxOfSession.js';
import { FIND_SCRIPT } from '../src/services/remote/logs.js';
import { startScreenWatch } from '../src/services/remote/screenWatch.js';
import { screenWatchFor } from '../src/services/remote/screenWiring.js';
import { notOnBoxesMessage } from '../src/services/remote/sessionBox.js';
import { HostUnreachable, RemoteCommandError } from '../src/services/remote/ssh.js';
import { RemoteTmux, type BoxTmuxes } from '../src/services/remote/tmux.js';
import { bypassOnBoxRefusal, SCREEN_PROMPT, screenPromptNeeds, skipSnapshotNote, Sessions, TRUST_NEEDS } from '../src/services/sessions.js';
import type { Tmux } from '../src/services/tmux.js';
import { keepClaudeArgvForFakeBox } from './fakeBoxArgv.js';
import { asstLine, makeCtx, putTranscript, type TestCtx } from './testctx.js';

// Review fixes for sessions on other boxes (one-way): starting on a box that drops, resume
// guards, the snapshot note, Restart with Bypass, paths from a box session's log, commands and agents, the Phone window,
// and needs-you read off a box session's screen. The box is a stand-in; nothing reaches a machine or a real tmux or adb.

const ROOT = '/srv/www';
const BOX: Box = { id: 'lamp2', label: 'Lamp 2', address: '192.168.200.102', user: 'cwbox', sshPort: 22, projectRoots: [ROOT], hasSnap: false };
const ID = 'abcdef01-2345-4678-89ab-cdef01234567';
const RULE = '─'.repeat(40);
const IDLE = ['Claude: done.', '', RULE, '❯ ', RULE, '  ⏵⏵ accept edits on (shift+tab to cycle)'].join('\n');
const PERMISSION = ['╭' + '─'.repeat(30), 'Bash command', '', '  rm -rf build', '  Remove the build folder', '', 'Do you want to proceed?', '❯ 1. Yes', "  2. Yes, and don't ask again for rm commands", '  3. No, and tell Claude what to do differently (esc)', '', 'Esc to cancel'].join('\n');
const TRUST = ['Do you trust the files in this folder?', '', `${ROOT}/blog`, '', '❯ No, exit', '  Yes, I trust this folder', '', 'Enter to confirm · Esc to cancel'].join('\n');

/** A stand-in box: a few folders, saved conversations, its tmux sessions, and every command sent to it. */
class FakeBox {
  runs: Array<{ argv: string[]; timeoutMs?: number }> = [];
  state: 'up' | 'down' = 'up';
  connected = true;
  tree: Record<string, 'dir' | 'file'> = { '/srv': 'dir', [ROOT]: 'dir', [`${ROOT}/blog`]: 'dir' };
  logs = new Set<string>();
  sessions = new Set<string>();
  screen = IDLE;
  /** Called before each command: throw to fail it, or wait to slow it. */
  before: (argv: string[]) => Promise<void> | void = () => undefined;

  async run(argv: string[], o: { input?: string; timeoutMs?: number } = {}): Promise<string> {
    this.runs.push({ argv: [...argv], ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}) });
    if (this.state === 'down') throw new HostUnreachable('lamp2', 'timed out');
    await this.before(argv);
    const [cmd, ...a] = argv;
    if (cmd === 'realpath') {
      const out: string[] = [];
      for (const p of a.slice(a.indexOf('--') + 1)) {
        const r = path.posix.normalize(p);
        if (a[0] !== '-m' && !(r in this.tree)) throw new RemoteCommandError('lamp2', 1, `realpath: ${p}: No such file or directory\n`);
        out.push(`${r}\0`);
      }
      return out.join('');
    }
    if (cmd === 'test') { if (a[0] === '-d' && this.tree[a[1]!] === 'dir') return ''; throw new RemoteCommandError('lamp2', 1, ''); }
    if (cmd === 'rm') return '';
    if (cmd === 'sh' && a[1] === FIND_SCRIPT) return this.logs.has(a[3]!) ? '-srv-www-blog\n' : '';
    if (cmd === 'tmux') {
      const t = a.slice(2);
      const name = (t[t.indexOf('-t') + 1] ?? '').replace(/^=|:$/g, '');
      if (t[0] === 'list-sessions') return [...this.sessions].map((s) => `${s}\t0\t0\t/x\tclaude\t0`).join('\n');
      if (t[0] === 'new-session') { this.sessions.add(t[t.indexOf('-s') + 1]!); return ''; }
      if (t[0] === 'has-session') { if (this.sessions.has(name)) return ''; throw new RemoteCommandError('lamp2', 1, `can't find session: ${name}\n`); }
      if (t[0] === 'capture-pane') return this.screen;
      return '';
    }
    throw new Error(`unexpected command on the box: ${argv.join(' ')}`);
  }
  status() { return { connected: this.connected, lastError: null, since: 0 }; }
  async ensureConnected() { if (this.state === 'down') throw new HostUnreachable('lamp2', 'timed out'); this.connected = true; }
  newSessions() { return this.runs.filter((r) => r.argv[0] === 'tmux' && r.argv[3] === 'new-session'); }
}

/** This server's own tmux, failing every call: nothing for a box session may reach it. */
function localTmux() {
  const calls: string[] = [];
  const no = (what: string) => async () => { calls.push(what); throw new Error(`This server tmux was asked to ${what}`); };
  return { calls, list: async () => [], has: no('has'), nextName: no('nextName'), create: no('create'), kill: no('kill'), sendKeys: no('sendKeys'), paste: no('paste'), screen: no('screen'), capture: no('capture'), tmux: no('tmux') };
}

function setup(o: { boxes?: Box[] } = {}) {
  const box = new FakeBox();
  const local = localTmux();
  const store = new Map<string, unknown>();
  const kv = { get: (k: string, d: unknown) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k: string, v: unknown) => { store.set(k, structuredClone(v)); } };
  const saved: NewCwEvent[] = [];
  const pushes: number[] = [];
  const events = { add: (e: NewCwEvent) => { saved.push(e); return { ...e, id: saved.length }; } };
  const bus = { emitEvent() {}, emit() {}, broadcast() { pushes.push(Date.now()); } };
  const health: Health = { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null };
  const rt = new RemoteTmux(box);
  const boxes: BoxTmuxes = { ids: () => ['lamp2'], listed: () => ['lamp2'], tmux: (id) => (id === 'lamp2' ? rt : undefined) };
  const settings = { allowBypass: false, projectRoots: [], boxes: o.boxes ?? [BOX] };
  const s = new Sessions(events as never, kv as never, bus as never, local as never, { get: () => settings } as never, '/nonexistent-state', {
    boxes, health, ssh: (id) => (id === 'lamp2' ? box : undefined), prepared: () => true,
  });
  s.trustWatch = { everyMs: 5, forMs: 0 };
  s.nextNameBoxMs = 40;
  const remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguards-remote-'));
  s.remoteLogsDir = remoteDir;
  return { s, box, boxes, local, saved, pushes, remoteDir };
}

const refusal = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return { status: (e as { statusCode?: number }).statusCode, message: (e as Error).message }; }
  throw new Error('expected a refusal');
};
const DOWN_WORDS = /^Lamp 2 \(lamp2\) can't be reached right now \(.+\)\. CodeWorks tries again every 30 seconds; Settings › Other boxes shows its state\.$/;

/** A box session in the view list, as a start on the box leaves it. */
async function boxSession(x: ReturnType<typeof setup>) {
  return await x.s.start({ project: `${ROOT}/blog`, box: 'lamp2' });
}

describe('starting on a box that stops answering', () => {
  it('the box goes down between the readiness check and naming: 503 in the plain words, nothing created', async () => {
    const x = setup();
    x.box.before = (argv) => { if (argv[0] === 'tmux' && argv[3] === 'list-sessions') { x.box.state = 'down'; throw new HostUnreachable('lamp2', 'connection lost'); } };
    const r = await refusal(x.s.start({ project: `${ROOT}/blog`, box: 'lamp2' }));
    expect(r.status).toBe(503);
    expect(r.message).toMatch(DOWN_WORDS);
    expect(r.message).toContain('connection lost');
    expect(x.box.newSessions()).toEqual([]);
    expect(x.local.calls).toEqual([]);
  });

  it('the box goes down while the session is created: 503 in the same words', async () => {
    const x = setup();
    x.box.before = (argv) => { if (argv[0] === 'tmux' && argv[3] === 'new-session') throw new HostUnreachable('lamp2', 'connection lost'); };
    const r = await refusal(x.s.start({ project: `${ROOT}/blog`, box: 'lamp2' }));
    expect(r.status).toBe(503);
    expect(r.message).toMatch(DOWN_WORDS);
    expect(r.message).toContain('nothing was started there that CodeWorks knows of');
  });

  it('the box being started on gets the normal SshBox.run limit, not the naming limit: a slow box still starts', async () => {
    const x = setup();
    x.box.before = async (argv) => { if (argv[0] === 'tmux' && argv[3] === 'list-sessions') await new Promise((r) => setTimeout(r, 150)); };
    const r = await x.s.start({ project: `${ROOT}/blog`, box: 'lamp2' });
    expect(r.tmux).toBe('cw-lamp2-blog-1');
    const lists = x.box.runs.filter((c) => c.argv[0] === 'tmux' && c.argv[3] === 'list-sessions');
    expect(lists.length).toBeGreaterThan(0);
    for (const l of lists) expect(l.timeoutMs).toBeUndefined();
  });

  it('other boxes keep the naming limit', async () => {
    const x = setup();
    x.box.before = () => new Promise(() => { /* never answers */ });
    const t0 = Date.now();
    expect(await x.s.nextName('blog')).toBe('cw-blog-1');
    // The box never answers and the limit is 40 ms: a name that waited for it would never come back (the test would hit its
    // own timeout), so 8 s only has to tell "gave up" from "stalled by a busy box at load 20 to 50".
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(x.box.runs.find((c) => c.argv[3] === 'list-sessions')?.timeoutMs).toBe(40);
  });
});

describe('resume guards', () => {
  it('a box conversation already running in CodeWorks on that same box is not resumed again (409)', async () => {
    const x = setup();
    const r = await boxSession(x);
    x.box.logs.add(r.sessionId);
    const before = x.box.newSessions().length;
    const e = await refusal(x.s.start({ project: `${ROOT}/blog`, box: 'lamp2', resume: r.sessionId }));
    expect(e).toMatchObject({ status: 409, message: expect.stringContaining('already running in CodeWorks (on lamp2') });
    expect(x.box.newSessions().length).toBe(before);
  });

  it('a this server conversation running in CodeWorks is not resumed again (409), before its folder is looked at', async () => {
    const x = setup();
    x.s.ingest({ ts: Date.now(), session_id: ID, project: 'blog', agent: 'main', kind: 'note', summary: '', payload: null });
    x.s.get(ID)!.tmux = 'cw-blog-1';
    (x.s as unknown as { tmuxMap: Record<string, string> }).tmuxMap['cw-blog-1'] = ID;
    const e = await refusal(x.s.start({ project: '/nonexistent/blog', resume: ID }));
    expect(e).toMatchObject({ status: 409, message: expect.stringContaining('already running in CodeWorks (on this server') });
    expect(x.local.calls).toEqual([]);
  });

  it("a box session's conversation is never resumed on this server: by its view", async () => {
    const x = setup();
    const r = await boxSession(x);
    x.s.get(r.sessionId)!.tmux = undefined; // it ended
    const e = await refusal(x.s.start({ project: `${ROOT}/blog`, resume: r.sessionId }));
    expect(e).toMatchObject({ status: 409, message: expect.stringContaining("ran on lamp2, so it can't be continued on this server") });
    expect(x.local.calls).toEqual([]);
  });

  it("…and by the box's log copy once its view is gone (History)", async () => {
    const x = setup();
    fs.mkdirSync(path.join(x.remoteDir, 'lamp2', 'projects', '-srv-www-blog'), { recursive: true });
    fs.writeFileSync(path.join(x.remoteDir, 'lamp2', 'projects', '-srv-www-blog', `${ID}.jsonl`), '{}\n');
    expect(x.s.boxOfConversation(ID)).toBe('lamp2');
    const e = await refusal(x.s.start({ project: '/nonexistent/blog', resume: ID }));
    expect(e).toMatchObject({ status: 409, message: expect.stringContaining('ran on lamp2') });
    // A this server conversation (no copy anywhere) goes on to the usual folder check.
    const other = 'abcdef01-2345-4678-89ab-cdef01234599';
    expect(x.s.boxOfConversation(other)).toBeUndefined();
    expect((await refusal(x.s.start({ project: '/nonexistent/blog', resume: other }))).status).toBe(404);
  });
});

describe('the snapshot note on a box', () => {
  // The fake box records the argv it is sent; these tests read claude's own words there, not the test stand-in.
  let undoArgv: () => void = () => {};
  beforeEach(() => { undoArgv = keepClaudeArgvForFakeBox(); });
  afterEach(() => { undoArgv(); });

  it('a box without snap: no snapshot note at all, even when the owner unticked the snapshot', async () => {
    for (const snapshot of [true, false]) {
      const x = setup();
      await x.s.start({ project: `${ROOT}/blog`, box: 'lamp2', snapshot });
      const argv = x.box.newSessions()[0]!.argv;
      const sys = argv[argv.indexOf('--append-system-prompt') + 1]!;
      if (skipSnapshotNote()) expect(sys).not.toContain(skipSnapshotNote()); // the clean edition has no such note
      expect(sys).not.toMatch(/snap|\/data\b/i);
    }
  });
  it('a box with snap still gets it when the owner unticked the snapshot', async () => {
    const x = setup({ boxes: [{ ...BOX, hasSnap: true }] });
    await x.s.start({ project: `${ROOT}/blog`, box: 'lamp2', snapshot: false });
    const argv = x.box.newSessions()[0]!.argv;
    expect(argv[argv.indexOf('--append-system-prompt') + 1]).toContain(skipSnapshotNote());
  });
});

describe('needs-you from a box session\'s screen (applyScreenPrompt)', () => {
  it('a permission prompt raises needs-you worded like a hook\'s, and its going clears it back to the status before', async () => {
    const x = setup();
    const r = await boxSession(x);
    const v = x.s.get(r.sessionId)!;
    v.status = 'working';
    x.s.applyScreenPrompt(r.sessionId, parsePrompt(PERMISSION));
    expect(v.status).toBe('needs_input');
    expect(v.needs).toMatchObject({ kind: SCREEN_PROMPT, message: 'Allow: Bash command: rm -rf build Remove the build folder', detail: 'rm -rf build Remove the build folder' });
    await new Promise((res) => setTimeout(res, 200));
    const pushed = x.pushes.length;
    expect(pushed).toBeGreaterThan(0);
    // The same question again: nothing changes, nothing is pushed.
    x.s.applyScreenPrompt(r.sessionId, parsePrompt(PERMISSION));
    await new Promise((res) => setTimeout(res, 200));
    expect(x.pushes.length).toBe(pushed);
    x.s.applyScreenPrompt(r.sessionId, null);
    expect(v.needs).toBeUndefined();
    expect(v.status).toBe('working');
    await new Promise((res) => setTimeout(res, 200));
    expect(x.pushes.length).toBeGreaterThan(pushed);
  });

  it('a question and the folder-trust question have their own words; the plain "waiting" from claude agents gives way', async () => {
    expect(screenPromptNeeds(parsePrompt(TRUST))).toEqual({ message: TRUST_NEEDS });
    const ask = ['Which colour should the button be?', '❯ 1. Red', '  2. Blue', '', 'Esc to cancel'].join('\n');
    expect(screenPromptNeeds(parsePrompt(ask))).toEqual({ message: 'Claude asks: Which colour should the button be?' });
    const x = setup();
    const r = await boxSession(x);
    const v = x.s.get(r.sessionId)!;
    v.status = 'needs_input';
    v.needs = { kind: BOX_WAITING, message: 'Claude is asking for your permission', at: 1 };
    x.s.applyScreenPrompt(r.sessionId, parsePrompt(PERMISSION));
    expect(v.needs?.kind).toBe(SCREEN_PROMPT);
  });

  it('never touches a this server session', () => {
    const x = setup();
    x.s.ingest({ ts: Date.now(), session_id: ID, project: 'blog', agent: 'main', kind: 'note', summary: '', payload: null });
    const v = x.s.get(ID)!;
    v.status = 'working';
    x.s.applyScreenPrompt(ID, parsePrompt(PERMISSION));
    expect(v.needs).toBeUndefined();
    expect(v.status).toBe('working');
    v.status = 'needs_input';
    v.needs = { kind: SCREEN_PROMPT, message: 'x', at: 1 }; // even one shaped like its own
    x.s.applyScreenPrompt(ID, null);
    expect(v.needs).toMatchObject({ message: 'x' });
  });

  it('never replaces or clears needs set by other means (the trust watch, a blocked agent)', async () => {
    const x = setup();
    const r = await boxSession(x);
    const v = x.s.get(r.sessionId)!;
    for (const kind of ['trust', 'blocked']) {
      v.status = 'needs_input';
      v.needs = { kind, message: `from ${kind}`, at: 1 };
      x.s.applyScreenPrompt(r.sessionId, parsePrompt(PERMISSION));
      expect(v.needs).toMatchObject({ kind, message: `from ${kind}` });
      x.s.applyScreenPrompt(r.sessionId, null);
      expect(v.needs).toMatchObject({ kind, message: `from ${kind}` });
      expect(v.status).toBe('needs_input');
    }
  });

  it('an ended session is not raised again', async () => {
    const x = setup();
    const r = await boxSession(x);
    const v = x.s.get(r.sessionId)!;
    v.status = 'done';
    x.s.applyScreenPrompt(r.sessionId, parsePrompt(PERMISSION));
    expect(v.needs).toBeUndefined();
    expect(v.status).toBe('done');
  });

  it('the wiring lists only live, reachable box sessions and reads their screens through the box tmux', async () => {
    const x = setup();
    const r = await boxSession(x);
    x.s.ingest({ ts: Date.now(), session_id: ID, project: 'blog', agent: 'main', kind: 'note', summary: '', payload: null });
    x.s.get(ID)!.tmux = 'cw-blog-1'; // This server
    const w = screenWatchFor(x.s, x.boxes);
    expect(w.list()).toEqual([{ id: r.sessionId, tmux: r.tmux, host: 'lamp2' }]);
    x.box.screen = PERMISSION;
    expect(await w.screen(r.tmux, 'lamp2')).toBe(PERMISSION);
    expect(x.local.calls).toEqual([]);
    w.onChange(r.sessionId, parsePrompt(PERMISSION));
    expect(x.s.get(r.sessionId)!.needs?.kind).toBe(SCREEN_PROMPT);
    x.s.get(r.sessionId)!.hostDown = true;
    expect(w.list()).toEqual([]);
  });

  it('a view naming a box whose tmux name is not mapped to it is never read, and no read reaches this server\'s tmux', async () => {
    const x = setup();
    const r = await boxSession(x);
    // A view that says lamp2 but whose pane name CodeWorks never mapped to a box (tmuxFor would fall back to this server).
    x.s.ingest({ ts: Date.now(), session_id: ID, project: 'blog', agent: 'main', kind: 'note', summary: '', payload: null });
    Object.assign(x.s.get(ID)!, { host: 'lamp2', tmux: 'cw-stray-1', status: 'working' });
    const w = screenWatchFor(x.s, x.boxes);
    expect(w.list()).toEqual([{ id: r.sessionId, tmux: r.tmux, host: 'lamp2' }]);
    await expect(w.screen('cw-stray-1', 'lamp2')).rejects.toThrow(/not a session on lamp2/);
    // Mapped to lamp2 but asked for as another box's: refused too.
    await expect(w.screen(r.tmux, 'lamp9')).rejects.toThrow();
    // A box no longer on the list: HostUnreachable (the watch skips that box this round), never this server's tmux.
    const gone = screenWatchFor(x.s, { tmux: () => undefined });
    await expect(gone.screen(r.tmux, 'lamp2')).rejects.toBeInstanceOf(HostUnreachable);
    expect(x.local.calls).toEqual([]);
  });

  describe('running the watch', () => {
    const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));

    it('a screen-raised needs-you carried over a restart is cleared when the screen shows no question', async () => {
      const x = setup();
      const r = await boxSession(x);
      const v = x.s.get(r.sessionId)!;
      v.status = 'needs_input';
      v.needs = { kind: SCREEN_PROMPT, message: 'Allow: Bash command: rm -rf build', at: 1 };
      x.box.screen = IDLE;
      const stop = startScreenWatch(screenWatchFor(x.s, x.boxes, 10));
      try {
        await wait(80);
        expect(v.needs).toBeUndefined();
        expect(v.status).not.toBe('needs_input');
      } finally { stop(); }
    });

    it('a permission prompt held back by another need is raised once that need clears, while it is still on screen', async () => {
      const x = setup();
      const r = await boxSession(x);
      const v = x.s.get(r.sessionId)!;
      x.box.screen = PERMISSION;
      for (const kind of ['blocked', 'trust']) {
        v.status = 'needs_input';
        v.needs = { kind, message: `from ${kind}`, at: 1 };
        const stop = startScreenWatch(screenWatchFor(x.s, x.boxes, 10));
        try {
          await wait(60);
          expect(v.needs).toMatchObject({ kind }); // never replaced
          v.needs = undefined; v.status = 'working'; // that need clears; the prompt is still on the screen
          await wait(60);
          expect(v.needs).toMatchObject({ kind: SCREEN_PROMPT, message: 'Allow: Bash command: rm -rf build Remove the build folder' });
          expect(v.status).toBe('needs_input');
        } finally { stop(); }
      }
      expect(x.local.calls).toEqual([]);
    });
  });
});

describe('looking up a box session for a request', () => {
  it('by session (view or log copy) or a <box>:<name> project; paths and this server sessions are not boxes', () => {
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguards-req-'));
    fs.mkdirSync(path.join(remote, 'lamp2', 'projects', 'p'), { recursive: true });
    fs.writeFileSync(path.join(remote, 'lamp2', 'projects', 'p', `${ID}.jsonl`), '');
    const ctx = { remoteLogsDir: remote, transcriptsDir: path.join(remote, 'none'), sessions: { get: (id: string) => (id === 'cw-lamp2-x-1' ? { host: 'lamp2' } as never : undefined) } };
    expect(boxOfSession(ctx, ID)).toBe('lamp2');
    expect(boxOfRequest(ctx, { session: 'cw-lamp2-x-1' })).toBe('lamp2');
    expect(boxOfRequest(ctx, { session: ID })).toBe('lamp2');
    expect(boxOfRequest(ctx, { project: 'lamp2:blog' })).toBe('lamp2');
    expect(boxOfRequest(ctx, { project: '/srv/www/blog' })).toBeUndefined();
    expect(boxOfRequest(ctx, { project: 'local:blog' })).toBeUndefined();
    expect(boxOfRequest(ctx, { session: 'cw-blog-1', project: 'blog' })).toBeUndefined();
    fs.rmSync(remote, { recursive: true, force: true });
  });
});

describe('routes for a box session', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let box: FakeBox;
  let name: string;
  let sessionId: string;
  let remote: string;
  const saved = { adb: process.env.CODEWORKS_ADB, port: process.env.CODEWORKS_ADB_PORT };
  const H = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: H(), payload: payload as object });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: H() });

  beforeAll(async () => {
    // Never the real adb: a path that doesn't exist and a port nothing listens on.
    process.env.CODEWORKS_ADB = '/nonexistent/adb';
    process.env.CODEWORKS_ADB_PORT = '1';
    t = makeCtx([]);
    box = new FakeBox();
    const rt = new RemoteTmux(box);
    t.ctx.settings.update({ boxes: [BOX] });
    remote = path.join(t.dir, 'remote');
    t.ctx.remoteLogsDir = remote;
    const sessions = new Sessions(t.ctx.events, t.ctx.kv, t.ctx.bus, t.ctx.tmux, t.ctx.settings, undefined, {
      boxes: { ids: () => ['lamp2'], listed: () => ['lamp2'], tmux: (id) => (id === 'lamp2' ? rt : undefined) },
      health: t.ctx.health, ssh: (id) => (id === 'lamp2' ? box : undefined), prepared: () => true,
    });
    sessions.trustWatch = { everyMs: 5, forMs: 0 };
    sessions.nextNameBoxMs = 200;
    sessions.remoteLogsDir = remote;
    t.ctx.sessions = sessions;
    const lt = t.ctx.tmux as Tmux;
    lt.tmux = async () => { throw new Error('no tmux on this server in this test'); };
    lt.list = async () => [];
    app = await buildApp(t.ctx, [v2Routes, commandRoutes, historyRoutes, androidRoutes]);
    const r = await post('/api/sessions', { project: `${ROOT}/blog`, box: 'lamp2' });
    expect(r.statusCode, r.body).toBe(200);
    ({ tmux: name, sessionId } = r.json());
    await new Promise((res) => setTimeout(res, 60)); // the start's folder-trust watch has read the pane and stopped
  });
  afterAll(async () => {
    await app.close();
    await t.cleanup();
    if (saved.adb === undefined) delete process.env.CODEWORKS_ADB; else process.env.CODEWORKS_ADB = saved.adb;
    if (saved.port === undefined) delete process.env.CODEWORKS_ADB_PORT; else process.env.CODEWORKS_ADB_PORT = saved.port;
  });
  beforeEach(() => { box.runs = []; box.state = 'up'; });

  it('Restart with Bypass: refused at once, nothing asked of the box, no screen read', async () => {
    const r = await post(`/api/sessions/${name}/restart-bypass`, {});
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe(bypassOnBoxRefusal('lamp2'));
    expect(box.runs).toEqual([]);
    // Refused even while its box doesn't answer: the refusal needs nothing from it.
    box.state = 'down';
    expect((await post(`/api/sessions/${name}/restart-bypass`, {})).statusCode).toBe(400);
  });

  it('POST /api/sessions: resuming a running conversation answers 409 (not 400)', async () => {
    const r = await post('/api/sessions', { project: `${ROOT}/blog`, resume: sessionId });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('already running in CodeWorks');
  });

  it('a file Claude sent in a past box session is never read on this server, even when this server has a log under its id', async () => {
    const past = 'abcdef01-2345-4678-89ab-cdef0123ffff';
    // A file at a path this box has, named in a log for that id in this server's own folder (looked in first)...
    const file = path.join(t.dir, 'secret.txt');
    fs.writeFileSync(file, 'This server file');
    const log = asstLine('m1', [{ type: 'tool_use', id: 'toolu_1', name: 'SendUserFile', input: { files: [file] } }]);
    putTranscript(t, '-srv-www-blog', past, log);
    // ...and the box's copy of the same conversation.
    fs.mkdirSync(path.join(remote, 'lamp2', 'projects', '-srv-www-blog'), { recursive: true });
    fs.writeFileSync(path.join(remote, 'lamp2', 'projects', '-srv-www-blog', `${past}.jsonl`), log);
    const r = await get(`/api/history/${past}/sent-file?tool=toolu_1&i=0`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(notOnBoxesMessage('lamp2'));
    // The running box session is refused by its view.
    expect((await get(`/api/history/${sessionId}/sent-file?tool=toolu_1&i=0`)).statusCode).toBe(409);
  });

  it('commands and agents: empty lists with a note for a box session, by session or by <box>:<name>', async () => {
    for (const q of [`session=${encodeURIComponent(name)}`, `session=${sessionId}`, 'project=lamp2%3Ablog']) {
      const c = await get(`/api/commands?${q}`);
      expect(c.statusCode, c.body).toBe(200);
      expect(c.json()).toEqual({ commands: [], note: notOnBoxesMessage('lamp2') });
      const a = await get(`/api/subagents?${q}`);
      expect(a.statusCode, a.body).toBe(200);
      expect(a.json()).toMatchObject({ agents: [], note: notOnBoxesMessage('lamp2') });
    }
    expect(box.runs).toEqual([]);
  });

  it('Phone window: screenshots and recordings for a box session are refused before the phone is asked', async () => {
    for (const url of ['/api/android/devices/emulator-5554/screenshot', '/api/android/devices/emulator-5554/record/start', '/api/android/devices/emulator-5554/record/stop']) {
      const r = await post(url, { session: name });
      expect(r.statusCode, url).toBe(409);
      expect(r.json().error).toContain('Not available for sessions on other boxes yet');
    }
    const m = await get(`/api/android/media?session=${name}&name=android-2026-10-14-10-00-00.png`);
    expect(m.statusCode).toBe(409);
  });
});
