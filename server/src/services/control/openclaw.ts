import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import type { TLSSocket } from 'node:tls';
import { create as createToken, take as takeToken } from './tokens.js';
import { checkPin } from './pin.js';
import { profile } from '../../profile/index.js';

/**
 * OpenClaw (the assistant's gateway) for the Control tab: status, config with secrets masked, pending pairings, logs, and
 * a config patch that the owner previews (OpenClaw's own --dry-run plus a diff) before applying exactly what he saw.
 *
 * OpenClaw runs as the dedicated user `openclaw`, whose home owner can't read, so its CLI runs as that user:
 *   sudo -n -H -u openclaw <node> <openclaw/dist/index.js> <args>
 * through execFile (no shell), with timeouts, and only with the exact argument shapes in cliArgsAllowed(). Nothing
 * here approves pairings, restarts anything, or upgrades OpenClaw: the release it may be held to, and why, are the edition's
 * profile (profile().openclaw.pinned). Facts below were checked read-only against an installed OpenClaw.
 *
 * Secrets: OpenClaw's CLI already prints secret values as __OPENCLAW_REDACTED__; on top of that every value under a
 * secret-looking key (secrets, auth, env, headers, *Key, *Token, *Secret, password...) and every token-looking string
 * becomes '••••' before anything leaves this module. Names stay visible. Patches with inline secrets are refused.
 *
 * Patches travel on stdin (`config patch --stdin`), never through a file: nothing is written to disk, no file has to be
 * readable by both users, and there is nothing to clean up or swap between the preview and the apply.
 */

/** This server's OpenClaw, as the edition's profile says (profile().openclaw), read when asked. */
export const OPENCLAW = {
  get user() { return profile().openclaw.user; },
  get node() { return profile().openclaw.node; },
  get entry() { return profile().openclaw.entry; },
  get configPath() { return profile().openclaw.configPath; },
  /** The owner keeps every applied patch here, numbered (01-core.json5 …), for git; empty: patches aren't saved. */
  get patchesDir() { return profile().openclawPatchesDir; },
  /** The release it is held to (null: none). */
  get pinnedVersion(): string | null { return profile().openclaw.pinned?.version ?? null; },
  get health() { return { host: '127.0.0.1', port: profile().openclaw.healthPort, path: '/healthz' }; },
  get controlUi() { return profile().openclawControlUrl; },
  get dashboards() { return profile().assistantDashboards; },
  /** The gateway is a systemd --user unit of the OpenClaw user (lingering), not a system unit. */
  get gatewayUnit() { return profile().openclaw.gatewayUnit; },
};

export const MASK = '••••';
export const OC_REDACTED = '__OPENCLAW_REDACTED__';
export const MAX_PATCH_BYTES = 64 * 1024;
export const MAX_LOG_LINES = 1000;

const SUDO = '/usr/bin/sudo';
const PS = '/usr/bin/ps';
const SYSTEMCTL = '/usr/bin/systemctl';
const JOURNALCTL = '/usr/bin/journalctl';
const asOpenclaw = (): readonly string[] => ['-n', '-H', '-u', OPENCLAW.user];

/** Top-level keys of openclaw.json (OpenClaw's schema, minus $schema): read one by one when the gateway is down. */
export const TOP_KEYS = [
  'meta', 'env', 'wizard', 'diagnostics', 'logging', 'update', 'telemetry', 'browser', 'ui', 'secrets', 'auth',
  'accessGroups', 'acp', 'models', 'nodeHost', 'agents', 'worktreeRoot', 'tools', 'security', 'bindings', 'broadcast',
  'attachments', 'messages', 'tts', 'commands', 'approvals', 'session', 'cron', 'transcripts', 'hooks', 'channels',
  'discovery', 'talk', 'gateway', 'cloudWorkers', 'desktop', 'memory', 'mcp', 'skills', 'plugins', 'surfaces', 'proxy',
] as const;

/* ---------------------------------------------------------------- commands: allowlist and runner */

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The only `openclaw ...` argument lists CodeWorks runs. `withInput`: stdin is only ever fed to `config patch --stdin`. */
export function cliArgsAllowed(args: readonly string[], withInput = false): boolean {
  if (same(args, ['config', 'patch', '--stdin', '--dry-run', '--json']) || same(args, ['config', 'patch', '--stdin'])) return withInput;
  if (withInput) return false;
  const exact: ReadonlyArray<readonly string[]> = [
    ['--version'],
    ['gateway', 'call', 'config.get', '--json'],
    ['gateway', 'call', 'status', '--json'],
    ['devices', 'list', '--json'],
    ['nodes', 'list', '--json'],
  ];
  if (exact.some((e) => same(args, e))) return true;
  if (args.length === 4 && args[0] === 'config' && args[1] === 'get' && (TOP_KEYS as readonly string[]).includes(args[2]) && args[3] === '--json') return true;
  return args.length === 4 && args[0] === 'logs' && args[1] === '--json' && args[2] === '--limit'
    && /^[1-9]\d{0,3}$/.test(args[3]) && Number(args[3]) <= MAX_LOG_LINES;
}

/** Every program + argument list this module may execute. Anything else is refused before it reaches the runner. */
export function commandAllowed(file: string, args: readonly string[], withInput = false): boolean {
  if (file === SUDO) {
    const head = [...asOpenclaw(), OPENCLAW.node, OPENCLAW.entry];
    if (same(args.slice(0, head.length), head)) return cliArgsAllowed(args.slice(head.length), withInput);
    if (withInput) return false;
    return args.length === 12 && same(args.slice(0, 4), asOpenclaw()) && /^XDG_RUNTIME_DIR=\/run\/user\/\d{1,10}$/.test(args[4])
      && same(args.slice(5), [SYSTEMCTL, '--user', 'show', OPENCLAW.gatewayUnit, '--no-pager', '-p', 'ActiveState,SubState,ActiveEnterTimestamp']);
  }
  if (withInput) return false;
  if (file === PS) return same(args, ['-u', OPENCLAW.user, '-o', 'pid=,etimes=,args=']);
  if (file === SYSTEMCTL) return same(args, ['list-units', '--type=service', '--all', '--no-legend', '--plain', '--no-pager', ...unitGlobs()]);
  if (file === JOURNALCTL) {
    return args.length === 6 && args[0] === `_SYSTEMD_USER_UNIT=${OPENCLAW.gatewayUnit}` && args[1] === '-n'
      && /^[1-9]\d{0,3}$/.test(args[2]) && Number(args[2]) <= MAX_LOG_LINES && same(args.slice(3), ['--no-pager', '-o', 'short-iso']);
  }
  return false;
}

export interface RunResult { code: number | null; stdout: string; stderr: string; error?: string }
export type Runner = (file: string, args: string[], opts: { input?: string; timeoutMs: number; maxBuffer: number }) => Promise<RunResult>;

