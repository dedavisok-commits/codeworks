import crypto from 'node:crypto';
import path from 'node:path';

/**
 * Error inbox: turning log lines, journal entries and failed commands into error records. Pure and
 * unit-tested; server/src/services/errorInbox.ts does the reading and storing.
 */

export type ErrorSource =
  | 'php'
  | 'apache'
  | 'mysql'
  | 'browser'
  | 'test'
  | 'build'
  | 'android'
  | 'security'
  | 'ci';
export interface ErrorRecord {
  source: ErrorSource;
  project: string;
  level: string;
  message: string;
  file?: string;
  line?: number;
  url?: string;
  /** The raw line(s) it came from (masked before storing). */
  sample: string;
}

export interface ApacheLine { module: string; level: string; client?: string; message: string; referer?: string }

/** `[Sat Oct 10 19:15:40.032481 2026] [php:warn] [pid 1:tid 1] [client 1.2.3.4:5] message, referer: http://…` */
export function parseApacheLine(line: string): ApacheLine | null {
  const m = /^\[[^\]]+\] \[([\w-]*):(\w+)\] \[pid [^\]]+\](?: \[client ([^\]]+)\])? (.*)$/.exec(line.trimEnd());
  if (!m) return null;
  let message = m[4];
  let referer: string | undefined;
  const r = /, referer: (\S+)$/.exec(message);
  if (r) { referer = r[1]; message = message.slice(0, r.index); }
  return { module: m[1], level: m[2], client: m[3], message, referer };
}

const SEVERE = new Set(['error', 'crit', 'alert', 'emerg']);
/** Apache's "client denied by server configuration" is access control doing its job, not a bug. */
const APACHE_NOISE = /\bAH(01630|01797|10244|00126|00127|01276)\b/; // + bad request URIs echoed back, directory listing refused
/** A PHP app may log failed logins on purpose (app error_log() lines). */
const APP_NOISE = /^AUTH FAIL\b/;
const APP_ERRORISH = /uncaught|exception|fatal|\berror\b|failed|SQLSTATE|mysqli_sql/i;

/** Which Apache lines are errors worth an entry: severe ones, PHP's own messages, and app-logged failures. */
export function keepApache(a: ApacheLine): ErrorSource | null {
  if (a.module === 'php') {
    if (/^PHP /.test(a.message)) return 'php';
    return APP_ERRORISH.test(a.message) && !APP_NOISE.test(a.message) ? 'php' : null; // error_log() from the app
  }
  if (!SEVERE.has(a.level) || APACHE_NOISE.test(a.message)) return null;
  return 'apache';
}

/** file:line named in a PHP or app message: "in /x.php on line 47", "in /x.php:186", "/x.php(12)". */
export function phpLocation(msg: string): { file?: string; line?: number } {
  const m = / in (\/\S+?\.\w+) on line (\d+)/.exec(msg) ?? / in (\/\S+?\.\w+):(\d+)/.exec(msg) ?? /(\/\S+?\.php)\((\d+)\)/.exec(msg);
  return m ? { file: m[1], line: Number(m[2]) } : {};
}

/** A PHP app may append the request to its own error lines: "... in /x/db.php:186 [/api/api_wo.php]". */
export function appUrl(msg: string): string | undefined {
  return /\[(\/[^\]\s]*)\]\s*$/.exec(msg)?.[1];
}

