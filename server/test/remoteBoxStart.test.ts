import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { WebSocket } from 'ws';
import { buildApp } from '../src/app.js';
import type { Health } from '../src/ctx.js';
import type { NewCwEvent } from '../src/lib/events.js';
import boxProjectRoutes from '../src/routes/boxProjects.js';
import v2Routes from '../src/routes/v2.js';
import type { Box } from '../src/services/remote/boxes.js';
import { LAUNCH_WITH_PROMPT, SAVE_PROMPT_SCRIPT, checkBoxFolder, listBoxProjects } from '../src/services/remote/boxStart.js';
import { FIND_SCRIPT } from '../src/services/remote/logs.js';
import { notOnBoxesMessage } from '../src/services/remote/sessionBox.js';
import { HostUnreachable, RemoteCommandError } from '../src/services/remote/ssh.js';
import { RemoteTmux, type BoxTmuxes } from '../src/services/remote/tmux.js';
import { androidDevices } from '../src/services/android/devices.js';
import { mirrorHub } from '../src/services/android/mirror.js';
import { runningTmux } from '../src/services/sessionTmux.js';
import { skipSnapshotNote, Sessions, type SessionsRemote } from '../src/services/sessions.js';
import { coordinatorAgents, coordinatorNote } from '../src/services/coordinator.js';
import type { Tmux } from '../src/services/tmux.js';
import { attachWebSockets, TERM_ON_BOX } from '../src/ws.js';
import { keepClaudeArgvForFakeBox } from './fakeBoxArgv.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { boxName } from '../src/lib/owner.js';

// Starting a session on another box and sending to it (step 8 and the rest of step 3). The
// box is a stand-in (FakeBox): it answers the few fixed commands CodeWorks runs there from a pretend file tree, and acts
// as the box's tmux. Nothing here reaches a machine, starts tmux or touches this server's own tmux.