/** execFile, no shell, a clean environment, cwd / (the openclaw user can't enter the owner's folders). */
export const execRunner: Runner = (file, args, opts) => new Promise((resolve) => {
  const child = execFile(file, args, {
    cwd: '/', timeout: opts.timeoutMs, maxBuffer: opts.maxBuffer, encoding: 'utf8', windowsHide: true,
    env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
  }, (err, stdout, stderr) => {
    if (!err) return resolve({ code: 0, stdout, stderr });
    const e = err as Error & { code?: unknown; killed?: boolean; signal?: string | null };
    resolve({
      code: typeof e.code === 'number' ? e.code : null, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''),
      error: e.killed ? 'timed out' : typeof e.code === 'string' ? e.code : e.signal ? `ended by ${e.signal}` : undefined,
    });
  });
  child.stdin?.on('error', () => { /* it closed stdin early; its exit status says the rest */ });
  child.stdin?.end(opts.input ?? '');
});

/** At most `max` commands at once (each OpenClaw CLI call is a full Node process). */
class Limiter {
  private active = 0;
  private waiting: Array<() => void> = [];
  constructor(private max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active < this.max) this.active++;
    else await new Promise<void>((r) => this.waiting.push(r)); // the finishing call hands its slot over
    try { return await fn(); } finally { const next = this.waiting.shift(); if (next) next(); else this.active--; }
  }
}

/* ---------------------------------------------------------------- secrets */

const SECRET_SUBTREES = new Set(['secrets', 'auth', 'oauth', 'env', 'headers', 'credentials', 'cookies']);
const SECRET_NAME = /(key|token|secret|password|passwd|passphrase|authorization|authheader|cookie|credential|credentials|webhook|webhookurl)$/;
const NOT_SECRET_NAME = /(sessionkey|mainkey)$/; // OpenClaw session identifiers, not credentials
const PREFIXED = 'sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}'
  + '|glpat-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|ya29\\.[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}';
const PREFIXED_ANCHORED = new RegExp(`^(?:${PREFIXED})`);
const PREFIXED_ANYWHERE = new RegExp(`\\b(?:${PREFIXED})`, 'g');
const SECRET_KV = /(["']?[A-Za-z0-9_.-]*(?:api[_-]?key|token|secret|passw(?:or)?d|passphrase|credential|cookie|authorization|private[_-]?key)["']?)(\s*[:=]\s*)(["']?)([^\s"',;&}\]]+)\3/gi;

/** Is this key's value (or everything under it) a secret? Names like apiKey, botToken, clientSecret, password, auth, env. */
export function isSecretKey(name: string): boolean {
  const n = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SECRET_SUBTREES.has(n)) return true;
  return SECRET_NAME.test(n) && !NOT_SECRET_NAME.test(n);
}

/** A string that looks like a credential whatever its key: known key prefixes, or a long opaque token. */
export function looksLikeSecretValue(s: string): boolean {
  if (s.length < 20 || /\s/.test(s)) return false;
  if (PREFIXED_ANCHORED.test(s)) return true;
  return s.length >= 32 && /^[A-Za-z0-9_\-+=.]+$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s) && (s.match(/\./g)?.length ?? 0) < 2;
}

export function stripAnsi(s: string): string {
  return s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '');
}

