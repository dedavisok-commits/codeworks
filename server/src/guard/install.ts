import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { backupPathFor, ensureBackup, isObj, readSettings, writeAtomic } from '../services/hookInstaller.js';

/**
 * The one guard installer. A guard is a plain-JavaScript script that Claude Code
 * runs as a command hook (a "PreToolUse" entry in its user settings) and that refuses a tool call by exiting with code 2.
 * A new guard is a GuardSpec (its marker, matcher, timeout, the script to copy and the call it must refuse), never a
 * copy of this installer.
 *
 * Install copies the script into CodeWorks' data folder, so it keeps working whatever happens to the code folder, and
 * adds one entry that runs the copy, marked by the spec's marker at the end of its command. Every other hook entry
 * (CodeWorks' reporting hooks, other guards, anything the owner added) stays exactly as it was; Remove takes out only the
 * entries carrying this guard's marker, and leaves the copy, because sessions already running may keep calling it until
 * they restart.
 *
 * Claude Code runs the tool call anyway when a guard fails (any exit but 2), so the copy is one file that needs nothing
 * beside it:
 *   - the one value a guard may take from its neighbour homeFallback.mjs (FALLBACK_OWNER: what it calls the owner when
 *     owner.json can't be read) is written into the copy in place of that import;
 *   - each file of the guard kit it imports (`import { a, b } from './kit/<name>.mjs'`, such as the Bash command reader
 *     bashWords.mjs) is pasted into the copy in place of that import line, its `export` words taken off: the kit is
 *     still one file in the code, and each copy carries its own.
 * A guard with any other import of a file of its own, or a kit file that imports anything, is refused. Then, before
 * the settings change, the new copy runs on each of the spec's test calls (with no arguments, so it reports nothing to
 * CodeWorks, at most CHECK_MS each) and must answer each with its exit code: one refused (2) and one harmless call let
 * through (0); otherwise the install is refused and nothing changes.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type JsonObject = Record<string, Json>;

export interface GuardSpec {
  /** What messages call it: "session guard". */
  name: string;
  /** The shell comment that ends its entry's command and marks the entry as this guard's. */
  marker: string;
  /** The Claude Code hook event its entry goes under (default PreToolUse). */
  event?: string;
  /** The tools it runs before (a Claude Code matcher, like "Bash|Monitor"). */
  matcher: string;
  /** Seconds Claude Code gives it before running the tool call anyway. */
  timeout: number;
  /** The script as CodeWorks ships it (an absolute path; the same layout in src/ and the built dist/). */
  source: string;
  /** The copy's file name in CodeWorks' data folder, like "session-guard.mjs". */
  copyName: string;
  /** The calls the new copy is tried on before it is installed (Claude Code's JSON on its standard input), each with
   *  the exit code it must give: at least one refused (2) and one harmless call let through (0), so neither a copy
   *  that can't load nor one that refuses everything is installed. */
  checks: Array<{ input: unknown; exit: number }>;
}

export interface GuardInstallOptions {
  /** Claude Code's user settings file. */
  settingsPath: string;
  /** The script to copy, in place of the spec's (tests, and the clean package's own). */
  source?: string;
  /** Where the copy goes (default: CodeWorks' data folder, the spec's copyName). */
  script?: string;
  /** The program that runs it (default: the node running CodeWorks). */
  node?: string;
  /** The words after the script in the command, already quoted for the shell (shellWord), like "--port 7600". */
  args?: string;
}

export interface GuardStatus {
  /** The guard's entry is in the settings file and its copy exists. */
  installed: boolean;
  /** Some entry marked as the guard's is in the settings file (under any hook event), whether or not its copy exists:
   *  with installed false, the entry runs a guard file that is gone, so it guards nothing. Remove takes it out. */
  entryPresent: boolean;
  /** The copy is the guard this CodeWorks ships, and the entry runs it as CodeWorks would now (false when not
   *  installed). */
  current: boolean;
  settingsPath: string;
  scriptPath: string;
  backupPath: string;
}

