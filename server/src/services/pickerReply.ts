import { askFromScreen, askMatches, parseAsk, parsePrompt, pickerHintShown, type AskQuestion, type AskScreen } from '../lib/prompt.js';

export { pickerHintShown };
import { ASK_MIN_SIZE, cancelAsk, driveAsk, makeRoom, pickerCutOff, settleScreen, type TuiIO } from '../routes/v2.js';
import { inputBoxEmpty, sendText, settled, typeable, type Typist } from './submit.js';
import { claudeWorking } from './upNext.js';

/**
 * The owner's message never stays unsent because a question picker is open (a question the Conversation
 * window couldn't read sat over Claude's input line, and his message came back "Not sent: Couldn't find Claude's input
 * line"). When he presses Send while Claude's AskUserQuestion picker covers the input line:
 *  - 'answered': the picker can be read and it is one question with an empty box for his own words ("Type something."):
 *    his message goes in that box as his answer (driveAsk, which checks the screen before every key);
 *  - 'chat': it can be read but has no such box he can use (several questions, options with sketches, a scrolled list,
 *    words already typed in the box, or words that mustn't be an answer): the highlight goes to "Chat about this"
 *    (Claude is told he'd rather talk about it), then his message is sent as a normal message;
 *  - 'esc': it can't be read at all (only its "Enter to select · … · Esc to cancel" hint can), it is the review ("Ready
 *    to submit your answers?"), or "Chat about this" couldn't be reached: Esc closes that very picker (Claude is told he
 *    declined), then his message is sent normally. An unreadable picker gets one Esc, never more.
 * The result's `note` tells him in plain words which of these happened. Returns null when no picker is in the way (the
 * input line is there, Claude is working, or it's another kind of prompt): the caller sends as before (submit.ts sendText).
 */
export type PickerHow = 'answered' | 'chat' | 'esc';
export type PickerResult = { ok: false; error: string } | { ok: true; how: PickerHow; sent: boolean; note: string };

export interface PickerOpts {
  sleep?: (ms: number) => Promise<unknown>;
  /** Hold the terminal at least `min` big while the picker is read and answered (as POST /ask does); null when not held. */
  hold?: (min: { cols: number; rows: number }) => Promise<{ resized: boolean; release(): Promise<void> } | null>;
  /** False: never type the words into the picker as an answer (see mayAnswer). */
  answer?: boolean;
}

/**
 * May these words be typed into an open question as its answer? Not a slash command or shell line (/…, !…), not a
 * message to an agent (@agent-…), not a ready-made message (`auto`: Handoff, Error cleanup) and not one sent with
 * `answer: false` (the Interview window's change and planning messages): those close the question and go as they are.
 */
export const mayAnswer = (text: string, o: { auto?: boolean; answer?: boolean } = {}) =>
  o.auto !== true && o.answer !== false && !/^\s*(?:[/!]|@agent-)/.test(text);

export const PICKER_NOTES = {
  answered: 'Claude\'s question was open, so your message went in as your answer to it (typed into its "Type something" box).',
  unconfirmed: 'Claude\'s question was open, so your message went in as your answer to it (typed into its "Type something" box), but CodeWorks couldn\'t confirm the last step. If its card is still up, answer there.',
  chat: 'Claude\'s question was open and had no box CodeWorks could type your words into, so it picked "Chat about this" (Claude is told you\'d rather talk it over) and then sent your message.',
  esc: 'Claude\'s question was open but CodeWorks couldn\'t read it, so it pressed Esc once to close it (Claude is told you declined) and then sent your message.',
  noChat: 'Claude\'s question was open and CodeWorks couldn\'t reach its "Chat about this", so it closed the question with Esc (Claude is told you declined) and then sent your message.',
  review: 'Claude\'s questions were waiting on "Submit answers", so CodeWorks closed them with Esc (Claude is told you declined) and then sent your message.',
  halfway: 'CodeWorks started typing your words into Claude\'s question but couldn\'t finish, so it closed the question with Esc (Claude is told you declined) and sent your message as a normal message.',
} as const;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The question on screen (for driveAsk, which re-reads the screen before every key). */
const asQuestion = (a: AskScreen): AskQuestion => askFromScreen(a);
const sameQuestion = (x: AskScreen | null, a: AskScreen) => !!x && x.kind === 'question' && x.question.replace(/\s+/g, ' ') === a.question.replace(/\s+/g, ' ');

export async function sendPastPicker(t: Typist, id: string, text: string, o: PickerOpts = {}): Promise<PickerResult | null> {
  const sleep = o.sleep ?? pause;
  const clean = typeable(text).trim();
  if (!clean) return null; // sendText says why nothing goes
  let screen = await t.screen(id);
  if (inputBoxEmpty(screen) !== null) return null;
  const shown = (s: string) => !!parseAsk(s) || pickerHintShown(s);
  const permission = (s: string) => { const p = parsePrompt(s); return p.choices.length > 0 && p.canCancel && !parseAsk(s); };
  if (permission(screen)) return null; // a permission prompt: sendText presses Esc on it, as before
  if (!shown(screen)) {
    // Perhaps a frame caught mid-redraw: look once more when the screen has settled.
    screen = await settled(t, id, { min: 200, max: 3000, sleep });
    if (inputBoxEmpty(screen) !== null || !shown(screen) || permission(screen)) return null;
  }
  // A picker never stands while Claude works; its hint in Claude's output while it does is no reason for an Esc.
  if (claudeWorking(screen)) return null;
  const io: TuiIO = { screen: () => t.screen(id), keys: (k) => t.sendKeys(id, k), paste: (x) => t.paste(id, x), sleep: async (ms) => { await sleep(ms); } };
  // Cut off by the terminal's size: more room first, so his words can still be the answer.
  const release = pickerCutOff(screen) && o.hold ? await makeRoom(io, o.hold) : null;
  try {
    return await replyPastPicker(t, id, text, clean, release ? await t.screen(id) : screen, io, sleep, o);
  } finally { await release?.(); }
}

