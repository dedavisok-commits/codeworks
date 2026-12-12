import type { FastifyInstance } from 'fastify';
import { browsers } from '../services/browser.js';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Ctx } from '../ctx.js';
import { ProgressTracker } from '../services/progress.js';
import { spawn } from 'node:child_process';
import os from 'node:os';
import { modeSwitchBlock } from '../lib/modeRules.js';
import { tokenUsage } from '../services/tokenUsage.js';
import { readRegularFile } from '../services/boardWatcher.js';
import { usageReport } from '../services/usageReport.js';
import { accounts, type AccountId } from '../services/accounts.js';
import { limitsOf } from '../services/accountLimits.js';
import { sessionTools, boxStatus } from '../services/sessionTools.js';
import { transcriptFor } from '../services/transcripts.js';
import { boxOfView, notOnBoxes, notOnBoxesMessage } from '../services/remote/sessionBox.js';
import { boxOfRequest } from '../services/remote/boxOfSession.js';
import { runningTmux, tmuxFor } from '../services/sessionTmux.js';
import type { Tmux } from '../services/tmux.js';
import { sessionLocks } from '../services/sessionLocks.js';
import { noteTyped } from '../services/typing.js';
import { inputBoxEmpty } from '../services/submit.js';
import { claudeWorking } from '../services/upNext.js';
import { parsePrompt, parseAsk, askMatches, askIsAbout, askNorm, pickerHintShown, stripSidePanel, type AskQuestion, type AskScreen } from '../lib/prompt.js';
import { parseFrontmatter, claudeInventory } from '../services/commands.js';
import { contextDetail } from '../services/contextGauge.js';
import { offerToMessageBox, claimDelivery } from '../services/deliver.js';
import { findSource, pickMessage, PICK_SRC_EXT, type PickForMessage } from '../services/pick.js';
import { compares, saveShot, summary, type CompareSummary } from '../services/beforeAfter.js';
import { uiFiles } from '../services/styleScan.js';
import { folderSessionDir, projectFolderOf } from '../services/sessions.js';
import { scanRootsOf } from '../services/projects.js';
import type { SessionView } from '../lib/state.js';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';
import { callingPaneOf } from '../services/callerProcess.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LAYOUT_BYTES = 64 * 1024;

/** CodeWorks 2.0 routes: session names, progress meters, worksheet layouts and templates, usage limits. */
/**
 * The permission mode from Claude's footer: the lines under the input box's bottom rule. Badges look like
 * "⏵⏵ accept edits on (shift+tab to cycle)" or "⏸ plan mode on". No badge under a visible input box = manual.
 * Returns null when the footer can't be found or is ambiguous (never guessed).
 */
export function currentMode(screen: string): string | null {
  const lines = stripSidePanel(screen).split('\n');
  const RULE = /^\s*─{8,}\s*$/;
  let rule = -1;
  for (let i = lines.length - 1; i >= 0 && lines.length - i <= 12; i--) if (RULE.test(lines[i])) { rule = i; break; }
  if (rule < 0) return null;
  const footer = lines.slice(rule + 1).filter((l) => l.trim());
  const BADGE: Array<[string, RegExp]> = [
    ['acceptEdits', /^\s*\S{0,3}\s*accept edits on\b/i], ['plan', /^\s*\S{0,3}\s*plan mode on\b/i], ['auto', /^\s*\S{0,3}\s*auto mode on\b/i],
    ['bypassPermissions', /^\s*\S{0,3}\s*bypass permissions on\b/i], ['manual', /^\s*\S{0,3}\s*(manual|default) mode on\b/i],
  ];
  const hits = new Set<string>();
  for (const l of footer.slice(0, 2)) for (const [m, re] of BADGE) if (re.test(l)) hits.add(m);
  if (hits.size > 1) return null;
  if (hits.size === 1) return [...hits][0];
  // No badge: manual, but only when this really is the input box's footer (a rule closes the box above it too).
  const top = lines.slice(Math.max(0, rule - 8), rule).some((l) => RULE.test(l));
  return top && !footer.some((l) => /\bon \(shift\+tab/i.test(l)) ? 'manual' : null;
}

/** A free, sanitised file name in `dir` (name-1.ext, name-2.ext… when taken). */
export function uniqueDest(dir: string, filename: string): string {
  const base = path.basename(filename).replace(/[^\w.@+()-]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
  let dest = path.join(dir, base);
  for (let n = 1; fs.existsSync(dest); n++) { const ext = path.extname(base); dest = path.join(dir, `${path.basename(base, ext)}-${n}${ext}`); }
  return dest;
}

/** Effort levels Claude Code offers (`claude --help`: low, medium, high, xhigh, max), lowest first. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * The /effort picker (Claude Code 2.1.296): a slider with a ▲ marker over the level labels, e.g.
 *   ──────────▲───────────────────────────────
 *   low     medium     high     xhigh      max
 *   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel
 * Returns the labels it offers and the one the marker points at, or null when the picker isn't showing.
 */
export function parseEffortPicker(screen: string): { levels: string[]; current: string } | null {
  const lines = stripSidePanel(screen).split('\n');
  if (!lines.some((l) => /←\/→ to adjust\b.*\bEsc to cancel/.test(l))) return null;
  for (let i = lines.length - 1; i > 0; i--) {
    const words: Array<{ w: string; at: number }> = [];
    for (const m of lines[i].matchAll(/\S+/g)) { if (!(EFFORTS as readonly string[]).includes(m[0])) break; words.push({ w: m[0], at: m.index! }); }
    if (words.length < 2) continue;
    const marker = [lines[i - 1], lines[i - 2] ?? ''].map((l) => l.indexOf('▲')).find((c) => c >= 0);
    if (marker === undefined) return null;
    const near = words.reduce((a, b) => (Math.abs(b.at + b.w.length / 2 - marker) < Math.abs(a.at + a.w.length / 2 - marker) ? b : a));
    return { levels: words.map((x) => x.w), current: near.w };
  }
  return null;
}

/** The newest effort level the terminal mentions: "/effort" output ("Set effort level to high …") or the banner ("… with medium effort"). */
export function lastEffort(text: string): string | null {
  let level: string | null = null;
  for (const m of text.matchAll(/\bSet effort level to (low|medium|high|xhigh|max)\b|\bwith (low|medium|high|xhigh|max) effort\b/g)) level = m[1] ?? m[2];
  return level;
}

// inputBoxEmpty lives in services/submit.ts (services use it too); re-exported for existing callers.
export { inputBoxEmpty };

/** One answer from the Conversation window's question card: option indexes (0-based) and/or typed text. */
export interface AskAnswer {
  picks: number[];
  other?: string;
  /** Notes on the picked option, for a question with sketches (Claude Code's "n to add notes"); other questions take none. */
  notes?: string;
}

/** Check (and tidy) answers against the questions; returns the cleaned answers or an error for the owner. */
export function validateAsk(questions: unknown, answers: unknown): { questions: AskQuestion[]; answers: AskAnswer[] } | { error: string } {
  if (!Array.isArray(questions) || !questions.length || questions.length > 6 || !Array.isArray(answers) || answers.length !== questions.length) return { error: 'One answer per question is required.' };
  const qs: AskQuestion[] = [];
  const as: AskAnswer[] = [];
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i] as AskQuestion, a = answers[i] as AskAnswer;
    if (!q || typeof q.question !== 'string' || !Array.isArray(q.options) || !q.options.length || q.options.length > 8
      || !q.options.every((o) => o && typeof o.label === 'string')) return { error: 'Bad question.' };
    if (!a || !Array.isArray(a.picks) || !a.picks.every((p) => Number.isInteger(p) && p >= 0 && p < q.options.length) || new Set(a.picks).size !== a.picks.length) return { error: 'Bad answer.' };
    // Typed text goes into a one-line box: line breaks would press Enter, control characters (C0, DEL and C1, which some
    // terminals read as ESC sequences) would be keystrokes.
    const other = typeof a.other === 'string' ? a.other.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 2000) : '';
    // Notes go into a one-line box the same way, and only ever belong to a picked option.
    const notes = typeof a.notes === 'string' ? a.notes.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 2000) : '';
    if (notes && a.picks.length !== 1) return { error: `Notes need one picked answer for "${q.question}".` };
    const n = a.picks.length + (other ? 1 : 0);
    if (q.multiSelect ? n < 1 : n !== 1) return { error: `Pick ${q.multiSelect ? 'at least one answer' : 'one answer'} for "${q.question}".` };
    qs.push({ question: q.question, header: typeof q.header === 'string' ? q.header : undefined, multiSelect: q.multiSelect === true, options: q.options.map((o) => ({ label: o.label })) });
    as.push({ picks: [...a.picks].sort((x, y) => x - y), ...(other ? { other } : {}), ...(notes ? { notes } : {}) });
  }
  return { questions: qs, answers: as };
}

/**
 * The note typed with files from the phone, as it is typed into the session: tabs and line ends stay, every other control
 * character goes (C0 with \r, DEL and C1, which some terminals read as ESC sequences), at most 4000 characters.
 */
export function phoneNote(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim().slice(0, 4000);
}

/** What Claude's review screen shows for an answer: the picked labels in option order, then the typed text. */
export function askAnswerText(q: AskQuestion, a: AskAnswer): string {
  return [...a.picks.map((i) => q.options[i].label), ...(a.other ? [a.other] : [])].join(', ');
}