/** Free text (logs, CLI output) with credentials masked: auth headers, URL logins, key=value pairs, tokens. */
export function maskText(s: string): string {
  return stripAnsi(s)
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${MASK}`)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]*@/gi, `$1${MASK}@`)
    .replace(SECRET_KV, (m, k: string, sep: string, q: string, v: string) => (/^\d+$/.test(v) || v === MASK ? m : `${k}${sep}${q}${MASK}${q}`))
    .replace(PREFIXED_ANYWHERE, MASK)
    .replace(/[A-Za-z0-9_\-+=]{32,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? MASK : m));
}

/** A URL with its login, secret-looking query values and secret-looking path segments masked. */
function maskUrl(s: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  return s.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, `$1${MASK}@`)
    .replace(/([?&;])([^=&#;]+)=([^&#;]*)/g, (m, sep: string, k: string, v: string) => (isSecretKey(k) || looksLikeSecretValue(v) ? `${sep}${k}=${MASK}` : m))
    .replace(/\/([^/?#]{20,})/g, (m, seg: string) => (looksLikeSecretValue(seg) ? `/${MASK}` : m));
}

type PathSeg = string | number;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** OpenClaw's path syntax: dots for plain keys, brackets for indexes and odd keys. */
export function fmtPath(path: readonly PathSeg[]): string {
  let out = '';
  for (const s of path) {
    if (typeof s === 'number') out += `[${s}]`;
    else if (/^[A-Za-z_$][\w$-]*$/.test(s)) out += out ? `.${s}` : s;
    else out += `[${JSON.stringify(s)}]`;
  }
  return out || '<root>';
}

/**
 * Inside a secret section, these keys describe how a secret is set up rather than holding it (gateway.auth.mode, a
 * key's source and provider): shown when the value is a plain, short, non-secret-looking scalar. ids, paths and
 * anything else there stay masked.
 */
const DESCRIPTOR_KEYS = new Set(['mode', 'source', 'provider', 'type', 'kind', 'enabled', 'strategy', 'scheme', 'method']);
/** Sections whose keys are free-form names (environment variables, headers, cookies): nothing in them is ever shown,
 * whatever it is called (an env var named MODE can hold a password). */
const OPAQUE_SUBTREES = new Set(['env', 'headers', 'cookies', 'credentials']);
function harmlessDescriptor(key: PathSeg | undefined, v: unknown): boolean {
  if (typeof key !== 'string' || !DESCRIPTOR_KEYS.has(key.toLowerCase())) return false;
  if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return true;
  return typeof v === 'string' && v !== OC_REDACTED && v.length > 0 && v.length <= 40 && /^[A-Za-z0-9_.:/-]+$/.test(v) && !looksLikeSecretValue(v);
}

/**
 * The config with every secret replaced by '••••' (keys kept), and the paths that were masked. `changed`: leaf paths a
 * patch changes; a masked one shows as '•••• (changed)' so a secret-only change still shows up in the diff.
 */
export function maskConfig(value: unknown, changed?: ReadonlySet<string>): { value: unknown; secretPaths: string[] } {
  const secretPaths: string[] = [];
  const walk = (v: unknown, path: PathSeg[], forced: boolean, opaque: boolean): unknown => {
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...path, i], forced, opaque));
    if (isObj(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x, [...path, k], forced || isSecretKey(k), opaque || OPAQUE_SUBTREES.has(k.toLowerCase().replace(/[^a-z0-9]/g, '')));
      return out;
    }
    if (v === null || v === undefined) return v;
    if ((forced && (opaque || !harmlessDescriptor(path[path.length - 1], v))) || v === OC_REDACTED || (typeof v === 'string' && looksLikeSecretValue(v))) {
      const p = fmtPath(path);
      secretPaths.push(p);
      return changed?.has(p) ? `${MASK} (changed)` : MASK;
    }
    if (typeof v === 'string') {
      const m = maskUrl(v);
      if (m !== v) secretPaths.push(fmtPath(path));
      return m;
    }
    return v;
  };
  return { value: walk(value, [], false, false), secretPaths };
}

/* ---------------------------------------------------------------- JSON5 (patches) */

export class Json5Error extends Error {}
const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$\u200C\u200D]/u;
const NUMBER = /[+-]?(?:Infinity|NaN|0[xX][0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/y;
const BLANK = /[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;

/**
 * A strict JSON5 reader (comments, unquoted keys, single quotes, trailing commas, hex numbers, line continuations).
 * Infinity/NaN, __proto__/constructor/prototype keys and anything past 64 levels are refused. The result is sent to
 * OpenClaw re-serialised as plain JSON, so what OpenClaw applies is exactly what the diff was computed from.
 */
export function parseJson5(text: string): unknown {
  let i = 0;
  const fail = (what: string): never => {
    const before = text.slice(0, i);
    const line = before.split(/\r\n|\r|\n/).length;
    const col = i - Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r'));
    throw new Json5Error(`${what} (line ${line}, column ${col})`);
  };
  const skip = () => {
    while (i < text.length) {
      if (text.startsWith('//', i)) { i += 2; while (i < text.length && !'\n\r\u2028\u2029'.includes(text[i])) i++; }
      else if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i + 2); if (end < 0) fail('Unterminated comment'); i = end + 2; }
      else if (BLANK.test(text[i])) i++;
      else return;
    }
  };
  const str = (): string => {
    const q = text[i++];
    let s = '';
    for (;;) {
      if (i >= text.length) fail('Unterminated string');
      const c = text[i++];
      if (c === q) return s;
      if (c === '\n' || c === '\r') fail('Line break inside a string');
      if (c !== '\\') { s += c; continue; }
      if (i >= text.length) fail('Unterminated string');
      const e = text[i++];
      if (e === 'b') s += '\b';
      else if (e === 'f') s += '\f';
      else if (e === 'n') s += '\n';
      else if (e === 'r') { s += '\r'; }
      else if (e === 't') s += '\t';
      else if (e === 'v') s += '\v';
      else if (e === '0') { if (/[0-9]/.test(text[i] ?? '')) fail('Octal escapes are not allowed'); s += '\0'; }
      else if (e === 'x' || e === 'u') {
        const n = e === 'x' ? 2 : 4;
        const h = text.slice(i, i + n);
        if (!new RegExp(`^[0-9a-fA-F]{${n}}$`).test(h)) fail(`Bad \\${e} escape`);
        s += String.fromCharCode(parseInt(h, 16));
        i += n;
      } else if (e === '\r') { if (text[i] === '\n') i++; } // line continuation
      else if (e === '\n' || e === '\u2028' || e === '\u2029') { /* line continuation */ }
      else if (/[1-9]/.test(e)) fail('Bad escape');
      else s += e;
    }
  };
  const ident = (): string => {
    let s = '';
    while (i < text.length) {
      const ch = String.fromCodePoint(text.codePointAt(i)!);
      if (!(s ? ID_PART : ID_START).test(ch)) break;
      s += ch;
      i += ch.length;
    }
    if (!s) fail('Expected a key');
    return s;
  };
  const num = (): number => {
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(text);
    if (!m) return fail('Unexpected character');
    const raw = m[0];
    if (/Infinity|NaN/.test(raw)) fail('Infinity and NaN are not allowed');
    if (/^[+-]?0\d/.test(raw)) fail('Leading zeros are not allowed');
    i += raw.length;
    if (i < text.length && ID_PART.test(text[i])) fail('Unexpected character after a number');
    const neg = raw.startsWith('-');
    const body = raw.replace(/^[+-]/, '');
    const v = /^0x/i.test(body) ? parseInt(body.slice(2), 16) : Number(body);
    if (!Number.isFinite(v)) fail('Number out of range');
    return neg ? -v : v;
  };
  const value = (depth: number): unknown => {
    skip();
    if (depth > 64) fail('Nested too deeply');
    if (i >= text.length) fail('Unexpected end of the patch');
    const c = text[i];
    if (c === '{') return obj(depth);
    if (c === '[') return arr(depth);
    if (c === '"' || c === "'") return str();
    for (const [w, v] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(w, i) && !ID_PART.test(text[i + w.length] ?? '')) { i += w.length; return v; }
    }
    return num();
  };
  /** Skip blanks; running out of text here means the patch was cut short. */
  const more = () => { skip(); if (i >= text.length) fail('Unexpected end of the patch'); };
  const obj = (depth: number): Record<string, unknown> => {
    i++;
    const out: Record<string, unknown> = {};
    more();
    if (text[i] === '}') { i++; return out; }
    for (;;) {
      more();
      const key = text[i] === '"' || text[i] === "'" ? str() : ident();
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') fail(`The key "${key}" is not allowed`);
      more();
      if (text[i] !== ':') fail('Expected ":"');
      i++;
      out[key] = value(depth + 1);
      more();
      if (text[i] === ',') { i++; more(); if (text[i] === '}') { i++; return out; } continue; }
      if (text[i] === '}') { i++; return out; }
      fail('Expected "," or "}"');
    }
  };
  const arr = (depth: number): unknown[] => {
    i++;
    const out: unknown[] = [];
    more();
    if (text[i] === ']') { i++; return out; }
    for (;;) {
      out.push(value(depth + 1));
      more();
      if (text[i] === ',') { i++; more(); if (text[i] === ']') { i++; return out; } continue; }
      if (text[i] === ']') { i++; return out; }
      fail('Expected "," or "]"');
    }
  };
  const v = value(0);
  skip();
  if (i < text.length) fail('Unexpected text after the end of the patch');
  return v;
}

/* ---------------------------------------------------------------- patches and diffs */

/** OpenClaw's `config patch` merge: objects merge recursively, arrays and scalars replace, null deletes the key. */
export function mergePatch(base: unknown, patch: unknown): unknown {
  if (!isObj(patch)) return patch;
  const out: Record<string, unknown> = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

function leafMap(v: unknown, path: PathSeg[] = [], out = new Map<string, string>()): Map<string, string> {
  if (Array.isArray(v)) { if (!v.length) out.set(fmtPath(path), '[]'); v.forEach((x, i) => leafMap(x, [...path, i], out)); }
  else if (isObj(v)) { const ks = Object.keys(v); if (!ks.length) out.set(fmtPath(path), '{}'); for (const k of ks) leafMap(v[k], [...path, k], out); }
  else out.set(fmtPath(path), JSON.stringify(v));
  return out;
}

/** Leaf paths whose value differs (changed, added or removed). */
export function changedPaths(before: unknown, after: unknown): Set<string> {
  const a = leafMap(before), b = leafMap(after);
  const out = new Set<string>();
  for (const [k, v] of a) if (b.get(k) !== v) out.add(k);
  for (const k of b.keys()) if (!a.has(k)) out.add(k);
  return out;
}

const stable = (v: unknown): unknown => (Array.isArray(v) ? v.map(stable) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v);
/** Fingerprint of the (already redacted) config, so an apply can tell that the config changed since its preview. */
export const stateHash = (parsed: unknown) => crypto.createHash('sha256').update(JSON.stringify(stable(parsed))).digest('hex');

/** A unified diff of two texts (3 lines of context). */
export function unifiedDiff(aText: string, bText: string, labels: [string, string] = ['a', 'b'], context = 3): string {
  const a = aText.split('\n'), b = bText.split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf), bm = b.slice(pre, b.length - suf);
  type Op = { t: ' ' | '-' | '+'; s: string };
  const mid: Op[] = [];
  const n = am.length, m = bm.length;
  if ((n + 1) * (m + 1) > 1_000_000) { for (const s of am) mid.push({ t: '-', s }); for (const s of bm) mid.push({ t: '+', s }); }
  else {
    const dp = new Uint32Array((n + 1) * (m + 1)); // dp[i][j] = LCS of am[i..] and bm[j..]
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      dp[i * (m + 1) + j] = am[i] === bm[j] ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) { mid.push({ t: ' ', s: am[i] }); i++; j++; }
      else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) mid.push({ t: '-', s: am[i++] });
      else mid.push({ t: '+', s: bm[j++] });
    }
    while (i < n) mid.push({ t: '-', s: am[i++] });
    while (j < m) mid.push({ t: '+', s: bm[j++] });
  }
  const ops: Op[] = [...a.slice(0, pre).map((s) => ({ t: ' ' as const, s })), ...mid, ...a.slice(a.length - suf).map((s) => ({ t: ' ' as const, s }))];
  const changes = ops.map((o, k) => (o.t === ' ' ? -1 : k)).filter((k) => k >= 0);
  if (!changes.length) return '';
  const out = [`--- ${labels[0]}`, `+++ ${labels[1]}`];
  // Line numbers before each op.
  const aAt: number[] = [], bAt: number[] = [];
  for (let k = 0, x = 1, y = 1; k < ops.length; k++) { aAt.push(x); bAt.push(y); if (ops[k].t !== '+') x++; if (ops[k].t !== '-') y++; }
  for (let c = 0; c < changes.length;) {
    const start = Math.max(0, changes[c] - context);
    let end = changes[c];
    while (c + 1 < changes.length && changes[c + 1] - end <= 2 * context) end = changes[++c];
    c++;
    const stop = Math.min(ops.length - 1, end + context);
    const hunk = ops.slice(start, stop + 1);
    const aLen = hunk.filter((o) => o.t !== '+').length, bLen = hunk.filter((o) => o.t !== '-').length;
    out.push(`@@ -${aLen ? aAt[start] : aAt[start] - 1},${aLen} +${bLen ? bAt[start] : bAt[start] - 1},${bLen} @@`);
    for (const o of hunk) out.push(o.t + o.s);
  }
  return out.join('\n');
}

/**
 * Why a patch must not be sent, or null. Refused: masked placeholders copied from the config view, inline secrets
 * (the owner's practice is a 0600 file in ~openclaw/.openclaw/secrets referenced as a SecretRef), OpenClaw's own `meta`,
 * and update settings that could move OpenClaw off its pinned version.
 */
export function patchProblem(patch: Record<string, unknown>): string | null {
  if (!Object.keys(patch).length) return 'The patch is empty.';
  if ('meta' in patch) return '`meta` is maintained by OpenClaw itself; leave it out of the patch.';
  if ('update' in patch && (!isObj(patch.update) || Object.keys(patch.update).some((k) => k !== 'checkOnStart'))) {
    const held = profile().openclaw.pinned;
    if (held) return `OpenClaw is pinned to ${held.version} on purpose (${held.why}), so update settings other than update.checkOnStart aren't changed from here.`;
  }
  const problems: string[] = [];
  const walk = (v: unknown, path: PathSeg[], key: string) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i], key));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, [...path, k], k);
    else if (typeof v === 'string') {
      if (v.includes(MASK) || v.includes(OC_REDACTED)) problems.push(`${fmtPath(path)} holds a masked placeholder (${MASK}), not a real value`);
      else if (isSecretKey(key) || looksLikeSecretValue(v)) problems.push(`${fmtPath(path)} looks like an inline secret`);
    }
  };
  walk(patch, [], '');
  if (!problems.length) return null;
  return `${problems.slice(0, 5).join('; ')}. Leave masked keys out of the patch; for a secret, store it in a 0600 file under ${path.join(path.dirname(OPENCLAW.configPath), 'secrets')} and reference it, e.g. { source: "file", provider: "<name>", id: "value" }.`;
}

