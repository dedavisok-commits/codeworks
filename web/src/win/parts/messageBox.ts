import { api } from '../../lib/api';
import { useWorkbook } from '../workbook';
import { hasView } from '../docking';
import { useScreens, viewOnScreens } from '../screens/registry';
import { insertElsewhere } from '../screens/route';
import { boxOpen } from './boxOpen';

export { boxOpen, listenForInserts } from './boxOpen';

/**
 * The text without control characters, apart from line ends and tabs (\r\n and a lone \r become \n), as the server
 * types it (server/src/services/submit.ts typeable). They can't be seen in the message box, and once typed an ESC[201~
 * among them would end the terminal's paste early, so the keys after it (Shift+Tab, Enter…) would act on the session.
 */
export function typeable(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');
}

/** Does this window's worksheet for the session show a Conversation window (docked or floating)? */
function here(sessionId: string): boolean {
  const sheet = useWorkbook.getState().sheets.find((x) => x.sessionId === sessionId);
  return !!sheet && hasView(sheet.layout, 'conversation');
}

/** Does the session show a Conversation window here, or on another CodeWorks screen? */
export function hasConversationWindow(sessionId: string): boolean {
  return here(sessionId) || viewOnScreens(sessionId, 'conversation').length > 0;
}

/** Into the message box of this window's Conversation window for the session (its Composer hears this). */
function insertHere(sessionId: string, text: string) {
  window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId, text } }));
}

/** The message box of another window (main or an extra screen) showing the session with a Conversation window. */
async function insertThere(sessionId: string, text: string): Promise<boolean> {
  return viewOnScreens(sessionId, 'conversation').length > 0 && (await insertElsewhere(sessionId, text)) !== null;
}

/**
 * The session's draft holds text CodeWorks put there (a Pick, Fix with Claude, a question card's answers, Logcat lines,
 * dropped files, the phone), kept beside the draft so it survives a reload, a tab switch and another window: until the box
 * is empty again, what it sends is not the owner's own go-ahead on a console job (Send sends word: false; help console-word).
 */
const insertedKey = (sessionId: string) => `cw-draft-inserted:${sessionId}`;
export function markInserted(sessionId: string): void { try { localStorage.setItem(insertedKey(sessionId), '1'); } catch { /* storage blocked */ } }
export function clearInserted(sessionId: string): void { try { localStorage.removeItem(insertedKey(sessionId)); } catch { /* storage blocked */ } }
export function wasInserted(sessionId: string): boolean { try { return localStorage.getItem(insertedKey(sessionId)) === '1'; } catch { return false; } }

/** Add to the session's saved draft, which its message box loads when the owner switches to that tab. False: storage blocked. */
function appendDraft(sessionId: string, text: string): boolean {
  try {
    const key = `cw-draft:${sessionId}`;
    const cur = localStorage.getItem(key) ?? '';
    localStorage.setItem(key, (cur && !/\s$/.test(cur) ? cur + ' ' : cur) + text);
    markInserted(sessionId);
    return true;
  } catch { return false; }
}

/**
 * Put text in the session's message box without sending it: this window's Conversation window, else the one on another
 * screen. False when no window has one: the caller then types it into Claude's input line in the terminal, as before.
 * When this window's box for the session isn't open (its worksheet tab isn't the one showing), another screen's open box
 * for it takes the text, else it goes to that box's saved draft, which it loads when it opens (false only when storage
 * is blocked).
 */
export async function insertIntoMessageBox(sessionId: string, raw: string): Promise<boolean> {
  const text = typeable(raw);
  if (here(sessionId)) {
    if (boxOpen(sessionId)) { insertHere(sessionId, text); return true; }
    // Another screen may have its box open, with someone typing in it: a draft written under them would be overwritten.
    if (await insertThere(sessionId, text)) return true;
    return appendDraft(sessionId, text);
  }
  return insertThere(sessionId, text);
}

/**
 * Put text in the owner's message box without sending it: the worksheet's Conversation window (here or on another
 * screen), else Claude's input line in the terminal (the server refuses that while Claude is asking him something).
 * Control characters are taken out first (typeable).
 */
export async function putInMessageBox(session: { id: string; tmux?: string }, raw: string): Promise<'conversation' | 'other-tab' | 'terminal'> {
  const text = typeable(raw);
  if (here(session.id)) {
    if (boxOpen(session.id)) { insertHere(session.id, text); return 'conversation'; }
    // Its message box isn't open here to hear the event (its worksheet tab isn't the one showing): another screen's
    // open box for it, else that box's saved draft, which it loads when he goes to the tab.
    if (await insertThere(session.id, text)) return 'conversation';
    if (appendDraft(session.id, text)) return 'other-tab';
  } else {
    if (await insertThere(session.id, text)) return 'conversation';
    // A screen: main has a Conversation window for it, in a tab that isn't showing. Its saved draft, as above.
    if (useScreens.getState().follow?.sheets.some((x) => x.sessionId === session.id && x.conversation) && appendDraft(session.id, text)) return 'other-tab';
  }
  if (!session.tmux) throw new Error("This session isn't running in CodeWorks, so there is no message box to put it in.");
  await api(`/api/sessions/${encodeURIComponent(session.tmux)}/input`, { body: { text, submit: false } });
  return 'terminal';
}
