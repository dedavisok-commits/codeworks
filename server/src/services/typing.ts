/**
 * When the owner last typed into each session (by its tmux name): keys in its Terminal window, a Send or a question answered
 * in the Conversation window, a message from the phone, and typing in the Conversation window's message box (the web app
 * tells the server at most every 15 s while he types there). Up next (services/upNext.ts) holds a session's next job for a
 * minute after, so a job never lands in the middle of what he is writing. Only remembered while CodeWorks runs.
 */
const typed = new Map<string, number>();
/**
 * The same, but only the owner's own typing: not the `auto` ones (CodeWorks wrote the words, a draft ping from the message
 * box, a mouse click in the Terminal window), which Up next still waits for.
 */
const typedForReal = new Map<string, number>();
/** When the owner last sent words to each session himself (a Send, the phone's "Send now"): a message, not a key or an answer. */
const sentForReal = new Map<string, number>();
/** Sessions remembered at most: past this, the oldest go. */
const MAX_KEPT = 500;

/**
 * Who wants to hear that the owner really typed into a session (services/lastUsed.ts: "Continue last"; services/handoffFresh.ts,
 * which notes a message sent while a fresh handoff waits). `sent`: he sent words, not only pressed keys or answered.
 */
type TypedListener = (tmuxName: string, at: number, o: { sent: boolean }) => void;
const listeners = new Set<TypedListener>();
/** Hear every real typing (not the `auto` ones noteTyped is told about). Returns the way to stop listening. */
export function onTyped(fn: TypedListener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Remember `at` for this session in one of the maps above, newest last, at most MAX_KEPT sessions. */
function keep(m: Map<string, number>, tmuxName: string, at: number) {
  m.delete(tmuxName);
  m.set(tmuxName, at);
  if (m.size > MAX_KEPT) m.delete(m.keys().next().value as string);
}

/**
 * The owner typed into this session now. `auto`: not his own typing, though Up next still waits for it: CodeWorks sent it on
 * his click but wrote the words itself (the Handoff prompt), the Conversation window's message box says he is drafting
 * there (a draft isn't carrying on: nothing has gone to Claude), or a mouse click landed in the Terminal window. It doesn't
 * make the session "the one he last typed in" (lastUsed.ts), nor call off a fresh handoff (handoffFresh.ts). `sent`: his
 * own words went to Claude as a message (a Send, the phone's "Send now"), not keys or an answer to a question.
 */
export function noteTyped(tmuxName: string, at = Date.now(), o: { auto?: boolean; sent?: boolean } = {}): void {
  if (!tmuxName) return;
  keep(typed, tmuxName, at);
  if (o.auto) return;
  keep(typedForReal, tmuxName, at);
  if (o.sent) keep(sentForReal, tmuxName, at);
  for (const fn of listeners) { try { fn(tmuxName, at, { sent: o.sent === true }); } catch { /* a listener never stops typing */ } }
}

/** When the owner last typed into this session, or undefined (not since CodeWorks started). */
export function typedAt(tmuxName: string | undefined): number | undefined {
  return tmuxName ? typed.get(tmuxName) : undefined;
}

/**
 * When the owner really typed into this session (a key, a Send, an answer: not an `auto` send like the Handoff prompt), or
 * undefined. A fresh handoff (services/handoffFresh.ts) is called off when he carried on after the file was written.
 */
export function realTypedAt(tmuxName: string | undefined): number | undefined {
  return tmuxName ? typedForReal.get(tmuxName) : undefined;
}

/**
 * When the owner last sent a message of his own to this session (noteTyped `sent`), or undefined (not since CodeWorks started).
 * A fresh handoff is called off when one went after the handoff was asked for (services/handoffFresh.ts).
 */
export function realSentAt(tmuxName: string | undefined): number | undefined {
  return tmuxName ? sentForReal.get(tmuxName) : undefined;
}

/** The terminal's answers to a program's questions and its focus reports taken out of a piece of Terminal input. */
function withoutAnswers(data: string): string {
  // The terminal's own answers to a program's questions aren't keys either: device attributes (ESC [ ? … c), the cursor
  // position (ESC [ n ; n R), a mode report (ESC [ ? n ; n $ y) and colour/title replies (ESC ] … BEL or ESC \). A single
  // typed key never looks like these, so a real key still counts.
  return data.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[?>]?[\d;]*c/g, '').replace(/\x1b\[\d{1,5};\d{1,5}R/g, '').replace(/\x1b\[\?[\d;]*\$y/g, '')
    .replace(/\x1b\[[IO]/g, '');
}

/**
 * Terminal input that is a real key or click, not only the terminal saying its window gained or lost focus (ESC [ I /
 * ESC [ O, which Claude Code asks for), the mouse moving over it or its wheel turning (the mouse reports a program can
 * switch on, ESC [ < b ; x ; y M), or the keys that scroll a full-screen program (SCROLL_KEYS): bringing a window to the
 * front or scrolling to read isn't typing.
 */
export function isTyping(data: string): boolean {
  const left = withoutAnswers(data).replace(/\x1b\[<(\d{1,3});\d{1,5};\d{1,5}[Mm]/g, (m, b: string) => {
    const n = Number(b);
    return (n & 64) || ((n & 32) && (n & 3) === 3) ? '' : m; // wheel, or a move with no button held
  }).replace(SCROLL_KEYS, '');
  return left.length > 0;
}
/**
 * Page Up, Page Down and Ctrl+End: Claude Code, full screen, scrolls its conversation with them ("scroll with PgUp/PgDn",
 * "Jump to bottom (ctrl+End)"), and the Terminal window's Page up, Page down and Bottom buttons send them on a touch
 * screen (2026-11-01). Scrolling, like the wheel.
 */
const SCROLL_KEYS = /\x1b\[5~|\x1b\[6~|\x1b\[1;5F/g;

/**
 * Terminal input that holds a real key, not only mouse reports: a click in the Terminal window with mouse reporting on
 * (SGR ESC [ < b ; x ; y M/m, or the older ESC [ M and three bytes) is the owner there, so Up next still waits for it
 * (isTyping), but it isn't typing in the session (ws.ts notes it as `auto`): it doesn't call off a fresh handoff or make
 * the session "the one he last typed in".
 */
export function hasKeys(data: string): boolean {
  return withoutAnswers(data).replace(/\x1b\[<\d{1,3};\d{1,5};\d{1,5}[Mm]/g, '').replace(/\x1b\[M[\s\S]{3}/g, '').replace(SCROLL_KEYS, '').length > 0;
}

/** Tests: forget everything. */
export function clearTyped(): void { typed.clear(); typedForReal.clear(); sentForReal.clear(); }