const ROOT = '/srv/www';
const BOX: Box = { id: 'lamp2', label: 'Lamp 2', address: '192.168.200.102', user: 'cwbox', sshPort: 22, projectRoots: [ROOT, '/home/cwbox/projects'], hasSnap: false };
const RULE = '─'.repeat(40);
const screenWith = (input: string, above = 'Claude: done.') => [above, '', RULE, `❯ ${input}`, RULE, '  ⏵⏵ accept edits on (shift+tab to cycle)'].join('\n');
const QUESTION = ['Bash command', '', '  rm -rf build', '', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel'].join('\n');

/** A stand-in box: its folders, its saved conversations, its tmux sessions and screen, and every command it was sent. */
class FakeBox {
  runs: Array<{ argv: string[]; input?: string }> = [];
  /** 'down': nothing answers (HostUnreachable). */
  state: 'up' | 'down' = 'up';
  connected = true;
  connects = 0;
  /** What exists on the box: path → kind. */
  tree: Record<string, 'dir' | 'file'> = {
    '/srv': 'dir', [ROOT]: 'dir', [`${ROOT}/blog`]: 'dir', [`${ROOT}/blog/src`]: 'dir', [`${ROOT}/notes.txt`]: 'file', [`${ROOT}/blog/README.md`]: 'file',
    [`${ROOT}/.hidden`]: 'dir', [`${ROOT}/node_modules`]: 'dir', [`${ROOT}/blog/.ssh`]: 'dir', [`${ROOT}/blog/.git`]: 'dir', '/etc': 'dir', '/home/cwbox': 'dir',
  };
  /** Links on the box: path → where it leads. */
  links: Record<string, string> = { [`${ROOT}/escape`]: '/etc', '/srv/link-to-blog': `${ROOT}/blog` };
  /** Conversation ids whose log is on the box. */
  logs = new Set<string>();
  /** tmux sessions running on the box. */
  sessions = new Set<string>();
  screen = screenWith('');
  /** What `find` prints, and the exit code it ends with. */
  find = { out: '', exit: 0 };
  tmuxCalls: string[][] = [];
  saved: string[] = [];

  resolve(p: string): string {
    for (const [from, to] of Object.entries(this.links)) if (p === from || p.startsWith(from + '/')) return path.posix.normalize(to + p.slice(from.length));
    return path.posix.normalize(p);
  }

  async run(argv: string[], o: { input?: string; timeoutMs?: number } = {}): Promise<string> {
    this.runs.push({ argv: [...argv], ...(o.input !== undefined ? { input: o.input } : {}) });
    if (this.state === 'down') throw new HostUnreachable('lamp2', 'timed out');
    const [cmd, ...a] = argv;
    if (cmd === 'realpath') {
      const missingOk = a[0] === '-m';
      const out: string[] = [];
      for (const p of a.slice(a.indexOf('--') + 1)) {
        const r = this.resolve(p);
        if (!missingOk && !(r in this.tree)) throw new RemoteCommandError('lamp2', 1, `realpath: ${p}: No such file or directory\n`);
        out.push(`${r}\0`);
      }
      return out.join('');
    }
    if (cmd === 'test') {
      if (a[0] === '-d' && this.tree[a[1]!] === 'dir') return '';
      throw new RemoteCommandError('lamp2', 1, '');
    }
    if (cmd === 'find') {
      if (this.find.exit) throw new RemoteCommandError('lamp2', this.find.exit, 'find: /home/cwbox/projects: No such file or directory\n', this.find.out);
      return this.find.out;
    }
    if (cmd === 'rm') return '';
    if (cmd === 'sh' && a[1] === FIND_SCRIPT) return this.logs.has(a[3]!) ? '-srv-www-blog\n' : '';
    if (cmd === 'sh' && a[1] === SAVE_PROMPT_SCRIPT) { this.saved.push(o.input ?? ''); return '/home/cwbox/.codeworks/start-prompt.Ab3dEf9h'; }
    if (cmd === 'tmux') {
      const t = a.slice(2); // after -L codeworks
      this.tmuxCalls.push(t);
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
  async ensureConnected() {
    this.connects++;
    if (this.state === 'down') throw new HostUnreachable('lamp2', 'timed out');
    this.connected = true;
  }
  /** The argv of the one new-session sent to the box (the command after "--"). */
  created(): { name: string; cwd: string; command: string[]; env: string[] } {
    const c = this.tmuxCalls.filter((x) => x[0] === 'new-session');
    expect(c).toHaveLength(1);
    const t = c[0]!;
    const env: string[] = [];
    for (let i = 0; i < t.indexOf('--'); i++) if (t[i] === '-e') env.push(t[i + 1]!);
    return { name: t[t.indexOf('-s') + 1]!, cwd: t[t.indexOf('-c') + 1]!, command: t.slice(t.indexOf('--') + 1), env };
  }
  /** Every argument and stdin text ever sent to the box, joined. */
  everything(): string { return this.runs.map((r) => `${r.argv.join(' ')}\n${r.input ?? ''}`).join('\n'); }
}

/** This server's own tmux, as a stand-in that fails any call: nothing for a box session may reach it. */
function localTmux() {
  const calls: string[] = [];
  const no = (what: string) => async () => { calls.push(what); throw new Error(`This server tmux was asked to ${what}`); };
  const t = { calls, list: async () => [], has: no('has'), nextName: no('nextName'), create: no('create'), kill: no('kill'), sendKeys: no('sendKeys'), paste: no('paste'), screen: no('screen'), capture: no('capture'), tmux: no('tmux') };
  return t;
}

interface Setup { s: Sessions; box: FakeBox; local: ReturnType<typeof localTmux>; saved: NewCwEvent[]; prepared: Set<string>; hostAtLaunch: Array<string | undefined> }

function setup(o: { settings?: Record<string, unknown>; remote?: Partial<SessionsRemote> } = {}): Setup {
  const box = new FakeBox();
  const local = localTmux();
  const prepared = new Set(['lamp2']);
  const store = new Map<string, unknown>();
  const kv = { get: (k: string, d: unknown) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k: string, v: unknown) => { store.set(k, structuredClone(v)); } };
  const saved: NewCwEvent[] = [];
  const hostAtLaunch: Array<string | undefined> = [];
  const ref: { s?: Sessions } = {};
  const events = {
    add: (e: NewCwEvent) => {
      saved.push(e);
      // The launch event is the first thing that looks the session up: it must already be on its box.
      if (e.kind === 'cw_session_launch') hostAtLaunch.push(ref.s!.hostOf((e.payload as { tmux: string }).tmux));
      return { ...e, id: saved.length };
    },
  };
  const bus = { emitEvent() {}, emit() {}, broadcast() {} };
  const health: Health = { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null };
  const rt = new RemoteTmux(box);
  const boxes: BoxTmuxes = { ids: () => ['lamp2'], listed: () => ['lamp2'], tmux: (id) => (id === 'lamp2' ? rt : undefined) };
  const settings = { allowBypass: false, projectRoots: [], boxes: [BOX, { ...BOX, id: 'lamp3', label: 'Lamp 3' }], ...o.settings };
  const s = new Sessions(events as never, kv as never, bus as never, local as never, { get: () => settings } as never, '/nonexistent-state', {
    boxes, health, ssh: (id) => (id === 'lamp2' ? box : undefined), prepared: (b) => prepared.has(b.id), ...o.remote,
  });
  ref.s = s;
  s.trustWatch = { everyMs: 5, forMs: 0 };
  s.nextNameBoxMs = 500;
  return { s, box, local, saved, prepared, hostAtLaunch };
}

const refusal = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return { status: (e as { statusCode?: number }).statusCode, message: (e as Error).message }; }
  throw new Error('expected a refusal');
};

