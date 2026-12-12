import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import type { SessionView } from '../../lib/types';

// The Terminal window when another CodeWorks window (the PC, the tablet, another screen) shows the same session
//. The tablet's Terminal window drew the PC's
// 225-column session in 49 columns: every line wrapped into garbage. xterm.js and the socket are stand-ins here.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Terminal/Terminal.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

/** What fits the Terminal window right now (the fit addon's answer); null while it is hidden. `row`: xterm's row height (0: none). */
const win = vi.hoisted(() => ({ fit: { cols: 49, rows: 30 } as { cols: number; rows: number } | null, row: 0 }));

const xt = vi.hoisted(() => {
  class FakeTerm {
    static last: FakeTerm | null = null;
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    element: HTMLElement | undefined;
    textarea: HTMLTextAreaElement | undefined;
    unicode = { activeVersion: '' };
    buffer = { active: { getLine: () => undefined, viewportY: 500, baseY: 500, type: 'normal' as 'normal' | 'alternate' }, onBufferChange: (cb: () => void) => { this.bufferListener = cb; return { dispose: () => { this.bufferListener = null; } }; } };
    bufferListener: (() => void) | null = null;
    /** Wheel steps xterm got on its screen (what a swipe hands it for a program that scrolls itself): +1 down, -1 up. */
    wheels: number[] = [];
    /** History scrolling (lines moved, pages moved, jumps to the bottom), and xterm's scroll listener. */
    scrolls: string[] = [];
    scrollListener: (() => void) | null = null;
    onScroll(cb: () => void) { this.scrollListener = cb; return { dispose: () => { this.scrollListener = null; } }; }
    private moveView(n: number) { const b = this.buffer.active; b.viewportY = Math.max(0, Math.min(b.baseY, b.viewportY + n)); this.scrollListener?.(); }
    scrollLines(n: number) { this.scrolls.push(`lines ${n}`); this.moveView(n); }
    scrollPages(n: number) { this.scrolls.push(`pages ${n}`); this.moveView(n * (this.rows - 1)); }
    scrollToBottom() { this.scrolls.push('bottom'); this.moveView(this.buffer.active.baseY); }
    resizes: string[] = [];
    written: string[] = [];
    focused = 0;
    /** The internals a row's height is read from (jsdom's pixel ratio is 1, so device and CSS pixels are the same). */
    _core = win.row ? { _renderService: { dimensions: { css: { cell: { width: 8, height: win.row } }, device: { cell: { width: 8, height: win.row } } } } } : undefined;
    constructor(o: Record<string, unknown>) { this.options = o; FakeTerm.last = this; }
    open(host: HTMLElement) {
      this.element = document.createElement('div');
      this.element.className = 'xterm';
      this.textarea = document.createElement('textarea');
      this.element.appendChild(this.textarea);
      const scr = document.createElement('div');
      scr.className = 'xterm-screen';
      scr.addEventListener('wheel', (e) => this.wheels.push((e as WheelEvent).deltaY));
      this.element.appendChild(scr);
      host.appendChild(this.element);
    }
    loadAddon(a: { activate?: (t: FakeTerm) => void }) { a.activate?.(this); }
    registerLinkProvider() { return { dispose() {} }; }
    /** The key handler the Terminal window gives xterm (its own copy, paste and search keys). */
    keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
    attachCustomKeyEventHandler(h: (e: KeyboardEvent) => boolean) { this.keyHandler = h; }
    onSelectionChange() { return { dispose() {} }; }
    onData() { return { dispose() {} }; }
    onBinary() { return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
    resize(c: number, r: number) { this.cols = c; this.rows = r; this.resizes.push(`${c}x${r}`); }
    reset() {}
    write(d: string) { this.written.push(d); }
    focus() { this.focused++; }
    dispose() {}
    pasted: string[] = [];
    paste(d: string) { this.pasted.push(d); }
    clear() {}
    selectAll() {}
    getSelection() { return ''; }
    hasSelection() { return false; }
    modes = { applicationCursorKeysMode: false, mouseTrackingMode: 'none' };
  }
  return { FakeTerm };
});
vi.mock('@xterm/xterm', () => ({ Terminal: xt.FakeTerm }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    t: { resize(c: number, r: number): void } | null = null;
    activate(t: { resize(c: number, r: number): void }) { this.t = t; }
    proposeDimensions() { return win.fit ? { ...win.fit } : undefined; }
    fit() { if (win.fit) this.t?.resize(win.fit.cols, win.fit.rows); }
  },
}));
/** The handler the terminal gives the web-links addon (plain URLs it finds in the text). */
const webLinks = vi.hoisted(() => ({ open: null as ((ev: MouseEvent, uri: string) => void) | null }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { constructor(h: (ev: MouseEvent, uri: string) => void) { webLinks.open = h; } } }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { findNext() {} findPrevious() {} clearDecorations() {} } }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock('@xterm/addon-clipboard', () => ({ ClipboardAddon: class {} }));
vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), api: vi.fn(async () => ({})) }));
vi.mock('../../layout/dock', () => ({ openPanel: vi.fn(), openTerminal: vi.fn() }));

