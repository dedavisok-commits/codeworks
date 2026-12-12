import fs from 'node:fs';
import path from 'node:path';
import { readTreeFile } from '../../lib/safeTree.js';
import { readMiseLock, readMiseToml, readToolVersions, type ToolchainRead, type ToolWanted } from './toml.js';

/**
 * The project-local files mise (the pinned release, deploy/install/pins/mise.json) loads as config, from its configuration
 * page's "Config file locations" and the variants it describes, lowest precedence first (a closer or more specific file wins;
 * a `.local` file overrides its main one; a dotfile form overrides the plain one). These are read and checked.
 */
export const FILES = [
  '.tool-versions',
  '.config/mise/config.toml', '.config/mise/config.local.toml', '.config/mise/mise.toml', '.config/mise/mise.local.toml',
  '.config/mise.toml', '.config/mise.local.toml',
  '.mise/config.toml', '.mise/config.local.toml',
  'mise/config.toml', 'mise/config.local.toml',
  'mise.toml', '.mise.toml', 'mise.local.toml', '.mise.local.toml',
] as const;
const READ = new Set<string>(FILES);
/** The lock file `lockfile = true` makes mise write beside mise.toml; read and checked on its own (toml.ts readMiseLock). */
export const LOCK = 'mise.lock';

/**
 * Every other file or folder that looks like mise config, which mise may load and CodeWorks doesn't read: `conf.d` folders
 * (`conf.d/<name>.toml` and `conf.d/<folder>/mise.toml`), environment files (`mise.<env>.toml`, `mise.<env>.local.toml` and dotfile forms),
 * `.miserc*` (it can rename the config files mise looks for), `.tool-versions` variants, the old `.rtx*` names, and anything in
 * `mise/`, `.mise/` or `.config/mise/` besides the files above. Any one of them makes the project not plain (failing closed).
 */
const LOOKS_TOP = /^(\.?mise\b.*|\.?rtx\b.*|\.miserc.*|\.tool-versions.+)$/i;
const LOOKS_CONFIG = /^(mise\b.*|miserc.*|rtx\b.*)$/i;
const MAX_OTHERS = 10;
const MAX_SEEN = 500;

const isLink = (p: string) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

export function otherMiseFiles(project: string): string[] {
  const out: string[] = [];
  let seen = 0;
  const add = (rel: string) => { if (!READ.has(rel) && rel !== LOCK && out.length < MAX_OTHERS) out.push(rel); };
  /** A folder's whole content (bounded), never through a link; a link or odd entry counts as found. */
  const walk = (rel: string, depth: number) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(path.join(project, rel), { withFileTypes: true }); } catch { add(rel); return; }
    for (const e of ents) {
      if (++seen > MAX_SEEN) { add(`${rel}/…`); return; }
      const r = `${rel}/${e.name}`;
      if (e.isDirectory() && depth < 4) walk(r, depth + 1); else add(r);
    }
  };
  const look = (rel: string, re: RegExp) => {
    let ents: fs.Dirent[];
    const at = rel ? path.join(project, rel) : project;
    // A folder that is a link, or can't be listed, hides what mise might load from it: counted as found (failing closed).
    if (rel && isLink(at)) { add(`${rel} (a link)`); return; }
    try { ents = fs.readdirSync(at, { withFileTypes: true }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') add(rel ? `${rel} (can't be listed)` : '(the project folder can\'t be listed)'); return; }
    for (const e of ents) {
      if (!re.test(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r, 1); else add(r);
    }
  };
  look('', LOOKS_TOP);
  look('.config', LOOKS_CONFIG);
  return out;
}

/**
 * Claude Code passes a project's `.claude/settings.json` (and `settings.local.json`) `env` to every command a session runs, so a
 * MISE_* variable there (MISE_PARANOID=0, MISE_DATA_DIR, MISE_CONFIG_DIR, MISE_TRUSTED_CONFIG_PATHS ...) changes what mise does
 * in the project. Any one, or a settings file that can't be read as JSON, makes the project not plain.
 */
export function miseEnvInSettings(project: string): string[] {
  const out: string[] = [];
  for (const name of ['.claude/settings.json', '.claude/settings.local.json']) {
    const e = readTreeFile(project, name);
    if (!e) { if (isLink(path.join(project, name))) out.push(`${name} is a link`); continue; }
    if (!('text' in e)) { out.push(`${name} can't be read`); continue; }
    let j: unknown;
    try { j = JSON.parse(e.text); } catch { out.push(`${name} can't be read as JSON`); continue; }
    const env = j && typeof j === 'object' ? (j as { env?: unknown }).env : undefined;
    if (env && typeof env === 'object') for (const k of Object.keys(env)) if (/^mise_/i.test(k)) out.push(`${name} sets ${k.slice(0, 60)} for every command`);
  }
  return out;
}

