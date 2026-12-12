import crypto from 'node:crypto';
import { owner, ownerPattern, ownerPossessive } from './owner.js';

/**
 * The Future ideas list: <project>/.codeworks/ideas.md, Markdown that reads well and that
 * Claude sessions edit by hand. One idea per "## " heading with its details under it, and right under the heading a
 * one-line note: when it was added, by whom (the owner or Claude) and, if known, about how big it is:
 *
 *     ## Drag a window to the other monitor
 *     _Added 2026-10-13 by the owner · about 2 to 3 hours_
 *
 *     Today a window moves with its menu › Move to.
 *
 * The owner's list comes first, in order of priority. Claude's suggestions sit under a heading of their own
 * ("# Claude's suggestions") until the owner keeps one (it moves to the end of his list, noted as Claude's) or drops it.
 *
 * Reading is tolerant: Windows line endings, a missing or empty file, hand edits, lines and sections it doesn't know
 * (a "# " section other than the two is kept and not shown). Headings inside code blocks (fenced on a line of their own
 * or first in a list item, "- ```js") and HTML comments are text.
 * A block opened by hand and never closed (a stray "```" or "<!--") is read as text, so on its own it hides nothing,
 * and it is reported (`stray`); but a later closing line turns it back on, so every change is read back before it is
 * written and refused (BadChange) unless it reads as intended and leaves every other idea as it was (readBack). The two
 * lists are the sections headed as the window writes them ("# Future ideas", "# Claude's suggestions"; case and
 * punctuation don't matter, nor does a trailing "(…)" or ": …" part unless it names a record: "# Future ideas: done"
 * is one); only a list whose own heading is missing is found by the words in a title (sectionKinds), a record headed
 * like it only when no title's words name it, and only one section of each kind is a list. Text in a list that belongs
 * to no idea is counted (`loose`), so the window can say it doesn't show it. Every pattern here takes time in step with
 * the line it reads (none can fail late after a long run and start again: see HEADING), since the server reads and
 * changes the file synchronously; and no line array is spread into a call's arguments (an idea of 200,000 lines
 * overflowed the stack): they are joined with concat and slice.
 * The window changes the file only through changeIdeas, applied to the file as it is now, so an edit Claude made
 * meanwhile stays; an idea is named by its group, its place and its content (IdeaAt), so a change aimed at an idea that
 * changed or moved meanwhile is refused (StaleIdea) instead of hitting another one. Every line a change doesn't touch is
 * written back exactly as it was, its own line ending included (but a bare CR that would run into a blank line's LF:
 * see join).
 */

export type IdeaGroup = 'mine' | 'suggested';

export interface Idea {
  /** Names the idea's content: with its group and place it aims a change at exactly this idea (IdeaAt). */
  key: string;
  title: string;
  /** The note line as written, without the _ or * around it ('' when the idea has none). */
  note: string;
  /** Read from the note: who added it, when, when the owner kept it (a suggestion of Claude's) and about how big it is. */
  by: string | null;
  added: string | null;
  kept: string | null;
  size: string | null;
  /** The text under the note (a "#" line kept from starting a new idea shows without the "\" that keeps it). */
  details: string;
}

export interface IdeasList {
  mine: Idea[];
  suggested: Idea[];
  /** Headings of the sections the window doesn't show; their lines are kept as they are. */
  other: string[];
  /**
   * Text in the two lists that belongs to no idea: lines before a list's first "## " heading, outside code blocks and
   * comments (a bullet list typed by hand, say). The window can't show it, so it says how many lines there are, in
   * which list the first one is, and quotes it (cut to 160 characters). null when there is none.
   */
  loose: { lines: number; group: IdeaGroup; first: string } | null;
  /**
   * A code block or HTML comment opened by hand and never closed: read as text (Markdown would hide everything after
   * it), but a change that would close it is refused, since that would hide the ideas after it. The first one: its line
   * (1 is the first), the idea it is in (null: it is in none), what it opens, its text (trimmed, cut to 160 characters)
   * and how many such lines the file has. null when there is none.
   */
  stray: Stray | null;
}

export interface Stray { line: number; idea: string | null; kind: 'code' | 'comment'; text: string; count: number }

/** Where a change is aimed: the idea's group, its place in it (0 is first) and its key, as the window last saw them. */
export interface IdeaAt { group: IdeaGroup; index: number; key: string }

export interface IdeaFields { title: string; details?: string; size?: string }

export type IdeaChange =
  | ({ op: 'add' } & IdeaFields)
  | ({ op: 'edit'; at: IdeaAt } & IdeaFields)
  | { op: 'remove' | 'keep' | 'drop'; at: IdeaAt }
  | { op: 'move'; at: IdeaAt; dir: 'up' | 'down' }
  /** The Plan window: put one of the owner's ideas at `index` of his list (its place once it is taken out). */
  | { op: 'place'; at: IdeaAt; index: number }
  /**
   * The Plan window's Unplan: put `section` (one idea's heading, note line and details, as moved off the board) in at
   * `index` of the owner's list, or of Claude's suggestions (`group: 'suggested'`), its lines as given.
   */
  | { op: 'insert'; section: string; index: number; group?: IdeaGroup };

/** The idea a change is aimed at isn't there as the window saw it (it changed, moved or went): nothing is changed. */
export class StaleIdea extends Error {}
/** A change that can't be made as asked (no title, Move up on the first idea, one that wouldn't read back right…). */
export class BadChange extends Error {}

/**
 * The largest ideas.md the window and the Plan window read or write. 4 MB, the same as the PLAN.md
 * readers (waiting.ts, todo.ts): a list of 117 ideas with full write-ups is over 1 MB. Reading the list takes time in
 * step with its size: about 20 ms at this limit on this box.
 */
export const MAX_IDEAS_BYTES = 4 * 1024 * 1024;
/** The limit as a person reads it, in every message that names it. */
export const MAX_IDEAS_TEXT = '4 MB';
export const MAX_TITLE = 200;
export const MAX_SIZE = 80;
export const MAX_DETAILS = 20_000;

/** What a new file starts as: how the file works (for Claude, and anyone reading it), then the two lists. */
export const template = (): string => [
  '<!--',
  "Future ideas for this project, shown in CodeWorks' Future ideas window. Editing this file by hand is fine.",
  '- One idea per "## " heading, its details under it. Order is priority: the first is the one wanted most.',
  '- Right under each heading, one line: when it was added, by whom, and about how big it is if known:',
  `  _Added 2026-10-13 by ${owner()} · about 2 hours_`,
  '- Claude: put your ideas under "# Claude\'s suggestions" (_Suggested <date> by Claude · <size>_), never in',
  `  ${ownerPossessive()} list. They keep each one (it moves to the end of their list) or drop it in the window.`,
  '- Text that isn\'t under a "## " heading (a bullet list, say) doesn\'t show in the window as ideas.',
  '- Anything else in this file is kept as it is. Earlier versions are kept in .codeworks/ideas-history.',
  '-->',
  '',
  '# Future ideas',
  '',
  "# Claude's suggestions",
  '',
].join('\n');