/**
 * The items of a several-choice answer as Claude Code 2.1.330's review draws them, still as drawn: joined with ", ",
 * and an item that would read ambiguously (drawnItem: one with a comma, or one that starts with a quote) in double quotes
 * as a JSON string (`Fries, "Salad, with dressing"`). Null when the text doesn't split that way (an unclosed or bad quote).
 */
function reviewItemsAsDrawn(text: string): string[] | null {
  const items: string[] = [];
  let i = 0;
  const s = text.trim();
  while (i <= s.length) {
    if (s[i] === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      if (j >= s.length) return null;
      const quoted = s.slice(i, j + 1);
      try { JSON.parse(quoted); } catch { return null; }
      items.push(quoted);
      i = j + 1;
      if (i === s.length) break;
      if (!s.startsWith(', ', i)) return null;
      i += 2;
    } else {
      const k = s.indexOf(', ', i);
      items.push(s.slice(i, k < 0 ? s.length : k));
      if (k < 0) break;
      i = k + 2;
    }
  }
  return items;
}

/** reviewItemsAsDrawn with each quoted item read back as the text it stands for. */
export function askReviewItems(text: string): string[] | null {
  return reviewItemsAsDrawn(text)?.map((t) => (t.startsWith('"') ? JSON.parse(t) as string : t)) ?? null;
}

/**
 * How 2.1.330 draws one item of a several-choice answer (captured 2026-11-23): in quotes, as a JSON string, when it has a
 * comma or starts with a quote (`"\"Quoted\" start", Wait…, "say \"hi\", c:\\x"`); a one-choice answer is drawn as it is.
 * An item ending in a quote is taken to be quoted too (not captured): if that guess is wrong the review is refused, never
 * submitted.
 */
const drawnItem = (t: string) => (t.includes(',') || /^"|"$/.test(t) ? JSON.stringify(t) : t);

/**
 * Does Claude's review show this answer? `legacy`: the review is 2.1.311's (it has "Ready to submit your answers?"),
 * which joins the items with ", " and quotes none, so it is compared as a set of comma-separated words, as before (a
 * label may itself hold a comma). Otherwise it is 2.1.330's, compared with each wanted item drawn the way 2.1.330 draws
 * it: a one-choice answer whole and unquoted, a several-choice answer item by item (reviewItemsAsDrawn, drawnItem), so
 * a quote on screen must be exactly where the rule puts one. Whitespace is compared
 * loosely: a long answer wraps on screen.
 */
export function askReviewShows(shown: string, q: AskQuestion, a: AskAnswer, legacy = false): boolean {
  if (legacy) {
    const words = (t: string) => askNorm(t).split(/\s*,\s*/).sort().join('\n');
    return words(shown) === words(askAnswerText(q, a));
  }
  const want = [...a.picks.map((i) => q.options[i].label), ...(a.other ? [a.other] : [])].map(askNorm);
  const text = askNorm(shown);
  if (!q.multiSelect) return want.length === 1 && text === want[0];
  const items = reviewItemsAsDrawn(text)?.map(askNorm).sort();
  const drawn = want.map(drawnItem).sort();
  return !!items && items.length === drawn.length && items.every((t, k) => t === drawn[k]);
}

/** The terminal, as the question driver sees it (a fake in tests). */
export interface TuiIO { screen(): Promise<string>; keys(keys: string[]): Promise<void>; paste(text: string): Promise<void>; sleep(ms: number): Promise<void> }

/** Said when even the held size wasn't enough to read the whole picker (a session on another box isn't held at all). */
const STILL_CUT_OFF = "CodeWorks made the terminal bigger and still can't read every option. Cancel the question here, or type your answer in the message box and press Send.";

/** The least size the question driver works at: wide enough that Claude Code's hint line doesn't wrap, tall enough that its option list doesn't scroll. */
export const ASK_MIN_SIZE = { cols: 100, rows: 40 };
/** The second step for a picker still too tall at ASK_MIN_SIZE (many options, long descriptions, a long question). */
export const ASK_TALL_SIZE = { cols: 120, rows: 80 };

/** Can't the whole picker be read yet: its list is scrolled, or its top has gone off the screen (only its hint is left)? */
export const pickerCutOff = (screen: string) => { const a = parseAsk(screen); return a ? a.scrolled : pickerHintShown(screen); };

/**
 * Hold the session big enough to read the whole picker before anything is judged or pressed: ASK_MIN_SIZE, and
 * ASK_TALL_SIZE when that wasn't enough (a card never refuses a click because of the terminal's size: 2026-10-30). The
 * returned release gives the session its size back. A session that can't be held (on another box) is driven as it is.
 */
export async function makeRoom(io: Pick<TuiIO, 'screen' | 'sleep'>, hold: (min: { cols: number; rows: number }) => Promise<{ resized: boolean; release(): Promise<void> } | null>): Promise<() => Promise<void>> {
  const holds: Array<{ release(): Promise<void> }> = [];
  const release = async () => { for (const h of holds.splice(0).reverse()) await h.release().catch(() => undefined); };
  const take = async (min: { cols: number; rows: number }) => {
    const h = await hold(min).catch(() => null);
    if (!h) return;
    holds.push(h);
    if (h.resized) await settleScreen(io);
  };
  try {
    await take(ASK_MIN_SIZE);
    if (holds.length && pickerCutOff(await io.screen())) await take(ASK_TALL_SIZE);
  } catch (e) { await release(); throw e; } // a terminal that stopped answering never keeps the size held
  return release;
}

/** After a resize Claude Code redraws a moment later: wait until two reads of the screen, 250 ms apart, are the same (at most ~3 s). */
export async function settleScreen(io: Pick<TuiIO, 'screen' | 'sleep'>): Promise<void> {
  await io.sleep(400);
  let prev = await io.screen();
  for (let k = 0; k < 10; k++) {
    await io.sleep(250);
    const cur = await io.screen();
    if (cur === prev) return;
    prev = cur;
  }
}

/**
 * Decline Claude's AskUserQuestion picker (Esc: Claude is told the owner declined). Works on any picker for these questions
 * however far it was answered, scrolled, wrapped or typed into: it only needs to be one of theirs (askIsAbout). The first
 * Esc may only close the notes box or the free-text edit, so it is pressed again while a picker is still up (at most 3 times;
 * never once the picker is gone, so a second Esc can't interrupt Claude's next turn).
 */
