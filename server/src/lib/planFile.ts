import crypto from 'node:crypto';
import path from 'node:path';
import {
  BadChange, HEADING, StaleIdea, bare, blank, cleanTitle, dayOf, detailLines, detailsOf, headingLine, insertBlock, join,
  isNote, mainPart, normDetails, oneLine, readNote, replaceLines, split, walk, wrapOf, type Doc, type Line,
} from './ideasFile.js';
import { owner } from './owner.js';

/**
 * The Plan window's two files, beside the Future ideas
 * list in <project>/.codeworks/plan/: board.md (milestones, and the Planned, Building and Done cards) and
 * requirements.md (numbered requirements Claude checks the work against). Markdown in the shape of ideas.md, read and
 * changed on the same line machinery (lib/ideasFile.ts): tolerant of CRLF, a BOM, a missing or empty file and hand
 * edits; "# " sections it doesn't know are kept and named; headings in code blocks and HTML comments are text; a block
 * opened by hand and never closed is read as text and reported (`stray`), and a change that would close it is refused.
 * Every change is applied to the text as it is now, aimed at an item by its place and content (a key), read back before
 * it is written and refused (BadChange) unless every other card, milestone and requirement is left exactly as it was;
 * lines a change doesn't touch are written back byte for byte. Pure: no file is read or written here (services/plan.ts
 * does that).
 */

export type BoardColumn = 'planned' | 'building' | 'done';
export const BOARD_COLUMNS: readonly BoardColumn[] = ['planned', 'building', 'done'];
export type LinkKind = 'diagram' | 'file' | 'session';
export interface PlanLink { kind: LinkKind; target: string }
export interface Card {
  key: string;
  title: string;
  /** The note line as written, without the _ or * around it (its milestone part included); '' when there is none. */
  note: string;
  by: string | null;
  added: string | null;
  kept: string | null;
  size: string | null;
  milestone: string | null;
  links: PlanLink[];
  details: string;
  /** Filled in by services/plan.ts: the requirements that link to this card. */
  requirements: string[];
}
export interface Milestone { key: string; title: string; due: string | null; note: string; details: string }
export type ReqStatus = 'met' | 'not met' | 'unclear';
export interface Requirement {
  key: string;
  id: string | null;
  title: string;
  status: ReqStatus | null;
  checked: string | null;
  reason: string;
  features: string[];
  details: string;
  /** Filled in by services/plan.ts: feature titles that match no card and no idea. */
  missing: string[];
}
export interface Notice {
  loose: { lines: number; where: string; first: string } | null;
  stray: { line: number; kind: 'code' | 'comment'; text: string; count: number; where: string | null } | null;
  other: string[];
}
export interface BoardRead { milestones: Milestone[]; planned: Card[]; building: Card[]; done: Card[]; notice: Notice }
export interface RequirementsRead { items: Requirement[]; notice: Notice }

export interface CardFields { title: string; details?: string; size?: string; milestone?: string; links?: PlanLink[] }
export interface MilestoneFields { title: string; due?: string; details?: string }
export interface RequirementFields { title: string; details?: string; features?: string[] }
/** A card on the board, as the window saw it: its column, its place there (0 is first) and its key. */
export interface BoardAt { column: BoardColumn; index: number; key: string }
export interface ItemAt { index: number; key: string }

export type BoardChange =
  | { op: 'card.add'; column: BoardColumn; fields: CardFields }
  | { op: 'card.edit'; at: BoardAt; fields: CardFields }
  | { op: 'card.remove'; at: BoardAt }
  | { op: 'card.move'; at: BoardAt; to: BoardColumn; index: number }
  /** A card's whole section (from cardFromIdea), put in at `index` of `column` as given. */
  | { op: 'card.insert'; column: BoardColumn; index: number; section: string }
  | { op: 'milestone.add'; fields: MilestoneFields }
  | { op: 'milestone.edit'; at: ItemAt; fields: MilestoneFields }
  | { op: 'milestone.remove'; at: ItemAt }
  | { op: 'milestone.move'; at: ItemAt; dir: 'up' | 'down' };

export type RequirementsChange =
  | { op: 'req.add'; fields: RequirementFields }
  | { op: 'req.edit'; at: ItemAt; fields: RequirementFields }
  | { op: 'req.remove'; at: ItemAt }
  | { op: 'req.move'; at: ItemAt; dir: 'up' | 'down' }
  /** A card or idea was renamed: its "- Feature:" lines follow it. */
  | { op: 'features.rename'; from: string; to: string };

export interface ReadOptions {
  /** The project's folder: an absolute link path inside it is shown relative to it. */
  project?: string;
}

/** The item a change is aimed at isn't there as the window saw it: nothing is changed (409). */
export class StalePlan extends StaleIdea {}

export const LIMITS = { title: 200, size: 80, details: 20_000, milestone: 200, link: 500, links: 30, features: 50 } as const;

const STALE = 'That changed or moved on disk meanwhile (Claude may have edited the plan), so nothing was changed. The window now shows it as it is.';
const UNSAFE = "That change wouldn't read back the way it should (hand edits in the file get in its way), so nothing was changed. Ask Claude to make it in the file.";

/** A size or milestone a note line can't hold as typed: it would read back as something else. */
const NOT_IN_NOTE = 'That size or milestone can\'t be kept in the card\'s note line as typed: a " · " in it, a "Milestone:" or "Size:" at its start, or a _ or * at its end would read as something else. Reword it.';
/** Details that would read back as the milestone's note line. */
const READS_AS_NOTE = 'The first line of those details is set wholly in _ or *, so with no due date above it, it would read as the milestone\'s note line. Reword it, or give the milestone a due date.';

/* ---------------- templates ---------------- */

/** What a new board.md starts as: how the file works (for Claude, and anyone reading it), then its four sections. */
export const boardTemplate = (): string => [
  '<!--',
  "The Plan board for this project, shown in CodeWorks' Plan window. Editing this file by hand is fine.",
  '- Milestones: one "## " heading each under "# Milestones", in order; an optional line under it: _Due 2026-11-15_.',
  '- Cards: one "## " heading each under "# Planned", "# Building" or "# Done", in order (the first is the most wanted).',
  `  Right under the heading, one note line: _Added 2026-10-30 by ${owner()} · about 2 hours · Milestone: First version_`,
  '  Then any links, one per line: "- Diagram: docs/diagrams/login.mmd", "- File: server/src/auth.ts", "- Session: cw-app-2".',
  '  Then the details.',
  '- Claude: when you start building a card, move its whole section under "# Building"; when it is built and tested, under',
  '  "# Done". Change nothing else in it. Ideas live in .codeworks/ideas.md (the board\'s Idea column), not here.',
  '- Earlier versions are kept in .codeworks/plan/history.',
  '-->',
  '',
  '# Milestones',
  '',
  '# Planned',
  '',
  '# Building',
  '',
  '# Done',
  '',
].join('\n');

/** What a new requirements.md starts as. */
export const requirementsTemplate = (): string => [
  '<!--',
  "Requirements for this project, shown in the Requirements tab of CodeWorks' Plan window. Editing by hand is fine.",
  '- One "## R<n>. <requirement>" heading each, numbered once and never renumbered (a new one takes the next number).',
  '- Under it, a status line that only Claude writes, when asked to check the work:',
  '  _Status: met · checked 2026-10-30 · <one line: why, naming the file that shows it>_   (met, not met or unclear)',
  '- Then "- Feature: <card title>" lines linking it to cards on the board, then the details.',
  '-->',
  '',
  '# Requirements',
  '',
].join('\n');

