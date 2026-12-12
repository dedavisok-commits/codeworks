import { parse, TomlError } from 'smol-toml';

/**
 * Reading a project's toolchain file: which tools it names, for the check, and whether it is PLAIN, which decides the
 * advice a session gets (install it, or leave mise alone and tell the person). mise runs code from a trusted file in many ways:
 * tasks, hooks, env templates, plugins, tool options (postinstall), and tool names or versions that fetch and run code (a backend
 * such as npm:, cargo:, asdf:, ubi:, github:, a URL, ref:, path:, prefix:, sub-). So "plain" is an ALLOWLIST, decided on what a
 * real TOML parser (smol-toml, pinned) reads, never on a hand-written one:
 *
 *  - the file parses as TOML, with nothing but `[tools]` and `[settings]` at its top;
 *  - `[settings]` holds nothing but `lockfile = true`;
 *  - every tool is one of CORE_TOOLS (mise's own built-in installers, which fetch release builds from the language's own
 *    downloads), and its version is a fixed number, `x`, `x.y` or `x.y.z`, written as a plain string or exactly
 *    `{ version = "x.y.z" }`.
 *
 * Anything else (a parse error, another table or key, a dotted or inline option, an array of versions, another tool name or
 * version form) is not plain. `.tool-versions` is plain when every line is a core tool followed by fixed versions.
 */

/**
 * mise's built-in (core) tools this allowlist accepts. Kept short on purpose. PHP is left out: mise has no built-in PHP, so a
 * `php` entry installs through a downloaded plugin, which is code.
 */
export const CORE_TOOLS: readonly string[] = ['bun', 'deno', 'elixir', 'erlang', 'go', 'java', 'node', 'python', 'ruby', 'rust'];
const CORE = new Set(CORE_TOOLS);
/** A fixed numeric version: x, x.y or x.y.z. */
export const FIXED_VERSION = /^\d{1,6}(?:\.\d{1,6}){0,2}$/;

export interface ToolWanted { name: string; versions: string[] }
export interface ToolchainRead {
  tools: ToolWanted[];
  lockfile: boolean | null;
  /** What could not be read (a parse error with its line, a value that is not a version), never guessed at. */
  unreadable: string[];
  /** Holds only what the allowlist above accepts. */
  plain: boolean;
  /** Why it is not plain, in plain words (at most a few). */
  why: string[];
}

const MAX_LISTED = 5;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
const short = (s: string) => (s.length > 60 ? `${s.slice(0, 60)}…` : s);

/** The versions a tool's value names, for showing: a string, strings in an array, or a table's `version`. Null: none readable. */
function versionsOf(v: unknown): string[] | null {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.every((x) => typeof x === 'string') ? (v as string[]) : null;
  if (isObj(v)) return typeof v.version === 'string' ? [v.version] : Array.isArray(v.version) && v.version.every((x) => typeof x === 'string') ? (v.version as string[]) : v.version === undefined ? [] : null;
  return null;
}

/** Why a tool entry is not plain, or null. */
function toolWhy(name: string, v: unknown): string | null {
  if (!CORE.has(name)) return `the tool "${short(name)}" is not one of mise's built-in ones this check accepts (${CORE_TOOLS.join(', ')})`;
  const version = typeof v === 'string' ? v : isObj(v) && Object.keys(v).length === 1 && typeof v.version === 'string' ? v.version : null;
  if (version === null) return `${name} has options or a form other than a version (only "x.y.z" or { version = "x.y.z" })`;
  if (!FIXED_VERSION.test(version)) return `${name} asks for "${short(version)}", not a fixed version number`;
  return null;
}

