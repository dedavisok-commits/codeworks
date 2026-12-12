import fs from 'node:fs';
import path from 'node:path';
import { runCommand, type RunResult, type RunSpec } from '../../lib/commandRunner.js';
import { tryReadFileAt, withDirInside, type ReadRefusal, type ReadResult } from '../../lib/safeFs.js';
import { SAFE_GIT } from '../../services/projects.js';
import { parse } from 'smol-toml';
import { cleanRef, type Ecosystem, type PackageRef } from './names.js';

/**
 * The New-package check's second net: before a commit, the packages added to a dependency list (package.json,
 * composer.json, requirements*.txt, pyproject.toml) since the last commit, for edits made by hand or by a script. Git is run
 * through the command runner (lib/commandRunner.ts) with bubblewrap REQUIRED, SAFE_GIT's neutralising settings and only
 * plumbing that runs no filter, hook or program the project's config could name (`diff --name-only`, `cat-file blob`); the
 * working copy of a file (for `git commit -a`) is read with lib/safeFs.ts. Dependencies of dependencies (lockfiles) are not
 * read: the made-up-name mistake is in names someone types.
 *
 * Each reader is an ALLOWLIST (2026-12-07): it accepts only a strict, simple, bounded form of its format (JSON with
 * JSON.parse, pyproject.toml with a real TOML parser, requirements files line by line, one pass each with no backtracking)
 * and answers "could not read" for anything else, or marks names as from another index or from outside the registry, so a
 * difference from what pip, npm, Composer, uv, Poetry or Hatch would read can never let a name through unchecked. Lists in
 * node_modules are skipped; lists in vendor and virtual-environment folders, and files over MAX_FILE_BYTES, can't be checked.
 */

export const MAX_FILE_BYTES = 512 * 1024;
export const MAX_MANIFESTS = 20;

/** Which reader a staged file takes, by its path: the four list formats; a requirements file's name in any case, and any .txt in a requirements/ folder. */
export type ListKind = 'npm' | 'composer' | 'requirements' | 'pyproject';
export function listKind(file: string): ListKind | null {
  const base = path.posix.basename(file);
  if (base === 'package.json') return 'npm';
  if (base === 'composer.json') return 'composer';
  if (base === 'pyproject.toml') return 'pyproject';
  // Any file whose name holds "requirements" or "constraints" and ends .txt or .in (pip-tools' inputs too), and any .txt in a
  // requirements/ folder.
  if (/(requirements|constraints)/i.test(base) && /\.(txt|in)$/i.test(base)) return 'requirements';
  if (/(^|\/)requirements\/[^/]{1,80}\.txt$/i.test(file)) return 'requirements';
  return null;
}
/** A file name that could be a requirements include: .txt, .in, .pip, .lst, .cfg, or no extension at all. */
const INCLUDE_LIKE = /^[^.]+$|\.(txt|in|pip|lst|cfg)$/i;
/** Anything in a requirements file that could include another file: a -r, -c, --r..., --c... or file: token, or a continued line. */
const INCLUDE_PATTERN = '(^|[[:space:]"\'=])(-r|-c|--r|--c|file:)|\\\\[[:space:]]*$';
/** setup.py and setup.cfg name dependencies in code or settings this check doesn't read: a commit changing one can't be checked. */
const UNREAD_LIST = /(^|\/)(setup\.py|setup\.cfg)$/;
/** Installed copies of other people's packages: never read, and never a reason to refuse. */
const SKIP_DIR = /(^|\/)node_modules\//;
/** Folders a list can sit in that a tool may still install from (a vendored workspace, a virtual environment): "could not check". */
const HELD_DIR = /(^|\/)(vendor|\.venv|venv|site-packages)\//;
/** Files that change where packages come from (another registry or index, catalogs): each one the commit changes asks. */
const SETTINGS_FILE = /(^|\/)(\.npmrc|\.yarnrc|\.yarnrc\.yml|pnpm-workspace\.yaml|uv\.toml|pdm\.toml|poetry\.toml|hatch\.toml|pip\.conf|pip\.ini|\.pnpmfile\.cjs|\.pnpmfile\.mjs)$/;

type Runner = (spec: RunSpec, opts?: { signal?: AbortSignal }) => Promise<RunResult>;
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A list read whole, or why it could not be: never a partial list. `sources`: the package-source settings it holds, in full. */
export type ListRead = { ok: true; refs: PackageRef[]; sources?: string[] } | { ok: false; why: string };
const cannot = (why: string): ListRead => ({ ok: false, why });
const isTable = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
const pushAll = <T>(to: T[], from: readonly T[]) => { for (const x of from) to.push(x); };
/** From outside the registry, with the full text kept (cleanRef cuts only what is shown, and adds a fingerprint of the rest). */
const outsideRef = (eco: Ecosystem, text: string): PackageRef => cleanRef({ ecosystem: eco, name: text, outside: true }) ?? { ecosystem: eco, name: '(an address that could not be shown)', outside: true };
/** Every name from the registry marked as from another index: it always asks (outside names stay as they are). */
const markCustom = (refs: PackageRef[]): PackageRef[] => refs.map((r) => (r.outside ? r : { ...r, custom: true }));

// ---------------------------------------------------------------------------------------------------------------------------
// One requirement (a requirements line, or a pyproject.toml string): a strict, simple subset of PEP 508, read by hand in one
// pass with no backtracking. Anything outside it is "could not read".
// ---------------------------------------------------------------------------------------------------------------------------

