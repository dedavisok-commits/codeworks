import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, HOME, MODS_DIR, REPO_ROOT, RESTORE_DIR, STATE_DIR } from '../config.js';
import { profile } from '../profile/index.js';
import type { Ctx } from '../ctx.js';
import { allFeatures, featureHandle, featureOn } from './loader.js';
import { FEATURE_ID, type FeatureHandle, type LaunchInput, type LaunchPiece, type ServerFeature } from './types.js';
import { LAUNCH_OPTIONS_MAX, LAUNCH_OPTIONS_TOTAL_MAX, LAUNCH_PARTS_MAX, launchPieceProblems } from './rules.js';
import { TELEMETRY_DIR, TELEMETRY_FEATURE, ensureHelper, telemetrySettings } from './telemetry.js';
import { emptyLaunch, launchSettingsFile, LAUNCH_DIR, PART_OFF, writeLaunchSettings } from './launchFiles.js';

/**
 * Feature launch parts: every on feature's part of a new session's launch, run at
 * the same time (5 s each), checked against rules.ts, and merged A to Z by id into one launch: extra arguments,
 * environment, one settings file (--settings), prompt notes, plugin folders and folders to use. A part that throws, times
 * out or breaks a rule is left out whole and named in `skipped`; the start always goes on.
 *
 * services/sessions.ts calls this through its `launchParts` field (index.ts wires it to buildLaunch) and places what
 * comes back: with nothing from any part the launch is exactly today's (no --settings flag at all).
 */

/** What sessions.ts hands the merge: the start, and each feature's New session value and (on a restart) saved carry. */
export type LaunchPartsInput = Omit<LaunchInput, 'options' | 'carried'> & {
  /** Set by Sessions when another running pane still holds this session id's settings file (a /clear, then a resume of
   *  the old id): this launch's file gets this tag in its name instead of sharing that one. */
  fileTag?: string; parts: Record<string, { options?: unknown; carry?: unknown }> };

/** The merged launch. `parts` is what LaunchInfo keeps for the next restart. */
export interface MergedLaunch {
  /** Extra arguments, placed after CodeWorks' own and before the prompt's `--`. */
  args: string[];
  env: Record<string, string>;
  /** The merged settings file (passed as one --settings), or null when no part gave settings or a folder to read. */
  settingsFile: string | null;
  /** Prompt notes joined with blank lines ('' for none), added after CodeWorks' own notes. */
  promptNote: string;
  /** Plugin folders, one --plugin-dir each, after the bridge mod and the Mods window's mods. */
  pluginDirs: string[];
  /** Folders Claude may write in, one --add-dir each. */
  addDirs: string[];
  parts: Record<string, { options?: unknown; carry?: unknown }>;
  /** Parts left out, and why (a cw_launch_skip event each). */
  skipped: Array<{ id: string; why: string }>;
  /** Plain words for each clash two parts had (a cw_launch_conflict event each). */
  conflicts: string[];
}

/** How long one part may take. */
export const LAUNCH_PART_TIMEOUT_MS = 5000;

export { emptyLaunch, PART_OFF };

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** JSON size of a value in bytes, or null when it isn't JSON (a cycle, a BigInt) or is undefined. */
function jsonSize(v: unknown): number | null {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? null : Buffer.byteLength(s);
  } catch { return null; }
}

/**
 * POST /api/sessions body.parts as the start may use it: each feature's value by id, at most LAUNCH_OPTIONS_MAX of JSON
 * each and LAUNCH_OPTIONS_TOTAL_MAX in all, at most LAUNCH_PARTS_MAX ids (taken A to Z); anything else (a bad id, a value over the limit, not JSON) is
 * dropped and the start goes on. Undefined when nothing is left.
 */
export function launchOptionsFrom(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, unknown> = {};
  let total = 0;
  for (const id of Object.keys(raw).filter((k) => FEATURE_ID.test(k)).sort().slice(0, LAUNCH_PARTS_MAX)) {
    const size = jsonSize(raw[id]);
    if (size === null || size > LAUNCH_OPTIONS_MAX || total + size > LAUNCH_OPTIONS_TOTAL_MAX) continue;
    total += size;
    out[id] = JSON.parse(JSON.stringify(raw[id]));
  }
  return Object.keys(out).length ? out : undefined;
}