export function readMiseToml(text: string): ToolchainRead {
  const why: string[] = [];
  const unreadable: string[] = [];
  const not = (w: string) => { if (why.length < MAX_LISTED) why.push(w); };
  let doc: Record<string, unknown>;
  try {
    doc = parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>;
  } catch (e) {
    const where = e instanceof TomlError ? `line ${e.line}: ` : '';
    const msg = ((e as Error).message ?? '').split('\n')[0].slice(0, 120);
    return { tools: [], lockfile: null, unreadable: [`${where}${msg || 'not TOML'}`], plain: false, why: ['it can\'t be read as TOML'] };
  }
  const tools: ToolWanted[] = [];
  let lockfile: boolean | null = null;
  for (const [key, value] of Object.entries(doc)) {
    if (key === 'tools') {
      if (!isObj(value)) { not('[tools] is not a table'); continue; }
      for (const [name, v] of Object.entries(value)) {
        const versions = versionsOf(v);
        if (versions === null) { if (unreadable.length < MAX_LISTED) unreadable.push(`${short(name)}: its version is not text`); } else tools.push({ name, versions });
        const w = toolWhy(name, v);
        if (w) not(w);
      }
    } else if (key === 'settings') {
      if (!isObj(value)) { not('[settings] is not a table'); continue; }
      for (const [k, v] of Object.entries(value)) {
        if (k === 'lockfile' && typeof v === 'boolean') lockfile = v;
        if (!(k === 'lockfile' && v === true)) not(`[settings] sets "${short(k)}" (only lockfile = true is plain)`);
      }
    } else {
      not(`it has "${short(key)}" (${isObj(value) ? 'a table' : 'a key'} besides [tools] and [settings]), which mise may act on`);
    }
  }
  return { tools, lockfile, unreadable, plain: why.length === 0 && unreadable.length === 0, why };
}

/**
 * Where a lock file may say a core tool is downloaded from: each language's own release downloads, as an exact host and the
 * start of the path. A lock that names any other address (or a tool with no entry here) is not plain: `mise install` fetches
 * what the lock names.
 */
export const LOCK_URL_PLACES: Readonly<Record<string, ReadonlyArray<{ host: string; path: string }>>> = {
  node: [{ host: 'nodejs.org', path: '/dist/' }, { host: 'unofficial-builds.nodejs.org', path: '/download/release/' }],
  python: [{ host: 'github.com', path: '/astral-sh/python-build-standalone/releases/download/' }],
  go: [{ host: 'dl.google.com', path: '/go/' }, { host: 'go.dev', path: '/dl/' }],
  bun: [{ host: 'github.com', path: '/oven-sh/bun/releases/download/' }],
  deno: [{ host: 'github.com', path: '/denoland/deno/releases/download/' }, { host: 'dl.deno.land', path: '/' }],
};

/**
 * Is this a download address a lock may name for this tool? Read by the URL parser, never by comparing text: https only; no
 * user name, password, port, query or fragment; no "%" (no encoded dots, slashes or backslashes), no backslash and no blank
 * anywhere; and the text must be exactly the URL's own canonical form (so nothing the parser had to tidy, such as "..", a
 * capital or trailing-dot host or ":443", gets through). Then an exact host and a path that starts with the allowed one.
 */
export function lockUrlOk(name: string, raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 2048 || /[%\\\s]/.test(raw)) return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash || u.href !== raw) return false;
  if (u.pathname.split('/').some((seg) => seg === '..' || seg === '.')) return false;
  return (LOCK_URL_PLACES[name] ?? []).some((pl) => u.hostname === pl.host && u.pathname.startsWith(pl.path));
}

const LOCK_VERSION = /^\d{1,6}(?:\.\d{1,6}){0,3}$/;
const CHECKSUM = /^(?:sha256|sha512|blake3):[0-9a-f]{32,128}$/;

/**
 * Read mise.lock (what mise wrote after `mise install`, lockfile_version 3: `[[tools.<name>]]` with version, backend,
 * specifiers and `"platforms.<os>-<arch>"` tables of checksum, url and size). Plain only when it is exactly that, for core
 * tools, with each URL under its language's own downloads (lockUrlOk, LOCK_URL_PLACES).
 */