const { default: TerminalPanel } = await import('./index');
const { useApp } = await import('../../store/app');
const { forgetPageHeights, keyboardUp } = await import('../../lib/keyboard');

/** A stand-in for /ws/term: the test plays the server. */
class FakeWs {
  static OPEN = 1;
  static all: FakeWs[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; }
  open() { act(() => { this.readyState = 1; this.onopen?.(); }); }
  control(m: Record<string, unknown>) { act(() => this.onmessage?.({ data: 'c' + JSON.stringify(m) })); }
  /** The server tells this terminal whether it is in charge, and tmux's size. */
  told(mine: boolean, cols: number, rows: number) { this.control({ t: 'charge', mine }); this.control({ t: 'size', cols, rows }); }
  drop(code = 1006) { act(() => { this.readyState = 3; this.onclose?.({ code, reason: '' }); }); }
  /** What it sent about size: '1' + JSON. */
  sizes() { return this.sent.filter((s) => s[0] === '1').map((s) => JSON.parse(s.slice(1)) as Record<string, unknown>); }
  param(k: string) { return new URL(this.url, 'https://cw.test').searchParams.get(k); }
}

let resizeObservers: Array<() => void> = [];
const refit = () => act(() => { resizeObservers.forEach((cb) => cb()); });
let shown = true;
const TMUX = 'cw-test-1';
const term = () => xt.FakeTerm.last!;
const ws = () => FakeWs.all[FakeWs.all.length - 1];
const mount = () => render(createElement(TerminalPanel, { params: { tmux: TMUX, embedded: true } }));
/** Mounted and connected: the socket has opened. */
function connected() {
  mount();
  expect(FakeWs.all).toHaveLength(1);
  ws().open();
  return ws();
}