/* ---------------- the file's parts ---------------- */

interface Spec {
  /** The "# " sections of the file, in their order, as `bare` makes their titles. */
  kinds: readonly string[];
  /** How the window writes each one's heading. */
  titles: Record<string, string>;
  /** The kind the "## " headings before the first "# " heading are, when the file has no section of that kind (requirements). */
  topKind: string | null;
  /** What its items are, for messages ("cards", "requirements"). */
  noun: string;
}
const BOARD: Spec = {
  kinds: ['milestones', 'planned', 'building', 'done'],
  titles: { milestones: 'Milestones', planned: 'Planned', building: 'Building', done: 'Done' },
  topKind: null,
  noun: 'cards and milestones',
};
const REQS: Spec = { kinds: ['requirements'], titles: { requirements: 'Requirements' }, topKind: 'requirements', noun: 'requirements' };

interface PItem {
  /** The section kind it is in; null: a section the window doesn't show. */
  kind: string | null;
  title: string;
  start: number;
  contentEnd: number;
  end: number;
  key: string;
}
interface PSec { kind: string; at: number | null; title: string; end: number }
interface PDoc extends Doc {
  secs: PSec[];
  items: PItem[];
  outside: boolean[];
  strays: number[];
  opened: number[];
  loose: Notice['loose'];
  stray: Notice['stray'];
}

const keyOf = (texts: string[]) => crypto.createHash('sha1').update(texts.join('\n')).digest('hex').slice(0, 16);

function scan(text: string, spec: Spec): PDoc {
  const doc = split(text);
  const L = doc.lines;
  const heads: Array<{ at: number; level: number; title: string }> = [];
  const outside: boolean[] = [];
  const { strays, opened } = walk(L.map((l) => l.text), (t, i, out) => {
    outside[i] = out;
    const h = out ? HEADING.exec(t) : null;
    if (h) heads.push({ at: i, level: h[1].length, title: cleanTitle(h[2] ?? '') });
  });
  const tops = heads.filter((h) => h.level === 1);
  const taken = new Set<string>();
  const secs: PSec[] = [{ kind: 'top', at: null, title: '', end: tops[0]?.at ?? L.length }];
  tops.forEach((h, k) => {
    const b = bare(mainPart(h.title));
    const kind = spec.kinds.includes(b) && !taken.has(b) ? b : 'other';
    if (kind !== 'other') taken.add(kind);
    secs.push({ kind, at: h.at, title: h.title, end: tops[k + 1]?.at ?? L.length });
  });
  // "## " headings before any "# " one are the list itself in a file that has no heading for it (requirements only).
  if (spec.topKind && !taken.has(spec.topKind) && heads.some((h) => h.level === 2 && h.at < secs[0].end)) secs[0].kind = spec.topKind;
  const items: PItem[] = [];
  let si = 0;
  heads.forEach((h, k) => {
    if (h.level !== 2) return;
    const end = heads[k + 1]?.at ?? L.length;
    while (si + 1 < secs.length && secs[si + 1].at! < h.at) si++;
    const sk = secs[si].kind;
    let contentEnd = end;
    while (contentEnd > h.at + 1 && blank(L[contentEnd - 1])) contentEnd--;
    items.push({ kind: spec.kinds.includes(sk) ? sk : null, title: h.title, start: h.at, contentEnd, end, key: keyOf(L.slice(h.at, contentEnd).map((l) => l.text)) });
  });
  let loose: Notice['loose'] = null;
  // "## " headings above the first "# " section are in no list (a list in the file has its own heading), so they show
  // nowhere: counted, from the first of them, so the window can say so.
  if (secs[0].kind === 'top') {
    const first = heads.find((h) => h.level === 2 && h.at < secs[0].end);
    for (let i = first?.at ?? secs[0].end; i < secs[0].end; i++) {
      if (!outside[i] || blank(L[i])) continue;
      loose ??= { lines: 0, where: 'the top of the file', first: L[i].text.trim().slice(0, 160) };
      loose.lines++;
    }
  }
  for (const sec of secs) {
    if (!spec.kinds.includes(sec.kind)) continue;
    const from = (sec.at ?? -1) + 1;
    const to = Math.min(sec.end, heads.find((h) => h.level === 2 && h.at >= from)?.at ?? sec.end);
    for (let i = from; i < to; i++) {
      if (!outside[i] || blank(L[i])) continue;
      loose ??= { lines: 0, where: sec.title || 'the top of the file', first: L[i].text.trim().slice(0, 160) };
      loose.lines++;
    }
  }
  const stray = strays.length ? strayAt(L, items, strays, strays[0]) : null;
  return { ...doc, secs, items, outside, strays, opened, loose, stray };
}

function strayAt(lines: Line[], items: PItem[], strays: number[], at: number): NonNullable<Notice['stray']> {
  const t = lines[at].text.trim();
  return { line: at + 1, kind: t.startsWith('<') ? 'comment' : 'code', text: t.slice(0, 160), count: strays.length, where: items.find((it) => it.start < at && at < it.end)?.title ?? null };
}

const noticeOf = (p: PDoc): Notice => ({ loose: p.loose, stray: p.stray, other: p.secs.filter((s) => s.kind === 'other').map((s) => s.title) });
const itemsOf = (p: PDoc, kind: string) => p.items.filter((i) => i.kind === kind);

/** Read again after lines were taken out or put in: the same lines keep saying where they were in the file (Line.was). */
function rescan(p: PDoc, spec: Spec): PDoc {
  const q = scan(join(p), spec);
  q.lines.forEach((l, i) => { if (p.lines[i]?.text === l.text) l.was = p.lines[i].was; });
  return q;
}

/* ---------------- notes ---------------- */

/** A line set wholly in _ or *. */
function isWrapped(text: string): boolean {
  const s = text.trim();
  return s.length >= 2 && (s[0] === '_' || s[0] === '*') && (s.endsWith('_') || s.endsWith('*')) && !!wrapOf(s).inner.trim();
}

const MILESTONE_NOTE = /^[_*]{0,2}[ \t]*milestone[ \t]*:/i;

/**
 * Is this line a card's note? The same lines ideas.md takes for an idea's (ideasFile's isNote, so a note moves between
 * the two files and stays a note), or one that starts "Milestone:". `rightUnder`: it is the line right under the heading,
 * where a note may stand without its _ or *; after blank lines it must be set in them. Any other line set in _ or *
 * ("_This one is urgent_", "**Why:** because **reasons**") is the details', and is never rewritten as a note.
 */
function isCardNote(text: string, rightUnder: boolean): boolean {
  if (isNote(text, !rightUnder)) return true;
  return MILESTONE_NOTE.test(text.trim()) && (rightUnder || isWrapped(text));
}

/**
 * Where a note's parts are: split as ideasFile's noteParts splits them (at each "·" with a space or tab on both sides),
 * each part from its first character to its last that isn't a space.
 */
function noteSpans(inner: string): Array<{ from: number; to: number }> {
  const spans: Array<{ from: number; to: number }> = [];
  const blankAt = (k: number) => inner[k] === ' ' || inner[k] === '\t';
  let start = 0;
  for (let i = inner.indexOf('·'); i >= 0; i = inner.indexOf('·', i + 1)) {
    if (i > start && blankAt(i - 1) && blankAt(i + 1)) {
      let e = i;
      while (e > start && /\s/.test(inner[e - 1])) e--;
      spans.push({ from: start, to: e });
      start = i + 1;
      while (start < inner.length && /\s/.test(inner[start])) start++;
    }
  }
  spans.push({ from: start, to: inner.length });
  return spans;
}

