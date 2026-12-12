// The third-party notices of CodeWorks: every open-source part it ships, with its licence and copyright lines, as the
// licences of those parts ask (MIT, BSD and the rest: "the above copyright notice and this permission notice shall be
// included"). Usage, from the repo's top folder:
//   npx tsx scripts/notices.ts           write THIRD-PARTY-NOTICES.txt and the Help topic web/src/help/topics/notices.md
//   npx tsx scripts/notices.ts --check   write nothing; exit 1 when either file is out of date (a shipped part has no
//                                        notice, or a notice is for a part no longer shipped), or a part's licence is
//                                        unknown or one that needs review (GPL, AGPL, LGPL, MPL ...) and has no entry in
//                                        notices/reviewed.json. scripts/check.sh runs this.
//   (npm run notices, npm run notices:check)
//
// What counts as shipped:
//   - Every package in package-lock.json that is not dev-only: the server's runtime packages (the clean package's
//     `npm ci --omit=dev` installs them) and the interface's (built into web/dist). Optional ones (a native build for
//     another platform) count only when installed here. The bridge mod has no packages of its own.
//   - The build tools whose own code the interface build carries (BUNDLED_TOOLS: Vite's and Rolldown's small runtime
//     helpers), the package itself only.
//   - Every notices/extra/*.json: parts that don't come from npm (the Excalidraw fonts copied into web/public, and later
//     code-server and its add-ons). See EXTRA_HELP and the Extra type below for the format.
// It reads the installed packages (node_modules), so run `npm ci` (with dev packages) first.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt';
export const TOPIC_FILE = 'web/src/help/topics/notices.md';
export const EXTRA_DIR = 'notices/extra';
export const REVIEWED_FILE = 'notices/reviewed.json';
/** Standard licence texts (MIT ...), for packages that name a licence but ship no licence file. */
export const STANDARD_DIR = 'notices/licences';
/** Fonts copied into the repo from Excalidraw's package. */
export const FONTS_DIR = 'web/public/excalidraw-assets/fonts';

/** Build tools whose own code ends up inside web/dist (Vite's preload helper, Rolldown's module runtime). */
export const BUNDLED_TOOLS = ['vite', 'rolldown'] as const;

/* ------------------------------------------------------------------ licences */

/** Permissive licences: fine to ship with their notice. */
export const ALLOWED = new Set([
  'MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense',
  'Zlib', 'Python-2.0', 'OFL-1.1', 'CC-BY-3.0', 'CC-BY-4.0', 'BSL-1.0',
]);
/** Strong copyleft or not open source: never shipped without a review entry (and normally not at all). */
export const FORBIDDEN = /^(A?GPL|SSPL|BUSL|Commons-Clause|Elastic|CC-BY-NC|CC-BY-ND|UNLICENSED)/i;

export type Verdict = 'ok' | 'review' | 'forbidden';
const RANK: Record<Verdict, number> = { ok: 0, review: 1, forbidden: 2 };

/** One SPDX id's verdict: allowed, forbidden, or anything else (LGPL, MPL, EPL, an unknown name) to review. */
export function verdictOfId(id: string): Verdict {
  if (ALLOWED.has(id)) return 'ok';
  return FORBIDDEN.test(id) ? 'forbidden' : 'review';
}

/**
 * The verdict for an SPDX expression ("MIT", "(MIT OR Apache-2.0)", "MIT AND BSD-3-Clause", "GPL-2.0 WITH x"): OR takes
 * the best of its sides (we may pick), AND the worst (both apply). WITH binds to its licence (the exception never makes
 * a licence better). An empty or unreadable expression is 'forbidden' (no licence is no permission).
 */
export function verdictOf(expr: string): Verdict {
  const toks = expr.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').split(/\s+/).filter(Boolean);
  if (!toks.length || /^SEE LICEN[CS]E\b/i.test(expr.trim())) return 'forbidden'; // "SEE LICENSE IN <file>": no SPDX licence at all
  let i = 0;
  const worst = (a: Verdict, b: Verdict): Verdict => (RANK[a] >= RANK[b] ? a : b);
  const best = (a: Verdict, b: Verdict): Verdict => (RANK[a] <= RANK[b] ? a : b);
  const atom = (): Verdict => {
    const t = toks[i++];
    if (t === undefined) throw new Error('end');
    if (t === '(') { const v = or(); if (toks[i++] !== ')') throw new Error(')'); return v; }
    if (/^(AND|OR|WITH|\))$/i.test(t)) throw new Error(t);
    let v = verdictOfId(t);
    if (/^WITH$/i.test(toks[i] ?? '')) { i += 2; v = worst(v, 'ok'); }
    return v;
  };
  const and = (): Verdict => { let v = atom(); while (/^AND$/i.test(toks[i] ?? '')) { i++; v = worst(v, atom()); } return v; };
  const or = (): Verdict => { let v = and(); while (/^OR$/i.test(toks[i] ?? '')) { i++; v = best(v, and()); } return v; };
  try {
    const v = or();
    return i === toks.length ? v : 'forbidden';
  } catch { return 'forbidden'; }
}