beforeEach(() => {
  FakeWs.all = [];
  resizeObservers = [];
  shown = true;
  win.fit = { cols: 49, rows: 30 };
  win.row = 0;
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('WebSocket', FakeWs);
  vi.stubGlobal('ResizeObserver', class { constructor(private cb: () => void) {} observe() { resizeObservers.push(this.cb); } unobserve() {} disconnect() {} });
  // jsdom lays nothing out: the Terminal window is 600 x 400 while shown, 0 x 0 while hidden.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => (shown ? 600 : 0));
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => (shown ? 400 : 0));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ left: 0, top: 0, width: shown ? 600 : 0, height: shown ? 400 : 0, right: 600, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe.skipIf(!reactDevBuild)('Terminal window shown on two screens at once', () => {
  it('not in charge: it draws the session at its real size, scaled down to fit, never resizes it, and offers Fit here', () => {
    const s = connected();
    expect(s.param('cols')).toBe('49');
    expect(s.param('rows')).toBe('30');
    s.told(false, 225, 60); // the PC is in charge, at 225×60
    expect(term().cols).toBe(225);
    expect(term().rows).toBe(60);
    const scale = 49 / 225; // the narrower of 49/225 and 30/60
    expect(term().element!.style.transform).toBe(`scale(${scale})`);
    expect(term().element!.style.width).toBe(`${100 / scale}%`); // so the scaled terminal fills exactly the window
    expect(screen.getByRole('button', { name: 'Fit here' })).toBeTruthy();
    expect(s.sizes()).toEqual([]); // and it took nothing from the PC
  });

  it('Fit here claims the size; once in charge it draws at its own size, unscaled, and Fit here goes', () => {
    const s = connected();
    s.told(false, 225, 60);
    fireEvent.click(screen.getByRole('button', { name: 'Fit here' }));
    expect(s.sizes()).toEqual([{ cols: 49, rows: 30, claim: true }]);
    s.told(true, 49, 30);
    expect(term().cols).toBe(49);
    expect(term().element!.style.transform).toBe('');
    expect(term().element!.style.width).toBe('');
    expect(screen.queryByRole('button', { name: 'Fit here' })).toBeNull();
    expect(sessionStorage.getItem(`cw-term-lead:${TMUX}`)).toBe('1'); // a reload of this tab asks for it back
  });

  it('a refit (a rotation, a layout change) never sizes the session from a terminal not in charge; the one in charge sends its new size', () => {
    const s = connected();
    s.told(false, 225, 60);
    win.fit = { cols: 80, rows: 20 }; // the tablet rotated
    refit();
    expect(s.sizes()).toEqual([]);
    expect(term().cols).toBe(225);
    expect(term().element!.style.transform).toBe(`scale(${Math.min(80 / 225, 20 / 60)})`);
    fireEvent.pointerDown(screen.getByTestId('term-cover')); // a press alone isn't a tap yet
    expect(s.sizes()).toEqual([]);
    fireEvent.click(screen.getByTestId('term-cover')); // The owner taps it
    s.told(true, 80, 20);
    win.fit = { cols: 70, rows: 20 };
    refit();
    expect(s.sizes()).toEqual([{ cols: 80, rows: 20, claim: true }, { cols: 70, rows: 20 }]);
    expect(term().cols).toBe(80); // until tmux has the new size
  });

  it('real use claims: a key typed or a tap in the terminal, a tap on the scaled-down view', () => {
    const s = connected();
    s.told(false, 225, 60);
    fireEvent.keyDown(term().textarea!, { key: 'a' });
    expect(s.sizes()).toEqual([{ cols: 49, rows: 30, claim: true }]);
    s.told(false, 225, 60); // someone else used it right after
    fireEvent.click(screen.getByTestId('term-cover')); // the tap lands on the cover over the scaled view, not on xterm
    expect(s.sizes()).toHaveLength(2);
    expect(term().focused).toBeGreaterThan(0);
    expect(s.sizes().every((m) => m.claim === true && m.cols === 49 && m.rows === 30)).toBe(true);
  });

  it('its window coming to the front (the tablet waking, a switch to its CodeWorks window) claims nothing; it measures again', () => {
    // 2026-10-13: only typing or a tap takes the size. Waking the tablet used to take it from the PC.
    const s = connected();
    s.told(false, 225, 60);
    act(() => { window.dispatchEvent(new Event('focus')); });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(s.sizes()).toEqual([]);
    expect(term().cols).toBe(225);
    expect(screen.getByRole('button', { name: 'Fit here' })).toBeTruthy();
    // In charge, a window that changed size in the background sends its new size as it comes back: a refit, no claim.
    s.told(true, 49, 30);
    win.fit = { cols: 60, rows: 30 };
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(s.sizes()).toEqual([{ cols: 60, rows: 30 }]);
  });

  it('opening first puts it in charge without a claim; its first real use makes it firm, then use sends nothing', () => {
    const s = connected();
    s.told(true, 49, 30);
    expect(screen.queryByRole('button', { name: 'Fit here' })).toBeNull();
    expect(screen.queryByTestId('term-cover')).toBeNull();
    fireEvent.pointerDown(term().element!);
    fireEvent.keyDown(term().textarea!, { key: 'a' });
    expect(s.sizes()).toEqual([{ cols: 49, rows: 30, claim: true }]);
  });

  it('a socket that drops comes back with the same tab id, asking for the charge back only if it had it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = connected();
    const tab = first.param('tab');
    expect(tab).toMatch(/^[\w-]{1,64}$/);
    expect(first.param('lead')).toBeNull();
    first.told(true, 49, 30);
    first.drop();
    act(() => { vi.advanceTimersByTime(5000); });
    const second = ws();
    expect(second).not.toBe(first);
    expect(second.param('tab')).toBe(tab);
    expect(second.param('lead')).toBe('1');
    second.open();
    second.told(false, 225, 60); // the PC took it meanwhile
    expect(sessionStorage.getItem(`cw-term-lead:${TMUX}`)).toBeNull();
    second.drop();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(ws().param('lead')).toBeNull();
  });

  it('waking up while its socket is down claims nothing; a tap before the socket is back claims through the next one', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = connected();
    first.told(false, 225, 60);
    first.drop();
    act(() => { document.dispatchEvent(new Event('visibilitychange')); }); // the tablet wakes up
    act(() => { vi.advanceTimersByTime(5000); });
    const second = ws();
    expect(second).not.toBe(first);
    expect(second.param('claim')).toBeNull();
    second.drop(); // the network isn't back yet
    fireEvent.click(screen.getByTestId('term-cover')); // The owner taps it meanwhile
    expect(second.sizes()).toEqual([]); // nothing could go out
    act(() => { vi.advanceTimersByTime(5000); });
    expect(ws()).not.toBe(second);
    expect(ws().param('claim')).toBe('1');
    expect(ws().param('cols')).toBe('49');
  });

  it('a reloaded tab that had the charge asks for it back', () => {
    sessionStorage.setItem(`cw-term-lead:${TMUX}`, '1');
    const s = connected();
    expect(s.param('lead')).toBe('1');
  });
});

