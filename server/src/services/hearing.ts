import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, HOOK_TOKEN, PORT } from '../config.js';
import { safeEqual } from '../lib/auth.js';
import type { Ctx } from '../ctx.js';
import { TOKEN_ENV, computeStatus, defaultSettingsPath, isOurHook } from './hookInstaller.js';

/**
 * "Can CodeWorks hear Claude?" Everything CodeWorks shows comes from its
 * hooks in Claude Code's settings and from the bridge mod, and both are let in only with CodeWorks' own hook key. When
 * a hook goes missing or a key stops matching, CodeWorks used to go quiet with nothing on screen saying so (2026-10-14:
 * the key file the hooks read was overwritten with another key and every hook was refused for an hour).
 *
 * This looks, every minute and read-only, at the hooks in ~/.claude/settings.json, at the key that file gives the
 * bridge mod (env CODEWORKS_HOOK_TOKEN) and at the key file the hooks send (curl -H @file), and compares both keys with
 * CodeWorks' own. It never writes either file: fixing them stays Settings › Hooks › Reinstall. It also counts the calls
 * refused for a missing or wrong key, and keeps, per session, when its hooks and its bridge were last heard.
 * A refused call is counted for CodeWorks as a whole, never for a session (review 2026-10-16): the session it names is
 * just what its body says, and any program on this box could send one naming a healthy session and get that session
 * flagged with "Restart this session". A session whose bridge keeps an old key shows up anyway, from calls that were
 * let in: its hooks keep coming while its bridge has gone quiet.
 * The check is for this box only: sessions on other boxes reach CodeWorks another way.
 */

export type HeardFrom = 'hooks' | 'bridge';
/** How a key compares with CodeWorks' own: the same, another one, none at all, or the file couldn't be read. */
export type KeyState = 'match' | 'wrong' | 'missing' | 'unreadable';

export interface HearingProblem {
  /** What kind: hooks missing or none, a key, the port, the settings file, refused calls. */
  code: 'no-hooks' | 'hooks-missing' | 'hooks-old' | 'settings-unreadable' | 'settings-key' | 'file-key' | 'port' | 'refused';
  /** In plain words, short enough for the title bar ("3 hooks missing"). */
  text: string;
}

export interface HearingState {
  /** When this was worked out. */
  at: number;
  /** Nothing wrong: every hook is there, both keys match, and no call was refused in the last 10 minutes. */
  ok: boolean;
  /** What is wrong, most important first; empty when ok. */
  problems: HearingProblem[];
  /** When CodeWorks first saw something wrong (since it started), or null when all is well. */
  since: number | null;
  /** CodeWorks' hooks found in the settings, and the events that have none. */
  hooks: { found: number; missing: string[] };
  /** The key the settings give the bridge mod (and http hooks). */
  settingsKey: KeyState;
  /** The key file the hooks send with each call; 'none' when no hook reads one. */
  fileKey: KeyState | 'none';
  /** That key file's path (the path only, never what is in it). */
  keyFile: string | null;
  /** Ports the hooks send to that aren't the one this CodeWorks listens on. */
  otherPorts: number[];
  /** The port this CodeWorks listens on. */
  port: number;
  /**
   * Calls refused for a missing or wrong key since CodeWorks started (hooks and bridge), and the ones of the last
   * 10 minutes: how many, from when and the last one. `sessions` is always empty: a refused call's word for which
   * session it is for can't be trusted, so refusals are never tied to one (kept so older windows still read this).
   */
  refused: { hooks: number; bridge: number; recent: number; recentSince: number | null; lastAt: number | null; sessions: string[] };
}

/**
 * When each of a session's two ways of reaching CodeWorks was last heard, and whether something looks wrong. The
 * *RefusedAt times are always null and a flag is never 'refused' (refused calls aren't tied to a session); both stay so
 * older windows still read this.
 */