/** One shell word, quoted. */
export const shellWord = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

function scriptOf(spec: GuardSpec, o: GuardInstallOptions): string { return o.script ?? path.join(DATA_DIR, spec.copyName); }
function sourceOf(spec: GuardSpec, o: GuardInstallOptions): string { return o.source ?? spec.source; }

/** The command Claude Code runs: the node, the copy, the spec's words, then the marker. Never holds a key itself. */
export function guardCommand(spec: GuardSpec, opts: GuardInstallOptions): string {
  const words = [shellWord(opts.node ?? process.execPath), shellWord(scriptOf(spec, opts))];
  if (opts.args) words.push(opts.args);
  return `${words.join(' ')}  ${spec.marker}`;
}

export function isGuardHook(spec: Pick<GuardSpec, 'marker'>, h: unknown): boolean {
  return isObj(h) && typeof h.command === 'string' && h.command.includes(spec.marker);
}

/** Take the guard's entries out of one event's list, dropping a group only when nothing but the guard was in it. */
function stripGuard(spec: Pick<GuardSpec, 'marker'>, groups: Json): Json {
  if (!Array.isArray(groups)) return groups;
  const out: Json[] = [];
  for (const g of groups) {
    if (!isObj(g) || !Array.isArray(g.hooks)) { out.push(g); continue; }
    const kept = g.hooks.filter((h: unknown) => !isGuardHook(spec, h));
    if (kept.length === g.hooks.length) out.push(g);
    else if (kept.length > 0) out.push({ ...g, hooks: kept });
  }
  return out;
}

/** A new settings object with the guard's entry added (once). Does not change the input. */
export function applyGuardInstall(spec: GuardSpec, settings: JsonObject, command: string): JsonObject {
  const event = spec.event ?? 'PreToolUse';
  const next: JsonObject = structuredClone(settings);
  if (next.hooks !== undefined && !isObj(next.hooks)) throw new Error('settings.hooks is not an object');
  const hooks: JsonObject = next.hooks ?? {};
  const existing = hooks[event] === undefined ? [] : stripGuard(spec, hooks[event]);
  if (!Array.isArray(existing)) throw new Error(`settings.hooks.${event} is not an array`);
  hooks[event] = [...existing, { matcher: spec.matcher, hooks: [{ type: 'command', command, timeout: spec.timeout }] }];
  next.hooks = hooks;
  return next;
}

/** A new settings object without the guard's entries, under any event. Does not change the input. */
export function applyGuardUninstall(spec: Pick<GuardSpec, 'marker'>, settings: JsonObject): JsonObject {
  const next: JsonObject = structuredClone(settings);
  if (!isObj(next.hooks)) return next;
  for (const ev of Object.keys(next.hooks)) {
    const before = next.hooks[ev];
    const after = stripGuard(spec, before);
    if (Array.isArray(after) && after.length === 0 && Array.isArray(before) && before.length > 0) delete next.hooks[ev];
    else next.hooks[ev] = after;
  }
  if (Object.keys(next.hooks).length === 0) delete next.hooks;
  return next;
}

/** The guard's entry commands found under its event. */
function guardCommands(spec: GuardSpec, settings: JsonObject): string[] {
  const groups = isObj(settings.hooks) ? settings.hooks[spec.event ?? 'PreToolUse'] : undefined;
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((g: Json) => (isObj(g) && Array.isArray(g.hooks) ? g.hooks.filter((h: unknown) => isGuardHook(spec, h)).map((h: JsonObject) => String(h.command)) : []));
}

/** Whether any entry marked as the guard's is in the settings, under any event (what Remove takes out). */
function hasGuardEntry(spec: GuardSpec, settings: JsonObject): boolean {
  if (!isObj(settings.hooks)) return false;
  return Object.values(settings.hooks).some((groups: Json) => Array.isArray(groups)
    && groups.some((g: Json) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some((h: unknown) => isGuardHook(spec, h))));
}

