import { isTrustPrompt, parseAsk, parsePrompt, stripSidePanel } from '../lib/prompt.js';

/**
 * Is Claude's input line empty? The box is the last two rules near the bottom (the top one may carry the session name);
 * the hints Claude shows in an empty box ("Try …", "Press up to edit queued messages") count as empty. Null when the box
 * can't be found.
 */
/** Hints Claude shows in an empty input line: a suggestion, or (while a sent message waits its turn) the queue hint. */
const INPUT_HINT = /^(?:Try "[^"]*"|Press up to edit queued messages)$/;
export function inputBoxEmpty(screen: string): boolean | null {
  const lines = stripSidePanel(screen).split('\n').map((l) => l.replace(/\s+$/, ''));
  let bottom = -1;
  for (let i = lines.length - 1; i >= 0 && lines.length - i <= 12; i--) if (/^\s*─{8,}\s*$/.test(lines[i])) { bottom = i; break; }
  let top = -1;
  for (let i = bottom - 1; i >= 0 && bottom - i <= 15; i--) if (/^\s*─{8,}/.test(lines[i])) { top = i; break; }
  if (bottom < 0 || top < 0) return null;
  const inside = lines.slice(top + 1, bottom).filter((l) => l.trim());
  if (!inside.length || !/^\s*❯/.test(inside[0])) return null;
  const text = inside.map((l) => l.replace(/^\s*❯/, '')).join(' ').trim();
  return text === '' || (inside.length === 1 && INPUT_HINT.test(text));
}

/**
 * Press Enter on what was just pasted into Claude's input line, and make sure it went (feedback: a message with a
 * screenshot sat unsent in the terminal). A fixed short wait was not enough: Claude Code turns a pasted image path
 * into "[Image #1]" by reading the file, and an Enter that arrives while it does that is swallowed. So: wait until
 * the screen stops changing, press Enter, then check the input line emptied; if our text is still sitting there (and
 * nothing else is on screen, like a question Enter would answer), press Enter again, at most twice more.
 */
export interface Term { screen(id: string): Promise<string>; sendKeys(id: string, keys: string[]): Promise<void> }
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The input box (between the last two rules near the bottom), or the bottom 12 lines when there is none. Settling
 * compares only this: the spinner above the box redraws all the time while Claude works.
 */
export function inputArea(screen: string): string {
  const lines = stripSidePanel(screen).split('\n').map((l) => l.replace(/\s+$/, ''));
  const rules = lines.map((l, i) => (/^\s*─{8,}/.test(l) ? i : -1)).filter((i) => i >= 0 && lines.length - i <= 30);
  return rules.length >= 2 ? lines.slice(rules[rules.length - 2], rules[rules.length - 1] + 1).join('\n') : lines.slice(-12).join('\n');
}

/** Wait until the input box is the same in two captures in a row (at least `min` ms, at most `max` ms). Returns the last capture. */
export async function settled(t: Term, id: string, { min = 150, max = 4000, step = 100, sleep = pause } = {}): Promise<string> {
  await sleep(min);
  let prev = await t.screen(id);
  for (let waited = min; waited < max; waited += step) {
    await sleep(step);
    const cur = await t.screen(id);
    if (inputArea(cur) === inputArea(prev)) return cur;
    prev = cur;
  }
  return prev;
}

/**
 * A question or permission prompt is open: a choice block at the bottom of the screen with its "Esc to cancel" hint
 * right below (an AskUserQuestion picker, or parsePrompt's kind). A numbered list further up (Claude's reply, or one of
 * the owner's own messages echoed as "❯ 1. …") is not one.
 */
export function dialogOpen(screen: string): boolean {
  if (parseAsk(screen)) return true;
  const p = parsePrompt(screen);
  if (!p.choices.length || !p.canCancel) return false;
  const lines = stripSidePanel(screen).split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
  return lines.slice(-8).some((l) => /Esc to cancel/i.test(l));
}

/**
 * True when it was sent (the input line emptied); false when it stayed, or a question or prompt came up meanwhile.
 * The screen is checked right before every Enter: Claude may open a permission prompt or a question while the paste
 * settles, and an Enter then would answer it (approve a command the owner never saw).
 */
export async function submitInput(t: Term, id: string, opts: { sleep?: (ms: number) => Promise<unknown>; retries?: number } = {}): Promise<boolean> {
  const sleep = opts.sleep ?? pause;
  const retries = opts.retries ?? 2;
  let screen = await settled(t, id, { sleep });
  for (let attempt = 0; ; attempt++) {
    if (inputBoxEmpty(screen) === null || dialogOpen(screen)) return false;
    await t.sendKeys(id, ['Enter']);
    screen = await settled(t, id, { min: 300, max: 3000, sleep });
    const box = inputBoxEmpty(screen);
    if (box === true) return true;
    if (box === null) return !dialogOpen(screen); // Claude moved on to another screen; a dialog covering the line is not a confirmed send
    if (attempt >= retries) return false;
  }
}