/** A package.json's licence as one SPDX expression ('' when it names none). Old `licenses: [...]` lists are ORed. */
export function licenceOf(pj: Record<string, unknown>): string {
  const one = (l: unknown): string => (typeof l === 'string' ? l.trim() : l && typeof l === 'object' && typeof (l as { type?: unknown }).type === 'string' ? ((l as { type: string }).type).trim() : '');
  const l = one(pj.license);
  if (l) return l;
  if (Array.isArray(pj.licenses)) {
    const all = pj.licenses.map(one).filter(Boolean);
    return all.length > 1 ? `(${all.join(' OR ')})` : all[0] ?? '';
  }
  return '';
}

/* ------------------------------------------------------------------ one part */

/** `standard`: our own copy of a licence's standard text (notices/licences), not the package's words; its first line is about the package. */
export interface NoticeFile { name: string; text: string; standard?: boolean }
export interface Part {
  name: string;
  version: string;
  /** SPDX expression. */
  licence: string;
  /** Where in CodeWorks it ships: 'server', 'interface', or the extra entry's own words. */
  usedBy: string[];
  homepage: string;
  /** Copyright lines, from its licence and notice files (else from package.json's author). */
  copyright: string[];
  /** Its licence and notice files, word for word. */
  files: NoticeFile[];
  /** 'npm' for a package, 'extra' for a notices/extra entry. */
  from: 'npm' | 'extra';
}

const LICENCE_NAME = /^(licen[cs]e|copying|notice|third[-_ ]?party[-_ ]?notices|unlicense|ofl)([-_.].*)?$/i;
/** Licence texts some packages keep one folder down (noVNC: docs/LICENSE.MPL-2.0 ...). */
const LICENCE_DIRS = ['licenses', 'LICENSES', 'license', 'docs'];
/** A licence file bigger than this is a mistake (a binary, a whole book): refused, so the notices stay readable. */
const MAX_FILE = 256 * 1024;

/** Files with a licence-like name that are code, not a licence (cytoscape's license-update.mjs). */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|json|map)$/i;

/**
 * The licence and notice files at the top of a package folder (and its licence folders), sorted, word for word. One too
 * big to carry goes in `problems` rather than vanishing.
 */
export function noticeFilesIn(dir: string, problems: string[] = []): NoticeFile[] {
  const out: NoticeFile[] = [];
  const take = (rel: string) => {
    const f = path.join(dir, rel);
    let st: fs.Stats;
    try { st = fs.lstatSync(f); } catch { return; }
    if (!st.isFile()) return;
    if (st.size > MAX_FILE) { problems.push(`${f}: a licence file of ${st.size} bytes is too big to carry (the limit is ${MAX_FILE}): check it by hand`); return; }
    const text = fs.readFileSync(f, 'utf8').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
    if (text && !text.includes('\0')) out.push({ name: rel, text });
  };
  const list = (d: string) => { try { return fs.readdirSync(path.join(dir, d)).sort(); } catch { return []; } };
  for (const n of list('')) if (LICENCE_NAME.test(n) && !CODE_FILE.test(n)) take(n);
  for (const d of LICENCE_DIRS) for (const n of list(d)) if (/^licen[cs]e/i.test(n) && !CODE_FILE.test(n)) take(`${d}/${n}`);
  return out;
}

/** Template lines in licence texts that look like copyright lines but name nobody. */
const NOT_A_HOLDER = /copyright\s+(notice|holder|owner|and|license|licence|law|statement|\[yyyy\]|\{yyyy\}|<year>|\(c\) <year>|for|in|to|of the|on)\b|\[name of copyright owner\]|\{name of copyright owner\}|copyright owner/i;

/** The copyright lines in some licence texts: lines starting with Copyright, (c) or ©, template lines left out. */
export function copyrightLines(texts: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const raw of t.split('\n')) {
      const line = raw.replace(/^[\s*#/;>-]+/, '').replace(/\s+/g, ' ').trim();
      if (!/^(copyright\b|\(c\)\s|©)/i.test(line) || line.length > 200 || NOT_A_HOLDER.test(line)) continue;
      if (!out.includes(line)) out.push(line);
    }
  }
  return out;
}