/* ---------------------------------------------------------------- small parsers */

/** The JSON document a `--json` CLI call printed (OpenClaw may print other lines around it). */
export function parseCliJson(stdout: string): unknown {
  const s = stripAnsi(stdout).trim();
  if (!s) return undefined;
  try { return JSON.parse(s); } catch { /* look for the document inside */ }
  let from = s.search(/[[{]/);
  for (let tries = 0; from >= 0 && tries < 5; tries++) {
    const close = s.lastIndexOf(s[from] === '{' ? '}' : ']');
    for (const cand of [s.slice(from), close > from ? s.slice(from, close + 1) : '']) {
      if (!cand) continue;
      try { return JSON.parse(cand); } catch { /* try the next candidate */ }
    }
    const next = s.slice(from + 1).search(/[[{]/);
    from = next < 0 ? -1 : from + 1 + next;
  }
  return undefined;
}

const cliError = (v: unknown): string | null => (isObj(v) && v.ok === false && isObj(v.error) ? String(v.error.message ?? 'error') : null);

/** "OpenClaw 2030.4.1 (abc1234)" → "2030.4.1". */
export function parseVersion(text: string): string | null {
  return /\bOpenClaw\s+v?(\d{4}\.\d{1,2}\.\d{1,3}(?:[-+][\w.]+)?)/.exec(stripAnsi(text))?.[1] ?? null;
}

export function formatDuration(sec: number): string {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  return m ? `${m}m` : `${Math.max(0, Math.floor(sec))}s`;
}

/** One line of `openclaw logs --json` → "2026-10-10 12:23:19 INFO  [ws] message" (masked); null for meta lines. */
export function formatLogEntry(j: unknown): string | null {
  if (!isObj(j)) return null;
  if (j.type === 'notice') return typeof j.message === 'string' && !/truncated/i.test(j.message) ? `— ${maskText(j.message)}` : null;
  if (j.type !== 'log') return null;
  const t = typeof j.time === 'string' ? j.time.replace('T', ' ').replace(/\.\d+(?=[+-]\d\d:\d\d$|Z$)/, '').replace(/(?:[+-]\d\d:\d\d|Z)$/, '') : '';
  const level = String(j.level ?? '').toUpperCase().padEnd(5);
  const sub = typeof j.subsystem === 'string' && j.subsystem ? `[${j.subsystem}] ` : '';
  return cleanLine(`${t} ${level} ${sub}${typeof j.message === 'string' ? j.message : JSON.stringify(j.message ?? '')}`);
}

const cleanLine = (s: string) => maskText(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, 4000);

/** Pending pairing requests, reduced to fields that identify the request (no keys, no tokens). */
const PENDING_FIELDS = ['requestId', 'deviceId', 'nodeId', 'displayName', 'platform', 'deviceFamily', 'modelIdentifier', 'version', 'clientId',
  'clientMode', 'role', 'roles', 'scopes', 'caps', 'commands', 'permissions', 'remoteIp', 'isRepair', 'silent', 'ts', 'createdAtMs', 'requestedAtMs'];
export function safePending(item: unknown): Record<string, unknown> {
  if (!isObj(item)) return {};
  const out: Record<string, unknown> = {};
  const safe = (v: unknown): unknown => {
    if (typeof v === 'string') return v.slice(0, 300);
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
    if (Array.isArray(v)) return v.slice(0, 100).filter((x) => ['string', 'number', 'boolean'].includes(typeof x)).map(safe);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).slice(0, 50).filter(([, x]) => typeof x === 'boolean'));
    return undefined;
  };
  for (const k of PENDING_FIELDS) if (k in item) { const v = safe(item[k]); if (v !== undefined) out[k] = v; }
  return out;
}

/* ---------------------------------------------------------------- the service */

export interface HealthProbe { live: boolean; status: string; fingerprint?: string; certNotAfter?: string }

/**
 * The gateway's /healthz on loopback. Its TLS certificate is self-signed on purpose (the phone pins its SHA-256), so a
 * CA check can't pass: the fingerprint is read instead, to compare with the pin. Nothing secret is sent.
 */
export function probeGateway(): Promise<HealthProbe> {
  return new Promise((resolve) => {
    // agent:false = a fresh TLS handshake every time; a resumed (cached) TLS session sends no certificate to read.
    const req = https.get({ ...OPENCLAW.health, agent: false, rejectUnauthorized: false, timeout: 3000 }, (res) => {
      const cert = (res.socket as TLSSocket).getPeerCertificate?.();
      const fingerprint = cert?.fingerprint256 || undefined;
      const until = cert?.valid_to ? new Date(cert.valid_to) : null;
      const certNotAfter = until && !Number.isNaN(until.getTime()) ? until.toISOString() : undefined;
      let body = '';
      res.on('data', (d: Buffer) => { if (body.length < 2000) body += d.toString('utf8'); });
      res.on('end', () => {
        try { const j = JSON.parse(body) as { ok?: boolean; status?: string }; resolve({ live: j.ok === true, status: String(j.status ?? (j.ok ? 'live' : 'unknown')), fingerprint, certNotAfter }); }
        catch { resolve({ live: res.statusCode === 200, status: `HTTP ${res.statusCode}`, fingerprint, certNotAfter }); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ live: false, status: 'no answer' }); });
    req.on('error', (e) => resolve({ live: false, status: (e as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'not running' : 'unreachable' }));
  });
}

/** The openclaw user's uid from /etc/passwd (for its systemd --user manager), or null. */
function openclawUid(): number | null {
  try {
    const line = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find((l) => l.startsWith(`${OPENCLAW.user}:`));
    const uid = Number(line?.split(':')[2]);
    return Number.isInteger(uid) && uid > 0 ? uid : null;
  } catch { return null; }
}

export class ControlError extends Error {
  constructor(message: string, public statusCode: number) { super(message); }
}

export interface TokenApi { create(payload: unknown): string; take(token: string): unknown | null }
interface PatchToken { kind: 'openclaw-config-patch'; patch: string; stateHash: string; source: ConfigSource; changes: number; text?: string; saveAs?: string }

/** The comments of a JSON5 text (line and block comments), skipping anything inside strings. */
export function json5Comments(text: string): string[] {
  const out: string[] = [];
  let q: string | null = null;
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (q) { if (c === '\\') i += 2; else { if (c === q) q = null; i++; } continue; }
    if (c === '"' || c === "'") { q = c; i++; continue; }
    if (c === '/' && text[i + 1] === '/') { const end = text.indexOf('\n', i); out.push(text.slice(i + 2, end < 0 ? text.length : end)); i = end < 0 ? text.length : end; continue; }
    if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); out.push(text.slice(i + 2, end < 0 ? text.length : end)); i = end < 0 ? text.length : end + 2; continue; }
    i++;
  }
  return out;
}

/** Text that holds something credential-like: a known key format, a bearer/basic token, a URL login, a long opaque token. */
export function holdsSecret(s: string): boolean {
  if (new RegExp(`\\b(?:${PREFIXED})`).test(s)) return true;
  if (/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/i.test(s)) return true;
  if (/\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]+@/i.test(s)) return true;
  return (s.match(/[A-Za-z0-9_\-+=]{32,}/g) ?? []).some((m) => /\d/.test(m) && /[A-Za-z]/.test(m));
}

