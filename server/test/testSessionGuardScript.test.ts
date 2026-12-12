import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// scripts/test-session-guard.sh (./scripts/check.sh wraps each test suite in it), run for real against a scratch tmux
// server that stands in for CodeWorks' live one (CODEWORKS_GUARD_LIVE_SOCKET), never the live socket itself.
// What it must tell apart: a session the tests started (their marks) from someone's own that started while they ran.
// Someone's own may quote a test's temp path on its command line (a helper's start prompt quoting a failing test's
// path, say): that never makes it the tests'.

const GUARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/test-session-guard.sh');
const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const SCRATCH = `cw-sgtest-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
/** tmux as the guard reads the live socket: no TMUX, no TMUX_TMPDIR. */
const tmuxEnv = () => { const e = { ...process.env }; delete e.TMUX; delete e.TMUX_TMPDIR; return e; };
const made: string[] = [];
/** A folder named as test-temp-guard.sh names a check step's own (/tmp/cwcheck-XXXXXX): the guard's RUN_TMP. */
const runTmp = () => { const d = fs.mkdtempSync('/tmp/cwcheck-'); made.push(d); return d; };
const sessions: string[] = [];

/** A PATH with nothing of the test run's in it (the configs put the claude stand-in's cwrun- folder first). */
const plainPath = () => (process.env.PATH ?? '').split(':').filter((d) => d && !/\/cwrun-|\/cwcheck-/.test(d)).join(':');

/** The scratch server, started with a bare environment: as the live CodeWorks' server, it carries no test marks. */
function startScratchServer(): void {
  execFileSync('env', ['-i', `PATH=${plainPath()}`, `HOME=${process.env.HOME}`, 'tmux', '-f', '/dev/null', '-L', SCRATCH, 'new-session', '-d', '-s', 'base', '-c', '/', 'sleep', '300'], { stdio: 'ignore' });
  sessions.push('base');
}

/** Run the guard around a command that adds a session to the scratch server, as CodeWorks would while a suite runs. */
function guardAround(tmp: string, session: string, newSessionArgs: string[]) {
  sessions.push(session);
  const env: NodeJS.ProcessEnv = { ...tmuxEnv(), TMPDIR: tmp, CODEWORKS_GUARD_LIVE_SOCKET: SCRATCH };
  delete env.CODEWORKS_SESSION_GUARD;
  // tmux gives a new session the PATH of the client that asks for it: the live CodeWorks' has nothing of a test run's.
  const r = spawnSync('bash', [GUARD, 'env', `PATH=${plainPath()}`, 'tmux', '-L', SCRATCH, 'new-session', '-d', '-s', session, ...newSessionArgs], { encoding: 'utf8', env, timeout: 60_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

afterAll(() => {
  // Only this file's sessions are ended; with the last one gone the scratch server ends by itself.
  for (const s of sessions) spawnSync('tmux', ['-L', SCRATCH, 'kill-session', '-t', `=${s}`], { env: tmuxEnv(), stdio: 'ignore' });
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
  if (hasTmux && process.getuid) {
    const socket = path.join('/tmp', `tmux-${process.getuid()}`, SCRATCH);
    for (let i = 0; i < 40; i++) {
      if (spawnSync('tmux', ['-L', SCRATCH, 'list-sessions'], { env: tmuxEnv(), stdio: 'ignore' }).status !== 0) { fs.rmSync(socket, { force: true }); break; }
      spawnSync('sleep', ['0.05']);
    }
  }
});

describe.skipIf(!hasTmux)('scripts/test-session-guard.sh on a scratch "live" socket', () => {
  it('a session someone else started that quotes the run\'s temp path on its command line is someone\'s own, not the tests\'', () => {
    startScratchServer();
    const tmp = runTmp();
    const quoted = `${tmp}/cwrun-XyZ789/server/test/failing.test.ts`;
    // The pane's program is a shell whose command line names the path; its environment and folder are the server's own.
    const r = guardAround(tmp, 'helper', ['-c', '/', '--', 'sh', '-c', 'sleep 300; :', 'sh', quoted]);
    expect(r.out).toMatch(/a new session appeared on CodeWorks' live tmux socket while the tests ran, without the tests' marks \(someone's own\): helper/);
    expect(r.out).not.toMatch(/the tests started a session on CodeWorks' live tmux socket/);
    expect(r.code).toBe(0);
  });

  it('a session whose working folder is in the run\'s temp folder is still the tests\'', () => {
    const tmp = runTmp();
    const r = guardAround(tmp, 'leak', ['-c', tmp, '--', 'sleep', '300']);
    expect(r.out).toMatch(/the tests started a session on CodeWorks' live tmux socket: leak/);
    expect(r.code).toBe(1);
  });
});