export interface SessionHearing {
  hookAt: number | null;
  bridgeAt: number | null;
  hookRefusedAt: number | null;
  bridgeRefusedAt: number | null;
  flag: { which: HeardFrom; why: 'refused' | 'silent'; text: string } | null;
}

/** A session's hooks or bridge counts as gone quiet after 3 minutes while the other keeps arriving. */
export const QUIET_MS = 3 * 60_000;
/** Refused calls show in the title bar for 10 minutes after the last one. */
export const REFUSED_WINDOW_MS = 10 * 60_000;
export const CHECK_EVERY_MS = 60_000;
/** A key file is a single line: anything bigger isn't one (and isn't read further). */
const MAX_KEY_FILE = 4096;
const MAX_SESSIONS = 500;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const isObj = (v: unknown): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every hook entry of CodeWorks' in the settings. */
function ourHooks(settings: Record<string, Json>): Array<Record<string, Json>> {
  const out: Array<Record<string, Json>> = [];
  if (!isObj(settings.hooks)) return out;
  for (const groups of Object.values(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) if (isObj(g) && Array.isArray(g.hooks)) for (const h of g.hooks) if (isOurHook(h)) out.push(h);
  }
  return out;
}

/** The port a hook entry sends to, or null when it can't be told. */
function portOf(h: Record<string, Json>): number | null {
  const s = typeof h.url === 'string' ? h.url : typeof h.command === 'string' ? h.command : '';
  const m = /https?:\/\/127\.0\.0\.1:(\d+)\/api\/hooks/.exec(s);
  return m ? Number(m[1]) : null;
}

/** The key file a command hook sends (curl `-H @<file>`), or null. */
export function keyFileOf(h: Record<string, Json>): string | null {
  if (typeof h.command !== 'string') return null;
  const m = /(?:^|\s)-H\s+@(\S+)/.exec(h.command);
  if (!m) return null;
  // Today's form, -H @"${CODEWORKS_KEY_FILE:-<file>}": a pane CodeWorks started sends its own key file, which CodeWorks
  // made itself; the shared file after ':-' is the one to check.
  const own = /^"?\$\{CODEWORKS_KEY_FILE:-([^}"]+)\}"?$/.exec(m[1]);
  return own ? own[1] : m[1];
}

/** The key in a key file's text ("Authorization: Bearer <key>"), or null when it holds none. */
export function keyInFile(text: string): string | null {
  const m = /^\s*authorization\s*:\s*bearer\s+(\S+)\s*$/im.exec(text);
  return m ? m[1] : null;
}

/** How a key compares with CodeWorks' own key. Timing-safe; never says anything about the key itself. */
function compare(key: string | null | undefined, token: string): KeyState {
  if (typeof key !== 'string' || key === '') return 'missing';
  return safeEqual(key, token) ? 'match' : 'wrong';
}

export interface CheckInput {
  /** The settings as read, or null when the file couldn't be read (then settingsError says why). */
  settings: Record<string, Json> | null;
  settingsError?: string;
  token: string;
  port: number;
  /** A key file's text; null when there is no such file. Throws when it can't be read. */
  readKeyFile: (file: string) => string | null;
}

