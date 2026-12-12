import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseLoadavg, parseMeminfo, parseUptime } from '../system.js';
import { create as createToken, take as takeToken } from './tokens.js';
import { boxName } from '../../lib/owner.js';
import { profile } from '../../profile/index.js';

/**
 * The this server column of the Control tab: a read-only overview of the box (host, load, memory, disks, LVM snapshots,
 * Tailscale, firewall, services, certificates, cron) and two changes the owner can make, each only after a preview and a
 * confirm: restart a service from a short allowlist, and take a snapshot (the same script as `sudo snap`).
 *
 * Every program runs through execFile (argument arrays, no shell) with a timeout, and only when checkCommand() allows
 * that exact shape: a fixed list of programs, and for sudo (always -n, so it never waits for a password) a fixed list
 * of exact commands. Removing snapshots, rolling back, firewall changes and restarting CodeWorks, SSH or Tailscale are
 * not possible from here at all. Secret-looking text (cron lines, command output) is masked before it leaves.
 */

/* ---------------------------------------- constants ---------------------------------------- */

export const VG = 'ubuntu-vg';
/** The device of the root LV that `snap` snapshots; only filesystems on it are covered by snapshots (not the data disk). */
export const ROOT_LV_DEVICE = '/dev/mapper/ubuntu--vg-ubuntu--lv';
export const SNAP_SCRIPT = '/usr/local/bin/snap';
/** A snapshot this full gets a warning (the snap script warns at 70%; at 80% it is shown as critical). */
export const WARN_PCT = 70;

/** Services the owner may restart from the Control tab. Nothing else, ever. */
export const RESTARTABLE: readonly string[] = ['apache2.service', 'mariadb.service', ...profile().extraRestartableUnits];
/** Never restartable from here, with the reason shown to the owner. */
export const NEVER_RESTART: Readonly<Record<string, string>> = {
  'codeworks.service': 'This is CodeWorks itself; restarting it from this page would cut the page off. Restart it from a terminal.',
  'ssh.service': 'Restarting SSH from here could lock you out of remote access. Use a terminal.',
  'sshd.service': 'Restarting SSH from here could lock you out of remote access. Use a terminal.',
  'tailscaled.service': 'Restarting Tailscale from here could cut remote access over the tailnet. Use a terminal.',
};
/** Units shown in the overview, in this order (patterns are systemd globs). */
export const UNIT_PATTERNS = ['codeworks.service', 'apache2.service', 'mariadb.service', ...profile().extraUnitGlobs.map((g) => `${g}.service`), 'openclaw*.service', 'tailscaled.service', 'ssh.service', 'cron.service', 'docker.service'];

const OVERVIEW_TTL = 15_000;
/** sudo probes are cached longer: each sudo run adds lines to the auth log, and these change slowly. */
const SNAPSHOT_TTL = 60_000;
const FIREWALL_TTL = 5 * 60_000;
const CERT_TTL = 10 * 60_000;
const PROBE_MS = 1_500;
const RESTART_MS = 120_000;
const SNAP_MS = 180_000;

/** The only programs this module runs, by absolute path (the service's PATH has no /usr/sbin). */
export const PROGRAMS = {
  sudo: '/usr/bin/sudo',
  systemctl: '/usr/bin/systemctl',
  df: '/usr/bin/df',
  tailscale: '/usr/bin/tailscale',
  openssl: '/usr/bin/openssl',
  crontab: '/usr/bin/crontab',
} as const;
export type Program = keyof typeof PROGRAMS;

/** What sudo may run (always as `sudo -n <path> ...`), each with an exact argument shape in checkCommand(). */
export const SUDO = {
  lvs: '/usr/sbin/lvs',
  ufw: '/usr/sbin/ufw',
  openssl: '/usr/bin/openssl',
  apache2ctl: '/usr/sbin/apache2ctl',
  systemctl: '/usr/bin/systemctl',
  snap: SNAP_SCRIPT,
} as const;

export const DF_ARGS = ['-B1', '--output=source,fstype,size,used,avail,pcent,target', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'squashfs', '-x', 'overlay', '-x', 'efivarfs'];
export const LVS_ARGS = ['--noheadings', '--units', 'b', '--nosuffix', '--separator', '|', '-o', 'lv_name,lv_size,data_percent,lv_time,origin,lv_attr,vg_free,vg_size', VG];
export const LIST_UNITS_ARGS = ['list-units', '--type=service', '--all', '--no-legend', '--plain', '--output=json'];
export const SHOW_PROPS = 'Id,LoadState,ActiveState,SubState,Description,ActiveEnterTimestamp,StateChangeTimestamp,TriggeredBy';
const SHOW_ARGS = ['show', '-p', SHOW_PROPS, '--timestamp=unix'];
const X509_ARGS = ['x509', '-noout', '-enddate', '-subject', '-in'];
const UNIT_RE = /^[A-Za-z0-9@._-]{1,120}\.service$/;
const UNIT_GLOB_RE = /^[A-Za-z0-9@._*-]{1,120}\.service$/;

/* ---------------------------------------- types ---------------------------------------- */

export interface RunResult { code: number; stdout: string; stderr: string; timedOut?: boolean; missing?: boolean; refused?: boolean }
export type Runner = (prog: Program, args: string[], timeoutMs: number) => Promise<RunResult>;
export interface TokenStoreLike { create(payload: unknown): string; take(token: unknown): unknown }
export interface BoxPaths { proc: string; osRelease: string; sitesEnabled: string; apacheRoot: string; codeworksTls: string; cronD: string; snapScript: string }
export interface BoxDeps { run: Runner; tokens: TokenStoreLike; paths: BoxPaths; now(): number; hostname(): string; cores(): number; user(): string }

export interface BoxDisk { mount: string; fs: string; size: number; used: number; avail: number; pct: number; coveredBySnapshots: boolean }
export interface BoxSnapshot { name: string; origin: string; size: number; pct: number | null; createdAt: number | null; invalid: boolean; removeCommand: string }
export interface BoxSnapshots { available: boolean; reason?: string; items: BoxSnapshot[]; warning?: string; vg: string; vgFree: number | null; vgSize: number | null; snapSize: number | null }
export interface BoxPeer { name: string; dns: string; ip: string; os: string; online: boolean; lastSeen: number | null }
export interface BoxTailscale { available: boolean; reason?: string; state?: string; self: { name: string; dns: string; ip: string } | null; peers: BoxPeer[] }
export interface BoxFirewall { available: boolean; reason?: string; active: boolean | null; summary: string }
export interface BoxService { unit: string; description: string; load: string; active: string; sub: string; since: number | null; restartable: boolean; reloadable?: boolean; note?: string; triggeredBy?: string }
export interface BoxCert { name: string; file: string; notAfter: number | null; daysLeft: number | null; sites: string[]; error?: string }
export interface BoxCron { source: string; schedule: string; user: string; command: string; note?: string }
export interface BoxOverview {
  at: number;
  host: string;
  os: string;
  uptime: number;
  load: [number, number, number];
  cpu: { cores: number; model: string };
  mem: { total: number; used: number; avail: number; swapTotal: number; swapUsed: number };
  disks: BoxDisk[];
  snapshots: BoxSnapshots;
  tailscale: BoxTailscale;
  firewall: BoxFirewall;
  services: BoxService[];
  certs: BoxCert[];
  cron: BoxCron[];
}

