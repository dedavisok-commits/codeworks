import fs from 'node:fs';
import path from 'node:path';
import { listAt, openDirInside, readFileAt, tryReadFileAt, writeFileAt, type DirHandle } from '../../lib/safeFs.js';
import { redactThenCut } from '../../lib/redactCut.js';

/**
 * Decision log: one short Markdown file per decision in <project>/docs/decisions/, named `<date>-<short-title>.md`.
 * CodeWorks only ever creates a decision file (never edits one): a later decision that settles the same question names the
 * old one on a `Replaces:` line. `README.md` there is the index, rewritten whole from the files (the only file ever
 * overwritten, and only when it is the index CodeWorks wrote). All file access goes through lib/safeFs.ts: the folder is
 * opened once without following a link, and files are made new (O_EXCL) and read by descriptor (a regular file with one name,
 * inside the project) through that open folder.
 */

export const DECISIONS_DIR = path.join('docs', 'decisions');
export const INDEX_NAME = 'README.md';
const MAX_FILES = 300;
const MAX_FILE_BYTES = 64 * 1024;
/** The most earlier decisions one decision may replace (/find offers at most this many, the newest). */
export const MAX_REPLACES = 20;
export const FILE_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,60}\.md$/;

export interface DecisionInput {
  question: string;
  header?: string;
  answer: string;
  options?: Array<{ label: string; description?: string }>;
  /** The file names of the earlier decisions this one replaces (every one still standing for the question, so none is left standing beside it). */
  replaces?: string[];
}
export interface DecisionMeta { file: string; date: string; question: string; decision: string; replaces?: string[]; title: string }

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
export const normQuestion = (q: string) => oneLine(q).toLowerCase();

/** Today's date where the server is (YYYY-MM-DD). */
export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** A short file-name part from the question's first words. */
export function slugOf(question: string): string {
  const words = question.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s-]+/g, ' ').split(/[\s-]+/).filter(Boolean);
  let slug = '';
  for (const w of words.slice(0, 6)) { if ((slug + '-' + w).length > 48) break; slug = slug ? `${slug}-${w}` : w; }
  return slug || 'decision';
}

/**
 * What a request may hold, checked and cleaned. Every text is masked line by line, then cut (a long one is cut, not refused);
 * a text where a whole line had to be hidden, or that still changes when masked again, refuses the whole thing (a decision
 * with a key left in it is not saved). A value inside a line (password: ••••) is hidden and the decision is kept.
 */
const str = (v: unknown, max: number, what: string, required = false, refuseOneLong = false): string => {
  if (v === undefined || v === null || v === '') { if (required) throw fail(400, `${what} is required`); return ''; }
  if (typeof v !== 'string') throw fail(400, `${what} must be text`);
  // Bounded before any pattern runs over it (redactThenCut masks at most max * 4 characters anyway), and cut only at a line
  // break: the half line past the cut is dropped whole, never masked as if it were a whole line (lib/redactCut.ts).
  let t = v;
  let sliced = false;
  if (t.length > max * 8) { const i = t.lastIndexOf('\n', max * 8); t = i > 0 ? t.slice(0, i) : ''; sliced = true; }
  const r = redactThenCut(t.replace(/\r\n/g, '\n').trim(), max, { lineCut: 'ellipsis', mark: '…' });
  if (r.hiddenLine || r.stillSecret) throw fail(400, 'The question or the answer holds something that still looks like a key or password after hiding it, so it was not saved.');
  // Longer than the masking bound with no line break before it: nothing whole is left to keep but the mark. The question and
  // the answer are refused then (the owner's words would be lost); a header or an option keeps just the mark, as before.
  if ((r.cut || sliced) && !(r.cut ? r.text.slice(0, -1) : r.text).trim()) {
    if (refuseOneLong) throw fail(400, `The ${what} is one line of over ${max * 4} characters, too long to check for keys, so it was not saved.`);
    return '…';
  }
  return sliced && !r.cut ? `${r.text}…` : r.text;
};

/** The question as /keep saves it (masked, cut to 600 with "…", on one line): /find matches with the same text. */
export const cleanQuestion = (v: unknown): string => oneLine(str(v, 600, 'question', true, true));