export async function cancelAsk(io: TuiIO, qs: AskQuestion[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const about = (screen: string) => { const s = parseAsk(screen); return !!s && (qs.length === 0 || askIsAbout(s, qs)); };
  const now = await io.screen();
  // Claude at work has no picker up, whatever its output looks like, and Esc would stop it.
  if (claudeWorking(now)) return { ok: false, error: "Claude is working, so there's no question to cancel." };
  // Too tall to read, only its hint at the bottom: one Esc (never more, a second could interrupt Claude's next turn).
  if (!parseAsk(now) && pickerHintShown(now)) {
    await io.keys(['Escape']);
    await io.sleep(500);
    return pickerHintShown(await io.screen()) ? { ok: false, error: 'Pressed Esc, but the question is still showing. Type your answer in the message box and press Send.' } : { ok: true };
  }
  if (!about(now)) return { ok: false, error: "Claude isn't showing that question in the terminal." };
  for (let k = 0; k < 3; k++) {
    await io.keys(['Escape']);
    await io.sleep(500);
    if (!about(await io.screen())) return { ok: true };
  }
  return { ok: false, error: 'Pressed Esc three times, but the question is still showing. Type your answer in the message box and press Send.' };
}

/** What Claude's picker shows, in a few plain words, for an error that says where a drive stopped. */
export function describeAskScreen(s: AskScreen | null): string {
  if (!s) return 'nothing that reads as a question';
  if (s.kind === 'review') return s.unanswered ? 'the review, which says some questions are unanswered' : 'the review screen';
  const cut = (t: string) => (t.length > 50 ? `${t.slice(0, 47)}...` : t);
  if (s.scrolled) return `an option list that is scrolled (too short to show everything) for "${cut(s.question)}"`;
  const at = s.cursor === null ? 'no visible highlight'
    : s.cursor === 'submit' ? 'the highlight on the Submit row'
      : s.cursor === 'chat' ? 'the highlight on "Chat about this"'
        : `the highlight on option ${s.cursor}${s.options[s.cursor - 1] ? ` (${cut(s.options[s.cursor - 1].label)})` : s.other && s.cursor === s.other.n ? ' (the box for your own words)' : ''}`;
  return `"${cut(s.question)}" with ${at}`;
}

/**
 * Answer Claude's AskUserQuestion picker with keys, one verified step at a time (key sequences checked against the
 * real TUI, Claude Code 2.1.311). The path is chosen from what the screen shows (its hint line), never assumed:
 *  - a question with sketches (hint has "n to add notes"): a number key only MOVES the ❯ highlight; Enter picks. So the
 *    number key, then wait until the highlight is verifiably on that option (not on "Chat about this", where the ❯
 *    stays drawn on the last option too), then Enter. With notes: the highlight (stepped off the option and back first
 *    when it was already there, since notes stay only with an option the highlight moved onto), `n`, paste the notes,
 *    wait until they show, Enter (it picks the option and keeps the notes; Esc would only close the notes box);
 *  - one choice (no sketches): the option's number key, which picks it and moves to the next question;
 *  - several choices: each option's number key toggles its box; then Down to the Submit row (Next, when more
 *    questions follow) and Enter;
 *  - typed text: Down to the "Type something" row, paste the text there (it ticks that row when several may be
 *    picked), then Enter (one choice) or Down to Submit and Enter (several);
 *  - after the last question (or a lone several-choice one) Claude shows "Review your answers": checked against what
 *    the owner picked (it shows no notes), then "1" (Submit answers). A lone one-choice question has no review: its answer
 *    submits it.
 * `step`: answer only the one question showing now (a picker part-way through, however it got there), and stop once
 * the screen has moved on from it: the card then shows what comes next.
 * The highlight may be anywhere (the arrow keys in the Terminal window): on the box for own words a number key would be
 * typed into it, so it is moved onto the options first, and a one-choice number key that doesn't take is followed by
 * moving the highlight there and Enter.
 * Before every key the screen must still show the question being answered, or nothing more is sent. A failure after
 * keys went out names the question it stopped on and what the screen showed instead (`pressed` is then true).
 */
export async function driveAsk(rawIo: TuiIO, questions: AskQuestion[], answers: AskAnswer[], opts: { step?: boolean } = {}): Promise<{ ok: true } | { ok: false; error: string; pressed: boolean }> {
  let pressed = false;
  const io: TuiIO = { screen: () => rawIo.screen(), sleep: (ms) => rawIo.sleep(ms), keys: async (k) => { pressed = true; return rawIo.keys(k); }, paste: async (t) => { pressed = true; return rawIo.paste(t); } };
  const fail = (error: string) => ({ ok: false as const, error, pressed });
  const read = async () => {
    let s: AskScreen | null = null;
    for (let k = 0; k < 5; k++) { s = parseAsk(await io.screen()); if (s) return s; await io.sleep(200); }
    return s;
  };
  /**
   * Re-read until the screen shows what the last key should have led to. Claude redraws a moment after a key (longer
   * after a long typed answer), so the first capture may still be the step before: wait for the redraw (up to ~4 s)
   * instead of reading a stale screen as a mismatch. Returns the last screen seen either way.
   */
  const until = async (ok: (s: AskScreen | null) => boolean, tries = 20) => {
    let s: AskScreen | null = null;
    for (let k = 0; k < tries; k++) { s = parseAsk(await io.screen()); if (ok(s)) return s; await io.sleep(200); }
    return s;
  };
  // A scrolled list may just be the screen before a resize was redrawn: give Claude a moment before judging it.
  const first = await until((x) => !x || !x.scrolled, 12) ?? await read();
  if (!first) return fail("Claude isn't showing its question in the terminal any more.");
  if (first.scrolled) return fail(STILL_CUT_OFF);
  if (first.kind !== 'question' || !askMatches(first, questions[0]) || (!opts.step && first.tabs.some((t) => t.answered))) {
    return fail('The terminal shows a different question, or it was partly answered there. This card follows what the terminal shows: look at it again, or cancel the question here.');
  }
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i], a = answers[i];
    const step = questions.length > 1 ? `Question ${i + 1} of ${questions.length} ("${q.question.length > 60 ? `${q.question.slice(0, 57)}...` : q.question}")` : `The question ("${q.question.length > 60 ? `${q.question.slice(0, 57)}...` : q.question}")`;
    // Stopped: say which question, what failed, and what the screen showed; nothing more is sent.
    const stuck = async (what: string) => fail(`${step}: ${what}. The screen showed ${describeAskScreen(parseAsk(await io.screen()))}; nothing more was sent. Try again, or cancel the question here.`);
    // A question with sketches has no "Type something." row (other: null); only typing needs it.
    const here = (x: AskScreen | null): x is AskScreen => !!x && askMatches(x, q) && (!!x.other || !a.other) && (x.preview || !a.notes);
    let s = await until(here);
    if (!here(s)) {
      const shown = parseAsk(await io.screen());
      if (a.other && shown && askMatches(shown, q) && !shown.other) return fail(`${step}: this question shows sketches, so Claude Code takes your own words only as notes on an option. Pick an option and put the words in its notes box.`);
      if (a.notes && shown && askMatches(shown, q) && !shown.preview) return fail(`${step}: this question has no sketches, so Claude Code has no notes box for it. Nothing was pressed for it.`);
      if (shown?.scrolled) return fail(`${step}: ${STILL_CUT_OFF}`);
      return pressed ? stuck('the terminal no longer shows this question') : fail(`The terminal no longer shows "${q.question}"; nothing more was sent.`);
    }
    /** The highlight is on something other than an option, where a number key doesn't do what it does on the options. */
    const offOptions = (x: AskScreen) => x.cursor !== null && !x.options.some((o) => o.n === x.cursor);
    const moveTo = async (target: number | 'submit') => {
      for (let k = 0; k < 14 && s; k++) {
        if (s.cursor === target) return true;
        const order: Array<number | 'submit'> = [...s.options.map((o) => o.n), ...(s.other ? [s.other.n] : []), ...(s.multi ? ['submit' as const] : [])];
        const from = s.cursor === null ? -1 : s.cursor === 'chat' ? order.length : order.indexOf(s.cursor), to = order.indexOf(target);
        if (from < 0 || to < 0) return false;
        await io.keys([to > from ? 'Down' : 'Up']);
        await io.sleep(150);
        // Wait for the cursor to move, so a slow redraw doesn't earn a second key press.
        const was = s.cursor;
        const next = await until((x) => !here(x) || x.cursor !== was, 10);
        if (!here(next)) return false;
        s = next;
      }
      return false;
    };
    const type = async (text: string) => {
      if (!(await moveTo(s!.other!.n))) return false;
      await io.paste(text);
      await io.sleep(250);
      const landed = (x: AskScreen | null) => {
        const shown = x?.other?.label ?? '';
        return here(x) && !!shown && askNorm(text).startsWith(askNorm(shown)) && (!q.multiSelect || x.other!.checked === true);
      };
      const next = await until((x) => !here(x) || landed(x));
      if (!here(next)) return false;
      s = next;
      return landed(next);
    };
    if (s.preview) {
      // Sketches: a number key moves the highlight, Enter picks. Nothing is pressed to pick until the highlight is
      // verifiably on the wanted option (it can also sit on "Chat about this", with the ❯ still drawn on the last option).
      const target = a.picks[0] + 1;
      const name = `option ${target} (${q.options[a.picks[0]].label})`;
      const onTarget = (x: AskScreen | null): x is AskScreen => here(x) && x.cursor === target;
      let moved = false;
      if (s.cursor !== target) {
        await io.keys([String(target)]);
        const arrived = await until((x) => !here(x) || x.cursor === target);
        if (!onTarget(arrived)) return stuck(`couldn't move the highlight to ${name}`);
        s = arrived;
        moved = true;
      }
      if (a.notes) {
        const notes = a.notes;
        // Claude Code (2.1.311) keeps notes with the option the highlight last MOVED onto. From the untouched first option, or
        // after the number key of the option already highlighted, Enter would save the notes with "(no option selected)". So
        // when the wanted option is highlighted without a move, step off it and back on (the review screen would show it).
        if (!moved) {
          const N = q.options.length;
          const off = target < N ? target + 1 : target - 1;
          for (const [key, want] of [[target < N ? 'Down' : 'Up', off], [target < N ? 'Up' : 'Down', target]] as const) {
            await io.keys([key]);
            const stepped = await until((x) => !here(x) || x.cursor === want);
            if (!here(stepped) || stepped.cursor !== want) return stuck(`couldn't move the highlight off and back onto ${name} (Claude Code only keeps notes with an option the highlight moved onto)`);
            s = stepped;
          }
        }
        await io.keys(['n']);
        const open = await until((x) => !here(x) || (x.cursor === target && !!x.notes?.editing));
        if (!onTarget(open) || !open.notes?.editing) return stuck(`couldn't open the notes box for ${name}`);
        await io.paste(notes);
        await io.sleep(250);
        // The box shows the start of what was pasted (long notes wrap under the "Notes:" line).
        const compact = (t: string) => t.replace(/\s+/g, '');
        const typed = (x: AskScreen | null): x is AskScreen => onTarget(x) && !!x.notes?.editing && !!x.notes.text && compact(notes).startsWith(compact(x.notes.text));
        const landed = await until((x) => !here(x) || typed(x));
        if (!typed(landed)) return stuck(`the notes didn't land in the notes box for ${name}`);
        s = landed;
      }
      await io.keys(['Enter']);
    } else if (!q.multiSelect) {
      if (a.other) {
        if (!(await type(a.other))) return stuck(`couldn't type your answer into the box for your own words`);
        await io.keys(['Enter']);
      } else {
        // On the box for own words a digit would be typed into it, and on "Chat about this" nothing would pick the option.
        if (offOptions(s) && !(await moveTo(a.picks[0] + 1))) return stuck(`couldn't move the highlight to option ${a.picks[0] + 1}`);
        await io.keys([String(a.picks[0] + 1)]);
      }
    } else {
      if (offOptions(s) && !(await moveTo(s.options[0].n))) return stuck("couldn't move the highlight onto the options");
      for (const o of s.options) {
        if (o.checked !== a.picks.includes(o.n - 1)) { await io.keys([String(o.n)]); await io.sleep(120); }
      }
      const ticked = (x: AskScreen | null) => here(x) && x.options.every((o) => o.checked === a.picks.includes(o.n - 1));
      const next = await until((x) => !here(x) || ticked(x));
      if (!ticked(next)) return stuck("couldn't tick the answers");
      s = next;
      if (a.other && !(await type(a.other))) return stuck("couldn't type your answer into the box for your own words");
      if (!(await moveTo('submit'))) return stuck("couldn't move to the Submit row");
      await io.keys(['Enter']);
    }
    await io.sleep(400);
    // Wait until Claude has moved on from this question (to the next one, the review, or closed the picker).
    let moved = await until((x) => !x || !askMatches(x, q));
    // A one-choice number key that didn't take: the highlight, then Enter, which picks whatever it is on. The screen may only
    // be slow, and an Enter then lands on what came next, so first a Down has to be seen moving the highlight on this question.
    if (moved && askMatches(moved, q) && !moved.preview && !q.multiSelect && !a.other) {
      const was = moved.cursor;
      await io.keys(['Down']);
      const next = await until((x) => !here(x) || x.cursor !== was, 10);
      if (next && here(next) && next.cursor !== was) {
        s = next;
        if (await moveTo(a.picks[0] + 1)) { await io.keys(['Enter']); await io.sleep(400); moved = await until((x) => !x || !askMatches(x, q)); }
      } else moved = next; // it had moved on after all
    }
    if (moved && askMatches(moved, q)) return stuck('pressed the answer, but Claude Code did not move on from this question');
  }
  if (opts.step) return { ok: true };
  const lone = questions.length === 1 && !questions[0].multiSelect;
  // The review (or, for a lone one-choice question, the picker closing). A null parse can be a half-drawn frame, so
  // it only counts once read() has seen nothing several times in a row. A lone one-choice question is also done when
  // the screen moved on to another question: Claude, given the answer, may ask its next one at once.
  // It must be a whole new question (none of its tabs answered) and still there on a second look, so a half-drawn frame of
  // this one (its text cut short) doesn't count.
  const followUp = (x: AskScreen | null) => lone && !!x && x.kind === 'question' && !askMatches(x, questions[0]) && !x.tabs.some((tb) => tb.answered);
  let end = await until((x) => !x || x.kind === 'review' || followUp(x));
  if (end && followUp(end)) { await io.sleep(200); const again = parseAsk(await io.screen()); if (!followUp(again) || again!.question !== end.question) end = again ?? null; }
  if (!end) end = await read();
  if (!end || followUp(end)) return lone ? { ok: true } : fail('The questions closed before the review; look at the conversation to see what Claude got.');
  if (end.kind !== 'review') return fail(`After the last answer the terminal showed ${describeAskScreen(end)} instead of the review; nothing more was sent. This card follows what the terminal shows: look at it again, or cancel the question here.`);
  // Which review this is: 2.1.311's has "Ready to submit your answers?" and never quotes an item; 2.1.330's has neither.
  // Only below the review's own heading (Claude's output above it may quote that line), without Claude Code's side panel.
  const shot = stripSidePanel(await io.screen()), head = [...shot.matchAll(/^Review your answers\s*$/gm)].at(-1)?.index ?? -1;
  const legacy = head >= 0 && /^\s*Ready to submit your answers\?/m.test(shot.slice(head));
  const same = end.review.length === questions.length && end.review.every((r, i) => askNorm(r.question) === askNorm(questions[i].question) && askReviewShows(r.answer, questions[i], answers[i], legacy));
  if (!same) return fail(end.unanswered
    ? "Claude's review says some questions are unanswered, so it was NOT submitted. This card now shows the review: submit it or cancel it here."
    : "Claude's review doesn't match what you picked, so it was NOT submitted. This card now shows the review: submit it or cancel it here.");
  const box = parsePrompt(await io.screen());
  if (box.choices[0]?.label !== 'Submit answers') return fail("Couldn't find Submit answers on the review. Cancel the question here, or try again.");
  await io.keys(['1']);
  // Confirm the review went away (Claude took the answers).
  const gone = await until((x) => !x || x.kind !== 'review', 15);
  if (gone && gone.kind === 'review') return fail('Pressed Submit answers, but the review is still showing. Try again, or cancel the question here.');
  return { ok: true };
}

