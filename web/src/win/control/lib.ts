import type { McpPreviewBody, McpScope, McpServer, McpType } from './types';

/** Pure helpers for the Control tab (formatting, grouping, validation). No React, no network. */

/* ---------- formatting ---------- */

/** Bytes as B/KB/MB/GB/TB (1024-based, like df -h). Strings pass through: the server may send them formatted. */
export function fmtBytes(v: number | string | null | undefined): string {
  if (typeof v === 'string') return v.trim() || '—';
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let n = v;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${i === 0 || n >= 10 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}

/** Seconds as "5d 3h", "3h 12m", "12m", "45s". */
export function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '—';
  const s = Math.floor(sec);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  if (m) return `${m}m`;
  return `${s}s`;
}

/** ps's elapsed time ("[[dd-]hh:]mm:ss") in seconds, or null when it isn't one. */
export function parseEtime(v: string): number | null {
  const m = /^\s*(?:(\d+)-)?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*$/.exec(v);
  if (!m) return null;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/** Uptime as seconds or as ps elapsed time → "5d 3h"; any other text is shown as sent. */
export function fmtUptime(v: number | string | null | undefined): string {
  if (typeof v === 'number') return fmtDuration(v);
  if (typeof v !== 'string' || !v.trim()) return '—';
  const n = parseEtime(v);
  return n === null ? v.trim() : fmtDuration(n);
}

/** A moment as epoch ms: epoch seconds or ms, ISO, lvs ("2026-10-10 11:58:02 +0000") or systemd ("Fri 2026-10-10 08:00:01 UTC"). */
export function parseWhen(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  let n = typeof v === 'number' ? v : /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
  if (Number.isFinite(n)) {
    if (n <= 0) return null;
    if (n < 1e11) n *= 1000; // seconds
    return Math.round(n);
  }
  const t = Date.parse(String(v).trim());
  return Number.isFinite(t) ? t : null;
}

/** "just now", "5m ago", "3h ago", "2d ago" ("in 5m" for the future). */
export function fmtAgo(ms: number | null, now = Date.now()): string {
  if (ms === null) return '';
  const diff = now - ms;
  const a = Math.abs(diff);
  const m = Math.round(a / 60_000);
  const txt = a < 45_000 ? '' : m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  if (!txt) return 'just now';
  return diff >= 0 ? `${txt} ago` : `in ${txt}`;
}

/** Local date and time, short ("Oct 10, 11:58 AM"); the raw text when it can't be read as a date. */
export function fmtWhen(v: string | number | null | undefined): string {
  const t = parseWhen(v);
  if (t === null) return typeof v === 'string' ? v : '';
  return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function fmtLoad(load: number[] | null | undefined): string {
  return (load ?? []).slice(0, 3).map((x) => (Number.isFinite(x) ? x.toFixed(2) : '—')).join(' · ') || '—';
}

/* ---------- levels ---------- */

export type Tone = 'success' | 'warning' | 'danger';
/** Fill level: amber from `warn`%, red from `crit`%. */
export function usageTone(pct: number, warn = 70, crit = 90): Tone {
  return pct >= crit ? 'danger' : pct >= warn ? 'warning' : 'success';
}
/** Snapshots: `snap` prints a WARNING from 70%, critical from 80%, 100% is unusable. */
export function snapshotTone(pct: number): Tone { return usageTone(pct, 70, 80); }
/** Certificates: red under 14 days, amber under 30. */
export function certTone(daysLeft: number): Tone { return daysLeft < 14 ? 'danger' : daysLeft < 30 ? 'warning' : 'success'; }
/** Load average per core: amber from 0.7, red from 1.0. */
export function loadTone(load1: number, cores: number): Tone { return usageTone(cores > 0 ? (load1 / cores) * 100 : 0, 70, 100); }
/** Fluent ProgressBar's color for a tone. */
export function barColor(t: Tone): 'success' | 'warning' | 'error' { return t === 'danger' ? 'error' : t; }

export type Dot = 'ok' | 'bad' | 'busy' | 'off';
/** systemd's ActiveState ("active", "failed", "activating (start)") as a status dot. */
export function serviceDot(active: string | null | undefined): Dot {
  const a = String(active ?? '').toLowerCase();
  if (a.startsWith('active')) return 'ok';
  if (a.startsWith('failed')) return 'bad';
  if (a.startsWith('activating') || a.startsWith('deactivating') || a.startsWith('reloading')) return 'busy';
  return 'off';
}

/** Permission modes in the owner's words (as the Conversation window says them). */
export function modeLabel(mode: string | null | undefined): string {
  const m: Record<string, string> = {
    default: 'Ask me first', manual: 'Ask me first', acceptEdits: 'Accept edits', plan: 'Plan only', auto: 'Auto', bypassPermissions: 'Bypass', dontAsk: "Don't ask",
  };
  return mode ? m[mode] ?? mode : 'Not set (Ask me first)';
}

/* ---------- lists ---------- */

/** Case-insensitive "does any field contain q" (an empty q matches everything). */
export function matchText(q: string, ...fields: Array<string | null | undefined>): boolean {
  const f = q.trim().toLowerCase();
  return !f || fields.some((x) => !!x && x.toLowerCase().includes(f));
}

/** Items grouped by `source` in the given order (unknown sources last), each group sorted by name. Empty groups dropped. */
export function groupBySource<T extends { name: string; source: string }>(items: T[], order: readonly string[]): Array<{ source: string; items: T[] }> {
  const by = new Map<string, T[]>();
  for (const it of items) {
    const k = String(it.source ?? '');
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(it);
  }
  const extra = [...by.keys()].filter((k) => !order.includes(k)).sort();
  return [...order, ...extra]
    .filter((k) => by.get(k)?.length)
    .map((k) => ({ source: k, items: by.get(k)!.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })) }));
}

