import { typeable } from './submit.js';

/**
 * What the owner himself sent each session from CodeWorks (the Conversation window's Send, routes/sessions.ts), so that his
 * word on a console job (lib/consoleWord.ts) is taken only when it really is his. The bridge mod's UserPromptSubmit hook
 * reports the prompt a session just got, but Claude can read its own session's key, so a report alone
 * proves nothing: CodeWorks acts on it only when the same words are here, sent by the owner to that very session while a
 * console job's card showed there (`cards`: the job ids the window says it showed, a few seconds at least), and each
 * sending counts once. Only his own typing is kept: never what CodeWorks writes itself (a Handoff, Error cleanup, the
 * Interview window's change and planning messages, an Up next job, the mod's own prompts), a message holding text
 * CodeWorks put in the box (a Pick, Fix with Claude, a question card's answers: word: false), one typed in as the answer
 * to a question, one that didn't send (taken back: dropOwnerSent), or anything Claude types into its own terminal.
 *
 * Kept in memory only, by the session's tmux name: the last few messages of each session for half an hour.
 */

/** `text`: the words as matched (spaces closed up); `said`: what he wrote, line ends kept, for reading (lib/consoleWord.ts). */
export interface SentWords { text: string; said: string; at: number; cards: string[] }

/** How long a sent message can still count. */
export const SENT_MS = 30 * 60_000;
const PER_SESSION = 20;
const MAX_SESSIONS = 500;
const MAX_TEXT = 4000;

const sent = new Map<string, SentWords[]>();

/** The words as Claude Code gets them: typed (submit.ts typeable), with every run of spaces and line ends made one space. */
export const sameWords = (text: string) => typeable(text).replace(/\s+/g, ' ').trim();

/** The console job ids a window says its card showed (k3): well-formed ones only, at most 5. */
export function cleanCards(x: unknown): string[] {
  return Array.isArray(x) ? [...new Set(x.filter((c): c is string => typeof c === 'string' && /^k\d{1,6}$/.test(c)))].slice(0, 5) : [];
}

/**
 * The owner is sending `text` to the session whose tmux name is `tmux`, at `at`, while the window showed the cards of `cards`.
 * Kept only when a card showed (there is nothing for his words to decide otherwise). Returns what was kept, for
 * dropOwnerSent when it doesn't send after all.
 */
export function noteOwnerSent(tmux: string, text: string, cards: unknown, at = Date.now()): SentWords | null {
  const shown = cleanCards(cards);
  if (!tmux || typeof text !== 'string' || !shown.length) return null;
  const words = sameWords(text);
  if (!words || words.length > MAX_TEXT) return null;
  const kept: SentWords = { text: words, said: typeable(text).trim(), at, cards: shown };
  const list = (sent.get(tmux) ?? []).filter((s) => at - s.at < SENT_MS);
  list.push(kept);
  sent.delete(tmux);
  sent.set(tmux, list.slice(-PER_SESSION));
  if (sent.size > MAX_SESSIONS) sent.delete(sent.keys().next().value as string);
  return kept;
}

/** A message that didn't reach Claude after all (the send failed, or it sat in the input line): it no longer counts. */
export function dropOwnerSent(tmux: string, kept: SentWords | null): void {
  const list = kept ? sent.get(tmux) : undefined;
  const i = list ? list.indexOf(kept as SentWords) : -1;
  if (list && i >= 0) list.splice(i, 1);
}

/**
 * The newest message the owner sent this session in the last half hour that has the same words as `prompt`, taken off the
 * list (each sending counts once), or null.
 */
export function takeOwnerSent(tmux: string | undefined, prompt: unknown, now = Date.now()): SentWords | null {
  if (!tmux || typeof prompt !== 'string') return null;
  const list = sent.get(tmux);
  if (!list) return null;
  const words = sameWords(prompt);
  for (let i = list.length - 1; i >= 0; i--) {
    const s = list[i];
    if (now - s.at >= SENT_MS || s.at > now + 5_000 || s.text !== words) continue;
    list.splice(i, 1);
    return s;
  }
  return null;
}

/** Tests: forget everything. */
export function clearOwnerSent(): void { sent.clear(); }

/* ---------------- his orders ---------------- */

/**
 * Every message the owner himself sends a session from CodeWorks, card or no card (the same filter as noteOwnerSent: never
 * CodeWorks' own messages, text it put in the box, an answer to a question, a paste aimed at the terminal, or a Claude
 * session typing into another). When the session reports getting one (the bridge mod's UserPromptSubmit report,
 * services/consoleJobs.ts notePrompt), the work it starts is his order, and a console job the session asks for while on it
 * approves itself: he isn't asked twice. Kept apart from the card list above so the two never take each other's entries.
 */
const orders = new Map<string, SentWords[]>();

/** The owner is sending `text` to the session `tmux` as his own message. Returns what was kept, for dropOwnerOrder. */
export function noteOwnerOrder(tmux: string, text: string, at = Date.now()): SentWords | null {
  if (!tmux || typeof text !== 'string') return null;
  const words = sameWords(text);
  if (!words || words.length > MAX_TEXT) return null;
  const kept: SentWords = { text: words, said: typeable(text).trim(), at, cards: [] };
  const list = (orders.get(tmux) ?? []).filter((s) => at - s.at < SENT_MS);
  list.push(kept);
  orders.delete(tmux);
  orders.set(tmux, list.slice(-PER_SESSION));
  if (orders.size > MAX_SESSIONS) orders.delete(orders.keys().next().value as string);
  return kept;
}

/** A message that didn't reach Claude after all: it is no order. */
export function dropOwnerOrder(tmux: string, kept: SentWords | null): void {
  const list = kept ? orders.get(tmux) : undefined;
  const i = list ? list.indexOf(kept as SentWords) : -1;
  if (list && i >= 0) list.splice(i, 1);
}

/** The newest own message of his to this session, in the last half hour, with the same words as `prompt`, taken off the list; or null. */
export function takeOwnerOrder(tmux: string | undefined, prompt: unknown, now = Date.now()): SentWords | null {
  if (!tmux || typeof prompt !== 'string') return null;
  const list = orders.get(tmux);
  if (!list) return null;
  const words = sameWords(prompt);
  for (let i = list.length - 1; i >= 0; i--) {
    const s = list[i];
    if (now - s.at >= SENT_MS || s.at > now + 5_000 || s.text !== words) continue;
    list.splice(i, 1);
    return s;
  }
  return null;
}

/** Tests: forget every order. */
export function clearOwnerOrders(): void { orders.clear(); }