/** The note without part `k`: the " · " before it goes with it (or the one after it, for the first part). */
function withoutPart(inner: string, spans: Array<{ from: number; to: number }>, k: number): string {
  if (spans.length === 1) return '';
  return k > 0 ? inner.slice(0, spans[k - 1].to) + inner.slice(spans[k].to) : inner.slice(spans[1].from);
}

const MILESTONE_PART = /^milestone[ \t]*:[ \t]*(.*)$/is;
const DUE_PART = /^due[ \t]*:?[ \t]*(\d{4}-\d{2}-\d{2})$/i;
const CHECKED_PART = /^checked[ \t]+(?:on[ \t]+)?(\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2})?)$/i;

/** The first part that matches `re`, and the note without it. */
function partOf(inner: string, re: RegExp): { k: number; m: RegExpExecArray | null; rest: string } {
  const spans = noteSpans(inner);
  for (let k = 0; k < spans.length; k++) {
    const m = re.exec(inner.slice(spans[k].from, spans[k].to));
    if (m) return { k, m, rest: withoutPart(inner, spans, k) };
  }
  return { k: -1, m: null, rest: inner };
}

/** The note with its milestone part set to `m` ('' takes it off), everything else as written. */
function setMilestone(inner: string, m: string): string {
  const spans = noteSpans(inner);
  for (let k = 0; k < spans.length; k++) {
    if (!MILESTONE_PART.test(inner.slice(spans[k].from, spans[k].to))) continue;
    if (!m) return withoutPart(inner, spans, k);
    return inner.slice(0, spans[k].from) + `Milestone: ${m}` + inner.slice(spans[k].to);
  }
  if (!m) return inner;
  return inner ? `${inner} · Milestone: ${m}` : `Milestone: ${m}`;
}

/* ---------------- reading items ---------------- */

const LINK = /^ {0,3}[-*+][ \t]+(diagram|file|session)[ \t]*:(.*)$/is;
const FEATURE = /^ {0,3}[-*+][ \t]+feature[ \t]*:(.*)$/is;
const STATUS = /^status[ \t]*:[ \t]*(.*)$/is;
/** "## R3. Title" (and "R3:", "R3 - "), or "## 3. Title" / "3) Title"; a space after the "." or ")": "## 3.5 second load" has no number. */
const REQ_R = /^R(\d{1,9})(?:[.:](?=[ \t]|$)|[ \t]+[-–—])[ \t]*(.*)$/is;
const REQ_N = /^(\d{1,9})[.)](?=[ \t]|$)[ \t]*(.*)$/s;

/** A link's target as shown: a "./" taken off; an absolute path inside the project shown relative to it. */
export function normTarget(kind: LinkKind, raw: string, project?: string): string {
  let t = oneLine(raw);
  if (kind === 'session') return t;
  while (t.startsWith('./')) t = t.slice(2);
  if (project && path.isAbsolute(t)) {
    const rel = path.relative(project, t);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) t = rel;
  }
  return t;
}

const KIND_LABEL: Record<LinkKind, string> = { diagram: 'Diagram', file: 'File', session: 'Session' };

/** Where a card's or milestone's parts are: its note line, its first line after the note's links (or features), and its details. */
interface Layout { noteAt: number | null; listAt: number; bodyAt: number }

/** What a kind of item takes for its note line: the text of the first line that isn't blank, and is it right under the heading? */
type NoteTest = (text: string, rightUnder: boolean) => boolean;

/** The note line: the first line after the heading that isn't blank, if `test` takes it for one. */
function noteLineOf(p: PDoc, it: PItem, test: NoteTest): number | null {
  let i = it.start + 1;
  while (i < it.contentEnd && blank(p.lines[i])) i++;
  return i < it.contentEnd && p.outside[i] && test(p.lines[i].text, i === it.start + 1) ? i : null;
}

/** The list lines right after the note (or the heading): links on a card, features on a requirement. */
function layoutOf(p: PDoc, it: PItem, re: RegExp | null, test: NoteTest): Layout {
  const noteAt = noteLineOf(p, it, test);
  const listAt = noteAt === null ? it.start + 1 : noteAt + 1;
  let j = listAt;
  if (re) while (j < it.contentEnd && p.outside[j] && re.exec(p.lines[j].text)?.[re === LINK ? 2 : 1].trim()) j++;
  return { noteAt, listAt, bodyAt: j };
}

const cardLayout = (p: PDoc, it: PItem) => layoutOf(p, it, LINK, isCardNote);
const milestoneLayout = (p: PDoc, it: PItem) => layoutOf(p, it, null, isWrapped);

const innerAt = (p: PDoc, at: number | null) => (at === null ? '' : wrapOf(p.lines[at].text).inner.trim());
const textsOf = (p: PDoc, from: number, to: number) => p.lines.slice(from, to).map((l) => l.text);

function readCard(p: PDoc, it: PItem, o: ReadOptions): Card {
  const lay = cardLayout(p, it);
  const note = innerAt(p, lay.noteAt);
  const ms = partOf(note, MILESTONE_PART);
  const info = note ? readNote(ms.rest) : null;
  const links: PlanLink[] = [];
  for (let j = lay.listAt; j < lay.bodyAt; j++) {
    const m = LINK.exec(p.lines[j].text)!;
    const kind = m[1].toLowerCase() as LinkKind;
    links.push({ kind, target: normTarget(kind, m[2], o.project) });
  }
  return {
    key: it.key, title: it.title, note,
    by: info?.by ?? null, added: info?.added ?? null, kept: info?.kept ?? null, size: info?.size ?? null,
    milestone: ms.m ? oneLine(ms.m[1]) || null : null,
    links, details: detailsOf(textsOf(p, lay.bodyAt, it.contentEnd)), requirements: [],
  };
}

function readMilestone(p: PDoc, it: PItem): Milestone {
  const lay = milestoneLayout(p, it);
  const inner = innerAt(p, lay.noteAt);
  const due = partOf(inner, DUE_PART);
  return { key: it.key, title: it.title, due: due.m ? due.m[1] : null, note: due.rest, details: detailsOf(textsOf(p, lay.bodyAt, it.contentEnd)) };
}

/** A requirement's heading: its number as written ("R3. ", "3) "), its id ("R3") and its title. */
function reqHeading(title: string): { prefix: string; id: string | null; title: string } {
  const m = REQ_R.exec(title) ?? REQ_N.exec(title);
  if (!m) return { prefix: '', id: null, title };
  return { prefix: title.slice(0, title.length - m[2].length), id: `R${Number(m[1])}`, title: m[2] };
}

const isStatus: NoteTest = (text) => isWrapped(text) && STATUS.test(wrapOf(text).inner.trim());