/* ---------- connectors (MCP) ---------- */

/**
 * A command line split into words the way a POSIX shell would ('…', "…" and \ escapes), with no expansion of any
 * kind. Throws on an unclosed quote.
 */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inWord = false;
  let mode: 'none' | 'single' | 'double' = 'none';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (mode === 'single') {
      if (c === "'") mode = 'none'; else cur += c;
    } else if (mode === 'double') {
      if (c === '"') mode = 'none';
      else if (c === '\\' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) cur += line[++i];
      else cur += c;
    } else if (/\s/.test(c)) {
      if (inWord) { out.push(cur); cur = ''; inWord = false; }
    } else {
      inWord = true;
      if (c === "'") mode = 'single';
      else if (c === '"') mode = 'double';
      else if (c === '\\') { if (i + 1 < line.length) cur += line[++i]; }
      else cur += c;
    }
  }
  if (mode !== 'none') throw new Error('A quote is not closed');
  if (inWord) out.push(cur);
  return out;
}

export interface KeyValueRow { name: string; value: string }
export interface McpForm {
  name: string; scope: McpScope; type: McpType;
  /** stdio: the command and its arguments, as typed in a terminal. */
  commandLine: string;
  /** http / sse: the server URL. */
  url: string;
  env: KeyValueRow[]; headers: KeyValueRow[];
  /** Project folder for local / project scope. */
  project?: string;
}

const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

/** The Add-connector form as the POST /mcp/preview body, or what is wrong with it. Secret values never leave this body. */
export function buildMcpAdd(f: McpForm): { ok: true; body: McpPreviewBody } | { ok: false; error: string } {
  const name = f.name.trim();
  if (!MCP_NAME.test(name)) return { ok: false, error: 'Name: start with a letter or digit; then letters, digits, dot, dash or underscore (up to 64).' };
  if (!['user', 'local', 'project'].includes(f.scope)) return { ok: false, error: 'Pick where it applies (scope).' };
  if (!['stdio', 'http', 'sse'].includes(f.type)) return { ok: false, error: 'Pick a type.' };
  const body: McpPreviewBody = { op: 'add', name, scope: f.scope, type: f.type };
  if (f.scope !== 'user') {
    // local / project scope belong to one project folder; never let it default to wherever the server runs.
    if (!f.project?.trim()) return { ok: false, error: 'Pick the project it applies to.' };
    body.project = f.project.trim();
  }
  const rows = (list: KeyValueRow[], what: 'Environment variable' | 'Header', re: RegExp): Record<string, string> | string => {
    const out: Record<string, string> = {};
    const seen = new Set<string>();
    for (const r of list) {
      const k = r.name.trim();
      if (!k && !r.value) continue;
      if (!re.test(k)) return `${what} name "${k || '(empty)'}" is not valid.`;
      const lk = what === 'Header' ? k.toLowerCase() : k;
      if (seen.has(lk)) return `${what} "${k}" is listed twice.`;
      if (/[\r\n\0]/.test(r.value)) return `${what} "${k}": the value can't contain line breaks.`;
      seen.add(lk);
      out[k] = r.value;
    }
    return out;
  };
  if (f.type === 'stdio') {
    let words: string[];
    try { words = splitArgs(f.commandLine.trim()); } catch (e) { return { ok: false, error: `Command: ${(e as Error).message}.` }; }
    if (!words.length || !words[0]) return { ok: false, error: 'Command: type the program to run, e.g. npx -y some-mcp-server' };
    if (words.some((w) => /[\r\n\0]/.test(w))) return { ok: false, error: "Command: line breaks aren't allowed." };
    body.command = words[0];
    body.args = words.slice(1);
    const env = rows(f.env, 'Environment variable', ENV_NAME);
    if (typeof env === 'string') return { ok: false, error: env };
    if (Object.keys(env).length) body.env = env;
  } else {
    let u: URL;
    try { u = new URL(f.url.trim()); } catch { return { ok: false, error: 'URL: type the full address, starting with https://' }; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: 'URL: only http:// or https:// addresses.' };
    if (u.username || u.password) return { ok: false, error: 'URL: put credentials in a header (below), not in the address.' };
    body.url = u.toString();
    const headers = rows(f.headers, 'Header', HEADER_NAME);
    if (typeof headers === 'string') return { ok: false, error: headers };
    if (Object.keys(headers).length) body.headers = headers;
  }
  return { ok: true, body };
}

