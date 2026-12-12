import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { profile } from '../src/profile/index.js';
import { spawn } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { HOOK_TOKEN } from '../src/config.js';
import { KV } from '../src/lib/db.js';
import type { SessionView } from '../src/lib/state.js';
import askClaudeRoutes from '../src/routes/askClaude.js';
import historyRoutes from '../src/routes/history.js';
import modsRoutes from '../src/routes/mods.js';
import interviewRoutes from '../src/routes/interview.js';
import newProjectRoutes from '../src/routes/newProject.js';
import upNextRoutes from '../src/routes/upNext.js';
import v2Routes from '../src/routes/v2.js';
import { Bus } from '../src/lib/bus.js';
import { EventStore } from '../src/lib/db.js';
import { askClaude, askFileFor } from '../src/services/askClaude.js';
import { setViaApacheForTests } from '../src/lib/viaApache.js';
import { callingPaneOf, childrenOfProc, findCallingPane, holdsSocket, peerInodeFromProc, setCallingPane, type CallingPane } from '../src/services/callerProcess.js';
import { consoleJobs } from '../src/services/consoleJobs.js';
import { hearing } from '../src/services/hearing.js';
import { HELPER_IDLE_MS, HelperCloser, clientsOf, holdOf, idleSince, launchNameOf, reportedBack, screenHoldOf, type HoldFacts } from '../src/services/helperEnd.js';
import { Sessions, type StarterRecord } from '../src/services/sessions.js';
import { SettingsStore } from '../src/services/settings.js';
import { noteTyped } from '../src/services/typing.js';
import { upNext } from '../src/services/upNext.js';
import { waitingOnYou } from '../src/services/waitingOnYou.js';
import { setEditionForTests } from '../src/profile/index.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from './testctx.js';
import { testSites } from './consoleSites.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// Helper sessions (services/helperEnd.ts): CodeWorks records which Claude session started a session,
// shows it on Home, and closes it once it has reported back and gone idle. Throwaway folders and a stand-in tmux only: no
// real terminal, Claude or ~/.codeworks is touched.

const STARTER: CallingPane = { tmux: 'cw-boss-1', id: '11111111-1111-4111-8111-111111111111' };
const IDLE = `
some output

────────────────────────────────────────
❯ 
────────────────────────────────────────
  ? for shortcuts`;
const WORKING = `
✻ Working… (12s · esc to interrupt)
────────────────────────────────────────
❯ 
────────────────────────────────────────
  esc to interrupt`;
const UNSENT = `
────────────────────────────────────────
❯ half a sentence the owner left here
────────────────────────────────────────
  ? for shortcuts`;
const DIALOG = `
 Do you want to proceed?
 ❯ 1. Yes
   2. No

 Esc to cancel`;

const view = (o: Partial<SessionView> = {}) => ({
  id: 'x', tmux: 'cw-a-1', project: 'a', cwd: '/x', status: 'idle', since: 0, lastEventAt: 0, turnEndedAt: 1, activity: '', subagents: [], tasks: [], startedAt: 0, source: 'codeworks', ...o,
}) as SessionView;
const rec = (o: Partial<StarterRecord> = {}): StarterRecord => ({ by: 'cw-boss-1', byId: STARTER.id, at: 0, born: 0, ...o });
const facts = (o: Partial<HoldFacts> = {}): HoldFacts => ({ now: 3_600_000, idleMs: 600_000, ...o });

describe('holdOf: what keeps a helper open', () => {
  it('a finished helper past the idle time may close', () => { expect(holdOf(view(), rec(), facts())).toBeNull(); });
  it('each case keeps it open', () => {
    expect(holdOf(view(), rec({ kept: { at: 1, why: 'typed' } }), facts())).toBe('kept');
    expect(holdOf(view(), rec(), facts({ desk: true }))).toBe('desk');
    expect(holdOf(view({ host: 'lamp2' }), rec(), facts())).toBe('box');
    expect(holdOf(view({ status: 'working' }), rec(), facts())).toBe('status');
    expect(holdOf(view({ status: 'failed' }), rec(), facts())).toBe('status');
    expect(holdOf(view({ status: 'done' }), rec(), facts())).toBe('status');
    expect(holdOf(view({ status: 'needs_input' }), rec(), facts())).toBe('question');
    expect(holdOf(view({ needs: { kind: 'x', message: 'y', at: 1 } }), rec(), facts())).toBe('question');
    expect(holdOf(view({ turnEndedAt: undefined }), rec(), facts())).toBe('not-reported');
    expect(holdOf(view({ turnEndedAt: 5 }), rec({ at: 6 }), facts())).toBe('not-reported'); // a turn from before it was reopened
    expect(holdOf(view({ subagents: [{ id: 'a', type: 't', description: '', startedAt: 0, activity: '' }] }), rec(), facts())).toBe('background');
    expect(holdOf(view({ background: ['shell: a dev server'] } as Partial<SessionView>), rec(), facts())).toBe('background');
    expect(holdOf(view(), rec(), facts({ ownHelpers: 1 }))).toBe('helpers');
    expect(holdOf(view({ handoff: { askedAt: 3_599_000 } } as unknown as Partial<SessionView>), rec(), facts())).toBe('handoff');
    expect(holdOf(view(), rec(), facts({ locked: true }))).toBe('busy');
  });
  it('a handoff that has carried on in a new session is finished here', () => {
    expect(holdOf(view({ handoff: { askedAt: 3_599_000, next: { id: 'n' } } } as unknown as Partial<SessionView>), rec(), facts())).toBeNull();
  });
  it('the idle time counts from the last thing that happened, typing included', () => {
    const now = 3_600_000;
    expect(holdOf(view({ since: now - 599_999 }), rec(), facts())).toBe('too-soon');
    expect(holdOf(view({ lastEventAt: now - 1000 }), rec(), facts())).toBe('too-soon');
    expect(holdOf(view({ turnEndedAt: now - 1000 }), rec(), facts())).toBe('too-soon');
    expect(holdOf(view(), rec(), facts({ typedAt: now - 1000 }))).toBe('too-soon');
    expect(holdOf(view({ since: now - 600_000 }), rec(), facts())).toBeNull();
    expect(idleSince({ since: 5, lastEventAt: 9, turnEndedAt: 7 }, 3)).toBe(9);
  });
  it('waits 10 minutes unless a test copy says otherwise', () => { expect(HELPER_IDLE_MS).toBe(600_000); });
});