/** The settings part of the check (pure, apart from readKeyFile): what is wrong with the hooks and the keys. */
export function checkSettings(i: CheckInput): Pick<HearingState, 'problems' | 'hooks' | 'settingsKey' | 'fileKey' | 'keyFile' | 'otherPorts' | 'port'> {
  const base = { hooks: { found: 0, missing: [] as string[] }, settingsKey: 'unreadable' as KeyState, fileKey: 'none' as KeyState | 'none', keyFile: null, otherPorts: [] as number[], port: i.port };
  if (!i.settings) {
    return { ...base, problems: [{ code: 'settings-unreadable', text: `Claude Code's settings file can't be read${i.settingsError ? ` (${i.settingsError})` : ''}` }] };
  }
  const st = computeStatus(i.settings, '');
  const problems: HearingProblem[] = [];
  const hooks = ourHooks(i.settings);
  if (st.events.length === 0) problems.push({ code: 'no-hooks', text: "CodeWorks' hooks aren't in Claude Code's settings" });
  else if (st.missing.length) problems.push({ code: 'hooks-missing', text: `${plural(st.missing.length, 'hook')} missing` });
  // Hooks of the kind before session keys send only the shared key, which a pane with its own key may not use.
  if (st.events.length && !st.current) problems.push({ code: 'hooks-old', text: "CodeWorks' hooks are an older kind (Settings › Claude Code hooks › Reinstall)" });

  const env = isObj(i.settings.env) ? i.settings.env[TOKEN_ENV] : undefined;
  const settingsKey = compare(typeof env === 'string' ? env : null, i.token);
  // With no hooks at all, the one problem says it all.
  if (st.events.length && settingsKey === 'wrong') problems.push({ code: 'settings-key', text: "the key in Claude Code's settings isn't CodeWorks' key" });
  if (st.events.length && settingsKey === 'missing') problems.push({ code: 'settings-key', text: "Claude Code's settings have no key for CodeWorks" });

  // The key file: every command hook names one (normally all the same file). The worst of them counts.
  let fileKey: KeyState | 'none' = 'none';
  let keyFile: string | null = null;
  const order: Array<KeyState | 'none'> = ['none', 'match', 'missing', 'unreadable', 'wrong'];
  const files = [...new Set(hooks.map(keyFileOf).filter((f): f is string => !!f))];
  for (const f of files) {
    let s: KeyState;
    try {
      const text = i.readKeyFile(f);
      // Text that holds no key line at all counts as the wrong key: it isn't CodeWorks' key either way.
      s = text === null || text.trim() === '' ? 'missing' : compare(keyInFile(text) ?? '\0', i.token);
    } catch { s = 'unreadable'; }
    if (order.indexOf(s) > order.indexOf(fileKey)) { fileKey = s; keyFile = f; }
    else if (!keyFile) keyFile = f;
  }
  if (fileKey === 'wrong') problems.push({ code: 'file-key', text: "the key file the hooks send doesn't hold CodeWorks' key" });
  if (fileKey === 'missing') problems.push({ code: 'file-key', text: "the key file the hooks send is missing or empty" });
  if (fileKey === 'unreadable') problems.push({ code: 'file-key', text: "the key file the hooks send can't be read" });

  const otherPorts = [...new Set(hooks.map(portOf).filter((p): p is number => p !== null && p !== i.port))].sort((a, b) => a - b);
  if (otherPorts.length) problems.push({ code: 'port', text: `the hooks send to port ${otherPorts.join(', ')}, not ${i.port}` });

  return { problems, hooks: { found: st.events.length, missing: st.missing }, settingsKey, fileKey, keyFile, otherPorts, port: i.port };
}

interface Heard { first: number; hookAt?: number; bridgeAt?: number; bridgeBusyAt?: number }

/**
 * Whether one of a session's two ways of reaching CodeWorks looks broken (pure). Only calls that were let in count,
 * so nothing a program without CodeWorks' key sends can flag a session.
 */
export function flagOf(h: Heard | undefined, now: number): SessionHearing['flag'] {
  if (!h) return null;
  const recent = (t?: number) => t !== undefined && now - t <= QUIET_MS;
  // The bridge says Claude is working (a tool call, a prompt, a turn ending), yet no hook for 3 minutes. The bridge's
  // 15-second idle checks don't count: an idle session sends no hooks.
  if (recent(h.bridgeBusyAt) && h.bridgeBusyAt! - (h.hookAt ?? h.first) >= QUIET_MS) {
    return { which: 'hooks', why: 'silent', text: `No hooks for ${Math.floor((now - (h.hookAt ?? h.first)) / 60_000)} min while the bridge keeps calling.` };
  }
  // Hooks keep coming but the bridge, heard before in this session, has gone quiet. A bridge keeps the key its session
  // started with, so after the key changed this is how a session that needs restarting shows.
  if (h.bridgeAt !== undefined && recent(h.hookAt) && h.hookAt! - h.bridgeAt >= QUIET_MS) {
    return { which: 'bridge', why: 'silent', text: `The bridge has been quiet for ${Math.floor((now - h.bridgeAt) / 60_000)} min while hooks keep coming. If the title bar says calls are refused for a wrong key, restart this session: its bridge keeps the key it started with.` };
  }
  return null;
}