function readRequirement(p: PDoc, it: PItem): Requirement {
  const lay = layoutOf(p, it, FEATURE, isStatus);
  const h = reqHeading(it.title);
  let status: ReqStatus | null = null;
  let checked: string | null = null;
  const reason: string[] = [];
  if (lay.noteAt !== null) {
    const inner = innerAt(p, lay.noteAt);
    const spans = noteSpans(inner);
    spans.forEach((s, k) => {
      const part = inner.slice(s.from, s.to);
      if (k === 0) {
        const word = (STATUS.exec(part)?.[1] ?? '').trim();
        const w = word.toLowerCase().replace(/\s+/g, ' ');
        if (w === 'met' || w === 'not met' || w === 'unclear') status = w;
        else { status = 'unclear'; if (word) reason.push(word); }
        return;
      }
      const c = checked === null ? CHECKED_PART.exec(part) : null;
      if (c) { checked = c[1]; return; }
      if (part.trim()) reason.push(part);
    });
  }
  const features: string[] = [];
  for (let j = lay.listAt; j < lay.bodyAt; j++) features.push(oneLine(FEATURE.exec(p.lines[j].text)![1]));
  return { key: it.key, id: h.id, title: h.title, status, checked, reason: reason.join(' · '), features, details: detailsOf(textsOf(p, lay.bodyAt, it.contentEnd)), missing: [] };
}

/* ---------------- reading the files ---------------- */

function boardOf(p: PDoc, o: ReadOptions): BoardRead {
  const cards = (c: BoardColumn) => itemsOf(p, c).map((it) => readCard(p, it, o));
  return { milestones: itemsOf(p, 'milestones').map((it) => readMilestone(p, it)), planned: cards('planned'), building: cards('building'), done: cards('done'), notice: noticeOf(p) };
}

/** The board in board.md's text (null: there is no file yet). */
export function readBoard(text: string | null, o: ReadOptions = {}): BoardRead {
  return boardOf(scan(text ?? '', BOARD), o);
}

/** The requirements in requirements.md's text (null: there is no file yet). */
export function readRequirements(text: string | null): RequirementsRead {
  const p = scan(text ?? '', REQS);
  return { items: itemsOf(p, 'requirements').map((it) => readRequirement(p, it)), notice: noticeOf(p) };
}

/** Does this text read as a board (one of its four sections at least, no stray block)? Why not, when it doesn't. */
export function boardProblem(text: string): string | null {
  const p = scan(text, BOARD);
  if (!p.secs.some((s) => BOARD.kinds.includes(s.kind))) return "That file doesn't read as a Plan board: it has none of the sections # Milestones, # Planned, # Building or # Done.";
  if (p.stray) return `That file has a ${p.stray.kind === 'code' ? 'code block (```)' : 'comment (<!--)'} opened and never closed at line ${p.stray.line} ("${p.stray.text}"), so it isn't loaded. Close it, then load it again.`;
  return null;
}

/** Does this text read as requirements (a "# Requirements" section, no stray block)? Why not, when it doesn't. */
export function requirementsProblem(text: string): string | null {
  const p = scan(text, REQS);
  if (!p.secs.some((s) => s.kind === 'requirements' && s.at !== null)) return "That file doesn't read as a requirements list: it has no # Requirements section.";
  if (p.stray) return `That file has a ${p.stray.kind === 'code' ? 'code block (```)' : 'comment (<!--)'} opened and never closed at line ${p.stray.line} ("${p.stray.text}"), so it isn't loaded. Close it, then load it again.`;
  return null;
}

/* ---------------- the moves between ideas.md and board.md ---------------- */

/** A section's lines, each with its own line ending (a section keeps them as it moves), without blank ones at the end. */
const sectionLines = (section: string): Line[] => {
  const t = split(section).lines;
  while (t.length && blank(t[t.length - 1])) t.pop();
  return t;
};
const sectionText = (lines: Line[]) => lines.map((l) => l.text + l.eol).join('');

/** The first line after the heading that isn't blank, if it is a card's note line (as noteLineOf finds it in a file). */
function noteIndex(lines: Line[]): number | null {
  let i = 1;
  while (i < lines.length && blank(lines[i])) i++;
  return i < lines.length && isCardNote(lines[i].text, i === 1) ? i : null;
}

/**
 * An idea's section (heading, note line, details: ideaSection) as a card's: exactly as written. Refused (BadChange) when
 * its first line is one the board would read as carrying a milestone (a "Milestone:" line, or a Milestone part in its
 * note): moving the card back takes the milestone part off, so that text would be lost, and a move between the files
 * has no undo. Wording it another way is the idea's owner's to do; nothing here rewrites it.
 */
export function cardFromIdea(section: string): string {
  const lines = sectionLines(section);
  const n = noteIndex(lines);
  if (n !== null && partOf(wrapOf(lines[n].text).inner.trim(), MILESTONE_PART).m) {
    throw new BadChange(`"${lines[0].text.replace(/^[ \t]*#+[ \t]*/, '').trim()}" can't move to the board as it is: its line "${lines[n].text.trim().slice(0, 160)}" would read as the card's milestone, and that text would be lost when the card moves back. Reword that line, then move it.`);
  }
  return sectionText(lines);
}

/**
 * A card's section as an idea's: as written, its note's milestone part taken off (the note line too when that was all
 * it said, with the blank lines above it). `group`: back to Claude's suggestions when its note says Claude suggested it
 * and it was never kept, else the owner's list.
 */
export function ideaFromCard(section: string): { section: string; group: 'mine' | 'suggested' } {
  const lines = sectionLines(section);
  const n = noteIndex(lines);
  let rest = '';
  if (n !== null) {
    const w = wrapOf(lines[n].text);
    rest = setMilestone(w.inner, '');
    if (rest === w.inner) { /* no milestone part: the line stays as written */ } else if (rest.trim()) lines[n] = { ...lines[n], text: w.lead + rest + w.trail };
    else lines.splice(1, n);
  }
  const info = rest.trim() ? readNote(rest.trim()) : null;
  const suggested = !!info?.head && /^suggested\b/i.test(info.head) && !info.kept;
  return { section: sectionText(lines), group: suggested ? 'suggested' : 'mine' };
}

/** The section of the card `at` names, as written; StalePlan when it changed or moved since. */
export function cardSection(text: string | null, at: BoardAt): string {
  const p = scan(text ?? '', BOARD);
  const it = locate(p, at.column, at);
  return sectionText(p.lines.slice(it.start, it.contentEnd));
}

/** The key a section gets once it is in a file (its lines, without blank ones at the end). */
export const sectionKey = (section: string) => keyOf(sectionLines(section).map((l) => l.text));

/* ---------------- changes ---------------- */

function locate(p: PDoc, kind: string, at: ItemAt): PItem {
  const it = itemsOf(p, kind)[at.index];
  if (!it || it.key !== at.key) throw new StalePlan(STALE);
  return it;
}

/** Take an item out, with the blank lines after it; one that ended the file takes the blank lines before it too. */
function cut(doc: Doc, it: PItem) {
  doc.lines.splice(it.start, it.end - it.start);
  if (it.start === doc.lines.length) while (blank(doc.lines[doc.lines.length - 1])) doc.lines.pop();
}

/** Put `block` in at `index` of `kind`'s items (past the end: last), making the section where the spec orders it when there is none. */
function putAt(p: PDoc, spec: Spec, kind: string, index: number, block: Line[], moved = false) {
  const its = itemsOf(p, kind);
  if (index < its.length) { insertBlock(p, its[index].start, block, moved); return; }
  if (its.length) { insertBlock(p, its[its.length - 1].contentEnd, block, moved); return; }
  const sec = p.secs.find((s) => s.kind === kind);
  if (sec) {
    let e = sec.end;
    const top = sec.at ?? -1;
    while (e > top + 1 && blank(p.lines[e - 1])) e--;
    insertBlock(p, e, block, moved);
    return;
  }
  const order = spec.kinds.indexOf(kind);
  const after = p.secs.find((s) => s.at !== null && spec.kinds.indexOf(s.kind) > order);
  insertBlock(p, after ? after.at! : p.lines.length, [{ text: `# ${spec.titles[kind]}`, eol: p.eol }, { text: '', eol: p.eol }].concat(block), moved);
}

