import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { KILL_SERVER_NAMES, LOCK_ALIAS_START, LOCK_COMMAND, LOCK_MESSAGE, LOCK_SESSION, killServerLockArgs, lockKillServer } from '../src/services/tmuxServerLock.js';
import { Tmux } from '../src/services/tmux.js';
import { RemoteTmux } from '../src/services/remote/tmux.js';
import { checkCommand } from '../src/guard/session-guard.mjs';

const run = promisify(execFile);

/**
 * CodeWorks' tmux server refuses kill-server (services/tmuxServerLock.ts). The real check runs against a throwaway tmux
 * server of its own, addressed only by an explicit short socket path (-S /tmp/cwg-<pid>-<n>.sock): never -L, never the
 * default server, never CodeWorks' own. Before anything that could end a server is sent, the test confirms the socket
 * is the one it made and that it belongs to the server it started (its pid). TMUX and TMUX_TMPDIR are taken out of the
 * environment so nothing can fall back to another server (a long TMUX_TMPDIR once made tmux use the default one).
 */

const KS = 'kill-' + 'server';
const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const ENV = (() => { const e = { ...process.env }; delete e.TMUX; delete e.TMUX_TMPDIR; delete e.TMUX_PANE; return e; })();
let n = 0;
const sockets: string[] = [];

/** A throwaway tmux server with one session, on its own socket path. */
async function throwaway() {
  const sock = `/tmp/cwg-${process.pid}-${++n}.sock`;
  if (!/^\/tmp\/cwg-\d+-\d+\.sock$/.test(sock) || sock.length > 60) throw new Error(`unexpected socket path ${sock}`);
  sockets.push(sock);
  const T = async (args: string[]) => (await run('tmux', ['-S', sock, '-f', '/dev/null', ...args], { env: ENV, timeout: 10_000 })).stdout;
  await T(['new-session', '-d', '-s', 'probe', 'sleep 600']);
  const pid = Number((await T(['display-message', '-p', '#{pid}'])).trim());
  /** Run something that may end a server: only on this socket, only while it is still this server's. */
  const risky = async (args: string[]) => {
    const st = fs.statSync(sock);
    if (!st.isSocket()) throw new Error('not a socket');
    const now = Number((await T(['display-message', '-p', '#{pid}'])).trim());
    if (now !== pid) throw new Error(`socket ${sock} is pid ${now}, not ${pid}`);
    try { return { ok: true, out: await T(args), err: '' }; } catch (e) { const x = e as { stdout?: string; stderr?: string }; return { ok: false, out: x.stdout ?? '', err: x.stderr ?? '' }; }
  };
  const alive = () => { try { process.kill(pid, 0); } catch { return false; } return true; };
  return { sock, pid, T, risky, alive };
}

afterAll(async () => {
  for (const sock of sockets) {
    try { await run('tmux', ['-S', sock, 'kill-session', '-t', 'probe'], { env: ENV }); } catch { /* already gone */ }
    try { fs.unlinkSync(sock); } catch { /* gone */ }
  }
});

