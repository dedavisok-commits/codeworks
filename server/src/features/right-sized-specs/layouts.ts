import fs from 'node:fs';
import path from 'node:path';
import { FolderProbe, lockedSentence } from '../../lib/folderSafety.js';
import { redact } from '../../services/stepDetail.js';
import { SIZE_SECTIONS, type SpecSize } from './sizes.js';

/**
 * Spec Kit and Kiro layouts. A finished CodeWorks spec (docs/specs/<name>.md, one file) is split by its known
 * headings into the several files the two tools use, and a spec folder from either tool is read back as the start of an
 * interview. The CodeWorks spec stays the one source; an export is made once, on request, and is never kept in sync.
 *
 * Where each layout comes from (read 2026-11-01, the write-up in Future ideas; these are outside our control and
 * may change, so the export is a starting point):
 * - GitHub Spec Kit (github/spec-kit, MIT): the repository's scripts/bash/create-new-feature.sh makes
 *   `specs/NNN-name/spec.md` at the project root; the methodology adds `plan.md`, `tasks.md` and more beside it; the
 *   principles live at `.specify/memory/constitution.md`. We write spec.md and tasks.md, and the constitution when there
 *   is none.
 * - Kiro: three files per spec, `requirements.md`, `design.md` and `tasks.md`. Its docs do not name the folder; secondary
 *   sources say `.kiro/specs/<feature-name>/`. NOT confirmed against a real Kiro: change KIRO_DIR here if it is wrong.
 */

export const LAYOUTS = ['speckit', 'kiro'] as const;
export type SpecLayout = (typeof LAYOUTS)[number];
export const LAYOUT_LABEL: Readonly<Record<SpecLayout, string>> = { speckit: 'GitHub Spec Kit', kiro: 'Kiro' };

const SPECKIT_DIR = 'specs';
const KIRO_DIR = path.join('.kiro', 'specs');
const CONSTITUTION = path.join('.specify', 'memory', 'constitution.md');