export interface HearingOptions { settingsPath?: string; token?: string; port?: number; now?: () => number }

export class Hearing {
  private readonly settingsPath: string;
  private readonly token: string;
  private readonly port: number;
  private readonly now: () => number;
  private config: ReturnType<typeof checkSettings> | null = null;
  private problemSince: number | null = null;
  private refusedTotal = { hooks: 0, bridge: 0 };
  /** The refused calls of the current run: from its first, with no 10-minute gap since. */
  private streak = { count: 0, since: 0, lastAt: 0 };
  private heard = new Map<string, Heard>();
  private lastSent = '';
  private publishTimer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  state: HearingState | null = null;

  constructor(private readonly ctx: Pick<Ctx, 'bus' | 'snapshot' | 'sessions'>, o: HearingOptions = {}) {
    // Tests never read the real ~/.claude/settings.json by accident: without a path of their own, a file in their
    // throwaway data folder (config.ts refuses to run tests on the real one).
    this.settingsPath = o.settingsPath ?? (process.env.VITEST ? path.join(DATA_DIR, 'test-claude-settings.json') : defaultSettingsPath());
    this.token = o.token ?? HOOK_TOKEN;
    this.port = o.port ?? PORT;
    this.now = o.now ?? Date.now;
  }

  /** Read the settings and the key file again (read-only), and tell every CodeWorks window when anything changed. */
  check(): HearingState {
    let settings: Record<string, Json> | null = null;
    let settingsError: string | undefined;
    try {
      const raw = fs.readFileSync(this.settingsPath, 'utf8');
      const parsed: unknown = raw.trim() === '' ? {} : JSON.parse(raw);
      if (isObj(parsed)) settings = parsed; else settingsError = 'not a JSON object';
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') settings = {};
      else settingsError = e instanceof SyntaxError ? 'not valid JSON' : ((e as NodeJS.ErrnoException).code ?? 'read failed');
    }
    this.config = checkSettings({ settings, settingsError, token: this.token, port: this.port, readKeyFile: readKeyFile });
    return this.publish();
  }

  /** Start the regular check: once now, then every minute. Returns its stop. */
  start(every = CHECK_EVERY_MS): () => void {
    try { this.check(); } catch { /* never stop CodeWorks starting */ }
    this.interval = setInterval(() => { try { this.check(); } catch { /* next time */ } }, every);
    this.interval.unref();
    return () => { if (this.interval) clearInterval(this.interval); this.interval = null; };
  }

  /** A call let in: `busy` when it means Claude is doing something (not the bridge's idle check). */
  noteHeard(from: HeardFrom, sessionId: string, busy = true): void {
    if (!sessionId) return;
    const t = this.now();
    const h = this.entry(sessionId, t);
    if (from === 'hooks') h.hookAt = t;
    else { h.bridgeAt = t; if (busy) h.bridgeBusyAt = t; }
  }

  /**
   * A call refused for a missing or wrong key: counted for CodeWorks as a whole, never for the session it names (anyone
   * on this box can send one naming any session).
   */
  noteRefused(from: HeardFrom): void {
    const t = this.now();
    this.refusedTotal[from]++;
    if (t - this.streak.lastAt > REFUSED_WINDOW_MS) this.streak = { count: 0, since: t, lastAt: t };
    this.streak.count++;
    this.streak.lastAt = t;
    // Every tool call may be refused: the windows hear about it at most every 2 seconds.
    if (!this.publishTimer) {
      this.publishTimer = setTimeout(() => { this.publishTimer = null; try { this.publish(); } catch { /* closing */ } }, 2000);
      this.publishTimer.unref();
    }
  }

