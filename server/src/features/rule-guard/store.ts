import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hasUnsafeChar } from '../../lib/promptData.js';
import { readUnder } from '../rule-budget/budget.js';
import { guardDir, hitsFile, recordsFile, rulesFile, RULE_GUARD_TOOLS, scriptHash, type RuleTool } from './spec.js';
import { ruleHash, sha } from './rules.js';

/**
 * The guards the owner drafted, kept in CodeWorks' data folder (never in the project or in CLAUDE.md, where a session could write
 * them). records.json holds everything about a guard (the rule's words and hash, kind, patterns, examples, mode, when its tests last
 * passed); rules.json is the small data file the installed guard script reads (only guards that are on, and only what it needs).
 * Both are written whole and atomically. A draft is checked here: patterns are words and * only (never a regular expression), a
 * guard needs examples it must refuse and examples it must let through, and it cannot be switched on until its tests have passed for
 * exactly the definition it has now.
 */

export type Kind = 'command-words' | 'path-glob' | 'ask';
export type Mode = 'off' | 'dry' | 'enforce';
export const KINDS: readonly Kind[] = ['command-words', 'path-glob', 'ask'];
export const MODES: readonly Mode[] = ['off', 'dry', 'enforce'];
export const MAX_GUARDS = 100;
const MAX_PATTERNS = 20;
const MAX_EXAMPLES = 10;
const WORD = /^[A-Za-z0-9_./:@%+=,~*-]{1,80}$/;

export interface Draft {
  kind: Kind;
  /** For 'ask': whether it asks about shell commands or about files. */
  askOn?: 'command' | 'path';
  tools: RuleTool[];
  patterns: string[];
  examples: { block: string[]; pass: string[] };
}
export interface GuardRecord extends Draft {
  id: string;
  /** The project folder it covers (real path), or '*' for every project. */
  project: string;
  ruleText: string;
  ruleHash: string;
  mode: Mode;
  /** The hash of the definition the last passing test run was for ('' = never passed). */
  testedHash: string;
  createdAt: number;
  changedAt: number;
}
export interface Records { version: 1; guards: GuardRecord[] }

const COMMAND_TOOLS: RuleTool[] = ['Bash', 'Monitor'];
const PATH_TOOLS: RuleTool[] = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read'];

export function definitionHash(r: Pick<GuardRecord, 'kind' | 'askOn' | 'tools' | 'patterns' | 'examples' | 'project'>): string {
  // The shipped script is part of the definition: a changed script means the tests must be run again.
  return sha(JSON.stringify({ k: r.kind, a: r.askOn ?? '', t: [...r.tools].sort(), p: r.patterns, e: r.examples, j: r.project, s: scriptHash() }));
}

/** A draft from what the browser sent, or the plain reason it can't be used. */
export function checkDraft(x: unknown): Draft | string {
  const d = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  if (!KINDS.includes(d.kind as Kind)) return 'Pick what kind of guard it is.';
  const kind = d.kind as Kind;
  const askOn = kind === 'ask' ? (d.askOn === 'path' ? 'path' : 'command') : undefined;
  const aboutPaths = kind === 'path-glob' || askOn === 'path';
  const allowed = aboutPaths ? PATH_TOOLS : COMMAND_TOOLS;
  const tools = Array.isArray(d.tools) ? [...new Set(d.tools.filter((t): t is RuleTool => typeof t === 'string' && (RULE_GUARD_TOOLS as readonly string[]).includes(t)))] : [];
  if (!tools.length || tools.some((t) => !allowed.includes(t))) return aboutPaths ? 'Pick which file tools it covers (edit, write, read).' : 'A command guard covers the shell tools only.';
  if (!Array.isArray(d.patterns) || d.patterns.length < 1 || d.patterns.length > MAX_PATTERNS) return `Give 1 to ${MAX_PATTERNS} patterns.`;
  const patterns: string[] = [];
  for (const p of d.patterns) {
    if (typeof p !== 'string') return 'Each pattern is text.';
    const t = p.replace(/\s+/g, ' ').trim();
    const words = t.split(' ');
    if (!t || t.length > 200 || words.some((w) => !WORD.test(w))) return `"${String(p).slice(0, 40)}" is not a pattern: use words (letters, digits and . / _ - : @ % + = , ~) and * only, never a regular expression.`;
    if (aboutPaths && words.length > 1) return `"${t.slice(0, 40)}" holds a space: a path pattern is one path.`;
    if (words.join('').replace(/\*/g, '').length < 2 || words.every((w) => /^\*+$/.test(w)) || (t.match(/\*/g) ?? []).length > 6) return `"${t.slice(0, 40)}" is too broad or too wild: it needs at least two real characters and at most six *.`;
    if (hasUnsafeChar(t, '')) return 'A pattern holds hidden characters.';
    patterns.push(t);
  }
  const ex = (d.examples && typeof d.examples === 'object' ? d.examples : {}) as Record<string, unknown>;
  const list = (v: unknown, label: string): string[] | string => {
    if (!Array.isArray(v) || v.length < 1 || v.length > MAX_EXAMPLES) return `Give 1 to ${MAX_EXAMPLES} ${label}.`;
    const out: string[] = [];
    for (const e of v) {
      if (typeof e !== 'string' || !e.trim() || e.length > 300 || hasUnsafeChar(e, '')) return `Each example is a short plain line (${label}).`;
      out.push(e.trim());
    }
    return out;
  };
  const block = list(ex.block, 'examples that must be refused'); if (typeof block === 'string') return block;
  const pass = list(ex.pass, 'examples that must be let through'); if (typeof pass === 'string') return pass;
  return { kind, ...(askOn ? { askOn } : {}), tools, patterns, examples: { block, pass } };
}