export class BoxError extends Error {
  constructor(public statusCode: number, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

/* ---------------------------------------- command allowlist ---------------------------------------- */

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Certificate paths that must never be read: anything under /etc/ssl/private, or anything named like a key. */
export function forbiddenCertPath(file: string): boolean {
  const p = path.resolve(file);
  return p === '/etc/ssl/private' || p.startsWith('/etc/ssl/private/') || /key/i.test(path.basename(p));
}

function x509Check(args: readonly string[]): string | null {
  if (args.length !== X509_ARGS.length + 1 || !same(args.slice(0, X509_ARGS.length), X509_ARGS)) return 'openssl: only "x509 -noout -enddate -subject -in <cert>"';
  const file = args[X509_ARGS.length];
  if (!path.isAbsolute(file) || path.normalize(file) !== file) return 'openssl: the certificate path must be absolute and normalised';
  if (forbiddenCertPath(file)) return 'openssl: private keys are never read';
  return null;
}

/**
 * null when CodeWorks may run `prog args`, else why not. Every command this module issues goes through here first
 * (the real runner refuses anything else before spawning), so this function IS the list of what the Control tab can
 * do on the box.
 */
export function checkCommand(prog: string, args: readonly string[]): string | null {
  if (!Object.hasOwn(PROGRAMS, prog)) return `${prog} is not a program the Control tab runs`;
  if (args.some((a) => typeof a !== 'string' || a.includes('\0'))) return 'bad argument';
  switch (prog as Program) {
    case 'df': return same(args, DF_ARGS) ? null : 'df: unexpected arguments';
    case 'tailscale': return same(args, ['status', '--json']) ? null : 'tailscale: only "status --json"';
    case 'crontab': return same(args, ['-l']) ? null : 'crontab: only "-l"';
    case 'openssl': return x509Check(args);
    case 'systemctl': {
      if (same(args.slice(0, LIST_UNITS_ARGS.length), LIST_UNITS_ARGS)) return args.slice(LIST_UNITS_ARGS.length).every((u) => UNIT_GLOB_RE.test(u)) ? null : 'systemctl list-units: bad unit pattern';
      if (same(args.slice(0, SHOW_ARGS.length), SHOW_ARGS)) {
        const units = args.slice(SHOW_ARGS.length);
        return units.length > 0 && units.every((u) => UNIT_RE.test(u)) ? null : 'systemctl show: bad unit name';
      }
      return 'systemctl: only list-units and show (restarts go through sudo with an allowlisted unit)';
    }
    case 'sudo': {
      if (args[0] !== '-n') return 'sudo must run with -n (never waiting for a password)';
      const [target, ...rest] = args.slice(1);
      switch (target) {
        case SUDO.lvs: return same(rest, LVS_ARGS) ? null : 'lvs: unexpected arguments';
        case SUDO.ufw: return same(rest, ['status', 'verbose']) ? null : 'ufw: only "status verbose"';
        case SUDO.openssl: return x509Check(rest);
        case SUDO.apache2ctl: return same(rest, ['configtest']) ? null : 'apache2ctl: only "configtest"';
        case SUDO.systemctl: {
          const unit = rest[rest.length - 1] ?? '';
          const ok = ((same(rest, ['restart', unit]) || same(rest, ['restart', '--no-block', unit])) && RESTARTABLE.includes(unit))
            || (same(rest, ['reload', unit]) && RELOADABLE.includes(unit));
          return ok ? null : 'systemctl via sudo: only "restart" of an allowlisted service, or "reload" of Apache';
        }
        case SUDO.snap: return rest.length === 0 ? null : 'snap takes no arguments';
        default: return `sudo ${target ?? ''}: not allowed`;
      }
    }
  }
  return 'not allowed';
}

const CHILD_ENV = { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' };

/** The real runner: checkCommand() first (refused commands never spawn), then execFile with a timeout. */
export const execRunner: Runner = (prog, args, timeoutMs) => new Promise<RunResult>((resolve) => {
  const refused = checkCommand(prog, args);
  if (refused) { resolve({ code: -1, stdout: '', stderr: refused, refused: true }); return; }
  execFile(PROGRAMS[prog], args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: CHILD_ENV, encoding: 'utf8' }, (err, stdout, stderr) => {
    const e = err as (Error & { code?: number | string; killed?: boolean }) | null;
    // No exit code means it never ran or was killed (timeout): say why when the program printed nothing.
    const why = e && typeof e.code !== 'number' ? e.message : '';
    resolve({
      code: !e ? 0 : typeof e.code === 'number' ? e.code : -1,
      stdout: String(stdout ?? ''),
      stderr: String(stderr ?? '') || why,
      timedOut: !!e?.killed,
      missing: e?.code === 'ENOENT',
    });
  });
});

/* ---------------------------------------- secrets ---------------------------------------- */

const SECRETY = '(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth(?:orization)?|credentials?|cookie|session[_-]?id|signature|webhook|conn(?:ection)?[_-]?str(?:ing)?)';
// Short names (pwd, pw, key, sig, dsn) only count as whole words of a name (MYSQL_PWD, api.key, --sig), so keyboard, monkey,
// signal and assign stay readable. A camelCase name (apiKey, showPw) is caught by CAMEL_HEAD, which is case-sensitive.
const SHORT = '(?:pwd|pw|keys?|sig|dsn)';
const SHORT_WORD = `(?<![A-Za-z0-9])${SHORT}(?![A-Za-z])`;
const VALUE = `••••|"(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^\\s&;"'|]+`;
// The name-and-value rules below read the text in two steps (find a name and its separator, test the name, then read the
// value) instead of one big pattern with a lazy prefix: a line of 4,000 repeated secret words (token×800, "key."×1000)
// took seconds with the one-pattern form, and this form reads each character a few times at most (hiding secrets must never make CodeWorks hang).
export const NAME_SECRET = new RegExp(`${SECRETY}|${SHORT_WORD}`, 'i');
const CAMEL_NAME = /^[a-z][A-Za-z0-9]*(?:Key|Pwd|Pw|Sig|Dsn)(?![a-z])/;
const NAMED_HEAD = /(?<![\w.-])([\w.-]+)["']?\s*(?:=>|[=:])\s*/g; // name, then = : or => (PHP arrays: "password" => "x")
const CAMEL_HEAD = /(?<![A-Za-z0-9_])([a-z][A-Za-z0-9]*)["']?\s*(?:=>|[=:])\s*/g;
const FLAG_HEAD = /(?<!\S)--?([\w-]+)\s+/g;
const NAMED_VALUE_AT = new RegExp(VALUE, 'y');
const FLAG_VALUE_AT = /••••|"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'-]\S*/y;
// A file name with a line number (src/lib/key.ts:42:13, AuthController.php:142) names a file, not a secret.
const CODE_FILE = /\.(?:tsx?|jsx?|mjs|cjs|php|kts?|java|py|rb|go|rs|c|cc|cpp|h|hpp|cs|swift|m|scala|sh|vue|svelte|md|json|ya?ml|txt|log|css|html?|xml|sql|lua|pl|dart|gradle|properties|ini|conf|toml)$/i;

/** Names that sit next to a plain number on purpose: file:line:column, and Android's "sig: 11 (SIGSEGV)". */
function notASecret(name: string, head: string, value: string, after: string): boolean {
  if (/^\s*\(SIG[A-Z0-9]+\)/.test(after) && /^\d+$/.test(value)) return true;
  return /[:]$/.test(head) && CODE_FILE.test(name) && /^\d+(?::\d+)*[)\],.]*$/.test(value);
}

/**
 * Find "name <separator>", test the name, then hide the value after it. `headRe` is global with the name in group 1,
 * `valueRe` is sticky. A name that is not secret-sounding is skipped without reading its value (so password=… inside
 * foo=password=abc is still found).
 */
function maskByName(s: string, headRe: RegExp, nameOk: (name: string) => boolean, valueRe: RegExp, skip?: (name: string, head: string, value: string, after: string) => boolean): string {
  let out = '';
  let last = 0;
  headRe.lastIndex = 0;
  for (let m = headRe.exec(s); m; m = headRe.exec(s)) {
    const headEnd = m.index + m[0].length;
    if (!nameOk(m[1])) continue;
    valueRe.lastIndex = headEnd;
    const v = valueRe.exec(s);
    if (!v) continue;
    const valueEnd = headEnd + v[0].length;
    if (skip?.(m[1], m[0], v[0], s.slice(valueEnd, valueEnd + 24))) continue;
    out += `${s.slice(last, headEnd)}••••`;
    last = valueEnd;
    headRe.lastIndex = valueEnd;
  }
  return last ? out + s.slice(last) : s;
}
const ANY_ARG = `("(?:[^"\\\\]|\\\\.)*"|'[^']*'|\\S+)`;

/** Hosts whose URL path is the secret (the path is the login): everything after the marked part is hidden. */
const PATH_SECRETS: RegExp[] = [
  /(\bhooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/)[^\s"'<>?#]+/gi, // Slack incoming webhooks
  /(\bdiscord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/)[^\s"'<>?#]+/gi, // Discord webhooks (id/token)
  /(\bapi\.telegram\.org\/(?:file\/)?bot)[^\s"'<>/?#]+/gi, // Telegram bot URL (the bot token follows "bot")
  /(\b(?:hc-ping\.com|nosnch\.in|ntfy\.sh|healthchecks\.io\/ping|cronitor\.link\/p|hooks\.zapier\.com\/hooks\/catch|maker\.ifttt\.com\/use|(?:outlook|[\w-]+\.webhook)\.office\.com\/webhook\w*)\/)[^\s"'<>?#]+/gi, // ping / webhook URLs
  /(\bmaker\.ifttt\.com\/trigger\/[^\s/]+\/(?:json\/)?with\/key\/)[^\s"'<>?#]+/gi,
  /(\/(?:webhooks?|api\/push)\/)[^\s"'<>?#]+/gi, // any /webhook/… (Uptime Kuma /api/push/…)
  /(\/ping\/)(?=[0-9a-f]{8}-[0-9a-f]{4}-)[^\s"'<>?#]+/gi, // self-hosted healthchecks /ping/<uuid>
];

const HEXISH = /^[0-9a-f]+$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A token-shaped piece of a URL path: long, letters and digits, at most one hyphen, not a hash or a UUID. */
function tokenSegment(seg: string): boolean {
  if (/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(seg)) return true; // Telegram-style id:token
  if (seg.length < 24 || !/^[A-Za-z0-9_-]+$/.test(seg) || UUID.test(seg) || HEXISH.test(seg)) return false;
  return /[A-Za-z]/.test(seg) && /\d/.test(seg) && (seg.match(/-/g) ?? []).length <= 1;
}

/** Hide token-shaped segments inside the path of every URL in the text (https://host/…/<token>/…). */
function maskUrlPaths(text: string): string {
  return text.replace(/\b(https?:\/\/[^\s/?#"'<>]+)(\/[^\s?#"'<>]*)/gi, (_m, host: string, path: string) =>
    host + path.split('/').map((seg) => (tokenSegment(seg) ? '••••' : seg)).join('/'));
}

/**
 * Hide anything that looks like a secret: values of secret-sounding names (PASSWORD=…, MYSQL_PWD=…, --token …, ?api_key=…,
 * "pw":"…"), whole Authorization / Cookie header values, URL credentials and secrets inside URL paths (Slack, Discord and
 * Telegram webhooks, ping URLs), PEM private keys, passwords given as plain arguments (mysql -p…, sshpass -p, curl -u user:…,
 * redis-cli -a, zip -P), well-known key shapes, dot-separated tokens and long random strings.
 * Over-masking is fine; leaking is not (2026-10-18).
 */
export function maskSecrets(input: string): string {
  let s = input;
  // Specific shapes first, so the generic name/flag rules below don't mis-read them.
  // PEM private keys: keep the BEGIN/END lines, hide the body (also when the END line was cut off).
  s = s.replace(/(-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----)[\s\S]*?(?=-----END [A-Z0-9 ]*PRIVATE KEY|$)/g, '$1••••');
  // A bare line of base64 (the middle of a key shown one line at a time).
  s = s.replace(/^([ \t]*)(?![0-9a-f]+[ \t]*$)(?=[A-Za-z0-9+/]*\d)(?=[A-Za-z0-9+/]*[A-Za-z])[A-Za-z0-9+/]{48,}={0,2}[ \t]*$/gm, '$1••••');
  // Authorization / Cookie / Set-Cookie headers: the whole value, to the closing quote of a quoted header or the end of the line.
  s = s.replace(/(["'])((?:Proxy-)?Authorization|Set-Cookie|Cookie)\1(\s*:\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\n,}]*)/gi, '$1$2$1$3"••••"');
  s = s.replace(/(["'])((?:Proxy-)?Authorization|Set-Cookie|Cookie)(\s*:\s*)(?!\s*••••)[^\n]*?(?=\1)/gi, '$1$2$3••••');
  // A bare header counts only where a header really sits: at the start of a line (also after the "> " / "< " of curl -v),
  // or after -H / --header. "The cookie: expired, please sign in" mid-sentence is text, not a header.
  s = s.replace(/^([ \t]*(?:[<>|][ \t]*)?)((?:Proxy-)?Authorization|Set-Cookie|Cookie)(\s*:\s*)(?!\s*••••)[^\n\r]*/gim, '$1$2$3••••');
  s = s.replace(/(?=(?:Proxy-)?(?:Authorization|Set-Cookie|Cookie)\s*:)(?<=(?:^|\s)(?:-H|--header)[ \t=]+)((?:Proxy-)?Authorization|Set-Cookie|Cookie)(\s*:\s*)(?!\s*••••)[^\n\r]*/gi, '$1$2••••');
  s = s.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]*:)[^\s/]+@/gi, '$1••••@'); // user:password@host (a password may hold an @)
  s = s.replace(/\b(https?:\/\/)[A-Za-z0-9_-]{16,}@/gi, '$1••••@'); // key-only login, e.g. a Sentry DSN
  for (const re of PATH_SECRETS) s = s.replace(re, '$1••••');
  s = maskUrlPaths(s);
  // Basic / Digest / Token are also plain words ("token refresh failed", "Basic authentication required"): hide the value
  // after them only when it holds a digit or is 16+ characters long. Bearer is always followed by a token.
  s = s.replace(/\b(Bearer|Basic|Digest|Token)(\s+)([A-Za-z0-9._~+/=-]{6,})/gi, (m, kw: string, ws: string, v: string) =>
    /^bearer$/i.test(kw) || /\d/.test(v) || v.length >= 16 ? `${kw}${ws}••••` : m);
  s = s.replace(/(\b(?:mysql|mysqldump|mariadb|mariadb-dump|mysqladmin)\b[^|;&\n]*?\s-p)(?=[^\s•])("[^"]*"|'[^']*'|\S+)/gi, '$1••••');
  s = s.replace(new RegExp(`(\\bsshpass\\b[^|;&\\n]*?\\s-p\\s*)(?!•)${ANY_ARG}`, 'gi'), '$1••••');
  s = s.replace(new RegExp(`(\\b(?:zip|unzip)\\b[^|;&\\n]*?\\s-P\\s*)(?!•)${ANY_ARG}`, 'g'), '$1••••');
  s = s.replace(new RegExp(`(\\b(?:7z|7za|7zr|rar|unrar)\\b[^|;&\\n]*?\\s-h?p)(?=[^\\s•])${ANY_ARG}`, 'g'), '$1••••');
  s = s.replace(new RegExp(`(\\bredis-cli\\b[^|;&\\n]*?\\s-a\\s+)(?!•)${ANY_ARG}`, 'g'), '$1••••');
  s = s.replace(new RegExp(`(\\bcurl\\b[^|;&\\n]*?\\s-b\\s*)(?!•)${ANY_ARG}`, 'g'), '$1••••'); // curl -b cookies
  s = s.replace(new RegExp(`(\\bdocker\\b[^|;&\\n]*?\\slogin\\b[^|;&\\n]*?\\s-p\\s*)(?!•)${ANY_ARG}`, 'g'), '$1••••'); // docker login -p (--password is a name flag)
  s = s.replace(new RegExp(`(\\bsmbclient\\b[^|;&\\n]*?\\s(?:-U|--user)[ =]*["']?[^\\s%"']+%)(?!•)("[^"]*"|'[^']*'|[^\\s"']+)`, 'g'), '$1••••'); // smbclient -U user%password
  s = s.replace(new RegExp(`(\\blftp\\b[^|;&\\n]*?\\s-u\\s*["']?[^\\s,"']+,)(?!•)("[^"]*"|'[^']*'|[^\\s"']+)`, 'g'), '$1••••'); // lftp -u user,password
  // htpasswd -b [file] user password (-nb has no file): the password is the last of the arguments.
  s = s.replace(/(\bhtpasswd\b(?:\s+-[A-Za-z]+)*?\s+-[A-Za-z]*b[A-Za-z]*(?:\s+-[A-Za-z]+)*)((?:\s+[^\s-]\S*){1,3})/g, (m, pre: string, args: string) => {
    const parts = args.trim().split(/\s+/);
    const want = /-[A-Za-z]*n/.test(pre) ? 2 : 3; // with -n: user password; otherwise: file user password
    if (parts.length < want) return m;
    parts[want - 1] = '••••';
    return `${pre} ${parts.slice(0, want).join(' ')}${parts.slice(want).length ? ` ${parts.slice(want).join(' ')}` : ''}`;
  });
  // echo/printf password | sudo -S : whatever is echoed into sudo's password prompt
  s = s.replace(/\b(echo|printf)\b[^|;&\n]*?(\s*\|\s*sudo\b(?:\s+-[A-Za-z]*)*?\s+-[A-Za-z]*S)/g, '$1 ••••$2');
  // curl -u user:pw, -uuser:pw, -sSu user:pw, --user user:pw, --user=user:pw (quoted or not)
  s = s.replace(/(\s(?:-[A-Za-z]*u\s*|--user[\s=]+)["']?[^\s:"']+:)("[^"]*"|'[^']*'|[^\s"']+)/g, '$1••••');
  s = s.replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{16,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|\d{6,}:[A-Za-z0-9_-]{30,})/g, '••••');
  // Dot-separated tokens (JWT-like, Discord bot tokens): three or more pieces of 5+ characters, one piece mixing capitals,
  // lower case and digits. Host names and class names have no such piece.
  s = s.replace(/(?<![\w.-])(?:[A-Za-z0-9_-]{5,}\.){2,}[A-Za-z0-9_-]{5,}(?![\w-]|\.\w)/g, (m) =>
    m.length >= 24 && m.split('.').some((p) => /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p)) ? '••••' : m);
  s = maskByName(s, NAMED_HEAD, (n) => NAME_SECRET.test(n), NAMED_VALUE_AT, notASecret);
  s = maskByName(s, CAMEL_HEAD, (n) => CAMEL_NAME.test(n), NAMED_VALUE_AT, notASecret);
  s = maskByName(s, FLAG_HEAD, (n) => NAME_SECRET.test(n), FLAG_VALUE_AT);
  // A UUID on its own is an id, not a secret (the ones that are a login, like a ping URL's, are caught by their name or host).
  // A git commit id or an image digest (40 / 64 hex characters right after "commit", "sha256:", "digest", "sha1") is an id too.
  s = s.replace(/(?<![\w/.•-])(?![0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![\w-]))(?=[A-Za-z0-9_+=-]*\d)(?=[A-Za-z0-9_+=-]*[A-Za-z])[A-Za-z0-9_+=-]{32,}(?![\w/.])/g, (m, off: number) =>
    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(m) && /(?:commit|digest|sha1|sha256|sha512)\W{0,4}$/i.test(s.slice(Math.max(0, off - 12), off)) ? m : '••••');
  return s;
}

/** Cron lines show web addresses only as scheme://host/… : a path or a query can carry the secret. */
export function urlsToHostOnly(text: string): string {
  // The rest of the address runs to a space or quote; a ")" that closes an outer "(" (as in $(curl https://x/y)) stays outside,
  // but a bracket inside the address (https://x.y/a(b)c) is part of it, so nothing after it survives.
  return text.replace(/\b(https?:\/\/)(?:[^\s/?#@"'<>]*@)?([^\s/?#"'<>)|;`]+)([/?#][^\s"'<>|;`]*)?/gi, (_m, scheme: string, host: string, rest?: string) => {
    let r = rest ?? '';
    let tail = '';
    const open = (r.match(/\(/g) ?? []).length;
    let close = (r.match(/\)/g) ?? []).length;
    while (close > open && r.endsWith(')')) { r = r.slice(0, -1); tail += ')'; close--; }
    return `${scheme}${host}${r && r !== '/' ? '/…' : r}${tail}`;
  });
}

/** Mask, then cut to `max` characters (long lines are cut before masking too, to keep the regexes cheap). */
function safeText(text: string, max: number): string {
  const masked = maskSecrets(text.length > 4096 ? text.slice(0, 4096) : text);
  return masked.length > max ? `${masked.slice(0, max)}…` : masked;
}

/* ---------------------------------------- parsers (pure; unit-tested) ---------------------------------------- */

export function parseOsRelease(text: string): string | null {
  const m = /^PRETTY_NAME=(?:"([^"]*)"|'([^']*)'|(.*))$/m.exec(text);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim() || null;
}

export function parseCpuModel(cpuinfo: string): string {
  return /^(?:model name|Model|Hardware)\s*:\s*(.+)$/m.exec(cpuinfo)?.[1]?.trim() ?? '';
}

/** `df -B1 --output=source,fstype,size,used,avail,pcent,target`; the mount point is last, so it may contain spaces. The device name (source) is read only to flag the root disk, never returned. */
export function parseDf(text: string, rootDevice = ROOT_LV_DEVICE): BoxDisk[] {
  const out: BoxDisk[] = [];
  for (const line of text.split('\n')) {
    const m = /^(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(\S.*)$/.exec(line.trimEnd());
    if (!m) continue;
    out.push({ fs: m[2], size: Number(m[3]), used: Number(m[4]), avail: Number(m[5]), pct: Number(m[6]), mount: m[7], coveredBySnapshots: m[1] === rootDevice });
  }
  return out;
}

/** lvs lv_time, e.g. "2026-10-09 20:36:24 +0100" → ms. */
export function parseLvTime(s: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+([+-])(\d{2}):?(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const t = Date.parse(`${m[1]}T${m[2]}${m[3]}${m[4]}:${m[5]}`);
  return Number.isFinite(t) ? t : null;
}

/** `lvs --noheadings --units b --nosuffix --separator | -o lv_name,lv_size,data_percent,lv_time,origin,lv_attr,vg_free,vg_size`. */
export function parseLvs(text: string, vg = VG): { items: BoxSnapshot[]; vgFree: number | null; vgSize: number | null } {
  const items: BoxSnapshot[] = [];
  let vgFree: number | null = null, vgSize: number | null = null;
  for (const raw of text.split('\n')) {
    const f = raw.trim().split('|').map((x) => x.trim());
    if (f.length < 8) continue;
    const [name, size, pct, time, origin, attr, free, total] = f;
    if (/^\d+$/.test(free)) vgFree = Number(free);
    if (/^\d+$/.test(total)) vgSize = Number(total);
    // Snapshots only: type s (S = invalid), or anything with an origin (thin snapshots).
    if (!/^[sS]/.test(attr) && !origin) continue;
    if (!/^[A-Za-z0-9+_.-]{1,128}$/.test(name)) continue;
    const p = pct === '' ? NaN : Number(pct);
    items.push({
      name, origin, size: Number(size) || 0, pct: Number.isFinite(p) ? p : null, createdAt: parseLvTime(time),
      invalid: attr[0] === 'S' || attr[4] === 'I',
      removeCommand: `sudo lvremove ${vg}/${name}`,
    });
  }
  items.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.name.localeCompare(b.name));
  return { items, vgFree, vgSize };
}

/** The -L size in the snap script ("lvcreate -L 15G -s ..."), in bytes (LVM units are binary; no suffix = MiB). */
export function parseSnapSize(script: string): number | null {
  for (const line of script.split('\n')) {
    if (/^\s*#/.test(line) || !/\blvcreate\b/.test(line)) continue;
    const m = /\s(?:-L\s*|--size[=\s]+)(\d+(?:\.\d+)?)([bBsSkKmMgGtTpP]?)(?=\s|$)/.exec(line);
    if (!m) continue;
    const mult: Record<string, number> = { '': 1024 ** 2, b: 1, s: 512, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4, p: 1024 ** 5 };
    return Math.round(Number(m[1]) * mult[m[2].toLowerCase()]);
  }
  return null;
}

/** Bytes as LVM shows them: binary units, e.g. 16106127360 → "15G". */
export function gib(bytes: number): string {
  const g = bytes / 1024 ** 3;
  if (g >= 1) return `${Number(g.toFixed(g >= 100 || Number.isInteger(g) ? 0 : 1))}G`;
  return `${Math.round(bytes / 1024 ** 2)}M`;
}

export function snapshotWarning(items: BoxSnapshot[], vgFree: number | null, snapSize: number | null): string | undefined {
  const w: string[] = [];
  for (const s of items) {
    if (s.invalid) w.push(`${s.name} is full and no longer usable as a rollback point.`);
    else if (s.pct !== null && s.pct >= WARN_PCT) w.push(`${s.name} is ${s.pct}% full (of ${gib(s.size)}); at 100% it becomes unusable. The -L size in ${SNAP_SCRIPT} may need raising.`);
  }
  if (vgFree !== null && snapSize !== null && vgFree < snapSize) w.push(`Only ${gib(vgFree)} is free in ${VG}, so the next ${gib(snapSize)} snapshot won't fit.`);
  return w.length ? w.join(' ') : undefined;
}

interface TsNode { HostName?: unknown; DNSName?: unknown; OS?: unknown; TailscaleIPs?: unknown; Online?: unknown; LastSeen?: unknown }

/** `tailscale status --json`: names, addresses, OS and online state only (never keys, auth URLs or capabilities). */
export function parseTailscale(json: string): Pick<BoxTailscale, 'state' | 'self' | 'peers'> | null {
  let j: { BackendState?: unknown; Self?: TsNode; Peer?: Record<string, TsNode> };
  try { j = JSON.parse(json) as typeof j; } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const node = (p: TsNode) => {
    const dns = String(p.DNSName ?? '').replace(/\.$/, '');
    const ips = Array.isArray(p.TailscaleIPs) ? p.TailscaleIPs.filter((x): x is string => typeof x === 'string') : [];
    const host = String(p.HostName ?? '');
    return { name: host && host !== 'localhost' ? host : dns.split('.')[0] || host, dns, ip: ips.find((x) => x.includes('.')) ?? ips[0] ?? '' };
  };
  const seen = (v: unknown) => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) && t > 0 ? t : null; };
  const peers: BoxPeer[] = Object.values(j.Peer ?? {}).filter((p) => p && typeof p === 'object')
    .map((p) => ({ ...node(p), os: String(p.OS ?? ''), online: p.Online === true, lastSeen: seen(p.LastSeen) }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return { state: typeof j.BackendState === 'string' ? j.BackendState : undefined, self: j.Self ? node(j.Self) : null, peers };
}

/** `ufw status verbose`. */
export function parseUfw(text: string): { active: boolean | null; summary: string; rules: string[] } {
  const status = /^Status:\s*(\w+)/m.exec(text)?.[1]?.toLowerCase();
  const active = status === 'active' ? true : status === 'inactive' ? false : null;
  const def = /^Default:\s*(.+)$/m.exec(text)?.[1]?.trim();
  const lines = text.split('\n');
  const sep = lines.findIndex((l) => /^--\s+-{3,}/.test(l.trim()));
  const rules = sep < 0 ? [] : lines.slice(sep + 1).map((l) => l.trim().replace(/\s{2,}/g, '  ')).filter(Boolean);
  const summary = active === null ? 'Unknown (unexpected ufw output)'
    : !active ? 'Inactive: ufw is not filtering anything'
      : ['Active', def ? `default ${def}` : '', `${rules.length} rule${rules.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
  return { active, summary, rules };
}

export interface UnitRow { unit: string; load: string; active: string; sub: string; description: string }
/** `systemctl list-units --output=json` (falls back to the plain column format). */
export function parseUnitList(text: string): UnitRow[] {
  try {
    const j = JSON.parse(text) as unknown;
    if (Array.isArray(j)) {
      return j.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { unit?: unknown }).unit === 'string')
        .map((x) => ({ unit: String(x.unit), load: String(x.load ?? ''), active: String(x.active ?? ''), sub: String(x.sub ?? ''), description: String(x.description ?? '') }));
    }
  } catch { /* plain text below */ }
  return text.split('\n').map((l) => l.replace(/^[●*\s]+/, '').trim()).filter(Boolean).flatMap((l) => {
    const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(l);
    return m ? [{ unit: m[1], load: m[2], active: m[3], sub: m[4], description: m[5] }] : [];
  });
}

/** `systemctl show -p ... unit...`: one block of Key=Value lines per unit, keyed by Id. */
export function parseShow(text: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  let cur: Record<string, string> = {};
  const flush = () => { if (cur.Id) out.set(cur.Id, cur); cur = {}; };
  for (const line of text.split('\n')) {
    if (!line.trim()) { flush(); continue; }
    const i = line.indexOf('=');
    if (i > 0) cur[line.slice(0, i)] = line.slice(i + 1);
  }
  flush();
  return out;
}

/** "@1791543947" (systemctl --timestamp=unix) → ms; empty → null. */
export function unixStamp(v: string | undefined): number | null {
  const m = /^@(\d+)$/.exec((v ?? '').trim());
  return m ? Number(m[1]) * 1000 : null;
}

export interface CertRef { file: string; sites: string[]; names: string[] }
/** Where Apache-enabled sites load their certificates (SSLCertificateFile), with the sites (and server names) using each. */
export function parseApacheCertRefs(files: Array<{ file: string; text: string }>, serverRoot = '/etc/apache2'): CertRef[] {
  const refs = new Map<string, CertRef>();
  const add = (cert: string, site: string, name?: string) => {
    const r = refs.get(cert) ?? { file: cert, sites: [], names: [] };
    if (!r.sites.includes(site)) r.sites.push(site);
    if (name && !r.names.includes(name)) r.names.push(name);
    refs.set(cert, r);
  };
  for (const { file, text } of files) {
    let vh: { addr: string; name?: string; certs: string[] } | null = null;
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const open = /^<VirtualHost\s+([^>]+)>/i.exec(line);
      if (open) { vh = { addr: open[1].trim().split(/\s+/)[0], certs: [] }; continue; }
      if (/^<\/VirtualHost>/i.test(line)) {
        if (vh) {
          const port = /:(\d+)$/.exec(vh.addr)?.[1];
          for (const c of vh.certs) add(c, `${vh.name ?? 'default site'}${port ? `:${port}` : ''} (${file})`, vh.name);
        }
        vh = null;
        continue;
      }
      const toks = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
      const d = toks[0]?.toLowerCase();
      if (d === 'servername' && vh && toks[1]) vh.name = toks[1].toLowerCase();
      if (d === 'sslcertificatefile' && toks[1] && !toks[1].includes('${')) {
        const p = path.resolve(serverRoot, toks[1]);
        if (vh) vh.certs.push(p); else add(p, file);
      }
    }
  }
  return [...refs.values()];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `openssl x509 -noout -enddate -subject`. */
export function parseX509(text: string): { notAfter: number | null; subject: string; cn: string | null } {
  const na = /^notAfter=(.+)$/m.exec(text)?.[1]?.trim() ?? '';
  const m = /^([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s+GMT$/.exec(na);
  let notAfter: number | null = null;
  if (m && MONTHS.includes(m[1])) notAfter = Date.UTC(Number(m[6]), MONTHS.indexOf(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  else if (na) { const t = Date.parse(na); notAfter = Number.isFinite(t) ? t : null; }
  const subject = /^subject=\s*(.+)$/m.exec(text)?.[1]?.trim() ?? '';
  const cn = /(?:^|[,/]\s*)CN\s*=\s*([^,/+]+)/.exec(subject)?.[1]?.trim() ?? null;
  return { notAfter, subject, cn };
}

/** One cron time field: *, numbers, 3-letter month/day names, ranges, steps and lists (e.g. "*\/15", "1-5", "mon-fri", "0,30"). */
const CRON_ITEM = '(?:\\*|\\d{1,2}|[a-z]{3})(?:-(?:\\d{1,2}|[a-z]{3}))?(?:/\\d{1,2})?';
const CRON_FIELD = new RegExp(`^${CRON_ITEM}(?:,${CRON_ITEM})*$`, 'i');

/**
 * A crontab (`crontab -l`, withUser=false) or an /etc/cron.d file (withUser=true: a user column after the schedule).
 * Environment lines (NAME=value) are never returned; commands and the comment just above each entry are masked and their URLs cut to scheme://host/….
 */
export function parseCron(text: string, source: string, withUser: boolean, defaultUser: string): BoxCron[] {
  const out: BoxCron[] = [];
  // The comment block just above an entry describes it; environment lines in between don't break that link.
  let note: string[] = [];
  let inComment = false;
  for (const raw of text.split('\n').slice(0, 2000)) {
    const line = raw.trim();
    if (!line) { note = []; inComment = false; continue; }
    if (line.startsWith('#')) {
      const c = line.replace(/^#+\s*/, '');
      if (!c || /^m\s+h\s+dom\s+mon\s+dow\b/i.test(c)) note = []; // "#" alone, or crontab's column header
      else { if (!inComment) note = []; note.push(c); if (note.length > 2) note.shift(); }
      inComment = true;
      continue;
    }
    inComment = false;
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) continue;
    const toks = line.split(/\s+/);
    let fields: number;
    if (toks[0].startsWith('@')) {
      if (!/^@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)$/i.test(toks[0])) { note = []; continue; }
      fields = 1;
    } else {
      if (toks.length < 6 || !toks.slice(0, 5).every((f) => CRON_FIELD.test(f))) { note = []; continue; }
      fields = 5;
    }
    const schedule = toks.slice(0, fields).join(' ');
    let user = defaultUser;
    if (withUser) { user = toks[fields] ?? ''; fields++; }
    const command = line.replace(new RegExp(`^(?:\\S+\\s+){${fields}}`), '');
    if (!user || !command || command === line) { note = []; continue; }
    // Web addresses are cut to scheme://host/…: the path or the query of a cron URL is often the secret (a ping URL, a webhook).
    const shown = (t: string, max: number) => urlsToHostOnly(safeText(t, max));
    out.push({ source, schedule, user, command: shown(command, 500), ...(note.length ? { note: shown(note.join(' '), 300) } : {}) });
    note = [];
    if (out.length >= 200) break;
  }
  return out;
}

/** The snapshot name `snap` will use if it runs in this minute (it names snapshots by local time). */
export function snapName(now: number): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, '0');
  return `snap-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Why a command run through sudo didn't produce output (null when it ran). */
export function sudoProblem(r: RunResult): string | null {
  const first = (r.stderr.split('\n').map((l) => l.trim()).find(Boolean) ?? '').slice(0, 200);
  if (r.refused) return `blocked by CodeWorks (${first})`;
  if (r.missing) return 'sudo is not installed';
  if (r.timedOut) return 'timed out';
  if (r.code === 0) return null;
  if (/password|authenticat|terminal is required|not allowed|sudoers|may not run/i.test(first)) return `sudo refused: ${maskSecrets(first)}`;
  if (/command not found|no such file/i.test(first)) return `not installed (${maskSecrets(first)})`;
  return maskSecrets(first) || `exit code ${r.code}`;
}

/* ---------------------------------------- the service ---------------------------------------- */

function readText(file: string, max = 1024 * 1024): string | null {
  try {
    const st = fs.statSync(file);
    if (st.isFile() && st.size > max) return null;
    return fs.readFileSync(file, 'utf8').slice(0, max);
  } catch { return null; }
}
const listDir = (dir: string): string[] => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const canRead = (file: string): boolean => { try { fs.accessSync(file, fs.constants.R_OK); return true; } catch { return false; } };
const realPath = (file: string): string | null => { try { return fs.realpathSync(file); } catch { return null; } };
const commandText = (prog: Program, args: readonly string[]) => [prog, ...args].join(' ');

export const DEFAULT_PATHS: BoxPaths = {
  proc: '/proc',
  osRelease: '/etc/os-release',
  sitesEnabled: '/etc/apache2/sites-enabled',
  apacheRoot: '/etc/apache2',
  codeworksTls: '/etc/codeworks/tls',
  cronD: '/etc/cron.d',
  snapScript: SNAP_SCRIPT,
};

export function realBoxDeps(): BoxDeps {
  return {
    run: execRunner,
    tokens: { create: (payload) => createToken(payload), take: (token) => takeToken(token) }, // the store every Control route shares
    paths: DEFAULT_PATHS,
    now: Date.now,
    hostname: () => os.hostname(),
    cores: () => os.availableParallelism(),
    user: () => { try { return os.userInfo().username; } catch { return String(process.getuid?.() ?? ''); } },
  };
}

/** Services that can also be reloaded (re-read their config without stopping): Apache's graceful reload. */
export const RELOADABLE: readonly string[] = ['apache2.service'];
export type ServiceAction = 'restart' | 'reload';
export function serviceArgv(unit: string, action: ServiceAction): string[] {
  return action === 'reload' ? ['-n', SUDO.systemctl, 'reload', unit] : restartArgv(unit);
}

export function restartArgv(unit: string): string[] {
  // Apache carries this very page: wait for the restart and the page would be waiting on itself. --no-block queues it.
  return unit === 'apache2.service' ? ['-n', SUDO.systemctl, 'restart', '--no-block', unit] : ['-n', SUDO.systemctl, 'restart', unit];
}
const SNAP_ARGV = ['-n', SUDO.snap];

interface ServicePayload { kind: 'box-service-restart'; unit: string; argv: string[]; action?: ServiceAction }
interface SnapshotPayload { kind: 'box-snapshot'; argv: string[] }
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function normalizeUnit(v: unknown): string {
  if (typeof v !== 'string') throw new BoxError(400, 'unit is required');
  const u = v.trim().endsWith('.service') ? v.trim() : `${v.trim()}.service`;
  if (!UNIT_RE.test(u)) throw new BoxError(400, 'Bad unit name');
  return u;
}

function serviceEffect(unit: string, st: Record<string, string>, check: string, action: ServiceAction = 'restart'): string {
  const desc = st.Description ? ` (${st.Description})` : '';
  const now = `It is ${st.ActiveState || 'unknown'}${st.SubState ? ` (${st.SubState})` : ''} now.`;
  if (action === 'reload') {
    return `Reloads Apache${desc}: it re-reads its configuration (new or changed sites, certificates, settings) without stopping. Every site stays up, this page included, and requests in progress finish normally. Config check: ${check || 'Syntax OK'}. ${now}`;
  }
  switch (unit) {
    case 'apache2.service':
      return `Restarts Apache${desc}. Every website on ${boxName()} goes offline while it restarts, and that includes this page, because CodeWorks is reached through Apache. Apache first waits for open connections to finish (up to about 90 seconds), then starts again; reload this page after that. Claude sessions keep running. Config check: ${check || 'Syntax OK'}. ${now}`;
    case 'mariadb.service':
      return `Restarts the MariaDB database server${desc}. Every site and app that uses the database loses its connections and gets errors for a few seconds; a write that is in progress can fail. ${now}`;
    default:
      return `Restarts ${unit}${desc}: it is stopped and started again, so whatever it is doing right now is interrupted. ${now}`;
  }
}

export class BoxControl {
  private cache: { at: number; p: Promise<BoxOverview> } | null = null;
  private sub = new Map<string, { at: number; p: Promise<unknown> }>();
  private busy = false;

  constructor(private d: BoxDeps = realBoxDeps()) {}

  /** Drop every cached reading (after a change). */
  invalidate(): void { this.cache = null; this.sub.clear(); }

  /** The overview, cached 15 s (fresh=true skips that cache; sudo probes keep their own, longer caches). */
  overview(fresh = false): Promise<BoxOverview> {
    const now = this.d.now();
    if (this.cache && now - this.cache.at < (fresh ? 2_000 : OVERVIEW_TTL)) return this.cache.p;
    const p = this.compute();
    this.cache = { at: now, p };
    p.catch(() => { if (this.cache?.p === p) this.cache = null; });
    return p;
  }

  private memo<T>(key: string, ttl: number, f: () => Promise<T>): Promise<T> {
    const now = this.d.now();
    const hit = this.sub.get(key);
    if (hit && now - hit.at < ttl) return hit.p as Promise<T>;
    const p = f();
    this.sub.set(key, { at: now, p });
    p.catch(() => { if (this.sub.get(key)?.p === p) this.sub.delete(key); });
    return p;
  }

  private read(file: string, max?: number): string { return readText(file, max) ?? ''; }

  private async compute(): Promise<BoxOverview> {
    const { proc } = this.d.paths;
    // Every section stands alone: one that breaks shows as unavailable, the rest still load.
    const failed = (e: unknown) => `error: ${maskSecrets((e as Error)?.message ?? String(e)).slice(0, 200)}`;
    const [disks, snapshots, tailscale, firewall, services, certs, cron] = await Promise.all([
      this.disks().catch((): BoxDisk[] => []),
      this.memo('snapshots', SNAPSHOT_TTL, () => this.snapshots())
        .catch((e): BoxSnapshots => ({ available: false, reason: failed(e), items: [], vg: VG, vgFree: null, vgSize: null, snapSize: null })),
      this.tailscale().catch((e): BoxTailscale => ({ available: false, reason: failed(e), self: null, peers: [] })),
      this.memo('firewall', FIREWALL_TTL, () => this.firewall()).catch((e): BoxFirewall => ({ available: false, reason: failed(e), active: null, summary: '' })),
      this.services().catch((): BoxService[] => []),
      this.memo('certs', CERT_TTL, () => this.certs()).catch((): BoxCert[] => []),
      this.cron().catch((): BoxCron[] => []),
    ]);
    const m = parseMeminfo(this.read(path.join(proc, 'meminfo')));
    return {
      at: this.d.now(),
      host: this.d.hostname(),
      os: parseOsRelease(this.read(this.d.paths.osRelease)) ?? 'Linux',
      uptime: parseUptime(this.read(path.join(proc, 'uptime'))),
      load: parseLoadavg(this.read(path.join(proc, 'loadavg'))),
      cpu: { cores: this.d.cores(), model: parseCpuModel(this.read(path.join(proc, 'cpuinfo'))) },
      mem: { total: m.totalKb * 1024, used: m.usedKb * 1024, avail: m.availableKb * 1024, swapTotal: m.swapTotalKb * 1024, swapUsed: m.swapUsedKb * 1024 },
      disks, snapshots, tailscale, firewall, services, certs, cron,
    };
  }

  private async disks(): Promise<BoxDisk[]> {
    const r = await this.d.run('df', DF_ARGS, PROBE_MS);
    return parseDf(r.stdout);
  }

  /** Snapshots of the root LV, read with `sudo -n lvs` (read-only). */
  async snapshots(): Promise<BoxSnapshots> {
    const snapSize = parseSnapSize(this.read(this.d.paths.snapScript, 64 * 1024));
    const r = await this.d.run('sudo', ['-n', SUDO.lvs, ...LVS_ARGS], PROBE_MS);
    const problem = sudoProblem(r);
    if (problem) return { available: false, reason: problem, items: [], vg: VG, vgFree: null, vgSize: null, snapSize };
    const { items, vgFree, vgSize } = parseLvs(r.stdout);
    const warning = snapshotWarning(items, vgFree, snapSize);
    return { available: true, items, vg: VG, vgFree, vgSize, snapSize, ...(warning ? { warning } : {}) };
  }

  private async tailscale(): Promise<BoxTailscale> {
    const r = await this.d.run('tailscale', ['status', '--json'], PROBE_MS);
    if (r.missing) return { available: false, reason: 'Tailscale is not installed', self: null, peers: [] };
    const t = parseTailscale(r.stdout);
    if (!t) return { available: false, reason: r.timedOut ? 'timed out' : maskSecrets(r.stderr.trim().split('\n')[0] ?? '').slice(0, 200) || 'tailscale status failed', self: null, peers: [] };
    return { available: true, ...t };
  }

  private async firewall(): Promise<BoxFirewall> {
    const r = await this.d.run('sudo', ['-n', SUDO.ufw, 'status', 'verbose'], PROBE_MS);
    const problem = sudoProblem(r);
    if (problem) return { available: false, reason: problem, active: null, summary: '' };
    // The rule lines stay on the server (idea "Hide more kinds of secrets"): the Control page only shows the summary.
    const { active, summary } = parseUfw(r.stdout);
    return { available: true, active, summary };
  }

  private async services(): Promise<BoxService[]> {
    const list = await this.d.run('systemctl', [...LIST_UNITS_ARGS, ...UNIT_PATTERNS], PROBE_MS);
    const units = parseUnitList(list.stdout).filter((u) => u.load !== 'not-found' && UNIT_RE.test(u.unit));
    if (!units.length) return [];
    const show = parseShow((await this.d.run('systemctl', [...SHOW_ARGS, ...units.map((u) => u.unit)], PROBE_MS)).stdout);
    const rank = (unit: string) => {
      const i = UNIT_PATTERNS.findIndex((p) => new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/\*/g, '.*')}$`).test(unit));
      return i < 0 ? UNIT_PATTERNS.length : i;
    };
    return units.map((u) => {
      const p = show.get(u.unit) ?? {};
      const running = u.active === 'active' || u.active === 'reloading' || u.active === 'activating';
      const since = running ? unixStamp(p.ActiveEnterTimestamp) ?? unixStamp(p.StateChangeTimestamp) : unixStamp(p.StateChangeTimestamp);
      const note = NEVER_RESTART[u.unit];
      return {
        unit: u.unit, description: u.description, load: u.load, active: u.active, sub: u.sub, since,
        restartable: RESTARTABLE.includes(u.unit) && u.load === 'loaded',
        reloadable: RELOADABLE.includes(u.unit) && u.load === 'loaded' && u.active === 'active',
        ...(note ? { note } : {}),
        ...(p.TriggeredBy ? { triggeredBy: p.TriggeredBy } : {}),
      };
    }).sort((a, b) => rank(a.unit) - rank(b.unit) || a.unit.localeCompare(b.unit));
  }

  /** Expiry of the certificates Apache serves plus CodeWorks' own. Keys are never read. */
  private async certs(): Promise<BoxCert[]> {
    const { sitesEnabled, apacheRoot, codeworksTls } = this.d.paths;
    const confs = listDir(sitesEnabled).filter((f) => f.endsWith('.conf'))
      .map((f) => ({ file: f, text: readText(path.join(sitesEnabled, f), 256 * 1024) }))
      .filter((x): x is { file: string; text: string } => x.text !== null);
    const refs = parseApacheCertRefs(confs, apacheRoot);
    for (const f of listDir(codeworksTls)) {
      if (!f.endsWith('.pem') || /key|priv/i.test(f)) continue;
      const file = path.join(codeworksTls, f);
      if (!refs.some((r) => r.file === file)) refs.push({ file, sites: ['CodeWorks TLS'], names: [] });
    }
    // One entry per real file (codeworks.pem is referenced by two vhosts and found in /etc/codeworks/tls too).
    const byReal = new Map<string, CertRef>();
    for (const r of refs) {
      const key = realPath(r.file) ?? r.file;
      const hit = byReal.get(key);
      if (!hit) { byReal.set(key, { file: r.file, sites: [...r.sites], names: [...r.names] }); continue; }
      for (const s of r.sites) if (!hit.sites.includes(s)) hit.sites.push(s);
      for (const n of r.names) if (!hit.names.includes(n)) hit.names.push(n);
    }
    const now = this.d.now();
    const certs = await Promise.all([...byReal].map(async ([real, ref]): Promise<BoxCert> => {
      const base = { name: ref.names[0] ?? path.basename(ref.file), file: ref.file, notAfter: null, daysLeft: null, sites: ref.sites };
      if (forbiddenCertPath(ref.file) || forbiddenCertPath(real)) return { ...base, error: 'Not read: that path is reserved for private keys' };
      const args = [...X509_ARGS, real];
      // Readable as us: plain openssl. Root-only (e.g. /etc/ssl/private-app): the same read-only command through sudo -n.
      const r = canRead(real) ? await this.d.run('openssl', args, PROBE_MS) : await this.d.run('sudo', ['-n', SUDO.openssl, ...args], PROBE_MS);
      const x = parseX509(r.stdout);
      if (x.notAfter === null) return { ...base, error: sudoProblem(r) ?? "Couldn't read the certificate" };
      return { ...base, name: x.cn ?? base.name, notAfter: x.notAfter, daysLeft: Math.floor((x.notAfter - now) / 86_400_000) };
    }));
    return certs.sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.file.localeCompare(b.file));
  }

  private async cron(): Promise<BoxCron[]> {
    const user = this.d.user();
    const r = await this.d.run('crontab', ['-l'], PROBE_MS);
    const out = r.code === 0 ? parseCron(r.stdout, `crontab (${user})`, false, user) : [];
    const dir = this.d.paths.cronD;
    // cron itself ignores names with dots (.placeholder, *.dpkg-old): so do we.
    for (const f of listDir(dir).filter((n) => /^[A-Za-z0-9_-]+$/.test(n))) {
      const text = readText(path.join(dir, f), 64 * 1024);
      if (text !== null) out.push(...parseCron(text, path.join(dir, f), true, ''));
    }
    return out;
  }

  private async unitState(unit: string): Promise<Record<string, string> | null> {
    const r = await this.d.run('systemctl', [...SHOW_ARGS, unit], PROBE_MS * 2);
    const blocks = [...parseShow(r.stdout).values()];
    return blocks[0] ?? null;
  }

  private async exclusive<T>(f: () => Promise<T>): Promise<T> {
    this.busy = true;
    try { return await f(); } finally { this.busy = false; }
  }

  private notBusy(): void {
    if (this.busy) throw new BoxError(409, 'Another change on this box is still running. Wait for it to finish.');
  }

  /** POST /service/preview { unit, action: 'restart' | 'reload' (Apache only) } → the exact command, what it does, and a token for it. */
  async previewService(body: unknown): Promise<{ command: string; effect: string; token: string; unit: string; state: string; dropsConnection: boolean }> {
    const b = (body ?? {}) as { unit?: unknown; action?: unknown };
    if (b.action !== 'restart' && b.action !== 'reload') throw new BoxError(400, 'Services can be restarted (and Apache reloaded).');
    const action: ServiceAction = b.action;
    const unit = normalizeUnit(b.unit);
    if (action === 'reload' && !RELOADABLE.includes(unit)) throw new BoxError(400, 'Only Apache can be reloaded from here; other services restart.');
    if (NEVER_RESTART[unit]) throw new BoxError(403, NEVER_RESTART[unit]);
    if (!RESTARTABLE.includes(unit)) throw new BoxError(403, `Only these services can be restarted from here: ${RESTARTABLE.map((u) => u.replace(/\.service$/, '')).join(', ')}.`);
    const st = await this.unitState(unit);
    if (!st || st.LoadState !== 'loaded') throw new BoxError(404, `${unit} is not installed on this box.`);
    let check = '';
    if (unit === 'apache2.service') {
      // A restart with a broken config would leave every site down, CodeWorks' front door included.
      const t = await this.d.run('sudo', ['-n', SUDO.apache2ctl, 'configtest'], 15_000);
      const out = safeText(`${t.stdout}\n${t.stderr}`.trim(), 2000);
      if (t.code !== 0) {
        const sudoFailed = t.refused || t.missing || t.timedOut || /^sudo(-rs)?:/m.test(t.stderr);
        const done = action === 'reload' ? 'reloaded' : 'restarted';
        throw new BoxError(409, sudoFailed ? `Couldn't check Apache's config first (${sudoProblem(t)}). Nothing was ${done}.`
          : `Apache's config test failed, so a ${action} would leave every site on this box down. Nothing was ${done}.`, { output: out });
      }
      check = out.split('\n').filter(Boolean).pop() ?? 'Syntax OK';
    }
    const argv = serviceArgv(unit, action);
    const payload: ServicePayload = { kind: 'box-service-restart', unit, argv, action };
    return {
      command: commandText('sudo', argv), effect: serviceEffect(unit, st, check, action), token: this.d.tokens.create(payload),
      unit, state: `${st.ActiveState}${st.SubState ? ` (${st.SubState})` : ''}`, dropsConnection: unit === 'apache2.service' && action === 'restart',
    };
  }

  /** POST /service/apply { token } → runs exactly the previewed restart. */
  async applyService(body: unknown): Promise<{ ok: boolean; output: string; unit: string; state: string | null }> {
    this.notBusy();
    const p = this.d.tokens.take((body as { token?: unknown } | null)?.token) as Partial<ServicePayload> | null;
    if (!p || p.kind !== 'box-service-restart' || typeof p.unit !== 'string' || !isStrings(p.argv)) {
      throw new BoxError(400, 'That confirmation has expired, was already used, or is for something else. Preview the restart again.');
    }
    const { unit, argv } = p as ServicePayload;
    const action: ServiceAction = p.action === 'reload' ? 'reload' : 'restart';
    const allowed = action === 'reload' ? RELOADABLE.includes(unit) : RESTARTABLE.includes(unit);
    if (!allowed || !same(argv, serviceArgv(unit, action))) throw new BoxError(400, 'That confirmation does not match an allowed restart or reload.');
    return this.exclusive(async () => {
      const r = await this.d.run('sudo', argv, RESTART_MS);
      this.invalidate();
      const said = safeText(`${r.stdout}\n${r.stderr}`.trim(), 4000);
      if (r.code !== 0) return { ok: false, output: said || sudoProblem(r) || `exit code ${r.code}`, unit, state: null };
      if (argv.includes('--no-block')) {
        return { ok: true, output: [said, 'Restart queued. Apache now waits for open connections to finish, then starts again; this page will lose its connection meanwhile. Reload it in a minute or two.'].filter(Boolean).join('\n'), unit, state: null };
      }
      const after = await this.unitState(unit);
      const state = after ? `${after.ActiveState}${after.SubState ? ` (${after.SubState})` : ''}` : null;
      const note = action === 'reload' ? `Apache re-read its configuration; it is ${state ?? 'in an unknown state'}.` : `${unit} is now ${state ?? 'in an unknown state'}.`;
      return { ok: after ? after.ActiveState === 'active' : true, output: [said, note].filter(Boolean).join('\n'), unit, state };
    });
  }

  /** POST /snapshot/preview {} → the exact command (`sudo -n /usr/local/bin/snap`), what it does, and a token. */
  async previewSnapshot(): Promise<{ command: string; effect: string; token: string; name: string; size: number | null; vgFree: number | null; warning?: string }> {
    const script = readText(this.d.paths.snapScript, 64 * 1024);
    if (script === null) throw new BoxError(404, `There is no snapshot script at ${SNAP_SCRIPT}.`);
    const size = parseSnapSize(script);
    const lv = await this.snapshots(); // fresh: this decides whether it fits
    if (!lv.available) throw new BoxError(409, `Can't read the snapshots right now: ${lv.reason}`);
    if (size !== null && lv.vgFree !== null && lv.vgFree < size) {
      const oldest = lv.items[0];
      throw new BoxError(409, `Only ${gib(lv.vgFree)} is free in ${VG}, so a ${gib(size)} snapshot won't fit. Remove an old snapshot first${oldest ? ` (for example: ${oldest.removeCommand})` : ''}.`, { removeCommands: lv.items.map((s) => s.removeCommand) });
    }
    const name = snapName(this.d.now());
    const effect = `Takes an LVM snapshot of the root filesystem, named ${name} (after the minute it runs)${size !== null ? `, with ${gib(size)} of space for changes` : ''}. `
      + `It is a rollback point for the system on /, but NOT for ${profile().dataRoot}: ${profile().dataRoot} is a separate filesystem and is not covered. `
      + `A snapshot that fills to 100% becomes unusable; ${profile().snapshotCleanup} `
      + `Rolling back is done only from a terminal (rollback ${name}); CodeWorks never does it.`
      + (lv.vgFree !== null ? ` ${gib(lv.vgFree)} is free in ${VG}.` : '');
    const payload: SnapshotPayload = { kind: 'box-snapshot', argv: SNAP_ARGV };
    return { command: commandText('sudo', SNAP_ARGV), effect, token: this.d.tokens.create(payload), name, size, vgFree: lv.vgFree, ...(lv.warning ? { warning: lv.warning } : {}) };
  }

  /** POST /snapshot/apply { token } → runs `sudo -n /usr/local/bin/snap` once. */
  async applySnapshot(body: unknown): Promise<{ ok: boolean; output: string; name: string | null; warnings: string[] }> {
    this.notBusy();
    const p = this.d.tokens.take((body as { token?: unknown } | null)?.token) as Partial<SnapshotPayload> | null;
    if (!p || p.kind !== 'box-snapshot' || !isStrings(p.argv) || !same(p.argv, SNAP_ARGV)) {
      throw new BoxError(400, 'That confirmation has expired, was already used, or is for something else. Preview the snapshot again.');
    }
    return this.exclusive(async () => {
      const r = await this.d.run('sudo', SNAP_ARGV, SNAP_MS);
      this.invalidate();
      const output = safeText(`${r.stdout}\n${r.stderr}`.trim(), 4000);
      return {
        ok: r.code === 0,
        output: output || sudoProblem(r) || `exit code ${r.code}`,
        name: /\bCreated (snap-[\w-]+)/.exec(output)?.[1] ?? null,
        warnings: output.split('\n').map((l) => l.trim()).filter((l) => /^WARNING:/.test(l)),
      };
    });
  }
}