const STALE = 'That idea changed or moved on disk meanwhile (Claude may have edited the list), so nothing was changed. The list now shows it as it is.';
/**
 * A change refused by readBack that no block opened by hand is to blame for (none in the file, or none the change
 * closes, or only the idea it is aimed at read wrong): hand edits right around that idea get in its way.
 */
const UNSAFE ="That change wouldn't read back the way it should (hand edits in the file get in its way), so nothing was changed. Ask Claude to make it in the file.";

/** Why a change that would hide other ideas was refused, and where the block that does it is (see IdeasList.stray). */
export function strayMessage(s: Stray): string {
  const what = s.kind === 'code' ? 'a code block (```)' : 'a comment (<!--)';
  const where = `line ${s.line}${s.idea !== null ? `, in the idea "${s.idea}"` : ''} ("${s.text}")`;
  const more = s.count > 1 ? `, and ${s.count - 1} more ${s.count === 2 ? 'line' : 'lines'} like it` : '';
  return `That change would hide other ideas, so nothing was changed: ${what} in the file was opened by hand and never closed, at ${where}${more}. `
    + `Close ${s.count > 1 ? 'them' : 'it'} in the file (or ask Claude to), then try again.`;
}

/* ---------------- lines ---------------- */

/** A line and its own line ending ('' for a last line without one). */
export interface Line {
  text: string;
  eol: string;
  /**
   * Set by changeIdeas: where the line was in the file before the change (0 is the first), kept as the change moves it;
   * none on a line the change writes. readBack names a block opened by hand by it.
   */
  was?: number;
}
export interface Doc {
  bom: string;
  lines: Line[];
  /** The file's usual line ending, for lines the window adds. */
  eol: string;
  /** Does the file end with a line ending? (kept so) */
  finalEol: boolean;
}

export function split(text: string): Doc {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const parts = text.slice(bom.length).split(/(\r\n|\n|\r)/);
  const lines: Line[] = [];
  for (let i = 0; i < parts.length; i += 2) lines.push({ text: parts[i], eol: parts[i + 1] ?? '' });
  const last = lines[lines.length - 1];
  if (last && last.text === '' && last.eol === '') lines.pop(); // the file ended with a line ending
  const crlf = lines.filter((l) => l.eol === '\r\n').length;
  const lf = lines.filter((l) => l.eol === '\n').length;
  return { bom, lines, eol: crlf > lf ? '\r\n' : '\n', finalEol: !lines.length || lines[lines.length - 1].eol !== '' };
}

/**
 * Back to text: a line that is no longer last gets the file's line ending; the last one ends as the file did. A line
 * ending in a bare CR (an old Mac file) that a change put right before a blank line ending in LF gets the file's line
 * ending instead: the two would read as one CR LF ending, and the blank line would be gone.
 */
export function join(doc: Doc): string {
  const n = doc.lines.length;
  const end = (i: number) => (i < n - 1 || doc.finalEol ? doc.lines[i].eol || doc.eol : '');
  return doc.bom + doc.lines.map((l, i) => {
    const e = end(i);
    return l.text + (e === '\r' && i + 1 < n && doc.lines[i + 1].text === '' && end(i + 1).startsWith('\n') ? doc.eol : e);
  }).join('');
}

export const blank = (l: Line | undefined) => !!l && !l.text.trim();

/* ---------------- what the lines are ---------------- */

/**
 * A "# " or "## " heading (up to 3 spaces before it, as Markdown allows); "###" and deeper are text. The title is
 * trimmed by cleanTitle, not here: a pattern that trims the end takes time growing with the square of a long run of
 * spaces in the line. The s flag lets "." take every character of the line: without it, "." stops at U+2028 or U+2029
 * (which don't end a line here), so ".*$" failed there and was tried again from each space before it (a heading with
 * one of them in its title wasn't a heading at all, and a long run of spaces before one took seconds). The same goes
 * for every "." in the patterns below.
 */