/** Query values in URLs can hold tokens or personal data: keep the names, drop the values. */
export function maskUrl(u: string): string {
  return u.replace(/([?&][^=&#\s]+)=[^&#\s]*/g, '$1=…').replace(/\/\/[^/@\s]+@/, '//…@');
}

/** A MariaDB journal MESSAGE → level and text, or null for notes and connection chatter. */
export function parseMariadb(msg: string): { level: string; message: string } | null {
  const m = /^\d{4}-\d\d-\d\d\s+\d\d?:\d\d:\d\d\s+\d+\s+\[(ERROR|Warning)\]\s+(.*)$/.exec(msg.trim());
  if (!m) return null;
  if (/Aborted connection|Aborted connecting|Access denied for user/i.test(m[2])) return null;
  return { level: m[1] === 'ERROR' ? 'error' : 'warn', message: m[2] };
}

/** Test and build commands (only these count as "failed while Claude was working"; a grep with no match doesn't). */
export function commandKind(cmd: string): 'test' | 'build' | null {
  const k = commandKinds(cmd);
  return k.has('test') ? 'test' : k.has('build') ? 'build' : null;
}

/** Every kind of command in a chain (a && b; c | d), by its program and first arguments only: `grep vitest` isn't a test run. */
export function commandKinds(cmd: string): Set<'test' | 'build'> {
  const found = new Set<'test' | 'build'>();
  for (let part of cmd.split(/&&|\|\||;|\||\n/)) {
    part = part.trim().replace(/^(\w+=\S*\s+)+/, '').replace(/^(sudo|time|env|nice|timeout\s+\S+)\s+/, '');
    const inner = /^(?:bash|sh)\s+-c\s+(["'])([\s\S]*)\1$/.exec(part);
    if (inner) { for (const k of commandKinds(inner[2])) found.add(k); continue; }
    const p = part.replace(/^(npx|bunx|pnpm( exec)?|yarn)\s+/, '');
    if (/^(vitest|jest|mocha|phpunit|pytest|playwright test)\b|^npm (run )?test\b|^(go|cargo) test\b|^composer test\b|^bun test\b|^(vendor\/bin\/)?phpunit\b/.test(p)) found.add('test');
    else if (/^(tsc|eslint)\b|^npm run (build|check|lint|typecheck)\b|^(vite|go|cargo) build\b|^make\b|^php -l\b|^composer install\b|^(bash\s+)?(\.\/)?scripts\/(check|deploy)\.sh\b/.test(p)) found.add('build');
  }
  return found;
}

/** A test runner's line for a test that passed (✓ title, PASS file, ok package): never the failure, even if its title says "error". */
const PASS_LINE = /^\s*(?:[✓✔√]|PASS\b|ok\s)/;
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

/**
 * The tests in the output passed: a runner's summary counts passes and nothing failed (Playwright "2 passed", Vitest
 * "Tests 641 passed", Jest and pytest "2 passed"). A chain that still exits non-zero failed in another step (a `git stash pop` after a passing Playwright run showed up as a failed test).
 */
export function testsPassed(output: string): boolean {
  const out = stripAnsi(output);
  return /\b\d+ passed\b/.test(out) && !/\b[1-9]\d* (?:failed|interrupted|errors?|timed out)\b/i.test(out) && !out.split('\n').some((l) => /^\s*(?:[✘×✗]|FAIL\b)/.test(l));
}

/** A build step's own failure, by the tools' wording (not a bare "error:", which git and other commands print too). */
export function buildFailed(output: string): boolean {
  return /error TS\d+|npm ERR!|error during build|Build failed|make(?:\[\d+\])?: \*\*\*|Parse error|✖ \d+ problems?|error\[E\d+\]|could not compile|ERROR in |CHECK FAILED|did not become healthy/.test(stripAnsi(output));
}

const SRC = /((?:\.{0,2}\/)?(?:[\w@.-]+\/)*[\w@.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|php|py|vue|svelte|css|scss|go|rs|java|rb|sh)):(\d+)/;
const TSC = /((?:\.{0,2}\/)?(?:[\w@.-]+\/)*[\w@.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte))\((\d+),\d+\)/; // tsc without a TTY: file(12,3)

/** Folders a command ran in: its cwd, every `cd <dir>` in it, and the folders scripts/check.sh steps into. */
export function commandDirs(cmd: string, cwd: string): string[] {
  const dirs = [cwd];
  for (const m of cmd.matchAll(/\bcd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g)) dirs.push(path.resolve(cwd, m[1].replace(/^["']|["']$/g, '')));
  if (/scripts\/check\.sh/.test(cmd)) for (const d of ['server', 'web', 'mods/codeworks-bridge']) dirs.push(path.resolve(cwd, d));
  return [...new Set(dirs)];
}

/** A failed Bash call's output (`Exit code N\n...`) → the line that says what failed, and the first file:line in it. */
export function commandFailure(output: string, cwd: string, dirs: string[] = [cwd], exists: (p: string) => boolean = () => true): { message: string; file?: string; line?: number } {
  const lines = output.split('\n').map((l) => stripAnsi(l).trimEnd()).filter((l) => l.trim() && !/^Exit code \d+$/.test(l.trim()) && !PASS_LINE.test(l));
  const pick = lines.find((l) => /(error TS\d+|\bFAIL\b|✘|×|Error:|AssertionError|Exception|Traceback|failed|\berror\b)/i.test(l)) ?? lines[0] ?? 'Command failed';
  const loc = lines.map((l) => SRC.exec(l) ?? TSC.exec(l)).find((m) => m && !/node_modules/.test(m[1]));
  const out: { message: string; file?: string; line?: number } = { message: pick.trim().slice(0, 300) };
  if (loc) {
    // A relative path is relative to wherever the command had cd'd: the first folder where the file exists.
    out.file = path.isAbsolute(loc[1]) ? loc[1] : (dirs.map((d) => path.resolve(d, loc[1])).find(exists) ?? path.resolve(cwd, loc[1]));
    out.line = Number(loc[2]);
  }
  return out;
}

/** The message with what changes between occurrences taken out, so the same error 50 times is one entry. */
export function normalizeMessage(msg: string): string {
  return msg
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, 'U')
    .replace(/'([^']*)'|"([^"]*)"/g, (m, a, b) => (/^[\w.$-]{1,64}$/.test(a ?? b ?? '') ? m : "'…'")) // keep 'BinLocation', blank free text
    .replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{8,}\b/gi, 'H')
    .replace(/\d+(\.\d+)?/g, 'N')
    .replace(/\s+/g, ' ').trim().slice(0, 400);
}

export function fingerprint(r: Pick<ErrorRecord, 'source' | 'project' | 'file' | 'line' | 'message' | 'url'>): string {
  // Apache's own messages name request paths: one entry per kind of problem, not per path.
  const msg = r.source === 'apache' ? r.message.replace(/\/[^\s,:()'"]*/g, '/…') : r.message;
  // No file:line (a browser error without a stack): the page it happened on tells two bugs apart.
  let where = r.file ?? '';
  if (!where && r.url) { try { where = new URL(r.url, 'http://x').pathname; } catch { /* keep '' */ } }
  return crypto.createHash('sha1').update([r.source, r.project, where, r.line ?? '', normalizeMessage(msg)].join('|')).digest('hex');
}
