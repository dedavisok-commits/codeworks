// Every limit of the report. The server cuts every field again; these keep
// what leaves the editor small in the first place.
export const CAPS = {
  folders: 10,
  selectionText: 4000,
  askSelectionText: 3000,
  question: 1000,
  diagnostics: 100,
  diagnosticMessage: 300,
  diagnosticSourceCode: 100,
  breakpoints: 100,
  breakpointText: 300,
  stack: 20,
  locals: 30,
  value: 200,
  name: 200,
  stopText: 300,
  path: 4096,
} as const;

/** The window id the server accepts. */
export const WINDOW_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** How long a change waits for more changes before one report goes. */
export const DEBOUNCE_MS = 500;
/** A report also goes this often while nothing changes, so the server knows the window is still open. */
export const HEARTBEAT_MS = 60_000;
/** Every request to CodeWorks gives up after this long. */
export const TIMEOUT_MS = 3000;

/** Cuts a text to at most `max` characters; `cut` says whether anything was dropped. */
export function cutText(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  return { text: text.slice(0, max), cut: true };
}

/** Cuts a text to at most `max` characters, without saying so. */
export const clip = (text: string, max: number): string => (text.length <= max ? text : text.slice(0, max));
