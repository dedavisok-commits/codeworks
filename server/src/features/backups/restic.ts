import { spawn } from 'node:child_process';
import fs from 'node:fs';

/**
 * Running restic (BSD 2-Clause; https://restic.net) for Backups. restic is a fixed program CodeWorks installs at a
 * pinned version (deploy/install/steps/170-restic.*), never one a project names, so it runs straight, the way restore points
 * run git: no shell, a time limit (SIGINT at the limit, its whole process group killed 30 s later), and an environment of only what restic
 * needs (the repository, the password file, the bucket keys, its cache, a scratch HOME): nothing of CodeWorks' own
 * environment, no proxy or loader variables. Its output never goes to a session; what reaches the browser is masked first
 * (backup.ts). CodeWorks never downloads restic while it runs.
 */

/** Where restic is looked for, in order (the install step puts it in /usr/local/bin). Tests set `bin`. */
export const resticDeps = {
  bin: (): string | null => {
    for (const p of ['/usr/local/bin/restic', '/usr/bin/restic']) { try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ } }
    return null;
  },
};

export interface RunResult { code: number; stdout: string; stderr: string; timedOut: boolean }

/** The most output kept from one run (restic's own messages; a long listing is read line by line through onLine instead). */
const OUT_MAX = 1024 * 1024;
/** After SIGINT at the time limit, how long restic has to stop before its whole process group is killed. */
export const KILL_AFTER_MS = 30_000;

/** `opts.signal` aborting stops restic the same way as the time limit (Backups turned off: service.ts). */
export function runRestic(args: string[], env: Record<string, string>, opts: { timeoutMs: number; onLine?: (line: string) => void; signal?: AbortSignal }): Promise<RunResult> {
  const bin = resticDeps.bin();
  if (!bin) return Promise.resolve({ code: 127, stdout: '', stderr: 'restic is not installed on this server.', timedOut: false });
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', rest = '', timedOut = false;
    // At the limit: SIGINT first (restic then removes its own lock and stops cleanly), the whole group killed 30 s later.
    const signal = (sig: NodeJS.Signals) => { try { process.kill(-child.pid!, sig); } catch { /* gone */ } };
    let hard: NodeJS.Timeout | null = null;
    const halt = () => { if (hard) return; signal('SIGINT'); hard = setTimeout(() => signal('SIGKILL'), KILL_AFTER_MS); };
    const timer = setTimeout(() => { timedOut = true; halt(); }, opts.timeoutMs);
    const onAbort = () => halt();
    if (opts.signal?.aborted) halt(); else opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => { clearTimeout(timer); if (hard) clearTimeout(hard); opts.signal?.removeEventListener('abort', onAbort); };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      if (opts.onLine) {
        const lines = (rest + d).split('\n');
        rest = lines.pop() ?? '';
        for (const l of lines) opts.onLine(l);
      } else if (stdout.length < OUT_MAX) stdout += d;
    });
    child.stderr.on('data', (d: string) => { if (stderr.length < OUT_MAX) stderr += d; });
    child.on('error', (e) => { done(); resolve({ code: 127, stdout, stderr: e.message, timedOut }); });
    child.on('close', (code) => {
      done();
      if (opts.onLine && rest) opts.onLine(rest);
      resolve({ code: code ?? 1, stdout, stderr, timedOut });
    });
  });
}