/** A top-level import of a file of its own: `import { a, b as c } from './x'`, `import x from './x'`, `import './x'`,
 *  `import * as x from './x'`, or a re-export `export { a } from './x'` / `export * from './x'`. Group 1: what it
 *  imports (between `import` and `from`), group 3: the path. */
const IMPORT_RE = /^(?:import[ \t]+(?:([\w$*{}, \t]+?)[ \t]+from[ \t]*)?|export[ \t]+(?:\*|\{[\w$, \t]*\})[ \t]+from[ \t]*)(['"])(\.{1,2}\/[^'"\n]+)\2[ \t]*;?[ \t]*$/gm;
/** A line that is only a comment, or inside a block comment by its look (" * ..."). */
const COMMENT_LINE = /^[ \t]*(?:\/\/|\/\*|\*)/;
/** Lines that are code (not comment lines). */
const codeLines = (text: string): string[] => text.split('\n').filter(l => !COMMENT_LINE.test(l));
/** An import of a file of its own written in a way the line-by-line reading misses: over several lines, or loaded
 *  while it runs (`import('./x')`, `require('./x')`). */
const OTHER_OWN_IMPORT = /\bfrom[ \t]*['"]\.{1,2}\/|\b(?:import|require)[ \t]*\([ \t]*['"`]\.{1,2}\/|^import[ \t]*['"]\.{1,2}\//;
/** Any import at all, for a kit file (which may have none): a static one, a dynamic one, a require, a re-export. */
const KIT_IMPORT = /^import\b|\bimport[ \t]*\(|\brequire[ \t]*\(|^export[ \t]+(?:\*|\{[^}\n]*\})[ \t]+from\b/;
/** The kit's exported declarations: `export const|let|function|async function|class <name>`. Never `var`: pasted
 *  into a guard, a `var` could quietly redeclare one of the guard's own names instead of failing to load. */
const KIT_EXPORT = /^export[ \t]+((?:const|let|function\*?|async[ \t]+function\*?|class)[ \t]+([\w$]+))/gm;
const FALLBACK_IMPORT = /^import \{ FALLBACK_OWNER \} from '\.\/homeFallback\.mjs';[ \t]*$/m;
const KIT_FILE = /^\.\/kit\/([A-Za-z0-9_-]+\.mjs)$/;

/** A kit file's text as pasted into a copy, with the names it declares. Throws when it can't be pasted. */
function kitBody(guard: string, name: string, file: string): { text: string; names: Set<string> } {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Error(`The ${guard}'s kit file ${name} is missing from CodeWorks (${file})`); }
  if (codeLines(text).some(l => KIT_IMPORT.test(l))) throw new Error(`The guard kit file ${name} imports something, which a guard's copy can't take (kit files are plain JavaScript with no imports)`);
  if (codeLines(text).some(l => /^export\b/.test(l) && !/^export[ \t]+(?:const|let|function|async[ \t]+function|class)\b/.test(l))) {
    throw new Error(`The guard kit file ${name} exports something other than declarations (export const, let, function or class; never var), which a guard's copy can't take`);
  }
  const names = new Set<string>();
  const body = text.replace(KIT_EXPORT, (_m: string, decl: string, id: string) => { names.add(id); return decl; }).replace(/^#!.*\n/, '');
  return { text: `// ---- ${name}, pasted in by the guard installer (server/src/guard/install.ts) ----\n${body.trimEnd()}\n// ---- end of ${name} ----`, names };
}

/** The names a `{ a, b as c }` import takes: [the kit's name, the name the guard uses]. Null for any other form. */
function namedImports(what: string | undefined): Array<[string, string]> | null {
  const m = what === undefined ? null : /^\{([\w$, \t]*)\}$/.exec(what.trim());
  if (!m) return null;
  const out: Array<[string, string]> = [];
  for (const part of m[1].split(',').map(x => x.trim()).filter(Boolean)) {
    const n = /^([\w$]+)(?:[ \t]+as[ \t]+([\w$]+))?$/.exec(part);
    if (!n) return null;
    out.push([n[1], n[2] ?? n[1]]);
  }
  return out;
}

/**
 * The guard's copy as install writes it: one file that needs nothing beside it (see the top of this file). Throws, with
 * a plain message, when the copy couldn't be made whole.
 */
export function guardCopy(spec: Pick<GuardSpec, 'name'>, source: string): Buffer {
  let text = fs.readFileSync(source, 'utf8');
  const dir = path.dirname(source);
  if (FALLBACK_IMPORT.test(text)) {
    let value: string | undefined;
    try { value = /^export const FALLBACK_OWNER = ('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*");/m.exec(fs.readFileSync(path.join(dir, 'homeFallback.mjs'), 'utf8'))?.[1]; } catch { /* reported below */ }
    if (!value) throw new Error(`The ${spec.name}'s fallback name is missing from CodeWorks (${path.join(dir, 'homeFallback.mjs')})`);
    text = text.replace(FALLBACK_IMPORT, () => `const FALLBACK_OWNER = ${value};`);
  }
  const pasted = new Map<string, Set<string>>();
  text = text.replace(IMPORT_RE, (_line: string, what: string | undefined, _q: string, from: string) => {
    const m = KIT_FILE.exec(from);
    if (!m) throw new Error(`The ${spec.name} imports ${from}, which its copy can't take (only ./homeFallback.mjs and ./kit/<name>.mjs)`);
    const names = namedImports(what);
    if (!names) throw new Error(`The ${spec.name} imports ${from} as "${(what ?? '').trim() || 'nothing'}": a kit file is imported by name, import { a, b } from '${from}'`);
    const out: string[] = [];
    let declared = pasted.get(m[1]);
    if (!declared) {
      const kit = kitBody(spec.name, m[1], path.join(dir, 'kit', m[1]));
      declared = kit.names;
      pasted.set(m[1], declared);
      out.push(kit.text);
    }
    for (const [theirs, ours] of names) {
      if (!declared.has(theirs)) throw new Error(`The ${spec.name} imports ${theirs} from ${from}, which doesn't export it`);
      if (theirs !== ours) out.push(`const ${ours} = ${theirs};`);
    }
    return out.join('\n');
  });
  if (codeLines(text).some(l => OTHER_OWN_IMPORT.test(l))) throw new Error(`The ${spec.name} imports a file of its own in a way its copy can't take (an import over several lines, or one made while it runs)`);
  return Buffer.from(text);
}

/** Whether the copy at `script` is the guard as it would be written now from `source`. */
function sameCopy(spec: GuardSpec, source: string, script: string): boolean {
  try { return guardCopy(spec, source).equals(fs.readFileSync(script)); } catch { return false; }
}

/** The longest one test call of a new copy may take: installing blocks CodeWorks while it waits. */
export const CHECK_MS = 3_000;

/**
 * Run a new copy on each of the spec's test calls, as Claude Code would but with no arguments (so a refusal is reported
 * nowhere), and refuse it unless each answers with its exit code. Throws with what went wrong.
 */
export function checkCopy(spec: Pick<GuardSpec, 'name' | 'checks' | 'timeout'>, file: string, node = process.execPath): void {
  if (!spec.checks.some(c => c.exit === 2) || !spec.checks.some(c => c.exit === 0)) {
    throw new Error(`The ${spec.name}'s spec needs a test call it refuses (exit 2) and a harmless one it lets through (exit 0)`);
  }
  for (const c of spec.checks) {
    const r = spawnSync(node, [file], {
      input: JSON.stringify(c.input), encoding: 'utf8', timeout: Math.min(spec.timeout * 1000, CHECK_MS),
      env: { PATH: process.env.PATH ?? '', CODEWORKS_DATA_DIR: path.dirname(file) },
    });
    if (r.status === c.exit) continue;
    const why = r.error ? r.error.message : `it ended with ${r.status === null ? `signal ${r.signal}` : `exit code ${r.status}`}`;
    const lines = String(r.stderr ?? '').split('\n').map(l => l.trim()).filter(Boolean);
    const said = lines.find(l => /\b\w*Error\b/.test(l)) ?? lines[0] ?? '';
    const call = JSON.stringify(c.input).slice(0, 120);
    throw new Error(`The ${spec.name}'s new copy didn't ${c.exit === 2 ? 'refuse' : 'let through'} its test call ${call} (${why}${said ? `: ${said.slice(0, 200)}` : ''}), so it wasn't installed`);
  }
}

export function computeGuardStatus(spec: GuardSpec, settings: JsonObject, opts: GuardInstallOptions): GuardStatus {
  const script = scriptOf(spec, opts);
  const commands = guardCommands(spec, settings);
  const installed = commands.length > 0 && fs.existsSync(script);
  return {
    installed,
    entryPresent: hasGuardEntry(spec, settings),
    current: installed && commands.length === 1 && commands[0] === guardCommand(spec, opts) && sameCopy(spec, sourceOf(spec, opts), script),
    settingsPath: opts.settingsPath,
    scriptPath: script,
    backupPath: backupPathFor(opts.settingsPath),
  };
}

/** Copy the guard next to CodeWorks' data, try the copy, and add its entry. Running it again brings both up to date. */
export function installGuard(spec: GuardSpec, opts: GuardInstallOptions): GuardStatus {
  const script = scriptOf(spec, opts);
  const source = sourceOf(spec, opts);
  // A settings file that can't be read or understood stops the install before anything is written (read again below, after the copy is tried).
  applyGuardInstall(spec, readSettings(opts.settingsPath), guardCommand(spec, opts));
  if (!fs.existsSync(source)) throw new Error(`The ${spec.name} is missing from CodeWorks (${source})`);
  const copy = guardCopy(spec, source);
  fs.mkdirSync(path.dirname(script), { recursive: true });
  // Whole or not at all: a temporary file (named .mjs, so node runs it as the copy), tried, then renamed in.
  const tmp = `${script}.${process.pid}-${Date.now()}.tmp.mjs`;
  try {
    fs.writeFileSync(tmp, copy, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    checkCopy(spec, tmp, opts.node ?? process.execPath);
    fs.renameSync(tmp, script);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  // The settings are read only now, after the slow part (the copy tried), and written only if the file is still the one read: a change
  // made meanwhile (by the owner, or Claude Code itself) is never written over.
  const stamp = () => { try { const st = fs.statSync(opts.settingsPath); return `${st.mtimeMs}:${st.size}`; } catch { return 'none'; } };
  const seen = stamp();
  const current = readSettings(opts.settingsPath);
  const next = applyGuardInstall(spec, current, guardCommand(spec, opts));
  ensureBackup(opts.settingsPath);
  if (stamp() !== seen && seen !== 'none') throw new Error(`Claude Code's settings changed while the ${spec.name} was being installed, so nothing was written. Press Install again.`);
  writeAtomic(opts.settingsPath, next);
  return computeGuardStatus(spec, next, opts);
}

/** Take the guard's entries out again; nothing else in the file changes, and the copy stays for running sessions. */
export function removeGuard(spec: GuardSpec, opts: GuardInstallOptions): GuardStatus {
  if (!fs.existsSync(opts.settingsPath)) return computeGuardStatus(spec, {}, opts);
  const current = readSettings(opts.settingsPath);
  const next = applyGuardUninstall(spec, current);
  if (JSON.stringify(next) !== JSON.stringify(current)) {
    ensureBackup(opts.settingsPath);
    writeAtomic(opts.settingsPath, next);
  }
  return computeGuardStatus(spec, next, opts);
}

export function guardStatus(spec: GuardSpec, opts: GuardInstallOptions): GuardStatus {
  return computeGuardStatus(spec, readSettings(opts.settingsPath), opts);
}