/** A plain value's words in a conflict line. */
const shown = (v: unknown) => { const s = JSON.stringify(v) ?? String(v); return s.length > 60 ? `${s.slice(0, 57)}...` : s; };

/**
 * Merge feature settings pieces in the order given (A to Z by id): objects key by key, arrays joined with repeats (by
 * JSON) dropped, two different plain values (or a value and an object or array) keep the first, with a line in
 * `conflicts` naming both features.
 */
export function mergeSettings(pieces: Array<{ id: string; settings: Record<string, unknown> }>): { merged: Record<string, unknown>; conflicts: string[] } {
  const merged: Record<string, unknown> = {};
  const conflicts: string[] = [];
  /** Who first set each value (plain, array or object), by dotted path. */
  const owners = new Map<string, string>();
  const into = (target: Record<string, unknown>, src: Record<string, unknown>, at: string, id: string) => {
    for (const key of Object.keys(src)) {
      if (key === '__proto__') continue;
      const p = at ? `${at}.${key}` : key;
      const v = src[key];
      if (v === undefined) continue;
      if (!Object.hasOwn(target, key)) {
        owners.set(p, id);
        if (isPlainObject(v)) { target[key] = {}; into(target[key] as Record<string, unknown>, v, p, id); } else target[key] = Array.isArray(v) ? dedupe(v) : v;
        continue;
      }
      const have = target[key];
      if (isPlainObject(have) && isPlainObject(v)) into(have, v, p, id);
      else if (Array.isArray(have) && Array.isArray(v)) target[key] = dedupe([...have, ...v]);
      else if (JSON.stringify(have) !== JSON.stringify(v)) {
        conflicts.push(`settings ${p}: ${owners.get(p) ?? 'an earlier feature'} set ${shown(have)}, kept; ${id} wanted ${shown(v)}`);
      }
    }
  };
  for (const { id, settings } of pieces) into(merged, settings, '', id);
  return { merged, conflicts };
}