const VERSION_OPS = ['===', '~=', '==', '!=', '<=', '>=', '<', '>'];
const isSpace = (c: string | undefined) => c === ' ' || c === '\t';
/** Spaces and tabs off both ends, by index (a regex such as /[ \t]+$/ retries from every position: quadratic on a long run). */
function trimST(s: string): string {
  let a = 0, b = s.length;
  while (a < b && isSpace(s[a])) a++;
  while (b > a && isSpace(s[b - 1])) b--;
  return s.slice(a, b);
}
const isNameChar = (c: string) => /^[A-Za-z0-9._-]$/.test(c);

/**
 * `name [extras] [version clauses] [; marker]`, or `name [extras] @ url [; marker]` (from outside the registry, the whole
 * url kept). Version clauses: an operator (== != <= >= < > ~= ===) and a version of letters, digits and . * + ! _ -, joined by
 * commas. A marker: letters, digits, spaces and _ . ' " < > = ! ~ , - only. Null when the text is anything else.
 */
export function strictRequirement(spec: string): PackageRef | null {
  const s = trimST(spec);
  if (!s || s.length > 2000) return null;
  let i = 0;
  while (i < s.length && isNameChar(s[i])) i++;
  const name = s.slice(0, i);
  if (!/^[A-Za-z0-9]([A-Za-z0-9._-]{0,198}[A-Za-z0-9])?$/.test(name)) return null;
  while (i < s.length && isSpace(s[i])) i++;
  if (s[i] === '[') {
    const close = s.indexOf(']', i);
    if (close < 0 || !/^[A-Za-z0-9._, \t-]*$/.test(s.slice(i + 1, close))) return null;
    i = close + 1;
    while (i < s.length && isSpace(s[i])) i++;
  }
  const semi = s.indexOf(';', i);
  const body = trimST(s.slice(i, semi < 0 ? s.length : semi));
  if (semi >= 0 && !/^[A-Za-z0-9_ \t.'"<>=!~(),-]*$/.test(s.slice(semi + 1))) return null;
  if (body.startsWith('@')) {
    const url = trimST(body.slice(1));
    if (!url || /[ \t"'\\]/.test(url)) return null;
    // The whole requirement, marker included (`packaging` reads text after a ';' with no space before it as part of the url).
    return outsideRef('pypi', s);
  }
  let version: string | undefined;
  if (body) {
    for (const clause of body.split(',')) {
      const c = trimST(clause);
      const op = VERSION_OPS.find((o) => c.startsWith(o));
      if (!op) return null;
      const v = trimST(c.slice(op.length));
      if (!/^[A-Za-z0-9.*+!_-]{1,60}$/.test(v)) return null;
      if (op === '==' && body.indexOf(',') < 0) version = v;
    }
  }
  return cleanRef({ ecosystem: 'pypi', name, ...(version ? { version } : {}) });
}

// ---------------------------------------------------------------------------------------------------------------------------
// requirements*.txt
// ---------------------------------------------------------------------------------------------------------------------------

const INDEX_OPTIONS = new Set(['-i', '--index-url', '--extra-index-url', '-f', '--find-links', '--trusted-host']);
const EDITABLE = new Set(['-e', '--editable']);
const URLISH = /^(git\+|hg\+|svn\+|bzr\+)?[a-z][a-z0-9+.-]*:\/\/\S+$/i;
/** A package archive file name (pip installs it from the file, not the registry). */
const ARCHIVE = /^[^ \t;@]+\.(whl|zip|tar\.gz|tgz|tar\.bz2|tar\.xz|tar)$/i;
/** A path in the project: . or .., or starting with ./ ../ or /, with no spaces. */
const LOCAL_PATH = /^(\.{1,2}|\.{0,2}\/[^ \t]*)$/;

/**
 * A requirements file, accepted only in a strict, simple form: plain UTF-8 with no control characters (other than tab and a
 * \r\n line end), and lines that are blank, a whole-line comment, a strict requirement (see strictRequirement) with an
 * optional ` # comment`, or one option alone on its line: an index option (-i, --index-url, --extra-index-url, -f,
 * --find-links, --trusted-host with one value, or --no-index), which marks every name as from another index, or -e /
 * --editable with a web or VCS address, which is from outside the registry. Anything else (several options on a line,
 * -r / -c, a backslash, a quote outside a marker, ${VAR}, any other option or text) is "could not read".
 */
function requirementsNames(text: string): ListRead {
  if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\x85\u2028\u2029\uFFFD]|\r(?!\n)/.test(text)) return cannot('it holds characters this check does not read (control characters, a lone \\r, or bytes that are not UTF-8, such as a UTF-16 file)');
  const lines = text.split('\n');
  // pip's auto_decode: the first two lines (split at \n), one starting with '#' searched for a coding name.
  for (const l of lines.slice(0, 2)) {
    const m = l.startsWith('#') ? /coding[:=][ \t\r]*([-A-Za-z0-9_.]+)/.exec(l) : null;
    if (m && !/^utf[-_]?8(-sig)?$/i.test(m[1])) return cannot(`it says it is written in ${m[1].slice(0, 30)}, which this check does not read`);
  }
  const refs: PackageRef[] = [];
  const sources: string[] = [];
  let custom = false;
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (/^[ \t]*(#|$)/.test(line)) continue;
    if (line.includes('\\')) return cannot('a line holds a backslash (a continued line or an escape), which this check does not read');
    if (line.includes('${')) return cannot('a line is filled in from an environment variable');
    // A trailing comment starts at a '#' after a space or tab (indexOf, no backtracking).
    let cut = line.length;
    for (let at = line.indexOf('#'); at >= 0; at = line.indexOf('#', at + 1)) if (isSpace(line[at - 1])) { cut = at; break; }
    const body = trimST(line.slice(0, cut));
    if (body.startsWith('-')) {
      const parts = body.split(/[ \t]+/);
      const [opt, value] = parts[0].includes('=') && parts[0].startsWith('--') ? [parts[0].slice(0, parts[0].indexOf('=')), parts[0].slice(parts[0].indexOf('=') + 1)] : [parts[0], parts[1]];
      const count = parts[0].includes('=') && parts[0].startsWith('--') ? 1 : 2;
      if (opt === '--no-index' && parts.length === 1) { custom = true; sources.push(body); continue; }
      if (parts.length !== count || !value || /["'\\]/.test(value)) return cannot(`a line holds options this check does not read (${body.slice(0, 40)})`);
      if (INDEX_OPTIONS.has(opt)) { custom = true; sources.push(`${opt} ${value}`); continue; }
      if (EDITABLE.has(opt) && URLISH.test(value)) { refs.push(outsideRef('pypi', value)); continue; }
      if (EDITABLE.has(opt) && LOCAL_PATH.test(value)) continue; // the project's own folder

      return cannot(`a line holds an option this check does not read (${opt.slice(0, 40)})`);
    }
    if (LOCAL_PATH.test(body)) continue; // a folder or file in the project
    if (!body.includes('://') && ARCHIVE.test(body)) continue; // a wheel or archive file in the project
    const r = strictRequirement(body);
    if (!r) return cannot(`a line is not a plain requirement this check reads (${body.slice(0, 40)})`);
    refs.push(r);
  }
  return { ok: true, refs: custom ? markCustom(refs) : refs, sources };
}

// ---------------------------------------------------------------------------------------------------------------------------
// package.json
// ---------------------------------------------------------------------------------------------------------------------------

const NPM_LISTS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
/** Fields that add packages in ways this check doesn't read: their presence is "could not read". */
const NPM_UNREAD = ['bundleDependencies', 'bundledDependencies'];
const PNPM_UNREAD = ['packageExtensions', 'patchedDependencies', 'catalog', 'catalogs'];
/** A plain semver range or a dist-tag: a registry name. */
const NPM_RANGE = /^[0-9A-Za-z.^~<>=|*+ -]{0,256}$/;
const NPM_LOCAL = /^(file:|link:|workspace:|\.\.?\/|\/|~\/)/;

/** What one npm value says: the registry (a range or tag), another name (npm), the project's own files, or from outside. */
function npmValue(name: string, value: string): PackageRef | null | 'local' {
  if (/^npm:/i.test(value)) {
    const real = value.slice(4);
    const at = real.lastIndexOf('@');
    return cleanRef({ ecosystem: 'npm', name: at > 0 ? real.slice(0, at) : real });
  }
  if (NPM_LOCAL.test(value) || value === '.' || value === '..') {
    // A path into node_modules (an installed copy, which this check skips) can't be checked.
    if (/(^|[/:])node_modules(\/|$)/.test(value)) return null;
    return 'local';
  }
  // A tarball file (npm installs it from the file); a web address ending .tgz is from outside, below.
  if (!value.includes(':') && /\.(tgz|tar\.gz|tar)$/i.test(value)) return /(^|\/)node_modules(\/|$)/.test(value) ? null : 'local';
  if (NPM_RANGE.test(value)) return cleanRef({ ecosystem: 'npm', name, ...(/^\d+\.\d+\.\d+$/.test(value) ? { version: value } : {}) });
  return outsideRef('npm', `${name} from ${value}`);
}

function packageJsonNames(doc: unknown): ListRead {
  if (!isTable(doc)) return cannot('it is not a JSON object');
  const refs: PackageRef[] = [];
  // Bundled packages must be ones the lists name (true bundles them all); anything else is not read.
  const named = new Set<string>();
  for (const k of NPM_LISTS) if (isTable(doc[k])) for (const n of Object.keys(doc[k] as object)) named.add(n);
  for (const k of NPM_UNREAD) {
    const b = doc[k];
    if (b === undefined || typeof b === 'boolean' || (Array.isArray(b) && b.every((x) => typeof x === 'string' && named.has(x)))) continue;
    return cannot(`its ${k} names packages this check does not read`);
  }
  const pnpm = doc.pnpm;
  if (pnpm !== undefined && !isTable(pnpm)) return cannot('its pnpm field is not a table');
  if (isTable(pnpm)) for (const k of PNPM_UNREAD) if (pnpm[k] !== undefined) return cannot(`its pnpm.${k} is not read by this check`);
  for (const k of NPM_LISTS) {
    const d = doc[k];
    if (d === undefined) continue;
    if (!isTable(d)) return cannot(`its ${k} is not a table of package names`);
    for (const [n, v] of Object.entries(d)) {
      if (typeof v !== 'string') return cannot(`its ${k} gives ${n.slice(0, 60)} something other than a version`);
      if (!cleanRef({ ecosystem: 'npm', name: n })) return cannot(`its ${k} names a package this check can't read (${n.slice(0, 60)})`);
      const r = npmValue(n, v);
      if (r === null) return cannot(`its ${k} gives ${n.slice(0, 60)} a value this check can't read`);
      if (r !== 'local') refs.push(r);
    }
  }
  for (const [where, table] of [['overrides', doc.overrides], ['resolutions', doc.resolutions], ['pnpm.overrides', isTable(pnpm) ? pnpm.overrides : undefined]] as const) {
    if (table === undefined) continue;
    const read = overrideNames(table, '');
    if (!read.ok) return cannot(`its ${where} ${read.why}`);
    pushAll(refs, read.refs);
  }
  return { ok: true, refs, sources: [] };
}

/**
 * The names an overrides table (npm's overrides, yarn's resolutions, pnpm.overrides) puts in place. A key is a package name,
 * maybe with a version, a path of names (`a/b`, `**\/b`) or pnpm's `a>b`; its value as npmValue reads it, or (npm) a nested
 * table where "." is the package itself. A "$name" value repeats a direct dependency. Anything else is "could not read".
 */
function overrideNames(table: unknown, parent: string, depth = 0): ListRead {
  if (!isTable(table) || depth > 10) return cannot('is not a table of package names');
  const refs: PackageRef[] = [];
  for (const [key, v] of Object.entries(table)) {
    const name = key === '.' ? parent : overrideKeyName(key);
    if (!name) return cannot(`names something this check can't read (${key.slice(0, 60)})`);
    if (isTable(v)) { const r = overrideNames(v, name, depth + 1); if (!r.ok) return r; pushAll(refs, r.refs); continue; }
    if (typeof v !== 'string') return cannot(`gives ${name.slice(0, 60)} something other than a version`);
    if (v.startsWith('$')) { if (!cleanRef({ ecosystem: 'npm', name: v.slice(1) })) return cannot(`gives ${name.slice(0, 60)} a value this check can't read`); continue; }
    const r = npmValue(name, v);
    if (r === null) return cannot(`gives ${name.slice(0, 60)} a value this check can't read`);
    if (r !== 'local') refs.push(r);
  }
  return { ok: true, refs };
}

/** The package an overrides key names, or null. */
function overrideKeyName(key: string): string | null {
  let k = key.slice(key.lastIndexOf('>') + 1).trim();
  const parts = k.split('/').filter((p) => p !== '**' && p !== '');
  k = parts.length >= 2 && parts[parts.length - 2].startsWith('@') ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : parts[parts.length - 1] ?? '';
  const at = k.lastIndexOf('@');
  if (at > 0) k = k.slice(0, at);
  return cleanRef({ ecosystem: 'npm', name: k })?.name ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// composer.json
// ---------------------------------------------------------------------------------------------------------------------------

/** Composer's platform packages (no vendor/ part): the PHP version and its extensions, never looked up. */
const COMPOSER_PLATFORM = /^(php(-64bit|-ipv6|-zts|-debug)?|hhvm|ext-[a-z0-9_.-]{1,60}|lib-[a-z0-9_.-]{1,60}|composer(-plugin-api|-runtime-api)?)$/i;

function composerNames(doc: unknown): ListRead {
  if (!isTable(doc)) return cannot('it is not a JSON object');
  // A composer.json that lists package sources of its own (repositories) may take any name from them, not from Packagist.
  const repos = doc.repositories;
  const custom = repos !== undefined && repos !== null && !(Array.isArray(repos) ? repos.length === 0 : isTable(repos) && Object.keys(repos).length === 0);
  const refs: PackageRef[] = [];
  for (const k of ['require', 'require-dev']) {
    const d = doc[k];
    if (d === undefined) continue;
    if (!isTable(d)) return cannot(`its ${k} is not a table of package names`);
    for (const [n, v] of Object.entries(d)) {
      if (typeof v !== 'string') return cannot(`its ${k} gives ${n.slice(0, 60)} something other than a version`);
      if (!n.includes('/')) { if (COMPOSER_PLATFORM.test(n)) continue; return cannot(`its ${k} names something this check can't read (${n.slice(0, 60)})`); }
      const r = cleanRef({ ecosystem: 'packagist', name: n, ...(custom ? { custom: true } : {}) });
      if (!r) return cannot(`its ${k} names a package this check can't read (${n.slice(0, 60)})`);
      refs.push(r);
    }
  }
  return { ok: true, refs, sources: custom ? [`repositories ${JSON.stringify(repos)}`] : [] };
}

// ---------------------------------------------------------------------------------------------------------------------------
// pyproject.toml
// ---------------------------------------------------------------------------------------------------------------------------

/** [tool.uv] keys read here; any other key is "could not read". */
const UV_READ = new Set(['sources', 'dev-dependencies', 'index', 'index-url', 'extra-index-url', 'find-links']);
const PDM_READ = new Set(['dev-dependencies', 'source']);
const HATCH_READ = new Set(['build', 'metadata', 'version']);
const HATCH_ADDS = new Set(['dependencies', 'require-runtime-dependencies', 'require-runtime-features', 'requires', 'extra-dependencies']);
const UV_OUTSIDE = ['git', 'url', 'path', 'workspace', 'index'];
const POETRY_OUTSIDE = ['git', 'url', 'path'];
const POETRY_DEP_KEYS = new Set(['version', 'optional', 'python', 'markers', 'extras', 'allow-prereleases', 'develop', 'platform', 'source', 'git', 'url', 'path', 'branch', 'tag', 'rev', 'subdirectory']);
const POETRY_VERSION = /^[A-Za-z0-9.*+!_^~<>=,| -]{0,200}$/;

/** JSON with every table's keys sorted, so the same entry always reads the same (an outside entry's text). */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (isTable(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
}

/** True when a table holds a key named `key` anywhere within `depth` levels. */
function holdsKey(v: unknown, keys: Set<string>, depth = 6): boolean {
  if (depth < 0) return true;
  if (Array.isArray(v)) return v.some((x) => holdsKey(x, keys, depth - 1));
  if (!isTable(v)) return false;
  for (const [k, x] of Object.entries(v)) if (keys.has(k) || holdsKey(x, keys, depth - 1)) return true;
  return false;
}

/**
 * pyproject.toml, read by a real TOML parser (smol-toml, pinned; also used by the toolchain check), and only in a strict
 * form: `[project]` dependencies and optional-dependencies, `[build-system]` requires, `[dependency-groups]`, uv's
 * dev-dependencies, PDM's dev-dependencies, and Poetry's dependency tables only when Poetry is the build backend. Every
 * string goes through strictRequirement. A name `[tool.uv.sources]` sends to git, a web address, a path, a workspace or
 * another index is from outside the registry; another index (uv's index settings, Poetry's or PDM's sources, a Poetry
 * dependency's own source) marks the names as from another index. "Could not read": a file that does not parse, an entry of
 * any other shape, `[project]` dependencies left dynamic for a backend other than Poetry, Poetry tables with another
 * backend, other [tool.uv] or [tool.pdm] keys, any Hatch environments, Hatch build hooks or targets with dependencies, and
 * Poetry's requires-plugins.
 */
function pyprojectNames(text: string): ListRead {
  let doc: Record<string, unknown>;
  try { doc = parse(text, { maxDepth: 50 }) as Record<string, unknown>; } catch (e) {
    return cannot(`it is not valid TOML (${(e as Error).message.split('\n')[0].slice(0, 120)})`);
  }
  const refs: PackageRef[] = [];
  const sources: string[] = [];
  let custom = false;
  const bad = (where: string): ListRead => cannot(`its ${where} is not a list this check reads`);
  /** A list of strict requirements; false for anything else. */
  const requirements = (v: unknown): boolean => {
    if (!Array.isArray(v)) return false;
    for (const x of v) { if (typeof x !== 'string') return false; const r = strictRequirement(x); if (!r) return false; refs.push(r); }
    return true;
  };
  const build = doc['build-system'];
  if (build !== undefined && !isTable(build)) return bad('[build-system] table');
  const poetryBackend = isTable(build) && build['build-backend'] === 'poetry.core.masonry.api';
  if (isTable(build) && build.requires !== undefined && !requirements(build.requires)) return bad('build-system requires');
  const tool = doc.tool;
  if (tool !== undefined && !isTable(tool)) return bad('[tool] table');
  const t = isTable(tool) ? tool : {};
  const poetry = t.poetry;
  if (poetry !== undefined && !isTable(poetry)) return bad('[tool.poetry] table');
  const project = doc.project;
  if (project !== undefined) {
    if (!isTable(project)) return bad('[project] table');
    const dynamic = project.dynamic;
    if (dynamic !== undefined && !Array.isArray(dynamic)) return bad('[project] dynamic list');
    if (Array.isArray(dynamic) && dynamic.some((d) => d === 'dependencies' || d === 'optional-dependencies') && !(poetryBackend && isTable(poetry) && isTable(poetry.dependencies))) {
      return cannot('its [project] dependencies are dynamic (the build backend fills them in), so they can\'t be read here');
    }
    if (project.dependencies !== undefined && !requirements(project.dependencies)) return bad('project dependencies');
    const optional = project['optional-dependencies'];
    if (optional !== undefined) {
      if (!isTable(optional)) return bad('project optional-dependencies');
      for (const [k, v] of Object.entries(optional)) if (!requirements(v)) return bad(`optional-dependencies "${k.slice(0, 60)}"`);
    }
  }
  const groups = doc['dependency-groups'];
  if (groups !== undefined) {
    if (!isTable(groups)) return bad('[dependency-groups] table');
    for (const [k, v] of Object.entries(groups)) {
      if (!Array.isArray(v)) return bad(`dependency group "${k.slice(0, 60)}"`);
      for (const x of v) {
        if (typeof x === 'string') { const r = strictRequirement(x); if (!r) return bad(`dependency group "${k.slice(0, 60)}"`); refs.push(r); }
        else if (isTable(x) && Object.keys(x).length === 1 && typeof x['include-group'] === 'string') continue; // another group, read on its own
        else return bad(`dependency group "${k.slice(0, 60)}"`);
      }
    }
  }
  // uv
  const uv = t.uv;
  if (uv !== undefined && !isTable(uv)) return bad('[tool.uv] table');
  if (isTable(uv)) {
    for (const k of Object.keys(uv)) if (!UV_READ.has(k)) return cannot(`its [tool.uv] ${k.slice(0, 40)} is not read by this check`);
    if (uv['dev-dependencies'] !== undefined && !requirements(uv['dev-dependencies'])) return bad('tool.uv dev-dependencies');
    for (const k of ['index', 'index-url', 'extra-index-url', 'find-links']) if (uv[k] !== undefined) { custom = true; sources.push(`tool.uv.${k} ${JSON.stringify(uv[k])}`); }
    if (uv.sources !== undefined) sources.push(`tool.uv.sources ${JSON.stringify(uv.sources)}`);
  }
  // PDM
  const pdm = t.pdm;
  if (pdm !== undefined && !isTable(pdm)) return bad('[tool.pdm] table');
  if (isTable(pdm)) {
    for (const k of Object.keys(pdm)) if (!PDM_READ.has(k)) return cannot(`its [tool.pdm] ${k.slice(0, 40)} is not read by this check`);
    if (pdm.source !== undefined) { custom = true; sources.push(`tool.pdm.source ${JSON.stringify(pdm.source)}`); }
    const dev = pdm['dev-dependencies'];
    if (dev !== undefined) {
      if (!isTable(dev)) return bad('tool.pdm.dev-dependencies');
      for (const [k, v] of Object.entries(dev)) if (!requirements(v)) return bad(`tool.pdm.dev-dependencies "${k.slice(0, 60)}"`);
    }
  }
  // Hatch: environments and build hooks add packages in ways this check doesn't read.
  const hatch = t.hatch;
  if (hatch !== undefined) {
    if (!isTable(hatch)) return bad('[tool.hatch] table');
    // An allowlist: only build, metadata and version settings, and only when nothing in them adds packages (hooks' dependencies,
    // requires). Anything else (environments, env plugins, ...) is not read.
    for (const k of Object.keys(hatch)) if (!HATCH_READ.has(k)) return cannot(`its [tool.hatch] ${k.slice(0, 40)} is not read by this check`);
    for (const k of HATCH_READ) if (holdsKey(hatch[k], HATCH_ADDS)) return cannot(`its Hatch ${k} settings add packages, which this check does not read`);
  }
  // Poetry
  if (isTable(poetry)) {
    if (poetry['requires-plugins'] !== undefined) return cannot('its Poetry requires-plugins is not read by this check');
    if (poetry.source !== undefined) { custom = true; sources.push(`tool.poetry.source ${JSON.stringify(poetry.source)}`); }
    const tables: Array<[string, unknown]> = [['tool.poetry.dependencies', poetry.dependencies], ['tool.poetry.dev-dependencies', poetry['dev-dependencies']]];
    if (poetry.group !== undefined) {
      if (!isTable(poetry.group)) return bad('tool.poetry.group table');
      for (const [g, v] of Object.entries(poetry.group)) { if (!isTable(v)) return bad(`tool.poetry.group "${g.slice(0, 60)}"`); tables.push([`tool.poetry.group.${g.slice(0, 60)}.dependencies`, v.dependencies]); }
    }
    const anyPoetry = tables.some(([, d]) => d !== undefined);
    if (anyPoetry && !poetryBackend) return cannot('it has Poetry dependency tables but Poetry is not its build backend');
    for (const [where, deps] of tables) {
      if (deps === undefined) continue;
      if (!isTable(deps)) return bad(where);
      for (const [name, v] of Object.entries(deps)) {
        if (name.toLowerCase() === 'python') continue;
        const specs = Array.isArray(v) ? v : [v];
        let from = '';
        let ownSource = false;
        for (const o of specs) {
          if (typeof o === 'string') { if (!POETRY_VERSION.test(o)) return bad(`${where} ${name.slice(0, 60)}`); continue; }
          if (!isTable(o)) return bad(`${where} ${name.slice(0, 60)}`);
          for (const [k, x] of Object.entries(o)) if (!POETRY_DEP_KEYS.has(k) || (k === 'version' && (typeof x !== 'string' || !POETRY_VERSION.test(x)))) return bad(`${where} ${name.slice(0, 60)}`);
          if (!from && POETRY_OUTSIDE.some((key) => o[key] !== undefined)) from = stableJson(specs);
          if (o.source !== undefined) ownSource = true;
        }
        if (ownSource) sources.push(`${where} ${name} source ${JSON.stringify(specs.map((o) => (isTable(o) ? o.source : undefined)))}`);
        if (!cleanRef({ ecosystem: 'pypi', name })) return bad(`${where} ${name.slice(0, 60)}`);
        refs.push(from ? outsideRef('pypi', `${name} from ${from}`) : cleanRef({ ecosystem: 'pypi', name, ...(ownSource ? { custom: true } : {}) })!);
      }
    }
  }
  // uv takes a name from where [tool.uv.sources] says, not from PyPI: such a name is from outside the registry.
  const uvSources = isTable(uv) ? uv.sources : undefined;
  if (uvSources !== undefined) {
    if (!isTable(uvSources)) return bad('tool.uv.sources table');
    const outside = new Map<string, PackageRef>();
    for (const [name, v] of Object.entries(uvSources)) {
      const specs = Array.isArray(v) ? v : [v];
      if (!specs.every(isTable)) return bad(`tool.uv.sources "${name.slice(0, 60)}"`);
      const key = cleanRef({ ecosystem: 'pypi', name })?.name;
      if (!key) return bad(`tool.uv.sources "${name.slice(0, 60)}"`);
      for (const o of specs as Array<Record<string, unknown>>) {
        const k = UV_OUTSIDE.find((x) => o[x] !== undefined && o[x] !== false);
        if (k) { outside.set(key, outsideRef('pypi', `${name} from ${k} ${typeof o[k] === 'string' ? o[k] : ''}`.trim())); break; }
      }
    }
    for (let i = 0; i < refs.length; i++) { const o = !refs[i].outside ? outside.get(refs[i].name) : undefined; if (o) refs[i] = o; }
  }
  return { ok: true, refs: custom ? markCustom(refs) : refs, sources };
}

// ---------------------------------------------------------------------------------------------------------------------------

/**
 * The packages a dependency list names, by its path. Never throws. A list that can't be read in full, or holds anything
 * outside the strict form each reader accepts, is `ok: false`, so the owner's could-not-check setting applies; never a
 * partial list.
 */
export function readList(file: string, text: string, as?: ListKind): ListRead {
  if (text.length > MAX_FILE_BYTES) return cannot(`it is over ${MAX_FILE_BYTES / 1024} KB`);
  // A leading byte-order mark is skipped, as npm, Composer and pip skip it.
  const t = text.replace(/^\uFEFF/, '');
  const kind = as ?? listKind(file);
  try {
    if (kind === 'npm') return packageJsonNames(JSON.parse(t));
    if (kind === 'composer') return composerNames(JSON.parse(t));
    if (kind === 'requirements') return requirementsNames(t);
    if (kind === 'pyproject') return pyprojectNames(t);
  } catch (e) { return cannot(`it is not valid JSON (${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 120)})`); }
  return cannot('it is not a dependency list this check reads');
}

/** The packages a dependency list names; one that can't be read names nothing (see readList). */
export function namesIn(file: string, text: string): PackageRef[] {
  const r = readList(file, text);
  return r.ok ? r.refs : [];
}

const REFUSAL_WORDS: Record<ReadRefusal, string> = {
  missing: 'it is not there', link: 'it is a link', 'not-a-file': 'it is not a plain file', 'hard-link': 'it has another name (a hard link)',
  'too-big': `it is over ${MAX_FILE_BYTES / 1024} KB`, outside: 'it is outside the project', unreadable: 'it could not be read',
};

/** The working copy of a list (for `git commit -a`), or why not: only "missing" means there is nothing to read. */
function readWorkingCopy(root: string, rel: string): ReadResult {
  try {
    const d = path.dirname(rel);
    const r = withDirInside(root, d === '.' ? '' : d, (dir) => tryReadFileAt(dir, path.basename(rel), MAX_FILE_BYTES));
    if (r) return r;
  } catch { /* a folder it refuses: below */ }
  try { fs.lstatSync(path.join(root, rel)); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'missing' }; }
  return { ok: false, reason: 'unreadable' };
}

/** A name with where it comes from: the same name from another index or address is a different package. */
const provenance = (r: PackageRef): string => `${r.ecosystem}:${r.name}:${r.outside ? 'outside' : ''}:${r.custom ? 'other-index' : ''}`;

/** The packages added since the last commit, in the lists a commit would take. Or why they couldn't be read. */
export async function addedInCommit(root: string, all: boolean, run: Runner = runCommand, signal?: AbortSignal): Promise<{ ok: true; refs: PackageRef[]; files: string[] } | { ok: false; why: string }> {
  let st: fs.Stats;
  try { st = fs.lstatSync(path.join(root, '.git')); } catch { return { ok: true, refs: [], files: [] }; }
  if (!st.isDirectory()) return { ok: false, why: "this project's .git is not a plain folder (a link or a worktree pointer), so its staged files were not read" };
  const git = (args: string[], max = 64 * 1024) => run({ command: ['git', ...SAFE_GIT, '--literal-pathspecs', ...args].map(q).join(' ') + ' 2>/dev/null', cwd: root, timeoutMs: 15_000, maxOutputBytes: max, sandbox: 'require', env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, signal ? { signal } : undefined);
  /** Changed paths with git's status letter (A, M, D, T ...) and new mode, from `--raw -z`; null when git failed or cut it short. */
  const listed = async (args: string[]): Promise<Array<{ st: string; mode: string; f: string }> | null> => {
    const r = await git(args);
    if (r.spawnError || r.exitCode !== 0 || r.timedOut || r.truncated) return null; // a list cut short would leave files out
    const parts = r.output.split('\0');
    const out: Array<{ st: string; mode: string; f: string }> = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const meta = parts[i].split(' ');
      if (!parts[i].startsWith(':') || meta.length < 5 || !parts[i + 1]) return null; // not the form asked for: can't be trusted
      out.push({ st: meta[4].slice(0, 1), mode: meta[1], f: parts[i + 1] });
    }
    return out;
  };
  const stagedList = await listed(['diff', '--cached', '--raw', '--no-renames', '-z']);
  if (!stagedList) return { ok: false, why: "git could not list the staged files (it runs only inside the sandbox, which may not be installed)" };
  const workingList = all ? await listed(['diff', '--raw', '--no-renames', '-z']) : [];
  if (!workingList) return { ok: false, why: 'git could not list the changed files' };
  const staged = stagedList.filter((c) => c.st !== 'D').map((c) => c.f);
  const files: string[] = [];
  const settings: string[] = [];
  const removed: string[] = [];
  const others: string[] = [];
  const seen = new Set<string>();
  for (const { st, mode, f } of [...stagedList, ...workingList]) {
    if (seen.has(`${st}\0${f}`)) continue;
    seen.add(`${st}\0${f}`);
    // A name git could only give with bytes that are not UTF-8 can't be matched or read reliably.
    if (f.includes('\uFFFD')) return { ok: false, why: 'the commit changes a file whose name is not plain UTF-8' };
    if (SKIP_DIR.test(f)) continue;
    // A removed settings file sends names back to the public registry: it asks. A removed dependency list has nothing to check.
    if (st === 'D') { if (SETTINGS_FILE.test(f) && !removed.includes(f)) removed.push(f); continue; }
    const kind = listKind(f);
    if (mode === '120000' && (kind || SETTINGS_FILE.test(f) || UNREAD_LIST.test(f))) return { ok: false, why: `${f} is staged as a link, which this check does not follow` };
    if (SETTINGS_FILE.test(f)) { if (!settings.includes(f)) settings.push(f); continue; }
    if (UNREAD_LIST.test(f)) return { ok: false, why: `${f} names dependencies in a form this check does not read (setup.py or setup.cfg)` };
    if (!kind) { if (!others.includes(f)) others.push(f); continue; }
    // A list in a vendored or virtual-environment folder may still be installed from: it is not read, so it can't be checked.
    if (HELD_DIR.test(f)) return { ok: false, why: `${f} is a dependency list in a vendor or virtual-environment folder, which this check does not read` };
    if (!files.includes(f)) files.push(f);
  }
  const stagedSet = new Set(staged);
  // More lists than one check reads: say so (the owner's "when it can't check" setting decides), never let the rest through unread.
  if (files.length + settings.length + removed.length > MAX_MANIFESTS) return { ok: false, why: `the commit changes ${files.length} dependency lists, more than the ${MAX_MANIFESTS} one check reads` };
  // Includes are not followed (pip has too many ways to write one). Instead: when a requirements file in the last commit holds
  // anything that could include another file (a -r, -c, --r..., --c... or file: token, or a line ending in a backslash), a commit
  // that changes a file that could be such an include (.txt, .in, .pip, .lst, .cfg, or no extension) can't be checked.
  const mayInclude = others.filter((f) => INCLUDE_LIKE.test(path.posix.basename(f)));
  if (mayInclude.length) {
    const ls = await git(['ls-files', '-z'], 8 * 1024 * 1024);
    if (ls.spawnError || ls.exitCode !== 0 || ls.timedOut || ls.truncated) return { ok: false, why: "git could not list the project's files, to see whether its requirements files include others" };
    const reqFiles = ls.output.split('\0').filter((f) => f && !SKIP_DIR.test(f) && listKind(f) === 'requirements');
    if (reqFiles.length > 200) return { ok: false, why: `the project has ${reqFiles.length} requirements files, more than this check looks through` };
    if (reqFiles.length) {
      // rev-parse: 0 there is a last commit, 1 there is none (a first commit: nothing to look through); anything else can't be trusted.
      const h = await git(['rev-parse', '--verify', '-q', 'HEAD']);
      if (h.spawnError || h.timedOut || h.truncated || (h.exitCode !== 0 && h.exitCode !== 1)) return { ok: false, why: 'git could not say whether the project has a last commit' };
      if (h.exitCode === 0) {
        // -a: read every file as text (a .gitattributes entry can't hide one as binary).
        const g = await git(['grep', '-a', '-l', '--null', '--no-color', '-E', '-e', INCLUDE_PATTERN, 'HEAD', '--', ...reqFiles], 1024 * 1024);
        // git grep: 0 found, 1 none; anything else, or a cut output, can't be trusted.
        if (g.spawnError || g.timedOut || g.truncated || (g.exitCode !== 0 && g.exitCode !== 1)) return { ok: false, why: 'git could not look through the requirements files for includes' };
        if (g.exitCode === 0) return { ok: false, why: `a requirements file includes other files; this check doesn't follow includes, so a commit changing ${mayInclude[0].slice(0, 80)} can't be checked` };
      }
    }
  }
  const refs: PackageRef[] = [];
  // Null when git did not give the whole file (it failed, timed out, or the file is over MAX_FILE_BYTES).
  const blob = async (spec: string): Promise<string | null> => {
    const r = await git(['cat-file', 'blob', spec], MAX_FILE_BYTES);
    return !r.spawnError && r.exitCode === 0 && !r.timedOut && !r.truncated ? r.output : null;
  };
  for (const f of files) {
    // The last commit's copy that can't be read (a new file, or any failure) counts as naming nothing: every name is then checked.
    const head = readList(f, (await blob(`HEAD:${f}`)) ?? '');
    const before = new Set(head.ok ? head.refs.map(provenance) : []);
    const beforeSources = new Set(head.ok ? head.sources ?? [] : []);
    // The lists the commit takes must be read whole: one that can't be read is "could not check", never a partial list.
    // A list changed only in the working copy (git commit -a) has the last commit's copy staged: only the working copy is read.
    const after: PackageRef[] = [];
    const afterSources: string[] = [];
    const take = (read: ListRead): string | null => {
      if (!read.ok) return `${f} could not be read: ${read.why}`;
      pushAll(after, read.refs);
      pushAll(afterSources, read.sources ?? []);
      return null;
    };
    if (stagedSet.has(f)) {
      // Stage 0 of the literal path (`:0:`), so a file named like `0:x` can't point the read elsewhere.
      const text = await blob(`:0:${f}`);
      if (text === null) return { ok: false, why: `${f} could not be read from git in full (over ${MAX_FILE_BYTES / 1024} KB, or git failed)` };
      const why = take(readList(f, text));
      if (why) return { ok: false, why };
    }
    if (all) {
      const w = readWorkingCopy(root, f);
      if (!w.ok && w.reason !== 'missing') return { ok: false, why: `${f} could not be read in the project folder (${REFUSAL_WORDS[w.reason]})` };
      if (w.ok) { const why = take(readList(f, w.data.toString('utf8'))); if (why) return { ok: false, why }; }
    }
    // A name counts as added when it is new, or now comes from somewhere else (another index, a git or web address).
    const added = new Set<string>();
    for (const r of after) { const k = provenance(r); if (!before.has(k) && !added.has(k)) { added.add(k); refs.push(r); } }
    // A package source setting added or changed (an index, find-links, sources, repositories) is its own item, and it asks.
    const kind = listKind(f);
    const eco: Ecosystem = kind === 'npm' ? 'npm' : kind === 'composer' ? 'packagist' : 'pypi';
    for (const src of new Set(afterSources)) if (!beforeSources.has(src)) refs.push(outsideRef(eco, `package source in ${f}: ${src}`));
  }
  // A settings file that changes where packages come from (.npmrc, uv.toml, pnpm-workspace.yaml ...): each one changed asks.
  for (const f of removed) refs.push(outsideRef(/(^|\/)(\.npmrc|\.yarnrc|\.yarnrc\.yml|pnpm-workspace\.yaml|\.pnpmfile\.[cm]js)$/.test(f) ? 'npm' : 'pypi', `package settings file removed: ${f}`));
  for (const f of settings) refs.push(outsideRef(/(^|\/)(\.npmrc|\.yarnrc|\.yarnrc\.yml|pnpm-workspace\.yaml|\.pnpmfile\.[cm]js)$/.test(f) ? 'npm' : 'pypi', `package settings file changed: ${f}`));
  return { ok: true, refs, files };
}