/**
 * "Submit answers" on Claude's review screen, for a picker that was part-way through when the card took it over (the
 * card shows the review and its Submit button). `review`: the answers the card showed, which the screen must still show.
 */
export async function submitReview(io: TuiIO, review: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const screen = await io.screen();
  const s = parseAsk(screen);
  if (s?.kind !== 'review' || !Array.isArray(review) || JSON.stringify(s.review) !== JSON.stringify(review)) return { ok: false, error: "Claude's review changed. Look at it again before submitting." };
  if (parsePrompt(screen).choices[0]?.label !== 'Submit answers') return { ok: false, error: "Couldn't find Submit answers on the review. Cancel the question here, or try again." };
  await io.keys(['1']);
  for (let k = 0; k < 15; k++) {
    await io.sleep(200);
    if (parseAsk(await io.screen())?.kind !== 'review') return { ok: true };
  }
  return { ok: false, error: 'Pressed Submit answers, but the review is still showing. Try again, or cancel the question here.' };
}

/** Subagent names from the init line of `claude -p --output-format stream-json` (its `agents` list). */
export function parseInitAgents(line: string): string[] | null {
  try {
    const d = JSON.parse(line) as Record<string, unknown>;
    if (d.type !== 'system' || d.subtype !== 'init') return null;
    return (Array.isArray(d.agents) ? d.agents : []).filter((n): n is string => typeof n === 'string' && /^[\w:.-]{1,100}$/.test(n));
  } catch { return null; }
}

/** Claude Code's built-in subagents, which have no file on disk to describe them. */
const BUILTIN_AGENTS: Record<string, string> = {
  'general-purpose': 'General-purpose agent for research and multi-step tasks',
  Explore: 'Fast, read-only search of the code',
  Plan: 'Plans an implementation (read-only)',
  'statusline-setup': "Sets up Claude Code's status line",
};

/** name/description of every *.md agent file in `dir` (front matter only; nothing is run). */
export function scanAgentDir(dir: string, prefix = ''): Array<{ name: string; description: string }> {
  let files: string[];
  // Regular files only (a repo's .claude/agents/x.md -> /dev/zero must not hang the server), first 8 KB of each.
  try { files = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name).slice(0, 200); } catch { return []; }
  return files.map((f) => {
    const buf = readRegularFile(path.join(dir, f), 4 * 1024 * 1024);
    const text = buf ? buf.subarray(0, 8192).toString('utf8') : '';
    const { meta } = parseFrontmatter(text);
    return { name: prefix + (meta.name || f.replace(/\.md$/, '')), description: (meta.description ?? '').replace(/\\n/g, ' ').slice(0, 300) };
  });
}

const agentCache = new Map<string, { at: number; names: Promise<string[] | null> }>();
/** Ask Claude Code which subagents exist in `cwd`, the same safe way claudeInventory asks for commands. Cached 10 minutes. */
export function agentInventory(cwd: string, bin = 'claude'): Promise<string[] | null> {
  const hit = agentCache.get(cwd);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.names;
  const names = new Promise<string[] | null>((resolve) => {
    let done = false;
    const finish = (v: string[] | null) => { if (!done) { done = true; resolve(v); try { child.kill('SIGTERM'); } catch { /* gone */ } } };
    // Headless, hooks off, nothing saved, user settings only, no MCP servers, and an invalid model so nothing reaches the API.
    const child = spawn(bin, ['-p', 'x', '--model', 'codeworks-inventory-only', '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--settings', '{"disableAllHooks":true}', '--setting-sources', 'user', '--strict-mcp-config'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) { const v = parseInitAgents(buf.slice(0, i)); buf = buf.slice(i + 1); if (v) return finish(v); }
      if (buf.length > 4 * 1024 * 1024) finish(null);
    });
    child.on('error', () => finish(null));
    child.on('exit', () => finish(null));
    setTimeout(() => finish(null), 25_000).unref();
  });
  agentCache.set(cwd, { at: Date.now(), names });
  void names.then((v) => { if (!v) agentCache.delete(cwd); });
  return names;
}

/** Screens a worksheet layout is saved for: 1 is the main window, 2 and 3 are the extra screens. */
export const MAX_SCREEN = 3;

/** The kv row holding a project folder's layout on one screen: `layout:<folder>` for main, `layout@N:<folder>` for screen N. */
export const layoutKey = (folder: string, screen = 1) => (screen > 1 ? `layout@${screen}:${folder}` : `layout:${folder}`);

/**
 * The screen a layout request names: undefined for main (absent, 1 or "1"), 2 or 3 for an extra screen (the number or
 * exactly its digit), null for anything else (0, 4, "x", 2.5, "02", null…), which the routes refuse.
 */
export function screenParam(x: unknown): 2 | 3 | undefined | null {
  if (x === undefined) return undefined;
  const n = typeof x === 'number' ? x : typeof x === 'string' && String(Number(x)) === x ? Number(x) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_SCREEN) return null;
  return n === 1 ? undefined : (n as 2 | 3);
}

