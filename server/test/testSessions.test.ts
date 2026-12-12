import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { TMUX_SOCKET } from '../src/config.js';
import { inTestRun, launchesClaude, setClaudeStandInForTests, Tmux, underTest } from '../src/services/tmux.js';
import { endTestTmux } from './tmuxRun.js';

// No test run reaches CodeWorks' live tmux socket or starts a real Claude Code. Real tmux
// here runs only on throwaway sockets (the run's own, and cwtest- ones this file makes and ends); never kill-server.

const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const env = (): NodeJS.ProcessEnv => { const e = { ...process.env }; delete e.TMUX; delete e.TMUX_TMPDIR; return e; };
const sockDir = path.join('/tmp', `tmux-${process.getuid?.() ?? 0}`);
const made: string[] = [];
afterAll(() => { for (const s of made) endTestTmux(s); });

describe('the run’s tmux socket (layer 1)', () => {
  it('is a throwaway one, never CodeWorks’ own, and TMUX is blanked', () => {
    expect(TMUX_SOCKET).toMatch(/^cwtest-\d+-[0-9a-f]{8}$/);
    expect(process.env.CODEWORKS_TMUX_SOCKET).toBe(TMUX_SOCKET);
    expect(process.env.TMUX ?? '').toBe('');
    expect(process.env.TMUX_TMPDIR ?? '').toBe('');
    expect(process.env.CODEWORKS_TEST_CLAUDE_STAND_IN).toBe('1');
  });

  it('endTestTmux refuses CodeWorks’ socket and any name a run did not make', () => {
    for (const n of ['codeworks', 'default', 'cwtest-1', 'cwheal-test-1-1', 'cwtest-1-abcdefgh', '../codeworks']) expect(() => endTestTmux(n)).toThrow(/not a test run/);
  });

  it.skipIf(!hasTmux)('endTestTmux ends a throwaway server whose kill-server is switched off, sessions and all', async () => {
    const sock = `cwtest-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    made.push(sock);
    const t = new Tmux('tmux', 'cw-', 10_000, { socket: sock });
    await t.create('cw-a-1', '/', ['sleep', '600']);
    await t.create('cw-a-2', '/', ['sleep', '600']);
    expect((await t.list()).map((s) => s.name).sort()).toEqual(['cw-a-1', 'cw-a-2']);
    expect(fs.existsSync(path.join(sockDir, sock))).toBe(true);
    endTestTmux(sock);
    expect(await t.list()).toEqual([]);
    expect(fs.existsSync(path.join(sockDir, sock))).toBe(false);
    expect(() => execFileSync('tmux', ['-L', sock, 'has-session'], { env: env(), stdio: 'ignore' })).toThrow();
  });
});

describe('a session start under the test runner (layer 2)', () => {
  it('knows a claude launch, failing closed: directly, after env, or wrapped', () => {
    expect(launchesClaude(['claude', '--session-id', 'x'])).toBe(true);
    expect(launchesClaude(['/home/u/.npm-global/bin/claude'])).toBe(true);
    expect(launchesClaude(['env', '-u', 'CLAUDE_CONFIG_DIR', 'claude', '--model', 'opus'])).toBe(true);
    expect(launchesClaude(['env', 'A=1', '-i', 'claude.exe'])).toBe(true);
    expect(launchesClaude(['sh', '-c', 'claude'])).toBe(true);
    expect(launchesClaude(['sh', '-c', 'exec "$@"', 'sh', 'claude', '--model', 'opus'])).toBe(true);
    expect(launchesClaude(['systemd-run', '--user', '--scope', '-p', 'MemoryMax=4G', 'claude'])).toBe(true);
    expect(launchesClaude(['env', '-C', '/tmp', 'claude'])).toBe(true);
    expect(launchesClaude(['bash', '-lc', 'cd /x && exec claude --resume y'])).toBe(true);
    expect(launchesClaude(['/home/u/.local/share/claude/versions/2.1.9'])).toBe(true);
    expect(launchesClaude(['node', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'])).toBe(true);
    expect(launchesClaude(['sleep', '600'])).toBe(false);
    expect(launchesClaude(['bash', '-c', 'ls /home/u/.claude/projects'])).toBe(false);
    expect(launchesClaude(['bash', '-c', 'echo cw-claude-1 CLAUDE_CONFIG_DIR=x'])).toBe(false);
    expect(launchesClaude([])).toBe(false);
  });

  it('stands in for claude in every command that starts a pane, with or without --, by name or alias', () => {
    const sock = 'cwtest-1-abcdef12';
    const cases: string[][] = [
      ['new-session', '-d', '-s', 'x', '-c', '/', 'claude', '--model', 'opus'],
      ['new', '-ds', 'x', 'sh', '-c', 'exec "$@"', 'sh', 'claude'],
      ['new-window', '-t', 'x', '--', 'claude'],
      ['neww', '-dn', 'w', 'env', '-u', 'CLAUDE_CONFIG_DIR', 'claude'],
      ['split-window', '-f', '-l', '10', 'claude'],
      ['respawn-pane', '-k', '-t', 'x', 'claude', '--resume', 'y'],
      ['respawnw', '-kt', 'x', 'systemd-run', '--user', '--scope', 'claude'],
      ['new-s', '-d', 'claude'],
    ];
    for (const args of cases) {
      const out = underTest(sock, args);
      expect(out, args.join(' ')).not.toEqual(args);
      expect(launchesClaude(out.slice(out.indexOf('--') + 1)), args.join(' ')).toBe(false);
      expect(out[out.indexOf('--') + 1]).toBe('sh');
    }
    // Option values aren't the program: a working folder or session name with claude in it is left alone.
    const plain = ['new-session', '-d', '-s', 'cw-claude-1', '-c', '/home/u/claude', '-e', 'CLAUDE_CONFIG_DIR=/x/claude', '--', 'sleep', '600'];
    expect(underTest(sock, plain)).toBe(plain);
    // Every command of a sequence is looked at, not only the first.
    const seq = ['new-session', '-d', '-s', 'x', '--', 'sleep', '1', ';', 'new-window', '-t', 'x', 'claude'];
    const out = underTest(sock, seq);
    expect(out.slice(0, 8)).toEqual(seq.slice(0, 8));
    expect(out.slice(8)).not.toContain('claude');
    // Commands that start no pane are left as they are.
    for (const a of [['send-keys', '-t', 'x', 'claude', 'Enter'], ['set-option', '-g', 'default-command', 'bash']]) expect(underTest(sock, a)).toBe(a);
  });

  it('counts a child that kept the run’s temp folder variable as part of the run', () => {
    expect(inTestRun()).toBe(true);
    const v = process.env.VITEST;
    delete process.env.VITEST;
    try {
      expect(process.env.CODEWORKS_TEST_TMP_ROOT).toBeTruthy();
      expect(inTestRun()).toBe(true);
      expect(() => underTest('codeworks', ['list-sessions'])).toThrow(/Refused/);
    } finally { process.env.VITEST = v; }
  });

  it('puts a claude stand-in first on the run’s PATH, so claude run by name never reaches Claude Code', () => {
    const first = (process.env.PATH ?? '').split(path.delimiter)[0];
    expect(first).toBe(path.join(process.env.CODEWORKS_TEST_TMP_ROOT!, 'claude-stand-in'));
    let err: { status?: number; stderr?: string } = {};
    try { execFileSync('claude', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { err = e as typeof err; }
    expect(err.status).toBe(1);
    expect(err.stderr).toMatch(/CodeWorks test stand-in for claude/);
  });

  it('refuses CodeWorks’ own socket for every command', () => {
    for (const a of [['list-sessions'], ['has-session', '-t', '=x'], ['new-session', '-d', '-s', 'x', '--', 'sleep', '1']]) expect(() => underTest('codeworks', a)).toThrow(/Refused under the test runner/);
  });

  it('gives claude the stand-in, keeping the rest of the command; other programs and commands are left as they are', () => {
    const args = ['new-session', '-d', '-s', 'cw-x-1', '-c', '/', '-e', 'A=1', '--', 'claude', '--model', 'opus', 'fix it\\;', ';', 'set-option', '-t', 'cw-x-1', 'remain-on-exit', 'on'];
    const out = underTest('cwtest-1-abcdef12', args);
    expect(out.slice(0, 9)).toEqual(args.slice(0, 9));
    expect(out[9]).toBe('sh');
    expect(out.join(' ')).not.toMatch(/claude --model|opus/);
    expect(out.slice(-6)).toEqual(args.slice(-6));
    const plain = ['new-session', '-d', '-s', 'cw-x-1', '--', 'sleep', '600'];
    expect(underTest('cwtest-1-abcdef12', plain)).toBe(plain);
    expect(underTest('cwtest-1-abcdef12', ['list-sessions'])).toEqual(['list-sessions']);
  });

  it('refuses a claude start when there is no stand-in, unless a live test opts in', () => {
    const was = process.env.CODEWORKS_TEST_CLAUDE_STAND_IN;
    const real = process.env.CODEWORKS_TEST_REAL_CLAUDE;
    process.env.CODEWORKS_TEST_CLAUDE_STAND_IN = '0';
    delete process.env.CODEWORKS_TEST_REAL_CLAUDE;
    try {
      const args = ['new-session', '-d', '-s', 'cw-x-1', '--', 'claude', '--session-id', 'x'];
      expect(() => underTest('cwtest-1-abcdef12', args)).toThrow(/would start a real Claude Code session/);
      process.env.CODEWORKS_TEST_REAL_CLAUDE = '1';
      expect(underTest('cwtest-1-abcdef12', args)).toBe(args);
      // The opt-in counts even with the configs' default stand-in on (it is checked first).
      process.env.CODEWORKS_TEST_CLAUDE_STAND_IN = '1';
      expect(underTest('cwtest-1-abcdef12', args)).toBe(args);
    } finally {
      process.env.CODEWORKS_TEST_CLAUDE_STAND_IN = was;
      if (real === undefined) delete process.env.CODEWORKS_TEST_REAL_CLAUDE; else process.env.CODEWORKS_TEST_REAL_CLAUDE = real;
    }
  });

  it('takes a stand-in a test sets', () => {
    const was = setClaudeStandInForTests(() => ['true']);
    try {
      expect(underTest('cwtest-1-abcdef12', ['new-session', '--', 'claude'])).toEqual(['new-session', '--', 'true']);
    } finally { setClaudeStandInForTests(was); }
  });

  it.skipIf(!hasTmux)('a real Tmux start of claude on the run’s socket runs the stand-in, never claude', async () => {
    const t = new Tmux();
    const name = `cw-standin-${process.pid}-1`;
    await t.create(name, '/', ['claude', '--session-id', crypto.randomUUID(), '--model', 'opus']);
    try {
      const s = (await t.list()).find((x) => x.name === name);
      expect(s).toBeDefined();
      expect(s!.command).not.toMatch(/claude/);
      const pid = Number(execFileSync('tmux', ['-L', TMUX_SOCKET, 'list-panes', '-t', `=${name}`, '-F', '#{pane_pid}'], { env: env(), encoding: 'utf8' }).trim());
      const exe = path.basename(fs.readlinkSync(`/proc/${pid}/exe`));
      expect(exe).not.toMatch(/claude/);
    } finally { await t.kill(name); }
  });
});