describe('the look at the pane', () => {
  it('reads the screen', () => {
    expect(screenHoldOf(IDLE)).toBeNull();
    expect(screenHoldOf(WORKING)).toBe('working');
    expect(screenHoldOf(UNSENT)).toBe('unsent-text');
    expect(screenHoldOf(DIALOG)).toBe('question');
    expect(screenHoldOf('Pane is dead (status 0)')).toBe('dead-pane');
    expect(screenHoldOf('nothing like Claude')).toBe('cannot-tell');
  });
  it('tells a Terminal window from a real terminal', () => {
    expect(clientsOf('')).toEqual({ control: 0, plain: 0 });
    expect(clientsOf('1\n1\n')).toEqual({ control: 2, plain: 0 });
    expect(clientsOf('1\n0\n')).toEqual({ control: 1, plain: 1 });
  });
  it("finds the launch name in a process's arguments", () => {
    expect(launchNameOf(['claude', '-n', 'example-desk-a', '-p'])).toBe('example-desk-a');
    expect(launchNameOf(['claude', '--name', 'x'])).toBe('x');
    expect(launchNameOf(['claude'])).toBeUndefined();
  });
});

describe('findCallingPane', () => {
  const deps = (sockets: Record<string, number>, children: Record<number, number[]> = { 100: [101], 200: [201] }) => ({
    peerInode: (r: { socket: unknown }) => (r.socket as { inode: string | null }).inode, childrenOf: (p: number) => children[p] ?? [], holds: (p: number, i: string) => sockets[i] === p,
  });
  const panes = [{ tmux: 'cw-a-1', id: 'A', pid: async () => 100 }, { tmux: 'cw-b-1', id: 'B', pid: async () => 200 }, { tmux: 'cw-c-1', id: 'C', pid: async () => undefined }];
  const req = (inode: string | null, headers = {}) => ({ headers, socket: { inode } }) as never;
  it("finds the pane whose tree holds the caller's socket", async () => {
    expect(await findCallingPane(req('s'), panes, deps({ s: 201 }))).toEqual({ tmux: 'cw-b-1', id: 'B' });
    expect(await findCallingPane(req('s'), panes, deps({ s: 100 }))).toEqual({ tmux: 'cw-a-1', id: 'A' });
  });
  it("can't tell, so it says nothing, for a program outside every pane, an unknown socket, or anything Apache relayed", async () => {
    expect(await findCallingPane(req('s'), panes, deps({ s: 999 }))).toBeNull();
    expect(await findCallingPane(req(null), panes, deps({}))).toBeNull();
    expect(await findCallingPane(req('s', { 'x-forwarded-for': '192.168.200.103' }), panes, deps({ s: 201 }))).toBeNull();
    expect(await findCallingPane(req('s', { 'x-forwarded-host': 'This server' }), panes, deps({ s: 201 }))).toBeNull();
  });
  it('a failure reading the system counts as not being able to tell', async () => {
    const boom = { panesToSearch: () => { throw new Error('no /proc'); } };
    expect(await callingPaneOf(boom as never, req('s'))).toBeNull();
  });
  it('finds a real program under a real process on a real connection', async () => {
    const server = net.createServer((c) => c.on('error', () => undefined));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    // A shell standing in for Claude, and the program it runs making the call, as Claude's tools do.
    const child = spawn('bash', ['-c', `node -e "require('net').connect(${port},'127.0.0.1');setTimeout(()=>{},4000)"; true`], { stdio: 'ignore' });
    try {
      const sock = await new Promise<net.Socket>((r) => server.once('connection', r));
      const real = { peerInode: (q: never) => peerInodeFromProc(q), childrenOf: (p: number) => childrenOfProc(p), holds: (p: number, i: string) => holdsSocket(p, i) };
      const incoming = { headers: {}, socket: { remoteAddress: sock.remoteAddress, remotePort: sock.remotePort, localPort: sock.localPort } } as never;
      const found = await findCallingPane(incoming, [{ tmux: 'cw-other-1', id: 'O', pid: async () => process.pid + 99999 }, { tmux: 'cw-real-1', id: 'R', pid: async () => child.pid }], real as never);
      expect(found).toEqual({ tmux: 'cw-real-1', id: 'R' });
    } finally { child.kill('SIGKILL'); server.close(); }
  });
});