describe('starting a session on a box: refusals', () => {
  it('a box that is not on the list, not prepared, or not reachable: refused, and nothing is created anywhere', async () => {
    const { s, box, local, prepared } = setup();
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'nobox' }))).toMatchObject({ status: 404, message: expect.stringContaining('There is no box "nobox"') });
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'Bad Id;' }))).toMatchObject({ status: 400 });
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'local' }))).toMatchObject({ status: 400 });
    prepared.delete('lamp2');
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2' }))).toMatchObject({ status: 409, message: expect.stringContaining('Prepare box') });
    prepared.add('lamp2');
    // lamp3 is listed and prepared but CodeWorks holds no connection to it.
    prepared.add('lamp3');
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp3' }))).toMatchObject({ status: 503, message: expect.stringContaining("can't be reached") });
    box.connected = false;
    box.state = 'down';
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2' }))).toMatchObject({ status: 503, message: expect.stringContaining('timed out') });
    expect(box.connects).toBe(1); // it was asked to connect once, as the box manager would
    expect(box.tmuxCalls).toEqual([]);
    expect(local.calls).toEqual([]);
  });

  it('with Other boxes switched off no session starts on a box, prepared and connected or not, and nothing is created', async () => {
    let on = false;
    const { s, box, local } = setup({ remote: { enabled: () => on } });
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2' }))).toMatchObject({ status: 404, message: expect.stringContaining('Other boxes is turned off') });
    expect(box.tmuxCalls).toEqual([]);
    expect(local.calls).toEqual([]);
    on = true;
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'nobox' }))).toMatchObject({ status: 404, message: expect.stringContaining('There is no box') });
  });

  it('a box that is down at first but connects when asked: the start goes ahead', async () => {
    const { s, box } = setup();
    box.connected = false;
    const r = await s.start({ project: `${ROOT}/blog`, box: 'lamp2' });
    expect(box.connects).toBe(1);
    expect(r.tmux).toBe('cw-lamp2-blog-1');
  });

  it.each([
    ['a folder that is not there', `${ROOT}/gone`, 404, "doesn't exist on Lamp 2"],
    ['a project folder itself', ROOT, 400, "isn't inside a project"],
    ['a folder outside every project folder', '/etc', 400, "isn't inside a project"],
    ['a link that leads out of the project folders', `${ROOT}/escape`, 400, "isn't inside a project"],
    ['a hidden folder in a project folder', `${ROOT}/.hidden`, 400, "isn't inside a project"],
    ['a dependency folder in a project folder', `${ROOT}/node_modules`, 400, "isn't inside a project"],
    ['a folder holding keys', `${ROOT}/blog/.ssh`, 400, 'credentials'],
    ["git's internals", `${ROOT}/blog/.git`, 400, 'credentials'],
    ['a file', `${ROOT}/blog/README.md`, 400, 'a file, not a folder'],
    ['a relative path', 'blog', 400, 'full path'],
    ['a path with a new line', `${ROOT}/blog\nrm -rf /`, 400, 'control character'],
  ])('%s is refused, checked on the box', async (_what, dir, status, words) => {
    const { s, box, local } = setup();
    expect(await refusal(s.start({ project: dir, box: 'lamp2' }))).toMatchObject({ status, message: expect.stringContaining(words) });
    expect(box.tmuxCalls.filter((c) => c[0] === 'new-session')).toEqual([]);
    expect(local.calls).toEqual([]);
  });

  it('interviews and folder sessions are refused on a box for now; a folder session request starts nothing', async () => {
    const { s, box } = setup();
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2', interview: { idea: 'a blog' } }))).toMatchObject({ status: 400, message: expect.stringContaining('Interviews') });
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2', allowFolder: true, stateDir: '/tmp/x/12345678' }))).toMatchObject({ status: 400, message: expect.stringContaining('folder sessions') });
    expect(box.tmuxCalls).toEqual([]);
  });

  it('during an exam a box start (new, resumed, in Bypass) is refused before anything reaches the box; after it, as usual', async () => {
    // The study launch (its guard, settings file and --restricted) is made on this server only: a box session would start
    // with every tool and Bypass while New session says sessions are read-only (exam mode).
    const { s, box, local } = setup({ settings: { allowBypass: true } });
    const until = new Date(2026, 10, 12, 11, 30).getTime();
    let exam = true;
    const asked: Array<{ cwd: string; kind: string }> = [];
    s.studyFor = (i) => { asked.push({ cwd: i.cwd, kind: i.kind }); return exam ? { tools: ['Read'], disallowed: [], hooks: {}, note: 'n', shellGuard: () => '', until } : null; };
    for (const start of [
      { project: `${ROOT}/blog`, box: 'lamp2', permissionMode: 'bypassPermissions' },
      { project: `${ROOT}/blog`, box: 'lamp2', resume: '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee9' },
    ]) {
      expect(await refusal(s.start(start))).toMatchObject({ status: 409, message: expect.stringMatching(/^An exam is on until 11:30, .*can't start on another box yet.*Nothing was started\.$/) });
    }
    expect(asked).toEqual([{ cwd: `${ROOT}/blog`, kind: 'project' }, { cwd: `${ROOT}/blog`, kind: 'project' }]);
    expect(box.runs).toEqual([]);
    expect(box.connects).toBe(0);
    expect(local.calls).toEqual([]);
    exam = false;
    expect((await s.start({ project: `${ROOT}/blog`, box: 'lamp2' })).tmux).toBe('cw-lamp2-blog-1');
  });

  it('during an exam whose study start could not be made, a box start is refused too (fail closed), before the box', async () => {
    const { s, box, local } = setup();
    s.studyFor = () => { throw new Error('an exam is on until 11:30, but its read-only study start could not be made: boom'); };
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2' }))).toMatchObject({ status: 503, message: expect.stringMatching(/^Exam mode: an exam is on until 11:30, .*Nothing was started\.$/) });
    expect(box.runs).toEqual([]);
    expect(box.connects).toBe(0);
    expect(local.calls).toEqual([]);
  });

  it('a link to a project folder on the box counts as that project (the real path is what is checked)', async () => {
    const { box } = setup();
    expect(await checkBoxFolder(box, BOX, '/srv/link-to-blog')).toEqual({ cwd: `${ROOT}/blog`, project: { name: 'blog', path: `${ROOT}/blog` } });
    expect(await checkBoxFolder(box, BOX, `${ROOT}/blog/src`)).toEqual({ cwd: `${ROOT}/blog/src`, project: { name: 'blog', path: `${ROOT}/blog` } });
  });
});

describe('starting a session on a box: what runs there', () => {
  // The fake box records the argv it is sent; these tests read claude's own words there, not the test stand-in.
  let undoArgv: () => void = () => {};
  beforeEach(() => { undoArgv = keepClaudeArgvForFakeBox(); });
  afterEach(() => { undoArgv(); });

  it('creates it in the box tmux, as a project session named after the box, with the box argv', async () => {
    const { s, box, local } = setup();
    const r = await s.start({ project: `${ROOT}/blog/src`, box: 'lamp2', model: 'sonnet', permissionMode: 'acceptEdits', effort: 'high', name: 'Blog\nwork' });
    expect(r.tmux).toBe('cw-lamp2-blog-1');
    const c = box.created();
    expect(c.name).toBe('cw-lamp2-blog-1');
    expect(c.cwd).toBe(`${ROOT}/blog/src`);
    expect(c.env).toEqual(['CODEWORKS_TMUX=cw-lamp2-blog-1', 'COLORTERM=truecolor']);
    // No key of its own: nothing on a box can reach CodeWorks.
    expect(s.keys.has('cw-lamp2-blog-1')).toBe(false);
    const argv = c.command;
    expect(argv[0]).toBe('claude');
    expect(argv).toEqual(expect.arrayContaining(['--session-id', r.sessionId, '--model', 'sonnet', '--permission-mode', 'acceptEdits', '--effort', 'high']));
    expect(argv[argv.indexOf('--name') + 1]).toBe('Blog work'); // one line on the box's command line
    // The bridge mod can't reach CodeWorks from a box; Remote Control only when asked; no extra folders.
    expect(argv).not.toContain('--plugin-dir');
    expect(argv).not.toContain('--remote-control');
    expect(argv).not.toContain('--add-dir');
    expect(argv).not.toContain('--settings');
    const sys = argv[argv.indexOf('--append-system-prompt') + 1]!;
    expect(sys).toContain(`${ROOT}/blog/src/.codeworks/task-${r.sessionId.slice(0, 8)}.md`);
    // This box has no snap: its rules ask for no snapshot, so nothing is said about one (the note speaks of this server).
    if (skipSnapshotNote()) expect(sys).not.toContain(skipSnapshotNote()); // the clean edition has no such note
    expect(sys).not.toMatch(/snap/i);
    expect(argv).not.toContain('--');
    const v = s.get(r.sessionId)!;
    expect(v).toMatchObject({ host: 'lamp2', tmux: 'cw-lamp2-blog-1', project: 'lamp2:blog', cwd: `${ROOT}/blog/src`, source: 'codeworks' });
    expect(v.taskFile).toBe(`${ROOT}/blog/src/.codeworks/task-${r.sessionId.slice(0, 8)}.md`);
    expect(s.hostOf('cw-lamp2-blog-1')).toBe('lamp2');
    expect(s.claudeIdFor('cw-lamp2-blog-1')).toBe(r.sessionId);
    expect(local.calls).toEqual([]);
  });

  it('the session is on its box before the launch event is recorded, and the event carries the box', async () => {
    const { s, saved, hostAtLaunch } = setup();
    const r = await s.start({ project: `${ROOT}/blog`, box: 'lamp2' });
    expect(hostAtLaunch).toEqual(['lamp2']);
    const launch = saved.find((e) => e.kind === 'cw_session_launch')!;
    expect(launch).toMatchObject({ session_id: r.sessionId, host: 'lamp2', project: 'lamp2:blog' });
  });

  it('a box with snap keeps the snapshot note out unless the owner unticked it; Remote Control when asked', async () => {
    const withSnap = setup({ settings: { boxes: [{ ...BOX, hasSnap: true }] } });
    await withSnap.s.start({ project: `${ROOT}/blog`, box: 'lamp2', remoteControl: true });
    const argv = withSnap.box.created().command;
    if (skipSnapshotNote()) expect(argv[argv.indexOf('--append-system-prompt') + 1]).not.toContain(skipSnapshotNote());
    expect(argv[argv.indexOf('--remote-control') + 1]).toBe('cw-lamp2-blog-1');
    const unticked = setup({ settings: { boxes: [{ ...BOX, hasSnap: true }] } });
    await unticked.s.start({ project: `${ROOT}/blog`, box: 'lamp2', snapshot: false });
    const a2 = unticked.box.created().command;
    expect(a2[a2.indexOf('--append-system-prompt') + 1]).toContain(skipSnapshotNote());
  });

  it('a coordinator session on a box gets the same agents and note, on Opus; a box CodeWorks knows is too old is refused', async () => {
    const { s, box, saved } = setup();
    const r = await s.start({ project: `${ROOT}/blog`, box: 'lamp2', model: 'sonnet', coordinator: true });
    const argv = box.created().command;
    expect(argv[argv.indexOf('--agent') + 1]).toBe('coordinator');
    expect(JSON.parse(argv[argv.indexOf('--agents') + 1]!)).toEqual(coordinatorAgents());
    expect(argv[argv.indexOf('--model') + 1]).toBe('opus');
    expect(argv[argv.indexOf('--append-system-prompt') + 1]).toContain(coordinatorNote());
    expect((s.get(r.sessionId) as { launch?: { coordinator?: boolean } }).launch?.coordinator).toBe(true);
    expect(saved.find((e) => e.kind === 'cw_session_launch')!.payload).toMatchObject({ coordinator: true, model: 'opus' });
    const old = setup();
    old.s.boxClaudeVersion = () => '2.1.200 (Claude Code)';
    expect(await refusal(old.s.start({ project: `${ROOT}/blog`, box: 'lamp2', coordinator: true }))).toMatchObject({ status: 400, message: expect.stringContaining('need 2.1.281 or later') });
    expect(old.box.tmuxCalls.filter((c) => c[0] === 'new-session')).toEqual([]);
    // An ordinary session there doesn't care which Claude Code the box has.
    await old.s.start({ project: `${ROOT}/blog`, box: 'lamp2' });
    expect(old.box.created().command).not.toContain('--agent');
  });

  it('the starting message goes to the box on stdin, never on a command line', async () => {
    const { s, box } = setup();
    const hostile = "it's $(rm -rf ~) `id` \"quoted\"; echo pwned\nsecond line";
    await s.start({ project: `${ROOT}/blog`, box: 'lamp2', prompt: hostile });
    expect(box.saved).toEqual([hostile]);
    const c = box.created().command;
    expect(c.slice(0, 4)).toEqual(['sh', '-c', LAUNCH_WITH_PROMPT, '/home/cwbox/.codeworks/start-prompt.Ab3dEf9h']);
    expect(c[4]).toBe('claude');
    for (const r of box.runs) expect(r.argv.join(' ')).not.toContain('rm -rf ~');
  });

  it('the launch script hands the saved message to Claude as one argument and removes the file', async () => {
    // Run the script itself with a local sh, a temp file and a stand-in for Claude that prints its arguments.
    const { execFileSync } = await import('node:child_process');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwprompt-'));
    const file = path.join(dir, 'start-prompt.Ab3dEf9h');
    const hostile = "it's $(touch pwned) `touch pwned2` \"q\" -- --model haiku\nline 2";
    fs.writeFileSync(file, hostile + '\n');
    const out = execFileSync('sh', ['-c', LAUNCH_WITH_PROMPT, file, 'printf', '[%s]\\n', 'arg1'], { cwd: dir, encoding: 'utf8' });
    expect(out).toBe(`[arg1]\n[--]\n[${hostile}]\n`);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a start whose tmux create fails removes the saved message and maps nothing', async () => {
    const { s, box } = setup();
    const run = box.run.bind(box);
    box.run = async (argv, o) => { if (argv[0] === 'tmux' && argv[3] === 'new-session') throw new HostUnreachable('lamp2', 'connection lost'); return run(argv, o); };
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2', prompt: 'hello' }))).toMatchObject({ status: 503 });
    expect(box.runs.some((r) => r.argv[0] === 'rm' && r.argv.at(-1) === '/home/cwbox/.codeworks/start-prompt.Ab3dEf9h')).toBe(true);
    expect(s.hostOf('cw-lamp2-blog-1')).toBeUndefined();
    expect(s.claudeIdFor('cw-lamp2-blog-1')).toBeUndefined();
  });

  it('names never clash with sessions already on the box', async () => {
    const { s, box } = setup();
    box.sessions.add('cw-lamp2-blog-1');
    const r = await s.start({ project: `${ROOT}/blog`, box: 'lamp2' });
    expect(r.tmux).toBe('cw-lamp2-blog-2');
  });

  it('resume: only a conversation whose log is on the box, with --resume', async () => {
    const { s, box } = setup();
    const id = 'abcdef01-2345-4678-89ab-cdef01234567';
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2', resume: id }))).toMatchObject({ status: 404, message: expect.stringContaining('no saved conversation') });
    expect(box.tmuxCalls.filter((c) => c[0] === 'new-session')).toEqual([]);
    box.logs.add(id);
    const r = await s.start({ project: `${ROOT}/blog`, box: 'lamp2', resume: id, prompt: 'ignored on resume' });
    expect(r.sessionId).toBe(id);
    const argv = box.created().command;
    expect(argv.slice(0, 3)).toEqual(['claude', '--resume', id]);
    expect(argv).not.toContain('--session-id');
    expect(box.saved).toEqual([]);
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2', resume: 'not-an-id' }))).toMatchObject({ message: 'Invalid session id' });
  });

  it('resume on the box clears the handoff of the run before (Handoff in one flow)', async () => {
    const { s, box } = setup();
    const id = 'abcdef01-2345-4678-89ab-cdef01234569';
    box.logs.add(id);
    s.ingest({ ts: Date.now() - 60_000, session_id: id, project: 'lamp2:blog', agent: 'main', kind: 'note', summary: '', payload: null, host: 'lamp2' });
    s.setHandoff(id, { file: `${ROOT}/blog/.codeworks/handoff-2026-10-14-0900.md`, askedAt: Date.now() - 50_000, writtenAt: Date.now() - 40_000, next: 'bbbbbbbb-0000' });
    expect(s.get(id)?.handoff).toBeDefined();
    await s.start({ project: `${ROOT}/blog`, box: 'lamp2', resume: id });
    expect(s.get(id)?.host).toBe('lamp2');
    expect(s.get(id)?.handoff).toBeUndefined();
  });

  it('resume never takes over a conversation running elsewhere', async () => {
    const { s, box } = setup();
    const id = 'abcdef01-2345-4678-89ab-cdef01234568';
    box.logs.add(id);
    s.ingest({ ts: Date.now(), session_id: id, project: 'blog', agent: 'main', kind: 'note', summary: '', payload: null });
    s.get(id)!.tmux = 'cw-blog-1'; // running on this server
    (s as unknown as { tmuxMap: Record<string, string> }).tmuxMap['cw-blog-1'] = id;
    expect(await refusal(s.start({ project: `${ROOT}/blog`, box: 'lamp2', resume: id }))).toMatchObject({ status: 409, message: expect.stringContaining(boxName()) });
  });

  it('the trust watch reads the new pane through the box tmux', async () => {
    const { s, box, local } = setup();
    box.screen = ['Do you trust the files in this folder?', '', `${ROOT}/blog`, '', '❯ 1. Yes, proceed', '  2. No, exit', '', 'Enter to confirm · Esc to cancel'].join('\n');
    await s.start({ project: `${ROOT}/blog`, box: 'lamp2' });
    await new Promise((r) => setTimeout(r, 40));
    expect(box.tmuxCalls.some((c) => c[0] === 'capture-pane' && c.includes('=cw-lamp2-blog-1:'))).toBe(true);
    expect(local.calls).toEqual([]);
  });
});

describe('without boxes, this server starts as before', () => {
  it('a start with no box never asks a box anything', async () => {
    const { s, box } = setup();
    // Through to the folder check on this server's disk (which refuses this made-up folder): nothing went to the box.
    await expect(s.start({ project: '/nonexistent-folder-for-test', allowFolder: true })).rejects.toThrow();
    expect(box.runs).toEqual([]);
  });
});

describe('the projects on a box', () => {
  it('lists the folders directly in its project folders, leaving out hidden, dependency and odd names', async () => {
    const { box } = setup();
    box.find.out = [`${ROOT}/blog`, `${ROOT}/shop`, `${ROOT}/.cache`, `${ROOT}/node_modules`, `${ROOT}/bad\nname`, `${ROOT}/a/b`, '/elsewhere/x', '/home/cwbox/projects/api', `${ROOT}/blog`].map((p) => `${p}\0`).join('');
    expect(await listBoxProjects(box, BOX)).toEqual([
      { name: 'api', path: '/home/cwbox/projects/api' }, { name: 'blog', path: `${ROOT}/blog` }, { name: 'shop', path: `${ROOT}/shop` },
    ]);
    const find = box.runs.find((r) => r.argv[0] === 'find')!.argv;
    expect(find).toEqual(['find', '-H', ROOT, '/home/cwbox/projects', '-mindepth', '1', '-maxdepth', '1', '-type', 'd', '-print0']);
  });

  it('a missing project folder only drops its part (find exits 1 with the rest)', async () => {
    const { box } = setup();
    box.find = { out: `${ROOT}/blog\0`, exit: 1 };
    expect(await listBoxProjects(box, BOX)).toEqual([{ name: 'blog', path: `${ROOT}/blog` }]);
    box.find = { out: '', exit: 2 };
    await expect(listBoxProjects(box, BOX)).rejects.toMatchObject({ statusCode: 502 });
  });
});

// ---------------------------------------------------------------- through the routes

function multipart(parts: Array<{ name: string; value?: string; filename?: string; type?: string; data?: Buffer }>) {
  const boundary = '----cwtest' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"${p.filename ? `; filename="${p.filename}"` : ''}\r\n`));
    if (p.filename) chunks.push(Buffer.from(`Content-Type: ${p.type ?? 'application/octet-stream'}\r\n`));
    chunks.push(Buffer.from('\r\n'), p.data ?? Buffer.from(p.value ?? ''), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), type: `multipart/form-data; boundary=${boundary}` };
}

