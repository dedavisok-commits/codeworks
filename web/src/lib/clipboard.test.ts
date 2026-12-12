import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const calls: Array<{ path: string; body: unknown }> = [];
vi.mock('./api', () => ({ api: (path: string, opts: { body?: unknown }) => { calls.push({ path, body: opts?.body }); return Promise.resolve({}); } }));

const { recordCopy, recordSelection, sourceOf, watchFocus, watchCopies, pasteTarget, setPasteTarget } = await import('./clipboard');

beforeEach(() => { calls.length = 0; document.body.innerHTML = ''; });

describe('recording copies', () => {
  it('saves a copy once, even when two paths report it', () => {
    recordCopy('npm test', 'conversation');
    recordCopy('npm test', 'other');
    recordCopy('  ', 'conversation');
    expect(calls).toEqual([{ path: '/api/clipboard', body: { text: 'npm test', source: 'conversation' } }]);
  });

  it('saves only where a terminal drag selection ends', () => {
    vi.useFakeTimers();
    try {
      for (const s of ['g', 'gi', 'git', 'git st', 'git status']) recordSelection(s);
      vi.advanceTimersByTime(1500);
      expect(calls.map((c) => (c.body as { text: string }).text)).toEqual(['git status']);
    } finally { vi.useRealTimers(); }
  });

  it('names the part of CodeWorks a copy came from', () => {
    document.body.innerHTML = '<div data-view="conversation"><p id="msg">hi</p><textarea id="box"></textarea></div><div data-view="notepad"><span id="n"></span></div><div class="cw-control"><b id="c"></b></div>';
    expect(sourceOf(document.getElementById('msg'))).toBe('conversation');
    expect(sourceOf(document.getElementById('box'))).toBe('message-box');
    expect(sourceOf(document.getElementById('n'))).toBe('notepad');
    expect(sourceOf(document.getElementById('c'))).toBe('control');
    expect(sourceOf(null)).toBe('other');
  });

  it('records the browser Copy of selected text in a text box, but not on a design board or a password box', () => {
    const stop = watchCopies();
    try {
      document.body.innerHTML = '<div data-view="notepad"><textarea id="t">alpha beta gamma</textarea></div><div class="excalidraw"><textarea id="x">{"type":"excalidraw/clipboard"}</textarea></div><input id="p" type="password" value="hunter2">';
      const t = document.getElementById('t') as HTMLTextAreaElement;
      t.focus(); t.setSelectionRange(6, 10);
      t.dispatchEvent(new Event('copy', { bubbles: true }));
      const x = document.getElementById('x') as HTMLTextAreaElement;
      x.focus(); x.select(); x.dispatchEvent(new Event('copy', { bubbles: true }));
      const p = document.getElementById('p') as HTMLInputElement;
      p.focus(); p.select(); p.dispatchEvent(new Event('copy', { bubbles: true }));
      expect(calls).toEqual([{ path: '/api/clipboard', body: { text: 'beta', source: 'notepad' } }]);
    } finally { stop(); }
  });
});

describe('pasting at the cursor', () => {
  let stop: () => void;
  beforeEach(() => { stop = watchFocus(); });
  afterEach(() => stop());

  it('inserts into the last text box at its cursor, even after focus moved to the list', () => {
    document.body.innerHTML = '<div data-view="conversation"><textarea id="box">fix  now</textarea></div><div data-cw-clipboard><input id="search"></div>';
    const box = document.getElementById('box') as HTMLTextAreaElement;
    Object.defineProperty(box, 'getClientRects', { value: () => [1] }); // jsdom has no layout: say it is on screen
    const seen: string[] = [];
    box.addEventListener('input', () => seen.push(box.value));
    box.focus(); box.setSelectionRange(4, 4);
    (document.getElementById('search') as HTMLInputElement).focus(); // the list's own search box doesn't count
    const t = pasteTarget();
    expect(t?.label).toBe('the message box');
    t!.insert('it');
    expect(box.value).toBe('fix it now');
    expect(seen.length).toBe(1); // the box heard an input event, so React's state follows
  });

  it('skips the terminal\'s hidden textarea and read-only boxes; registered places win', () => {
    document.body.innerHTML = '<div class="xterm"><textarea id="xt"></textarea></div><textarea id="ro" readonly></textarea>';
    setPasteTarget({ label: 'the terminal', usable: () => true, insert: () => true });
    (document.getElementById('xt') as HTMLTextAreaElement).focus();
    expect(pasteTarget()?.label).toBe('the terminal');
    (document.getElementById('ro') as HTMLTextAreaElement).focus();
    expect(pasteTarget()).toBeNull(); // read-only: nowhere to paste, so the list copies instead
  });
});

describe('review fixes', () => {
  let stop: () => void;
  beforeEach(() => { stop = watchFocus(); });
  afterEach(() => stop());

  it('a text box on a hidden tab is not a paste target', () => {
    document.body.innerHTML = '<div style="display:none"><textarea id="h"></textarea></div>';
    const h = document.getElementById('h') as HTMLTextAreaElement;
    h.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    Object.defineProperty(h, 'getClientRects', { value: () => [] }); // what a display:none element reports
    expect(pasteTarget()).toBeNull();
  });

  it('insert refuses when focus could not move to the box', () => {
    document.body.innerHTML = '<textarea id="t"></textarea>';
    const t = document.getElementById('t') as HTMLTextAreaElement;
    Object.defineProperty(t, 'getClientRects', { value: () => [1] });
    t.focus();
    const target = pasteTarget()!;
    Object.defineProperty(t, 'focus', { value: () => undefined }); // e.g. hidden: focus() does nothing
    (document.activeElement as HTMLElement)?.blur();
    expect(target.insert('x')).toBe(false);
    expect(t.value).toBe('');
  });
});