  /** One session: when its hooks and bridge were last heard, and whether one of them looks broken. */
  session(id: string): SessionHearing {
    const h = this.heard.get(id);
    return { hookAt: h?.hookAt ?? null, bridgeAt: h?.bridgeAt ?? null, hookRefusedAt: null, bridgeRefusedAt: null, flag: flagOf(h, this.now()) };
  }

  /** The state as it stands now (refused calls counted to this moment; the files as of the last check). */
  current(): HearingState { return this.config ? this.publish() : this.check(); }

  private entry(id: string, t: number): Heard {
    let h = this.heard.get(id);
    if (!h) {
      h = { first: t };
      this.heard.set(id, h);
      if (this.heard.size > MAX_SESSIONS) this.heard.delete(this.heard.keys().next().value as string);
    }
    return h;
  }

  private publish(): HearingState {
    const t = this.now();
    // Before the first look at the files, nothing is said about them (refused calls still count).
    const cfg = this.config ?? { problems: [], hooks: { found: 0, missing: [] }, settingsKey: 'unreadable' as KeyState, fileKey: 'none' as const, keyFile: null, otherPorts: [], port: this.port };
    const recent = t - this.streak.lastAt <= REFUSED_WINDOW_MS && this.streak.count > 0;
    const problems = [...cfg.problems];
    if (recent) problems.push({ code: 'refused', text: `${plural(this.streak.count, 'call')} refused for a wrong key` });
    const ok = problems.length === 0;
    if (ok) this.problemSince = null;
    else if (this.problemSince === null) this.problemSince = recent && !cfg.problems.length ? this.streak.since : t;
    const state: HearingState = {
      at: t, ok, problems, since: this.problemSince,
      hooks: cfg.hooks, settingsKey: cfg.settingsKey, fileKey: cfg.fileKey, keyFile: cfg.keyFile, otherPorts: cfg.otherPorts, port: cfg.port,
      refused: {
        hooks: this.refusedTotal.hooks, bridge: this.refusedTotal.bridge,
        recent: recent ? this.streak.count : 0, recentSince: recent ? this.streak.since : null, lastAt: this.streak.lastAt || null,
        sessions: [],
      },
    };
    this.state = state;
    this.ctx.snapshot.hearing = state;
    const { at: _at, ...rest } = state;
    const sig = JSON.stringify(rest);
    if (sig !== this.lastSent) { this.lastSent = sig; this.ctx.bus.broadcast({ t: 'hearing', hearing: state }); }
    return state;
  }
}

/** A key file's text, or null when there is none. Only ever reads, and at most MAX_KEY_FILE bytes. */
function readKeyFile(file: string): string | null {
  let fd: number;
  // Non-blocking, and only a plain file is read: a pipe or a device named there could otherwise hang the check.
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('not a file');
    const buf = Buffer.alloc(MAX_KEY_FILE);
    const n = fs.readSync(fd, buf, 0, MAX_KEY_FILE, 0);
    const text = buf.subarray(0, n).toString('utf8');
    return text.trim() === '' ? null : text;
  } finally { fs.closeSync(fd); }
}

const byCtx = new WeakMap<object, Hearing>();

/** This CodeWorks' hearing check (one per ctx). Its regular check starts with start() (plugins.ts startServices). */
export function hearing(ctx: Pick<Ctx, 'bus' | 'snapshot' | 'sessions'>, o?: HearingOptions): Hearing {
  const had = byCtx.get(ctx);
  if (had) return had;
  const h = new Hearing(ctx, o);
  byCtx.set(ctx, h);
  return h;
}
