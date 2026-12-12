/**
 * The Terminal window's own copy, paste and search keys (index.tsx attachCustomKeyEventHandler). Every other key goes to
 * the program in the session, as in any terminal.
 *
 * Ctrl+V pastes the PC's clipboard, like Windows Terminal (a login code didn't paste at
 * Claude Code's "Paste code here if prompted >"). Settings › "Ctrl+V in the Terminal" › Send to the program sends it to
 * the program as the key instead (Ctrl+Shift+V still pastes then). Ctrl+Shift+C copies, Ctrl+Shift+F searches. Ctrl+C is
 * always the program's key (Claude Code's cancel). AltGr (Ctrl+Alt on Windows) and the Mac's Cmd are never ours.
 *
 * The two paste keys paste differently:
 * - 'paste' (Ctrl+V): the browser's own paste. Its paste event carries text and pictures (index.tsx onPaste).
 * - 'paste-read' (Ctrl+Shift+V): Chrome and Edge treat Ctrl+Shift+V as "paste as plain text", whose paste event carries
 *   text only, so a picture would be lost. The handler stops the browser's paste (preventDefault on the keydown, so it
 *   never pastes twice) and reads the clipboard itself (pasteFromClipboard), pictures included.
 */
export type CtrlV = 'paste' | 'key';
export const CTRL_V_DEFAULT: CtrlV = 'paste';
export type TermKeyAction = 'copy' | 'paste' | 'paste-read' | 'search';

/** What the setting says, read safely (absent or unknown: the default, paste). */
export const ctrlVOf = (v: unknown): CtrlV => (v === 'key' ? 'key' : CTRL_V_DEFAULT);

export function termKeyAction(e: Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>, ctrlV: CtrlV = CTRL_V_DEFAULT): TermKeyAction | null {
  if (e.type !== 'keydown' || !e.ctrlKey || e.altKey || e.metaKey) return null;
  const k = e.key.toLowerCase();
  if (e.shiftKey) return k === 'c' ? 'copy' : k === 'v' ? 'paste-read' : k === 'f' ? 'search' : null;
  return k === 'v' && ctrlV === 'paste' ? 'paste' : null;
}
