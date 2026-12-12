// Mirror of web/src/win/parts/options.ts (server-side re-check before sending an answer key). Keep the two in sync.
/**
 * Pull Claude's numbered choices ("❯ 1. Yes", "  2. No") and the question out of the terminal screen.
 * Only the LAST contiguous block of numbered lines counts, and it must contain the ❯ selection marker: numbered
 * lists in Claude's reply, a file it printed, or prompt-injected text above the real prompt box must never label
 * the buttons (a "No" button sending the key that means "Yes").
 * The one unnumbered list recognised is Claude Code's folder-trust question (2.1.296, a session in a folder it doesn't
 * trust yet): "❯ No, exit" over "  Yes, I trust this folder", then "Enter to confirm · Esc to cancel" as the screen's
 * last line. Its rows have no number to press, so each of its choices carries the keys that reach it from the ❯ row.
 * When both kinds are on screen, the lower one is the real dialog.
 */
export interface PromptChoice {
  key: string; label: string; selected: boolean;
  /** A choice without a number (the folder-trust question): 'Up' or 'Down' from the ❯ row to it, then 'Enter'. */
  keys?: string[];
}
export interface ParsedPrompt { question: string; context: string[]; choices: PromptChoice[]; canCancel: boolean; signature: string }

const CHOICE = /^\s*(❯|>)?\s*(\d{1,2})\.\s+(.+)$/;
// A row of the folder-trust question: "❯ <label>" on the highlighted one, an indented "<label>" on the other.
const TRUST_ROW = /^(\s*❯\s+|\s+)(\S.*)$/;
const TRUST_YES = 'Yes, I trust this folder';
const TRUST_NO = ['No, exit', 'No, continue without these permissions'];

interface Found { start: number; end: number; choices: PromptChoice[] }

/** The last contiguous block of numbered lines, when it is a real prompt box. */
function numberedChoices(lines: string[]): Found | null {
  // Walk up from the bottom to the last numbered line, then collect its contiguous block (wrapped label lines allowed).
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (CHOICE.test(lines[i])) { end = i; break; }
  if (end < 0) return null;
  let start = end;
  for (let i = end - 1; i >= 0 && end - i <= 12; i--) {
    if (CHOICE.test(lines[i])) start = i;
    else if (!lines[i].trim() || /^\s{3,}\S/.test(lines[i])) continue; // a wrapped continuation of the previous label
    else break;
  }
  const choices: PromptChoice[] = [];
  for (let i = start; i <= end; i++) {
    const m = CHOICE.exec(lines[i]);
    if (!m || choices.some((c) => c.key === m[2])) continue;
    choices.push({ key: m[2], label: m[3].replace(/\s{2,}.*$/, '').trim(), selected: !!m[1] });
  }
  // A real Claude prompt box always marks the highlighted option and numbers from 1 upward.
  if (!choices.some((c) => c.selected) || choices[0]?.key !== '1') return null;
  return { start, end, choices };
}

/**
 * The folder-trust question. Only the LAST contiguous block of 2+ rows counts (a lone row, like the hint line, is no
 * list), and it must be exactly the question's two rows with ❯ on one of them and "Enter to confirm" within 3 rows
 * below as the last thing on the screen: a lookalike list anywhere else on the screen must never label the buttons.
 */
function trustChoices(lines: string[]): Found | null {
  let start = -1, end = lines.length - 1;
  while (end >= 0) {
    if (!TRUST_ROW.test(lines[end])) { end--; continue; }
    start = end;
    while (start > 0 && TRUST_ROW.test(lines[start - 1])) start--;
    if (start < end) break;
    end = start - 1;
  }
  if (end < 0) return null;
  const rows = lines.slice(start, end + 1).map((l) => TRUST_ROW.exec(l)!);
  const labels = rows.map((m) => m[2]);
  const marked = rows.filter((m) => m[1].includes('❯')).length;
  if (marked !== 1 || labels.length !== 2 || !labels.includes(TRUST_YES) || !labels.some((l) => TRUST_NO.includes(l))) return null;
  // Nothing under the hint: the question is the bottom of the screen, while a copy of it in Claude's reply always has
  // Claude's input box under it.
  const hint = lines.slice(end + 1, end + 4).findIndex((l) => /Enter to confirm/.test(l));
  if (hint < 0 || lines.slice(end + 2 + hint).some((l) => l.trim())) return null;
  const sel = rows.findIndex((m) => m[1].includes('❯'));
  const choices = labels.map((label, i): PromptChoice => ({
    key: label === TRUST_YES ? 'trust-yes' : 'trust-no', label, selected: i === sel,
    keys: [...Array<string>(Math.abs(i - sel)).fill(i < sel ? 'Up' : 'Down'), 'Enter'],
  }));
  return { start, end, choices };
}

