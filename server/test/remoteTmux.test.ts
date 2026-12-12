import { describe, expect, it } from 'vitest';
import { TMUX_SOCKET } from '../src/config.js';
import { HostUnreachable, RemoteCommandError } from '../src/services/remote/ssh.js';
import { boxTmuxes, RemoteTmux } from '../src/services/remote/tmux.js';
import { freeName, LIVE_TMUX_SOCKET, setClaudeStandInForTests, tmuxLabel, Tmux } from '../src/services/tmux.js';
import { keepClaudeArgvForFakeBox } from './fakeBoxArgv.js';

// tmux on a box. Nothing here reaches a machine: the SshBox is a stand-in that
// records each command and answers from a script.

type Answer = string | Error;
function fakeSsh(answer: (argv: string[], input?: string) => Answer = () => '') {
  const calls: Array<{ argv: string[]; input?: string }> = [];
  return {
    calls,
    run: async (argv: string[], opts: { input?: string; timeoutMs?: number } = {}) => {
      calls.push({ argv, ...(opts.input !== undefined ? { input: opts.input } : {}), ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) });
      const a = answer(argv, opts.input);
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

const LIST_LINE = (name: string, dead = '0') => `${name}\t1760000000\t0\t/home/u/projects/blog\tclaude\t${dead}`;

describe('RemoteTmux', () => {
  it('runs tmux -L <CodeWorks socket> on the box with the same arguments Tmux would use', async () => {
    const ssh = fakeSsh(() => 'out');
    const t = new RemoteTmux(ssh);
    expect(await t.tmux(['kill-session', '-t', '=cw-lamp2-blog-1'])).toBe('out');
    await t.sendKeys('cw-lamp2-blog-1', ['Enter']);
    expect(ssh.calls).toEqual([
      { argv: ['tmux', '-L', TMUX_SOCKET, 'kill-session', '-t', '=cw-lamp2-blog-1'] },
      { argv: ['tmux', '-L', TMUX_SOCKET, 'send-keys', '-t', '=cw-lamp2-blog-1:', 'Enter'] },
    ]);
  });

  it('sends free text only on stdin: paste loads the buffer from "-" with the text as input', async () => {
    const ssh = fakeSsh();
    const text = "it's $(rm -rf ~) `x`\nsecond line";
    await new RemoteTmux(ssh).paste('cw-lamp2-blog-1', text);
    expect(ssh.calls[0].argv.slice(0, 6)).toEqual(['tmux', '-L', TMUX_SOCKET, 'load-buffer', '-b', expect.stringMatching(/^cw-[0-9a-f]{12}$/)]);
    expect(ssh.calls[0].argv.at(-1)).toBe('-');
    expect(ssh.calls[0].input).toBe(text);
    expect(ssh.calls.flatMap((c) => c.argv).join(' ')).not.toContain('rm -rf');
  });

  it('lists the box\'s cw- sessions like Tmux does', async () => {
    const ssh = fakeSsh(() => [LIST_LINE('cw-lamp2-blog-1'), LIST_LINE('cw-lamp2-blog-2', '1'), LIST_LINE('other')].join('\n') + '\n');
    const all = await new RemoteTmux(ssh).list();
    expect(all.map((s) => [s.name, s.dead, s.cwd])).toEqual([['cw-lamp2-blog-1', false, '/home/u/projects/blog'], ['cw-lamp2-blog-2', true, '/home/u/projects/blog']]);
    expect(all[0].created).toBe(1760000000 * 1000);
  });

  it("lists each session's tmux id (#{session_id}) and kills by that id, never by name", async () => {
    const ssh = fakeSsh((argv) => (argv[3] === 'list-sessions' ? [`${LIST_LINE('cw-lamp2-blog-1', '1')}\t$7`, LIST_LINE('cw-lamp2-blog-2')].join('\n') + '\n' : ''));
    const t = new RemoteTmux(ssh);
    const all = await t.list();
    expect(ssh.calls[0].argv.at(-1)).toMatch(/\t#\{pane_dead\}\t#\{session_id\}$/);
    expect(all.map((x) => [x.name, x.dead, x.id])).toEqual([['cw-lamp2-blog-1', true, '$7'], ['cw-lamp2-blog-2', false, undefined]]);
    await t.killId('$7');
    expect(ssh.calls[1].argv).toEqual(['tmux', '-L', TMUX_SOCKET, 'kill-session', '-t', '$7']);
    await expect(t.killId('cw-lamp2-blog-1')).rejects.toThrow(/Not a tmux session id/);
    expect(ssh.calls).toHaveLength(2);
  });

  it('create sets remain-on-exit in the same tmux command as new-session (a Claude that exits at once leaves its pane)', async () => {
    const ssh = fakeSsh();
    const undo = keepClaudeArgvForFakeBox();
    try {
      await new RemoteTmux(ssh).create('cw-lamp2-blog-1', '/home/u/projects/blog', ['claude', '--model', 'opus'], { CODEWORKS_TMUX: 'cw-lamp2-blog-1' });
    } finally { undo(); }
    const first = ssh.calls[0].argv;
    expect(first.slice(0, 4)).toEqual(['tmux', '-L', TMUX_SOCKET, 'new-session']);
    expect(first.slice(first.indexOf('--'))).toEqual(['--', 'claude', '--model', 'opus', ';', 'set-option', '-t', 'cw-lamp2-blog-1', 'remain-on-exit', 'on']);
  });

  it('under the test runner a box session start goes through the same guard as this box: the live socket is refused, claude gets the stand-in', async () => {
    // On the live socket nothing is sent to the box at all.
    const live = fakeSsh();
    await expect(new RemoteTmux(live, LIVE_TMUX_SOCKET).create('cw-x-1', '/', ['claude', '--session-id', 'u'])).rejects.toThrow(/Refused under the test runner: tmux -L codeworks/);
    await expect(new RemoteTmux(live, LIVE_TMUX_SOCKET).tmux(['list-sessions'])).rejects.toThrow(/Refused under the test runner/);
    expect(live.calls).toEqual([]);
    // On the run's own socket a claude start gets the stand-in program, never claude; the rest of the command is as it was.
    const ssh = fakeSsh();
    const was = setClaudeStandInForTests(() => ['sh', '-c', 'exec sleep 1']);
    try {
      await new RemoteTmux(ssh).create('cw-x-1', '/', ['claude', '--session-id', 'u']);
    } finally { setClaudeStandInForTests(was); }
    const first = ssh.calls[0].argv;
    expect(first.slice(0, 4)).toEqual(['tmux', '-L', TMUX_SOCKET, 'new-session']);
    expect(first.slice(first.indexOf('--'))).toEqual(['--', 'sh', '-c', 'exec sleep 1', ';', 'set-option', '-t', 'cw-x-1', 'remain-on-exit', 'on']);
    expect(first).not.toContain('claude');
    // And with no stand-in at all the start is refused, as on this box.
    const env = process.env.CODEWORKS_TEST_CLAUDE_STAND_IN;
    delete process.env.CODEWORKS_TEST_CLAUDE_STAND_IN;
    const none = fakeSsh();
    try {
      await expect(new RemoteTmux(none).create('cw-x-1', '/', ['claude'])).rejects.toThrow(/this would start a real Claude Code session/);
    } finally { if (env !== undefined) process.env.CODEWORKS_TEST_CLAUDE_STAND_IN = env; }
    expect(none.calls.filter((c) => c.argv.includes('new-session'))).toEqual([]);
  });

  it("this box's Tmux.create is as before: new-session alone, its options one by one after", async () => {
    const calls: string[][] = [];
    class Recording extends Tmux { override async tmux(args: string[]) { calls.push(args); return ''; } }
    await new Recording().create('cw-blog-1', '/srv/www/blog', ['claude', '--model', 'opus']);
    expect(calls[0].slice(calls[0].indexOf('--'))).toEqual(['--', 'claude', '--model', 'opus']);
    expect(calls[0]).not.toContain(';');
    expect(calls.slice(1).map((a) => a.slice(3).join(' '))).toContain('remain-on-exit on');
  });

  it('list with a time limit hands it to the box\'s connection; without one, its own default applies', async () => {
    const ssh = fakeSsh(() => LIST_LINE('cw-lamp2-blog-1') + '\n');
    const t = new RemoteTmux(ssh);
    expect((await t.list({ timeoutMs: 3000 })).map((x) => x.name)).toEqual(['cw-lamp2-blog-1']);
    await t.list();
    expect(ssh.calls.map((c) => [c.argv[3], (c as { timeoutMs?: number }).timeoutMs])).toEqual([['list-sessions', 3000], ['list-sessions', undefined]]);
  });

  it('list: a box that can\'t be reached throws (never an empty list)', async () => {
    const t = new RemoteTmux(fakeSsh(() => new HostUnreachable('lamp2', 'timed out')));
    await expect(t.list()).rejects.toBeInstanceOf(HostUnreachable);
  });

  it('list: tmux saying no server runs there means no sessions', async () => {
    for (const stderr of ['no server running on /tmp/tmux-1000/codeworks\n', 'error connecting to /tmp/tmux-1000/codeworks (No such file or directory)\n']) {
      const t = new RemoteTmux(fakeSsh(() => new RemoteCommandError('lamp2', 1, stderr)));
      expect(await t.list(), stderr).toEqual([]);
    }
  });

  it('list: any other failure on the box is thrown on', async () => {
    const t = new RemoteTmux(fakeSsh(() => new RemoteCommandError('lamp2', 127, 'bash: tmux: command not found\n')));
    await expect(t.list()).rejects.toBeInstanceOf(RemoteCommandError);
    // tmux says "error connecting to" for a socket it may not open too: that box's tmux couldn't be asked, it isn't empty.
    for (const [code, stderr] of [
      [1, 'error connecting to /tmp/tmux-1000/codeworks (Permission denied)\n'],
      [1, 'error connecting to /tmp/tmux-1000/codeworks (Connection refused)\n'],
      [2, 'no server running on /tmp/tmux-1000/codeworks\n'], // not tmux's own exit code for it
    ] as const) {
      const denied = new RemoteTmux(fakeSsh(() => new RemoteCommandError('lamp2', code, stderr)));
      await expect(denied.list(), stderr).rejects.toBeInstanceOf(RemoteCommandError);
    }
    const odd = new RemoteTmux(fakeSsh(() => new Error('something else')));
    await expect(odd.list()).rejects.toThrow('something else');
  });

  it('nextName on a box avoids the box\'s own names; a box that can\'t be reached refuses to name one', async () => {
    const t = new RemoteTmux(fakeSsh(() => LIST_LINE('cw-lamp2-blog-1') + '\n'));
    expect(await t.nextName('lamp2:blog')).toBe('cw-lamp2-blog-2');
    await expect(new RemoteTmux(fakeSsh(() => new HostUnreachable('lamp2', ''))).nextName('lamp2:blog')).rejects.toBeInstanceOf(HostUnreachable);
  });

  it('this box\'s Tmux takes only tmux\'s own "no server" answer as "no sessions"; any other failed list is thrown on', async () => {
    // As execFile fails: tmux's exit code and what it wrote on stderr (tmux 3.6's words, seen on throwaway sockets).
    const failure = (code: unknown, stderr: string) => Object.assign(new Error('Command failed: tmux list-sessions'), { code, stderr });
    class Failing extends Tmux {
      constructor(private err: Error) { super(); }
      override async tmux(): Promise<string> { throw this.err; }
    }
    for (const stderr of ['no server running on /tmp/tmux-1000/codeworks\n', 'error connecting to /tmp/tmux-1000/codeworks (No such file or directory)\n']) {
      expect(await new Failing(failure(1, stderr)).list(), stderr).toEqual([]);
    }
    for (const err of [
      failure(1, 'error connecting to /tmp/tmux-1000/codeworks (Permission denied)\n'),
      failure(1, 'server exited unexpectedly\n'),
      failure('ENOENT', ''), // tmux couldn't be started
      failure('EAGAIN', ''), // no processes left to start it with
      failure(null, ''), // stopped by a signal (a time limit)
      failure(2, 'no server running on /tmp/tmux-1000/codeworks\n'), // not tmux's own exit code for it
      new Error('no server'), // no exit code or stderr at all
    ]) {
      await expect(new Failing(err).list(), String((err as { stderr?: string }).stderr ?? err.message)).rejects.toBe(err);
    }
  });
});

describe('session names', () => {
  it('a box project <id>:<name> becomes <id>-<name>; the other labels are as before', () => {
    expect(tmuxLabel('lamp2:blog')).toBe('lamp2-blog');
    expect(tmuxLabel('~')).toBe('home');
    expect(tmuxLabel('~/wip')).toBe('home-wip');
    expect(tmuxLabel('/')).toBe('root');
    expect(tmuxLabel('/etc/apache2')).toBe('etc-apache2');
    expect(tmuxLabel('Shop Works!')).toBe('shop-works');
    expect(freeName('cw-', 'lamp2:blog', new Set(['cw-lamp2-blog-1', 'cw-lamp2-blog-2']))).toBe('cw-lamp2-blog-3');
  });
});

describe('boxTmuxes', () => {
  it('gives one RemoteTmux per SshBox, a fresh one when the box was replaced, and none for a box not listed', () => {
    const a = { run: async () => '' };
    const b = { run: async () => '' };
    let current: object = a;
    const reg = { ids: () => ['lamp2'], get: (id: string) => (id === 'lamp2' ? current : undefined) };
    const bt = boxTmuxes(reg as never);
    expect(bt.ids()).toEqual(['lamp2']);
    const t1 = bt.tmux('lamp2');
    expect(t1).toBeInstanceOf(RemoteTmux);
    expect(bt.tmux('lamp2')).toBe(t1);
    current = b;
    const t2 = bt.tmux('lamp2') as RemoteTmux;
    expect(t2).not.toBe(t1);
    expect(t2.ssh).toBe(b);
    expect(bt.tmux('other')).toBeUndefined();
    expect(bt.listed).toBeUndefined();
    const withList = boxTmuxes(reg as never, () => ['lamp2', 'lamp4']);
    expect(withList.listed?.()).toEqual(['lamp2', 'lamp4']);
  });
});