/** A CodeWorks ctx whose Sessions knows box lamp2 (a FakeBox); this server's tmux records what it is asked. */
function routeCtx() {
  const t = makeCtx([]);
  const box = new FakeBox();
  const prepared = new Set(['lamp2']);
  const rt = new RemoteTmux(box);
  t.ctx.settings.update({ boxes: [BOX] });
  const sessions = new Sessions(t.ctx.events, t.ctx.kv, t.ctx.bus, t.ctx.tmux, t.ctx.settings, undefined, {
    boxes: { ids: () => ['lamp2'], listed: () => ['lamp2'], tmux: (id) => (id === 'lamp2' ? rt : undefined) },
    health: t.ctx.health, ssh: (id) => (id === 'lamp2' ? box : undefined), prepared: (b) => prepared.has(b.id),
  });
  sessions.trustWatch = { everyMs: 5, forMs: 0 };
  sessions.nextNameBoxMs = 500;
  t.ctx.sessions = sessions;
  const localCalls: string[][] = [];
  const lt = t.ctx.tmux as Tmux;
  lt.tmux = async (args: string[]) => { localCalls.push(args); throw new Error('no tmux on this server in this test'); };
  lt.list = async () => [];
  lt.has = async (name: string) => { localCalls.push(['has', name]); return name === 'cw-shop-1'; };
  lt.screen = async (name: string) => { localCalls.push(['screen', name]); return QUESTION; };
  lt.sendKeys = async (name: string, keys: string[]) => { localCalls.push(['send-keys', name, ...keys]); };
  return { t, box, prepared, localCalls };
}

