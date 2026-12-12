import { isTextStyleScreen, isTrustPrompt, parseAsk, parsePrompt, retryLine, stripSidePanel } from './prompt.js';
import { inputBoxEmpty } from '../services/submit.js';

/**
 * The prompt atlas: ONE checked-in table of the stops Claude Code can show on its screen, each with what
 * recognises it, what CodeWorks shows for it, and whether a key may ever be pressed for the person. A beginner's first
 * session stopping on a screen they have never seen, in a browser, with nothing saying it waits, is what this prevents; and
 * when Claude Code changes a dialog it is one row and one fixture to change, not a hunt through sessions.ts.
 *
 * It is a table over the recognisers that were already there and tested (`parsePrompt`, `parseAsk`, `isTrustPrompt`,
 * `isTextStyleScreen`, `retryLine`, which stay in prompt.ts and stuck.ts); it names them and adds the facts. A row is added
 * only for a screen that was really seen (`seenOn` names the Claude Code it was captured from, `fixture` the saved screen).
 * Stops nobody listed are caught at run time by `stopOf`: a screen that ends in a dialog and matches no row.
 *
 * The compatibility gate is server/test/promptAtlas.test.ts: every row's saved screens must match that row and no other,
 * its look-alikes must match none, and any row with `auto` must have both. Record a new Claude Code's screens with
 * scripts/capture-screens.ts.
 */

/** What CodeWorks shows for the stop: a question card, the folder-trust card, a notice ("may be stuck"), or nothing of its own. */
export type AtlasCard = 'question' | 'trust' | 'notice' | 'none';

/**
 * The one key CodeWorks may press by itself, and every condition for pressing it. Each condition is a field with its only
 * possible value, so a row cannot leave one out. Only the text style
 * screen has one; a new `auto` needs the owner's say-so, a fixture and look-alike fixtures that must not match.
 */
export interface AtlasAuto {
  /** The keys sent (to tmux, straight, so it counts as nobody's typing). */
  keys: readonly string[];
  /** Client servers (the clean edition) only. */
  cleanEditionOnly: true;
  /** Only in a session's first start, never a resume. */
  firstRunOnly: true;
  /** The screen must be the very same text on this many looks in a row (the watch looks about once a second). Never fewer than 2. */
  looks: 2;
  /** Once per session, whatever the screen does next. */
  oncePerSession: true;
  /** Not if the person has typed in this session since it started: then it is theirs to answer. */
  notIfTyped: true;
  /** Not while something else types into the session (a send, a paste: the session lock). */
  notWhileTyping: true;
  /** The line recorded in the session's Activity when it presses. */
  note: string;
}

export interface AtlasRow {
  /** Never changes (it names the row's fixtures). */
  id: string;
  title: string;
  /** True when this is the screen. As tight as the code it names. */
  recognise(screen: string): boolean;
  card: AtlasCard;
  /** True when the screen waits for a person to answer it (the api-retry line only informs). */
  waits: boolean;
  /** What CodeWorks does and shows for it, in plain words (also the Help text's source). */
  shows: string;
  auto?: AtlasAuto;
  /** The Claude Code version the saved screens were captured from. */
  seenOn: string;
  /** Saved screens under server/test/fixtures/atlas/ that must match this row and no other. */
  fixture: readonly string[];
  /** Saved screens that look like it and must NOT match this row. */
  lookAlikes: readonly string[];
  /**
   * Which of the saved screens above are made by hand (synthetic), not captured from a real Claude Code: the others are raw
   * captures from `seenOn` (only folder names changed). A screen made by hand shows what the recogniser must refuse; it is
   * never the proof that a real dialog still matches.
   */
  synthetic: readonly string[];
}

const alive = (screen: string) => !/^Pane is dead/m.test(screen);
const lastLines = (screen: string, n: number) => stripSidePanel(screen).split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).slice(-n);

