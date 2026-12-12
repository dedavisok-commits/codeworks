import { runCommand } from '../../lib/commandRunner.js';
import { SAFE_GIT } from '../../services/projects.js';

/** The commit the changes are measured against at the press (git rev-parse HEAD, in the sandbox: bubblewrap required). 'unknown' when it can't be read. */
export async function headCommit(cwd: string): Promise<string> {
  try {
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const r = await runCommand({ command: ['git', ...SAFE_GIT, 'rev-parse', 'HEAD'].map(q).join(' ') + ' 2>/dev/null', cwd, timeoutMs: 10_000, maxOutputBytes: 1024, sandbox: 'require', env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } });
    const h = r.output.trim();
    return r.ok && /^[0-9a-f]{40,64}$/.test(h) ? h : 'unknown';
  } catch { return 'unknown'; }
}