/** package.json's author as a name, without an email address or web address. */
export function authorName(a: unknown): string {
  const s = typeof a === 'string' ? a : a && typeof a === 'object' && typeof (a as { name?: unknown }).name === 'string' ? (a as { name: string }).name : '';
  return s.replace(/<[^>]*>/g, '').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
}

function homepageOf(pj: Record<string, unknown>): string {
  const r = pj.repository;
  const raw = typeof pj.homepage === 'string' ? pj.homepage : typeof r === 'string' ? r : r && typeof r === 'object' && typeof (r as { url?: unknown }).url === 'string' ? (r as { url: string }).url : '';
  const u = raw.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
  if (/^github:/.test(u)) return `https://github.com/${u.slice(7)}`;
  if (/^[\w.-]+\/[\w.-]+$/.test(u)) return `https://github.com/${u}`;
  return /^https?:\/\//.test(u) ? u : '';
}

/** Words that mean a licence text is not simply the permissive licence it may also quote. */
const OTHER_TERMS = /\b(?:[AL]?GPL|GNU\b|Commons Clause|Mozilla Public|MPL|SSPL|Server Side Public|Business Source|BUSL|Elastic License|non-?commercial)/i;
/** File names that say a package carries licence terms, read or not. */
const TERMS_NAME = /gpl|licen[cs]e|copying/i;

/**
 * The licence a licence file's text is, when the package.json names none (khroma ships the MIT text but no "license"
 * field): only the licence's own body, not a mention of it, and never a text that also speaks of other terms (a GPL, a
 * Commons Clause above the MIT text); else ''.
 */
export function licenceInText(text: string): string {
  const t = text.replace(/\s+/g, ' ');
  if (OTHER_TERMS.test(t)) return '';
  if (/Permission is hereby granted, free of charge, to any person obtaining a copy of this software/i.test(t) && /THE SOFTWARE IS PROVIDED "AS IS"/i.test(t)) return 'MIT';
  if (/Permission to use, copy, modify, and\/or distribute this software for any purpose with or without fee is hereby granted/i.test(t)) return 'ISC';
  if (/Apache License,? Version 2\.0/i.test(t) && /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/i.test(t)) return 'Apache-2.0';
  return '';
}

/**
 * The standard text of a licence (notices/licences/<id>.txt), for a package that names its licence but ships no licence
 * file (Excalidraw, Radix, Fluent UI's icons ...): null when there is none for that id.
 */
export function standardText(root: string, licence: string): string | null {
  if (!/^[A-Za-z0-9.-]+$/.test(licence)) return null;
  try { return fs.readFileSync(path.join(root, STANDARD_DIR, `${licence}.txt`), 'utf8').replace(/\r\n?/g, '\n').replace(/\s+$/, ''); } catch { return null; }
}

/**
 * The licence all of a package's licence files agree on, or '' (one file nobody can name is enough: it may be a GPL).
 * With `dir`, a file at the package's top whose name speaks of terms but that wasn't read (GPL-3.0.txt, a UTF-16 COPYING)
 * counts as one nobody can name.
 */
export function licenceOfFiles(files: readonly NoticeFile[], dir?: string): string {
  if (dir) {
    const read = new Set(files.map((f) => f.name));
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { return ''; }
    if (names.some((n) => TERMS_NAME.test(n) && !CODE_FILE.test(n) && !read.has(n))) return '';
  }
  const ids = files.map((f) => licenceInText(f.text));
  return ids.length && ids.every((id) => id && id === ids[0]) ? ids[0] : '';
}

/** One installed package as a Part (`root`: the repo, for the standard licence texts). */
export function partOf(dir: string, usedBy: string[], root: string, problems: string[] = []): Part {
  const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
  const name = String(pj.name ?? path.basename(dir));
  const files = noticeFilesIn(dir, problems);
  const licence = licenceOf(pj) || licenceOfFiles(files, dir);
  let copyright = copyrightLines(files.map((f) => f.text));
  const author = authorName(pj.author);
  if (!copyright.length && author) copyright = [`Copyright (c) ${author}`];
  const homepage = homepageOf(pj);
  if (!files.length) {
    const std = standardText(root, licence);
    if (std) {
      const holder = author || `the authors of ${name}`;
      if (!copyright.length) copyright = [`Copyright (c) ${holder}`];
      files.push({ name: `${licence} licence (standard text)`, standard: true, text: `(The package has no licence file of its own: its package.json names the ${licence} licence, whose standard text follows, with ${copyright.join('; ')}.)\n\n${std}` });
    }
  }
  return { name, version: String(pj.version ?? ''), licence, usedBy, homepage, copyright, files, from: 'npm' };
}