export const ATLAS: readonly AtlasRow[] = [
  {
    id: 'folder-trust',
    title: 'Folder trust question',
    recognise: (s) => alive(s) && isTrustPrompt(parsePrompt(s)),
    card: 'trust',
    waits: true,
    shows: 'The session needs you and the Conversation window offers its two answers (No, exit / Yes, I trust this folder). CodeWorks never answers it.',
    seenOn: '2.1.316',
    fixture: ['folder-trust.txt'],
    lookAlikes: ['folder-trust-in-reply.txt'],
    synthetic: ['folder-trust-in-reply.txt'],
  },
  {
    id: 'permission-prompt',
    title: 'Permission prompt (Do you want to proceed?)',
    // A numbered choice block with its "Esc to cancel" hint under it (the same shape services/submit.ts dialogOpen refuses to type into).
    recognise: (s) => { const p = parsePrompt(s); return alive(s) && p.choices.length > 0 && !isTrustPrompt(p) && p.canCancel && /Esc to cancel/i.test(lastLines(s, 8).join('\n')); },
    card: 'question',
    waits: true,
    shows: 'The session needs you; the Conversation window shows the command and its numbered answers as buttons.',
    seenOn: '2.1.316',
    fixture: ['permission-prompt.txt'],
    lookAlikes: ['numbered-list-in-reply.txt'],
    synthetic: ['numbered-list-in-reply.txt'],
  },
  {
    id: 'ask-question',
    title: "Claude's own question (AskUserQuestion picker)",
    recognise: (s) => alive(s) && parseAsk(s) !== null,
    card: 'question',
    waits: true,
    shows: 'The Conversation window shows the question with its options as a card.',
    seenOn: '2.1.296',
    fixture: ['ask-question.txt'],
    lookAlikes: ['idle-start.txt'],
    synthetic: [],
  },
  {
    id: 'text-style',
    title: 'First run: Choose the text style',
    recognise: (s) => alive(s) && isTextStyleScreen(s),
    card: 'none',
    waits: true,
    shows: 'On a client server (the clean edition), in a session\'s first start, CodeWorks presses Enter once, which takes the highlighted Dark mode (/theme changes it later), and notes it in Activity. Anywhere else this is a stop the person answers in the Terminal.',
    auto: {
      keys: ['Enter'], cleanEditionOnly: true, firstRunOnly: true, looks: 2, oncePerSession: true, notIfTyped: true, notWhileTyping: true,
      note: "CodeWorks took Claude Code's text style screen: Dark mode. /theme changes it.",
    },
    seenOn: '2.1.316',
    fixture: ['text-style.txt'],
    lookAlikes: ['text-style-theme-list.txt', 'text-style-light-highlighted.txt', 'text-style-above-input-box.txt'],
    synthetic: ['text-style-theme-list.txt', 'text-style-light-highlighted.txt', 'text-style-above-input-box.txt'],
  },
  {
    id: 'bypass-warning',
    title: 'Bypass Permissions mode warning',
    recognise: (s) => {
      if (!alive(s)) return false;
      const lines = lastLines(s, 14).map((l) => l.trim());
      return lines.some((l) => l === 'WARNING: Claude Code running in Bypass Permissions mode') && lines.includes('Yes, I accept') && /Enter to confirm/.test(lines[lines.length - 1] ?? '');
    },
    card: 'notice',
    waits: true,
    shows: 'The stuck box says Claude Code is waiting at the Bypass Permissions warning and shows the screen; the person answers in the Terminal. CodeWorks never accepts it.',
    seenOn: '2.1.316',
    fixture: ['bypass-warning.txt'],
    lookAlikes: ['folder-trust.txt'],
    synthetic: [],
  },
  {
    id: 'mcp-elicitation',
    title: 'An MCP connector asks for input',
    recognise: (s) => alive(s) && lastLines(s, 12).some((l) => /^MCP server [“"].+[”"] requests your input$/.test(l.trim())) && /Esc to cancel/.test(lastLines(s, 1)[0] ?? ''),
    card: 'notice',
    waits: true,
    shows: 'Claude Code 2.1.76 and later also say it by hook (the session shows Waiting for your answer with the connector\'s question); the stuck box covers an older one and shows the screen. The person answers in the Terminal.',
    seenOn: '2.1.316',
    fixture: ['mcp-elicitation.txt'],
    lookAlikes: ['idle-start.txt'],
    synthetic: [],
  },
  {
    id: 'api-retry',
    title: 'API error, retrying',
    recognise: (s) => retryLine(s) !== null,
    card: 'notice',
    waits: false,
    shows: 'After a minute with nothing heard, the stuck box says "An API error, retrying, has sat on its screen" with the line. Nothing waits for a person.',
    seenOn: '2.1.311',
    fixture: ['api-retry.txt'],
    lookAlikes: ['retrying-in-reply.txt'],
    // The line's wording is Claude Code 2.1.311's (from the stuck tests); the screen around it is made by hand.
    synthetic: ['api-retry.txt', 'retrying-in-reply.txt'],
  },
];