/** The POST /mcp/preview body that removes a configured server. */
export function mcpRemoveBody(s: McpServer): McpPreviewBody {
  return { op: 'remove', name: s.name, scope: s.scope, ...(s.project ? { project: s.project } : {}) };
}

/** Which user-scope tool servers each Claude account has (names only; from GET /mcp when claude2 exists). */
export interface McpAccounts { names: string[]; onlyMain: string[]; onlyClaude2: string[] }
/** The POST /mcp/preview body that copies a user-scope server to the other Claude account ('1' Main, '2' claude2). */
export interface McpCopyBody { op: 'copy'; name: string; to: '1' | '2' }
export function mcpCopyBody(name: string, to: '1' | '2'): McpCopyBody { return { op: 'copy', name, to }; }

/** The one-line summary of the two accounts' tool servers, in plain words. */
export function accountsLine(a: McpAccounts, names: { main: string; second: string } = { main: 'Main', second: 'claude2' }): string {
  if (!a.onlyMain.length && !a.onlyClaude2.length) return 'Tool servers: the same on both Claude accounts';
  const parts: string[] = [];
  if (a.onlyMain.length) parts.push(`Only on ${names.main}: ${a.onlyMain.join(', ')}`);
  if (a.onlyClaude2.length) parts.push(`Only on ${names.second}: ${a.onlyClaude2.join(', ')}`);
  return parts.join(' · ');
}

/* ---------- snapshots ---------- */

/** The snapshot script snapshots /dev/ubuntu-vg/ubuntu-lv (Ubuntu's default LVM names), so every snapshot lives in this volume group. */
export const SNAPSHOT_VG = 'ubuntu-vg';
/**
 * The command the owner can paste to remove a snapshot himself (CodeWorks never runs it). Only for snap-* volumes, so it
 * can never name the root volume itself; null for anything else.
 */
export function snapshotRemoveCommand(name: string, vg: string = SNAPSHOT_VG): string | null {
  if (!/^snap-[A-Za-z0-9_.+-]{1,100}$/.test(name) || !/^[A-Za-z0-9_.+-]{1,64}$/.test(vg)) return null;
  return `sudo lvremove ${vg}/${name}`;
}

/* ---------- text output ---------- */

export type DiffKind = 'add' | 'del' | 'hunk' | 'meta' | 'ctx';
export function diffKind(line: string): DiffKind {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) return 'meta';
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'ctx';
}

export type LogLevel = 'error' | 'warn' | 'debug' | 'info';
/** A log line's level, from words (ERROR, warn…), level=…, "level":"…" or pino's numeric levels. */
export function logLevel(line: string): LogLevel {
  const num = /"level"\s*:\s*(\d{2})\b/.exec(line);
  if (num) { const n = Number(num[1]); return n >= 50 ? 'error' : n >= 40 ? 'warn' : n <= 20 ? 'debug' : 'info'; }
  if (/\b(error|err|fatal|panic|crit(ical)?|exception|uncaught)\b/i.test(line)) return 'error';
  if (/\b(warn|warning)\b/i.test(line)) return 'warn';
  if (/\b(debug|trace|verbose)\b/i.test(line)) return 'debug';
  return 'info';
}

/** Lines of command output that start with WARNING (snap prints one when a snapshot is nearly full). */
export function warningLines(output: string | null | undefined): string[] {
  return String(output ?? '').split('\n').map((l) => l.trim()).filter((l) => /^WARNING\b/i.test(l));
}

/* ---------- secrets ---------- */

export const SECRET_MARK = '••••';
/** Keys whose values must never be shown, even if the server forgot to mask them. */
const SECRET_KEY = /(password|passwd|passphrase|secret|token$|tokens$|api[-_]?key|(access|private|signing|encryption|master|client)[-_]?key|credential|cookie|bearer|^auth(orization)?$|^key$|^pin$)/i;
export function isSecretKey(key: string): boolean { return SECRET_KEY.test(key); }