describe('the helper record', () => {
  let t: TestCtx;
  let root: string;
  let proj: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhelp-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(proj);
    t = makeCtx([root]);
    let n = 0;
    Object.assign(t.ctx.tmux, { nextName: async () => `cw-shop-${++n}`, create: async () => undefined, kill: async () => undefined, tmux: async () => '', list: async () => [] });
  });
  afterEach(async () => { await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const s = () => t.ctx.sessions;
  const stop = (id: string, ts = Date.now()) => s().ingest({ ts, session_id: id, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: {} });

  it('a start with a starter is a helper; one without is the owner\'s', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    const b = await s().start({ project: proj });
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
    expect(s().get(b.sessionId)!.helper).toBeUndefined();
    expect(s().list().find((v) => v.id === a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
  });

  it('a restart of CodeWorks keeps the starter, the turn and the kept mark', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    const b = await s().start({ project: proj, starter: STARTER });
    s().keepHelper(b.sessionId, 'typed');
    const again = new Sessions(new EventStore(t.ctx.db), new KV(t.ctx.db), new Bus(), t.ctx.tmux, new SettingsStore(new KV(t.ctx.db)));
    expect(again.starterOf(a.sessionId)).toMatchObject({ by: 'cw-boss-1', byId: STARTER.id });
    expect(again.get(a.sessionId)).toBeUndefined(); // views are saved later: the record stands on its own
    expect(again.starterOf(b.sessionId)?.kept?.why).toBe('typed');
  });

  it('a Restart with Bypass and an account move keep it a helper, and neither makes it the owner\'s', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    s().hasSecondAccount = () => true;
    s().accountLogin = async () => ({ loggedIn: true, at: Date.now() });
    await s().restartWithBypass(a.tmux, () => false);
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
    const moved = s().get(a.sessionId)!.tmux!;
    await s().moveAccount(moved, () => false);
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
  });

  it('/clear carries it to the new conversation, which has reported nothing yet', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    stop(a.sessionId);
    const newId = '22222222-2222-4222-8222-222222222222';
    const now = Date.now();
    s().ingest({ ts: now, session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'session_end', summary: 'end', payload: { reason: 'clear' } });
    s().ingest({ ts: now + 10, session_id: newId, project: 'shop', agent: 'main', kind: 'session_start', summary: 'start', payload: { source: 'clear', cwd: proj } });
    expect(s().get(newId)!.helper).toEqual({ of: 'cw-boss-1' });
    expect(reportedBack(s().get(newId)!, s().starterOf(newId)!)).toBe(false);
    expect(s().starterOf(a.sessionId)).toBeUndefined();
  });

  it('the starter is found by its id, so its restart or /clear leaves its helpers pointing at it', async () => {
    const boss = await s().start({ project: proj });
    const a = await s().start({ project: proj, starter: { tmux: boss.tmux, id: boss.sessionId } });
    await s().restartWithBypass(boss.tmux, () => false);
    const now = s().get(boss.sessionId)!.tmux!;
    expect(now).not.toBe(boss.tmux);
    expect(s().get(a.sessionId)!.helper).toEqual({ of: now });
    const newId = '44444444-4444-4444-8444-444444444444';
    const at = Date.now();
    s().ingest({ ts: at, session_id: boss.sessionId, project: 'shop', agent: 'main', kind: 'session_end', summary: 'end', payload: { reason: 'clear' } });
    s().ingest({ ts: at + 10, session_id: newId, project: 'shop', agent: 'main', kind: 'session_start', summary: 'start', payload: { source: 'clear', cwd: proj } });
    expect(s().starterOf(a.sessionId)?.byId).toBe(newId);
    expect(s().get(a.sessionId)!.helper).toEqual({ of: now });
  });

  it('a lost Stop hook can\'t strand a helper: the agents list ending the turn counts too', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    const v = s().get(a.sessionId)!;
    expect(reportedBack(v, s().starterOf(a.sessionId)!)).toBe(false);
    v.turnEndedAt = Date.now() + 1; // what lib/state.ts sets when the list says a working session went idle
    expect(reportedBack(v, s().starterOf(a.sessionId)!)).toBe(true);
  });

  it('background work started in a turn stands until a Stop says what still runs, so a lost Stop hides nothing', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    const pre = (tool_name: string, tool_input: object) => s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'pre_tool_use', summary: 'x', payload: { tool_name, tool_input } });
    const bg = () => (s().get(a.sessionId) as SessionView & { background?: string[] }).background ?? [];
    pre('Bash', { command: 'ls' });
    expect(bg()).toEqual([]);
    pre('Bash', { command: 'npm run dev', run_in_background: true });
    pre('Monitor', {});
    expect(bg()).toHaveLength(1);
    expect(s().backgroundWork(a.sessionId)).toEqual([]); // it never stands in the way of a restart
    pre('Agent', { description: 'a job', run_in_background: true }); // subagents are tracked live
    expect(bg()).toHaveLength(1);
    s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: { background_tasks: [] } });
    expect(bg()).toEqual([]);
    pre('ScheduleWakeup', {});
    expect(bg()).toHaveLength(1);
    s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: {} });
    expect(bg()).toEqual([]);
  });

  it('Emergency off stops a helper mid-work, so it stays open as his', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    await s().restart(a.tmux, () => false, { force: true });
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('restarted');
  });

  it('finds the real calling pane through panesToSearch, on a real connection from a real child process', async () => {
    const server = net.createServer((c) => c.on('error', () => undefined));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    const a = await s().start({ project: proj });
    await s().start({ project: proj });
    const child = spawn('bash', ['-c', `node -e "require('net').connect(${port},'127.0.0.1');setTimeout(()=>{},4000)"; true`], { stdio: 'ignore' });
    vi.spyOn(s(), 'panePidOf').mockImplementation(async (v) => (v.id === a.sessionId ? child.pid : process.pid + 99999));
    try {
      const sock = await new Promise<net.Socket>((r) => server.once('connection', r));
      const incoming = { headers: {}, socket: { remoteAddress: sock.remoteAddress, remotePort: sock.remotePort, localPort: sock.localPort } } as never;
      expect(await callingPaneOf(s(), incoming)).toEqual({ tmux: a.tmux, id: a.sessionId });
      // An X-Forwarded-For counts only when Apache is on the other end (any program can add one): from this process's own connection it is ignored
      const forged = { headers: { 'x-forwarded-for': '192.168.200.103' }, socket: (incoming as { socket: object }).socket } as never;
      expect(await callingPaneOf(s(), forged)).toEqual({ tmux: a.tmux, id: a.sessionId });
      setViaApacheForTests(() => true);
      try { expect(await callingPaneOf(s(), forged)).toBeNull(); } finally { setViaApacheForTests(null); }
    } finally { vi.restoreAllMocks(); child.kill('SIGKILL'); server.close(); }
  });

  it('a resume never makes a session of the owner\'s a helper, whoever asks', async () => {
    const a = await s().start({ project: proj });
    await s().kill(a.tmux);
    await s().start({ project: proj, resume: a.sessionId, starter: STARTER });
    expect(s().get(a.sessionId)!.helper).toBeUndefined();
  });

  it('the owner reopening a closed helper makes it his; its starter reopening it does not, and it must finish a turn again', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    stop(a.sessionId);
    await s().closeHelper(a.tmux, 'Closed by CodeWorks');
    expect(s().get(a.sessionId)!.helper).toMatchObject({ of: 'cw-boss-1', was: a.tmux });
    await s().start({ project: proj, resume: a.sessionId, starter: STARTER });
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
    expect(reportedBack(s().get(a.sessionId)!, s().starterOf(a.sessionId)!)).toBe(false);
    await s().kill(s().get(a.sessionId)!.tmux!);
    await s().start({ project: proj, resume: a.sessionId });
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1', kept: true });
  });

  it('keeps at most 500 helpers, dropping the oldest', async () => {
    const big: Record<string, StarterRecord> = {};
    for (let i = 0; i < 500; i++) big[`id-${i}`] = rec({ at: i + 1, born: i + 1 });
    (s() as unknown as { starters: Record<string, StarterRecord> }).starters = big;
    await s().start({ project: proj, starter: STARTER });
    expect(s().starterOf('id-0')).toBeUndefined();
    expect(s().starterOf('id-1')).toBeDefined();
  });
});