/**
 * Make Claude's input line reachable before typing (a message sent while Claude's question was
 * open was typed into the question; its Enter picked an answer or its paste cancelled it, and the message was lost).
 * Typing only ever goes into the input line. When a question or permission prompt covers it and the owner pressed Send,
 * Esc dismisses that (Claude is told he declined) and his message becomes the reply. Never types into a dialog.
 */
export async function readyForInput(t: Term, id: string, dismiss: boolean, opts: { sleep?: (ms: number) => Promise<unknown> } = {}): Promise<{ ok: true; dismissed: boolean } | { ok: false; error: string }> {
  const sleep = opts.sleep ?? pause;
  let screen = await t.screen(id);
  // One capture can catch Claude Code mid-redraw (just started, or the Terminal window resizing it): look again once
  // the screen has settled before deciding the input line isn't there.
  if (inputBoxEmpty(screen) === null) screen = await settled(t, id, { min: 200, max: 3000, sleep });
  if (inputBoxEmpty(screen) !== null) return { ok: true, dismissed: false };
  const dialog = () => dialogOpen(screen);
  if (!dialog()) return { ok: false, error: "Couldn't find Claude's input line in the terminal, so nothing was typed. Try again in a moment." };
  // Claude Code's folder-trust question: Esc there means its "No" (with "No, exit" Claude Code closes), so Send never
  // dismisses it. The owner answers it on its card.
  if (isTrustPrompt(parsePrompt(screen))) {
    return { ok: false, error: 'Claude Code is asking whether to trust this folder, so nothing was typed. Answer it in the Conversation window first.' };
  }
  if (!dismiss) return { ok: false, error: 'Claude is asking you something in the terminal, so nothing was typed. Answer it on its card, then try again.' };
  for (let presses = 0; presses < 2; presses++) {
    await t.sendKeys(id, ['Escape']);
    screen = await settled(t, id, { min: 300, max: 3000, sleep });
    if (inputBoxEmpty(screen) !== null && !parseAsk(screen)) return { ok: true, dismissed: true };
    if (!dialog()) break; // something else is on screen now: don't keep pressing keys at it
  }
  return { ok: false, error: "Claude's question didn't close, so your message wasn't typed. It's still in the message box: cancel the question on its card, then send again." };
}

/**
 * What may be typed into a session: the text without control characters, apart from line ends and tabs (\r\n and a lone
 * \r become \n). tmux pastes inside the terminal's paste brackets (ESC[200~ … ESC[201~) without looking at what is
 * between them, so an ESC[201~ in the text would end the paste early and every key after it (Shift+Tab, Enter…) would
 * reach Claude Code as typed: a code block passed on with Send to, say, could change the session's mode or send itself.
 * The same rule as Up next's jobs (services/upNext.ts jobText), plus the C1 range (\u0080-\u009f), which some terminals
 * read as ESC sequences too.
 */
export function typeable(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');
}

/** A terminal that can also take a paste: what Send types with. */
export interface Typist extends Term { paste(id: string, text: string): Promise<void> }

/**
 * Send, as the Conversation window's Send does it (routes/sessions.ts) and as Up next's jobs go (services/upNext.ts): make
 * Claude's input line reachable (readyForInput; `dismiss` lets Esc close a question covering it), paste the text, and with
 * `submit` press Enter until it went (submitInput). `raw` (a paste aimed at the Terminal window itself, no Enter) skips the
 * input-line check. `sent` is false when the text is in the input line but didn't go. Every caller's text goes through
 * typeable() first. Text that held words but nothing typeable (only control characters) is turned away before any key
 * goes: its Enter would otherwise land on an empty input line, or send whatever was already sitting in it.
 */
export const NOTHING_TO_SEND = 'That message holds nothing that can be typed (only control characters), so nothing was sent.';
export async function sendText(t: Typist, id: string, text: string, o: { submit: boolean; dismiss: boolean; raw?: boolean; sleep?: (ms: number) => Promise<unknown> }): Promise<{ ok: false; error: string } | { ok: true; dismissed: boolean; sent: boolean }> {
  const clean = typeable(text);
  // Told from what typeable() took out, not with trim(): trim() also drops \v and \f, so text of only those would pass as
  // empty and its Enter would go. Line ends turned into \n count as kept, so empty text, spaces and a bare \r\n go as before.
  if (!clean.trim() && clean !== text.replace(/\r\n?/g, '\n')) return { ok: false, error: NOTHING_TO_SEND };
  const ready = o.raw && !o.submit ? { ok: true as const, dismissed: false } : await readyForInput(t, id, o.dismiss, { sleep: o.sleep });
  if (!ready.ok) return ready;
  if (clean) await t.paste(id, clean);
  const sent = o.submit ? await submitInput(t, id, { sleep: o.sleep }) : true;
  return { ok: true, dismissed: ready.dismissed, sent };
}