/* ------------------------------------------------------------------ what ships */

interface LockEntry {
  version?: string; dev?: boolean; devOptional?: boolean; optional?: boolean; link?: boolean; os?: string[]; cpu?: string[]; libc?: string[];
  dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

/** What CodeWorks ships for: an x64 Linux server with glibc. A package the lock limits to anything else doesn't ship. */
export function fitsServer(e: LockEntry): boolean {
  const fits = (list: string[] | undefined, want: string) => {
    if (!list?.length) return true;
    const yes = list.filter((x) => !x.startsWith('!'));
    return !list.includes(`!${want}`) && (!yes.length || yes.includes(want));
  };
  return fits(e.os, 'linux') && fits(e.cpu, 'x64') && fits(e.libc, 'glibc');
}

/** Where Node would find `name` for the package at lock key `from` ('' is the top, 'server' a workspace). */
export function resolveIn(packages: Record<string, LockEntry>, from: string, name: string): string | null {
  let dir = from;
  for (;;) {
    const key = `${dir ? `${dir}/` : ''}node_modules/${name}`;
    if (packages[key]) return key;
    if (!dir) return null;
    const i = dir.lastIndexOf('node_modules/');
    dir = i < 0 ? '' : dir.slice(0, Math.max(0, i - 1));
  }
}

/**
 * The lock keys each workspace ships ('server', 'web'): its dependencies, and theirs, as Node resolves them, decided from
 * the lock so the list doesn't change with what happens to be installed: a package for another platform doesn't ship, an
 * optional peer ships only when something else ships it, and one that ships but isn't installed goes in `problems`.
 */
export function shippedKeys(root: string, lock: { packages: Record<string, LockEntry> }, problems: string[] = []): Map<string, Set<string>> {
  const pk = lock.packages;
  const out = new Map<string, Set<string>>();
  const walk = (ws: string, label: string) => {
    const seen = new Set<string>();
    const todo = [ws];
    while (todo.length) {
      const at = todo.pop()!;
      const e = pk[at];
      if (!e) continue;
      const deps = { ...(e.peerDependencies ?? {}), ...(e.optionalDependencies ?? {}), ...(e.dependencies ?? {}) };
      for (const name of Object.keys(deps)) {
        const key = resolveIn(pk, at, name);
        if (!key || pk[key]?.link || seen.has(key)) continue; // nowhere in the lock, a workspace (our own code), or done
        if (!fitsServer(pk[key])) continue;
        if (pk[key].dev && e.peerDependenciesMeta?.[name]?.optional) continue; // an optional peer only our dev tools use
        seen.add(key);
        todo.push(key);
      }
    }
    for (const k of seen) {
      if (!out.has(k)) out.set(k, new Set());
      out.get(k)!.add(label);
    }
  };
  walk('server', 'server');
  walk('web', 'interface');
  for (const k of [...out.keys()]) {
    if (fs.existsSync(path.join(root, k, 'package.json'))) continue;
    // An optional one that didn't install here (it can fail to build) isn't there to read; a required one means a broken install.
    if (!lock.packages[k]?.optional) problems.push(`package-lock.json: ${k} ships but isn't installed, so it has no notice: run npm ci`);
    out.delete(k);
  }
  return out;
}

/* ------------------------------------------------------------------ extras and reviews */

/** The format of a notices/extra/*.json entry (told in THIRD-PARTY-NOTICES.txt's header too). */
export interface Extra {
  name: string;
  version: string;
  licence: string;
  usedBy: string;
  homepage?: string;
  copyright: string[];
  /** Licence and notice files beside the entry (paths relative to notices/extra/), shipped word for word. */
  files: string[];
}

export function loadExtras(root: string, problems: string[]): Part[] {
  const dir = path.join(root, EXTRA_DIR);
  let names: string[];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch { return []; }
  const parts: Part[] = [];
  for (const n of names) {
    const where = `${EXTRA_DIR}/${n}`;
    let list: unknown;
    try { list = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch (e) { problems.push(`${where}: not valid JSON (${(e as Error).message})`); continue; }
    for (const x of Array.isArray(list) ? list : [list]) {
      const e = x as Partial<Extra>;
      const bad = ['name', 'version', 'licence', 'usedBy'].filter((k) => typeof (e as Record<string, unknown>)[k] !== 'string' || !(e as Record<string, string>)[k].trim());
      if (bad.length || !Array.isArray(e.copyright) || !Array.isArray(e.files) || !e.files.length) {
        problems.push(`${where}: an entry needs name, version, licence, usedBy, copyright (a list) and files (a list of at least one licence file)${e.name ? ` (${e.name})` : ''}`);
        continue;
      }
      const files: NoticeFile[] = [];
      for (const f of e.files) {
        const p = path.resolve(dir, String(f));
        if (!p.startsWith(dir + path.sep)) { problems.push(`${where}: ${e.name}: the file ${f} is outside ${EXTRA_DIR}/`); continue; }
        try { files.push({ name: path.basename(p), text: fs.readFileSync(p, 'utf8').replace(/\r\n?/g, '\n').replace(/\s+$/, '') }); }
        catch { problems.push(`${where}: ${e.name}: the file ${f} can't be read`); }
      }
      parts.push({ name: e.name!, version: e.version!, licence: e.licence!, usedBy: [e.usedBy!], homepage: e.homepage ?? '', copyright: e.copyright.map(String), files, from: 'extra' });
    }
  }
  return parts;
}

/** A licence someone looked at and accepted for one part: { "name", "licence", "reason", "by", "on" }. */
export interface Review { name: string; licence: string; reason: string; by: string; on: string }

export function loadReviews(root: string, problems: string[]): Review[] {
  const f = path.join(root, REVIEWED_FILE);
  if (!fs.existsSync(f)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(f, 'utf8')) as Review[];
    if (!Array.isArray(list)) throw new Error('not a list');
    return list.filter((r) => {
      const ok = r && typeof r.name === 'string' && typeof r.licence === 'string' && typeof r.reason === 'string' && r.reason.trim().length >= 20 && typeof r.by === 'string' && typeof r.on === 'string';
      if (!ok) problems.push(`${REVIEWED_FILE}: each entry needs name, licence, a reason (a real sentence), by and on`);
      return ok;
    });
  } catch (e) { problems.push(`${REVIEWED_FILE}: ${(e as Error).message}`); return []; }
}

/** What's wrong with the parts' licences: no licence, none file, or a licence that needs review and has none. */
export function licenceProblems(parts: readonly Part[], reviews: readonly Review[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    const id = `${p.name}@${p.version}`;
    const reviewed = reviews.find((r) => r.name === p.name && r.licence === p.licence);
    const v = p.licence ? verdictOf(p.licence) : 'forbidden';
    if (v !== 'ok' && !reviewed) {
      out.push(v === 'forbidden'
        ? `${id}: licence "${p.licence || 'none given'}" is not allowed in what CodeWorks ships (strong copyleft, not open source, or unknown): remove the part, or have it reviewed and add it to ${REVIEWED_FILE}`
        : `${id}: licence "${p.licence}" needs a review before it ships (weak copyleft or unknown): add it to ${REVIEWED_FILE} with the reason it is fine`);
    }
    if (!p.files.length && !reviewed) out.push(`${id}: no licence file in the package and no standard text for "${p.licence || 'none given'}" in ${STANDARD_DIR}/, so there is no licence text to ship: add the standard text there, or have it reviewed in ${REVIEWED_FILE}`);
  }
  for (const r of reviews) if (!parts.some((p) => p.name === r.name && p.licence === r.licence)) out.push(`${REVIEWED_FILE}: ${r.name} (${r.licence}) is no longer shipped with that licence: take its entry out`);
  return out;
}

/** The fonts copied into web/public: each folder needs an entry in notices/extra, or a new font would ship unnoticed. */
export function fontProblems(root: string, parts: readonly Part[]): string[] {
  let dirs: string[];
  try { dirs = fs.readdirSync(path.join(root, FONTS_DIR)); } catch { return []; }
  const known = parts.filter((p) => p.from === 'extra').map((p) => p.name.toLowerCase().replace(/[^a-z0-9]/g, ''));
  return dirs.filter((d) => !known.some((k) => k.startsWith(d.toLowerCase()))).map((d) => `${FONTS_DIR}/${d}: a font with no notice: add it to ${EXTRA_DIR}/`);
}

/** Plain code-unit order: the same on every machine (localeCompare follows the locale, so the files would differ). */
export const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/* ------------------------------------------------------------------ gathering */

export interface Gathered { parts: Part[]; problems: string[]; reviews: Review[] }

export function gather(root: string): Gathered {
  const problems: string[] = [];
  const lockFile = path.join(root, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { packages: Record<string, LockEntry> };
  if (!fs.existsSync(path.join(root, 'node_modules'))) throw new Error('node_modules is missing: run npm ci first (the notices are read from the installed packages)');
  const keys = shippedKeys(root, lock, problems);
  // Cross-check with npm's own flags: every shipped key is one npm marks as not dev-only, and every not-dev-only package
  // that is installed is shipped. A difference means the walk above is wrong (or the lock is out of date).
  for (const [k, e] of Object.entries(lock.packages)) {
    if (!k.includes('node_modules/') || e.link || e.dev || e.devOptional || !fitsServer(e)) continue;
    if (!keys.has(k) && fs.existsSync(path.join(root, k, 'package.json'))) problems.push(`package-lock.json: ${k} is a runtime package but no workspace reaches it: the lock may be out of date (npm install)`);
  }
  for (const k of keys.keys()) if (lock.packages[k]?.dev) problems.push(`package-lock.json: ${k} is marked dev-only but a workspace's runtime packages reach it`);
  const parts: Part[] = [];
  for (const [k, used] of keys) {
    const dir = path.join(root, k);
    try {
      const p = partOf(dir, [...used].sort(), root, problems);
      if (lock.packages[k]?.version && p.version !== lock.packages[k].version) problems.push(`${k}: ${p.version} is installed but the lock says ${lock.packages[k].version}: run npm ci, or the notices won't match what a server installs`);
      parts.push(p);
    } catch (e) { problems.push(`${k}: ${(e as Error).message}`); }
  }
  // Each tool from the one before it: Vite keeps its own Rolldown under itself.
  let from = 'web';
  for (const t of BUNDLED_TOOLS) {
    const k = resolveIn(lock.packages, from, t);
    if (!k) continue;
    from = k;
    if (keys.has(k)) continue;
    if (fs.existsSync(path.join(root, k, 'package.json'))) {
      const p = partOf(path.join(root, k), ['interface (build helpers)'], root, problems);
      if (lock.packages[k].version && p.version !== lock.packages[k].version) problems.push(`${k}: ${p.version} is installed but the lock says ${lock.packages[k].version}: run npm ci, or the notices won't match the build`);
      parts.push(p);
    } else problems.push(`package-lock.json: ${k} (its code is in the interface's build) isn't installed, so it has no notice: run npm ci with the dev packages`);
  }
  parts.push(...loadExtras(root, problems));
  problems.push(...fontProblems(root, parts));
  // One entry per name and version (a package installed twice at one version is one notice).
  const merged = new Map<string, Part>();
  for (const p of parts) {
    const id = `${p.name}@${p.version}`;
    const had = merged.get(id);
    if (had) { had.usedBy = [...new Set([...had.usedBy, ...p.usedBy])].sort(); continue; }
    merged.set(id, p);
  }
  const out = [...merged.values()].sort((a, b) => byCode(a.name, b.name) || byCode(a.version, b.version));
  const reviews = loadReviews(root, problems);
  problems.push(...licenceProblems(out, reviews));
  return { parts: out, problems, reviews };
}

/* ------------------------------------------------------------------ the files */

export const EXTRA_HELP = `Parts that don't come from npm (fonts or files copied into the repo, programs an install puts on a
server, such as code-server and its add-ons) get their notice from ${EXTRA_DIR}/<name>.json: one entry, or a list of
them, each { "name", "version", "licence" (an SPDX id such as "MIT"), "usedBy" (where CodeWorks ships it, in a few
words), "homepage", "copyright" (a list of lines), "files" (its licence and notice files, kept beside the JSON) }.
Then run npm run notices and commit both generated files. A licence that is not plainly permissive (GPL, AGPL, LGPL, MPL,
an unknown one) fails the check until someone reviews it and adds it to ${REVIEWED_FILE}.`;

const RULE = '='.repeat(100);
const LINE = '-'.repeat(100);

export function renderText(parts: readonly Part[]): string {
  const out: string[] = [
    'THIRD-PARTY NOTICES FOR CODEWORKS',
    '',
    'CodeWorks includes open-source software made by other people. Their licences allow it to be shipped on the condition',
    'that their copyright notices and licence texts go with it: they are below, one part at a time, word for word from',
    'each part\'s own licence and notice files. Where a package has no licence file, it says so and the standard text of',
    'the licence it names stands in; where it has no copyright line, its author\'s name from the package does. Each part',
    'is the work of its own authors and is shipped under its own licence, not under CodeWorks\' terms.',
    '',
    `This file is made by scripts/notices.ts from package-lock.json and the installed packages; do not edit it by hand.`,
    `Run npm run notices after changing packages; ./scripts/check.sh fails while it is out of date.`,
    '',
    ...EXTRA_HELP.split('\n'),
    '',
    `${parts.length} parts.`,
    RULE,
  ];
  const seen = new Map<string, string>();
  for (const p of parts) out.push(...renderPart(p, seen));
  return out.join('\n') + '\n';
}

/** One part's section of THIRD-PARTY-NOTICES.txt (`seen`: licence texts already written, and for which part). */
export function renderPart(p: Part, seen: Map<string, string>): string[] {
  const out = ['', `${p.name} ${p.version}`, `Licence: ${p.licence || 'none given'}`, `Shipped in: ${p.usedBy.join(', ')}`];
  if (p.homepage) out.push(`Home page: ${p.homepage}`);
  for (const c of p.copyright) out.push(c);
  for (const f of p.files) {
    out.push('', `--- ${f.name} ---`);
    const same = seen.get(f.text);
    if (same) out.push(`(The same text as for ${same}, above.)`);
    else { seen.set(f.text, `${p.name} ${p.version}`); out.push(f.text); }
  }
  out.push('', LINE);
  return out;
}

/**
 * The lines of THIRD-PARTY-NOTICES.txt that come from the installed npm packages themselves (their names, licence
 * files, copyright lines and home pages), trimmed: the full cleanliness check lets a word of its list stand on exactly
 * these lines of that file, since a package's author's name may be one of its words. Lines from
 * notices/extra and notices/licences (written by us) and the file's own header count only where an installed package has
 * the same line word for word. Throws when the packages can't be read.
 */
export function thirdPartyLines(root: string): Set<string> {
  const seen = new Map<string, string>();
  const out = new Set<string>();
  for (const p of gather(root).parts) {
    const lines = renderPart(p, seen);
    if (p.from !== 'npm') continue;
    const ours = new Set(p.files.filter((f) => f.standard).flatMap((f) => f.text.split('\n').slice(1)));
    for (const l of lines) for (const x of l.split('\n')) if (x.trim() && !ours.has(x)) out.add(x.trim());
  }
  return out;
}

/** Markdown table cell text: no pipes or line breaks. */
const cell = (s: string) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

/**
 * The Help topic's front matter and text (its stamp line kept as `stamp`, which npm run help:stamp writes). It names each
 * part, its version, licence and where it ships, but no copyright holders: Help is built into the interface's code, and
 * the holders' names live in THIRD-PARTY-NOTICES.txt alone (the cleanliness check reads that file line by line).
 */
export function renderTopic(parts: readonly Part[], stamp: string, reviews: readonly Review[] = []): string {
  const byLicence = new Map<string, number>();
  for (const p of parts) byLicence.set(p.licence || 'none given', (byLicence.get(p.licence || 'none given') ?? 0) + 1);
  const licences = [...byLicence].sort((a, b) => b[1] - a[1] || byCode(a[0], b[0]));
  const rows = parts.map((p) => `| ${cell(p.name)} | ${cell(p.version)} | ${cell(p.licence || 'none given')} | ${cell(p.usedBy.join(', '))} |`);
  const reviewed = reviews.filter((r) => parts.some((p) => p.name === r.name && p.licence === r.licence));
  return [
    '---',
    'id: notices',
    'title: Third-party notices',
    'kind: feature',
    'covers:',
    '  - scripts/notices.ts',
    '  - server/src/routes/notices.ts',
    'screenshots: v2-notices-step-list.png, v2-notices-step-link.png',
    'keywords: third-party notices, third party, notices, licence, licences, license, licenses, open source, copyright, credits, attribution, mit, apache, bsd, isc, ofl, gpl, mpl, monaco, excalidraw, fluent ui, xterm.js, fastify, react, fonts, about',
    stamp ? `stamp: ${stamp}` : 'stamp:',
    '---',
    '# Third-party notices',
    '',
    'CodeWorks is built with open-source parts made by other people: the code editor (Monaco), the drawing boards (Excalidraw) and their fonts, the buttons and menus (Fluent UI), the terminal (xterm.js), the web server (Fastify) and many smaller ones. Their licences let CodeWorks ship them as long as each one\'s copyright notice and licence text go with it. This page lists every part CodeWorks ships with its licence, and opens the full notices: every copyright line and licence text, word for word.',
    '',
    'The list is made from the packages CodeWorks is built from and checked before every update. Each part is the work of its own authors and stays under its own licence.',
    '',
    '## How to open it',
    '',
    '- Click **Help** in the menu bar, then **Third-party notices** under Features in the contents.',
    '- Or search Help for **notices**, **licence** or a part\'s name.',
    '- On a new CodeWorks server, the Welcome page has a **Third-party notices** link at its foot, which opens the full notices.',
    '',
    '## Walkthrough',
    '',
    '1. Open this page (above). The table under **What ships** has one row per part: its name, its version, its licence, and where CodeWorks uses it.',
    '   ![1: the What ships table, one row per part with its version, licence and where it is used](shot:v2-notices-step-list.png)',
    '2. To find one part, search Help for its name, or use your browser\'s Find (Ctrl+F) on this page.',
    '3. To read who holds each part\'s copyright and its licence text, open [the full notices](/third-party-notices.txt). They open in a new tab, as plain text: one section per part, with its copyright lines and its licence and notice files word for word.',
    '   ![3: the link that opens the full notices as plain text](shot:v2-notices-step-link.png)',
    '',
    '## What each part does',
    '',
    `- **Licences**: how many of the ${parts.length} parts use each licence.`,
    '- **Shipped after a review**: the parts whose licence is not plainly permissive, and why they are fine to ship.',
    '- **What ships**: every part, A to Z. **Used in** says where: *server* (the CodeWorks program on the server), *interface* (what your browser shows), or, for files that don\'t come from a package, such as fonts, the part\'s own words.',
    '- **The full notices**: the same list with every copyright line and licence text. The same file is THIRD-PARTY-NOTICES.txt in CodeWorks\' own folder on the server.',
    '',
    '## Tips and limits',
    '',
    '- A check run before every update fails when a shipped part is missing from this list or the list names a part that no longer ships, and when a part\'s licence is unknown or one that needs a closer look (GPL, AGPL, LGPL, MPL and the like). Such a part ships only after someone reviewed it and wrote down why it is fine (under **Shipped after a review**).',
    '- A part whose package has no licence file of its own gets its licence\'s standard text in the full notices, with its author named in the package as the copyright holder (or "the authors of" the part when the package names none).',
    '- These reviews are not legal advice.',
    '',
    '## Licences',
    '',
    '| Licence | Parts |',
    '| --- | --- |',
    ...licences.map(([l, n]) => `| ${cell(l)} | ${n} |`),
    '',
    '## Shipped after a review',
    '',
    ...(reviewed.length
      ? ['| Part | Licence | Why it is fine |', '| --- | --- | --- |', ...reviewed.map((r) => `| ${cell(r.name)} | ${cell(r.licence)} | ${cell(r.reason)} |`)]
      : ['None: every part has a permissive licence.']),
    '',
    '## What ships',
    '',
    '| Part | Version | Licence | Used in |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    '## Related',
    '',
    '- [Help](help:help): how Help works.',
    '',
  ].join('\n');
}

/** The stamp line of the topic as it is now ('' when there is no topic yet). */
export function currentStamp(root: string): string {
  try { return /^stamp: *(\S*)$/m.exec(fs.readFileSync(path.join(root, TOPIC_FILE), 'utf8'))?.[1] ?? ''; } catch { return ''; }
}

/** Both files' wanted text. */
export function render(root: string): { text: string; topic: string; problems: string[]; parts: Part[] } {
  const g = gather(root);
  return { text: renderText(g.parts), topic: renderTopic(g.parts, currentStamp(root), g.reviews), problems: g.problems, parts: g.parts };
}

/** --check: the problems, and a line for each generated file that is out of date. */
export function check(root: string): string[] {
  const r = render(root);
  const out = [...r.problems];
  const read = (f: string) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return null; } };
  if (read(NOTICES_FILE) !== r.text) out.push(`${NOTICES_FILE} is out of date (a shipped part has no notice, or one is for a part no longer shipped): run npm run notices and commit it`);
  if (read(TOPIC_FILE) !== r.topic) out.push(`${TOPIC_FILE} is out of date: run npm run notices and commit it`);
  return out;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  try {
    if (args.includes('--check')) {
      const problems = check(root);
      for (const p of problems) console.log(`notices: ${p}`);
      if (problems.length) { console.log(`notices: ${problems.length} problem(s)`); process.exit(1); }
      console.log(`notices: ${NOTICES_FILE} and ${TOPIC_FILE} are up to date; every licence is allowed or reviewed`);
      return;
    }
    const r = render(root);
    fs.writeFileSync(path.join(root, NOTICES_FILE), r.text);
    fs.writeFileSync(path.join(root, TOPIC_FILE), r.topic);
    console.log(`notices: wrote ${NOTICES_FILE} and ${TOPIC_FILE} (${r.parts.length} parts)`);
    for (const p of r.problems) console.log(`notices: ${p}`);
    if (r.problems.length) process.exit(1);
  } catch (e) {
    console.error(`notices: ${(e as Error).message}`);
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