export default async function v2Routes(app: FastifyInstance, ctx: Ctx) {
  const progress = new ProgressTracker(ctx.kv);

  app.put('/api/sessions/:id/name', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return reply.code(400).send({ error: 'Invalid session id' });
    const { name } = (req.body ?? {}) as { name?: string };
    if (typeof name !== 'string') return reply.code(400).send({ error: 'name is required' });
    ctx.sessions.setName(id, name);
    if (name.trim() && !(await callingPaneOf(ctx.sessions, req))) ctx.sessions.keepHelper(id, 'named'); // his name on a helper makes it his
    return { ok: true, name: ctx.sessions.nameOf(id) ?? '' };
  });

  app.get('/api/names', async () => ({ names: ctx.kv.get<Record<string, string>>('sessionNames', {}) }));

  app.get('/api/sessions/:id/progress', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = ctx.sessions.get(id);
    if (!v) return reply.code(404).send({ error: 'Unknown session' });
    // The whole-plan meter is a project's: a folder session has its step checklist only.
    const proj = folderSessionDir(v) ? undefined : ((ctx.snapshot.projects ?? []) as Array<{ path: string; plan?: { file: string } }>).find((p) => v.cwd === p.path || v.cwd.startsWith(p.path + path.sep));
    const planFile = proj?.plan ? path.join(proj.path, proj.plan.file) : null;
    return progress.compute(v, planFile, Date.now(), proj?.path);
  });

  // Worksheet layouts: remembered per project folder and per screen. Main's row is `layout:<folder>`,
  // extra screen N's is `layout@N:<folder>` (layoutKey), so each CodeWorks window saves only its own row and no two
  // ever write the same one. Named templates with one default; a template may carry its screens' parts (`screens`),
  // stored and returned as they come.
  /** `layout`: the row for ?screen= (main's without one); `screens`: every extra screen's row, when a folder is given. */
  /** The Projector template (present: true) presents a session when applied; it is never a project's starting layout. */
  const presents = (t: unknown) => (t as { present?: unknown } | null | undefined)?.present === true;
  /** The startup default, or null when there is none or it is a Projector template (one saved before that was refused). */
  const defaultOf = (tpl: { templates: Record<string, unknown>; defaultName: string | null }) =>
    (tpl.defaultName && !presents(tpl.templates[tpl.defaultName]) ? tpl.defaultName : null);
  app.get('/api/layouts', async (req, reply) => {
    const { folder, screen } = req.query as { folder?: unknown; screen?: unknown };
    const n = screenParam(screen);
    if (n === null) return reply.code(400).send({ error: 'Bad screen' });
    const tpl = ctx.kv.get<{ templates: Record<string, unknown>; defaultName: string | null }>('layoutTemplates', { templates: {}, defaultName: null });
    const f = typeof folder === 'string' && folder ? folder : null;
    const screens: Record<string, unknown> = {};
    if (f) for (let s = 2; s <= MAX_SCREEN; s++) screens[s] = ctx.kv.get<unknown>(layoutKey(f, s), null);
    return { layout: f ? ctx.kv.get<unknown>(layoutKey(f, n), null) : null, screens, templates: tpl.templates, defaultName: defaultOf(tpl) };
  });
  /** Saves one screen's row ({folder, layout, screen?}; no screen = main); `layout: null` forgets it. */
  app.put('/api/layouts', async (req, reply) => {
    const { folder, layout, screen } = (req.body ?? {}) as { folder?: string; layout?: unknown; screen?: unknown };
    const n = screenParam(screen);
    if (n === null) return reply.code(400).send({ error: 'Bad screen' });
    if (typeof folder !== 'string' || !folder.startsWith('/') || JSON.stringify(layout ?? null).length > MAX_LAYOUT_BYTES) return reply.code(400).send({ error: 'Bad layout' });
    ctx.kv.set(layoutKey(folder, n), layout);
    return { ok: true };
  });
  app.put('/api/layout-templates', async (req, reply) => {
    const { name, layout, makeDefault, remove } = (req.body ?? {}) as { name?: string; layout?: unknown; makeDefault?: boolean; remove?: boolean };
    if (typeof name !== 'string' || !name.trim() || name.length > 60) return reply.code(400).send({ error: 'Template name required (max 60)' });
    const tpl = ctx.kv.get<{ templates: Record<string, unknown>; defaultName: string | null }>('layoutTemplates', { templates: {}, defaultName: null });
    if (remove) { delete tpl.templates[name]; if (tpl.defaultName === name) tpl.defaultName = null; }
    else {
      if (layout !== undefined) {
        if (JSON.stringify(layout).length > MAX_LAYOUT_BYTES) return reply.code(400).send({ error: 'Layout too large' });
        tpl.templates[name] = layout;
      }
      if (!(name in tpl.templates)) return reply.code(404).send({ error: 'No such template' });
      if (makeDefault && presents(tpl.templates[name])) return reply.code(400).send({ error: 'The Projector template presents a session when you apply it, so it cannot be the startup default.' });
      if (makeDefault) tpl.defaultName = name;
    }
    tpl.defaultName = defaultOf(tpl);
    ctx.kv.set('layoutTemplates', tpl);
    return tpl;
  });

  /** Each account's windows and usage-credits state; `limits` and `credits` stay Main's (older pages). */
  app.get('/api/limits', async () => {
    const ids = accounts().map((a) => a.id);
    const byAccount: Record<string, { limits: unknown; credits: unknown }> = {};
    for (const id of ids) byAccount[id] = { limits: limitsOf(ctx, id), credits: await creditsState(id) };
    return { limits: limitsOf(ctx, '1'), credits: byAccount['1'].credits, byAccount };
  });
  /** On usage credits right now? Since when, until when, and (with one account) tokens used since then (all projects). */
  const creditsState = async (account: AccountId = '1') => {
    const c = ctx.kv.get<{ since: number; windows: string[]; until: number } | null>(account === '2' ? 'credits:2' : 'credits', null);
    if (!c || c.until <= Date.now()) return null;
    // The transcripts can't be split by account, so with two accounts a token count would be both accounts' together.
    if (accounts().length > 1) return { ...c };
    const u = await tokenUsage.usageSince(c.since);
    return { ...c, tokensSince: u.total, usageSince: u };
  };
  const accountParam = (q: unknown): AccountId => ((q as { account?: string } | undefined)?.account === '2' ? '2' : '1');
  app.get('/api/usage/credits', async (req) => ({ credits: await creditsState(accountParam(req.query)) }));
  /** Claude Code's own /usage report (headless, free, cached 10 minutes), run as the asked account (default Main). */
  app.get('/api/usage/report', async (req) => ({ report: await usageReport((req.query as { refresh?: string }).refresh === '1', 'claude', accountParam(req.query)) }));

  /** Switch Claude's permission mode (Shift+Tab cycles it in Claude Code); reads the mode off the screen until it matches. */
  const MODES = ['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const;
  const modeLocks = sessionLocks; // shared with Send (routes/sessions.ts)
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Read the mode from screen text with currentMode, retrying briefly while Claude redraws. */
  const readMode = async (t: Tmux, id: string): Promise<{ mode: string | null; screen: string }> => {
    let screen = '';
    for (let k = 0; k < 4; k++) {
      screen = await t.screen(id);
      const m = currentMode(screen);
      if (m) return { mode: m, screen };
      await sleep(250);
    }
    return { mode: null, screen };
  };
  app.post('/api/sessions/:id/mode', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { mode } = (req.body ?? {}) as { mode?: string };
    const t = await runningTmux(ctx, id);
    if (!t) return reply.code(404).send({ error: 'No such terminal session' });
    if (!mode || !(MODES as readonly string[]).includes(mode)) return reply.code(400).send({ error: 'Unknown mode' });
    if (modeLocks.has(id)) return reply.code(409).send({ error: 'Already changing the mode.' });
    // Shift+Tab steps THROUGH other modes (auto, bypass) on the way; while Claude is working it could act in one of
    // them. Only switch when it is idle.
    // Mid-work only the most permissive mode the session offers can be reached safely (nothing riskier on the way).
    const sv = ctx.sessions.get(id);
    const block = modeSwitchBlock({ target: mode, current: sv?.permissionMode === 'default' ? 'manual' : sv?.permissionMode, working: sv?.status === 'working', bypassAvailable: sv?.bypassAvailable === true });
    if (block) return reply.code(409).send({ error: block });
    modeLocks.add(id);
    const settle = (m: string) => { const v = ctx.sessions.get(id); if (v) { v.permissionMode = m; ctx.sessions.schedulePush(); } };
    try {
      const first = await readMode(t, id);
      // Shift+Tab inside a permission dialog would move its highlighted answer: refuse until it is answered.
      if (parsePrompt(first.screen).choices.length || parseAsk(first.screen)) return reply.code(409).send({ error: "Answer Claude's question first, then change the mode." });
      if (!first.mode) return reply.code(409).send({ error: "Couldn't read Claude's current mode; nothing was changed." });
      const start = first.mode;
      if (start === mode) { settle(start); return { ok: true, mode }; }
      // Cycle with Shift+Tab, re-reading after every press; one full cycle without the target means it isn't offered.
      let now: string | null = start;
      for (let i = 0; i < MODES.length + 1; i++) {
        await t.sendKeys(id, ['BTab']);
        await sleep(350);
        now = (await readMode(t, id)).mode;
        if (now === null) break;
        if (now === mode) { settle(mode); return { ok: true, mode }; }
        if (now === start) { settle(start); return reply.code(409).send({ error: `Claude doesn't offer that mode in this session; it is still in ${start}.` }); }
      }
      // Lost track of the footer: try to put it back where it started, then say exactly where it is.
      for (let i = 0; i < MODES.length && now !== start; i++) {
        await t.sendKeys(id, ['BTab']);
        await sleep(350);
        now = (await readMode(t, id)).mode;
      }
      if (now) settle(now);
      return reply.code(409).send({ error: now === start ? `Couldn't switch; it is back in ${start}.` : `Couldn't switch, and the mode is now ${now ?? 'unknown'}: check the Terminal window.` });
    } finally { modeLocks.delete(id); }
  });

  /** The tmux of this running session (this server's, or its box's), or null when there is none (services/sessionTmux.ts). */
  const tmuxOk = (id: string) => runningTmux(ctx, id);

  /** The session's effort level as the terminal last showed it (banner or /effort output); null if it never did. */
  app.get('/api/sessions/:id/effort', async (req, reply) => {
    const { id } = req.params as { id: string };
    const t = await tmuxOk(id);
    if (!t) return reply.code(404).send({ error: 'No such terminal session' });
    return { level: lastEffort(await t.capture(id, 3000, false)) };
  });

  /**
   * Set Claude's effort for THIS session only: type /effort, move the picker's slider with ←/→ (reading where it is
   * after every step), then "s" (this session only; Enter would also save it as the default for new sessions). Once the
   * terminal confirms it, the session remembers it as the level it runs at, for Resume.
   */
  app.post('/api/sessions/:id/effort', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { level } = (req.body ?? {}) as { level?: string };
    const t = await tmuxOk(id);
    if (!t) return reply.code(404).send({ error: 'No such terminal session' });
    if (!level || !(EFFORTS as readonly string[]).includes(level)) return reply.code(400).send({ error: 'Unknown effort level' });
    if (modeLocks.has(id)) return reply.code(409).send({ error: 'Already changing a setting in this session.' });
    if (ctx.sessions.get(id)?.status === 'working') return reply.code(409).send({ error: 'Claude is working. Wait until it is idle (or press Stop), then change the effort.' });
    modeLocks.add(id);
    try {
      const screen = await t.screen(id);
      if (parsePrompt(screen).choices.length || parseAsk(screen)) return reply.code(409).send({ error: "Answer Claude's question first, then change the effort." });
      const empty = inputBoxEmpty(screen);
      if (empty !== true) return reply.code(409).send({ error: empty === false ? "There's unsent text in Claude's input line (Terminal window). Send or clear it first." : "Couldn't find Claude's input line; nothing was changed." });
      await t.paste(id, '/effort');
      await sleep(250);
      await t.sendKeys(id, ['Enter']);
      let picker: ReturnType<typeof parseEffortPicker> = null;
      for (let k = 0; k < 12 && !picker; k++) { await sleep(250); picker = parseEffortPicker(await t.screen(id)); }
      if (!picker) return reply.code(409).send({ error: "The effort picker didn't open; check the Terminal window." });
      const cancel = async (error: string) => { await t.sendKeys(id, ['Escape']); return reply.code(409).send({ error }); };
      if (!picker.levels.includes(level)) return await cancel(`This model doesn't offer ${level} effort (it offers ${picker.levels.join(', ')}). Nothing was changed.`);
      const steps = picker.levels.indexOf(level) - picker.levels.indexOf(picker.current);
      for (let k = 0; k < Math.abs(steps); k++) { await t.sendKeys(id, [steps > 0 ? 'Right' : 'Left']); await sleep(120); }
      await sleep(200);
      if (parseEffortPicker(await t.screen(id))?.current !== level) return await cancel("Couldn't move the effort slider; nothing was changed.");
      await t.sendKeys(id, ['s']);
      for (let k = 0; k < 8; k++) {
        await sleep(250);
        const after = await t.screen(id);
        if (!parseEffortPicker(after) && lastEffort(after) === level) { ctx.sessions.noteEffortSet(id, level); return { ok: true, level }; }
      }
      return reply.code(409).send({ error: "Sent, but couldn't confirm the new effort level; check the Terminal window." });
    } finally { modeLocks.delete(id); }
  });

  /** Context gauge detail: fill history, compaction marks, turns left, what fills the window. */
  app.get('/api/sessions/:id/context', async (req, reply) => {
    const v = ctx.sessions.get((req.params as { id: string }).id);
    if (!v) return reply.code(404).send({ error: 'Unknown session' });
    return contextDetail(ctx, v.id, (req.query as { breakdown?: string }).breakdown === '1');
  });

  /**
   * Compact now: type /compact (with optional "what to keep" instructions) into the session, with the same checks as
   * the effort picker: idle, no question on screen, nothing half-typed in Claude's input line.
   */
  app.post('/api/sessions/:id/compact', async (req, reply) => {
    const { id } = req.params as { id: string };
    const raw = (req.body as { instructions?: unknown } | undefined)?.instructions;
    const t = await tmuxOk(id);
    if (!t) return reply.code(404).send({ error: 'No such terminal session' });
    if (raw !== undefined && typeof raw !== 'string') return reply.code(400).send({ error: 'instructions must be text' });
    // One line, no control characters: it is typed after "/compact ".
    const instructions = (raw ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (modeLocks.has(id)) return reply.code(409).send({ error: 'Already changing a setting in this session.' });
    if (ctx.sessions.get(id)?.status === 'working') return reply.code(409).send({ error: 'Claude is working. Wait until it is idle (or press Stop), then compact.' });
    modeLocks.add(id);
    try {
      const screen = await t.screen(id);
      if (parsePrompt(screen).choices.length || parseAsk(screen)) return reply.code(409).send({ error: "Answer Claude's question first, then compact." });
      const empty = inputBoxEmpty(screen);
      if (empty !== true) return reply.code(409).send({ error: empty === false ? "There's unsent text in Claude's input line (Terminal window). Send or clear it first." : "Couldn't find Claude's input line; nothing was sent." });
      await t.paste(id, instructions ? `/compact ${instructions}` : '/compact');
      await sleep(250);
      await t.sendKeys(id, ['Enter']);
      ctx.sessions.markAnswered(id);
      return { ok: true };
    } finally { modeLocks.delete(id); }
  });

  /**
   * Answer Claude's AskUserQuestion picker from the Conversation window. The card sends the questions as the hook
   * reported them plus the owner's answers; nothing is pressed unless the screen shows those very questions (driveAsk
   * re-reads it before every key). The session is held at least 100 x 40 while it drives (a narrow terminal wraps the
   * picker's hint and a short one scrolls its list, which hides what the driver must read), or ASK_TALL_SIZE when that
   * isn't enough, and given its size back after (makeRoom). { cancel: true } presses Esc on the picker instead (Claude is
   * told you declined): on a part-answered, scrolled, wrapped or too-tall picker too, and again while a picker is still up
   * (the first Esc may only close the notes box). { step: true } answers just the question on screen (driveAsk), and
   * { submitReview: true, review } presses Submit answers on the review. A second answer waits its turn (8 s at most).
   */
  app.post('/api/sessions/:id/ask', async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as { questions?: unknown; answers?: unknown; cancel?: boolean; step?: boolean; submitReview?: boolean; review?: unknown };
    const t = await tmuxOk(id);
    if (!t) return reply.code(404).send({ error: 'No such terminal session' });
    for (let waited = 0; modeLocks.has(id) && waited < 8000; waited += 100) await sleep(100);
    if (modeLocks.has(id)) return reply.code(409).send({ error: 'CodeWorks is still busy with this session. Try again in a moment.' });
    modeLocks.add(id);
    noteTyped(id, Date.now(), { auto: !!(await callingPaneOf(ctx.sessions, req)) }); // Up next holds the session's next job for a minute after (services/typing.ts)
    try {
      if (b.cancel === true) {
        const qs = (Array.isArray(b.questions) ? (b.questions as AskQuestion[]) : []).filter((q) => q && typeof q.question === 'string' && Array.isArray(q.options));
        const r = await cancelAsk({ screen: () => t.screen(id), keys: (k) => t.sendKeys(id, k), paste: (text) => t.paste(id, text), sleep: async (ms) => { await sleep(ms); } }, qs);
        if (!r.ok) return reply.code(409).send({ error: r.error });
        ctx.sessions.markAnswered(id);
        return { ok: true };
      }
      const io: TuiIO = { screen: () => t.screen(id), keys: (k) => t.sendKeys(id, k), paste: (text) => t.paste(id, text), sleep: async (ms) => { await sleep(ms); } };
      if (b.submitReview === true) {
        const r = await submitReview(io, b.review);
        if (!r.ok) return reply.code(409).send({ error: r.error });
        ctx.sessions.markAnswered(id);
        return { ok: true };
      }
      const v = validateAsk(b.questions, b.answers);
      if ('error' in v) return reply.code(400).send({ error: v.error });
      if (b.step === true && v.questions.length !== 1) return reply.code(400).send({ error: 'One question at a time.' });
      // A session on another box has its terminal there (CodeWorks' sizing is for this box's tmux only): it is driven as it is.
      const release = await makeRoom(io, async (min) => (ctx.sessions.hostOf(id) ? null : (await ctx.termSizes?.hold(id, min)) ?? null));
      try {
        const r = await driveAsk(io, v.questions, v.answers, { step: b.step === true });
        if (!r.ok) return reply.code(409).send({ error: r.error, pressed: r.pressed });
      } finally { await release(); }
      ctx.sessions.markAnswered(id);
      return { ok: true };
    } finally { modeLocks.delete(id); }
  });

  /**
   * Subagents the owner can direct a message at in this project: Claude Code's own list (built-ins, user and plugin
   * agents) plus the project's .claude/agents files, with descriptions from their front matter. Without a project (a
   * folder session's Composer): the user and plugin agents only.
   */
  app.get('/api/subagents', async (req, reply) => {
    const { project, session } = req.query as { project?: string; session?: string };
    // A session on another box (by the session the window names, or a '<box>:<name>' project): this server's agents
    // (its ~/.claude, its folder of the same path) are not that box's, so none are listed.
    const onBox = boxOfRequest(ctx, { session, project });
    if (onBox) return { agents: [], complete: false, note: notOnBoxesMessage(onBox) };
    let projectDir: string | null = null;
    if (project !== undefined && project !== '') {
      try { if (typeof project !== 'string' || !path.isAbsolute(project)) throw new Error('project folder required'); projectDir = ctx.sessions.resolveProjectDir(project); }
      catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
    }
    const dir = projectDir ?? os.homedir(); // where Claude Code is asked (as /api/commands does without a project)
    const [names, inv] = await Promise.all([agentInventory(dir), claudeInventory(dir)]);
    const described = new Map<string, string>();
    for (const p of inv?.plugins ?? []) for (const a of scanAgentDir(path.join(p.path, 'agents'), `${p.name}:`)) described.set(a.name, a.description);
    for (const a of scanAgentDir(path.join(os.homedir(), '.claude', 'agents'))) described.set(a.name, a.description);
    const projectAgents = projectDir ? scanAgentDir(path.join(projectDir, '.claude', 'agents')) : [];
    for (const a of projectAgents) described.set(a.name, a.description);
    const all = new Set([...(names ?? []), ...projectAgents.map((a) => a.name)]);
    all.delete('claude'); // the main conversation itself ("Main" in the menu)
    const agents = [...all].sort((a, b) => a.localeCompare(b)).map((name) => ({ name, description: described.get(name) || BUILTIN_AGENTS[name] || '' }));
    return { agents, complete: names !== null };
  });

  /** Any file dropped from a desktop: saved in the session's uploads folder (uploadDirFor) keeping its name. */
  /**
   * Phone → Claude (/phone.html, also the Android "Share → CodeWorks" target): any files (screenshots, PDFs, recordings…)
   * saved in the session's uploads folder (uploadDirFor: its project's, or a folder session's own) (images as
   * phone-<time>.<ext>, other files under their own name),
   * then their paths (and an optional note) typed into Claude's input line. "send" also presses Enter.
   * Fields must come before the files in the form: session, note, mode.
   */
  app.post('/api/phone/send', async (req, reply) => {
    const fields: Record<string, string> = {};
    const saved: string[] = [];
    let dir = '';
    const undo = () => { for (const f of saved) fs.rmSync(f, { force: true }); };
    for await (const part of req.parts({ limits: { fileSize: 200 * 1024 * 1024, files: 10, fields: 10, fieldSize: 20_000 } })) {
      if (part.type === 'field') { fields[part.fieldname] = String(part.value ?? ''); continue; }
      if (!dir) {
        const id = fields.session ?? '';
        let running: Tmux | null;
        try { running = await runningTmux(ctx, id); } catch (e) { part.file.resume(); undo(); throw e; }
        if (!running) { part.file.resume(); undo(); return reply.code(404).send({ error: 'That session is not running.' }); }
        // Its files would land on this server's disk, where Claude on the box can't read them.
        const box = ctx.sessions.hostOf(id);
        if (box) { part.file.resume(); undo(); return reply.code(409).send({ error: notOnBoxesMessage(box) }); }
        const cwd = ctx.sessions.get(id)?.cwd || (await ctx.tmux.list().catch(() => [])).find((x) => x.name === id)?.cwd;
        if (!cwd) { part.file.resume(); return reply.code(400).send({ error: 'Unknown folder for that session' }); }
        try { dir = uploadDirFor(ctx, ctx.sessions.get(id), cwd); } catch (e) { part.file.resume(); undo(); throw e; }
      }
      const stamp = new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');
      const imgExt = path.extname(part.filename || '').toLowerCase().match(/^\.(png|jpe?g|webp|gif|heic|heif)$/)?.[0];
      const dest = /^image\//.test(part.mimetype) && (imgExt || !part.filename)
        ? uniqueDest(dir, `phone-${stamp}${imgExt ?? '.png'}`)
        : uniqueDest(dir, part.filename || `phone-${stamp}`);
      const tmp = `${dest}.part-${process.pid}`;
      try { await pipeline(part.file, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o644 })); } catch (err) { fs.rmSync(tmp, { force: true }); undo(); throw err; }
      if (part.file.truncated) { fs.rmSync(tmp, { force: true }); undo(); return reply.code(413).send({ error: `${part.filename || 'A file'} is larger than 200 MB; nothing was sent` }); }
      fs.renameSync(tmp, dest);
      saved.push(dest);
    }
    if (!saved.length) return reply.code(400).send({ error: 'No files' });
    const id = fields.session;
    const note = phoneNote(fields.note ?? '');
    const text = `${note ? note + ' ' : ''}${saved.join(' ')}${note ? '' : saved.length > 1 ? ' (files from my phone)' : ' (file from my phone)'}`;
    const v = ctx.sessions.get(id);
    // "Just add it": into the Conversation message box on the PC when one is open (its Send button then works),
    // else Claude's input line in the terminal as before. "Send now" still types it and presses Enter.
    let where: 'conversation' | 'terminal' = 'terminal';
    if (fields.mode !== 'send' && v && (await offerToMessageBox(ctx, v.id, text))) where = 'conversation';
    else {
      const t = tmuxFor(ctx, id); // This server's: a box session was refused above
      noteTyped(id, Date.now(), { sent: fields.mode === 'send' });
      await t.paste(id, text);
      if (fields.mode === 'send') { await new Promise((r) => setTimeout(r, 120)); await t.sendKeys(id, ['Enter']); ctx.sessions.markAnswered(id); }
    }
    if (v) ctx.sessions.ingest({ ts: Date.now(), session_id: v.id, project: v.project, agent: 'main', kind: 'note', summary: `📱 ${saved.length} file${saved.length > 1 ? 's' : ''} from the phone ${fields.mode === 'send' ? 'sent to Claude' : where === 'conversation' ? 'added to the message box' : 'added to the input line'}`, payload: { files: saved } });
    return { ok: true, files: saved, sent: fields.mode === 'send', where };
  });

  /** A Conversation window takes text the server offered it (see services/deliver.ts). */
  app.post('/api/deliver/:id/claim', async (req) => ({ ok: claimDelivery((req.params as { id: string }).id) }));

  /** Tools & connectors window: what this session has and has used (from its transcript), plus connector settings. */
  app.get('/api/sessions/:id/tools', async (req, reply) => {
    const v = ctx.sessions.get((req.params as { id: string }).id);
    if (!v) return reply.code(404).send({ error: 'Unknown session' });
    const file = transcriptFor(ctx, v.id);
    // A box session: what its log shows it used (the local copy), but no connector settings or skill list, since those
    // would be read from this server's folder of the same path (and its ~/.claude), not the box's.
    if (boxOfView(v)) return { ...sessionTools.report(file, null), inventory: null };
    const proj = ((ctx.snapshot.projects ?? []) as Array<{ path: string }>).find((p) => v.cwd === p.path || v.cwd.startsWith(p.path + '/'));
    const dir = proj?.path ?? v.cwd;
    const inv = await claudeInventory(dir).catch(() => null);
    return { ...sessionTools.report(file, dir, v?.account), inventory: inv ? { skills: inv.skills ?? [], agents: inv.agents ?? [], plugins: inv.plugins } : null };
  });
  /** On this box: OpenClaw's gateway and the assistant project's services. Read-only. */
  app.get('/api/box/status', async () => boxStatus());

  /** Tokens used on a project (all its sessions, subagents and workflow agents) and, optionally, by one session. */
  app.get('/api/tokens', async (req, reply) => {
    const { project, session } = req.query as { project?: string; session?: string };
    const sid = typeof session === 'string' && /^[0-9a-f-]{36}$/i.test(session) ? session : undefined;
    const box = sid ? boxOfView(ctx.sessions.get(sid)) : undefined;
    if (box) {
      // A box session's folder is a path on the box: checked against that box's project folders as text (never looked up on
      // this server's disk), and counted from the copies of that box's logs only.
      const dir = boxProjectFolder(ctx, box, project);
      if (!dir) return reply.code(400).send({ error: `Not a project folder on ${box}` });
      return tokenUsage.forProject(dir, sid, Date.now(), box);
    }
    let dir: string;
    try { dir = ctx.sessions.resolveProjectDir(String(project ?? '')); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
    return tokenUsage.forProject(dir, sid);
  });

  /** Browser window → Claude: a PNG of the tab (visible area or whole page) saved in the session's uploads, path returned. */
  app.post('/api/browser/shot', async (req, reply) => {
    const { session, win, fullPage } = (req.body ?? {}) as { session?: string; win?: string; fullPage?: boolean };
    const key = `${session ?? ''}:${win ?? ''}`;
    if (!/^[\w-]{1,64}:[\w-]{1,64}$/.test(key)) return reply.code(400).send({ error: 'Bad window' });
    const view = ctx.sessions.get(session!);
    if (!view?.cwd) return reply.code(404).send({ error: 'Unknown session' });
    const shot = await browsers.screenshot(key, fullPage === true);
    if (!shot) return reply.code(409).send({ error: 'This browser window has nothing open yet.' });
    const dir = uploadDirFor(ctx, view);
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');
    const dest = uniqueDest(dir, `browser-${stamp}.png`);
    fs.writeFileSync(dest, shot.png, { flag: 'wx', mode: 0o644 });
    return { path: dest, url: shot.url, title: shot.title, bytes: shot.png.length };
  });

  /**
   * Pick (services/pick.ts): the picked elements of a Browser window with the owner's notes → their screenshots saved in
   * the session's uploads, where each is made (in its project; none for a folder session), and one message for Claude
   * (the window puts it in the message box, not sent).
   */
  app.post('/api/browser/pick', async (req, reply) => {
    const { session, win, picks } = (req.body ?? {}) as { session?: string; win?: string; picks?: Array<{ id?: unknown; note?: unknown }> };
    const key = `${session ?? ''}:${win ?? ''}`;
    if (!/^[\w-]{1,64}:[\w-]{1,64}$/.test(key)) return reply.code(400).send({ error: 'Bad window' });
    if (!Array.isArray(picks) || !picks.length || picks.length > 20) return reply.code(400).send({ error: 'Nothing picked' });
    const view = ctx.sessions.get(session!);
    if (!view?.cwd) return reply.code(404).send({ error: 'Unknown session' });
    const notes = new Map<string, string>();
    for (const p of picks) if (typeof p.id === 'string' && /^p\d{1,6}$/.test(p.id)) notes.set(p.id, typeof p.note === 'string' ? p.note.slice(0, 2000) : '');
    const items = browsers.picksOf(key, [...notes.keys()]);
    if (!items?.length) return reply.code(409).send({ error: 'Those picks are gone (the browser tab closed). Pick again.' });
    // Where each element is made is looked up in the session's project only: a folder session's folder is never searched.
    const projectDir = sessionProject(ctx, view)?.path ?? null;
    const dir = uploadDirFor(ctx, view);
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');
    const files = projectDir ? await uiFiles(projectDir, PICK_SRC_EXT) : [];
    const out: PickForMessage[] = [];
    for (const it of items) {
      let shot: string | null = null;
      if (it.png) { shot = uniqueDest(dir, `pick-${stamp}-${it.n}.png`); fs.writeFileSync(shot, it.png, { flag: 'wx', mode: 0o644 }); }
      out.push({ n: it.n, info: it.info, shot, sources: projectDir ? await findSource(projectDir, it.info, files) : [], note: notes.get(it.id) ?? '', pageUrl: it.pageUrl });
    }
    // Before / after (services/beforeAfter.ts): the whole window as it is now, so it can be compared with how it looks
    // once Claude has made the change. A window that can't be photographed still sends its picks.
    const whole = await browsers.windowShot(key).catch(() => null);
    let compare: CompareSummary | null = null;
    if (whole) {
      const at = Date.now();
      const before = { path: saveShot(dir, 'before', whole.png, at), url: whole.url, title: whole.title.slice(0, 300), at, width: whole.width, height: whole.height, scroll: whole.scroll };
      compare = summary(compares.start({ key, sessionId: view.id, kind: 'browser', from: 'pick', before }));
    }
    const first = items[0];
    const text = pickMessage(out, { url: first.pageUrl, title: first.title, windowShot: compare?.before.path });
    // The picks stay until the window says the message is in the message box (picksDone): a refused delivery loses nothing.
    return { text, count: out.length, ids: items.map((i) => i.id), compare };
  });

  app.post('/api/sessions/:id/drop', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await runningTmux(ctx, id))) return reply.code(404).send({ error: 'No such terminal session' });
    // Files dropped for a box session would land on this server's disk, where Claude on the box can't read them.
    const box = ctx.sessions.hostOf(id);
    if (box) return reply.code(409).send({ error: notOnBoxesMessage(box) });
    const view = ctx.sessions.get(id);
    const cwd = view?.cwd || (await ctx.tmux.list().catch(() => [])).find((s) => s.name === id)?.cwd;
    if (!cwd) return reply.code(400).send({ error: 'Unknown working folder for this session' });
    // Always the project folder, even if Claude has cd'd into a subfolder; a folder session's own uploads folder.
    const dir = uploadDirFor(ctx, view, cwd);
    const saved: Array<{ path: string; bytes: number }> = [];
    const undo = () => { for (const f of saved) fs.rmSync(f.path, { force: true }); };
    for await (const part of req.files({ limits: { fileSize: 500 * 1024 * 1024, files: 20 } })) {
      const dest = uniqueDest(dir, part.filename || 'file');
      // Stream to a temporary name (never a half file under the real name); 'wx' never follows a pre-existing link.
      const tmp = `${dest}.part-${process.pid}-${Date.now()}`;
      try {
        await pipeline(part.file, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o644 }));
      } catch (err) { fs.rmSync(tmp, { force: true }); undo(); throw err; }
      if (part.file.truncated) { fs.rmSync(tmp, { force: true }); undo(); return reply.code(413).send({ error: `${path.basename(dest)} is larger than 500 MB; nothing was saved` }); }
      fs.renameSync(tmp, dest);
      saved.push({ path: dest, bytes: fs.statSync(dest).size });
    }
    if (!saved.length) return reply.code(400).send({ error: 'No files' });
    return { files: saved };
  });
}

