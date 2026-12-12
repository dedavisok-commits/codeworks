import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { readFileInside } from '../../lib/safeFs.js';
import { ECOSYSTEM_WORDS, refKey, refText, type PackageRef } from './names.js';
import { httpFetcher, lookup, type Fetcher, type Lookup } from './lookup.js';

/**
 * The New-package check's settings and its verdict on a list of packages. Three triggers ask the person: a name
 * the registry doesn't have, a package first published less than `minAgeDays` ago, and a known advisory for the version
 * looked at. A package from outside the registry (git, a web address) can't be checked and asks too. A lookup that fails
 * says "could not check", never "fine": it asks or lets go as the owner set (`whenUnchecked`). What the person approved
 * for a project before stops that trigger asking there; the name is still looked up every time.
 */

export interface PackageSettings {
  /** A package first published fewer days ago than this asks. */
  minAgeDays: number;
  /** What a package that could not be checked does: 'let-go' (with a line saying so) or 'ask'. */
  whenUnchecked: 'let-go' | 'ask';
  /** Look nothing up (a server without outside access): every package is "not checked", and whenUnchecked decides. */
  offline: boolean;
  /** How long a held command waits for the person. */
  waitMinutes: number;
}

export const DEFAULT_SETTINGS: PackageSettings = { minAgeDays: 7, whenUnchecked: 'let-go', offline: false, waitMinutes: 20 };

export function parseSettings(input: unknown): PackageSettings {
  if (input === undefined || input === null) return { ...DEFAULT_SETTINGS };
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('New-package check: the settings must be an object.');
  const o = input as Record<string, unknown>;
  const out = { ...DEFAULT_SETTINGS };
  for (const [k, v] of Object.entries(o)) {
    if (k === 'minAgeDays') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 365) throw new Error('New-package check: the age must be a whole number of days from 0 to 365.');
      out.minAgeDays = v;
    } else if (k === 'whenUnchecked') {
      if (v !== 'let-go' && v !== 'ask') throw new Error('New-package check: a package that could not be checked either lets go or asks.');
      out.whenUnchecked = v;
    } else if (k === 'offline') {
      if (typeof v !== 'boolean') throw new Error('New-package check: offline is on (true) or off (false).');
      out.offline = v;
    } else if (k === 'waitMinutes') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 120) throw new Error('New-package check: the wait must be a whole number of minutes from 1 to 120.');
      out.waitMinutes = v;
    } else throw new Error(`New-package check has no setting called "${k}".`);
  }
  return out;
}

/** One package's finding: whether it asks, and the line that says why (or what was found). */
/**
 * One package's finding: whether it asks, the line that says why (or what was found), and what approving it remembers for
 * the project (`approves`): only the exact trigger that asked, never the name outright.
 */
export interface Finding { ref: PackageRef; asks: boolean; line: string; lookup?: Lookup; approves: string[] }

const DAY = 86_400_000;

/**
 * What approving remembers, per project (Approved packages): 'missing:<eco>:<name>' (approved while the registry had no such
 * name: it is still looked up every time, and asks again the moment the name exists), 'found:<eco>:<name>' (approved once it
 * did exist), 'new:<eco>:<name>' (its young age accepted), 'adv:<eco>:<name>@<version>' (that version's advisories accepted).
 * A package that couldn't be checked, or that comes from outside the registry, is never remembered.
 */
export const approvalKeys = { missing: (k: string) => `missing:${k}`, found: (k: string) => `found:${k}`, young: (k: string) => `new:${k}`, advised: (k: string, v: string) => `adv:${k}@${v}` };

