/**
 * The Do Anything box's key: Ctrl+K (Cmd+K on a Mac), from anywhere in the main window except where that key
 * belongs to something else:
 * - a terminal (Claude Code's own "delete to end of line"), a code editor, a design board (Excalidraw's own "add link"), and
 *   a surface that sends every key somewhere else (the Browser window's page, a phone's live screen) keep it;
 * - another dialog that is open keeps it (the box does not stack on a dialog, and Esc closes one thing at a time). Many of
 *   CodeWorks' dialogs lack aria-modal, so any backdrop or dialog counts, except the small non-blocking popovers;
 * - a key held down does not open it again and again.
 * The Conversation window's message box is not on that list: it is where most of the work is typed, so the key works there.
 * (The Code window is a page inside a frame, so its keys never reach this window at all.)
 */

/** Surfaces whose keys are their own. Narrower than shell/Shortcuts.tsx `typing()`: a text box is NOT one of them. */
export const KEY_KEEPERS = '.xterm, .monaco-editor, .excalidraw, [data-keys-captured]';

/**
 * Anything that is a dialog on the page: a modal backdrop (the page's own dialogs, aria-modal or not), a dialog role, an alert
 * dialog. Not counted: one that is not drawn (a hidden page or window tab), a dialog-role panel that blocks nothing (the clipboard
 * history list, Fluent's popovers, the Before / after panel inside a Preview or Browser window), and menus (they are not dialogs).
 */
const DIALOGS = '.modal-backdrop, [role="dialog"], [role="alertdialog"]';
const NON_BLOCKING = '[data-cw-clipboard]:not([aria-modal="true"]), [data-cw-nonblocking], .fui-PopoverSurface, [data-cw-palette]';

/**
 * Is this element drawn: neither it nor any parent is display:none, and it is not visibility:hidden (that value is inherited, so
 * the computed style on the dialog itself already says whether a hidden parent hid it). The Sessions page and a window group's
 * other tabs stay mounted while hidden, so a dialog left open there must not count. (getClientRects is empty for every element
 * in jsdom, so the styles are read instead; in a browser the two agree.)
 */
function isRendered(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (!view) return true;
  for (let x: Element | null = el; x; x = x.parentElement) {
    const st = view.getComputedStyle(x);
    if (st.display === 'none' || (x === el && st.visibility === 'hidden')) return false;
  }
  return true;
}

/** Is a dialog other than the box itself open in this document. */
export function otherDialogOpen(doc: Document = document): boolean {
  for (const el of doc.querySelectorAll(DIALOGS)) {
    if (el.matches(NON_BLOCKING) || el.closest('[data-cw-palette]') || el.querySelector('[data-cw-palette]') || !isRendered(el)) continue;
    return true;
  }
  return false;
}

export interface KeyLike {
  key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; isComposing?: boolean;
  target: EventTarget | null;
}

/** Is this the box's key at all (before asking where it was pressed). */
export function isPaletteKey(e: Pick<KeyLike, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && !e.isComposing && e.key.toLowerCase() === 'k';
}

/** Is the key pressed where something else owns it? */
export function keyIsKept(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.(KEY_KEEPERS);
}

/** Does this key press open the box now (it is closed)? `doc`: where to look for another open dialog. */
export function opensPalette(e: KeyLike, doc: Document = document): boolean {
  if (!isPaletteKey(e) || e.repeat) return false;
  if (keyIsKept(e.target)) return false;
  return !otherDialogOpen(doc);
}