describe('every way to start a session, and what makes a helper the owner\'s', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let proj: string;
  let closer: HelperCloser;
  let from: CallingPane | null = null;
  const prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhelr-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, 'docs', 'specs'), { recursive: true });
    const home = path.join(root, 'home'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Main\n\n## A standing rule\n\nText.\n');
    process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
    t = makeCtx([root]);
    let n = 0;
    Object.assign(t.ctx.tmux, {
      nextName: async () => `cw-shop-${++n}`, create: async () => undefined, kill: async () => undefined, tmux: async () => '', list: async () => [{ name: 'cw-shop-1' }],
      has: async () => true, screen: async () => IDLE, sendKeys: async () => undefined, paste: async () => undefined,
    });
    app = await buildApp(t.ctx, [interviewRoutes, newProjectRoutes, upNextRoutes, v2Routes, historyRoutes, askClaudeRoutes, modsRoutes]);
    closer = new HelperCloser(t.ctx);
    closer.start();
    setCallingPane(async () => from);
  });
  afterAll(async () => {
    setCallingPane(null); closer.close();
    await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
  });
  afterEach(() => { from = null; });
  const headers = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: headers() });
  const s = () => t.ctx.sessions;
  const helperAs = async (): Promise<{ tmux: string; sessionId: string }> => { from = STARTER; const r = await post('/api/sessions', { project: proj }); from = null; return r.json(); };

  it('POST /api/sessions from a Claude session records it; from anyone else it does not', async () => {
    const a = await helperAs();
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
    const b = (await post('/api/sessions', { project: proj })).json();
    expect(s().get(b.sessionId)!.helper).toBeUndefined();
  });

  it('Interview me, from a Claude session or from the owner', async () => {
    from = STARTER;
    const a = (await post('/api/interviews', { project: proj, idea: 'A parts screen' })).json();
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
    from = null;
    const b = (await post('/api/interviews', { project: proj, idea: 'Another screen' })).json();
    expect(s().get(b.sessionId)!.helper).toBeUndefined();
  });

  it('New project, from a Claude session or from the owner', async () => {
    from = STARTER;
    const a = (await post('/api/projects/new', { kind: 'plain', root, name: 'made-by-claude', session: { snapshot: false } })).json();
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
    from = null;
    const b = (await post('/api/projects/new', { kind: 'plain', root, name: 'made-by-sam', session: { snapshot: false } })).json();
    expect(s().get(b.sessionId)!.helper).toBeUndefined();
  });

  it('a sign-in session is always the owner\'s, even asked for from a Claude session', async () => {
    from = STARTER;
    const r = await post('/api/accounts/1/signin', {});
    expect(r.statusCode).toBe(200);
    expect(s().get(r.json().sessionId)!.helper).toBeUndefined();
  });

  it('typing makes it his; a Claude session typing does not', async () => {
    const a = await helperAs();
    from = STARTER;
    expect((await post(`/api/sessions/${a.tmux}/input`, { text: 'carry on', submit: true })).statusCode).toBe(200);
    expect((await post(`/api/sessions/${a.tmux}/keys`, { keys: ['Escape'] })).statusCode).toBe(200);
    expect(s().get(a.sessionId)!.helper?.kept).toBeUndefined();
    from = null;
    expect((await post(`/api/sessions/${a.tmux}/input`, { text: 'mine now', submit: true })).statusCode).toBe(200);
    expect(s().get(a.sessionId)!.helper?.kept).toBe(true);
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('typed');
  });

  it('keys in the Terminal window or an answer count; a draft or a ready-made message does not', async () => {
    const a = await helperAs();
    noteTyped(a.tmux, Date.now(), { auto: true });
    expect(s().get(a.sessionId)!.helper?.kept).toBeUndefined();
    await post(`/api/sessions/${a.tmux}/input`, { text: 'a ready-made job', submit: true, auto: true });
    expect(s().get(a.sessionId)!.helper?.kept).toBeUndefined();
    noteTyped(a.tmux);
    expect(s().get(a.sessionId)!.helper?.kept).toBe(true);
    const b = await helperAs();
    await post(`/api/sessions/${b.tmux}/keys`, { keys: ['Escape'] });
    expect(s().get(b.sessionId)!.helper?.kept).toBe(true);
  });

  it('answering a question in its card makes it his; a Claude session doing it does not', async () => {
    const a = await helperAs();
    from = STARTER;
    await post(`/api/sessions/${a.tmux}/ask`, { cancel: true, questions: [] });
    expect(s().get(a.sessionId)!.helper?.kept).toBeUndefined();
    from = null;
    await post(`/api/sessions/${a.tmux}/ask`, { cancel: true, questions: [] });
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('typed');
  });

  it('an Ask AI question from him makes it his', async () => {
    const a = await helperAs();
    expect((await post(`/api/sessions/${a.sessionId}/ask-claude`, { text: 'How far along is it?' })).statusCode).toBe(200);
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('typed');
  });

  it('Restart with Bypass and a move to the other account from him make it his, under its new pane', async () => {
    s().hasSecondAccount = () => true;
    s().accountLogin = async () => ({ loggedIn: true, at: Date.now() });
    from = STARTER;
    const a = (await post('/api/sessions', { project: proj, allowBypass: false })).json();
    const b = (await post('/api/sessions', { project: proj })).json();
    from = null;
    const r = await post(`/api/sessions/${a.tmux}/restart-bypass`, {});
    expect(r.statusCode).toBe(200);
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('restarted');
    expect((await post(`/api/sessions/${b.tmux}/move-account`, {})).statusCode).toBe(200);
    expect(s().starterOf(b.sessionId)?.kept?.why).toBe('restarted');
  });

  it('a helper restarting itself stays a helper though its connection goes with the restart', async () => {
    from = STARTER;
    const a = (await post('/api/sessions', { project: proj, allowBypass: false })).json();
    from = { tmux: a.tmux, id: a.sessionId };
    const real = s().restartWithBypass.bind(s());
    const r = vi.spyOn(s(), 'restartWithBypass').mockImplementation(async (...args) => { from = null; return await real(...args); });
    expect((await post(`/api/sessions/${a.tmux}/restart-bypass`, {})).statusCode).toBe(200);
    r.mockRestore();
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
  });

  it('the same restart from a Claude session leaves it a helper', async () => {
    from = STARTER;
    const a = (await post('/api/sessions', { project: proj, allowBypass: false })).json();
    expect((await post(`/api/sessions/${a.tmux}/restart-bypass`, {})).statusCode).toBe(200);
    expect(s().get(a.sessionId)!.helper).toEqual({ of: 'cw-boss-1' });
  });

  it('the Mods window\'s Restart from him makes it his', async () => {
    const a = await helperAs();
    const r = await post('/api/mods/restart', { tmux: a.tmux });
    expect(r.statusCode).toBe(200);
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('restarted');
  });

  it('naming it makes it his, unless a Claude session names it', async () => {
    const a = await helperAs();
    from = STARTER;
    await app.inject({ method: 'PUT', url: `/api/sessions/${a.sessionId}/name`, payload: { name: 'by claude' }, headers: headers() });
    expect(s().get(a.sessionId)!.helper?.kept).toBeUndefined();
    from = null;
    await app.inject({ method: 'PUT', url: `/api/sessions/${a.sessionId}/name`, payload: { name: 'by owner' }, headers: headers() });
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('named');
  });

  it('a job he lines up makes it his', async () => {
    const a = await helperAs();
    const r = await post(`/api/sessions/${a.sessionId}/up-next`, { text: 'then do this' });
    expect(r.statusCode).toBe(200);
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('job');
  });

  it('the Home list says so for a past helper too', async () => {
    const a = await helperAs();
    putTranscript(t, '-srv-shop', a.sessionId, userLine('Do the job'));
    await s().closeHelper(a.tmux, 'Closed by CodeWorks');
    const r = await app.inject({ method: 'GET', url: '/api/history?limit=50', headers: headers() });
    const row = (r.json() as { sessions: Array<{ id: string; helper?: { of: string; closedAt?: number; was?: string } }> }).sessions.find((x) => x.id === a.sessionId);
    expect(row?.helper).toMatchObject({ of: 'cw-boss-1', was: a.tmux });
  });
});