/**
 * The project folder on a box holding `folder`, worked out as text: `folder` absolute and written the plain way, under one
 * of that box's project folders in Settings. Null otherwise (a root itself isn't a project). Nothing is looked up on
 * this server's disk, where the same path is something else.
 */
export function boxProjectFolder(ctx: Ctx, box: string, folder: unknown): string | null {
  if (typeof folder !== 'string' || !folder.startsWith('/') || folder.length > 4096 || /[\u0000-\u001f]/.test(folder)) return null;
  const norm = path.posix.normalize(folder).replace(/\/+$/, '');
  if (!norm || norm !== folder.replace(/\/+$/, '')) return null; // no "..", "." or doubled slashes
  const roots = [...((ctx.settings.get().boxes ?? []).find((b) => b.id === box)?.projectRoots ?? [])].sort((x, y) => y.length - x.length);
  // The project is the first folder under the deepest root holding it, as the box's events name it (remote/ingest.ts).
  const root = roots.find((r) => norm.startsWith(r + '/'));
  return root ? `${root}/${norm.slice(root.length + 1).split('/')[0]}` : null;
}

/**
 * The project a session works in: the project folder holding its folder (its real path, checked by resolveProjectDir)
 * and its name. Null for a folder session, for a session whose folder isn't in a project (their folders are
 * never used as a project), and for a session on another box (its folder is on the box; services/remote/sessionBox.ts).
 */