describe.skipIf(!reactDevBuild)('Terminal window on a touch screen', () => {
  const touch = (on: boolean) => { window.matchMedia = ((q: string) => ({ matches: on && /coarse/.test(q) })) as unknown as typeof window.matchMedia; };
  const page = (w: number, h: number) => { vi.stubGlobal('innerWidth', w); vi.stubGlobal('innerHeight', h); };
  afterEach(() => { touch(false); forgetPageHeights(); });
  const sent = () => ws().sent.filter((s) => s[0] === '0').map((s) => s.slice(1));

  it('with a mouse there is no key strip, and the terminal\'s text box takes the keyboard as always', () => {
    touch(false);
    connected();
    expect(screen.queryByTestId('term-keys')).toBeNull();
    expect(term().textarea!.getAttribute('inputmode')).toBeNull();
  });

  it('on a touch screen a tap can\'t bring up the keyboard, and the Keyboard button can', () => {
    touch(true);
    connected();
    const ta = term().textarea!;
    expect(ta.getAttribute('inputmode')).toBe('none');
    fireEvent.click(screen.getByTestId('term-keyboard'));
    expect(ta.getAttribute('inputmode')).toBe('text');
    expect(screen.getByTestId('term-keyboard').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('term-keyboard'));
    expect(ta.getAttribute('inputmode')).toBe('none');
  });

  it('keys wait while the terminal reconnects: a press must never go nowhere', () => {
    touch(true);
    mount();
    expect((screen.getByTestId('term-key-Enter') as HTMLButtonElement).disabled).toBe(true);
    ws().open();
    expect((screen.getByTestId('term-key-Enter') as HTMLButtonElement).disabled).toBe(false);
  });

  it('every key sends what the real key sends, and counts as typing in this terminal', () => {
    touch(true);
    const s = connected();
    s.told(false, 100, 40);
    for (const k of ['1', '4', 'Up', 'Down', 'Tab', 'Enter', 'Esc']) fireEvent.click(screen.getByTestId(`term-key-${k}`));
    expect(sent()).toEqual(['1', '4', '\x1b[A', '\x1b[B', '\t', '\r', '\x1b']);
    expect(s.sizes().at(-1)).toEqual({ cols: 49, rows: 30, claim: true });
  });

  /**
   * One finger on the Terminal window: down at `from`, moved through `to`, lifted (touchScroll.ts reads touches and
   * changedTouches). A slow swipe, 300 ms a move by the events' own time stamps: it doesn't glide on after the lift.
   */
  let clock = 1e6;
  const finger = (el: Element, from: number, to: number[]) => {
    const ev = (type: string, y: number) => {
      const t = { identifier: 7, clientX: 100, clientY: y, target: el };
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'timeStamp', { value: (clock += 300) });
      Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [t] });
      Object.defineProperty(e, 'changedTouches', { value: [t] });
      act(() => { el.dispatchEvent(e); });
    };
    ev('touchstart', from);
    for (const y of to) ev('touchmove', y);
    ev('touchend', to.at(-1) ?? from);
  };
  // jsdom lays nothing out: a row shows 400 / 24 px high (the stand-in getBoundingClientRect over the terminal's rows).

  it('a swipe down shows older lines, a swipe up newer ones; it sends nothing and never takes the session\'s size', () => {
    touch(true);
    const s = connected();
    s.told(false, 100, 40); // another screen has the size
    const before = s.sizes().length;
    const xtermEl = term().element!;
    finger(xtermEl, 100, [130, 160, 200]);
    const lines = term().scrolls.map((x) => Number(x.split(' ')[1]));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((n) => n < 0)).toBe(true);
    term().scrolls = [];
    finger(xtermEl, 200, [170, 140, 100]);
    expect(term().scrolls.every((x) => Number(x.split(' ')[1]) > 0)).toBe(true);
    expect(sent()).toEqual([]);
    expect(s.sizes()).toHaveLength(before);
  });

  it('a swipe over the "Sized for another screen" cover scrolls too and doesn\'t take the size; a tap on it still does', () => {
    touch(true);
    const s = connected();
    s.told(false, 225, 60);
    const cover = screen.getByTestId('term-cover');
    finger(cover, 300, [250, 200, 150]);
    fireEvent.click(cover); // the click a browser may still send after a swipe
    expect(term().scrolls.length).toBeGreaterThan(0);
    expect(s.sizes()).toEqual([]);
    finger(cover, 300, [302]);
    fireEvent.click(cover);
    expect(s.sizes().at(-1)).toEqual({ cols: 49, rows: 30, claim: true });
  });

  it('a finger\'s touch takes the size only once it ends as a tap; a mouse button down takes it at once, as always', () => {
    touch(true);
    const s = connected();
    s.told(false, 100, 40);
    const xtermEl = term().element!;
    fireEvent.pointerDown(xtermEl, { pointerType: 'touch' });
    expect(s.sizes()).toEqual([]);
    finger(xtermEl, 100, [101]);
    expect(s.sizes()).toEqual([{ cols: 49, rows: 30, claim: true }]);
    s.told(false, 100, 40);
    fireEvent.pointerDown(xtermEl, { pointerType: 'mouse' });
    expect(s.sizes()).toHaveLength(2);
  });

  it('Page up, Page down and Bottom move the view only: nothing sent, no size taken, and they work while it reconnects', () => {
    touch(true);
    const s = connected();
    s.told(false, 100, 40);
    fireEvent.click(screen.getByTestId('term-view-PageUp'));
    fireEvent.click(screen.getByTestId('term-view-PageUp'));
    fireEvent.click(screen.getByTestId('term-view-PageDown'));
    fireEvent.click(screen.getByTestId('term-view-Bottom'));
    expect(term().scrolls).toEqual(['pages -1', 'pages -1', 'pages 1', 'bottom']);
    expect(sent()).toEqual([]);
    expect(s.sizes()).toEqual([]);
    s.drop();
    expect((screen.getByTestId('term-view-PageUp') as HTMLButtonElement).disabled).toBe(false);
  });

  it('Bottom lights up while the view is scrolled back, and goes plain at the newest lines', () => {
    touch(true);
    connected();
    const bottom = () => screen.getByTestId('term-view-Bottom');
    expect(bottom().className).not.toMatch(/primary/);
    fireEvent.click(screen.getByTestId('term-view-PageUp'));
    expect(bottom().className).toMatch(/primary/);
    fireEvent.click(bottom());
    expect(bottom().className).not.toMatch(/primary/);
  });

  /** Claude Code runs full screen: the alternate screen, with the mouse on. */
  const fullScreen = () => { const t = term(); t.buffer.active.type = 'alternate'; t.modes = { applicationCursorKeysMode: false, mouseTrackingMode: 'any' }; act(() => t.bufferListener?.()); };

  it('a program that scrolls itself (Claude Code full screen) gets a wheel step a line from a swipe, as the desktop wheel does; no size taken', () => {
    touch(true);
    const s = connected();
    s.told(false, 100, 40);
    fullScreen();
    finger(term().element!, 100, [130, 160, 200]);
    expect(term().scrolls).toEqual([]); // not xterm's own history: it has none there
    expect(term().wheels.length).toBeGreaterThan(0);
    expect(term().wheels.every((d) => d === -1)).toBe(true); // finger down: older lines, the wheel turned up
    term().wheels = [];
    finger(term().element!, 200, [170, 140, 100]);
    expect(term().wheels.every((d) => d === 1)).toBe(true);
    expect(s.sizes()).toEqual([]);
  });

  it('there Page up, Page down and Bottom send the keys it names for scrolling (PgUp, PgDn, Ctrl+End); still no size taken', () => {
    touch(true);
    const s = connected();
    s.told(false, 100, 40);
    fullScreen();
    for (const k of ['PageUp', 'PageDown', 'Bottom']) fireEvent.click(screen.getByTestId(`term-view-${k}`));
    expect(sent()).toEqual(['\x1b[5~', '\x1b[6~', '\x1b[1;5F']);
    expect(term().scrolls).toEqual([]);
    expect(s.sizes()).toEqual([]);
    expect(screen.getByTestId('term-view-Bottom').className).not.toMatch(/primary/);
  });

  it('a full-screen program without the mouse (vim, less): a swipe sends nothing (its wheel steps would be arrow keys); the keys still send PgUp, PgDn, Ctrl+End', () => {
    touch(true);
    const s = connected();
    s.told(false, 100, 40);
    const t = term();
    t.buffer.active.type = 'alternate';
    act(() => t.bufferListener?.());
    finger(t.element!, 100, [130, 160, 200]);
    expect(t.wheels).toEqual([]);
    expect(t.scrolls).toEqual([]);
    fireEvent.click(screen.getByTestId('term-view-PageUp'));
    expect(sent()).toEqual(['\x1b[5~']);
    expect(s.sizes()).toEqual([]);
  });

  it('a pen\'s touch doesn\'t take the size at once either (its swipe scrolls); its tap does', () => {
    touch(true);
    const s = connected();
    s.told(false, 100, 40);
    const xtermEl = term().element!;
    fireEvent.pointerDown(xtermEl, { pointerType: 'pen' });
    expect(s.sizes()).toEqual([]);
    fireEvent.click(xtermEl); // a pen with no touch events (a desktop): its tap's click
    expect(s.sizes().at(-1)).toEqual({ cols: 49, rows: 30, claim: true });
  });

  it('with a mouse there are no Page up, Page down or Bottom buttons (the wheel scrolls)', () => {
    touch(false);
    connected();
    expect(screen.queryByTestId('term-view-PageUp')).toBeNull();
  });

  it('a program that asked for the other arrow keys gets them', () => {
    touch(true);
    connected();
    (term() as unknown as { modes: { applicationCursorKeysMode: boolean } }).modes = { applicationCursorKeysMode: true };
    fireEvent.click(screen.getByTestId('term-key-Up'));
    expect(sent()).toEqual(['\x1bOA']);
  });

  it('the keyboard over an open question doesn\'t shrink the session; once the question is gone it follows', async () => {
    touch(true);
    page(1480, 924);
    win.fit = { cols: 100, rows: 41 };
    useApp.setState({ sessions: [{ id: 'S', tmux: TMUX, status: 'needs_input', subagents: [], tasks: [] } as unknown as SessionView] });
    const s = connected();
    s.told(true, 100, 41);
    act(() => { forgetPageHeights(); window.dispatchEvent(new Event('resize')); });
    keyboardUp();
    const before = s.sizes().length;
    fireEvent.click(screen.getByTestId('term-keyboard')); // the keyboard opens for the terminal's text box
    term().textarea!.focus();
    page(1480, 540);
    win.fit = { cols: 100, rows: 18 };
    refit();
    expect(s.sizes().length).toBe(before);
    act(() => { useApp.setState({ sessions: [{ id: 'S', tmux: TMUX, status: 'working', subagents: [], tasks: [] } as unknown as SessionView] }); });
    expect(s.sizes().at(-1)).toEqual({ cols: 100, rows: 18 });
    useApp.setState({ sessions: [] });
  });

  it('the keyboard with no question open shrinks the session as it always did', () => {
    touch(true);
    page(1480, 924);
    win.fit = { cols: 100, rows: 41 };
    const s = connected();
    s.told(true, 100, 41);
    keyboardUp();
    fireEvent.click(screen.getByTestId('term-keyboard'));
    term().textarea!.focus();
    page(1480, 540);
    win.fit = { cols: 100, rows: 18 };
    refit();
    expect(s.sizes().at(-1)).toEqual({ cols: 100, rows: 18 });
  });
});