/** Two items trade places; the blank lines and any heading between them stay where they are. */
function swap(p: PDoc, a: PItem, b: PItem) {
  replaceLines(p, a.start, b.contentEnd - a.start, p.lines.slice(b.start, b.contentEnd).concat(p.lines.slice(a.contentEnd, b.start), p.lines.slice(a.start, a.contentEnd)));
}

const line = (p: Doc, text: string): Line => ({ text, eol: p.eol });
const detailsRead = (details: string) => detailsOf(detailLines(details));

interface CardF { title: string; details: string; size: string; milestone: string | undefined; links: PlanLink[] | undefined }

function cardFields(f: CardFields, o: ReadOptions): CardF {
  const title = oneLine(String(f?.title ?? ''));
  if (!title) throw new BadChange('A card needs a title.');
  const links = f.links === undefined ? undefined : (Array.isArray(f.links) ? f.links : []).map((l) => {
    const kind = String(l?.kind ?? '').toLowerCase() as LinkKind;
    if (!Object.hasOwn(KIND_LABEL, kind)) throw new BadChange('A link is a diagram, a file or a session.');
    const target = normTarget(kind, String(l?.target ?? ''), o.project);
    if (!target) throw new BadChange('A link needs a path or a session name.');
    return { kind, target };
  });
  return { title, details: normDetails(String(f.details ?? '')), size: oneLine(String(f.size ?? '')), milestone: f.milestone === undefined ? undefined : oneLine(String(f.milestone)), links };
}

function cardLimits(f: CardF, sets: { title: boolean; details: boolean; size: boolean; milestone: boolean; links: boolean }) {
  if (sets.title && f.title.length > LIMITS.title) throw new BadChange(`A title can be at most ${LIMITS.title} characters.`);
  if (sets.size && f.size.length > LIMITS.size) throw new BadChange(`The size can be at most ${LIMITS.size} characters.`);
  if (sets.details && f.details.length > LIMITS.details) throw new BadChange(`The details can be at most ${LIMITS.details} characters.`);
  if (sets.milestone && (f.milestone ?? '').length > LIMITS.milestone) throw new BadChange(`A milestone's name can be at most ${LIMITS.milestone} characters.`);
  if (sets.links && f.links) {
    if (f.links.length > LIMITS.links) throw new BadChange(`A card can have at most ${LIMITS.links} links.`);
    if (f.links.some((l) => l.target.length > LIMITS.link)) throw new BadChange(`A link can be at most ${LIMITS.link} characters.`);
  }
}

const linkLine = (l: PlanLink) => `- ${KIND_LABEL[l.kind]}: ${l.target}`;

/** What an item should read as once a change is written: one it isn't aimed at by its key, the one it writes as read alone. */
type Expect = string | { read: unknown };
interface Before { lists: Record<string, string[]>; hidden: string[]; other: string[]; loose: Notice['loose']; strays: ReadonlySet<number>; strayAt(was: number): NonNullable<Notice['stray']> }
interface Planned { text: string; lines: Line[]; lists: Record<string, Expect[]> }

function beforeOf(p: PDoc, spec: Spec): Before {
  const read = p.lines.slice();
  return {
    lists: Object.fromEntries(spec.kinds.map((k) => [k, itemsOf(p, k).map((i) => i.key)])),
    hidden: p.items.filter((i) => i.kind === null).map((i) => i.key),
    other: noticeOf(p).other, loose: p.loose, strays: new Set(p.strays),
    strayAt: (was) => strayAt(read, p.items, p.strays, was),
  };
}

/** How an item reads alone, under its section's heading: what readBack holds the item a change writes to. */
function alone(spec: Spec, kind: string, block: string[], o: ReadOptions): unknown {
  const p = scan(`# ${spec.titles[kind]}\n\n${block.join('\n')}\n`, spec);
  const it = itemsOf(p, kind)[0];
  if (!it || itemsOf(p, kind).length !== 1) throw new BadChange(UNSAFE);
  return strip(readItem(p, kind, it, o));
}

function readItem(p: PDoc, kind: string, it: PItem, o: ReadOptions): Card | Milestone | Requirement {
  return kind === 'milestones' ? readMilestone(p, it) : kind === 'requirements' ? readRequirement(p, it) : readCard(p, it, o);
}

/** An item without its key (which names its exact text, and so its place in no file in particular). */
const strip = (x: Card | Milestone | Requirement) => { const { key: _key, ...rest } = x; return rest; };

/**
 * Read a change's text back and refuse it (BadChange: nothing is written) unless it reads as intended: every item it
 * isn't aimed at keeps its key, its section and its place (items in sections the window doesn't show too); each item it
 * writes reads as it does alone; the sections the window doesn't show and the loose text are the same. A refusal names
 * a block opened by hand and never closed only when that block is to blame (as ideasFile's readBack).
 */
function readBack(spec: Spec, planned: Planned, before: Before, o: ReadOptions) {
  const q = scan(planned.text, spec);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const got = Object.fromEntries(spec.kinds.map((k) => [k, itemsOf(q, k)]));
  const others = spec.kinds.every((k) => got[k].length === planned.lists[k].length && got[k].every((it, i) => typeof planned.lists[k][i] !== 'string' || it.key === planned.lists[k][i]))
    && same(q.items.filter((i) => i.kind === null).map((i) => i.key), before.hidden)
    && same(noticeOf(q).other, before.other) && same(q.loose, before.loose);
  if (others && spec.kinds.every((k) => got[k].every((it, i) => {
    const w = planned.lists[k][i];
    return typeof w === 'string' || same(strip(readItem(q, k, it, o)), w.read);
  }))) return;
  const opens = others ? undefined : q.opened.find((i) => {
    const l = planned.lines[i];
    return l?.was !== undefined && l.text === q.lines[i].text && before.strays.has(l.was);
  });
  if (opens === undefined) throw new BadChange(UNSAFE);
  const s = before.strayAt(planned.lines[opens].was!);
  const what = s.kind === 'code' ? 'a code block (```)' : 'a comment (<!--)';
  const where = `line ${s.line}${s.where !== null ? `, in "${s.where}"` : ''} ("${s.text}")`;
  const more = s.count > 1 ? `, and ${s.count - 1} more ${s.count === 2 ? 'line' : 'lines'} like it` : '';
  throw new BadChange(`That change would hide other ${spec.noun}, so nothing was changed: ${what} in the file was opened by hand and never closed, at ${where}${more}. Close ${s.count > 1 ? 'them' : 'it'} in the file (or ask Claude to), then try again.`);
}

/** Set up a change: the text (a template when there is none), its lines marked with where they were, and the file as read. */
function begin(text: string | null, spec: Spec, template: () => string) {
  const p = scan(text === null || !text.trim() ? template() : text, spec);
  p.lines.forEach((l, i) => { l.was = i; });
  return { p, before: beforeOf(p, spec) };
}

const lists = (before: Before, set: Record<string, Expect[]> = {}): Record<string, Expect[]> => ({ ...before.lists, ...set });
const without = <T>(l: T[], at: number) => l.filter((_, i) => i !== at);
const withAt = <T>(l: T[], at: number, v: T) => { const c = l.slice(); c.splice(at, 0, v); return c; };

