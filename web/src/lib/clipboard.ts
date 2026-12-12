import { api } from './api';

/**
 * Clipboard history: every copy made inside CodeWorks is saved on this server (the last 50 plus pinned
 * ones), and picking one from the list pastes it where the cursor was. Copies made in other programs can't be seen.
 */

/* ---------------- recording ---------------- */

let last = { text: '', at: 0 };

/** Save one copy to the history (fire and forget). The same text twice within 2 s counts once. */
export function recordCopy(text: string, source: string): void {
  if (!text || !text.trim()) return;
  const now = Date.now();
  if (text === last.text && now - last.at < 2000) return;
  last = { text, at: now };
  void api('/api/clipboard', { body: { text, source } }).catch(() => undefined);
}

let selTimer: number | null = null;
let selText = '';
/** Terminal copy-on-select fires on every step of a drag: only the selection the drag ends with is saved. */
export function recordSelection(text: string): void {
  selText = text;
  if (selTimer !== null) window.clearTimeout(selTimer);
  selTimer = window.setTimeout(() => { selTimer = null; recordCopy(selText, 'terminal'); }, 1200);
}

/** Which part of CodeWorks an element is in, as a history source name. */
export function sourceOf(el: Element | null): string {
  if (!el) return 'other';
  const view = el.closest('[data-view]')?.getAttribute('data-view') ?? '';
  if (view === 'conversation') return el.closest('textarea') ? 'message-box' : 'conversation';
  if (view === 'files' || view === 'changes') return 'files';
  if (view) return view.replace(/[^a-z-]/gi, '').toLowerCase().slice(0, 24) || 'other';
  if (el.closest('.cw-control')) return 'control';
  return 'other';
}

/** The text a native copy/cut event carries, or the selection it copies. */
function copiedText(e: ClipboardEvent): string {
  const set = e.clipboardData?.getData('text/plain'); // Monaco and xterm put it here in their own handlers
  if (set) return set;
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== 'password')) {
    return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0);
  }
  return window.getSelection()?.toString() ?? '';
}

/** Ctrl+C / Ctrl+X / the browser's Copy anywhere in CodeWorks (chat text, message box, Notepad, file viewer). Read only. */
export function watchCopies(): () => void {
  const on = (e: ClipboardEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('.excalidraw, [data-cw-clipboard]')) return; // board shapes copy as huge JSON; our own list
    if (target instanceof HTMLInputElement && target.type === 'password') return;
    recordCopy(copiedText(e), sourceOf(target));
  };
  window.addEventListener('copy', on);
  window.addEventListener('cut', on);
  return () => { window.removeEventListener('copy', on); window.removeEventListener('cut', on); };
}

/* ---------------- where a picked item goes ---------------- */

export interface PasteTarget {
  /** Shown in the list's header: "Click an item to paste it into <label>". */
  label: string;
  /** Put the text in; false when it couldn't (the list then copies it instead). */
  insert(text: string): boolean;
  /** False once the place is gone (window closed), hidden (another tab) or can't take text (read-only file). */
  usable(): boolean;
  /** Whether this text can go in (the Browser window types at most 100,000 characters). */
  accepts?(text: string): boolean;
  /** Put the cursor back here (closing the list without picking). */
  focus?(): void;
}

let target: PasteTarget | null = null;
/** The place the cursor was last in. Terminals, the file editor and the Browser window register themselves. */
export function setPasteTarget(t: PasteTarget): void { target = t; }
export function pasteTarget(): PasteTarget | null { return target?.usable() ? target : null; }

/** On screen right now (not on a hidden tab, not in a closed window). */
export function onScreen(el: Element | null | undefined): boolean {
  return !!el?.isConnected && el.getClientRects().length > 0;
}

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'tel', '']);

/** Insert into a text box at its cursor, the way typing would (the box's own change handling and undo still work). */
function fieldTarget(el: HTMLTextAreaElement | HTMLInputElement): PasteTarget {
  const view = el.closest('[data-view]')?.getAttribute('data-view');
  const label = view === 'conversation' ? 'the message box' : view === 'notepad' ? 'the note' : el.getAttribute('aria-label') || el.placeholder?.split(/[(.…]/)[0].trim() || 'the text box';
  let sel = { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length };
  el.addEventListener('blur', () => { sel = { start: el.selectionStart ?? sel.start, end: el.selectionEnd ?? sel.end }; });
  return {
    label,
    usable: () => onScreen(el) && !el.disabled && !el.readOnly,
    focus: () => { el.focus(); el.setSelectionRange(Math.min(sel.start, el.value.length), Math.min(sel.end, el.value.length)); },
    insert: (text) => {
      el.focus();
      if (document.activeElement !== el) return false; // focus didn't move: typing now would land somewhere else
      const at = { start: Math.min(sel.start, el.value.length), end: Math.min(sel.end, el.value.length) };
      el.setSelectionRange(at.start, at.end);
      if (!(typeof document.execCommand === 'function' && document.execCommand('insertText', false, text))) {
        const v = el.value;
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
        setter?.call(el, v.slice(0, at.start) + text + v.slice(at.end));
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return true;
    },
  };
}

const fields = new WeakMap<Element, PasteTarget>();
/** Make this text box the place a picked item goes (the message box's own Clipboard button). */
export function targetText(el: HTMLTextAreaElement | HTMLInputElement | null): void {
  if (!el) return;
  let t = fields.get(el);
  if (!t) { t = fieldTarget(el); fields.set(el, t); }
  target = t;
}

/** Remember the last text box the owner was in (not the list's own search box, not the terminal's hidden textarea). */
export function watchFocus(): () => void {
  const on = (e: FocusEvent) => {
    const el = e.target;
    if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) return;
    if (el instanceof HTMLInputElement && !TEXT_INPUTS.has(el.type)) return;
    if (el.closest('[data-cw-clipboard], .xterm, .monaco-editor, .excalidraw')) return;
    targetText(el);
  };
  document.addEventListener('focusin', on);
  return () => document.removeEventListener('focusin', on);
}

/* ---------------- opening the list ---------------- */

let hosts = 0;
/** The list is mounted (the desktop shell); the narrow phone layout has none. */
export function clipboardAvailable(): boolean { return hosts > 0; }
export function hostClipboard(): () => void { hosts++; return () => { hosts--; }; }

/** Open the clipboard list at a point (right-click) or by a button; `above` puts its bottom edge at `y`. */
export function openClipboard(at?: { x: number; y: number; above?: boolean }): void {
  window.dispatchEvent(new CustomEvent('cw-clipboard-open', { detail: at ?? null }));
}