export function cleanInput(raw: unknown): DecisionInput {
  const b = (raw ?? {}) as Record<string, unknown>;
  const question = cleanQuestion(b.question);
  const answer = str(b.answer, 1000, 'answer', true, true);
  const header = oneLine(str(b.header, 60, 'header'));
  const options: NonNullable<DecisionInput['options']> = [];
  if (b.options !== undefined) {
    if (!Array.isArray(b.options)) throw fail(400, 'options must be a list');
    for (const o of b.options.slice(0, 8)) {
      const label = oneLine(str((o as { label?: unknown })?.label, 200, 'option label', true));
      const description = oneLine(str((o as { description?: unknown })?.description, 400, 'option description'));
      options.push({ label, ...(description ? { description } : {}) });
    }
  }
  // One file name, or a list of them ("Replace it" with several decisions standing for the question names them all).
  const named: unknown[] = Array.isArray(b.replaces) ? b.replaces.slice(0, MAX_REPLACES + 1) : typeof b.replaces === 'string' && b.replaces ? [b.replaces] : [];
  if (named.length > MAX_REPLACES) throw fail(400, `A decision can replace at most ${MAX_REPLACES} earlier ones.`);
  if (named.some((f) => typeof f !== 'string' || !FILE_RE.test(f))) throw fail(400, 'replaces must be the file name of an earlier decision');
  const replaces = [...new Set(named as string[])];
  if (!answer || !question) throw fail(400, 'question and answer are required');
  return { question, answer, ...(header ? { header } : {}), options, ...(replaces.length ? { replaces } : {}) };
}

/**
 * Is `label` among the chosen? A single choice is the label itself; several are joined by ", ", and a label may hold commas
 * of its own, so the answer is searched for the label as a whole item (at the start or after ", ", and at the end or before ", ").
 */
export function isChosen(answer: string, label: string): boolean {
  if (answer === label) return true;
  for (let i = answer.indexOf(label); i !== -1; i = answer.indexOf(label, i + 1)) {
    const before = i === 0 || answer.slice(i - 2, i) === ', ';
    const end = i + label.length;
    const after = end === answer.length || answer.startsWith(', ', end);
    if (before && after) return true;
  }
  return false;
}

export function renderDecision(d: DecisionInput, meta: { date: string; session: string }): string {
  // An answer that is exactly one option's label is that option alone (its label may hold commas); otherwise the list is read.
  const exact = (d.options ?? []).find((o) => o.label === d.answer);
  const notChosen = (d.options ?? []).filter((o) => (exact ? o !== exact : !isChosen(d.answer, o.label)));
  const lines = [
    `# ${d.question}`, '',
    '- Status: accepted',
    `- Date: ${meta.date}`,
    `- Session: ${oneLine(meta.session) || 'unknown'}`,
    ...(d.replaces ?? []).map((f) => `- Replaces: ${f}`),
    '',
    `**Question:** ${d.question}`, '',
    '## Decision', '', d.answer, '',
    ...(notChosen.length ? ['## Options not chosen', '', ...notChosen.map((o) => `- ${o.label}${o.description ? `: ${o.description}` : ''}`), ''] : []),
    '---', 'Kept with "Keep as decision" in CodeWorks. A later decision replaces this one with a `Replaces:` line; this file is not edited.', '',
  ];
  return lines.join('\n');
}

