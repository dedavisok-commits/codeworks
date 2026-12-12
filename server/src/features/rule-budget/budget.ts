import fs from 'node:fs';
import path from 'node:path';
import { FolderProbe } from '../../lib/folderSafety.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { MAIN_CLAUDE_MD, memoryDirFor } from '../../services/newProject.js';

/**
 * The Rule budget: what the instruction files Claude Code loads for a project cost on every request, what falls past
 * the memory index's cut-off, lines that appear twice, and two kinds of stale line a program can check exactly. A list, not a
 * grade: nothing is scored, nothing is changed. Computed on request from files on disk; nothing is stored.
 *
 * Reading rules (the same refusals as readClaudeMd and readMemories in services/newProject.ts): every part of a path below the
 * folder a file is read from is looked at with lstat and a link is refused; the file is opened with O_NOFOLLOW and O_NONBLOCK and
 * must be a plain file; a file over MAX_FILE is not read (its size still counts). Ancestor folders are never listed: only their
 * CLAUDE.md and CLAUDE.local.md are looked at by name. Text shown to the person is masked first and cut after (redactThenCut).
 * No regex runs over a whole file: files are split into lines, each line is cut to MAX_LINE, and the checks work on that line.
 */

/** The figures Claude Code's memory docs give today (https://code.claude.com/docs/en/memory): MEMORY.md loads its first 200 lines or 25 KB, whichever comes first. Re-check when Claude Code changes. */
export const MEMORY_INDEX_MAX_LINES = 200;
export const MEMORY_INDEX_MAX_BYTES = 25 * 1024;
/** `@` imports are followed this many hops deep (the memory docs). */
export const MAX_IMPORT_HOPS = 4;
/** The estimate the whole app uses for a context figure: characters divided by four. */
export const CHARS_PER_TOKEN = 4;
export const estimateTokens = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

const MAX_FILE = 256 * 1024;
const MAX_INDEX = 1024 * 1024;
const MAX_LINE = 2000;
const MAX_TOTAL = 4 * 1024 * 1024;
const MAX_IMPORTS = 40;
const MAX_RULE_FILES = 200;
const MAX_FINDINGS = 200;
const MAX_STALE_CHECKS = 2000;
const SHOWN = 200;

export type FileKind = 'project' | 'local' | 'ancestor' | 'global' | 'rule' | 'import' | 'memory-index' | 'memory-topics';
export interface BudgetFile {
  /** Where it is, as a person reads it: relative to the project, or ~/..., or the full folder. */
  label: string;
  kind: FileKind;
  /** 'always' = loaded for every request; 'on demand' = read only when Claude needs it. */
  load: 'always' | 'on demand';
  lines: number;
  bytes: number;
  /** About, by the formula in BudgetReport.formula. */
  tokens: number;
  /** Why this one is on demand, or why it could not be read (then lines is 0). */
  note?: string;
  /** Which editor shows it: the project's CLAUDE.md is the editor on the left. */
  editor?: 'claude-md';
}
export type FindingKind = 'duplicate' | 'missing-path' | 'missing-script' | 'past-cut';
export interface Finding {
  kind: FindingKind;
  /** The file (label) and line the finding points at. */
  file: string;
  line: number;
  /** The line, masked and cut. */
  text: string;
  why: string;
  /** For a duplicate: the other places the same line is. */
  also?: Array<{ file: string; line: number }>;
  /** Where "Open it" goes: a line of the project's CLAUDE.md in the editor, or a memory entry. */
  open?: { where: 'claude-md'; line: number } | { where: 'memory'; file: string };
}
export interface BudgetReport {
  project: string;
  memoryDir: string;
  files: BudgetFile[];
  total: { files: number; lines: number; bytes: number; tokens: number };
  onDemand: { files: number; bytes: number; tokens: number };
  memoryIndex: null | { lines: number; bytes: number; loadedLines: number; loadedBytes: number; cut: boolean; pastCut: number };
  findings: Finding[];
  /**
   * Always none: sections that said every folder must carry them were left out of the findings until that rule was removed
   * (2026-12-05). Sent only so a browser tab still running the window from before that deploy (it reads protectedRepeats.lines
   * unguarded) keeps working until it reloads; drop it in a later release.
   */
  protectedRepeats: { lines: 0; files: [] };
  limits: { memoryIndexLines: number; memoryIndexBytes: number; importHops: number };
  formula: string;
  notes: string[];
  /** Some check stopped early (too many files, too much text): the report is partial. */
  partial: boolean;
}