/**
 * Apply one change to board.md as it is now (`text`; null when there is none) and return the new text. Throws
 * StalePlan when the item aimed at changed or moved meanwhile, BadChange when the change can't be made as asked or
 * wouldn't read back as intended.
 */
export function changeBoard(text: string | null, change: BoardChange, now = new Date(), o: ReadOptions = {}): string {
  const { p, before } = begin(text, BOARD, boardTemplate);
  const planned = applyBoard(p, change, dayOf(now), before, o);
  readBack(BOARD, planned, before, o);
  return planned.text;
}

const index = (n: number) => {
  if (!Number.isInteger(n) || n < 0) throw new BadChange('index must be a place in the column.');
  return n;
};

function applyBoard(p: PDoc, change: BoardChange, today: string, before: Before, o: ReadOptions): Planned {
  const done = (q: PDoc, set: Record<string, Expect[]>): Planned => ({ text: join(q), lines: q.lines, lists: lists(before, set) });
  switch (change.op) {
    case 'card.add': {
      if (!BOARD_COLUMNS.includes(change.column)) throw new BadChange('column must be planned, building or done.');
      const f = cardFields(change.fields, o);
      cardLimits(f, { title: true, details: true, size: true, milestone: true, links: true });
      const note = [`Added ${today} by ${owner()}`, f.size, f.milestone ? `Milestone: ${f.milestone}` : ''].filter(Boolean).join(' · ');
      const d = detailLines(f.details);
      const block = [headingLine(f.title), `_${note}_`, ...(f.links ?? []).map(linkLine)].concat(d.length ? [''] : [], d);
      putAt(p, BOARD, change.column, Infinity, block.map((t) => line(p, t)));
      const read = alone(BOARD, change.column, block, o) as Card;
      checkCard(read, { title: f.title, details: detailsRead(f.details), size: f.size || null, milestone: f.milestone || null, links: f.links ?? [], by: owner(), added: today, kept: null });
      return done(p, { [change.column]: [...before.lists[change.column], { read }] });
    }
    case 'card.edit': {
      const it = locate(p, change.at.column, change.at);
      const cur = readCard(p, it, o);
      const f = cardFields(change.fields, o);
      const same = {
        title: f.title === oneLine(cur.title), size: f.size === oneLine(cur.size ?? ''), details: f.details === cur.details,
        milestone: f.milestone === undefined || f.milestone === (cur.milestone ?? ''),
        links: f.links === undefined || JSON.stringify(f.links) === JSON.stringify(cur.links),
      };
      cardLimits(f, { title: !same.title, size: !same.size, details: !same.details, milestone: !same.milestone, links: !same.links });
      const lay = cardLayout(p, it);
      let out: Line[] = [same.title ? p.lines[it.start] : { text: headingLine(f.title), eol: p.lines[it.start].eol || p.eol }];
      if (same.size && same.milestone && same.links) out = out.concat(p.lines.slice(it.start + 1, lay.bodyAt));
      else {
        let note: Line | null = lay.noteAt === null ? null : p.lines[lay.noteAt];
        if (!same.size || !same.milestone) {
          const w = lay.noteAt === null ? { lead: '_', inner: '', trail: '_' } : wrapOf(p.lines[lay.noteAt].text);
          let inner: string;
          if (same.size) inner = setMilestone(w.inner, f.milestone ?? '');
          else {
            // Who and when, wherever the milestone part stands ("Milestone: M · Added 2026-10-03 by Bob").
            const base = partOf(w.inner, MILESTONE_PART).rest;
            const spans = noteSpans(base);
            const first = base.slice(spans[0].from, spans[0].to);
            const head = /^(?:added|suggested)\b/i.test(first) ? first : '';
            const m = f.milestone ?? cur.milestone ?? '';
            // Without a "who and when" first, a size says "Size:": that is what makes the line a note (isCardNote).
            inner = [head, head ? f.size : f.size && `Size: ${f.size}`, m ? `Milestone: ${m}` : ''].filter(Boolean).join(' · ');
          }
          note = inner ? { text: w.lead + inner + w.trail, eol: lay.noteAt === null ? p.eol : p.lines[lay.noteAt].eol || p.eol } : null;
        }
        // A note stays where it stood, and a new one goes right under the heading. Every line after it stays as it is,
        // with nothing put between them, so taking the note off again gives back exactly what was there.
        if (note !== null) out = out.concat(lay.noteAt === null ? [] : p.lines.slice(it.start + 1, lay.noteAt), note);
        out = out.concat(same.links ? p.lines.slice(lay.listAt, lay.bodyAt) : (f.links ?? []).map((l) => line(p, linkLine(l))));
        // Nothing above details kept as written any more: a first line that would then read as a note or a link is kept from it.
        const next = same.details && out.length === 1 && lay.bodyAt < it.contentEnd ? p.lines[lay.bodyAt] : null;
        if (next && !blank(next) && (isCardNote(next.text, true) || LINK.test(next.text))) out.push(line(p, ''));
      }
      if (same.details) out = out.concat(p.lines.slice(lay.bodyAt, it.contentEnd));
      else if (f.details) out = out.concat(line(p, ''), detailLines(f.details).map((t) => line(p, t)));
      replaceLines(p, it.start, it.contentEnd - it.start, out);
      const read = alone(BOARD, change.at.column, out.map((l) => l.text), o) as Card;
      checkCard(read, {
        title: same.title ? cur.title : f.title, details: same.details ? cur.details : detailsRead(f.details),
        size: same.size ? cur.size : f.size || null, milestone: same.milestone ? cur.milestone : f.milestone || null,
        links: same.links ? cur.links : f.links!, by: cur.by, added: cur.added, kept: cur.kept,
      });
      const col = change.at.column;
      return done(p, { [col]: before.lists[col].map((k, i): Expect => (i === change.at.index ? { read } : k)) });
    }
    case 'card.remove': {
      const it = locate(p, change.at.column, change.at);
      cut(p, it);
      return done(p, { [change.at.column]: without(before.lists[change.at.column], change.at.index) });
    }
    case 'card.move': {
      if (!BOARD_COLUMNS.includes(change.to)) throw new BadChange('to must be planned, building or done.');
      const it = locate(p, change.at.column, change.at);
      const from = change.at.column;
      const rest = without(before.lists[from], change.at.index);
      const target = from === change.to ? rest : before.lists[change.to];
      const at = Math.min(index(change.index), target.length);
      if (from === change.to && at === change.at.index) return done(p, {});
      const block = p.lines.slice(it.start, it.contentEnd);
      cut(p, it);
      const q = rescan(p, BOARD);
      putAt(q, BOARD, change.to, at, block, true);
      const moved = withAt(target, at, it.key);
      return { text: join(q), lines: q.lines, lists: lists(before, from === change.to ? { [from]: moved } : { [from]: rest, [change.to]: moved }) };
    }
    case 'card.insert': {
      if (!BOARD_COLUMNS.includes(change.column)) throw new BadChange('column must be planned, building or done.');
      const block = sectionLines(String(change.section ?? ''));
      const texts = block.map((l) => l.text);
      const one = scan(texts.join('\n'), BOARD);
      if (one.items.length !== 1 || one.items[0].start !== 0 || one.secs.length !== 1) throw new BadChange('That is not one card (a "## " heading with its note and details).');
      const at = Math.min(index(change.index), before.lists[change.column].length);
      putAt(p, BOARD, change.column, at, block, true);
      return done(p, { [change.column]: withAt(before.lists[change.column], at, keyOf(texts)) });
    }
    case 'milestone.add': {
      const f = milestoneFields(change.fields);
      uniqueMilestone(p, f.title, -1);
      const block = milestoneBlock(f);
      putAt(p, BOARD, 'milestones', Infinity, block.map((t) => line(p, t)));
      const read = alone(BOARD, 'milestones', block, o) as Milestone;
      if (read.details !== detailsRead(f.details)) throw new BadChange(READS_AS_NOTE);
      return done(p, { milestones: [...before.lists.milestones, { read }] });
    }
    case 'milestone.edit': {
      const it = locate(p, 'milestones', change.at);
      const cur = readMilestone(p, it);
      const f = milestoneFields(change.fields, cur);
      const same = { title: f.title === oneLine(cur.title), due: f.due === (cur.due ?? ''), details: f.details === cur.details };
      if (!same.title) uniqueMilestone(p, f.title, change.at.index);
      const lay = milestoneLayout(p, it);
      let out: Line[] = [same.title ? p.lines[it.start] : { text: headingLine(f.title), eol: p.lines[it.start].eol || p.eol }];
      if (same.due) out = out.concat(p.lines.slice(it.start + 1, lay.bodyAt));
      else {
        const w = lay.noteAt === null ? { lead: '_', inner: '', trail: '_' } : wrapOf(p.lines[lay.noteAt].text);
        const d = partOf(w.inner, DUE_PART);
        let inner: string;
        if (d.m) { const spans = noteSpans(w.inner); inner = f.due ? w.inner.slice(0, spans[d.k].from) + `Due ${f.due}` + w.inner.slice(spans[d.k].to) : d.rest; } else inner = f.due ? (w.inner ? `Due ${f.due} · ${w.inner}` : `Due ${f.due}`) : w.inner;
        if (inner) out.push({ text: w.lead + inner + w.trail, eol: lay.noteAt === null ? p.eol : p.lines[lay.noteAt].eol || p.eol });
        if (same.details && lay.bodyAt < it.contentEnd && !blank(p.lines[lay.bodyAt]) && out.length > 1) out.push(line(p, ''));
      }
      if (same.details) out = out.concat(p.lines.slice(lay.bodyAt, it.contentEnd));
      else if (f.details) out = out.concat(line(p, ''), detailLines(f.details).map((t) => line(p, t)));
      // A rename: the cards' milestone parts follow it (one line each, so no line moves).
      const set: Record<string, Expect[]> = {};
      if (!same.title) {
        for (const c of BOARD_COLUMNS) {
          set[c] = itemsOf(p, c).map((ci) => {
            const card = readCard(p, ci, o);
            if (!sameName(card.milestone, cur.title)) return ci.key;
            const lay2 = cardLayout(p, ci);
            const w = wrapOf(p.lines[lay2.noteAt!].text);
            p.lines[lay2.noteAt!] = { ...p.lines[lay2.noteAt!], text: w.lead + setMilestone(w.inner, f.title) + w.trail, was: undefined };
            const read = alone(BOARD, c, textsOf(p, ci.start, ci.contentEnd), o) as Card;
            if (read.milestone !== f.title) throw new BadChange(UNSAFE);
            return { read };
          });
        }
      }
      replaceLines(p, it.start, it.contentEnd - it.start, out);
      const read = alone(BOARD, 'milestones', out.map((l) => l.text), o) as Milestone;
      if (read.details !== (same.details ? cur.details : detailsRead(f.details))) throw new BadChange(READS_AS_NOTE);
      if (read.title !== (same.title ? cur.title : f.title) || (read.due ?? '') !== f.due) throw new BadChange(UNSAFE);
      return done(p, { ...set, milestones: before.lists.milestones.map((k, i): Expect => (i === change.at.index ? { read } : k)) });
    }
    case 'milestone.remove': {
      const it = locate(p, 'milestones', change.at);
      const name = readMilestone(p, it).title;
      // One pass over the lines at the end: a note line changes in its place, and every line to go is only marked until
      // then, so no line moves while the cards are worked through.
      const gone = new Set<number>();
      for (let i = it.start; i < it.end; i++) gone.add(i);
      const set: Record<string, Expect[]> = {};
      for (const c of BOARD_COLUMNS) {
        set[c] = itemsOf(p, c).map((ci) => {
          const card = readCard(p, ci, o);
          if (!sameName(card.milestone, name)) return ci.key;
          const lay = cardLayout(p, ci);
          const w = wrapOf(p.lines[lay.noteAt!].text);
          const inner = setMilestone(w.inner, '');
          const texts = textsOf(p, ci.start, ci.contentEnd);
          const n = lay.noteAt! - ci.start;
          if (inner) texts[n] = w.lead + inner + w.trail; else texts.splice(1, n);
          if (inner) p.lines[lay.noteAt!] = { ...p.lines[lay.noteAt!], text: texts[n], was: undefined };
          else for (let i = 1; i <= n; i++) gone.add(ci.start + i);
          const read = alone(BOARD, c, texts, o) as Card;
          if (read.milestone !== null) throw new BadChange(UNSAFE);
          return { read };
        });
      }
      const endedFile = it.end === p.lines.length;
      p.lines = p.lines.filter((_, i) => !gone.has(i));
      if (endedFile) while (blank(p.lines[p.lines.length - 1])) p.lines.pop();
      return done(p, { ...set, milestones: without(before.lists.milestones, change.at.index) });
    }
    case 'milestone.move': return moveItem(p, before, 'milestones', change.at, change.dir, 'milestone');
  }
  throw new BadChange('Unknown change.');
}