/** The rows that recognise this screen (every fixture must give exactly one). */
export function rowsFor(screen: string): AtlasRow[] {
  return ATLAS.filter((r) => { try { return r.recognise(screen); } catch { return false; } });
}

/**
 * The row with an `auto` that this screen is, for the press made on it. Null when it is no such screen, and when ANY other
 * row also recognises it: a key is pressed only where the screen is exactly one known, harmless thing.
 */
export function autoRowFor(screen: string): (AtlasRow & { auto: AtlasAuto }) | null {
  const hits = rowsFor(screen);
  return hits.length === 1 && hits[0].auto ? (hits[0] as AtlasRow & { auto: AtlasAuto }) : null;
}

const HINT = /\b(?:Esc to (?:cancel|exit|close|go back)|Enter to (?:confirm|select|continue)|Press Enter to continue|↑\/↓ to navigate)\b/i;
const OPTION_BLOCK = /^\s*❯[ \u00a0]+\S/;

/**
 * Does the screen end in a dialog that waits for an answer? Claude Code draws a dialog INSTEAD of its input box, so with the
 * input box found at the bottom this is never a dialog (a list or hint in Claude's reply is above the box). Without the box,
 * a dialog is the last line being a key hint ("Esc to cancel", "Enter to confirm", "Press Enter to continue"), or a ❯-marked
 * option row with another indented row under it in the bottom 12 lines. The same last-block rule `numberedChoices` and
 * `trustChoices` use against look-alikes in a reply.
 */
export function dialogShaped(screen: string): boolean {
  if (!alive(screen) || inputBoxEmpty(screen) !== null) return false;
  const tail = lastLines(screen, 12);
  if (!tail.length) return false;
  if (HINT.test(tail[tail.length - 1])) return true;
  for (let i = 0; i < tail.length - 1; i++) {
    // A message of the person's echoed ("❯ text", its wrapped lines indented) is no option block: Claude's own lines
    // (● a reply, ⎿ a result, ✻ working) come after it.
    if (OPTION_BLOCK.test(tail[i]) && /^\s{2,}\S/.test(tail[i + 1]) && !tail[i + 1].includes('❯') && !tail.slice(i + 1).some((l) => /^\s*[●⎿✻✽✢✳✶·]\s/.test(l))) return true;
  }
  return false;
}

export interface Stop {
  /** The listed row (card 'notice'), or null for a screen nobody listed. */
  row: AtlasRow | null;
  /** In plain words, for the stuck box. */
  text: string;
}

/**
 * A stop CodeWorks has no card of its own for: a dialog-shaped screen that no row recognises ("a screen CodeWorks doesn't
 * know"), a row whose card is a notice, or the text style screen where nothing presses it (`clean` false). Null for a
 * screen that is no dialog and for the stops that have their own card (question, trust). It only describes: nothing here
 * presses a key.
 */
export function stopOf(screen: string, clean: boolean): Stop | null {
  const hits = rowsFor(screen).filter((r) => r.waits);
  if (hits.length) {
    const r = hits[0];
    if (r.card === 'notice') return { row: r, text: `Claude Code is waiting at: ${r.title}` };
    if (r.auto && !clean) return { row: r, text: `Claude Code is waiting at: ${r.title}` };
    return null;
  }
  if (rowsFor(screen).length) return null; // a row that only informs (the retry line)
  return dialogShaped(screen) ? { row: null, text: "Claude Code stopped at a screen CodeWorks doesn't know" } : null;
}