describe('HelperCloser', () => {
  let t: TestCtx;
  let root: string;
  let proj: string;
  let clients: string;
  let screen: string;
  let killed: string[];
  let closer: HelperCloser;
  let clock: number;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhelc-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, '.codeworks'), { recursive: true });
    t = makeCtx([root]);
    let n = 0;
    clients = ''; screen = IDLE; killed = [];
    Object.assign(t.ctx.tmux, {
      nextName: async () => `cw-shop-${++n}`, create: async () => undefined, kill: async (name: string) => { killed.push(name); },
      tmux: async (a: string[]) => (a[0] === 'list-clients' ? clients : ''), list: async () => [], screen: async () => screen,
    });
    vi.spyOn(t.ctx.sessions, 'panePidOf').mockResolvedValue(process.pid);
    closer = new HelperCloser(t.ctx);
    clock = Date.now() + 3_600_000;
    closer.now = () => clock;
  });
  afterEach(async () => { vi.restoreAllMocks(); closer.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const s = () => t.ctx.sessions;
  /** A helper that has done a turn, with its clock an hour behind the closer's. */
  const finished = async (extra: { name?: string; project?: string } = {}) => {
    const a = await s().start({ project: extra.project ?? proj, starter: STARTER, ...(extra.name ? { name: extra.name } : {}) });
    s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: { background_tasks: [] } });
    return { ...a, v: s().get(a.sessionId)! };
  };

  it('closes a finished helper, says so on it and on its timeline, and leaves it to be resumed', async () => {
    const a = await finished();
    expect(await closer.check()).toEqual([a.tmux]);
    expect(killed).toEqual([a.tmux]);
    const v = s().get(a.sessionId)!;
    expect(v.status).toBe('done');
    expect(v.tmux).toBeUndefined();
    expect(v.activity).toMatch(/^Closed by CodeWorks: this helper had finished and sat idle for 10 min/);
    expect(v.helper).toMatchObject({ of: 'cw-boss-1', was: a.tmux });
    expect(v.helper?.closedAt).toBeGreaterThan(0);
    const events = t.ctx.events.query({ kind: 'cw_helper_closed' });
    expect(events[0]).toMatchObject({ session_id: a.sessionId, payload: { tmux: a.tmux, by: 'cw-boss-1' } });
  });

  it('never touches a session of the owner\'s, however idle', async () => {
    const a = await s().start({ project: proj });
    s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: {} });
    expect(await closer.check()).toEqual([]);
    expect(killed).toEqual([]);
  });

  it('leaves a session started outside CodeWorks alone', async () => {
    s().ingest({ ts: Date.now(), session_id: '33333333-3333-4333-8333-333333333333', project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: {} });
    expect(await closer.check()).toEqual([]);
  });

  it('waits out the idle time, and a helper with no finished turn never counts as done', async () => {
    const a = await finished();
    clock = Date.now() + 590_000;
    expect(await closer.check()).toEqual([]);
    clock = Date.now() + 601_000;
    expect(await closer.check()).toEqual([a.tmux]);
    await s().start({ project: proj, starter: STARTER });
    clock += 86_400_000;
    expect(await closer.check()).toEqual([]);
  });

  it('never ends one that works, or asks, or has work running', async () => {
    const a = await finished();
    const v = s().get(a.sessionId)! as SessionView & { background?: string[] };
    v.status = 'working';
    expect(await closer.check()).toEqual([]);
    v.status = 'needs_input';
    expect(await closer.check()).toEqual([]);
    v.status = 'idle'; v.background = ['shell: npm run dev'];
    expect(await closer.check()).toEqual([]);
    v.background = [];
    v.subagents = [{ id: 's', type: 't', description: '', startedAt: 0, activity: '' }];
    expect(await closer.check()).toEqual([]);
    v.subagents = [];
    expect(killed).toEqual([]);
    expect(await closer.check()).toEqual([a.tmux]);
  });

  it('believes the screen over its hooks', async () => {
    const a = await finished();
    for (const hold of [WORKING, DIALOG, UNSENT, 'nothing like Claude']) {
      screen = hold;
      expect(await closer.check()).toEqual([]);
    }
    screen = IDLE;
    expect(await closer.check()).toEqual([a.tmux]);
  });

  it('never ends one with an open Waiting On You item', async () => {
    const a = await finished();
    const open = vi.spyOn(waitingOnYou(t.ctx), 'openFor').mockReturnValue(1);
    expect(await closer.check()).toEqual([]);
    open.mockReturnValue(0);
    expect(await closer.check()).toEqual([a.tmux]);
  });

  it('Waiting On You counts the tasks it added and its own steps naming the owner', async () => {
    const a = await finished();
    expect(waitingOnYou(t.ctx).openFor(s().get(a.sessionId)!)).toBe(0);
    waitingOnYou(t.ctx).add(a.sessionId, { title: 'Sign in somewhere', details: 'Because.' });
    expect(waitingOnYou(t.ctx).openFor(s().get(a.sessionId)!)).toBe(1);
    expect(await closer.check()).toEqual([]);
    const b = await finished();
    fs.writeFileSync(s().get(b.sessionId)!.taskFile!, '- [ ] Buy the domain\n  - Who: the owner\n');
    expect(waitingOnYou(t.ctx).openFor(s().get(b.sessionId)!)).toBe(1);
    expect(await closer.check()).toEqual([]);
    expect(killed).toEqual([]);
  });

  it('never ends one with an open Ask AI question, a console job or a job lined up', async () => {
    const a = await finished();
    const v = s().get(a.sessionId)!;
    const file = askFileFor(v.taskFile)!;
    const ask = vi.spyOn(askClaude(t.ctx), 'read').mockReturnValue({ questions: [{ status: 'open' }] } as never);
    expect(await closer.check()).toEqual([]);
    expect(file).toBeTruthy();
    ask.mockReturnValue({ questions: [{ status: 'accepted' }] } as never);
    const job = vi.spyOn(consoleJobs(t.ctx), 'activeFor').mockReturnValue(true);
    expect(await closer.check()).toEqual([]);
    job.mockReturnValue(false);
    const queue = vi.spyOn(upNext(t.ctx), 'read').mockReturnValue({ jobs: [{ id: 'j', status: 'waiting' }] } as never);
    expect(await closer.check()).toEqual([]);
    queue.mockReturnValue({ jobs: [] } as never);
    expect(await closer.check()).toEqual([a.tmux]);
  });

  it('a list it cannot read keeps the helper open', async () => {
    await finished();
    vi.spyOn(waitingOnYou(t.ctx), 'openFor').mockImplementation(() => { throw new Error('no file'); });
    expect(await closer.check()).toEqual([]);
  });

  it('never ends one the owner typed in or that became his', async () => {
    const a = await finished();
    s().keepHelper(a.tmux, 'typed');
    expect(await closer.check()).toEqual([]);
    expect(s().get(a.sessionId)!.helper?.kept).toBe(true);
  });

  it('a real terminal attached makes it his for good; a Terminal window only holds it while it is open', async () => {
    const a = await finished();
    clients = '1\n';
    expect(await closer.check()).toEqual([]);
    expect(s().get(a.sessionId)!.helper?.kept).toBeUndefined();
    clients = '1\n0\n';
    expect(await closer.check()).toEqual([]);
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('attached');
    clients = '';
    expect(await closer.check()).toEqual([]);
  });

  it('a real terminal that came and went during the idle time still counts', async () => {
    const a = await s().start({ project: proj, starter: STARTER });
    clients = '0\n';
    await closer.check(); // not finished yet, and not idle
    expect(s().starterOf(a.sessionId)?.kept?.why).toBe('attached');
  });

  it("a Terminal window closing lets a finished helper go", async () => {
    const a = await finished();
    clients = '1\n';
    expect(await closer.check()).toEqual([]);
    clients = '';
    expect(await closer.check()).toEqual([a.tmux]);
  });

  it.skipIf(IN_CLEAN_SOURCE)("never ends the assistant's desks: by name, by folder or by how the process was launched", async () => {
    const byName = await finished({ name: `${profile().automaticSessionPrefix}desk-a` });
    expect(await closer.check()).toEqual([]);
    await s().kill(byName.tmux);
    const a = await finished();
    const v = s().get(a.sessionId)!;
    const cwd = v.cwd;
    v.cwd = path.join(profile().automaticFolders[0] ?? '/nowhere', 'desk-a'); // a desk's folder (the profile's)
    expect(await closer.check()).toEqual([]);
    v.cwd = cwd;
    const fakeClaude = spawn('bash', ['-c', 'exec -a claude node -e "setTimeout(()=>{},8000)" -- -n ' + profile().automaticSessionPrefix + 'desk-b'], { stdio: 'ignore' });
    vi.spyOn(s(), 'panePidOf').mockResolvedValue(fakeClaude.pid);
    await new Promise((r) => setTimeout(r, 150));
    try { expect(await closer.check()).toEqual([]); } finally { fakeClaude.kill('SIGKILL'); }
    expect(killed).toEqual([byName.tmux]);
  });

  it('leaves a helper on another box alone', async () => {
    const a = await finished();
    (s().get(a.sessionId) as SessionView).host = 'lamp2';
    expect(await closer.check()).toEqual([]);
  });

  it('/clear keeps the hold of a task the helper added before it', async () => {
    const a = await finished();
    waitingOnYou(t.ctx).add(a.sessionId, { title: 'Sign in somewhere', details: 'Because.' });
    const newId = '66666666-6666-4666-8666-666666666666';
    const at = Date.now();
    s().ingest({ ts: at, session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'session_end', summary: 'end', payload: { reason: 'clear' } });
    s().ingest({ ts: at + 10, session_id: newId, project: 'shop', agent: 'main', kind: 'session_start', summary: 'start', payload: { source: 'clear', cwd: proj } });
    s().ingest({ ts: at + 20, session_id: newId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: { background_tasks: [] } });
    expect(await closer.check()).toEqual([]);
    expect(killed).toEqual([]);
  });

  it('a /clear followed by a restart still keeps the hold of its task', async () => {
    const a = await finished();
    waitingOnYou(t.ctx).add(a.sessionId, { title: 'Sign in somewhere', details: 'Because.' });
    const newId = '77777777-7777-4777-8777-777777777777';
    const at = Date.now();
    s().ingest({ ts: at, session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'session_end', summary: 'end', payload: { reason: 'clear' } });
    s().ingest({ ts: at + 10, session_id: newId, project: 'shop', agent: 'main', kind: 'session_start', summary: 'start', payload: { source: 'clear', cwd: proj } });
    await s().restart(a.tmux, () => false);
    s().ingest({ ts: at + 20, session_id: newId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: { background_tasks: [] } });
    const v = s().get(newId)!;
    expect(v.tmux).not.toBe(a.tmux);
    const rec = s().starterOf(newId)!;
    expect(rec.pastIds).toEqual([a.sessionId]);
    expect(waitingOnYou(t.ctx).openFor(v, rec.born, [v.id, ...rec.pastIds!])).toBe(1);
    expect(await closer.check()).toEqual([]);
  });

  it("a task under its pane's name from before this helper was opened isn't its own (tmux names are used again)", async () => {
    const a = await finished();
    const v = s().get(a.sessionId)!;
    waitingOnYou(t.ctx).add(a.sessionId, { title: 'From an older session in this pane', details: 'Because.' });
    const won = waitingOnYou(t.ctx);
    const project = won.projectOf(v)!;
    const data = won.read(project.path);
    data.tasks[0].addedBy.sessionId = '55555555-5555-4555-8555-555555555555';
    const read = vi.spyOn(won, 'read').mockReturnValue(data);
    expect(won.openFor(v, data.tasks[0].addedAt + 1)).toBe(0);
    expect(won.openFor(v, data.tasks[0].addedAt)).toBe(1);
    read.mockRestore();
  });

  it('a console job really holds it, until it ends', async () => {
    const a = await finished();
    const v = s().get(a.sessionId)!;
    const jobs = consoleJobs(t.ctx);
    t.ctx.kv.set('consoleSites', testSites());
    expect(jobs.activeFor(v)).toBe(false);
    jobs.request(a.sessionId, { title: 'Turn on an API', steps: ['Open the page'], site: 'Google Cloud Console' });
    expect(jobs.activeFor(v)).toBe(true);
    expect(await closer.check()).toEqual([]);
  });

  it('runs the same on the clean edition: nothing of a desk, and a finished helper closes', async () => {
    const back = setEditionForTests('clean');
    try {
      const a = await finished();
      expect(await closer.check()).toEqual([a.tmux]);
    } finally { back(); }
  });

  it('a helper of its own that became his, or never got a job, doesn\'t hold it open', async () => {
    const a = await finished();
    const kept = await s().start({ project: proj, starter: { tmux: a.tmux, id: a.sessionId } });
    await s().start({ project: proj, starter: { tmux: a.tmux, id: a.sessionId } });
    s().keepHelper(kept.sessionId, 'typed');
    expect(await closer.check()).toEqual([a.tmux]);
  });

  it('a helper with a helper of its own waits for it', async () => {
    const a = await finished();
    const b = await s().start({ project: proj, starter: { tmux: a.tmux, id: a.sessionId } });
    s().ingest({ ts: Date.now(), session_id: b.sessionId, project: 'shop', agent: 'main', kind: 'prompt', summary: 'prompt', payload: {} });
    expect(s().get(b.sessionId)!.status).toBe('working');
    expect(await closer.check()).toEqual([]);
    s().ingest({ ts: Date.now(), session_id: b.sessionId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: {} });
    const first = await closer.check();
    expect(first).toEqual([b.tmux]);
    expect(await closer.check()).toEqual([a.tmux]);
  });

  it('a failed closing leaves it open for the next look', async () => {
    const a = await finished();
    Object.assign(t.ctx.tmux, { kill: async () => { throw new Error('tmux said no'); } });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await closer.check()).toEqual([]);
    expect(s().get(a.sessionId)!.status).toBe('idle');
    quiet.mockRestore();
  });

  it('counts its checks on the session as it is at the last moment', async () => {
    const a = await finished();
    Object.assign(t.ctx.tmux, { screen: async () => { noteTyped(a.tmux); s().keepHelper(a.tmux, 'typed'); return IDLE; } });
    expect(await closer.check()).toEqual([]);
    expect(killed).toEqual([]);
  });
});

