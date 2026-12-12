import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

/**
 * A throwaway MariaDB server for a test file: its own data folder in the file's temp folder (mariadb-install-db), its own
 * socket, no network, stopped by stop(). Never the box's MariaDB or any database on it. `can` is false where the server
 * programs or bubblewrap aren't installed (the tests then skip).
 *
 * A test run that dies before its afterAll (a crashed worker, a stopped run) must not leave the server running: it is
 * watched by a small shell reading a pipe from the test process: when that process goes, however it goes (a crash
 * included), the pipe closes and the watcher stops the server. (setpriv --pdeathsig was tried: mariadbd outlived it.)
 * The test process's own exit stops it too.
 */
const MARIADBD = '/usr/sbin/mariadbd';
const INSTALL = '/usr/bin/mariadb-install-db';
const SH = '/bin/sh';
const has = (p: string) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } };
export const canRunMariadb = has(MARIADBD) && has(INSTALL) && has(SH) && has('/usr/bin/mariadb') && has('/usr/bin/mariadb-dump') && has('/usr/bin/bwrap');

export interface TestServer { base: string; sock: string; admin(sql: string): string; stop(): Promise<void> }

export async function startMariadb(): Promise<TestServer> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cwdb-'));
  const sock = path.join(base, 'sock');
  const data = path.join(base, 'data');
  execFileSync(INSTALL, ['--no-defaults', `--datadir=${data}`, '--auth-root-authentication-method=socket', '--skip-test-db', '--innodb-log-file-size=4M'], { stdio: 'ignore' });
  const server: ChildProcess = spawn(MARIADBD, ['--no-defaults', `--datadir=${data}`, `--socket=${sock}`, '--skip-networking', `--pid-file=${path.join(base, 'pid')}`,
    '--innodb-log-file-size=4M', '--innodb-buffer-pool-size=8M', `--log-error=${path.join(base, 'err.log')}`], { stdio: 'ignore' });
  // The watcher: it waits for the end of its input (this process gone), then stops the server.
  const watcher = spawn(SH, ['-c', 'read _ ; kill -TERM "$1"', 'cw-mariadb-watch', String(server.pid)], { stdio: ['pipe', 'ignore', 'ignore'] });
  watcher.unref();
  (watcher.stdin as unknown as { unref?: () => void } | null)?.unref?.();
  const onExit = () => { try { watcher.kill('SIGKILL'); } catch { /* gone */ } try { server.kill('SIGKILL'); } catch { /* gone */ } };
  process.once('exit', onExit);
  for (let i = 0; i < 150 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 200));
  if (!fs.existsSync(sock)) { onExit(); process.off('exit', onExit); }
  if (!fs.existsSync(sock)) throw new Error(`the throwaway MariaDB didn't start: ${fs.readFileSync(path.join(base, 'err.log'), 'utf8').slice(-2000)}`);
  const me = os.userInfo().username;
  return {
    base, sock,
    admin: (sql: string) => execFileSync('mariadb', ['--no-defaults', `--socket=${sock}`, `--user=${me}`, '-e', sql], { encoding: 'utf8' }),
    stop: async () => {
      watcher.kill('SIGKILL');
      const gone = new Promise((r) => server.once('exit', r));
      server.kill('SIGTERM');
      await Promise.race([gone, new Promise((r) => setTimeout(r, 15_000))]);
      server.kill('SIGKILL');
      process.off('exit', onExit);
    },
  };
}