/**
 * Version files of other tools that mise reads only when told to (`idiomatic_version_file_enable_tools`, a global setting a
 * project can't set): CodeWorks doesn't check them, and says so when one is there.
 */
export const IDIOMATIC = ['.nvmrc', '.node-version', '.python-version', '.python-versions', '.ruby-version', '.go-version', '.java-version', '.sdkmanrc', '.bun-version', '.deno-version', 'rust-toolchain.toml', 'rust-toolchain'] as const;
export function idiomaticFiles(project: string): string[] {
  return IDIOMATIC.filter((n) => { try { fs.lstatSync(path.join(project, n)); return true; } catch { return false; } });
}

export interface ProjectFile { name: string; state: 'ok' | 'unreadable'; why?: string; read?: ToolchainRead }
export interface ProjectToolchain {
  /** Every toolchain file found, lowest precedence first. */
  files: ProjectFile[];
  /** The tools they name together: a name in a later file replaces the same name in an earlier one. */
  tools: ToolWanted[];
  lockfile: boolean | null;
  unreadable: string[];
  /** Other files mise may load that CodeWorks doesn't read (otherMiseFiles): any one makes the project not plain. */
  others: string[];
  /** Other tools' version files mise reads only when told to (idiomaticFiles): not checked, and said so. */
  idiomatic: string[];
  /** Why it is not plain (each file's reasons, then the other files), at most a few. */
  why: string[];
  /** Every file was read and holds only what toml.ts's allowlist accepts, and there is no other mise file; false when there is none. */
  plain: boolean;
}

const WHY: Record<string, string> = { link: 'it is a link', 'too-large': 'it is too large', binary: 'it is not text', unreadable: 'no access' };

export function readProjectToolchain(project: string): ProjectToolchain {
  const files: ProjectFile[] = [];
  const merged = new Map<string, string[]>();
  let lockfile: boolean | null = null;
  const unreadable: string[] = [];
  let plain = true;
  const why: string[] = [];
  for (const name of FILES) {
    const e = readTreeFile(project, name);
    if (!e) {
      // Not a plain file: something else there by that name (a folder, a FIFO) is one CodeWorks can't read.
      try { fs.lstatSync(path.join(project, name)); files.push({ name, state: 'unreadable', why: 'it is not a plain file' }); plain = false; } catch { /* not there */ }
      continue;
    }
    if ('skipped' in e) { files.push({ name, state: 'unreadable', why: WHY[e.skipped] ?? 'no access' }); plain = false; continue; }
    const read = name === '.tool-versions' ? readToolVersions(e.text) : readMiseToml(e.text);
    files.push({ name, state: 'ok', read });
    for (const t of read.tools) merged.set(t.name, t.versions);
    if (read.lockfile !== null) lockfile = read.lockfile;
    unreadable.push(...read.unreadable.map((u) => (files.length > 1 ? `${name} ${u}` : u)));
    if (!read.plain) plain = false;
    for (const w of read.why) if (why.length < 5) why.push(`${name}: ${w}`);
  }
  // The lock file says where mise downloads from: checked too, when there is one (a link or a non-file is not plain).
  const lock = readTreeFile(project, LOCK);
  if (lock && 'text' in lock) { const l = readMiseLock(lock.text); if (!l.plain) { plain = false; for (const w of l.why) if (why.length < 5) why.push(w); } }
  else if (lock || fs.existsSync(path.join(project, LOCK)) || isLink(path.join(project, LOCK))) { plain = false; if (why.length < 5) why.push('mise.lock is not a plain text file'); }
  const others = otherMiseFiles(project);
  if (others.length) { plain = false; if (why.length < 5) why.push(`mise may also load ${others.slice(0, 3).join(', ')}${others.length > 3 ? ' and more' : ''}, which CodeWorks doesn't read`); }
  for (const w of miseEnvInSettings(project)) { plain = false; if (why.length < 5) why.push(w); }
  return { files, tools: [...merged].map(([name, versions]) => ({ name, versions })), lockfile, unreadable, others, idiomatic: idiomaticFiles(project), why, plain: plain && files.length > 0 };
}