/** What was found about one package, in words, given what the person approved for this project before. */
export function findingOf(ref: PackageRef, l: Lookup | null, s: PackageSettings, approved: ReadonlySet<string> = new Set(), now = Date.now(), why?: string): Finding {
  const who = refText(ref);
  const key = refKey(ref);
  const unchecked = (text: string, lookup?: Lookup): Finding => ({ ref, asks: s.whenUnchecked === 'ask', lookup, line: `${who}: ${text}`, approves: [] });
  if (ref.outside) return { ref, asks: true, line: `${who}: comes from outside the ${ECOSYSTEM_WORDS[ref.ecosystem]} registry (a git or web address), so it can't be checked there.`, approves: [] };
  if (why) return unchecked(`could not check (${why}).`);
  if (!l) return unchecked('not checked (the New-package check is set to look nothing up).');
  if (l.state === 'error') return unchecked(`could not check (${l.why}).`, l);
  const wasMissing = approved.has(approvalKeys.missing(key)) && !approved.has(approvalKeys.found(key));
  if (l.state === 'missing') {
    if (wasMissing) return { ref, asks: false, lookup: l, line: `${who}: still not in the registry; you approved it for this project while it wasn't.`, approves: [] };
    return { ref, asks: true, lookup: l, line: `${who}: NOT FOUND: ${l.why}. A made-up or misspelled name, or one someone may register to catch this mistake (or a private package: see Help).`, approves: [approvalKeys.missing(key)] };
  }
  const age = l.createdAt === null ? null : Math.floor((now - l.createdAt) / DAY);
  const parts: string[] = [];
  const approves: string[] = [];
  let asks = false;
  if (wasMissing) { asks = true; approves.push(approvalKeys.found(key)); parts.push('was NOT FOUND when you approved it, and now it exists: someone may have registered the name since'); }
  if (age === null) parts.push('exists, age not known');
  else {
    parts.push(`exists, first published ${age} ${age === 1 ? 'day' : 'days'} ago`);
    if (age < s.minAgeDays && !approved.has(approvalKeys.young(key))) { asks = true; approves.push(approvalKeys.young(key)); parts[parts.length - 1] = `exists but is NEW: first published ${age} ${age === 1 ? 'day' : 'days'} ago (under ${s.minAgeDays})`; }
  }
  if (l.advisories.length) {
    const ok = !!l.version && approved.has(approvalKeys.advised(key, l.version));
    if (!ok) { asks = true; if (l.version) approves.push(approvalKeys.advised(key, l.version)); }
    parts.push(`${l.advisories.length} known ${l.advisories.length === 1 ? 'advisory' : 'advisories'} for ${l.version ?? 'it'} (${l.advisories.join(', ')})${ok ? ', which you approved for this project' : ''}`);
  // Packagist's advisories are never matched to a version (its note says what it lists), so only npm and PyPI say "none for X".
  } else if (l.version && ref.ecosystem !== 'packagist') parts.push(`no known advisories for ${l.version}`);
  return { ref, asks, lookup: l, line: `${who}: ${[...parts, ...l.notes].join('; ')}.`, approves: asks ? approves : [] };
}

/** One kv record of every project's approved packages: { [project folder]: ['npm:left-pad', ...] }. */
export const ACCEPTED_KEY = 'package-check:accepted';
const ACCEPTED_MAX = 500;
const allAccepted = (ctx: Ctx): Record<string, string[]> => {
  const v = ctx.kv.get<unknown>(ACCEPTED_KEY, {});
  const out: Record<string, string[]> = Object.create(null);
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, list] of Object.entries(v)) if (Array.isArray(list)) out[k] = list.filter((x): x is string => typeof x === 'string');
  return out;
};

/** The packages the person approved for a project (kept in CodeWorks' own store: nothing in the project folder counts). */
export function acceptedOf(ctx: Ctx, projectPath: string): Set<string> {
  if (!projectPath) return new Set();
  const all = allAccepted(ctx);
  return new Set(Object.hasOwn(all, projectPath) ? all[projectPath] : []);
}

/** Remember what the person approved for a project (the findings' `approves` keys). */
export function accept(ctx: Ctx, projectPath: string, keys: string[]): void {
  if (!projectPath || !keys.length) return;
  const all = allAccepted(ctx);
  const now = [...(Object.hasOwn(all, projectPath) ? all[projectPath] : []), ...keys];
  all[projectPath] = [...new Set(now)].slice(-ACCEPTED_MAX);
  ctx.kv.set(ACCEPTED_KEY, all);
}

/** Forget the packages approved for one project, or for every project (null). Returns how many approvals were forgotten. */
export function forgetAccepted(ctx: Ctx, projectPath: string | null): number {
  const all = allAccepted(ctx);
  if (projectPath === null) { const n = Object.values(all).reduce((a, l) => a + l.length, 0); ctx.kv.set(ACCEPTED_KEY, {}); return n; }
  const n = Object.hasOwn(all, projectPath) ? all[projectPath].length : 0;
  delete all[projectPath];
  ctx.kv.set(ACCEPTED_KEY, all);
  return n;
}

/** How many approvals are kept in all (Settings shows it): one package can hold several (its age, an advisory per version). */
export const acceptedCount = (ctx: Ctx): number => Object.values(allAccepted(ctx)).reduce((a, l) => a + l.length, 0);

