import { execFile } from 'node:child_process';

/**
 * The Claude Code on this box: the answer of `claude --version` ("2.1.316 (Claude Code)"), or null when it isn't known.
 * The hook installer needs it to know which hook events this Claude Code understands (services/hookInstaller.ts
 * OPTIONAL_EVENTS).
 *
 * Asked without blocking the server: `claude --version` runs as a child process with a 5 second limit. Everything that must
 * answer at once reads the last answer (`claudeVersionCached`, null until the first one is in); `warmClaudeVersion` asks (at
 * start-up, and when a route needs a fresh one) and keeps the answer 10 minutes, a failure 1 minute. In tests the real
 * `claude` is never run: they hand in the answer with `setClaudeVersionRunner`.
 */
export type RunVersion = () => Promise<string>;
const OK_MS = 10 * 60_000;
const FAIL_MS = 60_000;
let cached: { at: number; value: string | null } | null = null;
let inflight: Promise<string | null> | null = null;
let runner: RunVersion | null = null;

const defaultRun: RunVersion = () => new Promise((resolve, reject) => {
  if (process.env.VITEST) { reject(new Error('the real claude is not run under test: use setClaudeVersionRunner')); return; }
  execFile('claude', ['--version'], { encoding: 'utf8', timeout: 5000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
});

/** Tests (and nothing else): the function that answers `claude --version`; null puts the real one back. */
export function setClaudeVersionRunner(run: RunVersion | null): void { runner = run; cached = null; inflight = null; }

/** The last answer, without asking (a stale one is still returned; null until the first answer or when it failed). */
export function claudeVersionCached(): string | null { return cached?.value ?? null; }

/** The answer, asking only when the last one is older than its keep time. Never rejects. */
export function warmClaudeVersion(now = Date.now()): Promise<string | null> {
  if (cached && now - cached.at < (cached.value ? OK_MS : FAIL_MS)) return Promise.resolve(cached.value);
  if (inflight) return inflight;
  const asked = (runner ?? defaultRun)()
    .then((out) => { const t = out.trim(); return /\d+\.\d+\.\d+/.test(t) ? t.split('\n')[0].slice(0, 80) : null; })
    .catch(() => null)
    .then((value) => { cached = { at: now, value }; inflight = null; return value; });
  inflight = asked;
  return asked;
}

/** Forget the answer (right after Claude Code was updated). */
export function forgetClaudeVersion(): void { cached = null; inflight = null; }