export function sessionProject(ctx: Ctx, view: SessionView | undefined, cwd = view?.cwd): { name: string; path: string } | null {
  // A session on another box: its folder is a path on the box, and the this server folder of that path is someone else's.
  if (folderSessionDir(view) || !cwd || boxOfView(view)) return null;
  const p = projectFolderOf(cwd, scanRootsOf(ctx.settings.get()));
  if (!p) return null;
  try { return { name: p.name, path: ctx.sessions.resolveProjectDir(p.path) }; } catch { return null; }
}

/**
 * Where files sent to a session are saved (drops, pastes, phone, Browser shots, Pick, Phone window media): a folder
 * session's own <stateDir>/uploads, never the folder it works in; otherwise the uploads of the project holding the
 * session's folder (safeUploadDir), as before. Any other session: 409, and nothing is saved.
 */
export function uploadDirFor(ctx: Ctx, view: SessionView | undefined, cwd = view?.cwd): string {
  // Files for a box session must land on the box (spec step 11); saving them in this server's folder of the same path
  // would hand Claude a path that isn't there for it, and write into whatever this server has at that path.
  const box = boxOfView(view);
  if (box) throw notOnBoxes(box);
  const own = folderSessionDir(view);
  if (own) return path.join(ctx.sessions.stateDirFor(own), 'uploads');
  const project = sessionProject(ctx, view, cwd);
  if (!project) throw Object.assign(new Error("This session's folder isn't a project, so files can't be saved for it."), { statusCode: 409 });
  return safeUploadDir(project.path);
}

/**
 * <project>/.codeworks/uploads, created if needed, refusing to proceed if any part of it is a symlink that
 * resolves outside the project (a planted link must not redirect uploads elsewhere on disk). Both folders are made
 * readable only by the owner's account (lib/privateFolder.ts; a LEAVE_AS_IS project's are left as they are).
 */
export function safeUploadDir(project: string): string {
  const real = fs.realpathSync(project);
  const dir = path.join(real, '.codeworks', 'uploads');
  for (const p of [path.join(real, '.codeworks'), dir]) {
    try { if (fs.lstatSync(p).isSymbolicLink()) throw Object.assign(new Error('Upload folder is a symlink; refusing'), { statusCode: 400 }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.realpathSync(dir).startsWith(real + path.sep)) throw Object.assign(new Error('Upload folder resolves outside the project'), { statusCode: 400 });
  keepCodeworksPrivate(path.join(real, '.codeworks'), ['uploads']);
  return dir;
}