describe.skipIf(!reactDevBuild)('Terminal window fit', () => {
  it('asks for the rows its window holds, not one more: the fit addon counts the host\'s top padding as room', () => {
    // In portrait at 900 x 1480 the last row ran 2 px past the window. 16 px rows in an 882 px border box: the addon
    // proposes 55, the content box (less the 4 px top padding) holds 54.
    win.fit = { cols: 108, rows: 55 };
    win.row = 16;
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => (el.classList.contains('term-host')
      ? { height: '882px', paddingTop: '4px', paddingBottom: '0px' } as CSSStyleDeclaration : real(el, pseudo)));
    const s = connected();
    expect(s.param('cols')).toBe('108');
    expect(s.param('rows')).toBe('54');
    s.told(false, 225, 60);
    fireEvent.click(screen.getByRole('button', { name: 'Fit here' }));
    expect(s.sizes()).toEqual([{ cols: 108, rows: 54, claim: true }]);
  });
});

describe.skipIf(!reactDevBuild)('Terminal links', () => {
  /** The last page any Preview window showed, and the window that opened it (web/src/panels/Preview/index.tsx). */
  const last = () => JSON.parse(localStorage.getItem('cw-preview') ?? 'null') as unknown;
  const click = () => ({ preventDefault() {} }) as unknown as MouseEvent;

  it('a local link opens through the preview and forgets which Preview window opened the last page; any other link leaves it', () => {
    const opened: unknown[] = [];
    vi.spyOn(window, 'open').mockImplementation((u?: string | URL) => { opened.push(u); return null; });
    mount();
    const osc8 = term().options.linkHandler as { activate(ev: MouseEvent, uri: string): void }; // links Claude Code marks up itself
    const host = location.hostname;
    for (const [how, open] of [['OSC 8', (u: string) => osc8.activate(click(), u)], ['web links', (u: string) => webLinks.open!(click(), u)]] as const) {
      localStorage.setItem('cw-preview', JSON.stringify({ port: '5199', path: '/app', win: 'W1' }));
      open('https://example.com/docs');
      expect(opened.pop(), how).toBe('https://example.com/docs');
      expect(last(), how).toEqual({ port: '5199', path: '/app', win: 'W1' });
      // The preview proxy's one cookie per browser now points at 53682: the Preview window W1 mustn't pull it back.
      open('http://127.0.0.1:53682/auth?state=x');
      expect(opened.pop(), how).toBe(`https://${host}:7444/__cw/port/53682?to=%2Fauth%3Fstate%3Dx`);
      expect(last(), how).toEqual({ port: '5199', path: '/app' });
      // A link straight to the preview's port switch (CodeWorks' address on the LAN) does the same.
      localStorage.setItem('cw-preview', JSON.stringify({ port: '5199', path: '/app', win: 'W1' }));
      open('https://192.168.200.100:7444/__cw/port/8000?to=%2F');
      expect(opened.pop(), how).toBe('https://192.168.200.100:7444/__cw/port/8000?to=%2F');
      expect(last(), how).toEqual({ port: '5199', path: '/app' });
    }
  });
});