function dedupe(a: unknown[]): unknown[] {
  const seen = new Set<string>();
  return a.filter((x) => { const k = JSON.stringify(x) ?? 'undefined'; if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * The Claude Code permission rule that lets Claude read everything in one absolute folder without asking. In a settings
 * file a single leading slash means "from the settings file's folder", so an absolute path is written with two:
 * `Read(//srv/data/**)` reads /srv/data and everything under it (Claude Code's permissions page, "How path patterns
 * match"). Checked against Claude Code 2.1.316: in dontAsk mode a read outside the working folder is refused without the
 * rule and allowed with it. Read rules also cover Grep and Glob.
 */
export const readRule = (dir: string) => `Read(/${dir === '/' ? '' : dir}/**)`;

/** A path with links followed: the real path, or (for one that doesn't exist yet) its nearest existing parent's, plus the rest. */
export function realOrNearest(p: string): string {
  const abs = path.resolve(p);
  let rest = '';
  for (let at = abs; ; at = path.dirname(at)) {
    try { return path.join(fs.realpathSync(at), rest); } catch { /* not there: try its parent */ }
    if (at === path.dirname(at)) return abs;
    rest = rest ? path.join(path.basename(at), rest) : path.basename(at);
  }
}

/**
 * Places a launch part's folder may not be, hold, or sit in: CodeWorks' and Claude Code's own (data, state, restore points,
 * mods, its own code, the Claude config folders), logins and keys (~/.ssh, ~/.config), and the system's (/etc, /root,
 * /proc, /sys). The home folder itself may not be given, nor a folder holding it; folders inside it are fine (except
 * those above). Each is compared both as written and with links followed.
 */
export function guardedPlaces(): Array<{ path: string; inside: boolean }> {
  const out: Array<{ path: string; inside: boolean }> = [{ path: HOME, inside: false }];
  const inside = [path.join(HOME, '.ssh'), path.join(HOME, '.config'), path.join(HOME, '.codeworks'), DATA_DIR, STATE_DIR, RESTORE_DIR,
    profile().restoreDir, MODS_DIR, REPO_ROOT, '/etc', '/root', '/proc', '/sys'];
  // Every ~/.claude* (.claude, .claude2, .claude.json and the like): Claude Code's own config, logins and logs.
  try { for (const n of fs.readdirSync(HOME)) if (n.startsWith('.claude')) inside.push(path.join(HOME, n)); } catch { /* no home folder to list */ }
  inside.push(path.join(HOME, '.claude'));
  for (const p of inside) out.push({ path: p, inside: true });
  const seen = new Set<string>();
  return out.flatMap((g) => [g, { ...g, path: realOrNearest(g.path) }]).map((g) => ({ ...g, path: path.resolve(g.path) }))
    .filter((g) => { const k = `${g.path}\n${g.inside}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

const within = (child: string, parent: string) => child === parent || child.startsWith(parent === '/' ? '/' : `${parent}/`);

/**
 * Why a folder can't go into a launch (null: fine): it must be absolute and plain (a read folder becomes a pattern), and
 * neither as written nor with links followed may it be, hold or sit in one of guardedPlaces().
 */
export function launchDirProblem(dir: string): string | null {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return 'dirs: each path is absolute';
  if (path.normalize(dir) === '/') return 'dirs: not the whole disk';
  if (/[\0\n\r*?[\]\\()!#]/.test(dir)) return `dirs: ${dir.slice(0, 80)} has characters a permission rule can't hold`;
  const forms = [path.resolve(dir), realOrNearest(dir)];
  for (const g of guardedPlaces()) {
    for (const f of forms) {
      if (within(g.path, f)) return `dirs: ${dir.slice(0, 80)} is or holds one of CodeWorks' or the system's own folders`;
      if (g.inside && within(f, g.path)) return `dirs: ${dir.slice(0, 80)} is inside one of CodeWorks' or the system's own folders`;
    }
  }
  return null;
}

/** `claude` flags that take no value, so one of them may end a part's args (any other bare flag there would take the
 *  `--` before CodeWorks' prompt as its value). */
export const NO_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--verbose', '--debug', '-d', '--ide', '--chrome', '--no-chrome', '--disable-slash-commands', '--brief', '--ax-screen-reader',
  '--exclude-dynamic-system-prompt-sections', '--include-hook-events', '--include-partial-messages', '--replay-user-messages',
  '--forward-subagent-text',
]);

const plainString = (v: unknown) => typeof v === 'string' && !v.includes('\0');

/** Problems besides rules.ts's that would make a piece unsafe to place (types, NUL, the last flag, sizes, folders). */
function pieceShapeProblems(p: LaunchPiece): string[] {
  const out: string[] = [];
  if (p.args !== undefined && !Array.isArray(p.args)) out.push('args: a list of strings');
  for (const a of Array.isArray(p.args) ? p.args : []) if (!plainString(a)) { out.push('args: each argument is a plain string'); break; }
  const last = Array.isArray(p.args) ? p.args[p.args.length - 1] : undefined;
  if (typeof last === 'string' && /^-/.test(last) && !last.includes('=') && !NO_VALUE_FLAGS.has(last)) out.push(`args: ${last.slice(0, 40)} can't come last (it would take CodeWorks' next argument as its value)`);
  if (p.env !== undefined && !isPlainObject(p.env)) out.push('env: an object of strings');
  for (const [k, v] of Object.entries(isPlainObject(p.env) ? p.env : {})) if (!plainString(v)) out.push(`env: ${k} is not a plain string`);
  if (p.promptNote !== undefined && !plainString(p.promptNote)) out.push('promptNote: a plain string');
  if (p.pluginDirs !== undefined && !Array.isArray(p.pluginDirs)) out.push('pluginDirs: a list of folders');
  for (const d of Array.isArray(p.pluginDirs) ? p.pluginDirs : []) if (!plainString(d)) { out.push('pluginDirs: each folder is a plain string'); break; }
  if (p.dirs !== undefined && !Array.isArray(p.dirs)) out.push('dirs: a list of { path, access }');
  for (const d of Array.isArray(p.dirs) ? p.dirs : []) { const why = launchDirProblem(d?.path); if (why) out.push(why); }
  if (p.settings !== undefined && !isPlainObject(p.settings)) out.push('settings: an object');
  if (p.carry !== undefined && (jsonSize(p.carry) ?? Infinity) > LAUNCH_OPTIONS_MAX) out.push(`carry: at most ${LAUNCH_OPTIONS_MAX} bytes of JSON`);
  return out;
}

/**
 * The piece as plain JSON data, read once: what the checks see is exactly what is merged and written. A `toJSON` or a
 * getter could otherwise show the checks one thing and JSON.stringify (the settings file) another. Null with why when it
 * isn't JSON at all.
 */
export function plainPiece(raw: unknown): { piece: LaunchPiece } | { why: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { why: 'it gave something other than a launch piece' };
  let copy: unknown;
  try { copy = JSON.parse(JSON.stringify(raw) ?? 'null'); } catch { return { why: 'its launch piece is not plain JSON' }; }
  if (!copy || typeof copy !== 'object' || Array.isArray(copy)) return { why: 'it gave something other than a launch piece' };
  return { piece: copy as LaunchPiece };
}

/** Run one part with its time limit. */
async function runPart(feature: ServerFeature, input: LaunchInput, ctx: Ctx, handle: FeatureHandle, ms: number): Promise<LaunchPiece | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`it took longer than ${Math.round(ms / 1000)} s`)), ms); });
  try {
    return await Promise.race([Promise.resolve().then(() => feature.launch!(input, ctx, handle)), late]);
  } finally { clearTimeout(timer); }
}