/** A patch file name part: lower-case letters, digits and dashes (e.g. "heartbeat-errands"); '' means don't save. */
export function patchSlug(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v.toLowerCase().replace(/\.json5?$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
}
type ConfigSource = 'gateway' | 'cli';
type ConfigRead = { ok: true; parsed: Record<string, unknown>; hash: string; source: ConfigSource; valid: boolean; issues: string[] } | { ok: false; reason: string };

/** A folder said short: its last three parts ("site/config/patches"). */
const shortFolder = (p: string) => p.split('/').filter(Boolean).slice(-3).join('/');

/** The services the Control tab lists: the home-only ones the edition names, and OpenClaw's. */
const unitGlobs = () => [...profile().extraUnitGlobs, 'openclaw*'];

export interface ControlDeps { runner?: Runner; probe?: () => Promise<HealthProbe>; tokens?: TokenApi; uid?: () => number | null; patchesDir?: string; now?: () => Date; pinFile?: string }

export class OpenClawControl {
  private runner: Runner;
  private probe: () => Promise<HealthProbe>;
  private tokens: TokenApi;
  private uid: () => number | null;
  private limiter = new Limiter(6);
  private versionCache: { at: number; value: { version: string | null; reason?: string } } | null = null;
  private applying: Promise<unknown> = Promise.resolve();
  private patchesDir: string;
  private now: () => Date;
  private pinFile: string | undefined;

  constructor(deps: ControlDeps = {}) {
    this.runner = deps.runner ?? execRunner;
    this.probe = deps.probe ?? probeGateway;
    this.tokens = deps.tokens ?? { create: createToken, take: takeToken };
    this.uid = deps.uid ?? openclawUid;
    this.patchesDir = deps.patchesDir ?? OPENCLAW.patchesDir;
    this.now = deps.now ?? (() => new Date());
    this.pinFile = deps.pinFile;
  }

  /**
   * After a patch applied: the owner's text as he wrote it, saved as the next numbered file in the patches folder (profile
   * openclawPatchesDir; his git practice), with a first line saying when CodeWorks applied it. Never overwrites a file.
   */
  private savePatchFile(text: string, slug: string): { path?: string; note?: string } {
    const dir = this.patchesDir;
    let names: string[];
    try { if (!fs.statSync(dir).isDirectory()) throw new Error('not a folder'); names = fs.readdirSync(dir); } catch { return { note: `${dir} isn't there, so the patch wasn't saved as a file.` }; }
    const nums = names.map((f) => /^(\d+)-/.exec(f)?.[1]).filter((x): x is string => !!x).map(Number);
    const d = this.now();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const body = `// Applied from CodeWorks (Control tab) on ${stamp}.\n${text.replace(/\s+$/, '')}\n`;
    for (let n = (nums.length ? Math.max(...nums) : 0) + 1, tries = 0; tries < 20; n++, tries++) {
      const file = `${dir}/${pad(n)}-${slug}.json5`;
      try { fs.writeFileSync(file, body, { flag: 'wx', mode: 0o644 }); return { path: file }; } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return { note: `The patch applied, but saving it as a file failed: ${(e as Error).message}` };
      }
    }
    return { note: 'The patch applied, but no free file number was found to save it under.' };
  }

  /** A sudo refusal, remembered for a minute so polling doesn't fill the auth log with failed attempts. */
  private sudoRefusal: { until: number; result: RunResult } | null = null;

  /** Run one allowlisted command. Anything else throws before anything is executed. */
  async run(file: string, args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<RunResult> {
    if (!commandAllowed(file, args, opts.input !== undefined)) throw new Error('Refused: that command is not on the OpenClaw allowlist.');
    if (file === SUDO && this.sudoRefusal && Date.now() < this.sudoRefusal.until) return { ...this.sudoRefusal.result };
    const r = await this.limiter.run(() => this.runner(file, [...args], { input: opts.input, timeoutMs: opts.timeoutMs ?? 20_000, maxBuffer: 8 * 1024 * 1024 }));
    if (file === SUDO) this.sudoRefusal = OpenClawControl.sudoRefused(r) ? { until: Date.now() + 60_000, result: r } : null;
    return r;
  }

  /** `openclaw <args>` as the openclaw user. */
  cli(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<RunResult> {
    return this.run(SUDO, [...asOpenclaw(), OPENCLAW.node, OPENCLAW.entry, ...args], opts);
  }

  /** Plain words for a failed command (masked; sudo refusals named as such). */
  static failure(r: RunResult): string {
    const err = stripAnsi(r.stderr).trim();
    const sudo = /^sudo(?:-rs)?:\s*(.+)$/m.exec(err);
    if (sudo && !r.stdout.trim()) return `CodeWorks can't run OpenClaw's command line as the ${OPENCLAW.user} user (sudo: ${maskText(sudo[1]).slice(0, 200)}).`;
    if (r.error === 'timed out') return "OpenClaw's command line didn't answer in time.";
    if (r.error && r.code === null) return `Couldn't run the command (${r.error}).`;
    const fromJson = cliError(parseCliJson(r.stdout));
    const last = (fromJson ?? err.split('\n').filter((l) => l.trim()).pop() ?? stripAnsi(r.stdout).trim().split('\n').pop() ?? '').trim();
    return maskText(last || `exit status ${r.code}`).slice(0, 500);
  }

  private static sudoRefused(r: RunResult): boolean {
    return r.code !== 0 && /^sudo(?:-rs)?:/m.test(stripAnsi(r.stderr)) && !r.stdout.trim();
  }

  async version(): Promise<{ version: string | null; reason?: string }> {
    if (this.versionCache && Date.now() - this.versionCache.at < 60_000) return this.versionCache.value;
    const r = await this.cli(['--version'], { timeoutMs: 15_000 });
    const version = r.code === 0 ? parseVersion(r.stdout) : null;
    const value = version ? { version } : { version: null, reason: OpenClawControl.failure(r) };
    if (version) this.versionCache = { at: Date.now(), value };
    return value;
  }

  private async services(): Promise<Array<{ unit: string; active: string; since?: string }>> {
    const uid = this.uid();
    const [sys, user] = await Promise.all([
      this.run(SYSTEMCTL, ['list-units', '--type=service', '--all', '--no-legend', '--plain', '--no-pager', ...unitGlobs()], { timeoutMs: 5000 }),
      uid === null ? Promise.resolve(null) : this.run(SUDO, [...asOpenclaw(), `XDG_RUNTIME_DIR=/run/user/${uid}`, SYSTEMCTL, '--user', 'show', OPENCLAW.gatewayUnit, '--no-pager', '-p', 'ActiveState,SubState,ActiveEnterTimestamp'], { timeoutMs: 5000 }),
    ]);
    const out: Array<{ unit: string; active: string; since?: string }> = [];
    const props = Object.fromEntries((user?.code === 0 ? user.stdout : '').split('\n').map((l) => /^(\w+)=(.*)$/.exec(l.trim())).filter((m): m is RegExpExecArray => !!m).map((m) => [m[1], m[2]]));
    out.push({
      unit: `${OPENCLAW.gatewayUnit} (user ${OPENCLAW.user})`,
      active: props.ActiveState ? `${props.ActiveState}${props.SubState ? ` (${props.SubState})` : ''}` : 'unknown',
      ...(props.ActiveEnterTimestamp ? { since: props.ActiveEnterTimestamp } : {}),
    });
    for (const l of sys.stdout.split('\n').map((x) => x.trim()).filter(Boolean)) {
      const [unit, , active, sub] = l.split(/\s+/);
      if (unit && active) out.push({ unit, active: `${active}${sub ? ` (${sub})` : ''}` });
    }
    return out;
  }

  private statusInFlight: Promise<Record<string, unknown>> | null = null;
  /** GET /status. Read-only; concurrent callers share one check. */
  status(): Promise<Record<string, unknown>> {
    this.statusInFlight ??= this.computeStatus().finally(() => { this.statusInFlight = null; });
    return this.statusInFlight;
  }

  private async computeStatus(): Promise<Record<string, unknown>> {
    const [ver, rt, health, ps, services] = await Promise.all([
      this.version(),
      this.cli(['gateway', 'call', 'status', '--json'], { timeoutMs: 15_000 }),
      this.probe(),
      this.run(PS, ['-u', OPENCLAW.user, '-o', 'pid=,etimes=,args='], { timeoutMs: 5000 }),
      this.services(),
    ]);
    const gw = ps.stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).find((m) => m && /openclaw\/dist\/index\.js gateway\b/.test(m[3]));
    const uptimeSec = gw ? Number(gw[2]) : null;
    const rtJson = rt.code === 0 ? parseCliJson(rt.stdout) : undefined;
    const runningVersion = isObj(rtJson) && typeof rtJson.runtimeVersion === 'string' ? rtJson.runtimeVersion : null;
    const fp = health.fingerprint ?? null;
    return {
      installed: ver.version !== null || !!gw,
      version: ver.version,
      runningVersion,
      pinnedVersion: OPENCLAW.pinnedVersion,
      versionMatchesPin: OPENCLAW.pinnedVersion !== null && (ver.version || runningVersion) ? [ver.version, runningVersion].every((v) => v === null || v === OPENCLAW.pinnedVersion) : null,
      // Whether a phone's pin is checked here, and where applied patches are kept (null: they aren't): the column words itself by these.
      pinHint: (() => { const p = profile().openclaw.phonePin; return p ? `${p.prefix}…${p.suffix}` : null; })(),
      patchesFolder: OPENCLAW.patchesDir ? shortFolder(OPENCLAW.patchesDir) : null,
      live: health.live,
      status: health.status,
      uptime: uptimeSec === null ? null : formatDuration(uptimeSec),
      startedAt: uptimeSec === null ? null : Date.now() - uptimeSec * 1000,
      fingerprint: fp,
      ...(() => { const c = checkPin(fp, { file: this.pinFile }); return { pinMatches: c.matches, pinFull: c.full, pinRecordedAt: c.recordedAt, pinned: c.pinned }; })(),
      certNotAfter: health.certNotAfter ?? null,
      controlUi: OPENCLAW.controlUi,
      dashboards: OPENCLAW.dashboards.map((d) => ({ ...d })),
      services,
      cli: ver.version ? { available: true } : { available: false, reason: ver.reason },
      checkedAt: Date.now(),
    };
  }

  /**
   * openclaw.json as written (already redacted by OpenClaw), from the running gateway (`gateway call config.get`,
   * its `parsed` field). When the gateway isn't answering: section by section with `config get <key>`, which reads the
   * file itself but returns OpenClaw's resolved config, i.e. also about ten defaults that aren't written in the file.
   */
  async readConfig(): Promise<ConfigRead> {
    const health = await this.probe();
    let gatewayReason = `the gateway is ${health.status}`;
    if (health.live) {
      const r = await this.cli(['gateway', 'call', 'config.get', '--json'], { timeoutMs: 15_000 });
      const j = r.code === 0 ? parseCliJson(r.stdout) : undefined;
      if (isObj(j) && isObj(j.parsed)) {
        const issues = Array.isArray(j.issues) ? j.issues.slice(0, 50).map((x) => maskText(typeof x === 'string' ? x : isObj(x) && typeof x.message === 'string' ? `${x.path ? `${String(x.path)}: ` : ''}${x.message}` : JSON.stringify(x)).slice(0, 500)) : [];
        return { ok: true, parsed: j.parsed, hash: stateHash(j.parsed), source: 'gateway', valid: j.valid !== false, issues };
      }
      if (OpenClawControl.sudoRefused(r)) return { ok: false, reason: OpenClawControl.failure(r) };
      gatewayReason = OpenClawControl.failure(r);
    }
    const parsed: Record<string, unknown> = {};
    const read = (k: string) => this.cli(['config', 'get', k, '--json'], { timeoutMs: 15_000 });
    /** Keep one section's value; a reason when it couldn't be read (a section that isn't set is fine). */
    const keep = (k: string, r: RunResult): string | null => {
      const v = parseCliJson(r.stdout);
      const err = cliError(v);
      if (r.code === 0 && v !== undefined && err === null) { parsed[k] = v; return null; }
      return err !== null && /\bunset\b/i.test(err) ? null : OpenClawControl.failure(r);
    };
    const failed = (why: string): ConfigRead => ({ ok: false, reason: `Couldn't read OpenClaw's config (${gatewayReason}; reading the file: ${why})` });
    // One section first, so a refused sudo costs one attempt instead of one per section.
    const first = keep('gateway', await read('gateway'));
    if (first) return failed(first);
    const rest = await Promise.all(TOP_KEYS.filter((k) => k !== 'gateway').map(async (k) => [k, await read(k)] as const));
    for (const [k, r] of rest) { const why = keep(k, r); if (why) return failed(why); }
    return { ok: true, parsed, hash: stateHash(parsed), source: 'cli', valid: true, issues: [] };
  }

  /** GET /config. */
  async config(): Promise<Record<string, unknown>> {
    const c = await this.readConfig();
    if (!c.ok) return { available: false, reason: c.reason, config: null, secretPaths: [] };
    const { value, secretPaths } = maskConfig(c.parsed);
    return {
      available: true, config: value, secretPaths, source: c.source, path: OPENCLAW.configPath, valid: c.valid, issues: c.issues,
      ...(c.source === 'cli' ? { note: "The gateway isn't answering, so this was read from the file with OpenClaw's CLI: it is the resolved config and also shows a few defaults that aren't written in openclaw.json." } : {}),
    };
  }

  /** POST /config/preview: OpenClaw's own dry run of the patch plus a diff of the masked config; a token only when it passes. */
  async previewConfigPatch(patchText: unknown, saveAsName?: unknown): Promise<Record<string, unknown>> {
    if (typeof patchText !== 'string' || !patchText.trim()) throw new ControlError('patch (a JSON5 object, as text) is required.', 400);
    if (Buffer.byteLength(patchText) > MAX_PATCH_BYTES) throw new ControlError(`The patch is larger than ${MAX_PATCH_BYTES / 1024} KB.`, 400);
    let patch: unknown;
    try { patch = parseJson5(patchText); } catch (e) { throw new ControlError(`The patch isn't valid JSON5: ${(e as Error).message}`, 400); }
    if (!isObj(patch)) throw new ControlError('The patch must be a JSON5 object, like { agents: { defaults: { ... } } }.', 400);
    const problem = patchProblem(patch);
    if (problem) throw new ControlError(problem, 400);
    const cur = await this.readConfig();
    if (!cur.ok) throw new ControlError(cur.reason, 503);
    const after = mergePatch(cur.parsed, patch);
    const changed = changedPaths(cur.parsed, after);
    if (!changed.size) throw new ControlError("The patch doesn't change anything in openclaw.json.", 400);
    const json = (v: unknown) => JSON.stringify(v, null, 2);
    const diff = unifiedDiff(json(maskConfig(cur.parsed).value), json(maskConfig(after, changed).value), ['openclaw.json (now)', 'openclaw.json (after the patch)']);
    const canonical = JSON.stringify(patch); // exactly what is dry-run now and applied later
    const r = await this.cli(['config', 'patch', '--stdin', '--dry-run', '--json'], { input: canonical, timeoutMs: 30_000 });
    const result = parseCliJson(r.stdout);
    const ok = r.code === 0 && isObj(result) && result.ok === true;
    const dryRunOutput = isObj(result) ? maskText(json(result)) : maskText([r.stdout, r.stderr].filter((s) => s.trim()).join('\n').trim() || OpenClawControl.failure(r));
    // The values were checked for inline secrets above; comments weren't. A patch whose comments hold something that
    // looks like a key or token is never written into the patches folder.
    const leaky = json5Comments(patchText).some(holdsSecret);
    const saveAs = leaky || !this.patchesDir ? '' : patchSlug(saveAsName);
    const token = ok ? this.tokens.create({ kind: 'openclaw-config-patch', patch: canonical, stateHash: cur.hash, source: cur.source, changes: changed.size, text: patchText, saveAs } satisfies PatchToken) : null;
    return {
      ok, dryRunOutput, diff, token, changes: changed.size, saveAs,
      command: 'sudo -u openclaw openclaw config patch --stdin',
      effect: `Writes ${changed.size} change${changed.size === 1 ? '' : 's'} (the diff above) to ${OPENCLAW.configPath}. OpenClaw validates the whole config and writes it in one step. `
        + 'The running gateway picks the change up itself: hot-safe settings apply live, and OpenClaw restarts the gateway itself when a setting needs it (gateway.reload, default hybrid). CodeWorks restarts nothing.'
        + (saveAs ? ` After it applies, your patch is saved as ${this.patchesDir}/<next number>-${saveAs}.json5.` : '')
        + (leaky && this.patchesDir && patchSlug(saveAsName) ? ` It won't be saved to ${this.patchesDir}: a comment in it looks like it holds a secret (a key or token), and that must not go into the repo. Take it out to have the patch saved.` : ''),
    };
  }

  /** POST /config/apply: runs exactly the previewed patch, once, if openclaw.json hasn't changed since the preview. */
  applyConfigPatch(token: unknown): Promise<{ ok: boolean; output: string }> {
    const run = this.applying.then(() => this.applyNow(token), () => this.applyNow(token));
    this.applying = run.catch(() => undefined);
    return run;
  }

  private async applyNow(token: unknown): Promise<{ ok: boolean; output: string }> {
    const p = typeof token === 'string' ? this.tokens.take(token) : null;
    if (!isObj(p) || p.kind !== 'openclaw-config-patch' || typeof p.patch !== 'string' || typeof p.stateHash !== 'string') {
      throw new ControlError('That preview has expired or was already used. Preview the patch again.', 409);
    }
    const cur = await this.readConfig();
    if (!cur.ok) throw new ControlError(cur.reason, 503);
    if (cur.source !== p.source) throw new ControlError(`The gateway ${cur.source === 'gateway' ? 'started answering' : 'stopped answering'} since the preview, so nothing was applied. Preview the patch again.`, 409);
    if (cur.hash !== p.stateHash) throw new ControlError("OpenClaw's config changed since the preview, so nothing was applied. Preview the patch again.", 409);
    const r = await this.cli(['config', 'patch', '--stdin'], { input: p.patch, timeoutMs: 30_000 });
    let output = maskText([r.stdout, r.stderr].map((s) => s.trim()).filter(Boolean).join('\n')) || (r.code === 0 ? 'Done.' : OpenClawControl.failure(r));
    const slug = typeof p.saveAs === 'string' ? patchSlug(p.saveAs) : '';
    if (r.code === 0 && slug && typeof p.text === 'string') {
      const saved = this.savePatchFile(p.text, slug);
      output += `\n${saved.path ? `Saved your patch as ${saved.path}.` : saved.note}`;
    }
    return { ok: r.code === 0, output: output.slice(0, 20_000) };
  }

  /** GET /pairings: pending device and node pairing requests, read-only (approving them is the owner's call, elsewhere). */
  async pairings(): Promise<Record<string, unknown>> {
    const health = await this.probe();
    if (!health.live) return { available: false, reason: `The gateway is ${health.status}, so it can't list pairing requests.`, devices: [], nodes: [], paired: [] };
    const [d, n] = await Promise.all([this.cli(['devices', 'list', '--json'], { timeoutMs: 15_000 }), this.cli(['nodes', 'list', '--json'], { timeoutMs: 15_000 })]);
    const dj = d.code === 0 ? parseCliJson(d.stdout) : undefined;
    const nj = n.code === 0 ? parseCliJson(n.stdout) : undefined;
    if (!isObj(dj) && !isObj(nj)) return { available: false, reason: OpenClawControl.failure(isObj(dj) ? n : d), devices: [], nodes: [], paired: [] };
    const list = (j: unknown, k: 'pending' | 'paired') => (isObj(j) && Array.isArray(j[k]) ? (j[k] as unknown[]) : []);
    const paired = [
      ...list(dj, 'paired').map((x) => ['device', x] as const),
      ...list(nj, 'paired').map((x) => ['node', x] as const),
    ].filter(([, x]) => isObj(x)).map(([kind, x]) => {
      const o = x as Record<string, unknown>;
      const seen = o.lastSeenAtMs ?? o.lastConnectedAtMs;
      return { kind, name: String(o.displayName ?? '').slice(0, 200), platform: String(o.platform ?? '').slice(0, 100), connected: o.connected === true, lastSeenAt: typeof seen === 'number' ? seen : null };
    });
    return {
      available: true,
      devices: list(dj, 'pending').map(safePending),
      nodes: list(nj, 'pending').map(safePending),
      paired,
      ...(isObj(dj) && isObj(nj) ? {} : { partial: `Only ${isObj(dj) ? 'devices' : 'nodes'} could be listed: ${OpenClawControl.failure(isObj(dj) ? n : d)}` }),
    };
  }

  /** GET /logs: the gateway's file log (via its CLI), or its journal when the gateway isn't answering. Masked. */
  async logs(lines: number): Promise<Record<string, unknown>> {
    const n = Math.min(MAX_LOG_LINES, Math.max(1, Math.floor(lines) || 200));
    const health = await this.probe();
    let why = `the gateway is ${health.status}`;
    if (health.live) {
      const r = await this.cli(['logs', '--json', '--limit', String(n)], { timeoutMs: 35_000 });
      if (r.code === 0) {
        const out = r.stdout.split('\n').map((l) => { try { return formatLogEntry(JSON.parse(l)); } catch { return null; } }).filter((l): l is string => l !== null);
        return { available: true, source: 'gateway', lines: out.slice(-n) };
      }
      why = OpenClawControl.failure(r);
    }
    const j = await this.run(JOURNALCTL, [`_SYSTEMD_USER_UNIT=${OPENCLAW.gatewayUnit}`, '-n', String(n), '--no-pager', '-o', 'short-iso'], { timeoutMs: 10_000 });
    if (j.code === 0) {
      const out = j.stdout.split('\n').filter((l) => l.trim() && !/^-- (No entries|Logs begin)/.test(l)).map((l) => cleanLine(l.replace(/^(\S+) \S+ [^:\s]+\[\d+\]: /, '$1 ')));
      return { available: true, source: 'journal', note: `From the gateway's journal (${why}).`, lines: out.slice(-n) };
    }
    return { available: false, reason: `No logs: ${why}; journal: ${OpenClawControl.failure(j)}`, lines: [] };
  }
}

export const openclawControl = new OpenClawControl();