/** Is a registry address exactly the public npm registry (https, host registry.npmjs.org, no user, port or other path)? */
export function isPublicNpmRegistry(value: string): boolean {
  const v = value.trim().replace(/^(["'])(.*)\1$/, '$2');
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  return u.protocol === 'https:' && u.hostname === 'registry.npmjs.org' && !u.port && !u.username && !u.password && (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash;
}

/**
 * What one .npmrc's text sends elsewhere: scopes ('@acme') and '*' (the default registry, or a line this reader can't place).
 * Each line is split at its first =, the key trimmed, one pair of quotes taken off and lower-cased. A key ending in "registry",
 * or holding ${, whose value isn't exactly https://registry.npmjs.org/ (the host parsed) sends its scope, or everything,
 * elsewhere. A key that loads another config file (userconfig, globalconfig) sends everything elsewhere.
 */
export function npmrcScopes(text: string, out: Set<string> = new Set()): Set<string> {
  // npm's ini reader splits at any run of \r and \n (a lone \r ends a line too).
  for (const raw of text.split(/[\r\n]+/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().replace(/^(["'])(.*)\1$/, '$2').trim().toLowerCase();
    const value = line.slice(eq + 1);
    if (key === 'userconfig' || key === 'globalconfig') { out.add('*'); continue; }
    if (!key.endsWith('registry') && !key.includes('${')) continue;
    if (isPublicNpmRegistry(value)) continue;
    const scoped = /^(@[a-z0-9~][a-z0-9._~-]{0,100}):registry$/.exec(key);
    out.add(scoped ? scoped[1] : '*');
  }
  return out;
}

/** Read one .npmrc in a folder: null when there is none, '*' (fail closed) when it is there but can't be read in full. */
function readNpmrc(dir: string, out: Set<string>): void {
  let there = false;
  try { fs.lstatSync(path.join(dir, '.npmrc')); there = true; } catch { /* none */ }
  if (!there) return;
  const buf = readFileInside(dir, '.npmrc', 64 * 1024);
  if (!buf) { out.add('*'); return; } // there, but a link, too big or unreadable
  npmrcScopes(buf.toString('utf8'), out);
}

/** The home folder whose .npmrc npm reads for this server's sessions (tests point it elsewhere). */
let npmrcHome: string | null = os.homedir();
export function setNpmrcHomeForTests(dir: string | null): void { npmrcHome = dir; }

/**
 * The npm scopes the project's own .npmrc, or the user's ~/.npmrc, sends to another registry ('*' when one moves the default
 * registry itself, or is there but can't be read in full).
 */
export function privateScopes(projectPath: string): Set<string> {
  const out = new Set<string>();
  if (!projectPath) return out;
  readNpmrc(projectPath, out);
  if (npmrcHome) readNpmrc(npmrcHome, out);
  return out;
}

/** Check each package (one at a time, so a registry sees few requests at once). Stops looking up when `signal` aborts. Never throws. */
export async function checkAll(ctx: Ctx, refs: PackageRef[], s: PackageSettings, projectPath: string, get: Fetcher = httpFetcher, now = Date.now(), signal?: AbortSignal): Promise<Finding[]> {
  const approved = acceptedOf(ctx, projectPath);
  const scopes = refs.some((r) => r.ecosystem === 'npm') ? privateScopes(projectPath) : new Set<string>();
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = `${refKey(ref)}@${ref.version ?? ''}:${ref.outside ? 'o' : ''}${ref.custom ? 'c' : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const scope = ref.name.startsWith('@') ? ref.name.slice(0, ref.name.indexOf('/')) : '';
    // Another index (named by the command or the project's .npmrc) can't be checked publicly: it always asks, whatever
    // whenUnchecked says, and is never remembered.
    const other = ref.outside ? undefined : ref.custom ? 'the command or its dependency list names its own package index, so the public registry would not answer for it'
      : ref.ecosystem === 'npm' && (scopes.has('*') || (scope && scopes.has(scope))) ? "this project's .npmrc sends it to another registry, so the public one would not answer for it" : undefined;
    if (other) { out.push({ ref, asks: true, line: `${refText(ref)}: not checked: ${other}.`, approves: [] }); continue; }
    const why = signal?.aborted ? 'not checked in time (too many to look up at once)' : undefined;
    const l = ref.outside || s.offline || why ? null : await lookup(ctx, ref, get, now, signal);
    out.push(findingOf(ref, l, s, approved, now, why));
  }
  return out;
}