async function replyPastPicker(t: Typist, id: string, text: string, clean: string, start: string, io: TuiIO, sleep: (ms: number) => Promise<unknown>, o: PickerOpts): Promise<PickerResult> {
  let screen = start;
  const shown = (s: string) => !!parseAsk(s) || pickerHintShown(s);
  const a = parseAsk(screen);

  /** The picker is gone: send the message as a normal one. */
  const thenSend = async (how: PickerHow, note: string): Promise<PickerResult> => {
    const r = await sendText(t, id, text, { submit: true, dismiss: false, sleep });
    if (!r.ok) return { ok: false, error: `Claude's question was closed, but then: ${r.error}` };
    return { ok: true, how, sent: r.sent, note };
  };
  /** After a key that should close the picker: wait until the input line is back and no picker shows. */
  const closed = async () => {
    for (let k = 0; k < 15; k++) {
      const s = await t.screen(id);
      if (!shown(s) && inputBoxEmpty(s) !== null) return true;
      await sleep(300);
    }
    return false;
  };
  const stillOpen = "Claude's question didn't close, so your message wasn't typed. It's still in the message box: cancel the question on its card, then send again.";
  const another = "Claude asked another question meanwhile, so your message wasn't typed. It's still in the message box: answer the new question on its card (or send again).";
  /** Esc on this picker (cancelAsk presses only while one of these questions shows, or one nobody can read), then the message. */
  const escThen = async (qs: AskQuestion[], note: string): Promise<PickerResult> => {
    const c = await cancelAsk(io, qs);
    if (!c.ok) return { ok: false, error: parseAsk(await t.screen(id)) ? another : stillOpen };
    if (!(await closed())) return { ok: false, error: shown(await t.screen(id)) ? another : stillOpen };
    return thenSend('esc', note);
  };

  if (!a) {
    // Nothing of it can be read but its hint: Esc once (never more: a second Esc could interrupt Claude's next turn).
    await t.sendKeys(id, ['Escape']);
    if (!(await closed())) return { ok: false, error: "Claude's question couldn't be read, so CodeWorks pressed Esc once to close it, but Claude's input line didn't come back. Your message is still in the message box: look at the conversation, then send again." };
    return thenSend('esc', PICKER_NOTES.esc);
  }
  if (a.kind === 'review') return escThen(a.review.map((r) => ({ question: r.question, options: [] })), PICKER_NOTES.review);
  const q = asQuestion(a);

  // One question with an empty box for own words: the message is the answer.
  if (o.answer !== false && a.tabs.length <= 1 && !a.preview && !a.scrolled && a.other && a.other.label === '') {
    const held = await (o.hold?.(ASK_MIN_SIZE) ?? Promise.resolve(null)).catch(() => null); // not held: answered at the size it has
    let r: Awaited<ReturnType<typeof driveAsk>>;
    try {
      if (held?.resized) await settleScreen(io);
      r = await driveAsk(io, [q], [{ picks: [], other: clean }]);
    } finally { await held?.release().catch(() => undefined); }
    if (r.ok) return { ok: true, how: 'answered', sent: true, note: PICKER_NOTES.answered };
    if (r.pressed) {
      // Keys went in but it didn't finish. Let a slow redraw land first: the Enter may have been taken after all.
      await settleScreen(io);
      const now = await t.screen(id), s = parseAsk(now);
      if (!s && inputBoxEmpty(now) !== null) return { ok: true, how: 'answered', sent: true, note: PICKER_NOTES.unconfirmed };
      if (s && s.kind === 'question' && askMatches(s, q)) return escThen([q], PICKER_NOTES.halfway);
      return { ok: false, error: s ? another : stillOpen };
    }
    // Nothing was pressed: go on as for a picker with no box.
    screen = await t.screen(id);
  }

  // "Chat about this": move the highlight down to it, one checked step at a time (on this question only), then Enter.
  let s = parseAsk(screen);
  if (sameQuestion(s, a)) {
    for (let k = 0; k < 16 && s && sameQuestion(s, a) && s.cursor !== 'chat'; k++) {
      const was = s.cursor;
      if (was === null) break;
      await t.sendKeys(id, ['Down']);
      let next: AskScreen | null = null;
      for (let w = 0; w < 10; w++) { await sleep(150); next = parseAsk(await t.screen(id)); if (!next || next.cursor !== was) break; }
      s = next;
      if (!next || next.cursor === was) break;
    }
    if (s && sameQuestion(s, a) && s.cursor === 'chat') {
      await t.sendKeys(id, ['Enter']);
      if (await closed()) return thenSend('chat', PICKER_NOTES.chat);
      // Not back yet: never Esc now (it would interrupt the turn "Chat about this" started, or decline a new question).
      return { ok: false, error: shown(await t.screen(id)) ? another : 'CodeWorks picked "Chat about this" on Claude\'s question, but Claude\'s input line didn\'t come back, so your message wasn\'t typed. It\'s still in the message box: look at the conversation, then send again.' };
    }
  }
  // "Chat about this" couldn't be reached: Esc on this question (only while it still shows).
  return escThen([q], PICKER_NOTES.noChat);
}