export interface ParsedSpec {
  title: string;
  /** The text between the title and the first section (status line removed): the summary paragraph. */
  summary: string;
  /** Section heading (as typed) → body. */
  sections: Array<{ heading: string; body: string }>;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const EMPTY = /^\s*(not asked yet\.?|none\.?|n\/a\.?)?\s*$/i;

/** Splits a CodeWorks spec at its `##` (or `###`) headings. The status line is dropped from the summary. */
export function parseSpec(text: string): ParsedSpec {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let title = '';
  const head: string[] = [];
  const sections: ParsedSpec['sections'] = [];
  let cur: { heading: string; body: string[] } | null = null;
  let inFence = false;
  for (const line of lines) {
    if (/^```/.test(line)) inFence = !inFence;
    const h = !inFence ? /^(#{1,3})\s+(.*?)\s*#*\s*$/.exec(line) : null;
    if (h && h[1].length === 1 && !title && !cur) { title = h[2]; continue; }
    if (h && h[1].length >= 2) { if (cur) sections.push({ heading: cur.heading, body: cur.body.join('\n').trim() }); cur = { heading: h[2], body: [] }; continue; }
    if (cur) cur.body.push(line); else head.push(line);
  }
  if (cur) sections.push({ heading: cur.heading, body: cur.body.join('\n').trim() });
  const summary = head.filter((l) => !/^\s*\**Status:?\**:?\s*(draft|finished)\b/i.test(l)).join('\n').trim();
  return { title: title || 'Untitled', summary, sections };
}

/** The body of the section with this heading (matched ignoring case and punctuation), or null when absent or "Not asked yet.". */
export function sectionBody(spec: ParsedSpec, heading: string): string | null {
  const s = spec.sections.find((x) => norm(x.heading) === norm(heading));
  return s && !EMPTY.test(s.body) ? s.body : null;
}

/** The headings this size's spec should have that the file lacks (or leaves "Not asked yet."), in order. */
export function missingSections(spec: ParsedSpec, size: SpecSize): string[] {
  return SIZE_SECTIONS[size].filter((h) => sectionBody(spec, h) === null);
}

/** "docs/specs/parts-screen.md" → "parts-screen"; a title otherwise. A safe single folder name. */
export function slugOf(name: string): string {
  const s = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return s || 'spec';
}

/** Checklist lines out of a section: its "- [ ]" or bullet items, else its non-empty lines. */
function items(body: string | null): string[] {
  if (!body) return [];
  const out: string[] = [];
  for (const raw of body.split('\n')) {
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*\S)\s*$/.exec(raw);
    if (m) out.push(m[1]);
  }
  if (out.length) return out;
  return body.split('\n').map((l) => l.trim()).filter(Boolean);
}

const part = (heading: string, body: string | null) => (body ? `## ${heading}\n\n${body}\n` : '');
const note = (kind: string, from: string, today: string) =>
  `<!-- Made by CodeWorks on ${today} from ${from} for ${kind}. A starting point: check it before you rely on it. -->`;

export interface ExportFile { path: string; text: string }
export interface ExportPlan {
  layout: SpecLayout;
  /** The new folder (relative to the project). */
  dir: string;
  files: ExportFile[];
  /** Spec headings this size should have that the spec lacks or left unanswered. */
  missing: string[];
  /** Plain-words things the person should know (a file left alone, a section folded into another). */
  notes: string[];
}

export interface PlanInput { spec: ParsedSpec; size: SpecSize; from: string; today: string; exists: (rel: string) => boolean; listDir: (rel: string) => string[] }

/** The next free `specs/NNN-name` folder: NNN is one more than the highest number there. */
function nextSpecKitDir(name: string, input: PlanInput): string {
  let max = 0;
  for (const n of input.listDir(SPECKIT_DIR)) { const m = /^(\d{3,})-/.exec(n); if (m) max = Math.max(max, Number(m[1])); }
  for (let k = max + 1; k < max + 1000; k++) {
    const rel = path.join(SPECKIT_DIR, `${String(k).padStart(3, '0')}-${name}`);
    if (!input.exists(rel)) return rel;
  }
  return path.join(SPECKIT_DIR, `${Date.now().toString(36)}-${name}`);
}

/** The first free folder `<base>/<name>`, `<name>-2`, ... (an existing folder is never written into). */
function freeDir(base: string, name: string, input: PlanInput): string {
  for (let n = 1; n < 100; n++) {
    const rel = path.join(base, n > 1 ? `${name}-${n}` : name);
    if (!input.exists(rel)) return rel;
  }
  return path.join(base, `${name}-${Date.now().toString(36)}`);
}

export function planSpecKit(input: PlanInput): ExportPlan {
  const { spec, size, today, from } = input;
  const B = (h: string) => sectionBody(spec, h);
  const dir = nextSpecKitDir(slugOf(path.basename(from, '.md') || spec.title), input);
  const notes: string[] = [];
  const specMd = [
    `# Feature Specification: ${spec.title}`, '', note('GitHub Spec Kit', from, today), '', '**Status**: Draft', '',
    spec.summary ? `## Summary\n\n${spec.summary}\n` : '',
    part('User Scenarios & Testing', [B('Users') && `### Users\n\n${B('Users')}`, B('Screens') && `### Screens\n\n${B('Screens')}`].filter(Boolean).join('\n\n') || null),
    part('Requirements', [B('Rules and edge cases') && `### Rules and edge cases\n\n${B('Rules and edge cases')}`, B('Data') && `### Data\n\n${B('Data')}`, B('Requirements') && `### Checkable requirements\n\n${B('Requirements')}`].filter(Boolean).join('\n\n') || null),
    part('Success Criteria', B('Done when')),
    part('Notes', [B('Look') && `### Look\n\n${B('Look')}`, B('Decided by Claude') && `### Decided by Claude\n\n${B('Decided by Claude')}`, B('Open questions') && `### Open questions\n\n${B('Open questions')}`].filter(Boolean).join('\n\n') || null),
  ].filter(Boolean).join('\n');
  const tasks = items(B('Checklist') ?? B('Done when'));
  const tasksMd = [`# Tasks: ${spec.title}`, '', note('GitHub Spec Kit', from, today), '', ...(tasks.length ? tasks.map((t, i) => `- [ ] T${String(i + 1).padStart(3, '0')} ${t}`) : ['- [ ] T001 (the spec has no checklist or "Done when" lines: add the tasks here)']), ''].join('\n');
  const files: ExportFile[] = [{ path: path.join(dir, 'spec.md'), text: specMd }, { path: path.join(dir, 'tasks.md'), text: tasksMd }];
  const principles = B('Principles');
  if (principles) {
    if (input.exists(CONSTITUTION)) notes.push(`${CONSTITUTION} already exists, so the project principles were not written; they are in ${path.join(dir, 'spec.md')} only if you copy them.`);
    else files.push({ path: CONSTITUTION, text: `# Project principles\n\n${note('GitHub Spec Kit', from, today)}\n\n${principles}\n` });
  }
  return { layout: 'speckit', dir, files, missing: missingSections(spec, size), notes };
}

export function planKiro(input: PlanInput): ExportPlan {
  const { spec, size, today, from } = input;
  const B = (h: string) => sectionBody(spec, h);
  const dir = freeDir(KIRO_DIR, slugOf(path.basename(from, '.md') || spec.title), input);
  const criteria = [...items(B('Rules and edge cases')), ...items(B('Requirements')), ...items(B('Done when'))];
  const requirements = [
    `# Requirements Document: ${spec.title}`, '', note('Kiro', from, today), '',
    spec.summary ? `## Introduction\n\n${spec.summary}\n` : '',
    part('Who it is for', B('Users')),
    part('Acceptance criteria', criteria.length ? criteria.map((c, i) => `${i + 1}. ${c}`).join('\n') : null),
  ].filter(Boolean).join('\n');
  const design = [
    `# Design Document: ${spec.title}`, '', note('Kiro', from, today), '',
    part('Principles', B('Principles')), part('Screens', B('Screens')), part('Data', B('Data')), part('Look', B('Look')),
    part('Decided by Claude', B('Decided by Claude')), part('Open questions', B('Open questions')),
  ].filter(Boolean).join('\n');
  const tasks = items(B('Checklist') ?? B('Done when'));
  const tasksMd = [`# Implementation Plan: ${spec.title}`, '', note('Kiro', from, today), '', ...(tasks.length ? tasks.map((t) => `- [ ] ${t}`) : ['- [ ] (the spec has no checklist or "Done when" lines: add the tasks here)']), ''].join('\n');
  const files: ExportFile[] = [
    { path: path.join(dir, 'requirements.md'), text: requirements }, { path: path.join(dir, 'design.md'), text: design }, { path: path.join(dir, 'tasks.md'), text: tasksMd },
  ];
  return { layout: 'kiro', dir, files, missing: missingSections(spec, size), notes: [] };
}

const refused = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/** Does this project-relative path exist, counting a link (even a dangling one) as existing? Never follows a link. */
export function existsNoFollow(root: string, rel: string): boolean {
  try { fs.lstatSync(path.join(root, rel)); return true; } catch { return false; }
}

/** The names in a project-relative folder; none when it is missing, not a folder, or a link (a link is never listed through). */
export function listNoFollow(root: string, rel: string): string[] {
  try {
    const abs = path.join(root, rel);
    if (!fs.lstatSync(abs).isDirectory()) return [];
    return fs.readdirSync(abs);
  } catch { return []; }
}

/** The next name to try when a folder was made by someone else a moment ago: 004-x → 005-x, parts → parts-2, parts-2 → parts-3. */
function nextName(name: string): string {
  const num = /^(\d{3,})-(.*)$/.exec(name);
  if (num) return `${String(Number(num[1]) + 1).padStart(num[1].length, '0')}-${num[2]}`;
  const suf = /^(.*)-(\d+)$/.exec(name);
  return suf ? `${suf[1]}-${Number(suf[2]) + 1}` : `${name}-2`;
}

/**
 * Writes a plan into the project. Link-safe and all-or-nothing as far as checks go:
 * 1. Before anything is made, every file's folders are looked at with lstat (a link, or a file where a folder should be,
 *    refuses the whole export) and its intended folder is checked against the folder locks.
 * 2. Then the missing folders are made one at a time; the export's own folder is made on its own with mkdir, and when
 *    someone made it a moment ago the next name is used.
 * 3. Each file is opened exclusively without following links (a file that is already there is left alone), and the real path
 *    of the opened file must be inside the project and not locked.
 * `root` is the project's real path. Returns the plan's folder and the paths written (the folder can differ from plan.dir).
 */
export function writePlan(root: string, plan: ExportPlan, probe = new FolderProbe()): { dir: string; written: string[] } {
  const realRoot = fs.realpathSync(root);
  const inside = (p: string) => p === realRoot || p.startsWith(realRoot + path.sep);
  const partsOf = (rel: string) => rel.split(path.sep);
  for (const f of plan.files) {
    const parts = partsOf(f.path);
    if (path.isAbsolute(f.path) || parts.some((p) => !p || p === '..' || p === '.')) throw refused(`Not a path inside the project: ${f.path}`);
  }
  /** Checks one folder (project-relative) is reachable without a link; returns nothing. Missing parts are fine: they will be made. */
  const checkFolder = (rel: string) => {
    let cur = realRoot;
    for (const part of partsOf(rel)) {
      cur = path.join(cur, part);
      let st: fs.Stats;
      try { st = fs.lstatSync(cur); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') break; throw e; }
      if (st.isSymbolicLink()) throw refused(`${path.relative(realRoot, cur)} is a link, so nothing was written.`);
      if (!st.isDirectory()) throw refused(`${path.relative(realRoot, cur)} is a file, not a folder, so nothing was written.`);
    }
    const locked = probe.lockedWhy(path.join(realRoot, rel));
    if (locked) throw refused(lockedSentence(locked), 403);
  };
  for (const f of plan.files) checkFolder(path.dirname(f.path));
  checkFolder(plan.dir);

  /** Makes the folders on the way, one at a time and never through a link (a link seen now refuses; nothing is followed). */
  const makeFolders = (rel: string) => {
    let cur = realRoot;
    for (const part of partsOf(rel)) {
      cur = path.join(cur, part);
      let st: fs.Stats | null = null;
      try { st = fs.lstatSync(cur); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      if (st?.isSymbolicLink() || (st && !st.isDirectory())) throw refused(`${path.relative(realRoot, cur)} is not a plain folder, so the export stopped.`);
      if (!st) fs.mkdirSync(cur);
    }
  };
  // The export's own folder: its parent first, then the folder itself, exclusively.
  let dir = plan.dir;
  makeFolders(path.dirname(dir));
  for (let tries = 0; ; tries++) {
    try { fs.mkdirSync(path.join(realRoot, dir)); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || tries > 50) throw e;
      dir = path.join(path.dirname(dir), nextName(path.basename(dir)));
    }
  }
  const moved = (rel: string) => (dir === plan.dir ? rel : rel.startsWith(plan.dir + path.sep) ? path.join(dir, rel.slice(plan.dir.length + 1)) : rel);
  const written: string[] = [];
  for (const f of plan.files) {
    const rel = moved(f.path);
    makeFolders(path.dirname(rel));
    let fd: number;
    try { fd = fs.openSync(path.join(realRoot, rel), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    try {
      const real = fs.realpathSync(`/proc/self/fd/${fd}`);
      if (!inside(real) || probe.lockedWhy(real) || probe.skippedWhy(real)) { fs.closeSync(fd); fd = -1; fs.unlinkSync(path.join(realRoot, rel)); throw refused('That file landed outside the project, so it was removed.'); }
      fs.writeFileSync(fd, f.text);
      written.push(rel);
    } finally { if (fd >= 0) fs.closeSync(fd); }
  }
  return { dir, written };
}

/* ------------------------------------------------- reading a folder ------------------------------------------------- */

const READ_ORDER = ['constitution.md', 'spec.md', 'requirements.md', 'bugfix.md', 'design.md', 'plan.md', 'research.md', 'data-model.md', 'quickstart.md', 'tasks.md'];
const MAX_FILE_BYTES = 200 * 1024;
const MAX_FILES = 12;

/**
 * The text of one regular file, opened without following a link (and without blocking on a pipe), or null: not a regular
 * file, more than one name (a hard link: no real path tells where its other name is), too big, or whose real path (read
 * from the open file itself, so a swap after the check is caught too) is outside the project, locked or never shown.
 */
function readProjectFile(file: string, realRoot: string, max: number, probe: FolderProbe): string | null {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > max) return null;
    const real = fs.realpathSync(`/proc/self/fd/${fd}`);
    if (!real.startsWith(realRoot + path.sep) || probe.lockedWhy(real) || probe.skippedWhy(real)) return null;
    return fs.readFileSync(fd, 'utf8');
  } catch { return null; } finally { fs.closeSync(fd); }
}

export interface FolderRead { layout: SpecLayout | 'markdown'; files: string[]; text: string; truncated: boolean }

/**
 * The text of a spec folder inside the project (Spec Kit's `specs/NNN-name`, Kiro's `.kiro/specs/name`, or any folder of
 * .md files), the known files first, masked (keys, passwords, very long lines) and then cut to `max` characters: never cut
 * before masking, or a key across the cut would keep its first half (lib/redactCut.ts). `folder` is relative to `root`; a folder or file that
 * resolves outside the project (a link pointing out) is refused. Returns null when the folder is not there or holds no .md.
 * Throws a 403 error in plain words when the folder (its real path, so also where a link leads) or a file in it is one the
 * folder browser locks (logins and keys, .git, CodeWorks' and Claude Code's data...) or never shows (lib/folderSafety.ts).
 */
export function readSpecFolder(root: string, folder: string, max: number, probe = new FolderProbe()): FolderRead | null {
  let realRoot: string, dir: string;
  try {
    realRoot = fs.realpathSync(root);
    dir = fs.realpathSync(path.resolve(realRoot, folder));
  } catch { return null; }
  if (dir !== realRoot && !dir.startsWith(realRoot + path.sep)) return null;
  const why = probe.lockedWhy(dir) ?? probe.skippedWhy(dir);
  if (why) throw refused(lockedSentence(why), 403);
  try {
    if (dir === realRoot || !fs.statSync(dir).isDirectory()) return null;
    const names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /\.md$/i.test(e.name)).map((e) => e.name);
    const rank = (n: string) => { const i = READ_ORDER.indexOf(n.toLowerCase()); return i < 0 ? READ_ORDER.length : i; };
    const ordered = names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, MAX_FILES);
    const parts: string[] = [];
    const used: string[] = [];
    for (const n of ordered) {
      const text = readProjectFile(path.join(dir, n), realRoot, MAX_FILE_BYTES, probe);
      if (text === null) continue;
      parts.push(`--- ${n} ---\n${text.trim()}`);
      used.push(n);
    }
    if (!used.length) return null;
    const lower = used.map((n) => n.toLowerCase());
    const layout: FolderRead['layout'] = lower.includes('requirements.md') || lower.includes('bugfix.md') ? 'kiro' : lower.includes('spec.md') ? 'speckit' : 'markdown';
    const full = redact(parts.join('\n\n'));
    return { layout, files: used, text: full.slice(0, Math.max(0, max)), truncated: full.length > max };
  } catch { return null; }
}