/** Claude Code's folder-trust question is on screen (parsePrompt found its two answers). */
export const isTrustPrompt = (p: ParsedPrompt) => p.choices.some((c) => c.key === 'trust-yes');

/** The text style screen's list as Claude Code 2.1.316 draws it, in order. */
const TEXT_STYLE_CHOICES = ['Auto (match terminal)', 'Dark mode', 'Light mode', 'Dark mode (colorblind-friendly)', 'Light mode (colorblind-friendly)', 'Dark mode (ANSI colors only)', 'Light mode (ANSI colors only)'];

/**
 * True only for the text style screen of Claude Code's first run, with its highlight on Dark mode, so one Enter takes Dark
 * mode (Sessions.watchTrust, clean edition). Deliberately tight: every line must be there, in order, with nothing between
 * them, and the block must end the screen (its code preview, then its "Syntax ..." line), so nothing can be waiting under it.
 * So any other screen, a reworded one, the /theme command's own list (it has no "Let's get started."), a screen too narrow to
 * keep its lines whole or too short to show everything from "Let's get started." down, and the same words in a conversation or a file are all no. Those are drawn above a rule (the
 * input box's, or a dialog's) or with something else under them.
 */
export function isTextStyleScreen(screen: string): boolean {
  const raw = screen.split('\n');
  if (raw.some((l) => /^\s*─{8,}/.test(l) || /^Pane is dead/.test(l))) return false;
  const lines = raw.map((l) => l.trim()).filter(Boolean);
  const at = lines.indexOf('Choose the text style that looks best with your terminal');
  if (at < 1 || lines[at - 1] !== "Let's get started." || lines[at + 1] !== 'To change this later, run /theme') return false;
  const end = at + 2 + TEXT_STYLE_CHOICES.length;
  const list = lines.slice(at + 2, end);
  if (list.length !== TEXT_STYLE_CHOICES.length) return false;
  let highlighted = '';
  for (let i = 0; i < list.length; i++) {
    const row = list[i].replace(/^❯[ \u00a0]/, '');
    if (row !== list[i]) { if (highlighted) return false; highlighted = TEXT_STYLE_CHOICES[i]; }
    if (row.replace(/^✔[ \u00a0]/, '') !== TEXT_STYLE_CHOICES[i]) return false;
  }
  if (highlighted !== 'Dark mode') return false;
  // Above it only the welcome; below it only the preview between its two dotted rules, then the syntax line, last.
  const tail = lines.slice(end);
  if (lines.slice(0, at).some((l) => /[❯?]/.test(l))) return false;
  return tail.length >= 3 && tail.length <= 12 && /^╌{8,}$/.test(tail[0]) && /^╌{8,}$/.test(tail[tail.length - 2]) && /^Syntax /.test(tail[tail.length - 1]) && !tail.some((l) => l.includes('❯'));
}

/**
 * Claude Code's diff panel, cut off the screen (seen on Claude Code 2.1.311). The panel ("/diff", and it opens by itself
 * in a terminal 144+ columns wide once Claude has changed files) is drawn to the RIGHT of the conversation on the same
 * terminal rows: "36 files changed +106 -274 … ✕", the changed files, "──" rules and each file's diff ("New file not yet
 * staged.", "Run `git add …` to see line counts."). Every row then carries panel text after the conversation's own, and
 * every reader of the screen breaks: the picker's rule above "Chat about this" is no bare rule any more, its hint line is
 * not the last line, and Claude's input box can't be found (a question card fell back to "Answer it
 * in the Terminal window" and his message came back "Couldn't find Claude's input line").
 *
 * The panel's left edge is found from its own marks: its "N files changed" header (with its ✕ top right), its "──"
 * rules (each starts at the edge, after a blank column or the panel's "│" divider, and runs to the row's end), or, in its
 * empty state, the divider itself. Some screens draw the divider and some don't (both were seen on 2.1.311). Every row
 * from the top down to the panel's last row whose column just left of the edge is blank (or the divider) is cut there;
 * a row that crosses it (the full-width rules of Claude's input box) is kept whole. The empty panel without a divider
 * loses only its ✕ and its centred notice ("No changes this session", "Loading diff…"). A screen without the panel
 * comes back as it was; cutting twice changes nothing.
 */
