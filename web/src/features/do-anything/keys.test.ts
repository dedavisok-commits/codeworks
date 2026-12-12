import { afterEach, describe, expect, it } from 'vitest';
import { isPaletteKey, keyIsKept, opensPalette, type KeyLike } from './keys';

const press = (target: EventTarget | null, over: Partial<KeyLike> = {}): KeyLike => ({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, target, ...over });
const el = (tag: string, cls = '', parent: Element = document.body) => { const e = document.createElement(tag); if (cls) e.className = cls; parent.append(e); return e; };

afterEach(() => { document.body.replaceChildren(); });

describe('the Do Anything key', () => {
  it('is Ctrl+K or Cmd+K and nothing else', () => {
    expect(isPaletteKey(press(null))).toBe(true);
    expect(isPaletteKey(press(null, { key: 'K' }))).toBe(true);
    expect(isPaletteKey(press(null, { ctrlKey: false, metaKey: true }))).toBe(true);
    expect(isPaletteKey(press(null, { ctrlKey: false }))).toBe(false); // plain k
    expect(isPaletteKey(press(null, { shiftKey: true }))).toBe(false);
    expect(isPaletteKey(press(null, { altKey: true }))).toBe(false);
    expect(isPaletteKey(press(null, { key: 'j' }))).toBe(false);
    expect(isPaletteKey(press(null, { isComposing: true }))).toBe(false);
  });

  it('opens from the page and from the Conversation message box (a text box is not a keeper)', () => {
    expect(opensPalette(press(document.body))).toBe(true);
    expect(opensPalette(press(el('textarea')))).toBe(true);
    expect(opensPalette(press(el('input')))).toBe(true);
  });

  it('stays out of a terminal, a code editor and a surface that sends every key elsewhere', () => {
    const term = el('div', 'xterm'); const inner = el('textarea', 'xterm-helper-textarea', term);
    expect(opensPalette(press(inner))).toBe(false);
    expect(keyIsKept(inner)).toBe(true);
    const mon = el('div', 'monaco-editor'); expect(opensPalette(press(el('div', '', mon)))).toBe(false);
    const board = el('div', 'excalidraw'); expect(opensPalette(press(el('canvas', '', board)))).toBe(false); // Excalidraw's add-link key
    const cap = el('canvas'); cap.setAttribute('data-keys-captured', ''); expect(opensPalette(press(cap))).toBe(false);
  });

  it('does not open over a CodeWorks dialog that lacks aria-modal (backdrop or plain role), but does over a non-blocking popover', () => {
    for (const make of [
      () => el('div', 'modal-backdrop'), // Board delete, the starter row, Files save conflict, the cheat sheet...
      () => { const e = el('div'); e.setAttribute('role', 'dialog'); return e; },
    ]) {
      const d = make();
      expect(opensPalette(press(document.body))).toBe(false);
      d.remove();
    }
    const clip = el('div'); clip.setAttribute('role', 'dialog'); clip.setAttribute('data-cw-clipboard', ''); // clipboard history list: blocks nothing
    expect(opensPalette(press(document.body))).toBe(true);
    clip.remove();
    const pop = el('div', 'fui-PopoverSurface'); pop.setAttribute('role', 'dialog');
    expect(opensPalette(press(document.body))).toBe(true);
    pop.remove();
    // a clipboard-marked dialog that IS modal (the client servers' dialog) still blocks it
    const m = el('div'); m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('data-cw-clipboard', '');
    expect(opensPalette(press(document.body))).toBe(false);
  });

  it('does not count a dialog that is not drawn (a hidden page or window tab), nor a Before / after style panel', () => {
    const page = el('div'); page.style.display = 'none'; // the Sessions page stays mounted while another tab shows
    const hiddenBackdrop = el('div', 'modal-backdrop', page);
    expect(hiddenBackdrop.isConnected).toBe(true);
    expect(opensPalette(press(document.body))).toBe(true);
    page.style.display = ''; // shown: now it blocks
    expect(opensPalette(press(document.body))).toBe(false);
    page.remove();
    const tab = el('div'); tab.hidden = true; const dlg = el('div', '', tab); dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true');
    expect(opensPalette(press(document.body))).toBe(true);
    tab.remove();
    const hiddenParent = el('div'); hiddenParent.style.visibility = 'hidden'; // inherited by the dialog inside it
    const inner = el('div', 'modal-backdrop', hiddenParent);
    expect(inner.isConnected).toBe(true);
    expect(opensPalette(press(document.body))).toBe(true);
    hiddenParent.remove();
    // a long-lived panel inside a Preview or Browser window (role=dialog, not modal), marked non-blocking
    const panel = el('div'); panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Before and after');
    expect(opensPalette(press(document.body))).toBe(false); // unmarked, it would block
    panel.setAttribute('data-cw-nonblocking', '');
    expect(opensPalette(press(document.body))).toBe(true);
  });

  it('does not stack on another open dialog, and does not repeat while held', () => {
    const d = el('div'); d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
    expect(opensPalette(press(document.body))).toBe(false);
    d.remove();
    const a = el('div'); a.setAttribute('role', 'alertdialog');
    expect(opensPalette(press(document.body))).toBe(false);
    a.remove();
    expect(opensPalette(press(document.body, { repeat: true }))).toBe(false);
    // the box itself is not "another dialog"
    const back = el('div', 'modal-backdrop'); const own = el('div', '', back); own.setAttribute('role', 'dialog'); own.setAttribute('aria-modal', 'true'); own.setAttribute('data-cw-palette', '');
    expect(opensPalette(press(document.body))).toBe(true);
  });
});