/** A card a change wrote, as it reads back, against what was asked: a size or milestone that doesn't fit a note line says so. */
function checkCard(read: Card, want: Pick<Card, 'title' | 'details' | 'size' | 'milestone' | 'links' | 'by' | 'added' | 'kept'>) {
  if (read.size !== want.size || read.milestone !== want.milestone) throw new BadChange(NOT_IN_NOTE);
  if (read.title !== want.title || read.details !== want.details || JSON.stringify(read.links) !== JSON.stringify(want.links)) throw new BadChange(UNSAFE);
  if (read.by !== want.by || read.added !== want.added || read.kept !== want.kept) throw new BadChange(UNSAFE);
}

/** Does this read back as itself as a part of a note line ("… · <s>", in _ _)? */
const fitsNote = (s: string) => { const inner = `x · ${s}`; return noteSpans(inner).length === 2 && wrapOf(`_${inner}_`).inner === inner; };

const sameName = (a: string | null, b: string) => !!a && oneLine(a).toLowerCase() === oneLine(b).toLowerCase();

function moveItem(p: PDoc, before: Before, kind: string, at: ItemAt, dir: 'up' | 'down', noun: string): Planned {
  if (dir !== 'up' && dir !== 'down') throw new BadChange('dir must be up or down.');
  const it = locate(p, kind, at);
  const all = itemsOf(p, kind);
  const j = at.index + (dir === 'up' ? -1 : 1);
  const other = all[j];
  if (!other) throw new BadChange(dir === 'up' ? `That ${noun} is already first.` : `That ${noun} is already last.`);
  const [a, b] = dir === 'up' ? [other, it] : [it, other];
  swap(p, a, b);
  const order = [...before.lists[kind]];
  [order[at.index], order[j]] = [order[j], order[at.index]];
  return { text: join(p), lines: p.lines, lists: lists(before, { [kind]: order }) };
}