describe('routes: sessions on a box', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let box: FakeBox;
  let prepared: Set<string>;
  let localCalls: string[][];
  let name: string;
  const H = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: H(), payload: payload as object });
  const sendKeysOnBox = () => box.tmuxCalls.filter((c) => c[0] === 'send-keys').map((c) => c.at(-1));

  beforeAll(async () => {
    ({ t, box, prepared, localCalls } = routeCtx());
    app = await buildApp(t.ctx, [v2Routes, boxProjectRoutes]);
    const r = await post('/api/sessions', { project: `${ROOT}/blog`, box: 'lamp2', model: 'haiku' });
    expect(r.statusCode, r.body).toBe(200);
    name = r.json().tmux;
    expect(name).toBe('cw-lamp2-blog-1');
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  beforeEach(() => { box.tmuxCalls = []; box.state = 'up'; box.screen = screenWith(''); localCalls.length = 0; });
  afterEach(() => { expect(localCalls).toEqual([]); });

  it('POST /api/sessions passes the box on; a bad box value or an unprepared box says why', async () => {
    expect((await post('/api/sessions', { project: `${ROOT}/blog`, box: 12 })).statusCode).toBe(400);
    prepared.delete('lamp2');
    const r = await post('/api/sessions', { project: `${ROOT}/blog`, box: 'lamp2' });
    prepared.add('lamp2');
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('Prepare box');
    expect((await post('/api/sessions', { project: `${ROOT}/nothere`, box: 'lamp2' })).statusCode).toBe(404);
  });

  it('answers (keys) go to the box tmux, checked against the box screen', async () => {
    box.screen = QUESTION;
    const sig = (await app.inject({ method: 'GET', url: `/api/sessions/${name}/screen`, headers: H() })).json().text;
    expect(sig).toBe(QUESTION);
    const wrong = await post(`/api/sessions/${name}/keys`, { keys: ['1'] });
    expect(wrong.statusCode).toBe(409); // a question is on the box screen: an answer must carry it
    const { parsePrompt } = await import('../src/lib/prompt.js');
    const r = await post(`/api/sessions/${name}/keys`, { keys: ['1'], expect: parsePrompt(QUESTION).signature });
    expect(r.statusCode, r.body).toBe(200);
    expect(sendKeysOnBox()).toEqual(['1']);
    expect(box.tmuxCalls.find((c) => c[0] === 'send-keys')).toEqual(['send-keys', '-t', `=${name}:`, '1']);
  });

  it('a message from the Conversation window is pasted into the box pane (its text on stdin) and sent', async () => {
    const r = await post(`/api/sessions/${name}/input`, { text: "fix it; don't $(break) anything", submit: true });
    expect(r.statusCode, r.body).toBe(200);
    const load = box.runs.filter((x) => x.argv.includes('load-buffer')).at(-1)!;
    expect(load.input).toBe("fix it; don't $(break) anything");
    expect(load.argv.join(' ')).not.toContain('break');
    expect(box.tmuxCalls.some((c) => c[0] === 'paste-buffer' && c.includes(`=${name}:`))).toBe(true);
    expect(sendKeysOnBox()).toEqual(['Enter']);
  });

  it('Stop, compact, effort and mode work on the box pane', async () => {
    expect((await post(`/api/sessions/${name}/keys`, { keys: ['Escape'] })).statusCode).toBe(200);
    expect(sendKeysOnBox()).toEqual(['Escape']);
    box.tmuxCalls = [];
    expect((await post(`/api/sessions/${name}/compact`, {})).statusCode).toBe(200);
    expect(box.runs.filter((x) => x.argv.includes('load-buffer')).at(-1)!.input).toBe('/compact');
    const eff = await app.inject({ method: 'GET', url: `/api/sessions/${name}/effort`, headers: H() });
    expect(eff.statusCode).toBe(200);
    expect(box.tmuxCalls.some((c) => c[0] === 'capture-pane' && c.includes('-S'))).toBe(true);
    const mode = await post(`/api/sessions/${name}/mode`, { mode: 'acceptEdits' });
    expect(mode.statusCode, mode.body).toBe(200);
    expect(mode.json()).toEqual({ ok: true, mode: 'acceptEdits' });
  });

  it('cancelling a question picker sends Escape to the box', async () => {
    box.screen = QUESTION;
    const r = await post(`/api/sessions/${name}/ask`, { cancel: true, questions: [] });
    // Not an AskUserQuestion picker: refused, read from the box screen.
    expect(r.statusCode).toBe(409);
    expect(sendKeysOnBox()).toEqual([]);
  });

  it('a box that does not answer: 503 with why, never "no such session"', async () => {
    box.state = 'down';
    const r = await post(`/api/sessions/${name}/keys`, { keys: ['Escape'] });
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toContain("can't be reached");
    const m = await post(`/api/sessions/${name}/mode`, { mode: 'plan' });
    expect(m.statusCode).toBe(503);
  });

  it('a session gone from the box: 404', async () => {
    box.sessions.delete(name);
    const r = await post(`/api/sessions/${name}/keys`, { keys: ['Escape'] });
    box.sessions.add(name);
    expect(r.statusCode).toBe(404);
  });

  it('pasted images, dropped files and phone sends are refused for a box session, and nothing is saved', async () => {
    const png = multipart([{ name: 'file', filename: 'x.png', type: 'image/png', data: Buffer.from('\x89PNG fake') }]);
    const paste = await app.inject({ method: 'POST', url: `/api/sessions/${name}/upload`, headers: { ...H(), 'content-type': png.type }, payload: png.payload });
    expect(paste.statusCode).toBe(409);
    expect(paste.json().error).toBe(notOnBoxesMessage('lamp2'));
    expect(paste.json().error).toContain('Not available for sessions on other boxes yet');
    const m = multipart([{ name: 'file', filename: 'notes.pdf', type: 'application/pdf', data: Buffer.from('%PDF fake') }]);
    const drop = await app.inject({ method: 'POST', url: `/api/sessions/${name}/drop`, headers: { ...H(), 'content-type': m.type }, payload: m.payload });
    expect(drop.statusCode).toBe(409);
    expect(drop.json().error).toContain('Not available for sessions on other boxes yet');
    const phone = multipart([{ name: 'session', value: name }, { name: 'file', filename: 'shot.png', type: 'image/png', data: Buffer.from('\x89PNG') }]);
    const sent = await app.inject({ method: 'POST', url: '/api/phone/send', headers: { ...H(), 'content-type': phone.type }, payload: phone.payload });
    expect(sent.statusCode).toBe(409);
    expect(sent.json().error).toContain('Not available for sessions on other boxes yet');
    expect(box.tmuxCalls.filter((c) => c[0] === 'paste-buffer')).toEqual([]);
  });

  it('GET /api/boxes/:id/projects lists the box projects, or says why not', async () => {
    box.find = { out: `${ROOT}/blog\0${ROOT}/.git\0`, exit: 0 };
    const r = await app.inject({ method: 'GET', url: '/api/boxes/lamp2/projects', headers: H() });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ box: 'lamp2', projects: [{ name: 'blog', path: `${ROOT}/blog` }] });
    prepared.delete('lamp2');
    const np = await app.inject({ method: 'GET', url: '/api/boxes/lamp2/projects', headers: H() });
    prepared.add('lamp2');
    expect(np.statusCode).toBe(409);
    expect(np.json().error).toContain('Prepare box');
    box.state = 'down';
    const down = await app.inject({ method: 'GET', url: '/api/boxes/lamp2/projects', headers: H() });
    expect(down.statusCode).toBe(503);
    expect(down.json().error).toContain("can't be reached");
    box.state = 'up';
    expect((await app.inject({ method: 'GET', url: '/api/boxes/nobox/projects', headers: H() })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/boxes/Bad%3Bid/projects', headers: H() })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/boxes/lamp2/projects' })).statusCode).toBe(401);
  });

  it('This server sessions still go to this server tmux, and nothing reaches the box', async () => {
    const r = await post('/api/sessions/cw-shop-1/keys', { keys: ['Escape'] });
    expect(r.statusCode, r.body).toBe(200);
    expect(localCalls).toEqual([['has', 'cw-shop-1'], ['send-keys', 'cw-shop-1', 'Escape']]);
    expect(box.tmuxCalls).toEqual([]);
    localCalls.length = 0;
  });
});

