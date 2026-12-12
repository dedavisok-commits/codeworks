import { api } from './api';
import { parsePrompt, type ParsedPrompt, type PromptChoice } from '../win/parts/options';
import { onMsg, post } from '../win/screens/bus';
import { isScreenNo, participating, screenOpen } from '../win/screens/registry';
import { SCREEN, type ScreenNo } from '../win/screens/protocol';

/** The prompt each answer surface is currently SHOWING, by tmux (the ribbon's Allow uses what the Conversation shows). */
export const shownPrompts = new Map<string, ParsedPrompt>();

/**
 * What the other CodeWorks windows (main, the extra screens) show, by tmux and then by screen: a
 * Conversation window moved to a screen still lets main's ribbon Allow answer what it shows.
 */
export const remoteShown = new Map<string, Map<ScreenNo, ParsedPrompt>>();

/** Tell the other windows what this one shows for that tmux now (null: nothing to answer there any more). */
export function announceShown(tmux: string, prompt: ParsedPrompt | null) {
  if (participating()) post({ t: 'prompt-shown', screen: SCREEN, tmux, prompt });
}

/**
 * What the ribbon's Allow may answer: what this window shows, else what another window that is still open shows (a
 * screen that crashed says no goodbye; the registry drops it once its lock is gone).
 */
export function shownPrompt(tmux: string): ParsedPrompt | undefined {
  const here = shownPrompts.get(tmux);
  if (here) return here;
  for (const [n, p] of remoteShown.get(tmux) ?? []) if (screenOpen(n)) return p;
  return undefined;
}

const isPrompt = (p: unknown): p is ParsedPrompt => {
  const x = p as ParsedPrompt | null;
  return !!x && typeof x === 'object' && typeof x.signature === 'string' && Array.isArray(x.choices) && x.choices.length > 0
    && x.choices.every((c) => !!c && typeof c.key === 'string' && typeof c.label === 'string');
};

onMsg((m) => {
  if (!participating()) return;
  if (m.t === 'prompt-shown') {
    if (!isScreenNo(m.screen) || m.screen === SCREEN || typeof m.tmux !== 'string') return;
    const by = remoteShown.get(m.tmux) ?? new Map<ScreenNo, ParsedPrompt>();
    if (isPrompt(m.prompt)) by.set(m.screen, m.prompt); else by.delete(m.screen);
    if (by.size) remoteShown.set(m.tmux, by); else remoteShown.delete(m.tmux);
    return;
  }
  // That screen closed or reloads (bye), or a new copy of it started (hello: after a reload, or after the old one died
  // without a goodbye): what it showed is gone. Its cards say what they show once they are up.
  if (m.t === 'screen-bye' || m.t === 'screen-hello') {
    for (const [tmux, by] of remoteShown) if (by.delete(m.screen) && !by.size) remoteShown.delete(tmux);
  }
  // A window that (re)joined, main after a reload above all, hears what this one shows.
  if (m.t === 'main-hello' || m.t === 'screen-hello') for (const [tmux, p] of shownPrompts) announceShown(tmux, p);
});

export const readPrompt = async (tmux: string): Promise<ParsedPrompt> =>
  parsePrompt((await api<{ text: string }>(`/api/sessions/${encodeURIComponent(tmux)}/screen`)).text);

/** What the ribbon's Allow picks: "Yes, I trust this folder" on the folder-trust question, else option 1 if it is a "Yes". */
export const allowChoice = (p: ParsedPrompt): PromptChoice | undefined =>
  p.choices.find((c) => c.key === 'trust-yes') ?? (/^yes\b/i.test(p.choices[0]?.label ?? '') ? p.choices[0] : undefined);

/** The keys that pick a choice: its number, or the arrows and Enter of a choice without one (the folder-trust question). */
const keysOf = (c: PromptChoice) => c.keys ?? [c.key];

/**
 * Answer the prompt the owner was shown, and only that one: re-read the screen first and refuse if it changed (the
 * server checks the same signature again when the keys arrive). The answer is one of its choices, or raw keys
 * (Escape). Returns the fresh prompt when it changed.
 */
export async function answerShown(tmux: string, shown: ParsedPrompt, answer: PromptChoice | string[]): Promise<ParsedPrompt | null> {
  const fresh = await readPrompt(tmux);
  if (fresh.signature !== shown.signature) return fresh;
  // A choice without a number is reached with arrow keys from where ❯ is NOW, not where it was when the buttons were
  // drawn: the owner may have moved it in the Terminal window, and the list wraps around, so a stale "Down" would land on
  // "No, exit" and close Claude.
  const keys = Array.isArray(answer) ? answer : keysOf(fresh.choices.find((c) => c.key === answer.key) ?? answer);
  await api(`/api/sessions/${encodeURIComponent(tmux)}/keys`, { body: { keys, expect: shown.signature } });
  return null;
}