describe('closing a helper raises no alert', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhelh-')));
    fs.mkdirSync(path.join(root, 'shop'));
    t = makeCtx([root]);
    let n = 0;
    Object.assign(t.ctx.tmux, { nextName: async () => `cw-shop-${++n}`, create: async () => undefined, kill: async () => undefined, tmux: async () => '', list: async () => [] });
    app = await buildApp(t.ctx, []);
  });
  afterEach(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const refused = () => { const r = hearing(t.ctx).current().refused; return r.hooks + r.bridge; };
  const hook = (id: string, key: string, name = 'SessionEnd') => app.inject({ method: 'POST', url: '/api/hooks', remoteAddress: '127.0.0.1', payload: { hook_event_name: name, session_id: id, cwd: path.join(root, 'shop') }, headers: { authorization: `Bearer ${key}` } });

  it("a helper's own key, dead a moment ago, isn't a refused call", async () => {
    const a = await t.ctx.sessions.start({ project: path.join(root, 'shop'), starter: STARTER });
    const key = /Bearer (\S+)/.exec(fs.readFileSync(t.ctx.sessions.keys.fileOf(a.tmux)!, 'utf8'))![1];
    await t.ctx.sessions.closeHelper(a.tmux, 'Closed by CodeWorks');
    expect((await hook(a.sessionId, key)).statusCode).toBe(200);
    expect(refused()).toBe(0);
    expect(t.ctx.health.lastError).toBeNull();
  });

  it("the shared key of a session from before session keys, closed a moment ago, isn't one either", async () => {
    const a = await t.ctx.sessions.start({ project: path.join(root, 'shop') });
    await t.ctx.sessions.kill(a.tmux);
    expect((await hook(a.sessionId, HOOK_TOKEN)).statusCode).toBe(200);
    expect(refused()).toBe(0);
    expect(t.ctx.health.lastError).toBeNull();
  });

  it('the shared key naming a CodeWorks session no pane runs, with no closing behind it, is still refused and counted', async () => {
    const a = await t.ctx.sessions.start({ project: path.join(root, 'shop') });
    await t.ctx.sessions.kill(a.tmux);
    (t.ctx.sessions as unknown as { closedAt: Map<string, number> }).closedAt.clear();
    await hook(a.sessionId, HOOK_TOKEN);
    expect(refused()).toBe(1);
  });
});