/** One on feature as the merge sees it. */
export interface LaunchEntry { feature: ServerFeature; handle: FeatureHandle }

/**
 * The merge itself, for the features given (they are on; buildLaunch picks them). Pure but for the parts it calls and the
 * settings file it writes in `dir`.
 */
export async function runLaunch(ctx: Ctx, input: LaunchPartsInput, entries: LaunchEntry[], opts: { dir?: string; timeoutMs?: number } = {}): Promise<MergedLaunch> {
  const out = emptyLaunch();
  const on = [...entries].sort((a, b) => (a.feature.id < b.feature.id ? -1 : a.feature.id > b.feature.id ? 1 : 0));
  const onIds = new Set(on.map((e) => e.feature.id));
  // Parts saved at the last launch whose feature isn't on now: dropped, and said on a restart (its launch event names them).
  // On any other start a value for a feature that is off (or never existed) is dropped quietly.
  if (input.restart) for (const id of Object.keys(input.parts).sort()) if (!onIds.has(id)) out.skipped.push({ id, why: PART_OFF });
  const { parts: given, fileTag, ...base } = input;
  const results = await Promise.all(on.map(async ({ feature, handle }) => {
    const mine = Object.hasOwn(given, feature.id) ? given[feature.id] : undefined;
    if (typeof feature.launch !== 'function') return { feature, mine, piece: null as LaunchPiece | null };
    const li: LaunchInput = { ...base, options: mine?.options, carried: mine?.carry };
    try {
      return { feature, mine, piece: (await runPart(feature, li, ctx, handle, opts.timeoutMs ?? LAUNCH_PART_TIMEOUT_MS)) ?? null };
    } catch (e) {
      return { feature, mine, piece: null, why: `its launch part failed: ${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 200)}` };
    }
  }));
  const settingsPieces: Array<{ id: string; settings: Record<string, unknown> }> = [];
  const readDirs: string[] = [];
  const notes: string[] = [];
  const envFrom = new Map<string, string>();
  let wantsTelemetry = false;
  for (const r of results) {
    const id = r.feature.id;
    const keep: { options?: unknown; carry?: unknown } = {};
    if (r.mine?.options !== undefined) keep.options = r.mine.options;
    let ok = !('why' in r);
    if ('why' in r && r.why) out.skipped.push({ id, why: r.why });
    // Checked and merged only as a plain copy (plainPiece), never the object the part returned.
    let piece: LaunchPiece | null = null;
    if (r.piece !== null && r.piece !== undefined && ok) {
      const plain = plainPiece(r.piece);
      const problems = 'why' in plain ? [plain.why] : [...pieceShapeProblems(plain.piece), ...launchPieceProblems(plain.piece)];
      if ('piece' in plain && plain.piece.telemetry !== undefined && (plain.piece.telemetry !== true || id !== TELEMETRY_FEATURE)) problems.push('telemetry: only the feature usage-ledger may ask for it, and only with true');
      if (problems.length) { ok = false; out.skipped.push({ id, why: [...new Set(problems)].join('; ') }); } else if ('piece' in plain) piece = plain.piece;
    }
    if (piece && ok) {
      out.args.push(...(piece.args ?? []));
      for (const [name, value] of Object.entries(piece.env ?? {})) {
        if (Object.hasOwn(out.env, name)) {
          if (out.env[name] !== value) out.conflicts.push(`env ${name}: ${envFrom.get(name)} set it, kept; ${id} wanted another value`);
          continue;
        }
        out.env[name] = value;
        envFrom.set(name, id);
      }
      if (piece.settings && Object.keys(piece.settings).length) settingsPieces.push({ id, settings: piece.settings });
      if (piece.telemetry === true) wantsTelemetry = true;
      if (piece.promptNote?.trim()) notes.push(piece.promptNote.trim());
      for (const d of piece.pluginDirs ?? []) if (!out.pluginDirs.includes(d)) out.pluginDirs.push(d);
      for (const d of piece.dirs ?? []) {
        const p = path.normalize(d.path).replace(/\/+$/, '');
        if (d.access === 'write') { if (!out.addDirs.includes(p)) out.addDirs.push(p); } else if (!readDirs.includes(p)) readDirs.push(p);
      }
      if (piece.carry !== undefined) keep.carry = piece.carry;
    } else if (!ok && r.mine?.carry !== undefined) {
      keep.carry = r.mine.carry; // a part that failed this time keeps what it carried, for the next restart
    }
    if (Object.keys(keep).length) out.parts[id] = keep;
  }
  out.promptNote = notes.join('\n\n');
  const { merged, conflicts } = mergeSettings(settingsPieces);
  // Telemetry (the usage ledger's): added here, from fixed values, never taken from a piece. If the helper can't be written the session
  // simply starts without telemetry, and the launch event says so.
  if (wantsTelemetry) {
    try {
      const helper = ensureHelper(opts.dir ? path.join(path.dirname(opts.dir), 'usage-ledger') : TELEMETRY_DIR);
      const t = telemetrySettings(helper);
      merged.env = { ...(isPlainObject(merged.env) ? merged.env : {}), ...(t.env as Record<string, string>) };
      merged.otelHeadersHelper = t.otelHeadersHelper;
    } catch (e) { out.skipped.push({ id: TELEMETRY_FEATURE, why: `telemetry: ${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 160)}` }); }
  }
  out.conflicts.push(...conflicts);
  // A folder to read: an allow rule the merge itself writes (features may not set permissions.allow).
  if (readDirs.length) {
    const perms = isPlainObject(merged.permissions) ? merged.permissions : (merged.permissions = {}) as Record<string, unknown>;
    perms.allow = dedupe([...(Array.isArray(perms.allow) ? perms.allow : []), ...readDirs.map(readRule)]);
  }
  if (Object.keys(merged).length) {
    const file = launchSettingsFile(fileTag ? `${input.sessionId}-${fileTag}` : input.sessionId, opts.dir ?? LAUNCH_DIR);
    writeLaunchSettings(file, merged);
    out.settingsFile = file;
  }
  return out;
}

/** Every on feature's launch part for this start, merged (index.ts: `ctx.sessions.launchParts = (input) => buildLaunch(ctx, input)`). */
export async function buildLaunch(ctx: Ctx, input: LaunchPartsInput): Promise<MergedLaunch> {
  const entries: LaunchEntry[] = allFeatures().filter((f) => featureOn(f.id)).map((feature) => ({ feature, handle: featureHandle(feature.id) }));
  return await runLaunch(ctx, input, entries);
}