/** The value to show for `key`: masked when the key looks secret and the server sent a real value. */
export function shownValue(key: string, v: unknown): { text: string; masked: boolean } {
  if (v === SECRET_MARK) return { text: SECRET_MARK, masked: true };
  if (typeof v === 'string' && v && isSecretKey(key)) return { text: SECRET_MARK, masked: true };
  return { text: typeof v === 'string' ? v : JSON.stringify(v), masked: false };
}

/* ---------- OpenClaw pairings (shape not fixed by OpenClaw; show what is there, never secrets) ---------- */

const LABEL_KEYS = ['displayName', 'name', 'deviceName', 'label', 'hostname', 'host', 'nodeId', 'deviceId', 'id', 'requestId'];
export function pairingLabel(x: Record<string, unknown>): string {
  for (const k of LABEL_KEYS) if (typeof x?.[k] === 'string' && (x[k] as string).trim()) return (x[k] as string).trim();
  return 'Unnamed request';
}
/** Up to `max` other plain fields ("platform: android"), skipping secrets and the label itself. */
export function pairingDetails(x: Record<string, unknown>, max = 5): Array<[string, string]> {
  const label = pairingLabel(x);
  const out: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(x ?? {})) {
    if (out.length >= max) break;
    if (isSecretKey(k) || /code|nonce|pubkey|publickey|fingerprint/i.test(k)) continue;
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;
    const text = String(v);
    if (!text || text === label) continue;
    out.push([k, /(at|time|ts|date)$/i.test(k) && parseWhen(v as string | number) !== null ? fmtWhen(v as string | number) : text]);
  }
  return out;
}

/* ---------- JSON tree ---------- */

/** A child's path: JSON-pointer style, unambiguous for any key. */
export function childPath(parent: string, key: string | number): string {
  return `${parent}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;
}
/** "gateway.auth.token" style path for display. */
export function prettyPath(p: string): string {
  return p.split('/').slice(1).map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~')).map((k) => (/^\d+$/.test(k) ? `[${k}]` : `.${k}`)).join('').replace(/^\./, '') || '(root)';
}
const isContainer = (v: unknown): v is Record<string, unknown> | unknown[] => typeof v === 'object' && v !== null;

/** Every object/array path (for Expand all), down to `maxDepth`. */
export function containerPaths(v: unknown, maxDepth = 64): Set<string> {
  const out = new Set<string>();
  const walk = (x: unknown, p: string, d: number) => {
    if (!isContainer(x) || d > maxDepth) return;
    out.add(p);
    for (const [k, c] of Object.entries(x)) walk(c, childPath(p, k), d + 1);
  };
  walk(v, '', 0);
  return out;
}

/** Paths whose key or plain value contains q (case-insensitive), and every container that leads to one (to open it). */
export function searchJson(v: unknown, q: string): { hits: Set<string>; open: Set<string> } {
  const hits = new Set<string>();
  const open = new Set<string>();
  const f = q.trim().toLowerCase();
  if (!f) return { hits, open };
  const walk = (x: unknown, p: string, key: string, chain: string[]): void => {
    const keyHit = key.toLowerCase().includes(f);
    const valHit = !isContainer(x) && x !== SECRET_MARK && !isSecretKey(key) && String(x).toLowerCase().includes(f);
    if (keyHit || valHit) { hits.add(p); for (const c of chain) open.add(c); }
    if (isContainer(x)) for (const [k, c] of Object.entries(x)) walk(c, childPath(p, k), k, [...chain, p]);
  };
  walk(v, '', '', []);
  hits.delete(''); // the root has no key of its own
  return { hits, open };
}

/** Number of plain values (leaves) in a JSON value. */
export function leafCount(v: unknown): number {
  if (!isContainer(v)) return 1;
  return Object.values(v).reduce<number>((a, c) => a + leafCount(c), 0);
}

/* ---------- file versions ---------- */

/** SHA-256 of the UTF-8 text, hex: the version a skill/agent file was loaded at (baseHash), when the server sends none. */
export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A file name for an OpenClaw patch (<patches folder>/NN-<name>.json5): its first comment's words, else its keys. */
export function suggestPatchName(text: string): string {
  const comment = /^\s*\/\/\s*(.+)$/m.exec(text)?.[1] ?? /\/\*\s*([\s\S]*?)\*\//.exec(text)?.[1] ?? '';
  const words = comment.replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 4);
  const keys = [...text.replace(/\/\/.*$/gm, '').matchAll(/["']?([A-Za-z_][\w-]*)["']?\s*:/g)].map((m) => m[1]).slice(0, 3);
  const name = (words.length ? words : keys).join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return name || 'patch';
}