// A Terminal window opened on a session that runs on another box: the server answers with
// close code 4409 (server/src/ws.ts › TERM_ON_BOX). It is final like 4404, but says what it is, not "Session ended".
describe.skipIf(!reactDevBuild)('Terminal window of a session on another box', () => {
  const mountFull = () => render(createElement(TerminalPanel, { params: { tmux: 'cw-lamp2-test-1' } }));

  it('close code 4409 is final: no reconnect, and it says the live terminal is not available there yet', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mountFull();
    expect(FakeWs.all).toHaveLength(1);
    ws().drop(4409);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(FakeWs.all).toHaveLength(1);
    expect(screen.getByTestId('term-conn').textContent).toBe('Not available for sessions on other boxes yet: use the Conversation window');
    expect(screen.queryByText('Session ended')).toBeNull();
  });

  it('4404 still reads "Session ended", and any other drop reconnects', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mountFull();
    ws().drop(4404);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(FakeWs.all).toHaveLength(1);
    expect(screen.getByTestId('term-conn').textContent).toBe('Session ended');
    cleanup(); FakeWs.all = [];
    mountFull();
    ws().drop(1006);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(FakeWs.all.length).toBeGreaterThan(1);
  });
});

// Ctrl+V pastes the PC's clipboard, like Windows Terminal; Settings › Ctrl+V in the Terminal ›
// Send to the program sends it as the key. xterm leaving Ctrl+V alone (false) without stopping the browser is what lets
// the browser paste: its paste event then goes the way every paste here goes. Ctrl+Shift+V is Chrome's plain-text paste
// (no pictures), so the window stops it and reads the clipboard itself.
describe.skipIf(!reactDevBuild)('Ctrl+V in the Terminal window', () => {
  const press = (k: string, m: { ctrl?: boolean; shift?: boolean } = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, cancelable: true });
    return { handled: term().keyHandler!(e), stopped: e.defaultPrevented };
  };
  afterEach(() => { useApp.setState({ settings: null as never, sessions: [] }); });

  /** A stand-in clipboard (jsdom has none): what Ctrl+Shift+V reads from script. */
  const clipboard = (items: Array<Record<string, Blob>>, text = '') => {
    const reads: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      read: async () => { reads.push('read'); return items.map((it) => ({ types: Object.keys(it), getType: async (t: string) => it[t] })); },
      readText: async () => { reads.push('readText'); return text; },
      writeText: async () => undefined,
    } });
    return reads;
  };
  afterEach(() => { delete (navigator as { clipboard?: unknown }).clipboard; });

  it('pastes by default: xterm leaves Ctrl+V to the browser, which pastes once', () => {
    useApp.setState({ settings: { copyOnSelect: true } as never });
    connected();
    const reads = clipboard([]);
    expect(press('v', { ctrl: true })).toEqual({ handled: false, stopped: false });
    expect(reads).toEqual([]); // the browser's paste event carries it (onPaste), nothing read from script
    expect(press('c', { ctrl: true })).toEqual({ handled: true, stopped: false }); // Ctrl+C is still Claude Code's cancel key
    expect(press('a')).toEqual({ handled: true, stopped: false });
  });

  it("Ctrl+Shift+V stops the browser's plain-text paste and reads the clipboard itself: text once, bracketed by xterm", async () => {
    useApp.setState({ settings: { copyOnSelect: true } as never });
    connected();
    const reads = clipboard([{ 'text/plain': new Blob(['hello']) }], 'hello');
    expect(press('V', { ctrl: true, shift: true })).toEqual({ handled: false, stopped: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(reads).toEqual(['read', 'readText']);
    expect(term().pasted).toEqual(['hello']);
  });

  it('Ctrl+Shift+V with a picture on the clipboard uploads it (Chrome\'s own Ctrl+Shift+V would drop it)', async () => {
    const { api } = await import('../../lib/api');
    const calls: string[] = [];
    vi.mocked(api).mockImplementation(async (p: string) => { calls.push(p); return /\/upload$/.test(p) ? { path: '/x/.codeworks/uploads/paste.png' } : {}; });
    useApp.setState({ settings: { copyOnSelect: true, terminalCtrlV: 'key' } as never }); // either setting: Ctrl+Shift+V always pastes
    connected();
    clipboard([{ 'image/png': new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) }]);
    expect(press('V', { ctrl: true, shift: true }).stopped).toBe(true);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(calls.filter((c) => c.endsWith('/upload'))).toEqual([`/api/sessions/${TMUX}/upload`]);
    expect(term().pasted).toEqual(['/x/.codeworks/uploads/paste.png ']);
    vi.mocked(api).mockImplementation(async () => ({}));
  });

  it('Send to the program: Ctrl+V goes to xterm as the key; Ctrl+Shift+V still pastes; the setting is read live', () => {
    useApp.setState({ settings: { copyOnSelect: true, terminalCtrlV: 'key' } as never });
    connected();
    expect(press('v', { ctrl: true }).handled).toBe(true);
    clipboard([]);
    expect(press('V', { ctrl: true, shift: true })).toEqual({ handled: false, stopped: true });
    act(() => { useApp.setState({ settings: { copyOnSelect: true, terminalCtrlV: 'paste' } as never }); });
    expect(press('v', { ctrl: true }).handled).toBe(false);
  });

  it('the right-click menu names the paste key the setting gives', () => {
    useApp.setState({ settings: { copyOnSelect: true } as never });
    connected();
    fireEvent.contextMenu(term().element!.parentElement!);
    expect(screen.getByText('Ctrl+V')).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('the sign-in helper in the Terminal window', () => {
  afterEach(() => { useApp.setState({ sessions: [] }); });
  const session = (name: string) => useApp.setState({ sessions: [{ id: 'S', tmux: TMUX, name, status: 'idle', subagents: [], tasks: [] } as unknown as SessionView] });

  it("asks the server only for a sign-in session's terminal, and shows the bar while the login prompt waits", async () => {
    const { api } = await import('../../lib/api');
    const calls: string[] = [];
    vi.mocked(api).mockImplementation(async (p: string) => { calls.push(p); return /signin-helper$/.test(p) ? { waiting: true, typed: false, url: 'https://claude.ai/oauth/authorize?s=1' } : {}; });
    session('my work');
    connected();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(calls.filter((c) => c.includes('signin'))).toEqual([]);
    expect(screen.queryByTestId('signin-helper')).toBeNull();
    cleanup(); FakeWs.all = [];
    session('sign in · claude2');
    connected();
    expect(await screen.findByTestId('signin-helper')).toBeTruthy();
    expect(calls).toContain(`/api/sessions/${TMUX}/signin-helper`);
    expect(screen.getByTestId('signin-open').getAttribute('href')).toBe('https://claude.ai/oauth/authorize?s=1');
  });
});