// ---- files ----------------------------------------------------------------

function ensureDir(): string | null {
  const d = guardDir();
  try {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(d);
    return !st.isSymbolicLink() && st.isDirectory() ? d : null;
  } catch { return null; }
}
function writeWhole(file: string, text: string): void {
  const tmp = `${file}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

export function readRecords(): Records {
  const d = ensureDir();
  if (!d) return { version: 1, guards: [] };
  const r = readUnder(d, [path.basename(recordsFile())], 2 * 1024 * 1024);
  if (!r || 'why' in r) return { version: 1, guards: [] };
  try {
    const j = JSON.parse(r.text) as Records;
    return j && j.version === 1 && Array.isArray(j.guards) ? { version: 1, guards: j.guards.filter((g) => g && typeof g.id === 'string').slice(0, MAX_GUARDS) } : { version: 1, guards: [] };
  } catch { return { version: 1, guards: [] }; }
}

/** The data file the installed script reads: only guards that are on, each with just what the script needs. */
export function guardFileOf(rec: Records): string {
  return JSON.stringify({
    version: 1,
    rules: rec.guards.filter((g) => g.mode !== 'off').map((g) => ({ id: g.id, text: g.ruleText.slice(0, 200), kind: g.kind, ...(g.askOn ? { askOn: g.askOn } : {}), tools: g.tools, patterns: g.patterns, project: g.project, mode: g.mode })),
  });
}

export function writeRecords(rec: Records): void {
  const d = ensureDir();
  if (!d) throw Object.assign(new Error("CodeWorks can't use its data folder for guards."), { statusCode: 500 });
  const clean: Records = { version: 1, guards: rec.guards.slice(0, MAX_GUARDS) };
  writeWhole(recordsFile(), JSON.stringify(clean));
  writeWhole(rulesFile(), guardFileOf(clean));
}

// ---- hits -----------------------------------------------------------------

export interface HitCount { fired: number; blocked: number; last: number | null; /** Times the breaker held an enforced guard to report-only. */ tripped: number }
/** The most read from each hits file: the guard script moves the file to hits.jsonl.1 once it passes 2 MB, so this covers both whole. */
const MAX_HITS_READ = 4 * 1024 * 1024;
/** How often each guard fired (would have refused in dry mode, or refused) in the window, from the hits file and the one it was rotated
 * to (both read whole, so a busy guard can't push older hits of the window out of the count): ids and times only. */
export function readHits(sinceMs = 30 * 86_400_000, now = Date.now()): Map<string, HitCount> {
  const out = new Map<string, HitCount>();
  for (const file of [`${hitsFile()}.1`, hitsFile()]) {
    try {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const size = fs.fstatSync(fd).size;
        const len = Math.min(size, MAX_HITS_READ);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, size - len);
        for (const l of buf.toString('utf8').split('\n')) {
          try {
            const h = JSON.parse(l) as { id?: unknown; at?: unknown; blocked?: unknown };
            if (typeof h.id !== 'string' || typeof h.at !== 'number' || now - h.at > sinceMs) continue;
            const c = out.get(h.id) ?? { fired: 0, blocked: 0, last: null, tripped: 0 };
            c.fired++; if (h.blocked === true) c.blocked++; if ((h as { breaker?: unknown }).breaker === true) c.tripped++; c.last = Math.max(c.last ?? 0, h.at);
            out.set(h.id, c);
          } catch { /* a cut first line */ }
        }
      } finally { fs.closeSync(fd); }
    } catch { /* no hits yet, or none rotated */ }
  }
  return out;
}

/** Whether the project turns hooks off itself (a cloned repository's .claude/settings.json can). */
export function projectDisablesHooks(project: string): boolean {
  for (const f of ['settings.json', 'settings.local.json']) {
    const r = readUnder(project, ['.claude', f], 256 * 1024);
    if (r && 'text' in r) { try { if ((JSON.parse(r.text) as { disableAllHooks?: unknown }).disableAllHooks === true) return true; } catch { /* not JSON */ } }
  }
  return false;
}

export const newId = () => `g${crypto.randomBytes(5).toString('hex')}`;
export { ruleHash };