interface MilestoneF { title: string; due: string; details: string }
function milestoneFields(f: MilestoneFields, cur?: Milestone): MilestoneF {
  const title = oneLine(String(f?.title ?? ''));
  if (!title) throw new BadChange('A milestone needs a name.');
  const due = oneLine(String(f.due ?? ''));
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new BadChange('A due date is written YYYY-MM-DD.');
  const details = normDetails(String(f.details ?? ''));
  if ((!cur || title !== oneLine(cur.title)) && title.length > LIMITS.milestone) throw new BadChange(`A milestone's name can be at most ${LIMITS.milestone} characters.`);
  // Its cards carry the name in their note lines, so a name that can't stand there could never be given to a card.
  if ((!cur || title !== oneLine(cur.title)) && !fitsNote(title)) throw new BadChange('A milestone\'s name can\'t have a " · " in it, or end in _ or *: its cards keep the name in their note lines.');
  if ((!cur || details !== cur.details) && details.length > LIMITS.details) throw new BadChange(`The details can be at most ${LIMITS.details} characters.`);
  return { title, due, details };
}

function uniqueMilestone(p: PDoc, title: string, self: number) {
  if (itemsOf(p, 'milestones').some((it, i) => i !== self && sameName(it.title, title))) throw new BadChange(`There is already a milestone named "${title}".`);
}

function milestoneBlock(f: MilestoneF): string[] {
  const d = detailLines(f.details);
  return [headingLine(f.title), ...(f.due ? [`_Due ${f.due}_`] : [])].concat(d.length ? [''] : [], d);
}

/* ---------------- requirements ---------------- */

interface ReqF { title: string; details: string; features: string[] }
function reqFields(f: RequirementFields, cur?: Requirement): ReqF {
  const title = oneLine(String(f?.title ?? ''));
  if (!title) throw new BadChange('A requirement needs a title.');
  const features: string[] = [];
  for (const x of Array.isArray(f.features) ? f.features : []) {
    const t = oneLine(String(x ?? ''));
    if (t && !features.some((g) => sameName(g, t))) features.push(t);
  }
  const details = normDetails(String(f.details ?? ''));
  if ((!cur || title !== oneLine(cur.title)) && title.length > LIMITS.title) throw new BadChange(`A title can be at most ${LIMITS.title} characters.`);
  if ((!cur || details !== cur.details) && details.length > LIMITS.details) throw new BadChange(`The details can be at most ${LIMITS.details} characters.`);
  if (!cur || JSON.stringify(features) !== JSON.stringify(cur.features)) {
    if (features.length > LIMITS.features) throw new BadChange(`A requirement can link to at most ${LIMITS.features} features.`);
    if (features.some((t) => t.length > LIMITS.title)) throw new BadChange(`A feature's title can be at most ${LIMITS.title} characters.`);
  }
  return { title, details, features };
}

const featureLine = (t: string) => `- Feature: ${t}`;

/**
 * Apply one change to requirements.md as it is now (null: there is none) and return the new text. A title or details
 * edit takes the requirement's status line off (it was checked against the old words); a change of its features alone
 * keeps it. Throws StalePlan or BadChange as changeBoard does.
 */
export function changeRequirements(text: string | null, change: RequirementsChange, _now = new Date()): string {
  const { p, before } = begin(text, REQS, requirementsTemplate);
  const planned = applyReqs(p, change, before);
  readBack(REQS, planned, before, {});
  return planned.text;
}

function applyReqs(p: PDoc, change: RequirementsChange, before: Before): Planned {
  const K = 'requirements';
  const done = (set: Expect[]): Planned => ({ text: join(p), lines: p.lines, lists: lists(before, { [K]: set }) });
  switch (change.op) {
    case 'req.add': {
      const f = reqFields(change.fields);
      const max = itemsOf(p, K).reduce((m, it) => { const id = reqHeading(it.title).id; return id ? Math.max(m, Number(id.slice(1))) : m; }, 0);
      const d = detailLines(f.details);
      const block = [headingLine(`R${max + 1}. ${f.title}`), ...f.features.map(featureLine)].concat(d.length ? [''] : [], d);
      putAt(p, REQS, K, Infinity, block.map((t) => line(p, t)));
      const read = alone(REQS, K, block, {}) as Requirement;
      if (read.title !== f.title || read.details !== detailsRead(f.details) || JSON.stringify(read.features) !== JSON.stringify(f.features)) throw new BadChange(UNSAFE);
      return done([...before.lists[K], { read }]);
    }
    case 'req.edit': {
      const it = locate(p, K, change.at);
      const cur = readRequirement(p, it);
      const f = reqFields(change.fields, cur);
      const same = { title: f.title === oneLine(cur.title), details: f.details === cur.details, features: JSON.stringify(f.features) === JSON.stringify(cur.features) };
      const lay = layoutOf(p, it, FEATURE, isStatus);
      const h = reqHeading(it.title);
      let out: Line[] = [same.title ? p.lines[it.start] : { text: headingLine(h.prefix + f.title), eol: p.lines[it.start].eol || p.eol }];
      const keepStatus = same.title && same.details;
      if (keepStatus && same.features) out = out.concat(p.lines.slice(it.start + 1, lay.bodyAt));
      else {
        if (keepStatus) out = out.concat(p.lines.slice(it.start + 1, lay.listAt));
        out = out.concat(same.features ? p.lines.slice(lay.listAt, lay.bodyAt) : f.features.map((t) => line(p, featureLine(t))));
        if (same.details && lay.bodyAt < it.contentEnd && !blank(p.lines[lay.bodyAt]) && out.length > 1) out.push(line(p, ''));
      }
      if (same.details) out = out.concat(p.lines.slice(lay.bodyAt, it.contentEnd));
      else if (f.details) out = out.concat(line(p, ''), detailLines(f.details).map((t) => line(p, t)));
      replaceLines(p, it.start, it.contentEnd - it.start, out);
      const read = alone(REQS, K, out.map((l) => l.text), {}) as Requirement;
      if (read.title !== (same.title ? cur.title : f.title) || read.details !== (same.details ? cur.details : detailsRead(f.details))
        || JSON.stringify(read.features) !== JSON.stringify(same.features ? cur.features : f.features) || (keepStatus ? read.status !== cur.status : read.status !== null)) throw new BadChange(UNSAFE);
      return done(before.lists[K].map((k, i): Expect => (i === change.at.index ? { read } : k)));
    }
    case 'req.remove': {
      cut(p, locate(p, K, change.at));
      return done(without(before.lists[K], change.at.index));
    }
    case 'req.move': return moveItem(p, before, K, change.at, change.dir, 'requirement');
    case 'features.rename': {
      const from = oneLine(String(change.from ?? ''));
      const to = oneLine(String(change.to ?? ''));
      if (!from || !to) throw new BadChange('A rename needs the old and the new title.');
      if (to.length > LIMITS.title) throw new BadChange(`A feature's title can be at most ${LIMITS.title} characters.`);
      const set = itemsOf(p, K).map((it): Expect => {
        const lay = layoutOf(p, it, FEATURE, isStatus);
        let hit = false;
        for (let j = lay.listAt; j < lay.bodyAt; j++) {
          const t = p.lines[j].text;
          const m = FEATURE.exec(t)!;
          if (!sameName(m[1], from)) continue;
          hit = true;
          p.lines[j] = { ...p.lines[j], text: `${t.slice(0, t.length - m[1].length)} ${to}`, was: undefined };
        }
        return hit ? { read: alone(REQS, K, textsOf(p, it.start, it.contentEnd), {}) } : it.key;
      });
      return done(set);
    }
  }
  throw new BadChange('Unknown change.');
}