export const HEADING = /^ {0,3}(#{1,2})(?:[ \t]+(.*))?$/s;
/**
 * A fence that opens a code block (fenceOf checks the rest of its line): on a line of its own, or first in a list item
 * ("- ```js", "1. ```sh", as GFM allows). Its parts: the spaces before it, a list item's marker and the spaces after
 * that, the fence.
 */
const FENCE_OPEN = /^( {0,3})(?:([-*+]|\d{1,9}[.)])([ \t]+))?(`{3,}|~{3,})/;
/** A line that closes a code block on a line of its own; and the same once its indentation is set aside (FenceIn). */
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const FENCE_ONLY = /^(`{3,}|~{3,})[ \t]*$/;
const COMMENT_OPEN = /^ {0,3}<!--/;
/** A text line that would read as a "# " or "## " heading, and the same line kept from it with a "\". */
const LOOKS_LIKE_HEADING = /^( {0,3})(#{1,2}(?:[ \t]|$))/;
const KEPT_FROM_HEADING = /^( {0,3})\\(#{1,2}(?:[ \t]|$))/;

/** A line's indentation in columns (a tab to the next multiple of 4, as Markdown counts it) and where its text starts; from `at`, at column `col`. */
function indentOf(t: string, at = 0, col = 0): { cols: number; at: number } {
  for (; at < t.length; at++) {
    if (t[at] === ' ') col++;
    else if (t[at] === '\t') col += 4 - (col % 4);
    else break;
  }
  return { cols: col, at };
}

/** A code block opened: its fence, and for one first in a list item, the column the item's text starts at (0: none). */
interface FenceIn { fence: string; item: number }

/**
 * The code block a line opens, or null. A backtick fence has no other backtick on its line, as in CommonMark
 * ("```npm test``` fails" is inline code): checked here, after the match, since a look-ahead for it in the pattern ran
 * to the end of the line once for each backtick it could start after. In a list item the fence is the item's text,
 * which starts 1 to 4 columns after its marker (with more, the line is indented code in the item, not a fence).
 */
function fenceOf(t: string): FenceIn | null {
  const m = FENCE_OPEN.exec(t);
  if (!m) return null;
  const fence = m[4];
  if (fence[0] === '`' && t.includes('`', m[0].length)) return null;
  if (!m[2]) return { fence, item: 0 };
  const marker = m[1].length + m[2].length;
  const item = indentOf(t, marker, marker).cols;
  return item - marker <= 4 ? { fence, item } : null;
}

/**
 * Walks lines as Markdown reads them, telling which are outside code blocks and HTML comments (only there can a line
 * be a heading). `step` gets each line and whether it is outside; the state left at the end says what is still open.
 * Reading walks tolerantly: a code block or comment that is never closed doesn't count (its first line is text, and is
 * listed in `strays`), so a stray "```" or "<!--" typed by hand doesn't hide the ideas after it on its own. A line
 * written after it that closes it would turn it back on: changeIdeas reads every change back (readBack) and refuses one
 * that does. A list item's code block ("- ```js") ends with the item at the latest, as in CommonMark: at its closing
 * fence (indented as the item's text, "  ```"), or at the first line that isn't blank and is indented less than the
 * item's text (a "## " heading, say), which is read as any other; so it never runs on over the ideas after it, and is
 * never left open. The writer walks a new idea's details strictly, to close what they leave open (detailLines).
 * `opened`: the lines that open a block running past them (readBack looks for a stray of the text before a change
 * among them).
 */
export function walk(texts: string[], step: (t: string, i: number, outside: boolean) => void, tolerant = true): { fence: FenceIn | null; comment: boolean; strays: number[]; opened: number[] } {
  const n = texts.length;
  // From each line to the end: the longest fence of each kind that could close a block, and whether a comment ends.
  // One pass from the end, so whether a block ever closes is a lookup, not a search to the end of the file per line.
  const ticks = new Int32Array(n + 1);
  const tildes = new Int32Array(n + 1);
  const ends = new Uint8Array(n + 1);
  if (tolerant) {
    for (let i = n - 1; i >= 0; i--) {
      const m = FENCE_CLOSE.exec(texts[i]);
      ticks[i] = Math.max(ticks[i + 1], m && m[1][0] === '`' ? m[1].length : 0);
      tildes[i] = Math.max(tildes[i + 1], m && m[1][0] === '~' ? m[1].length : 0);
      ends[i] = (ends[i + 1] || texts[i].includes('-->')) ? 1 : 0;
    }
  }
  let fence: FenceIn | null = null;
  let comment = false;
  const strays: number[] = [];
  const opened: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = texts[i];
    if (fence) {
      const { cols, at } = indentOf(t);
      if (fence.item && at < t.length && cols < fence.item) fence = null; // the list item ends here, and its block with it
      else {
        const m = cols - fence.item <= 3 ? FENCE_ONLY.exec(t.slice(at)) : null;
        if (m && m[1][0] === fence.fence[0] && m[1].length >= fence.fence.length) fence = null;
        step(t, i, false);
        continue;
      }
    }
    if (comment) { if (t.includes('-->')) comment = false; step(t, i, false); continue; }
    const f = fenceOf(t);
    if (f) {
      if (f.item || !tolerant || (f.fence[0] === '`' ? ticks : tildes)[i + 1] >= f.fence.length) { fence = f; opened.push(i); step(t, i, false); continue; }
      strays.push(i);
    } else if (COMMENT_OPEN.test(t)) {
      // Its end may share the opening's dashes: "<!-->" and "<!--->" are whole comments (CommonMark).
      const closed = t.includes('-->', t.indexOf('<!--') + 2);
      if (closed || !tolerant || ends[i + 1]) {
        comment = !closed;
        if (comment) opened.push(i);
        step(t, i, false);
        continue;
      }
      strays.push(i);
    }
    step(t, i, true);
  }
  return { fence, comment, strays, opened };
}

/** Where a title ends in a run of "#" that closes a heading (after a space, or the whole title), else its length. Read from the end, no pattern. */
function closingHashes(t: string): number {
  let i = t.length;
  while (i > 0 && t[i - 1] === '#') i--;
  return i < t.length && (i === 0 || t[i - 1] === ' ' || t[i - 1] === '\t') ? i : t.length;
}

/** "## Title ##" is "Title", as in Markdown; a "#" not after a space ("C#") is part of it. */
export function cleanTitle(s: string): string {
  const t = s.trim();
  const i = closingHashes(t);
  return i < t.length ? t.slice(0, i).trim() : t;
}

/* ---------------- which "# " sections are the two lists ---------------- */

/** A "# " title without a trailing "(…)" part, then without a ": …" part: "Future ideas (not built yet)" is "Future ideas". */
export function mainPart(title: string): string {
  let t = title.trim();
  if (t.endsWith(')')) { const i = t.indexOf('('); if (i > 0) t = t.slice(0, i); }
  const c = t.indexOf(':');
  return (c > 0 ? t.slice(0, c) : t).trim();
}

/** What mainPart leaves off a title (it is a prefix of the trimmed title): "(not built yet)", ": done". */
const restOf = (title: string) => title.trim().slice(mainPart(title).length);

/** A title as words only: no case, no punctuation ("Claude’s Suggestions!" is "claudes suggestions"). */
export const bare = (t: string) => t.toLowerCase().replace(/['’‘`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The headings the window itself writes (TEMPLATE, addToMine), as `bare` makes them. */
const MINE_TITLE = 'future ideas';
const SUGGESTED_TITLE = 'claudes suggestions';

/** The words that make a section a record of what was done, built, rejected or dropped. */
const RECORD = /\b(?:done|built|shipped|finished|completed|rejected|declined|dropped|archived|won['’]?t do)\b/gi;
/** Just before a record word, what says it isn't so: "not built", "isn't done", "never shipped", "not yet finished". */
const NOT_BEFORE = /(?:\bnot|\bnever|n['’]t)(?:[ \t]+(?:yet|been|yet been))?[ \t]+$/i;

/**
 * Does a "# " title name a record ("# Rejected ideas", "# Ideas Claude already built")? A record word that is negated
 * ("# Ideas not done yet") isn't one. Each word is looked at with a few characters on either side only, so a long
 * title takes time in step with its length.
 */
function isRecord(title: string): boolean {
  for (const m of title.matchAll(RECORD)) {
    const end = m.index + m[0].length;
    if (!NOT_BEFORE.test(title.slice(Math.max(0, m.index - 24), m.index)) && !/^[ \t]+yet\b/i.test(title.slice(end, end + 8))) return true;
  }
  return false;
}

/** Claude's own list by its words: "suggest…", "Claude's …", "… by Claude", "… from Claude"; not just any title that names Claude ("# Ideas for Claude to build" is his). */
const CLAUDES = /suggest|\bclaude['’]?s\b|\b(?:by|from)[ \t]+claude\b/i;
/** The same in the words after a title's main part, less "Claude's" alone ("# Ideas (Claude's go below)" is his). */
const CLAUDES_AFTER = /suggest|\b(?:by|from)[ \t]+claude\b/i;
/** His list by its words, after his name ("the owner", "my", "mine"). */
const HIS = /idea|\bfuture\b|\bwish/i;
/**
 * Words after a title's main part that name Claude's list itself ("Claude's suggestions", "suggested by Claude", "from
 * Claude"), as against words that only speak to Claude ("Claude: add your suggestions below").
 */
const namesClaudes = (rest: string) => (/\bclaude['’]s\b/i.test(rest) && /suggest/i.test(rest)) || /\b(?:by|from)[ \t]+claude\b/i.test(rest);

/**
 * A guess at which list a "# " section is from its words, for a list whose own heading the file doesn't have. Claude's
 * by its main part; else his by name in it ("# My ideas (Claude: add yours below)"); else Claude's by the words after
 * it when they name Claude's list ("Claude's suggestions", "suggested by Claude"), or when they say "suggest…" and
 * either name Claude or follow a main part that names Claude and none of (not "# Ideas (suggestions
 * welcome)", "# Wishlist: suggested features", "# Ideas (Claude's go below)" or "# Ideas for Claude to build
 * (suggestions welcome)"); else his by "idea", "future" or "wish". `claudes`: the file has Claude's list (a heading
 * named for it, a record of it too, or one that reads as it by its words), so words after a main part that only speak to
 * Claude never take his list away: "# Ideas (Claude: add your
 * suggestions below)" is his there, and Claude's list only in a file without one.
 */
function guessKind(title: string, claudes = false): 'mine' | 'suggested' | 'other' {
  if (isRecord(title)) return 'other';
  const t = mainPart(title);
  if (CLAUDES.test(t)) return 'suggested';
  if (new RegExp(`\\b${ownerPattern()}|\\bmy\\b|\\bmine\\b`, 'i').test(t)) return 'mine';
  const rest = restOf(title);
  if (namesClaudes(rest)) return 'suggested';
  if (!claudes && CLAUDES_AFTER.test(rest) && (/\bclaude/i.test(rest) || (/\bclaude/i.test(t) && !HIS.test(t)))) return 'suggested';
  if (HIS.test(t)) return 'mine';
  return 'other';
}

/**
 * Which "# " sections are the two lists, given their titles in file order. First by the headings the window writes
 * ("Future ideas", "Claude's suggestions": case and punctuation don't matter): the first written just so, else the
 * first with a trailing "(…)" or ": …" part that doesn't name a record ("# Claude's suggestions: newest first"; not
 * "# Future ideas: done" or "# Claude's suggestions (dropped)", which stay records wherever they are). When the file has
 * both, nothing else is guessed. Only a list whose own heading is missing is found by guessKind (which never takes a
 * record), and only when that finds none either is it the first record headed like it ("# Future ideas: done" with no
 * other list of his). Either way one section of each kind is a list: the others are left as they are.
 */
function sectionKinds(titles: string[]): Array<'mine' | 'suggested' | 'other'> {
  const kinds = titles.map(() => 'other' as 'mine' | 'suggested' | 'other');
  // `named`: every heading named for the list; `at`: the one that is it, if one doesn't name a record.
  const own = (name: string) => {
    const named = titles.flatMap((t, i) => (bare(mainPart(t)) === name ? [i] : []));
    return { named, at: named.find((i) => bare(titles[i]) === name) ?? named.find((i) => !isRecord(restOf(titles[i]))) ?? -1 };
  };
  const m = own(MINE_TITLE);
  const s = own(SUGGESTED_TITLE);
  let mine = m.at;
  let suggested = s.at;
  // Claude's list is in the file when a heading is named for it (a record of it too) or reads as it by its words.
  const claudes = s.named.length > 0 || titles.some((t) => !isRecord(t) && (CLAUDES.test(mainPart(t)) || namesClaudes(restOf(t))));
  if (mine < 0) mine = titles.findIndex((t, i) => i !== suggested && guessKind(t, claudes) === 'mine');
  if (suggested < 0) suggested = titles.findIndex((t, i) => i !== mine && guessKind(t) === 'suggested');
  if (mine < 0) mine = m.named.find((i) => i !== suggested) ?? -1;
  if (suggested < 0) suggested = s.named.find((i) => i !== mine) ?? -1;
  if (mine >= 0) kinds[mine] = 'mine';
  if (suggested >= 0) kinds[suggested] = 'suggested';
  return kinds;
}

const DATE = '\\d{4}-\\d{2}-\\d{2}(?:[ T]\\d{1,2}:\\d{2})?';
/** What a note line says (trimmed first): "Added <date> by <who> · <size>", "Suggested …", or just "Size: …", with or without _ or * around it. */
const noteRe = () => new RegExp(`^[_*]{0,2}[ \\t]*(?:(?:added|suggested)\\b.*?(?:\\d{4}-\\d{2}-\\d{2}|\\bby[ \\t]+(?:${ownerPattern()}|claude)\\b)|size[ \\t]*:)`, 'is');
const WRAP = ' \t_*';

/**
 * Is this line an idea's note? `wrapped`: only one set in _ or *, as the window writes it. The line right under a
 * heading may be either; one after blank lines must be wrapped, so details typed with "Size: …" on their first line
 * are never taken for a note.
 */
export function isNote(text: string, wrapped: boolean): boolean {
  const s = text.trim();
  if (!noteRe().test(s)) return false;
  return !wrapped || ((s[0] === '_' || s[0] === '*') && (s.endsWith('_') || s.endsWith('*')));
}

/** A note line in three parts: what is around it (spaces, _ or *), and what it says. */
export function wrapOf(text: string): { lead: string; inner: string; trail: string } {
  let a = 0;
  while (a < text.length && WRAP.includes(text[a])) a++;
  let b = text.length;
  while (b > a && WRAP.includes(text[b - 1])) b--;
  return { lead: text.slice(0, a), inner: text.slice(a, b), trail: text.slice(b) };
}

interface NoteInfo { by: string | null; added: string | null; kept: string | null; size: string | null; /** "Added 2026-10-13 by the owner", as written */ head: string | null }

/**
 * A note's parts: it is split at each "·" with a space or tab on both sides (any other "·" is part of the text), each
 * part trimmed. Found by index, never by adding to a string and looking at its end: that took time growing with the
 * square of the number of "·" in a long note.
 */
export function noteParts(inner: string): string[] {
  const parts: string[] = [];
  const blankAt = (k: number) => inner[k] === ' ' || inner[k] === '\t';
  let start = 0; // where the part at hand starts
  for (let i = inner.indexOf('·'); i >= 0; i = inner.indexOf('·', i + 1)) {
    if (i > start && blankAt(i - 1) && blankAt(i + 1)) {
      parts.push(inner.slice(start, i).trimEnd());
      start = i + 1;
      while (start < inner.length && /\s/.test(inner[start])) start++;
    }
  }
  parts.push(inner.slice(start));
  return parts;
}

/** What a note says. Parts are split by " · "; the first may say who and when, "Size: …" or any other part is the size. */
export function readNote(inner: string): NoteInfo {
  const out: NoteInfo = { by: null, added: null, kept: null, size: null, head: null };
  const size: string[] = [];
  noteParts(inner).forEach((p, i) => {
    const s = p.match(/^size[ \t]*:[ \t]*(.*)$/is);
    if (s) { if (s[1].trim()) size.push(s[1].trim()); return; }
    if (i === 0 && /^(?:added|suggested)\b/i.test(p)) {
      out.head = p;
      const k = p.match(new RegExp(`\\bkept[ \\t]+(?:on[ \\t]+)?(${DATE})`, 'i'));
      out.kept = k?.[1] ?? null;
      const rest = k ? p.replace(k[0], '') : p;
      out.added = rest.match(new RegExp(DATE))?.[0] ?? null;
      const who = rest.match(new RegExp(`\\bby[ \\t]+(${ownerPattern()}|claude)\\b`, 'i'));
      out.by = who ? (who[1].toLowerCase() === 'claude' ? 'Claude' : owner()) : rest.match(/\bby[ \t]+([^,;]*)/i)?.[1].trim() || null;
      return;
    }
    if (p.trim()) size.push(p.trim());
  });
  out.size = size.join(' · ') || null;
  return out;
}

/** Details as the window shows and takes them: "\n" line endings, no blank lines before or after. */
export const normDetails = (s: string) => s.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();

/** Details as written in the file, as the window shows them: a "#" line kept from being a heading loses its "\". */
export function detailsOf(texts: string[]): string {
  const out: string[] = [];
  walk(texts, (t, _i, outside) => out.push(outside ? t.replace(KEPT_FROM_HEADING, '$1$2') : t));
  return normDetails(out.join('\n'));
}

/**
 * Details as lines for the file: a line that would start a new idea or list ("# x", "## x") is kept from it with a "\"
 * (as Markdown allows), and a code block or HTML comment left open is closed (walked strictly), so it can't swallow the
 * ideas after it, even once a later fence or "-->" would close it. A list item's block is closed in the item, its fence
 * indented as the item's text.
 */
export function detailLines(details: string): string[] {
  if (!details) return [];
  const texts = details.split('\n');
  const out: string[] = [];
  const open = walk(texts, (t, _i, outside) => out.push(outside ? t.replace(LOOKS_LIKE_HEADING, '$1\\$2') : t), false);
  if (open.fence) out.push(' '.repeat(open.fence.item) + open.fence.fence);
  if (open.comment) out.push('-->');
  return out;
}

/** A title as a heading line; one ending in " #" gets a closing "#" so it reads back the same. */
export const headingLine = (title: string) => `## ${title}${closingHashes(title) < title.length ? ' #' : ''}`;

const pad = (n: number) => String(n).padStart(2, '0');
/** The date as the notes write it (this server's own local time zone). */
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/* ---------------- the file's parts ---------------- */

interface Item {
  /** null: in a section the window doesn't show */
  group: IdeaGroup | null;
  /** its heading line */
  start: number;
  noteAt: number | null;
  /** where its details start (after the note, else after the heading) */
  bodyAt: number;
  /** after its last line that isn't blank */
  contentEnd: number;
  /** the next heading (or the end of the file) */
  end: number;
  idea: Idea;
}
interface Section { kind: 'top' | 'mine' | 'suggested' | 'other'; at: number | null; title: string; end: number }
interface Parsed extends Doc {
  sections: Section[];
  items: Item[];
  loose: IdeasList['loose'];
  stray: Stray | null;
  /** Every block opened by hand and never closed (`stray` is the first), and the lines that open a block (walk). */
  strays: number[];
  opened: number[];
}

/** The block opened by hand and never closed at line `at` (one of `strays`): its line, the idea it is in, what it opens, its text. */
function strayAt(lines: Line[], items: Item[], strays: number[], at: number): Stray {
  const line = lines[at].text.trim();
  return { line: at + 1, idea: items.find((it) => it.start < at && at < it.end)?.idea.title ?? null, kind: line.startsWith('<') ? 'comment' : 'code', text: line.slice(0, 160), count: strays.length };
}

function parse(text: string): Parsed {
  const doc = split(text);
  const L = doc.lines;
  const heads: Array<{ at: number; level: number; title: string }> = [];
  const outside: boolean[] = [];
  const { strays, opened } = walk(L.map((l) => l.text), (t, i, out) => {
    outside[i] = out;
    const h = out ? HEADING.exec(t) : null;
    if (h) heads.push({ at: i, level: h[1].length, title: cleanTitle(h[2] ?? '') });
  });
  // Before the first "# " heading is the owner's list too: a file of "## " ideas alone reads as his list. After that, the
  // two lists are the sections sectionKinds picks. Any other section ("# Ideas Claude already built") is kept as
  // written and only named, so Add and Keep never file an idea under it.
  const tops = heads.filter((h) => h.level === 1);
  const kinds = sectionKinds(tops.map((h) => h.title));
  const sections: Section[] = [
    { kind: 'top', at: null, title: '', end: tops[0]?.at ?? L.length },
    ...tops.map((h, k): Section => ({ kind: kinds[k], at: h.at, title: h.title, end: tops[k + 1]?.at ?? L.length })),
  ];
  const items: Item[] = [];
  let si = 0; // the section of the heading at hand: headings and sections are both in file order
  heads.forEach((h, k) => {
    if (h.level !== 2) return;
    const end = heads[k + 1]?.at ?? L.length;
    while (si + 1 < sections.length && sections[si + 1].at! < h.at) si++;
    const sec = sections[si];
    const group: IdeaGroup | null = sec.kind === 'top' || sec.kind === 'mine' ? 'mine' : sec.kind === 'suggested' ? 'suggested' : null;
    let contentEnd = end;
    while (contentEnd > h.at + 1 && blank(L[contentEnd - 1])) contentEnd--;
    // The note is the line right under the heading; after blank lines, only a line set in _ or * (isNote).
    let noteAt: number | null = null;
    let first = h.at + 1;
    if (first < contentEnd && isNote(L[first].text, false)) noteAt = first;
    else {
      while (first < contentEnd && blank(L[first])) first++;
      if (first > h.at + 1 && first < contentEnd && isNote(L[first].text, true)) noteAt = first;
    }
    const bodyAt = noteAt === null ? h.at + 1 : noteAt + 1;
    const note = noteAt === null ? '' : wrapOf(L[noteAt].text).inner.trim();
    const info = note ? readNote(note) : null;
    const key = crypto.createHash('sha1').update(L.slice(h.at, contentEnd).map((l) => l.text).join('\n')).digest('hex').slice(0, 16);
    items.push({
      group, start: h.at, noteAt, bodyAt, contentEnd, end,
      idea: { key, title: h.title, note, by: info?.by ?? null, added: info?.added ?? null, kept: info?.kept ?? null, size: info?.size ?? null, details: detailsOf(L.slice(bodyAt, contentEnd).map((l) => l.text)) },
    });
  });
  // Text in a list before its first idea belongs to no idea (only there: an idea runs to the next heading). A bullet
  // list typed by hand would otherwise just not show, and the window would call the list empty.
  let loose: IdeasList['loose'] = null;
  for (const sec of sections) {
    if (sec.kind === 'other') continue;
    const from = (sec.at ?? -1) + 1;
    const to = Math.min(sec.end, heads.find((h) => h.level === 2 && h.at >= from)?.at ?? sec.end);
    for (let i = from; i < to; i++) {
      if (!outside[i] || blank(L[i])) continue;
      loose ??= { lines: 0, group: sec.kind === 'suggested' ? 'suggested' : 'mine', first: L[i].text.trim().slice(0, 160) };
      loose.lines++;
    }
  }
  // The first block opened by hand and never closed, and the idea it is in.
  const stray = strays.length ? strayAt(L, items, strays, strays[0]) : null;
  return { ...doc, sections, items, loose, stray, strays, opened };
}

/** The ideas in the file (null: there is no file yet). */
export function readIdeas(text: string | null): IdeasList {
  const p = parse(text ?? '');
  return { mine: ideasOf(p, 'mine'), suggested: ideasOf(p, 'suggested'), other: otherOf(p), loose: p.loose, stray: p.stray };
}

/**
 * The lines of the idea `at` names (its heading to its last line that isn't blank), each with its own line ending, for
 * the Plan window to move onto its board; StaleIdea when it changed or moved since the window saw it.
 */
export function ideaSection(text: string | null, at: IdeaAt): string {
  const p = parse(text ?? '');
  const it = locate(p, at);
  return p.lines.slice(it.start, it.contentEnd).map((l) => l.text + l.eol).join('');
}

const ideasOf = (p: Parsed, group: IdeaGroup) => p.items.filter((i) => i.group === group).map((i) => i.idea);
const otherOf = (p: Parsed) => p.sections.filter((s) => s.kind === 'other').map((s) => s.title);

/* ---------------- changes ---------------- */

/** A title or size as one line, its spaces folded. */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

type Fields = { title: string; details: string; size: string };

/** The fields as they are written: the title and size on one line each, the details as the window shows them. */
function fieldsOf(f: IdeaFields): Fields {
  const title = oneLine(String(f.title ?? ''));
  if (!title) throw new BadChange('An idea needs a title.');
  return { title, details: normDetails(String(f.details ?? '')), size: oneLine(String(f.size ?? '')) };
}

/**
 * The length limits, on the fields a change sets: an edit leaves a field it doesn't change as written, however long
 * (a hand-written idea's long details don't stop a change of its size).
 */
function checkLimits(f: Fields, sets: Record<keyof Fields, boolean> = { title: true, details: true, size: true }) {
  if (sets.title && f.title.length > MAX_TITLE) throw new BadChange(`A title can be at most ${MAX_TITLE} characters.`);
  if (sets.size && f.size.length > MAX_SIZE) throw new BadChange(`The size can be at most ${MAX_SIZE} characters.`);
  if (sets.details && f.details.length > MAX_DETAILS) throw new BadChange(`The details can be at most ${MAX_DETAILS} characters.`);
}

/** The idea `at` names, as the window saw it; StaleIdea when it changed or moved since. */
function locate(p: Parsed, at: IdeaAt): Item {
  const it = p.items.filter((i) => i.group === at.group)[at.index];
  if (!it || it.idea.key !== at.key) throw new StaleIdea(STALE);
  return it;
}

/**
 * Put `put` in place of the `count` lines at `at`. Built with slice and concat, never by spreading lines into splice or
 * push: a call takes only so many arguments, and an idea of 200,000 lines (one hand-written, say) overflowed the stack.
 */
export function replaceLines(doc: Doc, at: number, count: number, put: Line[]) {
  doc.lines = doc.lines.slice(0, at).concat(put, doc.lines.slice(at + count));
}

/**
 * Put `block` in at line `at`, with a blank line between it and any text it meets. `moved`: the block comes from
 * elsewhere as written, so a blank line it needs ends as the line before it does (a file's "usual" ending is never a bare
 * CR, and in a file of mixed endings the lines around it say more), and a block moved out and back returns byte for byte.
 * A moved block's last line that ends in a bare CR never goes right before a line starting with LF: the two would read as
 * one CR LF ending, so join would have to change its ending. It goes after the blank lines there instead, and a blank
 * line it needs ends in a CR too. A line before it with no ending at all (the last of a file without a final newline)
 * takes the block's, as there is nothing else to go by.
 */
export function insertBlock(doc: Doc, at: number, block: Line[], moved = false) {
  const bareCr = moved && block[block.length - 1]?.eol === '\r';
  if (bareCr) while (blank(doc.lines[at]) && doc.lines[at].eol === '\n') at++;
  const near = moved ? (at > 0 && doc.lines[at - 1].eol) || block[0]?.eol || doc.eol : doc.eol;
  if (moved && at > 0 && !doc.lines[at - 1].eol) doc.lines[at - 1] = { ...doc.lines[at - 1], eol: near };
  const gap = (eol = near): Line[] => [{ text: '', eol }];
  replaceLines(doc, at, 0, (at > 0 && !blank(doc.lines[at - 1]) ? gap() : []).concat(block, at < doc.lines.length && !blank(doc.lines[at]) ? gap(bareCr && near === '\n' ? '\r' : near) : []));
}

/** Take an idea out, with the blank lines after it. One that ended the file takes the blank lines before it too. */
function cut(doc: Doc, it: Item) {
  doc.lines.splice(it.start, it.end - it.start);
  if (it.start === doc.lines.length) while (blank(doc.lines[doc.lines.length - 1])) doc.lines.pop();
}

/** Put `block` at the end of the owner's list: after his last idea, else under his heading, else under a new one first. */
function addToMine(p: Parsed, block: Line[], moved = false) {
  const mine = p.items.filter((i) => i.group === 'mine');
  if (mine.length) { insertBlock(p, mine[mine.length - 1].contentEnd, block, moved); return; }
  const sec = p.sections.find((s) => s.kind === 'mine');
  if (sec && sec.at !== null) {
    let e = sec.end;
    while (e > sec.at + 1 && blank(p.lines[e - 1])) e--;
    insertBlock(p, e, block, moved);
    return;
  }
  // His list comes first: before the first section, or at the end of a file that has none.
  const first = p.sections.find((s) => s.at !== null);
  insertBlock(p, first ? first.at! : p.lines.length, [{ text: '# Future ideas', eol: p.eol }, { text: '', eol: p.eol }].concat(block), moved);
}

/** Put `block` at the end of Claude's suggestions: after the last one, else under its heading, else under a new one at the end. */
function addToSuggested(p: Parsed, block: Line[]) {
  const sug = p.items.filter((i) => i.group === 'suggested');
  if (sug.length) { insertBlock(p, sug[sug.length - 1].contentEnd, block, true); return; }
  const sec = p.sections.find((s) => s.kind === 'suggested');
  if (sec && sec.at !== null) {
    let e = sec.end;
    while (e > sec.at + 1 && blank(p.lines[e - 1])) e--;
    insertBlock(p, e, block, true);
    return;
  }
  insertBlock(p, p.lines.length, [{ text: "# Claude's suggestions", eol: p.eol }, { text: '', eol: p.eol }].concat(block), true);
}

/** Put `block` at `index` of a list (0 is first; past the end: last). */
function putAt(p: Parsed, group: IdeaGroup, index: number, block: Line[]) {
  const list = p.items.filter((i) => i.group === group);
  if (index < list.length) insertBlock(p, list[index].start, block, true);
  else if (group === 'mine') addToMine(p, block, true);
  else addToSuggested(p, block);
}

/** Read the text again after lines were taken out: the same lines, so each still says where it was in the file. */
function reparse(p: Parsed): Parsed {
  const q = parse(join(p));
  q.lines.forEach((l, i) => { if (p.lines[i]?.text === l.text) l.was = p.lines[i].was; });
  return q;
}

/** The lines of a new idea: its heading, its note line and its details. */
function newIdea(eol: string, title: string, noteLine: string, details: string): Line[] {
  const d = detailLines(details);
  return [headingLine(title), noteLine].concat(d.length ? [''] : [], d).map((text) => ({ text, eol }));
}

/** The note line after the size was changed to `size`: what it says of who and when stays as written. */
function noteWithSize(p: Parsed, it: Item, size: string): string | null {
  if (it.noteAt === null) return size ? `_Size: ${size}_` : null;
  const { lead, inner, trail } = wrapOf(p.lines[it.noteAt].text);
  const head = readNote(inner.trim()).head;
  if (!head) return size ? `${lead}Size: ${size}${trail}` : null;
  return `${lead}${head}${size ? ` · ${size}` : ''}${trail}`;
}

/**
 * What an idea should read as once a change is written: one the change isn't aimed at by its key (so exactly as it
 * was), the idea it adds or edits by its title, note and details as written.
 */
type Expect = string | { title: string; note: string; details: string };
/** The file as read before a change: what readBack holds the new text to. */
interface Before {
  mine: string[];
  suggested: string[];
  hidden: string[];
  other: string[];
  loose: IdeasList['loose'];
  /** Where its blocks opened by hand and never closed are (Line.was), and what the one at such a line is. */
  strays: ReadonlySet<number>;
  strayAt(was: number): Stray;
}
/** A change made: its text and lines (each line it kept says where it was), and how its two lists should read. */
interface Planned { text: string; lines: Line[]; mine: Expect[]; suggested: Expect[] }

/** How a note line the change writes reads: its words without the _ or * around them ('' for no note line). */
const noteText = (line: string | null) => (line === null ? '' : wrapOf(line).inner.trim());
/** How details the change writes read back: detailLines' lines (with any block they leave open closed), as detailsOf reads them. */
const detailsRead = (details: string) => detailsOf(detailLines(details));

/**
 * Apply one change to the file as it is now (`text`; null when there is none) and return the new text. `now` dates
 * the notes it writes. Throws StaleIdea when the idea aimed at changed or moved meanwhile, BadChange when the change
 * can't be made as asked or wouldn't read back as intended (readBack); the text is then left as it was.
 */
export function changeIdeas(text: string | null, change: IdeaChange, now = new Date()): string {
  const fresh = text === null || !text.trim();
  const p = parse(fresh ? template() : text);
  p.lines.forEach((l, i) => { l.was = i; });
  const read = p.lines.slice(); // the lines as read: apply changes p.lines
  const keys = (g: IdeaGroup) => ideasOf(p, g).map((i) => i.key);
  const before: Before = {
    mine: keys('mine'), suggested: keys('suggested'), hidden: p.items.filter((i) => i.group === null).map((i) => i.idea.key),
    other: otherOf(p), loose: p.loose, strays: new Set(p.strays), strayAt: (was) => strayAt(read, p.items, p.strays, was),
  };
  const planned = apply(p, change, dayOf(now), before);
  readBack(planned, before);
  return planned.text;
}

function apply(p: Parsed, change: IdeaChange, today: string, before: Before): Planned {
  const without = (l: string[], at: number) => l.filter((_, i) => i !== at);
  switch (change.op) {
    case 'add': {
      const f = fieldsOf(change);
      checkLimits(f);
      const note = `_Added ${today} by ${owner()}${f.size ? ` · ${f.size}` : ''}_`;
      addToMine(p, newIdea(p.eol, f.title, note, f.details));
      return { text: join(p), lines: p.lines, mine: [...before.mine, { title: f.title, note: noteText(note), details: detailsRead(f.details) }], suggested: before.suggested };
    }
    case 'edit': {
      const it = locate(p, change.at);
      const f = fieldsOf(change);
      const cur = it.idea;
      const same = { title: f.title === oneLine(cur.title), size: f.size === oneLine(cur.size ?? ''), details: f.details === cur.details };
      checkLimits(f, { title: !same.title, size: !same.size, details: !same.details });
      // Only what changed is written: the heading, the note's size, the details. The rest stays as written. New details
      // go after a blank line, so with no note above them their first line is read as one only if it is set in _ or *
      // like a note (isNote): "Size: depends on #66" typed as details stays details.
      let out: Line[] = [same.title ? p.lines[it.start] : { text: headingLine(f.title), eol: p.lines[it.start].eol || p.eol }];
      let note = cur.note;
      if (same.size) out = out.concat(p.lines.slice(it.start + 1, it.bodyAt));
      else {
        const line = noteWithSize(p, it, f.size);
        if (line !== null) out.push({ text: line, eol: p.eol });
        // The note is gone (it said only "Size: …"): details kept as written go after a blank line too, so a first line
        // like "Size: depends on #66" isn't read as a note in its place.
        else if (same.details && it.bodyAt < it.contentEnd && !blank(p.lines[it.bodyAt])) out.push({ text: '', eol: p.eol });
        note = noteText(line);
      }
      if (same.details) out = out.concat(p.lines.slice(it.bodyAt, it.contentEnd));
      else if (f.details) out = out.concat({ text: '', eol: p.eol }, detailLines(f.details).map((t) => ({ text: t, eol: p.eol })));
      replaceLines(p, it.start, it.contentEnd - it.start, out);
      const edited: Expect = { title: same.title ? cur.title : f.title, note, details: same.details ? cur.details : detailsRead(f.details) };
      const list = before[change.at.group].map((k, i): Expect => (i === change.at.index ? edited : k));
      return { text: join(p), lines: p.lines, mine: change.at.group === 'mine' ? list : before.mine, suggested: change.at.group === 'suggested' ? list : before.suggested };
    }
    case 'remove':
    case 'drop': {
      if (change.at.group !== (change.op === 'remove' ? 'mine' : 'suggested')) throw new BadChange(change.op === 'remove' ? 'Remove is for your own ideas; a suggestion of Claude\'s is dropped.' : 'Drop is for Claude\'s suggestions; an idea of yours is removed.');
      cut(p, locate(p, change.at));
      const g = change.at.group;
      return { text: join(p), lines: p.lines, mine: g === 'mine' ? without(before.mine, change.at.index) : before.mine, suggested: g === 'suggested' ? without(before.suggested, change.at.index) : before.suggested };
    }
    case 'move': {
      if (change.at.group !== 'mine') throw new BadChange('Only your own list has an order to change.');
      if (change.dir !== 'up' && change.dir !== 'down') throw new BadChange('dir must be up or down.');
      const it = locate(p, change.at);
      const mine = p.items.filter((i) => i.group === 'mine');
      const j = change.at.index + (change.dir === 'up' ? -1 : 1);
      const other = mine[j];
      if (!other) throw new BadChange(change.dir === 'up' ? 'That idea is already first.' : 'That idea is already last.');
      // The two ideas trade places; the blank lines and any heading between them stay where they are.
      const [a, b] = change.dir === 'up' ? [other, it] : [it, other];
      replaceLines(p, a.start, b.contentEnd - a.start, p.lines.slice(b.start, b.contentEnd).concat(p.lines.slice(a.contentEnd, b.start), p.lines.slice(a.start, a.contentEnd)));
      const order = [...before.mine];
      [order[change.at.index], order[j]] = [order[j], order[change.at.index]];
      return { text: join(p), lines: p.lines, mine: order, suggested: before.suggested };
    }
    case 'keep': {
      if (change.at.group !== 'suggested') throw new BadChange('Keep is for Claude\'s suggestions.');
      const it = locate(p, change.at);
      const info = it.noteAt === null ? null : readNote(wrapOf(p.lines[it.noteAt].text).inner.trim());
      // Noted as Claude's suggestion, and when the owner kept it; the title and details move as written.
      const note: Line = { text: `_Suggested${info?.added ? ` ${info.added}` : ''} by Claude, kept ${today}${info?.size ? ` · ${info.size}` : ''}_`, eol: p.eol };
      const block = [p.lines[it.start]].concat(p.lines.slice(it.start + 1, it.noteAt ?? it.start + 1), note, p.lines.slice(it.bodyAt, it.contentEnd));
      cut(p, it);
      // Read again to find his list after the cut: the same lines, so each still says where it was in the file.
      const q = parse(join(p));
      q.lines.forEach((l, i) => { if (p.lines[i]?.text === l.text) l.was = p.lines[i].was; });
      addToMine(q, block);
      const kept: Expect = { title: it.idea.title, note: noteText(note.text), details: it.idea.details };
      return { text: join(q), lines: q.lines, mine: [...before.mine, kept], suggested: without(before.suggested, change.at.index) };
    }
    case 'place': {
      if (change.at.group !== 'mine') throw new BadChange('Only your own list has an order to change.');
      if (!Number.isInteger(change.index) || change.index < 0) throw new BadChange('index must be a place in the list.');
      const it = locate(p, change.at);
      const order = without(before.mine, change.at.index);
      const index = Math.min(change.index, order.length);
      if (index === change.at.index) return { text: join(p), lines: p.lines, mine: before.mine, suggested: before.suggested };
      const block = p.lines.slice(it.start, it.contentEnd);
      cut(p, it);
      const q = reparse(p);
      putAt(q, 'mine', index, block);
      order.splice(index, 0, change.at.key);
      return { text: join(q), lines: q.lines, mine: order, suggested: before.suggested };
    }
    case 'insert': {
      const group: IdeaGroup = change.group ?? 'mine';
      if (group !== 'mine' && group !== 'suggested') throw new BadChange('group must be mine or suggested.');
      if (!Number.isInteger(change.index) || change.index < 0) throw new BadChange('index must be a place in the list.');
      const block = split(String(change.section ?? '')).lines;
      while (block.length && blank(block[block.length - 1])) block.pop();
      // Exactly one idea: its "## " heading first, and no other heading of either level after it.
      const one = parse(block.map((l) => l.text).join('\n'));
      if (one.items.length !== 1 || one.items[0].start !== 0 || one.sections.length !== 1) throw new BadChange('That is not one idea (a "## " heading with its note and details).');
      const idea = one.items[0].idea;
      const list: Expect[] = group === 'mine' ? [...before.mine] : [...before.suggested];
      const index = Math.min(change.index, list.length);
      putAt(p, group, index, block);
      list.splice(index, 0, { title: idea.title, note: idea.note, details: idea.details });
      return { text: join(p), lines: p.lines, mine: group === 'mine' ? list : before.mine, suggested: group === 'suggested' ? list : before.suggested };
    }
  }
  throw new BadChange('Unknown change.');
}

/**
 * Read a change's text back, and refuse the change (BadChange: nothing is written) unless it reads as intended: every
 * idea it isn't aimed at keeps its key, its list and its place (ideas in sections the window doesn't show too); the
 * idea it adds or edits reads as written (title, note, details), an added or kept one last in his list; a Remove or
 * Drop takes out exactly its idea, a Move swaps exactly the two; the sections the window doesn't show are the same, in
 * the same order; and so is the text in the lists that is in no idea. What hides ideas is a block opened by hand and
 * never closed (IdeasList.stray): read as text until a line after it closes it, so a change that writes such a line
 * after it (an added code block, an arrow like "-->"), or moves one there, would hide everything in between. The
 * refusal names that block (strayMessage) only when it is to blame: the change lost or moved an idea it isn't aimed at
 * (or changed the hidden ideas, the other sections or the loose text) and a block that was left open opens one in the
 * new text. Otherwise (only the idea it is aimed at read wrong, or no such block did it) it says the change wouldn't
 * read back the way it should, even in a file that has such a block somewhere else.
 */
function readBack(planned: Planned, before: Before) {
  const q = parse(planned.text);
  const got = { mine: ideasOf(q, 'mine'), suggested: ideasOf(q, 'suggested') };
  const groups = ['mine', 'suggested'] as const;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // Everything the change isn't aimed at as it was: each other idea in its place, the hidden ones, the rest of the file.
  const others = groups.every((g) => got[g].length === planned[g].length && got[g].every((idea, k) => typeof planned[g][k] !== 'string' || idea.key === planned[g][k]))
    && same(q.items.filter((i) => i.group === null).map((i) => i.idea.key), before.hidden)
    && same(otherOf(q), before.other) && same(q.loose, before.loose);
  // And then the idea it adds or edits as written (with the lists' lengths as planned, each has its place).
  if (others && groups.every((g) => got[g].every((idea, k) => {
    const w = planned[g][k];
    return typeof w === 'string' || (idea.title === w.title && idea.note === w.note && idea.details === w.details);
  }))) return;
  // A block left open in the file that the new text closes: a line of it that now opens a block (the first in the file).
  const opens = others ? undefined : q.opened.find((i) => {
    const l = planned.lines[i];
    return l?.was !== undefined && l.text === q.lines[i].text && before.strays.has(l.was);
  });
  throw new BadChange(opens !== undefined ? strayMessage(before.strayAt(planned.lines[opens].was!)) : UNSAFE);
}