describe('runningTmux', () => {
  it('a box session whose box is no longer on the list reads as unreachable, not gone', async () => {
    const { t } = routeCtx();
    t.ctx.sessions.noteHost('cw-lamp9-x-1', 'lamp9');
    await expect(runningTmux(t.ctx, 'cw-lamp9-x-1')).rejects.toMatchObject({ statusCode: 503 });
    expect(await runningTmux(t.ctx, 'not a name')).toBeNull();
    await t.cleanup();
  });
});

describe('the live Terminal window for a box session', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let port: number;
  let has: ReturnType<typeof vi.fn>;
  beforeAll(async () => {
    ({ t } = routeCtx());
    has = vi.fn(async () => false);
    t.ctx.tmux.has = has as never;
    t.ctx.sessions.noteHost('cw-lamp2-blog-1', 'lamp2');
    androidDevices(t.ctx).find = () => new Promise<null>(() => undefined);
    mirrorHub(t.ctx, () => Promise.reject(new Error('no phones in tests')));
    app = await buildApp(t.ctx);
    attachWebSockets(app, t.ctx);
    await app.listen({ host: '127.0.0.1', port: 0 });
    port = (app.server.address() as AddressInfo).port;
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });

  const open = (id: string) => new Promise<{ code: number; reason: string; frames: string[] }>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/term?id=${id}&cols=80&rows=24`, { headers: { cookie: t.cookie, origin: `http://127.0.0.1:${port}` } });
    const frames: string[] = [];
    ws.on('message', (d) => frames.push(String(d)));
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString(), frames }));
    ws.on('error', reject);
  });

  it('is refused with its own close code and a plain message: never 4404, and the box is not asked', async () => {
    const r = await open('cw-lamp2-blog-1');
    expect(TERM_ON_BOX).toBe(4409);
    expect(r.code).toBe(4409);
    expect(r.code).not.toBe(4404);
    expect(r.reason).toContain('not available for sessions on other boxes yet');
    expect(r.frames.join('')).toContain("isn't available yet for sessions on other boxes");
    expect(r.frames.join('')).not.toContain('no longer exists');
    expect(has).not.toHaveBeenCalled();
  });

  it('a this server session that is gone still closes with 4404', async () => {
    const r = await open('cw-shop-9');
    expect(r.code).toBe(4404);
    expect(has).toHaveBeenCalledWith('cw-shop-9');
  });
});