describe('tmuxServerLock: the arguments', () => {
  it('sets one alias per name tmux reads as kill-server, from index LOCK_ALIAS_START, in one tmux call', () => {
    expect(KILL_SERVER_NAMES).toEqual([KS, 'kill-serve', 'kill-serv', 'kill-ser']);
    const args = killServerLockArgs();
    expect(args.filter((a) => a === ';')).toHaveLength(KILL_SERVER_NAMES.length - 1);
    KILL_SERVER_NAMES.forEach((name, i) => expect(args).toContain(`${name}=${LOCK_COMMAND}`) && expect(args).toContain(`command-alias[${LOCK_ALIAS_START + i}]`));
    // tmux would read a '#' as a format and a ';' at an argument's end as the end of a command.
    expect(LOCK_MESSAGE).not.toMatch(/[#;]/);
    expect(args.filter((a) => a !== ';' && a.endsWith(';'))).toEqual([]);
  });

  it('Tmux.create sets it after every new session, and a failure never fails the start', async () => {
    class Recording extends Tmux {
      calls: string[][] = [];
      override async tmux(args: string[]): Promise<string> {
        this.calls.push(args);
        if (args.includes('command-alias[900]')) throw new Error('tmux too old');
        return '';
      }
    }
    const t = new Recording();
    await t.create('cw-myproject-1', '/srv/site', ['claude']);
    expect(t.calls.at(-1)).toEqual(killServerLockArgs());
    expect(await t.lockKillServer()).toBe(false);
  });
});

describe('tmuxServerLock: boxes', () => {
  it("a box's RemoteTmux leaves its tmux server as it was: no lock call over SSH, at start or with a new session", async () => {
    const sent: string[][] = [];
    const box = new RemoteTmux({ run: async (argv: string[]) => { sent.push(argv); return ''; } });
    expect(await box.lockKillServer()).toBe(false);
    await box.create('cw-myproject-1', '/srv/site', ['claude']);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.some((argv) => argv.some((a) => a.includes('command-alias')))).toBe(false);
  });
});

describe.skipIf(!hasTmux)('tmuxServerLock on a throwaway tmux server', () => {
  it('without it, kill-server ends the server (the probe is real)', async () => {
    const s = await throwaway();
    await s.risky([KS]);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.alive()).toBe(false);
  });

  it('with it, kill-server and its short names, in a chain, from a file, if-shell and run-shell leave the server running', async () => {
    const s = await throwaway();
    expect(await lockKillServer(s.T)).toBe(true);
    const conf = `${s.sock}.conf`;
    fs.writeFileSync(conf, `${KS}\n`);
    try {
      for (const args of [[KS], ['kill-serve'], ['kill-serv'], ['kill-ser'], ['list-sessions', ';', KS, ';', 'list-sessions'], ['source-file', conf], ['if-shell', 'true', KS], ['run-shell', '-C', KS], ['run-shell', `tmux -S ${s.sock} ${KS}`]]) {
        const r = await s.risky(args);
        expect(s.alive(), args.join(' ')).toBe(true);
        // The client says why, and (except where tmux runs it for another command) exits with an error.
        expect(r.out + r.err, args.join(' ')).toMatch(/CodeWorks|kill-server-is-switched-off/);
        if (args.length === 1) { expect(r.ok).toBe(false); expect(r.err).toContain(LOCK_SESSION); expect(r.out).toContain(LOCK_MESSAGE); }
      }
      expect((await s.T(['has-session', '-t', 'probe']))).toBe('');
      // Setting it again on a running server keeps one entry per name.
      expect(await lockKillServer(s.T)).toBe(true);
      const list = await s.T(['show-options', '-s', 'command-alias']);
      expect(list.split('\n').filter((l) => l.includes(LOCK_SESSION))).toHaveLength(KILL_SERVER_NAMES.length);
    } finally { fs.rmSync(conf, { force: true }); }
  });

  it("an alias someone adds whose text is kill-server goes round it (why the session guard refuses alias changes there)", async () => {
    // tmux reads an alias's text with aliases switched off, so 'q=kill-server' runs the real kill-server: the lock alone
    // can't stop it, and Help and tmuxServerLock.ts say so. The guard refuses any command-alias change on CodeWorks' server.
    const s = await throwaway();
    expect(await lockKillServer(s.T)).toBe(true);
    await s.risky(['set-option', '-s', 'command-a[5]', `q=${KS}`]);
    expect(s.alive()).toBe(true);
    await s.risky(['q']);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.alive()).toBe(false);
  });

  it('with no server running, it starts none and reports false', async () => {
    const sock = `/tmp/cwg-${process.pid}-0.sock`;
    const ok = await lockKillServer(async (args) => (await run('tmux', ['-S', sock, '-f', '/dev/null', ...args], { env: ENV })).stdout);
    expect(ok).toBe(false);
    expect(fs.existsSync(sock)).toBe(false);
  });
});