export function parseDecision(file: string, text: string): DecisionMeta | null {
  const head = text.split(/^## /m)[0];
  const q = /^\*\*Question:\*\* (.*)$/m.exec(head)?.[1] ?? /^# (.*)$/m.exec(head)?.[1];
  if (!q) return null;
  const date = /^- Date: (\d{4}-\d{2}-\d{2})$/m.exec(head)?.[1] ?? file.slice(0, 10);
  const replaces = [...head.matchAll(/^- Replaces: (\S+\.md)$/gm)].map((x) => x[1]).filter((f) => FILE_RE.test(f));
  const decision = oneLine(/^## Decision\s*\n+([\s\S]*?)(?:\n## |\n---|$)/m.exec(text)?.[1] ?? '').slice(0, 300);
  return { file, date, question: oneLine(q), decision, ...(replaces.length ? { replaces } : {}), title: oneLine(q).slice(0, 120) };
}

/* ------------------------------------------------------ files ------------------------------------------------------ */

/** The decisions folder as an open handle (made when `create`), or null when it isn't there. Every folder is opened once, link-free (lib/safeFs.ts). */
export function openDecisions(root: string, create: boolean): DirHandle | null {
  return openDirInside(root, DECISIONS_DIR, { create });
}

/** Every decision file, newest first; `replacedBy` maps an old file to the one that replaced it. */
export function listDecisions(root: string): { all: DecisionMeta[]; replacedBy: Map<string, string> } {
  const all: DecisionMeta[] = [];
  const replacedBy = new Map<string, string>();
  const dir = openDecisions(root, false);
  if (!dir) return { all, replacedBy };
  try { collect(dir, root, all, replacedBy); } finally { dir.close(); }
  return { all, replacedBy };
}

function collect(dir: DirHandle, root: string, all: DecisionMeta[], replacedBy: Map<string, string>): void {
  const realRoot = fs.realpathSync(root);
  const names = listAt(dir).filter((n) => FILE_RE.test(n)).sort().reverse().slice(0, MAX_FILES);
  for (const n of names) {
    const buf = readFileAt(dir, n, MAX_FILE_BYTES, realRoot);
    const m = buf === null ? null : parseDecision(n, buf.toString('utf8'));
    if (m) { all.push(m); for (const f of m.replaces ?? []) if (!replacedBy.has(f)) replacedBy.set(f, n); }
  }
}

/** Decisions still standing that answer the same question (compared after trimming and lower-casing). */
export function standingMatches(root: string, question: string): DecisionMeta[] {
  const { all, replacedBy } = listDecisions(root);
  const want = normQuestion(question);
  return all.filter((m) => !replacedBy.has(m.file) && normQuestion(m.question) === want);
}

export function renderIndex(all: DecisionMeta[], replacedBy: Map<string, string>): string {
  const standing = all.filter((m) => !replacedBy.has(m.file));
  const old = all.filter((m) => replacedBy.has(m.file));
  const line = (m: DecisionMeta) => `- ${m.date} [${m.title}](${m.file})${m.decision ? `: ${m.decision.slice(0, 120)}` : ''}`;
  return [
    '# Decisions', '',
    'One short file per decision, kept with "Keep as decision" in CodeWorks. A file is never edited: a later decision replaces it. Look here before reopening a settled question.', '',
    '## Standing', '', ...(standing.length ? standing.map(line) : ['Nothing yet.']), '',
    ...(old.length ? ['## Replaced', '', ...old.map((m) => `- ${m.date} [${m.title}](${m.file}), replaced by [${replacedBy.get(m.file)}](${replacedBy.get(m.file)})`), ''] : []),
  ].join('\n');
}

export interface Kept { file: string; relPath: string; replaced?: string[]; indexed: boolean }

/** The first lines of the index CodeWorks writes: an existing README.md is replaced only when it starts with exactly these. */
export const INDEX_HEAD = ['# Decisions', '', 'One short file per decision, kept with "Keep as decision" in CodeWorks.'].join('\n');

/** Writes one decision file (new, never over another) and refreshes the index. `root` is the project's real path. */
export function keepDecision(root: string, input: DecisionInput, session: string, now = new Date()): Kept {
  // A replace needs the folder to be there already: a refused replace makes nothing.
  const replaces = input.replaces ?? [];
  const notStanding = (f: string) => fail(400, `${f} is not a decision that stands, so it cannot be replaced.`);
  const dir = openDecisions(root, !replaces.length);
  if (!dir) throw notStanding(replaces[0]);
  try {
    if (replaces.length) {
      // Every file named must still stand; one that does not refuses the whole replace, and nothing is written.
      const all: DecisionMeta[] = [];
      const replacedBy = new Map<string, string>();
      collect(dir, root, all, replacedBy);
      for (const f of replaces) if (!all.some((m) => m.file === f && !replacedBy.has(m.file))) throw notStanding(f);
    }
    const date = today(now);
    const base = `${date}-${slugOf(input.question)}`;
    const text = renderDecision(input, { date, session });
    for (let n = 1; n < 100; n++) {
      const file = `${base}${n > 1 ? `-${n}` : ''}.md`;
      try { writeFileAt(dir, file, text); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; throw e; }
      return { file, relPath: path.join(DECISIONS_DIR, file), ...(replaces.length ? { replaced: replaces } : {}), indexed: writeIndexIn(dir, root) };
    }
    throw fail(409, 'Too many decisions with that name today.');
  } finally { dir.close(); }
}

/**
 * Rewrites README.md (the index) in the open folder. A README.md that is not the index CodeWorks wrote (it does not start
 * with INDEX_HEAD), or is a link, folder or anything but a plain file, is left exactly as it is (false). One that is not there is made.
 */
function writeIndexIn(dir: DirHandle, root: string): boolean {
  const all: DecisionMeta[] = [];
  const replacedBy = new Map<string, string>();
  collect(dir, root, all, replacedBy);
  const text = renderIndex(all, replacedBy);
  try {
    const cur = tryReadFileAt(dir, INDEX_NAME, MAX_FILE_BYTES);
    if (!cur.ok) return cur.reason === 'missing' ? writeFileAt(dir, INDEX_NAME, text) : false;
    if (!cur.data.toString('utf8').startsWith(INDEX_HEAD)) return false;
    return writeFileAt(dir, INDEX_NAME, text, { replace: true });
  } catch { return false; }
}

/** Rewrites the index of the project's decisions folder (false when there is none or README.md is not the index). */
export function writeIndex(root: string): boolean {
  const dir = openDecisions(root, false);
  if (!dir) return false;
  try { return writeIndexIn(dir, root); } finally { dir.close(); }
}