type Read = { text: string; bytes: number } | { why: string; bytes?: number };

/**
 * One plain file under `base` (a folder; its real path is taken), by its parts: every part is lstat'ed and a link refused, the file
 * is opened without following links and must be a plain file no bigger than `max`. Never throws.
 */
export function readUnder(base: string, parts: string[], max: number): Read | null {
  let dir: string;
  try { dir = fs.realpathSync(base); } catch { return null; }
  let cur = dir;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st: fs.Stats;
    try { st = fs.lstatSync(cur); } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR' ? null : { why: "can't be looked at" };
    }
    if (st.isSymbolicLink()) return { why: 'is a link, so it is not opened' };
    if (i < parts.length - 1) { if (!st.isDirectory()) return null; continue; }
    if (!st.isFile()) return { why: 'is not a plain file, so it is not opened' };
    if (st.size > max) return { why: `is ${Math.ceil(st.size / 1024)} KB, more than the ${Math.floor(max / 1024)} KB read here`, bytes: st.size };
  }
  let fd: number;
  try { fd = fs.openSync(cur, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return { why: "can't be opened" }; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max) return { why: 'is not a plain file of a size read here' };
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < buf.length) { const n = fs.readSync(fd, buf, got, buf.length - got, got); if (n <= 0) break; got += n; }
    return { text: buf.subarray(0, got).toString('utf8'), bytes: got };
  } catch { return { why: "can't be read" } ; } finally { fs.closeSync(fd); }
}

const lineOf = (s: string) => (s.length > MAX_LINE ? s.slice(0, MAX_LINE) : s);
/** Split into lines (the \r of a Windows file dropped), each cut to MAX_LINE. */
export const splitLines = (text: string): string[] => text.split('\n').map((l) => lineOf(l.endsWith('\r') ? l.slice(0, -1) : l));
export const countLines = (text: string) => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0));

/** Lines that are inside a fenced code block (or the fence itself), 1-based. */
function fencedLines(lines: string[]): Set<number> {
  const out = new Set<number>();
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimStart().startsWith('```')) { out.add(i + 1); inFence = !inFence; continue; }
    if (inFence) out.add(i + 1);
  }
  return out;
}

/** The text of a line the way duplicates are compared: trimmed, spaces collapsed, lower case. Null when it is not worth comparing. */
export function dupKey(line: string): string | null {
  const t = line.trim();
  if (t.length < 20 || t.startsWith('#') || t.startsWith('```')) return null;
  const k = t.replace(/\s+/g, ' ').toLowerCase();
  let letters = 0;
  for (let i = 0; i < k.length && letters < 8; i++) { const c = k.charCodeAt(i); if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57)) letters++; }
  return letters >= 8 ? k : null;
}