describe.skipIf(!hasTmux)('what the session guard refuses on CodeWorks\' server really ends sessions (fourth round, throwaway servers)', () => {
  const wait = () => new Promise((r) => setTimeout(r, 400));
  /** The guard as seen from a session inside this throwaway server, whose socket stands in for CodeWorks' one. */
  const guardOn = (s: { sock: string; pid: number }) => (line: string) => checkCommand(line, { own: 'probe', ownPane: '', tmuxEnv: `${s.sock},${s.pid},0`, socket: s.sock.split('/').pop() as string });
  /** End the extra sessions a test made, one by one (never kill-server). */
  const tidy = async (s: { T: (a: string[]) => Promise<string> }, names: string[]) => {
    for (const name of names) { try { await s.T(['kill-session', '-t', `=${name}`]); } catch { /* gone */ } }
  };

  it("'set -s exit-unattached on' ends the server at once when no client is attached; 'off' doesn't", async () => {
    const off = await throwaway();
    await off.risky(['set-option', '-s', 'exit-unattached', 'off']);
    await wait();
    expect(off.alive()).toBe(true);
    const s = await throwaway();
    expect(guardOn(s)('tmux set -s exit-unattached on')).toMatchObject({ refused: true, rule: 'tmux-ends-sessions' });
    expect(guardOn(s)('tmux set -s exit-unattached off')).toEqual({ refused: false });
    await s.risky(['set-option', '-s', 'exit-u', 'on']);
    await wait();
    expect(s.alive()).toBe(false);
  });

  it("'set -g destroy-unattached on' ends every session no client is attached to at once", async () => {
    const s = await throwaway();
    expect(guardOn(s)('tmux set -g destroy-unattached on')).toMatchObject({ refused: true, rule: 'tmux-ends-sessions' });
    await s.risky(['set-option', '-g', 'destroy-unattached', 'on']);
    await wait();
    expect(s.alive()).toBe(false);
  });

  it('moving the last window or pane of another session away, or unlink-window -k, ends that session', async () => {
    const s = await throwaway();
    const made = ['a1', 'a2', 'a3', 'a4'];
    try {
      for (const name of made) await s.risky(['new-session', '-d', '-s', name, 'sleep 600']);
      const g = guardOn(s);
      const cases: Array<[string, string[]]> = [
        ['a1', ['unlink-window', '-k', '-t', 'a1:0']],
        ['a2', ['move-window', '-s', 'a2:0', '-t', 'probe:5']],
        ['a3', ['join-pane', '-s', 'a3:0.0', '-t', 'probe:0']],
        ['a4', ['break-pane', '-s', 'a4:0.0', '-t', 'probe:']],
      ];
      for (const [name, args] of cases) {
        // The guard refuses it when the session is another CodeWorks session (cw-...), as from a session in that server.
        expect(g(`tmux ${args.join(' ').split(`${name}:`).join(`cw-${name}:`)}`), args.join(' ')).toMatchObject({ refused: true, rule: 'tmux-other-session' });
        await s.risky(args);
        await wait();
        await expect(s.T(['has-session', '-t', `=${name}`]), args.join(' ')).rejects.toBeTruthy();
      }
      expect(s.alive()).toBe(true);
    } finally { await tidy(s, made); }
  });

  it("knows a tmux server's process number from /proc, without being told", async () => {
    const s = await throwaway();
    const g = (line: string) => checkCommand(line, { own: '', ownPane: '', tmuxEnv: '', socket: s.sock.split('/').pop() as string });
    expect(g(`kill ${s.pid}`)).toMatchObject({ refused: true, rule: 'kill-tmux' });
    expect(g(`kill -9 ${s.pid}`)).toMatchObject({ refused: true, rule: 'kill-tmux' });
    expect(g(`kill ${process.pid}`)).toEqual({ refused: false });
    // Another server (its socket isn't the one the guard protects) is left alone.
    expect(checkCommand(`kill ${s.pid}`, { own: '', ownPane: '', tmuxEnv: '', socket: 'codeworks-test-none' })).toEqual({ refused: false });
    expect(s.alive()).toBe(true);
  });
});