export function readMiseLock(text: string): { plain: boolean; why: string[] } {
  const why: string[] = [];
  const not = (w: string) => { if (why.length < MAX_LISTED) why.push(w); };
  let doc: Record<string, unknown>;
  try { doc = parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>; } catch { return { plain: false, why: ['mise.lock can\'t be read as TOML'] }; }
  for (const [key, value] of Object.entries(doc)) {
    if (key === 'lockfile_version') { if (typeof value !== 'number') not('mise.lock has an odd lockfile_version'); continue; }
    if (key !== 'tools' || !isObj(value)) { not(`mise.lock has "${short(key)}", which a lock written for core tools doesn't`); continue; }
    for (const [name, entries] of Object.entries(value)) {
      if (!CORE.has(name)) { not(`mise.lock names the tool "${short(name)}", not one of the built-in ones this check accepts`); continue; }
      if (!Array.isArray(entries)) { not(`mise.lock's ${name} is not a list of versions`); continue; }
      for (const e of entries) {
        if (!isObj(e)) { not(`mise.lock's ${name} has an entry that is not a table`); continue; }
        for (const [k, v] of Object.entries(e)) {
          if (k === 'version') { if (typeof v !== 'string' || !LOCK_VERSION.test(v)) not(`mise.lock's ${name} version is not a fixed version number`); }
          else if (k === 'backend') { if (v !== `core:${name}`) not(`mise.lock installs ${name} with "${short(String(v))}", not mise's built-in core:${name}`); }
          else if (k === 'specifiers') { if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && FIXED_VERSION.test(x))) not(`mise.lock's ${name} specifiers are not fixed version numbers`); }
          else if (/^platforms\.[a-z0-9_-]{1,40}$/.test(k) && isObj(v)) {
            for (const [pk, pv] of Object.entries(v)) {
              if (pk === 'checksum') { if (typeof pv !== 'string' || !CHECKSUM.test(pv)) not(`mise.lock's ${name} has an odd checksum`); }
              else if (pk === 'size') { if (typeof pv !== 'number') not(`mise.lock's ${name} has an odd size`); }
              else if (pk === 'url') { if (!lockUrlOk(name, pv)) not(`mise.lock downloads ${name} from ${short(String(pv))}, not the language's own downloads`); }
              else not(`mise.lock's ${name} sets "${short(pk)}" for a platform`);
            }
          } else not(`mise.lock's ${name} sets "${short(k)}"`);
        }
      }
    }
  }
  return { plain: why.length === 0, why };
}

/** .tool-versions uses asdf's plugin names; mise's are node and go. */
const TOOL_VERSIONS_NAMES: Record<string, string> = { nodejs: 'node', golang: 'go' };

export function readToolVersions(text: string): ToolchainRead {
  const tools: ToolWanted[] = [];
  const unreadable: string[] = [];
  const why: string[] = [];
  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    const parts = line.split(/\s+/);
    if (parts.length < 2 || !/^[A-Za-z0-9_.:@/+-]{1,200}$/.test(parts[0])) { if (unreadable.length < MAX_LISTED) unreadable.push(`line ${i + 1}: ${short(line)}`); return; }
    const name = Object.hasOwn(TOOL_VERSIONS_NAMES, parts[0]) ? TOOL_VERSIONS_NAMES[parts[0]] : parts[0]; // own keys only ("toString" is a name)
    tools.push({ name, versions: parts.slice(1) });
    if (why.length >= MAX_LISTED) return;
    if (!CORE.has(name)) why.push(`the tool "${short(parts[0])}" is not one of mise's built-in ones this check accepts (${CORE_TOOLS.join(', ')})`);
    else { const odd = parts.slice(1).find((v) => !FIXED_VERSION.test(v)); if (odd) why.push(`${name} asks for "${short(odd)}", not a fixed version number`); }
  });
  return { tools, lockfile: null, unreadable, plain: unreadable.length === 0 && why.length === 0, why };
}

/** Which installed versions satisfy a wanted one: "24" is any 24.x.y, "3.13" any 3.13.x, "24.22.2" exactly it. */
export function versionMatches(wanted: string, installed: string): boolean {
  const w = wanted.replace(/^v/, '');
  const i = installed.replace(/^v/, '');
  return w === i || i.startsWith(`${w}.`);
}

/** Words that name no fixed version (a moving name, a path, another tool's ref): CodeWorks can't judge them. */
export const isMoving = (wanted: string): boolean => /^(latest|lts|stable|system|sub-\d|prefix:|ref:|path:|brew:|nightly)|^lts-|^\d+\.x$/.test(wanted);