/** The `@path` imports on a line (outside backticks): the paths, at most 8 per line. */
export function importsOf(line: string): string[] {
  const out: string[] = [];
  let inCode = false;
  let i = 0;
  while (i < line.length && out.length < 8) {
    const c = line[i];
    if (c === '`') { inCode = !inCode; i++; continue; }
    if (!inCode && c === '@' && (i === 0 || /\s|[([]/.test(line[i - 1]))) {
      let j = i + 1;
      while (j < line.length && j - i < 300 && /[A-Za-z0-9_./~-]/.test(line[j])) j++;
      const p = line.slice(i + 1, j);
      if (p.length > 1 && (p.includes('/') || p.includes('.')) && /^[A-Za-z0-9_.~/]/.test(p) && !p.endsWith('.')) out.push(p);
      i = j; continue;
    }
    i++;
  }
  return out;
}

/** The backticked pieces of a line. */
function codeSpans(line: string): string[] {
  const out: string[] = [];
  let from = line.indexOf('`');
  while (from >= 0 && out.length < 40) {
    const to = line.indexOf('`', from + 1);
    if (to < 0) break;
    if (to > from + 1) out.push(line.slice(from + 1, to));
    from = line.indexOf('`', to + 1);
  }
  return out;
}

const FILE_EXT = new Set(['md', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'yml', 'yaml', 'toml', 'sh', 'py', 'php', 'css', 'scss', 'html', 'txt', 'sql', 'kt', 'java', 'gradle', 'xml', 'lock']);
/** A backticked piece that names a file in the project (a relative path with a known extension), as its parts, or null. */
export function pathCandidate(span: string): string[] | null {
  let s = span.trim();
  if (s.length < 3 || s.length > 200) return null;
  if (s.startsWith('./')) s = s.slice(2);
  if (/[\s<>*{}$?|()=,:~\\"'[\]!#%^&;]/.test(s) || s.startsWith('/') || s.startsWith('-') || s.includes('//') || s.includes('...')) return null;
  const parts = s.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  const last = parts[parts.length - 1];
  const dot = last.lastIndexOf('.');
  if (dot <= 0 || !FILE_EXT.has(last.slice(dot + 1).toLowerCase())) return null;
  return parts;
}

/** Does the relative path exist in the project, looked at part by part without following a link? 'unknown' when a link is in the way. */
function existsInProject(root: string, parts: string[]): boolean | 'unknown' {
  let cur = root;
  for (const p of parts) {
    cur = path.join(cur, p);
    try { if (fs.lstatSync(cur).isSymbolicLink()) return 'unknown'; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR' ? false : 'unknown'; }
  }
  return true;
}

/** `npm run <name>` inside a backticked piece: the names (at most 4). */
export function npmScriptsOf(span: string): string[] {
  const out: string[] = [];
  let at = span.indexOf('npm run ');
  while (at >= 0 && out.length < 4) {
    let j = at + 8;
    while (span[j] === ' ') j++;
    const from = j;
    while (j < span.length && j - from < 60 && /[A-Za-z0-9:_.-]/.test(span[j])) j++;
    const name = span.slice(from, j);
    if (name && /^[A-Za-z0-9]/.test(name)) out.push(name);
    at = span.indexOf('npm run ', j);
  }
  return out;
}

const show = (line: string): string => {
  const r = redactThenCut(line.trim(), SHOWN, { lineCut: 'ellipsis' });
  return r.text || '(hidden: it looks like a key or password)';
};

interface Loaded {
  label: string; kind: FileKind; load: 'always' | 'on demand'; text: string; lines: string[]; editor?: 'claude-md';
  fence: Set<number>;
  /** Inside the project folder: only these are checked for missing paths. */
  inProject: boolean;
}

/**
 * The budget for a project folder. `projectReal` is its real path (the caller has already checked it is a project folder that is
 * not locked or skipped). `opts.stopAt`: the folder the walk up for ancestors' CLAUDE.md stops at, itself included (default the
 * filesystem root, as Claude Code does); tests use it to stay inside a temporary folder.
 */
export function buildBudget(projectReal: string, opts: { stopAt?: string; globalMd?: string } = {}): BudgetReport {
  const notes: string[] = [];
  const files: BudgetFile[] = [];
  const loaded: Loaded[] = [];
  const seen = new Set<string>();
  let partial = false;
  let totalRead = 0;
  const homeClaude = path.dirname(opts.globalMd ?? MAIN_CLAUDE_MD());
  const memoryDir = memoryDirFor(projectReal);

  /** Read one file into the lists. Returns its text when it was read (for imports). */
  const add = (key: string, base: string, parts: string[], label: string, kind: FileKind, initialLoad: 'always' | 'on demand', opts2: { editor?: 'claude-md'; note?: string; inProject?: boolean; onDemandIf?: (head: string) => string | null } = {}): Loaded | null => {
    let load = initialLoad;
    const k = path.join(path.resolve(base), ...parts);
    if (seen.has(k)) return null;
    if (totalRead >= MAX_TOTAL) { partial = true; return null; }
    const r = readUnder(base, parts, MAX_FILE);
    if (!r) return null;
    seen.add(k);
    if ('why' in r) {
      files.push({ label, kind, load, lines: 0, bytes: r.bytes ?? 0, tokens: r.bytes ? estimateTokens(r.bytes) : 0, note: `${label} ${r.why}`, ...(opts2.editor ? { editor: opts2.editor } : {}) });
      return null;
    }
    totalRead += r.bytes;
    // A rule whose first 2 KB has a paths: line loads only beside matching files (decided from the text already read).
    const why = opts2.onDemandIf ? opts2.onDemandIf(r.text.slice(0, 2000)) : null;
    if (why) { load = 'on demand'; opts2 = { ...opts2, note: why }; }
    const lines = splitLines(r.text);
    const f: Loaded = { inProject: !!opts2.inProject, label, kind, load, text: r.text, lines, fence: fencedLines(lines), ...(opts2.editor ? { editor: opts2.editor } : {}) };
    loaded.push(f);
    files.push({ label, kind, load, lines: countLines(r.text), bytes: r.bytes, tokens: estimateTokens(r.text.length), ...(opts2.note ? { note: opts2.note } : {}), ...(opts2.editor ? { editor: opts2.editor } : {}) });
    void key;
    return f;
  };

  const probe = new FolderProbe();
  /**
   * Why an import may not be read, or null. `mode` says whose file imports: 'project' (anything under the project, and only
   * <project>/.claude/ among dot folders), 'ancestor' (only files directly in that folder), 'home' (only top-level *.md in ~/.claude,
   * no dot files). The folder the file is in must also pass the folder picker's lock and skip lists, on its real path.
   */
  const importProblem = (mode: 'project' | 'ancestor' | 'home', root: string, norm: string[]): string | null => {
    const last = norm[norm.length - 1];
    if (mode === 'home') {
      if (norm.length !== 1 || last.startsWith('.') || !last.endsWith('.md')) return 'only top-level .md files of ~/.claude are followed';
      return null;
    }
    if (mode === 'ancestor') {
      if (norm.length !== 1 || last.startsWith('.')) return 'only files directly in that folder are followed';
      return null;
    }
    const claudeOwn = norm[0] === '.claude';
    if (norm.slice(claudeOwn ? 1 : 0).some((p) => p.startsWith('.'))) return 'hidden files and folders are not followed';
    if (claudeOwn) return null; // <project>/.claude/ itself is a lock segment, so it is the one folder not put to the probe
    let parent: string;
    try { parent = fs.realpathSync(path.join(root, ...norm.slice(0, -1))); } catch { return null; }
    const locked = probe.lockedWhy(parent) ?? probe.skippedWhy(parent);
    return locked ? `its folder is not one CodeWorks opens (${typeof locked === 'string' ? locked : 'locked'})` : null;
  };

  /** Follow the `@` imports of a loaded file, up to MAX_IMPORT_HOPS deep. `root` is the folder an import may not leave. */
  const follow = (from: Loaded, fromDir: string[], root: string, rootLabel: string, hop: number, counter: { n: number }) => {
    const mode = root === homeClaude ? 'home' : root === projectReal ? 'project' : 'ancestor';
    if (hop >= MAX_IMPORT_HOPS) return;
    for (let i = 0; i < from.lines.length; i++) {
      if (from.fence.has(i + 1)) continue;
      for (const imp of importsOf(from.lines[i])) {
        if (counter.n >= MAX_IMPORTS) { partial = true; return; }
        let rel: string[];
        if (imp.startsWith('~/')) {
          // Only the owner's own Claude folder is followed from a home path.
          const home = imp.slice(2).split('/');
          if (home[0] !== '.claude' || root !== homeClaude) { notes.push(`${from.label} imports ${imp}, which is outside what is read here, so it is not counted.`); continue; }
          rel = home.slice(1);
        } else if (imp.startsWith('/')) { notes.push(`${from.label} imports ${imp}, which is outside what is read here, so it is not counted.`); continue; }
        else rel = [...fromDir, ...imp.split('/')];
        const norm: string[] = [];
        let escapes = false;
        for (const p of rel) { if (p === '..') { if (!norm.pop()) escapes = true; } else if (p !== '.' && p !== '') norm.push(p); }
        if (escapes || !norm.length) { notes.push(`${from.label} imports ${imp}, which leaves its folder, so it is not counted.`); continue; }
        const problem = importProblem(mode, root, norm);
        if (problem) { notes.push(`${from.label} imports ${imp}, which is not counted: ${problem}.`); continue; }
        counter.n++;
        const label = `${rootLabel}${norm.join('/')}`;
        const f = add(label, root, norm, label, 'import', 'always', { inProject: mode === 'project' });
        if (f) follow(f, norm.slice(0, -1), root, rootLabel, hop + 1, counter);
      }
    }
  };

  // 1. The project's own files.
  const counter = { n: 0 };
  for (const [parts, kind, editor] of [[['CLAUDE.md'], 'project', 'claude-md'], [['.claude', 'CLAUDE.md'], 'project', undefined], [['CLAUDE.local.md'], 'local', undefined]] as Array<[string[], FileKind, 'claude-md' | undefined]>) {
    const f = add(parts.join('/'), projectReal, parts, parts.join('/'), kind, 'always', { editor, inProject: true });
    if (f) follow(f, parts.slice(0, -1), projectReal, '', 0, counter);
  }
  // 2. .claude/rules/*.md: a rule with paths: in its front matter loads only beside matching files.
  const ruleNames: string[] = [];
  const walkRules = (rel: string[], depth: number) => {
    let names: string[];
    try { names = fs.readdirSync(path.join(projectReal, ...rel)).sort(); } catch { return; }
    for (const n of names) {
      if (ruleNames.length >= MAX_RULE_FILES) { partial = true; return; }
      const parts = [...rel, n];
      let st: fs.Stats;
      try { st = fs.lstatSync(path.join(projectReal, ...parts)); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { if (depth < 3) walkRules(parts, depth + 1); continue; }
      if (st.isFile() && n.endsWith('.md')) ruleNames.push(parts.join('/'));
    }
  };
  const rulesTop = path.join(projectReal, '.claude');
  try { if (!fs.lstatSync(rulesTop).isSymbolicLink() && !fs.lstatSync(path.join(rulesTop, 'rules')).isSymbolicLink()) walkRules(['.claude', 'rules'], 0); } catch { /* none */ }
  for (const rel of ruleNames) {
    const parts = rel.split('/');
    const f = add(rel, projectReal, parts, rel, 'rule', 'always', {
      inProject: true,
      onDemandIf: (head) => (/^---\r?\n/.test(head.slice(0, 5)) && head.split('\n').slice(1, 40).some((l) => l.trim().toLowerCase().startsWith('paths:')) ? 'has paths: lines, so it loads only beside matching files' : null),
    });
    if (f && f.load === 'always') follow(f, parts.slice(0, -1), projectReal, '', 0, counter);
  }
  // 3. Ancestor folders' CLAUDE.md and CLAUDE.local.md (by name only; the folders are never listed).
  const stop = opts.stopAt ? path.resolve(opts.stopAt) : path.parse(projectReal).root;
  let up = path.dirname(projectReal);
  const ups: string[] = [];
  while (up !== projectReal) {
    if (up.startsWith(stop) || up === stop) ups.push(up);
    if (up === stop || path.dirname(up) === up) break;
    up = path.dirname(up);
  }
  for (const d of ups) {
    for (const n of ['CLAUDE.md', 'CLAUDE.local.md']) {
      const f = add(path.join(d, n), d, [n], path.join(d, n), 'ancestor', 'always');
      if (f) follow(f, [], d, d.endsWith(path.sep) ? d : `${d}${path.sep}`, 0, counter);
    }
  }
  // 4. The owner's global CLAUDE.md.
  const globalPath = opts.globalMd ?? MAIN_CLAUDE_MD();
  {
    const f = add(globalPath, path.dirname(globalPath), [path.basename(globalPath)], '~/.claude/CLAUDE.md', 'global', 'always');
    if (f) follow(f, [], homeClaude, '~/.claude/', 0, counter);
  }

  // 5. The memory index: only its first MEMORY_INDEX_MAX_LINES lines or MEMORY_INDEX_MAX_BYTES bytes load at start.
  const findings: Finding[] = [];
  let memoryIndex: BudgetReport['memoryIndex'] = null;
  const idx = readUnder(memoryDir, ['MEMORY.md'], MAX_INDEX);
  if (idx && 'why' in idx) files.push({ label: 'memory/MEMORY.md', kind: 'memory-index', load: 'always', lines: 0, bytes: idx.bytes ?? 0, tokens: idx.bytes ? estimateTokens(idx.bytes) : 0, note: `memory/MEMORY.md ${idx.why}` });
  else if (idx) {
    const lines = idx.text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    let loadedLines = 0;
    let loadedBytes = 0;
    for (const l of lines) {
      const b = Buffer.byteLength(l, 'utf8') + 1;
      if (loadedLines >= MEMORY_INDEX_MAX_LINES || loadedBytes + b > MEMORY_INDEX_MAX_BYTES) break;
      loadedLines++; loadedBytes += b;
    }
    const cut = loadedLines < lines.length;
    const keptText = lines.slice(0, loadedLines).join('\n');
    files.push({ label: 'memory/MEMORY.md', kind: 'memory-index', load: 'always', lines: loadedLines, bytes: loadedBytes, tokens: estimateTokens(keptText.length), ...(cut ? { note: `only its first ${loadedLines} of ${lines.length} lines load at the start of a session; the lines, size and tokens shown are for those` } : {}) });
    let pastCut = 0;
    for (let i = loadedLines; i < lines.length; i++) {
      const l = lineOf(lines[i]);
      const m = /^\s*-\s*\[([^\]]{1,200})\]\(([^)]{1,200})\)/.exec(l);
      if (!m) continue;
      pastCut++;
      if (findings.length < MAX_FINDINGS) findings.push({ kind: 'past-cut', file: 'memory/MEMORY.md', line: i + 1, text: show(l), why: `Past the point where Claude stops reading the memory index (line ${loadedLines}), so it is not in view at the start of a session. The entry's own file is read only when Claude looks for it.`, open: { where: 'memory', file: m[2].trim() } });
    }
    memoryIndex = { lines: lines.length, bytes: idx.bytes, loadedLines, loadedBytes, cut, pastCut };
  }
  // The memory topic files are read on demand: counted from their sizes, never opened.
  try {
    const realMem = fs.realpathSync(memoryDir);
    let n = 0; let bytes = 0;
    for (const name of fs.readdirSync(realMem).filter((x) => x.endsWith('.md') && x !== 'MEMORY.md').slice(0, 500)) {
      try { const st = fs.lstatSync(path.join(realMem, name)); if (st.isFile()) { n++; bytes += st.size; } } catch { /* gone */ }
    }
    if (n) files.push({ label: `memory topic files (${n})`, kind: 'memory-topics', load: 'on demand', lines: 0, bytes, tokens: estimateTokens(bytes), note: 'read only when Claude looks something up' });
  } catch { /* no memory folder */ }

  // 6. Duplicates across the files that load for every request.
  const always = loaded.filter((f) => f.load === 'always');
  const seenLines = new Map<string, Array<{ file: string; line: number; text: string; editor?: 'claude-md' }>>();
  for (const f of always) {
    for (let i = 0; i < f.lines.length; i++) {
      if (f.fence.has(i + 1)) continue;
      const k = dupKey(f.lines[i]);
      if (!k) continue;
      let list = seenLines.get(k);
      if (!list) { list = []; seenLines.set(k, list); }
      if (list.length < 12) list.push({ file: f.label, line: i + 1, text: f.lines[i], editor: f.editor });
    }
  }
  for (const list of seenLines.values()) {
    if (list.length < 2) continue;
    if (findings.length >= MAX_FINDINGS) { partial = true; break; }
    const [first, ...rest] = list;
    findings.push({ kind: 'duplicate', file: first.file, line: first.line, text: show(first.text), why: `The same line is in ${list.length} places.`, also: rest.slice(0, 6).map((o) => ({ file: o.file, line: o.line })), ...(first.editor ? { open: { where: 'claude-md' as const, line: first.line } } : {}) });
  }

  // 7. Stale lines: a backticked relative path that is not in the project, and `npm run <name>` with no such script.
  let scripts: Record<string, unknown> | null = null;
  const pkg = readUnder(projectReal, ['package.json'], MAX_FILE);
  if (pkg && 'text' in pkg) { try { const j = JSON.parse(pkg.text) as { scripts?: unknown }; scripts = j && typeof j.scripts === 'object' && j.scripts ? j.scripts as Record<string, unknown> : {}; } catch { scripts = null; } }
  let checks = 0;
  const reported = new Set<string>();
  stale: for (const f of loaded) {
    if (!f.inProject) continue; // a path in a file outside the project (above it, or ~/.claude) is not that project's to judge
    for (let i = 0; i < f.lines.length; i++) {
      if (f.fence.has(i + 1) || !f.lines[i].includes('`')) continue;
      for (const span of codeSpans(f.lines[i])) {
        const parts = pathCandidate(span);
        if (parts) {
          if (++checks > MAX_STALE_CHECKS) { partial = true; break stale; }
          if (existsInProject(projectReal, parts) === false && !reported.has(`p:${f.label}:${i}:${span}`)) {
            reported.add(`p:${f.label}:${i}:${span}`);
            if (findings.length < MAX_FINDINGS) findings.push({ kind: 'missing-path', file: f.label, line: i + 1, text: show(f.lines[i]), why: `${parts.join('/')} was not found in this project.`, ...(f.editor ? { open: { where: 'claude-md' as const, line: i + 1 } } : {}) });
          }
        }
        if (scripts) for (const name of npmScriptsOf(span)) {
          if (++checks > MAX_STALE_CHECKS) { partial = true; break stale; }
          if (!Object.prototype.hasOwnProperty.call(scripts, name) && findings.length < MAX_FINDINGS) findings.push({ kind: 'missing-script', file: f.label, line: i + 1, text: show(f.lines[i]), why: `package.json has no script named ${name}.`, ...(f.editor ? { open: { where: 'claude-md' as const, line: i + 1 } } : {}) });
        }
      }
    }
  }

  const counted = files.filter((f) => f.load === 'always');
  const demand = files.filter((f) => f.load === 'on demand');
  if (!files.some((f) => f.kind === 'project')) notes.push("This project has no CLAUDE.md yet.");
  return {
    project: projectReal, memoryDir, files,
    total: { files: counted.length, lines: counted.reduce((a, f) => a + f.lines, 0), bytes: counted.reduce((a, f) => a + f.bytes, 0), tokens: counted.reduce((a, f) => a + f.tokens, 0) },
    onDemand: { files: demand.length, bytes: demand.reduce((a, f) => a + f.bytes, 0), tokens: demand.reduce((a, f) => a + f.tokens, 0) },
    memoryIndex, findings, protectedRepeats: { lines: 0, files: [] },
    limits: { memoryIndexLines: MEMORY_INDEX_MAX_LINES, memoryIndexBytes: MEMORY_INDEX_MAX_BYTES, importHops: MAX_IMPORT_HOPS },
    formula: `about = characters ÷ ${CHARS_PER_TOKEN} (the exact count is in /context)`,
    notes: [...new Set(notes.map((n) => show(n)))].slice(0, 20), partial,
  };
}