const PANEL_MIN_COL = 30;
const PANEL_RULE_MIN = 8;
const PANEL_NOTICE = /^(?:No changes this session|No uncommitted changes|No changes vs |Diff unavailable|Couldn't read the git diff|No commits yet|Nothing to diff against|No base branch to compare|Loading diff|Too many changed files to show diff|Per-file diff is skipped|Only (?:hidden|read-denied|tests and generated) files changed|(?:Read-denied|Tests and generated|Read-denied, test, and generated) files are hidden)/;

const WIDE: Array<[number, number]> = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3], [0x25fd, 0x25fe], [0x2614, 0x2615],
  [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1], [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5],
  [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea], [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd],
  [0x2705, 0x2705], [0x270a, 0x270b], [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757],
  [0x2795, 0x2797], [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
  [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f],
  [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f004, 0x1f004], [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e], [0x1f191, 0x1f19a],
  [0x1f200, 0x1f2ff], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f7e0, 0x1f7eb], [0x1f90c, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x3fffd],
];

/** Terminal cells a character takes: 2 for wide ones (CJK, most emoji), 0 for joiners and combining marks, else 1. */
function cellsOf(cp: number): number {
  if (cp === 0x200d || (cp >= 0x300 && cp <= 0x36f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  return WIDE.some(([a, b]) => cp >= a && cp <= b) ? 2 : 1;
}

/** A row as characters with the terminal column each starts at. */
function cellRow(line: string): { ch: string[]; col: number[] } {
  const ch = Array.from(line), col: number[] = [];
  let c = 0;
  for (const x of ch) { col.push(c); c += cellsOf(x.codePointAt(0)!); }
  return { ch, col };
}

let lastCut: { screen: string; out: string } | null = null;
export function stripSidePanel(screen: string): string {
  // Every reader cuts the same screen again (Tmux.screen, then parsePrompt, parseAsk, inputBoxEmpty…): keep the last one.
  if (lastCut?.screen === screen) return lastCut.out;
  const out = cutPanel(screen);
  lastCut = { screen, out };
  return out;
}

function cutPanel(screen: string): string {
  const lines = screen.split('\n');
  const rows = lines.map((l) => cellRow(l.replace(/\s+$/, '')));
  type Row = { ch: string[]; col: number[] };
  // The character covering column `c` of a row ('' past its end).
  const at = (r: Row, c: number) => {
    for (let i = r.ch.length - 1; i >= 0; i--) if (r.col[i] <= c) return r.col[i] + cellsOf(r.ch[i].codePointAt(0)!) > c ? r.ch[i] : '';
    return '';
  };
  // The column just left of the panel: blank, or the panel's own "│" divider (drawn on some screens, not on others).
  const gutter = (r: Row, c: number) => { const x = at(r, c); return x === '' || x === ' ' || x === '│'; };
  const top = rows.slice(0, 4);
  // The panel's ✕ (top right, after a wide gap).
  const cross = top.some((r) => / {10,}✕$/.test(r.ch.join('')) && r.col.length >= 60);
  // No ✕, no panel: two rows of a reply or of a permission prompt that end in rules must never cut what is right of them.
  if (!cross) return screen;
  let edge = -1;
  // Its header: "N files changed …" after a gap or the divider, near the top.
  {
    for (const r of top) {
      const text = r.ch.join(''), m = /(?: {2}|│)(\d+ files? changed)/.exec(text);
      if (!m) continue;
      const k = Array.from(text.slice(0, m.index + m[0].length - m[1].length)).length;
      if (r.col[k] >= PANEL_MIN_COL) { edge = r.col[k]; break; }
    }
  }
  // Its rules: a run of ─ that starts after a blank column (or the divider) and runs to the row's end, at the same column on 2+ rows.
  if (edge < 0) {
    const count = new Map<number, number>();
    for (const r of rows) {
      let k = r.ch.length;
      while (k > 0 && r.ch[k - 1] === '─') k--;
      if (r.ch.length - k < PANEL_RULE_MIN || k === 0 || (r.ch[k - 1] !== ' ' && r.ch[k - 1] !== '│') || r.col[k] < PANEL_MIN_COL) continue;
      count.set(r.col[k], (count.get(r.col[k]) ?? 0) + 1);
    }
    let best = 0;
    for (const [c, n] of count) if (n >= 2 && n > best) { best = n; edge = c; }
  }
  // Its divider alone (the empty panel, drawn with one): "│" in one column on nearly every row from the top, with the ✕.
  if (edge < 0) {
    const count = new Map<number, number>();
    for (const r of rows) r.ch.forEach((x, k) => { if (x === '│' && r.col[k] >= PANEL_MIN_COL) count.set(r.col[k], (count.get(r.col[k]) ?? 0) + 1); });
    for (const [c, n] of count) if (n >= 8 && n >= rows.filter((r) => r.col.length > c).length * 0.8) { edge = c + 1; break; }
  }
  if (edge < 0) {
    // The empty panel without a divider: its ✕ and its centred notice come off.
    let changed = false;
    const out = lines.map((l, i) => {
      let t = l.replace(/\s+$/, '');
      if (i < 4 && / {10,}✕$/.test(t)) { t = t.replace(/\s+✕$/, ''); changed = true; }
      const m = /^(.*?\S)?( {4,})(\S.*)$/.exec(t);
      if (m && PANEL_NOTICE.test(m[3]) && Array.from((m[1] ?? '') + m[2]).length >= PANEL_MIN_COL) { t = m[1] ?? ''; changed = true; }
      return t;
    });
    return changed ? out.join('\n') : screen;
  }
  // The panel's last row: the last one with its divider, or something at or right of the edge after a blank column, above
  // the first rule that runs across the edge (the top of Claude's input box: what is under it is never the panel's).
  const box = rows.findIndex((r) => at(r, edge - 1) === '─' && at(r, edge) === '─');
  let last = -1;
  rows.forEach((r, i) => { if ((box < 0 || i < box) && gutter(r, edge - 1) && (at(r, edge - 1) === '│' || r.col.some((c, k) => c >= edge && r.ch[k] !== ' '))) last = i; });
  return lines.map((l, i) => {
    const r = rows[i];
    if (i > last || !gutter(r, edge - 1)) return l;
    const cut = at(r, edge - 1) === '│' ? edge - 1 : edge;
    const keep = r.col.findIndex((c) => c >= cut);
    return keep < 0 ? l.replace(/\s+$/, '') : r.ch.slice(0, keep).join('').replace(/\s+$/, '');
  }).join('\n');
}

export function parsePrompt(raw: string): ParsedPrompt {
  const screen = stripSidePanel(raw);
  const lines = screen.split('\n').map((l) => l.replace(/\s+$/, ''));
  // The real dialog is the one at the bottom of the screen. Lookalike text above it never labels the buttons, whichever
  // kind it is: Claude's reply, or a folder's name or settings that the trust question quotes (a numbered "No" there
  // would send a digit to the trust question).
  const numbered = numberedChoices(lines), trust = trustChoices(lines);
  const found = numbered && trust ? (trust.start > numbered.end ? trust : numbered) : numbered ?? trust;
  if (!found) return { question: '', context: [], choices: [], canCancel: false, signature: '' };
  const { start, end, choices } = found;
  let question = '';
  for (let i = start - 1; i >= 0 && i >= start - 6; i--) {
    const t = lines[i].replace(/^[\s│╌─]+|[\s│╌─]+$/g, '');
    if (t && /\?\s*$/.test(t)) { question = t; break; }
  }
  if (!question && choices[0].keys) question = 'Do you trust this folder?';
  // The prompt's identity: everything in its box above the choices (the command, file path, question), so two prompts
  // that offer the same choices (every file edit does) never share a signature. For the folder-trust question only, its
  // text counts without its spaces and line breaks: drawn again at another width (a Terminal window taking the session to
  // its own size) it is the same question, so an answer read at one width still goes at the other. A permission prompt
  // keeps its exact lines: two commands that differ only in spacing ("rm -rf build /" and "rm -rf build/") must never
  // share a signature, and a refusal after a resize ("look again") is harmless where a wrong approval is not.
  const context: string[] = [];
  for (let i = start - 1; i >= 0 && start - i <= 30; i--) {
    if (/^\s*[╭┌]|^\s*[─━╌]{8,}\s*$/.test(lines[i])) break; // top of the prompt box / the rule above it
    const t = lines[i].replace(/^[\s│╌─]+|[\s│╌─]+$/g, '');
    if (t) context.unshift(t);
  }
  const tail = lines.slice(end + 1).join('\n');
  return { question, context, choices, canCancel: /Esc to cancel/i.test(tail), signature: [choices.some((c) => c.key === 'trust-yes') ? context.join('').replace(/\s+/g, '') : context.join('|'), ...choices.map((c) => `${c.key}.${c.label}`)].join('|') };
}

/**
 * Claude Code's AskUserQuestion picker, read off the screen (verified against Claude Code 2.1.311; the review against
 * 2.1.330 too). Two shapes:
 *  - a question: the tab bar ("←  ☒ Color  ☐ Sides  ✔ Submit  →", or just " ☐ Pet" for one single-choice question), the
 *    question, numbered options ("❯ 1. Red", or "  2. [✔] Salad" when several may be picked) each over an indented
 *    description, the free-text row last ("4. Type something." until something is typed there), a "Submit" row (or
 *    "Next", when more questions follow) when several may be picked, a rule, "5. Chat about this", and the hint line
 *    "Enter to select · … · Esc to cancel", which wraps onto a second line in a narrow terminal;
 *  - the review after the last question: "Review your answers", "● question" / "→ answer" pairs, then
 *    "Ready to submit your answers?" with "❯ 1. Submit answers" / "2. Cancel". From 2.1.330 there is no "Ready to
 *    submit" line (a blank line, then "❯ 1. Submit answers"), the warning reads "⚠ Some questions are unanswered", and
 *    a several-choice answer puts any item with a comma in double quotes (`Fries, "Salad, with dressing"`: server routes/v2.ts askReviewItems).
 * A question whose options carry sketches ("preview") is drawn differently: each sketch beside the option list, no
 * "Type something." row, a "Notes:" line under the sketch, "Chat about this" unnumbered, and "n to add notes" in the hint.
 * In a short terminal Claude Code scrolls the option list: "↑ 2. …" / "↓ 4. …" rows, later rows out of sight.
 * Returns null when neither is on screen. Options and the free-text row are told apart only by position, so callers
 * compare the screen with the question Claude actually asked (askMatches) before pressing anything.
 */
export interface AskOption { n: number; label: string; checked: boolean | null }
export interface AskScreen {
  kind: 'question' | 'review';
  tabs: Array<{ header: string; answered: boolean }>;
  question: string;
  options: AskOption[];
  other: AskOption | null;
  multi: boolean;
  /**
   * Where the ❯ marker is: an option's number, 'submit' for the Submit/Next row, 'chat' for "Chat about this" (on a
   * question with sketches the marker is then still drawn on the last option too, so 'chat' wins), null when it can't be seen.
   */
  cursor: number | 'submit' | 'chat' | null;
  review: Array<{ question: string; answer: string }>;
  /** The options have sketches ("n to add notes" in the hint): a number key only moves the ❯, Enter picks, and own words go in notes. */
  preview: boolean;
  /** Claude Code scrolled the option list ("↑"/"↓" rows, or it starts past option 1): not everything is on screen, so nothing here is complete. */
  scrolled: boolean;
  /** A question with sketches: the "Notes:" line. editing is true once the notes box is open (n pressed); text is what was typed in it. */
  notes: { editing: boolean; text: string } | null;
  /** The review warns that some questions are unanswered ("⚠ You have not answered all questions"). */
  unanswered: boolean;
}
/** One question as Claude's AskUserQuestion tool sent it (the hook's tool_input.questions[i]). */
export interface AskQuestion { question: string; header?: string; multiSelect?: boolean; options: Array<{ label: string; description?: string; preview?: string }> }

// From the first column, as the picker draws it: Claude's own output (a tool's description, say) is indented, and a hint in it
// over a real permission prompt must never turn that prompt's keys into a harmless-looking card's (security review, 2026-10-31).
const ASK_HINT_START = /^Enter to select\b/;
const ASK_HINT_END = /\bEsc to cancel\b/;
const ASK_TABS = /^\s*(?:←\s+)?[☐☒]\s/;
const ASK_ROW = /^(❯ | {2}|[↑↓] )(\d{1,2})\.\s(?:\[([ ✔])\]\s)?(.*)$/;
const ASK_SUBMIT = /^(❯ | {2}) {3}(?:Submit|Next)$/;
const ASK_CHAT = /^(❯ | {2})(?:\d{1,2}\.\s)?Chat about this$/;
const ASK_NOTES = /^\s{2,}Notes:\s?(.*)$/;
const ASK_RULE = /^\s*─{8,}\s*$/;
const ASK_GUTTER = /^\s*[│┃]\s?/;
/** A numbered choice row under the review ("❯ 1. Submit answers", "  2. Cancel"): an answer's wrapped lines are indented more. */
const ASK_REVIEW_CHOICE = /^(?:❯ | {2})\d{1,2}\.\s/;
export const askNorm = (t: string) => t.replace(/\s+/g, ' ').replace(/…$/, '').trim();

export function parseAsk(raw: string): AskScreen | null {
  const lines = stripSidePanel(raw).split('\n').map((l) => l.replace(/\s+$/, ''));
  const tabsOf = (l: string) => [...l.matchAll(/([☐☒])\s(.*?)(?=\s{2,}|$)/g)].map((m) => ({ header: m[2].trim(), answered: m[1] === '☒' }));
  const base: AskScreen = { kind: 'question', tabs: [], question: '', options: [], other: null, multi: false, cursor: null, review: [], preview: false, scrolled: false, notes: null, unanswered: false };
  // The review screen: its own heading, then the answers, then Claude's usual numbered choice box.
  // Only the bottom of the screen counts (blank rows don't): a picker that has been answered scrolls up out of reach.
  const near = (max: number, re: RegExp) => { for (let i = lines.length - 1, seen = 0; i >= 0 && seen <= max; i--) { if (re.test(lines[i])) return i; if (lines[i].trim()) seen++; } return -1; };
  const rv = near(24, /^Review your answers\s*$/);
  if (rv >= 0 && lines.slice(rv).some((l) => /^\s*❯?\s*1\.\s+Submit answers\b/.test(l))) {
    const review: AskScreen['review'] = [];
    let unanswered = false;
    for (const raw of lines.slice(rv + 1)) {
      const l = raw.replace(ASK_GUTTER, ' '); // a long question keeps its "│" gutter here too
      // The list ends at "Ready to submit your answers?" (2.1.311) or, with no such line (2.1.330), at the blank line
      // under the last answer or the "❯ 1. Submit answers" row itself: never read the choices as part of an answer.
      if (/^\s*Ready to submit your answers\?/.test(l) || ASK_REVIEW_CHOICE.test(raw) || (!l.trim() && review.at(-1)?.answer)) break;
      if (/^\s*⚠\s/.test(l) && !review.length) { unanswered = true; continue; } // "⚠ You have not answered all questions" / "⚠ Some questions are unanswered"
      const q = /^\s*●\s+(.*)$/.exec(l), a = /^\s*→\s+(.*)$/.exec(l);
      if (q) review.push({ question: q[1].trim(), answer: '' });
      else if (a && review.length) review[review.length - 1].answer = a[1].trim();
      else if (l.trim() && review.length) { const r = review[review.length - 1]; if (r.answer) r.answer += ' ' + l.trim(); else r.question += ' ' + l.trim(); }
    }
    let tabs: AskScreen['tabs'] = [];
    for (let i = rv - 1; i >= 0 && rv - i <= 4; i--) if (ASK_TABS.test(lines[i])) { tabs = tabsOf(lines[i]); break; }
    return { ...base, kind: 'review', tabs, review, unanswered };
  }
  // A question: the hint line near the bottom, the rule above "Chat about this", the options, the question, the tabs.
  // The hint wraps when the terminal is narrower than it ("… · Tab to switch" / "questions · Esc to cancel"): its first
  // line is found, then up to two lines after it are joined until "Esc to cancel" ends the sentence.
  const first = near(5, ASK_HINT_START);
  if (first < 0) return null;
  let hintText = lines[first];
  for (let j = first + 1; !ASK_HINT_END.test(hintText) && j <= first + 2 && j < lines.length; j++) {
    if (!lines[j].trim()) break;
    hintText += ' ' + lines[j].trim();
  }
  if (!ASK_HINT_END.test(hintText)) return null;
  let rule = -1;
  for (let i = first - 1; i >= 0 && first - i <= 6; i--) if (ASK_RULE.test(lines[i])) { rule = i; break; }
  if (rule < 0) return null;
  let tabRow = -1;
  for (let i = rule - 1; i >= 0 && rule - i <= 80; i--) if (ASK_TABS.test(lines[i])) { tabRow = i; break; }
  if (tabRow < 0) return null;
  // Options with sketches ("preview" in AskUserQuestion): each sketch is drawn beside the option list, so an option's row
  // carries a slice of it after a wide gap, and there is no "Type something." row (own words go in notes: "n to add notes").
  const sketches = /\bn to add notes\b/.test(hintText);
  const rows: AskOption[] = [];
  const question: string[] = [];
  let cursor: AskScreen['cursor'] = null;
  let scrolled = false;
  let notes: AskScreen['notes'] = null;
  let notesAt = -1;
  for (let i = tabRow + 1; i < rule; i++) {
    const m = ASK_ROW.exec(lines[i]);
    // A scrolled list starts past option 1 ("↑ 2. …"); after that the numbers still count up one by one.
    if (m && (rows.length ? Number(m[2]) === rows[rows.length - 1].n + 1 : Number(m[2]) === 1 || m[1] !== '  ')) {
      if (m[1] === '↑ ' || m[1] === '↓ ' || (!rows.length && Number(m[2]) !== 1)) scrolled = true;
      const label = sketches ? m[4].replace(/\s{3,}\S.*$/, '') : m[4];
      rows.push({ n: Number(m[2]), label: label.trim(), checked: m[3] === undefined ? null : m[3] === '✔' });
      if (m[1] === '❯ ') cursor = Number(m[2]);
    } else if (ASK_SUBMIT.test(lines[i]) && rows.length) {
      if (lines[i].startsWith('❯')) cursor = 'submit';
    } else if (sketches && ASK_NOTES.test(lines[i])) {
      // "Notes: press n to add notes" until n is pressed, then "Notes: Add notes on this design…" and what is typed.
      const t = ASK_NOTES.exec(lines[i])![1].trim();
      notes = { editing: !/^press n to add notes$/.test(t), text: /^Add notes on this design…?$/.test(t) || /^press n to add notes$/.test(t) ? '' : t };
      notesAt = i;
    } else if (notesAt >= 0 && lines[i].trim() && /^\s{12,}\S/.test(lines[i]) && !/^\s*[│┌└]/.test(lines[i])) {
      notes!.text += ' ' + lines[i].trim(); // typed notes can wrap onto the lines below
    } else if (!rows.length && lines[i].trim()) {
      // A long question (over ~80 characters) is drawn with a dim "│ " gutter on each of its lines.
      const t = lines[i].replace(ASK_GUTTER, '').trim();
      if (t) question.push(t);
    } // descriptions and wrapped labels are skipped
  }
  // "Chat about this" sits under the rule; with the ❯ on it, a number key or Enter would not pick an option.
  for (let i = rule + 1; i < first && i <= rule + 3; i++) {
    const c = ASK_CHAT.exec(lines[i]);
    if (!c) continue;
    if (lines[i].startsWith('❯')) cursor = 'chat';
    // Numbered one past the last option row when nothing is hidden; the ❯ hides the ↓ marker, so a gap is how a list scrolled under the cursor shows.
    const cn = /^.{2}(\d{1,2})\./.exec(lines[i]);
    if (cn && rows.length && Number(cn[1]) !== rows[rows.length - 1].n + 1) scrolled = true;
    break;
  }
  // The real picker always draws its ❯, at the first column: numbered text in a question or a reply never has one there.
  if (rows.length < (sketches ? 1 : 2) || !question.length || cursor === null) return null;
  const shared = { ...base, tabs: tabsOf(lines[tabRow]), question: question.join(' '), multi: rows.some((r) => r.checked !== null), cursor, preview: sketches, scrolled, notes };
  if (sketches) return { ...shared, options: rows, other: null };
  // Scrolled: the free-text row (the last one) may be out of sight, so it can't be told from an option.
  if (scrolled) return { ...shared, options: rows, other: null };
  const other = rows[rows.length - 1];
  return {
    ...shared, options: rows.slice(0, -1),
    other: { ...other, label: /^Type something\.?$/.test(other.label) ? '' : other.label },
  };
}

/** Does the screen show this question of Claude's (same text, same option labels, same kind of choice)? A scrolled list shows only part of it: no. */
export function askMatches(s: AskScreen | null, q: AskQuestion): boolean {
  if (!s || s.kind !== 'question' || s.scrolled || askNorm(s.question) !== askNorm(q.question)) return false;
  if (s.multi !== !!q.multiSelect || s.options.length !== q.options.length) return false;
  // A long label wraps onto the next line, so the screen shows a prefix of it.
  return s.options.every((o, i) => { const a = askNorm(o.label); return !!a && askNorm(q.options[i].label).startsWith(a); });
}

/**
 * Is the picker on screen one of these questions' (a question screen whose text is one of theirs, or the review of
 * exactly them), however far it has been answered, scrolled or wrapped? For cancelling: Esc is safe on any of Claude's own
 * picker for these questions, where answering needs the exact match above.
 */
export function askIsAbout(s: AskScreen | null, qs: AskQuestion[]): boolean {
  if (!s || !qs.length) return false;
  if (s.kind === 'question') return qs.some((q) => askNorm(q.question) === askNorm(s.question));
  return s.review.length > 0 && s.review.every((r) => qs.some((q) => askNorm(q.question) === askNorm(r.question)));
}

/**
 * The picker's own hint ("Enter to select · ↑/↓ to navigate · Esc to cancel", which may wrap) at the bottom of the
 * screen: from the first column, among the last five lines that aren't blank (as parseAsk looks for it). Tool output
 * quoting the hint is indented or higher up, and doesn't count. A picker too tall for the terminal still shows this
 * when parseAsk can't read it (its question has scrolled off the top).
 */
export function pickerHintShown(screen: string): boolean {
  const lines = stripSidePanel(screen).split('\n').map((l) => l.replace(/\s+$/, ''));
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 5; i--) {
    if (!lines[i]) continue;
    seen++;
    if (/^Enter to select\b/.test(lines[i]) && /\bEsc to cancel\b/.test(lines.slice(i, i + 3).join(' '))) return true;
  }
  return false;
}

/**
 * The question on screen, as AskUserQuestion would have sent it: for when neither the events nor Claude's log has it
 * (services/openAsk.ts). A scrolled list's last visible row may be the "Type something." box, which is no option.
 */
export function askFromScreen(a: AskScreen): AskQuestion {
  const rows = a.scrolled ? a.options.filter((o) => !/^Type something\.?$/.test(o.label)) : a.options;
  return { question: a.question, ...(a.tabs[0]?.header ? { header: a.tabs.length === 1 ? a.tabs[0].header : undefined } : {}), multiSelect: a.multi, options: rows.map((o) => ({ label: o.label })) };
}

/**
 * An "API error, retrying" line near the bottom of Claude's screen (where Claude Code shows it while it waits to try
 * again, such as "API Error (529 Overloaded) · Retrying in 8 seconds… (attempt 4/10)"), or null.
 */
export function retryLine(screen: string): string | null {
  if (/^Pane is dead/m.test(screen)) return null;
  const lines = screen.split('\n').map((l) => l.trim()).filter(Boolean).slice(-15);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (/\bretrying\b/i.test(l) && /api\s*error|\battempt\s*\d+|overloaded|timed?\s*out|connection error/i.test(l)) { const t = l.replace(/\s+/g, ' ').trim(); return t.length > 200 ? `${t.slice(0, 199)}…` : t; }
  }
  return null;
}
