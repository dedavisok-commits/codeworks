import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet, Win } from '../workbook';
import type { Float } from '../docking';

// Windows 11 style windows: the title bar's Minimize and
// Maximize/Restore, the double-click and double-tap, the Minimized bar, the edge and corner handles, snapping, a docked
// window maximized over the others, and what must never happen to a Terminal (no remount, no use). Invented stand-ins.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.winctl.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

/** How often each window body was mounted; how often the stand-in Terminal saw use (a press or key in it). */
const seen = vi.hoisted(() => ({ mounts: {} as Record<string, number>, uses: 0, keys: 0, presenting: false }));
vi.mock('../../features/projector/store', async (orig) => ({ ...(await orig<typeof import('../../features/projector/store')>()), usePresenting: () => seen.presenting }));
vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), api: vi.fn(async () => ({})) }));
vi.mock('../views', async () => {
  const { createElement: h, useEffect: ue, useRef: ur } = await import('react');
  function Body(p: { kind: string; winId: string }) {
    const host = ur<HTMLDivElement>(null);
    ue(() => {
      seen.mounts[p.winId] = (seen.mounts[p.winId] ?? 0) + 1;
      const el = host.current;
      if (p.kind !== 'terminal' || !el) return;
      const use = () => { seen.uses++; };
      // A Terminal hears every key that reaches the page while it has the focus: Esc must never get here mid-drag.
      const key = () => { seen.keys++; };
      el.addEventListener('pointerdown', use, true);
      window.addEventListener('keydown', key);
      return () => { el.removeEventListener('pointerdown', use, true); window.removeEventListener('keydown', key); };
    }, [p.kind, p.winId]);
    return h('div', { ref: host, 'data-testid': `body-${p.kind}` }, p.kind);
  }
  return { ViewBody: Body };
});
vi.mock('../Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/ContextGauge', () => ({ TabGauge: () => null }));
vi.mock('../parts/messageBox', () => ({ insertIntoMessageBox: async () => true }));

const { default: Workbook } = await import('./Workbook');
const { useWorkbook, flushSaves, watchWindowUse } = await import('../workbook');
const { floatsOf, membersOf } = await import('../docking');
const { useWinCtl } = await import('../winctl');
const { useApp } = await import('../../store/app');
const { useNav } = await import('../nav');

const session = { id: 'S1', tmux: 'cw-S1', name: 'S1', project: 'test', cwd: '/projects/test', status: 'working', since: 100, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 100, source: 'codeworks' } as unknown as SessionView;
const W = (id: string, view: Win['view'], size = 50, extra: Partial<Win> = {}): Win => ({ id, view, size, scale: 1, ...extra });
const F = (id: string, view: Win['view'], extra: Partial<Float> = {}): Float => ({ id, view, size: 33, scale: 1, x: 0.3, y: 0.2, w: 0.4, h: 0.5, ...extra });
/** Two docked columns (Conversation over Terminal; Changes), plus these floats. */
const lay = (floats: Float[] = [], dock: Partial<Record<'conv' | 'term' | 'chg', Partial<Win>>> = {}): Layout => ({
  cols: [
    { id: 'c1', size: 60, windows: [W('conv', 'conversation', 50, dock.conv), W('term', 'terminal', 50, dock.term)] },
    { id: 'c2', size: 40, windows: [W('chg', 'changes', 100, dock.chg)] },
  ],
  ...(floats.length ? { floats } : {}),
});
const sheet = (layout: Layout, activeWin?: string): Sheet => ({ sessionId: 'S1', tmux: 'cw-S1', cwd: '/projects/test', layout, ...(activeWin ? { activeWin } : {}) });
const layout = () => useWorkbook.getState().sheets[0].layout;
const fl = (id: string) => floatsOf(layout()).find((f) => f.id === id)!;
const show = (l: Layout, activeWin?: string) => {
  useWorkbook.setState({ sheets: [sheet(l, activeWin)], active: 'S1' });
  return render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));
};
const frame = (id: string) => document.querySelector(`[data-spot="${id}"]`) as HTMLElement;
const head = (id: string) => frame(id).querySelector('[data-tab-drop]') as HTMLElement;
const box = (id: string) => frame(id).closest('[data-testid="float-window"]') as HTMLElement;
/** The header's buttons, by what each says to a screen reader (or its own text), in order. */
const buttons = (id: string) => within(head(id)).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent?.trim() || '');

/** The grid gets a size (jsdom lays nothing out): 1000 x 600 at the page's top-left. */
const GRID = { left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, x: 0, y: 0 };
const sizeGrid = () => vi.spyOn(screen.getByTestId('sheet-grid'), 'getBoundingClientRect').mockReturnValue({ ...GRID, toJSON: () => GRID } as DOMRect);
/** What is under a point, for the drop targets (jsdom has no elementsFromPoint). */
let under: (x: number, y: number) => Element[] = () => [];

/** Every layout change the page makes (each one is a save). */
let changes = 0;
let unsub = () => {};
const proto = Element.prototype as unknown as { setPointerCapture?: () => void };
const hadCapture = 'setPointerCapture' in proto;
beforeEach(() => {
  if (!hadCapture) proto.setPointerCapture = () => undefined;
  seen.mounts = {}; seen.uses = 0; seen.keys = 0; seen.presenting = false; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  (document as unknown as { elementsFromPoint: (x: number, y: number) => Element[] }).elementsFromPoint = (x, y) => under(x, y);
  under = () => [];
  useApp.setState({ sessions: [session], settings: {} as never, showHidden: false });
  useNav.setState({ route: { page: 'sessions' } });
  useWinCtl.setState({ stack: {}, mins: {} });
  changes = 0;
  unsub = useWorkbook.subscribe((s, p) => { if (s.sheets[0] && p.sheets[0] && s.sheets[0].layout !== p.sheets[0].layout) changes++; });
});
afterEach(() => {
  unsub();
  if (!hadCapture) delete proto.setPointerCapture;
  flushSaves(); cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear();
  useWorkbook.setState({ sheets: [], active: null });
});

const press = (el: Element, x: number, y: number, type = 'mouse') => fireEvent.pointerDown(el, { button: 0, clientX: x, clientY: y, pointerId: 1, pointerType: type });
const moveTo = (x: number, y: number, extra: Record<string, unknown> = {}) => fireEvent.pointerMove(window, { clientX: x, clientY: y, pointerId: 1, ...extra });
const release = (x: number, y: number, extra: Record<string, unknown> = {}) => fireEvent.pointerUp(window, { clientX: x, clientY: y, pointerId: 1, ...extra });

describe.skipIf(!reactDevBuild)('the title bar (Windows 11 windows)', () => {
  it('buttons in order: move, text size, Minimize (floats only), Maximize, ×; a group says "group"; Maximize turns into Restore', () => {
    const grp = F('g', 'waitingonyou', { x: 0.1, tabs: [{ id: 'ask', view: 'askclaude', scale: 1 }] });
    show(lay([F('f', 'notepad'), grp], { chg: { tabs: [{ id: 'act', view: 'activity', scale: 1 }] } }));
    const SMALLER = 'Smaller text in this window', BIGGER = 'Bigger text in this window';
    const tail = (id: string) => { const b = buttons(id); return b.slice(b.indexOf(SMALLER)); };
    expect(tail('f')).toEqual([SMALLER, BIGGER, 'Minimize this window', 'Maximize this window', 'Close this window (the session keeps running)']);
    expect(tail('g')).toEqual([SMALLER, BIGGER, 'Minimize this group', 'Maximize this group', 'Close this group']);
    expect(tail('conv')).toEqual([SMALLER, BIGGER, 'Maximize this window', 'Close this window (the session keeps running)']);
    expect(tail('chg')).toEqual([SMALLER, BIGGER, 'Maximize this group', 'Close this group']);
    expect(within(head('chg')).queryByTestId('win-min')).toBeNull();
    fireEvent.click(within(head('f')).getByTestId('win-max'));
    expect(fl('f').max).toBe(true);
    expect(within(head('f')).getByTestId('win-max').getAttribute('aria-label')).toBe('Restore this window');
    expect(box('f').getAttribute('data-max')).toBe('1');
    expect(box('f').style.width).toBe('100%');
    fireEvent.click(within(head('f')).getByTestId('win-max'));
    expect(fl('f')).not.toHaveProperty('max');
    expect(fl('f')).toMatchObject({ x: 0.3, y: 0.2, w: 0.4, h: 0.5 }); // Restore puts it back exactly
  });

  it('tooltips say what each does; Minimize says the bar is at the bottom in the main window', async () => {
    show(lay([F('f', 'notepad')]));
    for (const [id, text] of [['win-min', 'Minimize: it waits in the Minimized bar at the bottom'], ['win-max', 'Maximize: fill the worksheet (or double-click the title bar)']]) {
      const el = within(head('f')).getByTestId(id);
      fireEvent.focus(el);
      // A description tooltip is in the page all the time (aria-describedby); the button says it.
      const id2 = el.getAttribute('aria-describedby');
      expect(id2 && document.getElementById(id2)?.textContent).toBe(text);
      fireEvent.blur(el);
    }
  });

  it('a double-click or double-tap on the title bar maximizes and restores; on a button it does not; a drag past 6 px does not', () => {
    show(lay([F('f', 'notepad')]));
    sizeGrid();
    const twice = (type: string, dx = 0) => { press(head('f'), 400, 130, type); release(400, 130); press(head('f'), 400 + dx, 130, type); release(400 + dx, 130); };
    twice('mouse');
    expect(fl('f').max).toBe(true);
    twice('touch', 18); // a finger lands a little apart
    expect(fl('f')).not.toHaveProperty('max');
    twice('mouse', 18); // a mouse doesn't
    expect(fl('f')).not.toHaveProperty('max');
    // On a button: not counted.
    const plus = within(head('f')).getByText('+').closest('button')!;
    press(plus, 600, 130); release(600, 130); press(plus, 600, 130); release(600, 130);
    expect(fl('f')).not.toHaveProperty('max');
    // A drag in between: not a double-click.
    press(head('f'), 400, 130); moveTo(420, 140); release(420, 140); press(head('f'), 400, 130); release(400, 130);
    expect(fl('f')).not.toHaveProperty('max');
    // A docked window too.
    press(head('chg'), 800, 15); release(800, 15); press(head('chg'), 800, 15); release(800, 15);
    expect(layout().cols[1].windows[0].max).toBe(true);
  });

  it("the window menu: Maximize, Minimize, Snap ▸ and Dock at an edge on a float; only Maximize on a docked window", () => {
    show(lay([F('f', 'notepad')]));
    fireEvent.click(within(head('conv')).getByRole('button', { name: 'Choose what this window shows' }));
    expect(screen.getByTestId('menu-max').textContent).toBe('Maximize');
    expect(screen.queryByTestId('menu-min')).toBeNull();
    expect(screen.queryByTestId('menu-snap')).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    cleanup();
    show(lay([F('f', 'notepad')]));
    fireEvent.click(within(head('f')).getByRole('button', { name: 'Choose what this window shows' }));
    expect(screen.getByTestId('menu-min')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dock-left-edge'));
    expect(layout().cols.map((c) => c.windows.map((w) => w.id))).toEqual([['f'], ['conv', 'term'], ['chg']]);
  });
});

describe.skipIf(!reactDevBuild)('minimize and the Minimized bar', () => {
  it('a minimized float stays mounted (display none); its chip is in the tabs bar; the chip brings it back as the active window; focus goes to the chip', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    show(lay([F('f', 'notepad'), F('t', 'timeline', { x: 0.1 })]), 'f');
    expect(seen.mounts.f).toBe(1);
    fireEvent.click(within(head('f')).getByTestId('win-min'));
    expect(fl('f').min).toBe(true);
    expect(box('f').style.display).toBe('none');
    expect(box('f').getAttribute('data-min')).toBe('1');
    expect(seen.mounts.f).toBe(1);
    // The active window was in it: the top float still showing takes over.
    expect(useWorkbook.getState().sheets[0].activeWin).toBe('t');
    const bar = screen.getByTestId('min-bar');
    expect(screen.getByRole('contentinfo', { name: 'Open sessions' }).contains(bar)).toBe(true);
    const chip = within(bar).getByTestId('min-chip');
    expect(chip.textContent).toBe('Notepad');
    expect(chip.className).not.toMatch(/cw-tab/);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(document.activeElement).toBe(chip);
    vi.useRealTimers();
    fireEvent.click(chip);
    expect(fl('f')).not.toHaveProperty('min');
    expect(box('f').style.display).not.toBe('none');
    expect(useWorkbook.getState().sheets[0].activeWin).toBe('f');
    expect(useWinCtl.getState().stack.S1?.at(-1)).toBe('f');
    expect(screen.queryByTestId('min-bar')).toBeNull();
    expect(seen.mounts.f).toBe(1);
  });

  it('a floating Terminal minimized and brought back is never remounted and never sees use; a maximized one comes back maximized', () => {
    show(lay([F('ft', 'terminal', { max: true })]));
    fireEvent.click(within(head('ft')).getByTestId('win-min'));
    fireEvent.click(screen.getByTestId('min-chip'));
    expect(seen.mounts.ft).toBe(1);
    expect(seen.uses).toBe(0);
    expect(fl('ft').max).toBe(true);
  });

  it('a group minimizes as one chip, "Inbox · 3 windows"', () => {
    show(lay([F('g', 'waitingonyou', { min: true, tabs: [{ id: 'ask', view: 'askclaude', scale: 1 }, { id: 'err', view: 'errors', scale: 1 }] })]));
    expect(screen.getByTestId('min-chip').textContent).toMatch(/· 3 windows$/);
  });

  it('text put into the message box brings a minimized Conversation window back', () => {
    show({ cols: [{ id: 'c1', size: 100, windows: [W('chg', 'changes', 100)] }], floats: [F('cv', 'conversation', { min: true })] });
    act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S1', text: '/x ' } })); });
    expect(fl('cv')).not.toHaveProperty('min');
  });

  it("text put into the message box uncovers a docked Conversation under a maximized docked window; another session's text doesn't", () => {
    show(lay([], { chg: { max: true } }));
    expect(frame('conv').style.visibility).toBe('hidden');
    act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S2', text: '/y ' } })); });
    expect(layout().cols[1].windows[0].max).toBe(true);
    act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S1', text: '/x ' } })); });
    expect(layout().cols[1].windows[0]).not.toHaveProperty('max');
    expect(frame('conv').style.visibility).toBe('');
    expect(useWorkbook.getState().sheets[0].activeWin).toBe('conv');
  });

  it('text put into the message box brings a floating Conversation in front of a maximized float', () => {
    show({ cols: [{ id: 'c1', size: 100, windows: [W('chg', 'changes', 100)] }], floats: [F('cv', 'conversation'), F('m', 'todo', { max: true })] }, 'm');
    useWinCtl.setState({ stack: { S1: ['cv', 'm'] } });
    act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S1', text: '/x ' } })); });
    expect(useWinCtl.getState().stack.S1?.at(-1)).toBe('cv');
    expect(Number(box('cv').style.zIndex)).toBeGreaterThan(Number(box('m').style.zIndex));
  });

  it("text put into the message box brings a minimized group back with the Conversation's tab in front", () => {
    show({ cols: [{ id: 'c1', size: 100, windows: [W('chg', 'changes', 100)] }], floats: [F('g', 'notepad', { min: true, tabs: [{ id: 'cv', view: 'conversation', scale: 1 }] })] });
    act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S1', text: '/x ' } })); });
    const g = floatsOf(layout())[0];
    expect(g).not.toHaveProperty('min');
    expect(g.front).toBe('cv');
    expect(frame('g').querySelector('[data-tab-id="cv"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('with two Conversation windows, text put into the message box brings forward the one not minimized', () => {
    show({ cols: [{ id: 'c1', size: 100, windows: [W('chg', 'changes', 100)] }], floats: [F('cv1', 'conversation', { min: true }), F('cv2', 'conversation', { x: 0.1 })] });
    act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S1', text: '/x ' } })); });
    expect(fl('cv1').min).toBe(true);
    expect(useWorkbook.getState().sheets[0].activeWin).toBe('cv2');
  });

  it('text put into the message box is not counted as window use', () => {
    const heard: string[] = [];
    const off = watchWindowUse((e) => heard.push(`${e.kind}:${e.how}`));
    try {
      show({ cols: [{ id: 'c1', size: 100, windows: [W('chg', 'changes', 100)] }], floats: [F('cv', 'conversation', { min: true })] });
      act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S1', text: '/x ' } })); });
      expect(fl('cv')).not.toHaveProperty('min');
      expect(heard).toEqual([]);
    } finally { off(); }
  });

  it('a window brought back from its chip takes the keyboard focus (its title bar)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      show(lay([F('f', 'notepad', { min: true })]));
      fireEvent.click(screen.getByTestId('min-chip'));
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(head('f').contains(document.activeElement)).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('the chips sit in their own sideways-scrolling box, and the bar takes at most two fifths of the width without shrinking the chips away', () => {
    show(lay([F('a', 'notepad', { min: true }), F('b', 'todo', { min: true })]));
    const chips = screen.getByTestId('min-chips'), bar = screen.getByTestId('min-bar');
    expect(within(chips).getAllByTestId('min-chip')).toHaveLength(2);
    expect(getComputedStyle(chips).overflowX).toBe('auto');
    expect(getComputedStyle(bar).maxWidth).toBe('40%');
    expect(getComputedStyle(bar).flexShrink).toBe('0');
  });

  it('while presenting there is no Minimize (the Minimized bar is not shown then), in the title bar or the menu', () => {
    seen.presenting = true;
    show(lay([F('f', 'notepad')]));
    expect(within(head('f')).queryByTestId('win-min')).toBeNull();
    expect(within(head('f')).getByTestId('win-max')).toBeTruthy();
    fireEvent.click(within(head('f')).getByRole('button', { name: 'Choose what this window shows' }));
    expect(screen.queryByTestId('menu-min')).toBeNull();
    expect(screen.getByTestId('menu-max')).toBeTruthy();
  });

  it('a float both maximized and minimized keeps its max when a covered docked window is revealed (nothing saved)', () => {
    show(lay([F('ft', 'terminal', { max: true, min: true })]));
    act(() => { useWorkbook.getState().setActiveWin('S1', 'chg'); });
    expect(fl('ft').max).toBe(true);
    expect(changes).toBe(0);
  });
});

describe.skipIf(!reactDevBuild)('resize from any edge or corner', () => {
  it('eight handles on a float; none while maximized or minimized, none on docked windows', () => {
    show(lay([F('f', 'notepad'), F('m', 'todo', { max: true }), F('n', 'timeline', { min: true })]));
    const edges = (id: string) => [...box(id).querySelectorAll('[data-testid="resize-handle"]')].map((h) => h.getAttribute('data-edge'));
    expect(edges('f').sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    for (const h of box('f').querySelectorAll<HTMLElement>('[data-testid="resize-handle"]')) expect(h.getAttribute('aria-hidden')).toBe('true');
    expect(edges('m')).toEqual([]);
    expect(edges('n')).toEqual([]);
    expect(frame('conv').parentElement!.querySelector('[data-testid="resize-handle"]')).toBeNull();
    // The float's box no longer resizes from its corner the old way.
    expect(box('f').style.resize).toBe('');
  });

  it('a handle drag shows the new size live and saves once, on the way up, clamped to the smallest size and the grid', () => {
    show(lay([F('f', 'notepad', { snapped: { w: 0.2, h: 0.2 } })]));
    sizeGrid();
    const handle = (e: string) => box('f').querySelector(`[data-edge="${e}"]`) as HTMLElement;
    press(handle('e'), 700, 300);
    moveTo(800, 300);
    expect(box('f').style.width).toBe('50%');
    expect(changes).toBe(0);
    release(800, 300);
    expect(changes).toBe(1);
    expect(fl('f')).toMatchObject({ x: 0.3, w: 0.5 });
    expect(fl('f')).not.toHaveProperty('snapped'); // an edge resize ends a snap
    // The left edge pushed far right: it stops at 260 px wide (0.26 of a 1000 px grid), the right edge where it was.
    press(handle('w'), 300, 300);
    moveTo(990, 300);
    release(990, 300);
    expect(fl('f').w).toBeCloseTo(0.26, 5);
    expect(fl('f').x + fl('f').w).toBeCloseTo(0.8, 5);
    // A corner pulled past the grid: kept inside it.
    press(handle('se'), 800, 600);
    moveTo(2000, 2000);
    release(2000, 2000);
    expect(fl('f').x + fl('f').w).toBeCloseTo(1, 5);
    expect(fl('f').y + fl('f').h).toBeCloseTo(1, 5);
    expect(changes).toBe(3);
  });

  it('a float saved smaller than the smallest here resizes from where it shows: the west edge moves, the east edge stays', () => {
    // Saved on a much wider screen: 0.06 wide is 60 px of this 1000 px grid, shown 260 px wide (its smallest).
    show(lay([F('f', 'notepad', { x: 0.3, w: 0.06 })]));
    sizeGrid();
    const shown = { left: 300, top: 120, right: 560, bottom: 420, width: 260, height: 300, x: 300, y: 120 };
    vi.spyOn(box('f'), 'getBoundingClientRect').mockReturnValue({ ...shown, toJSON: () => shown } as DOMRect);
    press(box('f').querySelector('[data-edge="w"]') as HTMLElement, 300, 300);
    moveTo(298, 300);
    release(298, 300);
    expect(fl('f').x + fl('f').w).toBeCloseTo(0.56, 5); // the east edge where it showed
    expect(fl('f').x).toBeCloseTo(0.298, 5);
  });

  it('Esc and pointercancel cancel a resize: back to where it was, nothing saved, and the Esc never reaches the Terminal', () => {
    show(lay([F('f', 'notepad')]));
    sizeGrid();
    const handle = box('f').querySelector('[data-edge="s"]') as HTMLElement;
    press(handle, 500, 700);
    moveTo(500, 400);
    fireEvent.keyDown(window, { key: 'Escape' });
    release(500, 400);
    expect(changes).toBe(0);
    expect(box('f').style.height).toBe('50%');
    expect(seen.keys).toBe(0);
    press(handle, 500, 700);
    moveTo(500, 400);
    fireEvent.pointerCancel(window, { pointerId: 1 });
    expect(changes).toBe(0);
    expect(box('f').style.height).toBe('50%');
  });
});

describe.skipIf(!reactDevBuild)('snap (a floating window dragged to an edge)', () => {
  it('to the left edge: the preview says "Left half" and the drop fills the left half, remembering its size; dragged away it gets it back', () => {
    show(lay([F('f', 'notepad')]));
    sizeGrid();
    press(head('f'), 400, 130);
    moveTo(10, 300);
    expect(screen.getByTestId('snap-zone').getAttribute('data-snap')).toBe('left');
    expect(screen.getByTestId('snap-label').textContent).toBe('Left half');
    expect(screen.queryByTestId('dock-zone')).toBeNull();
    // The dragged window is above the preview, the preview above every other float.
    expect(Number(box('f').style.zIndex)).toBe(53);
    expect(Number(screen.getByTestId('snap-zone').style.zIndex)).toBe(52);
    release(10, 300);
    expect(fl('f')).toMatchObject({ x: 0, y: 0, w: 0.5, h: 1, snapped: { w: 0.4, h: 0.5 } });
    expect(box('f').getAttribute('data-snapped')).toBe('1');
    // Dragged away: its own size under the pointer, not snapped.
    press(head('f'), 250, 15);
    moveTo(600, 300);
    release(600, 300);
    expect(fl('f')).toMatchObject({ w: 0.4, h: 0.5 });
    expect(fl('f')).not.toHaveProperty('snapped');
    // The top edge: maximized, at the place it had.
    const before = { ...fl('f') };
    press(head('f'), 600, 300 - 0.475 * 600 + 15);
    moveTo(500, 2);
    expect(screen.getByTestId('snap-label').textContent).toBe('Fill the worksheet');
    release(500, 2);
    expect(fl('f')).toMatchObject({ max: true, x: before.x, y: before.y });
  });

  it('Shift at the drop docks it at the edge instead; a docked window at the edge still docks there', () => {
    show(lay([F('f', 'notepad')]));
    sizeGrid();
    press(head('f'), 400, 130);
    moveTo(990, 300, { shiftKey: true });
    expect(screen.queryByTestId('snap-zone')).toBeNull();
    expect(screen.getByTestId('dock-zone').textContent).toBe('New column at the right');
    release(990, 300, { shiftKey: true });
    expect(layout().cols.at(-1)!.windows[0].id).toBe('f');
    cleanup();
    show(lay());
    sizeGrid();
    press(head('chg'), 800, 15);
    moveTo(10, 300);
    expect(screen.queryByTestId('snap-zone')).toBeNull();
    expect(screen.getByTestId('dock-zone').textContent).toBe('New column at the left');
  });

  it('pointercancel at the edge never snaps: the window stays a plain float where it is', () => {
    show(lay([F('f', 'notepad')]));
    sizeGrid();
    press(head('f'), 400, 130);
    moveTo(10, 300);
    fireEvent.pointerCancel(window, { pointerId: 1, clientX: 10, clientY: 300 });
    expect(fl('f')).not.toHaveProperty('snapped');
    expect(fl('f').w).toBe(0.4);
    expect(layout().cols.flatMap((c) => c.windows).map((w) => w.id)).not.toContain('f');
  });

  it('Esc during a drag cancels it, saves nothing and never reaches a Terminal', () => {
    show(lay([F('f', 'notepad')]));
    sizeGrid();
    press(head('f'), 400, 130);
    moveTo(10, 300);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('snap-zone')).toBeNull();
    release(10, 300);
    expect(changes).toBe(0);
    expect(seen.keys).toBe(0);
  });

  it('a drag over a maximized float\'s body offers no dock target from the docked windows under it', () => {
    show(lay([F('f', 'notepad'), F('m', 'todo', { max: true })]));
    sizeGrid();
    under = () => [frame('m').lastElementChild!, frame('m'), frame('chg')];
    press(head('f'), 400, 130);
    moveTo(800, 300);
    expect(screen.queryByTestId('dock-zone')).toBeNull();
    release(800, 300);
    expect(layout().cols.flatMap((c) => c.windows).map((w) => w.id)).not.toContain('f');
  });
});

describe.skipIf(!reactDevBuild)('a window that becomes floating lands in front', () => {
  const z = (id: string) => Number(box(id).style.zIndex);

  it('a tab dragged out of a maximized floating group and dropped as a float is in front of the group', () => {
    show(lay([F('g', 'notepad', { max: true, tabs: [{ id: 'td', view: 'todo', scale: 1 }] })]));
    useWinCtl.setState({ stack: { S1: ['g'] } });
    sizeGrid();
    press(frame('g').querySelector('[data-tab-id="td"]')!, 200, 15);
    moveTo(500, 300);
    release(500, 300);
    expect(fl('g').max).toBe(true);
    expect(z('td')).toBeGreaterThan(z('g'));
  });

  it('a tab torn out of a plain floating group lands in front of its own group', () => {
    show(lay([F('g', 'notepad', { tabs: [{ id: 'td', view: 'todo', scale: 1 }] }), F('o', 'timeline', { x: 0.1 })]));
    useWinCtl.setState({ stack: { S1: ['o', 'g'] } });
    sizeGrid();
    press(frame('g').querySelector('[data-tab-id="td"]')!, 400, 130);
    moveTo(700, 400);
    release(700, 400);
    expect(z('td')).toBeGreaterThan(z('g'));
    expect(z('td')).toBeGreaterThan(z('o'));
  });

  it('a docked window dragged out to float lands in front of floats already clicked', () => {
    show(lay([F('a', 'notepad'), F('b', 'todo', { x: 0.1 })]));
    useWinCtl.setState({ stack: { S1: ['a', 'b'] } });
    sizeGrid();
    press(head('conv'), 300, 15);
    moveTo(500, 300);
    release(500, 300);
    expect(z('conv')).toBeGreaterThan(z('a'));
    expect(z('conv')).toBeGreaterThan(z('b'));
  });

  it("the window menu's Float puts the window in front of floats already clicked, a maximized one too", () => {
    show(lay([F('a', 'notepad'), F('m', 'todo', { max: true })]));
    useWinCtl.setState({ stack: { S1: ['a', 'm'] } });
    fireEvent.click(within(head('chg')).getByRole('button', { name: 'Choose what this window shows' }));
    fireEvent.click(screen.getByTestId('float-this-window'));
    expect(fl('chg')).toBeTruthy();
    expect(z('chg')).toBeGreaterThan(z('m'));
    expect(z('chg')).toBeGreaterThan(z('a'));
  });
});

describe.skipIf(!reactDevBuild)('Esc and a cancelled drag', () => {
  it('Esc on a dragged snapped float: it stays snapped, its remembered size kept, nothing saved', () => {
    show(lay([F('f', 'notepad', { x: 0, y: 0, w: 0.5, h: 1, snapped: { w: 0.3, h: 0.4 } })]));
    sizeGrid();
    press(head('f'), 100, 15);
    moveTo(500, 300);
    expect(box('f').style.width).toBe('30%'); // its own size while dragged
    fireEvent.keyDown(window, { key: 'Escape' });
    release(500, 300);
    expect(fl('f')).toMatchObject({ x: 0, y: 0, w: 0.5, h: 1, snapped: { w: 0.3, h: 0.4 } });
    expect(box('f').style.width).toBe('50%');
    expect(changes).toBe(0);
  });

  it('Esc on a dragged maximized float restores it as Restore does: a snapped one goes back to its snap', () => {
    show(lay([F('m', 'notepad', { max: true }), F('s', 'todo', { max: true, x: 0.5, y: 0, w: 0.5, h: 1, snapped: { w: 0.3, h: 0.4 } })]));
    sizeGrid();
    press(head('m'), 100, 15);
    moveTo(500, 300);
    fireEvent.keyDown(window, { key: 'Escape' });
    release(500, 300);
    expect(fl('m')).not.toHaveProperty('max');
    expect(fl('m')).toMatchObject({ x: 0.3, y: 0.2, w: 0.4, h: 0.5 });
    press(head('s'), 100, 15);
    moveTo(500, 300);
    fireEvent.keyDown(window, { key: 'Escape' });
    release(500, 300);
    expect(fl('s')).not.toHaveProperty('max');
    expect(fl('s')).toMatchObject({ x: 0.5, y: 0, w: 0.5, h: 1, snapped: { w: 0.3, h: 0.4 } });
  });

  it('a cancelled drag of a docked window (pointercancel) docks nothing and floats nothing', () => {
    show(lay());
    sizeGrid();
    press(head('chg'), 800, 15);
    moveTo(10, 300);
    expect(screen.getByTestId('dock-zone').textContent).toBe('New column at the left');
    fireEvent.pointerCancel(window, { pointerId: 1, clientX: 10, clientY: 300 });
    expect(changes).toBe(0);
    expect(layout().cols.map((c) => c.windows.map((w) => w.id))).toEqual([['conv', 'term'], ['chg']]);
    press(head('chg'), 800, 15);
    moveTo(500, 300);
    fireEvent.pointerCancel(window, { pointerId: 1, clientX: 500, clientY: 300 });
    expect(floatsOf(layout())).toEqual([]);
    expect(changes).toBe(0);
  });
});

describe.skipIf(!reactDevBuild)('a docked window maximized', () => {
  it('covers the grid without a remount; the other docked windows and the column bars are hidden (not removed)', () => {
    show(lay());
    fireEvent.click(within(head('term')).getByTestId('win-max'));
    expect(layout().cols[0].windows[1].max).toBe(true);
    expect(frame('term').style.position).toBe('absolute');
    expect(frame('term').style.zIndex).toBe('29');
    expect(frame('conv').style.visibility).toBe('hidden');
    expect(frame('chg').style.visibility).toBe('hidden');
    for (const h of document.querySelectorAll<HTMLElement>('[data-panel-resize-handle-id]')) expect(h.style.visibility).toBe('hidden');
    expect([seen.mounts.conv, seen.mounts.term, seen.mounts.chg]).toEqual([1, 1, 1]);
    expect(seen.uses).toBe(0);
    fireEvent.click(within(head('term')).getByTestId('win-max'));
    expect(frame('term').style.position).toBe('');
    expect(frame('conv').style.visibility).toBe('');
    expect([seen.mounts.conv, seen.mounts.term, seen.mounts.chg]).toEqual([1, 1, 1]);
  });

  it('dragged, it shows restored; dropped on its own header it is saved without max', () => {
    show(lay([], { term: { max: true } }));
    sizeGrid();
    under = () => [head('term'), frame('term')];
    press(head('term'), 300, 15);
    moveTo(320, 30);
    expect(frame('term').style.position).toBe('');
    expect(frame('conv').style.visibility).toBe('');
    release(320, 30);
    expect(layout().cols[0].windows[1]).not.toHaveProperty('max');
    expect(layout().cols.map((c) => c.windows.map((w) => w.id))).toEqual([['conv', 'term'], ['chg']]);
  });

  /** A maximized docked group [chg, act, st] lifted over the grid (1000 x 600) or shown in its column (x 600 to 1000):
   *  what elementsFromPoint gives at a point, from what the page shows now (the hidden windows are never hit). */
  const dockedGroup = () => {
    show(lay([], { chg: { max: true, tabs: [{ id: 'act', view: 'activity', scale: 1 }, { id: 'st', view: 'status', scale: 1 }] } }));
    sizeGrid();
    const lifted = () => frame('chg').style.position === 'absolute';
    const rect = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON: () => ({}) }) as DOMRect;
    const tabEl = (id: string) => frame('chg').querySelector(`[data-tab-id="${id}"]`) as HTMLElement;
    const ids = ['chg', 'act', 'st'];
    // Where each part is, as the page shows it at the moment it is asked.
    const left = () => (lifted() ? 0 : 600), width = () => (lifted() ? 1000 : 400);
    vi.spyOn(frame('chg'), 'getBoundingClientRect').mockImplementation(() => rect(left(), 0, width(), 600));
    vi.spyOn(head('chg'), 'getBoundingClientRect').mockImplementation(() => rect(left(), 0, width(), 30));
    ids.forEach((id, i) => vi.spyOn(tabEl(id), 'getBoundingClientRect').mockImplementation(() => rect(left() + i * 100, 0, 100, 30)));
    vi.spyOn(frame('conv'), 'getBoundingClientRect').mockReturnValue(rect(0, 0, 600, 300));
    const body = (id: string) => frame(id).lastElementChild!;
    under = (x, y) => {
      if (lifted() || x >= 600) {
        if (y < 30) { const t = ids.find((_, i) => x >= left() + i * 100 && x < left() + (i + 1) * 100); return [...(t ? [tabEl(t)] : []), head('chg'), frame('chg')]; }
        return [body('chg'), frame('chg')];
      }
      const id = y < 300 ? 'conv' : 'term';
      return y < 30 || (y >= 300 && y < 330) ? [head(id), frame(id)] : [body(id), frame(id)];
    };
    return { tabEl, lifted };
  };
  const order = () => layout().cols.map((c) => c.windows.map((w) => [w.id, ...(w.tabs ?? []).map((t) => t.id)].join('+')));

  it('a tab dragged out of a maximized docked group: the group stays lifted meanwhile (the others hidden); Esc keeps it maximized', () => {
    const { tabEl, lifted } = dockedGroup();
    press(tabEl('act'), 150, 15);
    moveTo(260, 80);
    expect(lifted()).toBe(true);
    expect(frame('conv').style.visibility).toBe('hidden');
    fireEvent.keyDown(window, { key: 'Escape' });
    release(260, 80);
    expect(layout().cols[1].windows[0].max).toBe(true);
    expect(lifted()).toBe(true);
    expect(changes).toBe(0);
  });

  it('a tab dragged within the strip of a maximized docked group reorders its tabs; the group stays maximized', () => {
    const { tabEl } = dockedGroup();
    press(tabEl('st'), 250, 15);
    moveTo(130, 15);
    moveTo(120, 15); // a move after the page has drawn the drag (where the strip is now)
    expect(screen.getByTestId('dock-zone').textContent).toBe('Move tab here');
    release(120, 15);
    expect(order()).toEqual([['conv', 'term'], ['chg+st+act']]);
    expect(layout().cols[1].windows[0].max).toBe(true);
    expect(frame('conv').style.visibility).toBe('hidden');
  });

  it("a tab out of a maximized docked group dropped on the group's body floats in front; the group stays maximized; no guide on its own frame", () => {
    const { tabEl } = dockedGroup();
    press(tabEl('act'), 150, 15);
    moveTo(300, 300);
    expect(screen.queryByTestId('dock-zone')).toBeNull();
    expect(screen.getByTestId('drag-label').textContent).toContain('drop here to float');
    release(300, 300);
    expect(fl('act')).toBeTruthy();
    expect(order()).toEqual([['conv', 'term'], ['chg+st']]);
    expect(layout().cols[1].windows[0].max).toBe(true);
    expect(Number(box('act').style.zIndex)).toBeGreaterThan(29);
  });

  it('a tab out of a maximized docked group dropped at an edge docks there, and every docked window shows again', () => {
    const { tabEl, lifted } = dockedGroup();
    press(tabEl('act'), 150, 15);
    moveTo(10, 300);
    expect(screen.getByTestId('dock-zone').textContent).toBe('New column at the left');
    release(10, 300);
    expect(order()).toEqual([['act'], ['conv', 'term'], ['chg+st']]);
    expect(layout().cols[2].windows[0]).not.toHaveProperty('max');
    expect(lifted()).toBe(false);
    expect(frame('conv').style.visibility).toBe('');
  });

  it('a tab of a maximized floating group: Esc mid-drag and a drop on its own strip keep the group maximized', () => {
    show(lay([F('g', 'notepad', { max: true, tabs: [{ id: 'td', view: 'todo', scale: 1 }] })]));
    sizeGrid();
    const tab = () => frame('g').querySelector('[data-tab-id="td"]') as HTMLElement;
    press(tab(), 200, 15);
    moveTo(260, 80);
    expect(box('g').getAttribute('data-max')).toBe('1');
    fireEvent.keyDown(window, { key: 'Escape' });
    release(260, 80);
    expect(fl('g').max).toBe(true);
    // Dropped on its own strip: the tab moves, the group stays maximized.
    under = () => [head('g'), frame('g')];
    press(tab(), 200, 15);
    moveTo(20, 15);
    release(20, 15);
    expect(fl('g').max).toBe(true);
  });

  it('a maximized docked window under a finger: a slip under 12 px is no drag (still maximized), 12 px or more is', () => {
    show(lay([], { term: { max: true } }));
    sizeGrid();
    press(head('term'), 300, 15, 'touch');
    moveTo(309, 15);
    expect(frame('term').style.position).toBe('absolute');
    release(309, 15);
    expect(layout().cols[0].windows[1].max).toBe(true);
    // A mouse still starts at 6 px.
    press(head('term'), 300, 15);
    moveTo(309, 15);
    expect(frame('term').style.position).toBe('');
    fireEvent.keyDown(window, { key: 'Escape' });
    release(309, 15);
    // A finger moved 12 px or more does start the drag: the window shows restored.
    fireEvent.click(within(head('term')).getByTestId('win-max'));
    expect(frame('term').style.position).toBe('absolute');
    press(head('term'), 300, 15, 'touch');
    moveTo(313, 15);
    expect(frame('term').style.position).toBe('');
    fireEvent.keyDown(window, { key: 'Escape' });
    release(313, 15);
  });

  it('Layout-wide: making another docked window active from a link uncovers it', () => {
    show(lay([], { term: { max: true } }));
    act(() => { useWorkbook.getState().setActiveWin('S1', 'chg'); });
    expect(layout().cols[0].windows[1]).not.toHaveProperty('max');
    expect(frame('chg').style.visibility).toBe('');
  });
});

// Third review. elementsFromPoint stand-ins list what the browser's hit test lists
// at that point: every element under it, the covered docked windows too (they are only covered, not hidden).
describe.skipIf(!reactDevBuild)('third review fixes', () => {
  const z = (id: string) => Number(box(id).style.zIndex);
  const insert = () => act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S1', text: '/x ' } })); });
  const docked = () => layout().cols.flatMap((c) => c.windows.flatMap((w) => [w.id, ...(w.tabs ?? []).map((t) => t.id)]));
  /** A maximized float `id` over the docked windows: its body, its frame and box, then the docked window under the point. */
  const overMax = (id: string) => (x: number, y: number) => [frame(id).lastElementChild!, frame(id), box(id), frame(x < 600 ? (y < 300 ? 'conv' : 'term') : 'chg')];

  it('a tab dragged out of a maximized floating group onto its body floats in front of it, never docked out of sight under it', () => {
    show(lay([F('g', 'notepad', { max: true, tabs: [{ id: 'td', view: 'todo', scale: 1 }] })]));
    useWinCtl.setState({ stack: { S1: ['g'] } });
    sizeGrid();
    under = overMax('g');
    press(frame('g').querySelector('[data-tab-id="td"]')!, 200, 15);
    moveTo(800, 450);
    expect(screen.queryByTestId('dock-zone')).toBeNull();
    release(800, 450);
    expect(docked()).not.toContain('td');
    expect(fl('td')).toBeTruthy();
    expect(fl('g').max).toBe(true);
    expect(z('td')).toBeGreaterThan(z('g'));
  });

  it('a tab dragged out of a maximized floating group to an edge floats too (the edge would dock it under the group)', () => {
    show(lay([F('g', 'notepad', { max: true, tabs: [{ id: 'td', view: 'todo', scale: 1 }] })]));
    sizeGrid();
    under = overMax('g');
    press(frame('g').querySelector('[data-tab-id="td"]')!, 200, 15);
    moveTo(10, 300);
    expect(screen.queryByTestId('dock-zone')).toBeNull();
    release(10, 300);
    expect(docked()).not.toContain('td');
    expect(layout().cols).toHaveLength(2);
    expect(z('td')).toBeGreaterThan(z('g'));
  });

  it('closing the first tab of a floating group keeps the group in its place in the stack, in front of a maximized float', () => {
    show(lay([F('m', 'todo', { max: true }), F('g', 'notepad', { tabs: [{ id: 'td', view: 'timeline', scale: 1 }] })]));
    useWinCtl.setState({ stack: { S1: ['m', 'g'] } });
    expect(z('g')).toBeGreaterThan(z('m'));
    fireEvent.click(within(frame('g').querySelector('[data-tab-id="g"]') as HTMLElement).getByRole('button', { name: /^Close/ }));
    expect(floatsOf(layout()).map((f) => f.id)).toEqual(['m', 'td']);
    expect(z('td')).toBeGreaterThan(z('m'));
  });

  it("tearing out a floating group's first tab keeps the rest of the group in its place in the stack; the torn tab lands in front", () => {
    show(lay([F('o', 'todo', { max: true }), F('g', 'notepad', { tabs: [{ id: 'td', view: 'timeline', scale: 1 }] })]));
    useWinCtl.setState({ stack: { S1: ['o', 'g'] } });
    sizeGrid();
    under = overMax('o');
    press(frame('g').querySelector('[data-tab-id="g"]')!, 400, 130);
    moveTo(850, 520);
    release(850, 520);
    expect(floatsOf(layout()).map((f) => f.id)).toEqual(['o', 'td', 'g']);
    expect(z('td')).toBeGreaterThan(z('o'));
    expect(z('g')).toBeGreaterThan(z('td'));
  });

  it('a cancelled drag (pointercancel) never un-maximizes: a docked window or a float stays maximized, nothing saved', () => {
    show(lay([], { term: { max: true } }));
    sizeGrid();
    press(head('term'), 300, 15);
    moveTo(500, 300);
    expect(frame('term').style.position).toBe(''); // shown restored while dragged
    fireEvent.pointerCancel(window, { pointerId: 1, clientX: 500, clientY: 300 });
    expect(layout().cols[0].windows[1].max).toBe(true);
    expect(frame('term').style.position).toBe('absolute');
    expect(changes).toBe(0);
    cleanup();
    show(lay([F('m', 'notepad', { max: true })]));
    changes = 0;
    sizeGrid();
    under = overMax('m');
    press(head('m'), 300, 15);
    moveTo(500, 300);
    fireEvent.pointerCancel(window, { pointerId: 1, clientX: 500, clientY: 300 });
    expect(fl('m')).toMatchObject({ max: true, x: 0.3, y: 0.2, w: 0.4, h: 0.5 });
    expect(box('m').getAttribute('data-max')).toBe('1');
    expect(changes).toBe(0);
  });

  it('a snapped float under a finger: a slip under 12 px is no drag (still snapped where it was), 12 px or more is', () => {
    show(lay([F('s', 'notepad', { x: 0, y: 0.5, w: 0.5, h: 0.5, snapped: { w: 0.3, h: 0.4 } })]));
    sizeGrid();
    press(head('s'), 200, 315, 'touch');
    moveTo(209, 315);
    expect(box('s').style.width).toBe('50%');
    release(209, 315);
    expect(fl('s')).toMatchObject({ x: 0, y: 0.5, w: 0.5, h: 0.5, snapped: { w: 0.3, h: 0.4 } });
    expect(changes).toBe(0);
    press(head('s'), 200, 315, 'touch');
    moveTo(213, 315);
    expect(box('s').style.width).toBe('30%'); // dragged: its own size back
    fireEvent.keyDown(window, { key: 'Escape' });
    release(213, 315);
    // A mouse still starts at 6 px.
    press(head('s'), 200, 315);
    moveTo(209, 315);
    expect(box('s').style.width).toBe('30%');
    fireEvent.keyDown(window, { key: 'Escape' });
    release(209, 315);
  });

  it('two Conversation windows: text put into the message box picks the float in view, not a maximized docked one under a maximized float', () => {
    show(lay([F('m', 'notepad', { max: true }), F('cv2', 'conversation', { x: 0.1 })], { conv: { max: true } }));
    useWinCtl.setState({ stack: { S1: ['m', 'cv2'] } });
    insert();
    expect(useWorkbook.getState().sheets[0].activeWin).toBe('cv2');
    expect(fl('m').max).toBe(true);
    expect(layout().cols[0].windows[0].max).toBe(true);
  });

  it('two floating Conversation windows: text put into the message box picks the one in front of a maximized float, not the one behind it', () => {
    show({ cols: [{ id: 'c1', size: 100, windows: [W('chg', 'changes', 100)] }], floats: [F('cv1', 'conversation'), F('m', 'notepad', { max: true }), F('cv2', 'conversation', { x: 0.1 })] });
    useWinCtl.setState({ stack: { S1: ['cv1', 'm', 'cv2'] } });
    insert();
    expect(useWorkbook.getState().sheets[0].activeWin).toBe('cv2');
    expect(z('cv1')).toBeLessThan(z('m'));
    expect(z('cv2')).toBeGreaterThan(z('m'));
  });
});

// Fourth review: the float stack follows a group whose id changes in any layout order; Shift never docks under a
// maximized float; a finger can drag a group's tab (touch-action none on the strip and each tab).
describe.skipIf(!reactDevBuild)('fourth review fixes', () => {
  const z = (id: string) => Number(box(id).style.zIndex);
  const docked = () => layout().cols.flatMap((c) => c.windows.flatMap((w) => [w.id, ...(w.tabs ?? []).map((t) => t.id)]));
  const rect = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON: () => ({}) }) as DOMRect;

  it("a group's first tab dropped at index 0 on an earlier float's strip: the group's rest keeps its place, in front of a maximized float", () => {
    // Floats [m maximized, c, g = [g, td]], all brought in front of m in that order (the reviewers' browser case).
    show(lay([F('m', 'todo', { max: true }), F('c', 'notepad', { x: 0.55, y: 0.05, w: 0.4, h: 0.4 }), F('g', 'timeline', { x: 0.05, y: 0.5, w: 0.4, h: 0.4, tabs: [{ id: 'td', view: 'status', scale: 1 }] })]));
    useWinCtl.setState({ stack: { S1: ['m', 'c', 'g'] } });
    sizeGrid();
    vi.spyOn(head('c'), 'getBoundingClientRect').mockReturnValue(rect(550, 30, 400, 30));
    under = (x, y) => (y < 60 && x >= 550 ? [head('c'), frame('c'), box('c')] : []);
    press(frame('g').querySelector('[data-tab-id="g"]')!, 100, 315);
    moveTo(570, 45);
    expect(screen.getByTestId('dock-zone').textContent).toBe('Add as a tab');
    release(570, 45);
    // c becomes [g, c] under the id g; the group's rest is the spot td.
    expect(floatsOf(layout()).map((f) => [f.id, ...(f.tabs ?? []).map((t) => t.id)].join('+')).sort()).toEqual(['g+c', 'm', 'td']);
    expect(useWinCtl.getState().stack.S1).toEqual(['m', 'td', 'g']);
    expect(z('td')).toBeGreaterThan(z('m'));
    expect(z('g')).toBeGreaterThan(z('td'));
  });

  it('Shift held at the left edge, a maximized float showing: the float only snaps, in front, never docked out of sight', () => {
    show(lay([F('m', 'todo', { max: true }), F('f', 'notepad')]));
    useWinCtl.setState({ stack: { S1: ['m', 'f'] } });
    sizeGrid();
    press(head('f'), 400, 130);
    moveTo(5, 300, { shiftKey: true });
    expect(screen.queryByTestId('dock-zone')).toBeNull();
    expect(screen.getByTestId('snap-zone')).toBeTruthy();
    release(5, 300, { shiftKey: true });
    expect(docked()).not.toContain('f');
    expect(fl('f')).toMatchObject({ x: 0, y: 0, w: 0.5, h: 1 });
    expect(fl('m').max).toBe(true);
    expect(z('f')).toBeGreaterThan(z('m'));
    // Shift pressed only as it is let go: the same.
    press(head('f'), 200, 15);
    moveTo(995, 300);
    release(995, 300, { shiftKey: true });
    expect(docked()).not.toContain('f');
    expect(fl('f')).toMatchObject({ x: 0.5, y: 0, w: 0.5, h: 1 });
    // The maximized float minimized, Shift docks again.
    cleanup();
    show(lay([F('m', 'todo', { max: true, min: true }), F('f', 'notepad')]));
    sizeGrid();
    press(head('f'), 400, 130);
    moveTo(5, 300, { shiftKey: true });
    expect(screen.getByTestId('dock-zone').textContent).toBe('New column at the left');
    release(5, 300, { shiftKey: true });
    expect(layout().cols[0].windows[0].id).toBe('f');
  });

  it("a group's tab strip and each tab take no touch gestures of their own (the strip scrolls, so the header's none stops at it)", () => {
    show(lay([], { chg: { tabs: [{ id: 'act', view: 'activity', scale: 1 }] } }));
    const strip = head('chg').querySelector('[role="tablist"]') as HTMLElement;
    expect(getComputedStyle(strip).touchAction).toBe('none');
    for (const t of head('chg').querySelectorAll<HTMLElement>('[data-tab-id]')) expect(getComputedStyle(t).touchAction).toBe('none');
  });
});

describe.skipIf(!reactDevBuild)('fixes of 2026-11-12', () => {
  const z = (id: string) => Number(box(id).style.zIndex);
  const docked = () => layout().cols.flatMap((c) => c.windows.flatMap((w) => [w.id, ...(w.tabs ?? []).map((t) => t.id)]));
  const rect = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON: () => ({}) }) as DOMRect;
  const ptr = (type: 'pointerMove' | 'pointerUp' | 'pointerCancel', pointerId: number, x: number, y: number) => fireEvent[type](window, { clientX: x, clientY: y, pointerId, pointerType: 'touch' });
  const openMenu = (id: string) => fireEvent.click(within(head(id)).getByRole('button', { name: 'Choose what this window shows' }));

  it('a second finger never steers, drops or cancels a drag the first finger started', () => {
    show(lay([F('f', 'notepad'), F('o', 'todo', { x: 0.05, y: 0.6, w: 0.3, h: 0.3 })]));
    sizeGrid();
    press(head('f'), 400, 130, 'touch');
    ptr('pointerMove', 1, 500, 300);
    // Finger 2 moves to the left edge and lifts, and a third finger's touch is cancelled (a Terminal's scroll, say).
    ptr('pointerMove', 2, 5, 300);
    expect(screen.queryByTestId('snap-zone')).toBeNull();
    ptr('pointerUp', 2, 5, 300);
    ptr('pointerCancel', 3, 5, 300);
    expect(changes).toBe(0);
    // A second finger pressing another title bar doesn't take over or drop the first drag.
    fireEvent.pointerDown(head('o'), { button: 0, clientX: 100, clientY: 380, pointerId: 2, pointerType: 'touch' });
    ptr('pointerMove', 2, 900, 500);
    ptr('pointerUp', 2, 900, 500);
    expect(changes).toBe(0);
    expect(fl('o')).toMatchObject({ x: 0.05, y: 0.6 });
    // Finger 1 still holds it: its moves steer, its lift drops it there, one save.
    ptr('pointerMove', 1, 600, 320);
    ptr('pointerUp', 1, 600, 320);
    expect(changes).toBe(1);
    expect(fl('f')).not.toHaveProperty('snapped');
    expect(fl('f').x).toBeCloseTo(0.5);
    expect(fl('f').w).toBeCloseTo(0.4);
  });

  it("the window menu's Swap with puts the window that now floats in front, even of a maximized float", async () => {
    show(lay([F('m', 'todo', { max: true }), F('a', 'notepad')]));
    useWinCtl.setState({ stack: { S1: ['m', 'a'] } });
    openMenu('a');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Swap with' }));
    fireEvent.click((await screen.findAllByRole('menuitem', { name: 'Changes' })).at(-1)!);
    expect(fl('chg')).toMatchObject({ x: 0.3, y: 0.2, w: 0.4, h: 0.5 });
    expect(docked()).toContain('a');
    expect(z('chg')).toBeGreaterThan(z('m'));
  });

  it('a maximized float dragged onto a docked window swaps places: the window that now floats is in front of the other floats', () => {
    show(lay([F('m', 'todo', { max: true }), F('b', 'notepad')]));
    useWinCtl.setState({ stack: { S1: ['m', 'b'] } });
    sizeGrid();
    vi.spyOn(frame('chg'), 'getBoundingClientRect').mockReturnValue(rect(600, 0, 400, 600));
    under = (x) => (x >= 600 ? [frame('chg')] : []);
    press(head('m'), 300, 15);
    moveTo(800, 300);
    expect(screen.getByTestId('dock-zone').textContent).toBe('Swap places');
    release(800, 300);
    expect(docked()).toContain('m');
    expect(fl('chg')).toBeTruthy();
    expect(z('chg')).toBeGreaterThan(z('b'));
  });

  it('while another float is maximized and showing, the menu docks nothing under it: Dock at an edge and Dock beside are off', async () => {
    show(lay([F('m', 'todo', { max: true }), F('a', 'notepad')]));
    useWinCtl.setState({ stack: { S1: ['m', 'a'] } });
    openMenu('a');
    for (const id of ['dock-left-edge', 'dock-right-edge', 'dock-beside']) expect(screen.getByTestId(id).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByTestId('dock-left-edge'));
    fireEvent.click(screen.getByTestId('dock-right-edge'));
    expect(docked()).not.toContain('a');
    expect(fl('m').max).toBe(true);
    expect(changes).toBe(0);
    // A docked window's Dock beside is off too: docking it would un-maximize the float to show it.
    cleanup();
    show(lay([F('m', 'todo', { max: true })]));
    openMenu('term');
    expect(screen.getByTestId('dock-beside').getAttribute('aria-disabled')).toBe('true');
    // The maximized float itself, or with it minimized, may dock.
    cleanup();
    show(lay([F('m', 'todo', { max: true }), F('a', 'notepad')]));
    openMenu('m');
    expect(screen.getByTestId('dock-left-edge').getAttribute('aria-disabled')).not.toBe('true');
    expect(screen.getByTestId('dock-beside').getAttribute('aria-disabled')).not.toBe('true');
    cleanup();
    show(lay([F('m', 'todo', { max: true, min: true }), F('a', 'notepad')]));
    openMenu('a');
    fireEvent.click(screen.getByTestId('dock-left-edge'));
    expect(layout().cols[0].windows[0].id).toBe('a');
  });

  it("while another float is maximized and showing, Join with greys out the docked windows: only floats can be joined", async () => {
    // The Join with ▸ entry for spot `id`, opening the submenu when it isn't open yet.
    const target = async (id: string) => {
      const sel = `[data-join="${id}"]`;
      if (!document.querySelector(sel)) fireEvent.click(screen.getByTestId('join-with'));
      await waitFor(() => expect(document.querySelector(sel)).not.toBeNull());
      return document.querySelector(sel) as HTMLElement;
    };
    const off = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';
    // A float joining a docked window would become a tab out of sight, and showing it would un-maximize m.
    show(lay([F('m', 'todo', { max: true }), F('a', 'notepad'), F('b', 'activity', { x: 0.05 })]));
    useWinCtl.setState({ stack: { S1: ['m', 'a', 'b'] } });
    openMenu('a');
    for (const id of ['conv', 'chg']) expect(off(await target(id))).toBe(true);
    fireEvent.click(await target('chg'));
    expect(docked()).not.toContain('a');
    expect(fl('m').max).toBe(true);
    expect(changes).toBe(0);
    // Joining a float stays on, the maximized one included: m keeps its max with a as its tab.
    expect(off(await target('b'))).toBe(false);
    fireEvent.click(await target('m'));
    expect(changes).toBe(1);
    expect(membersOf(fl('m')).map((t) => t.id)).toEqual(['m', 'a']);
    expect(fl('m').max).toBe(true);
    expect(docked()).not.toContain('a');
    // A docked window joining another docked one is off too; joining a float is on.
    cleanup();
    show(lay([F('m', 'todo', { max: true })]));
    openMenu('term');
    expect(off(await target('chg'))).toBe(true);
    expect(off(await target('m'))).toBe(false);
    // The maximized float itself may join a docked window, and so may any window once it is minimized.
    cleanup();
    show(lay([F('m', 'todo', { max: true }), F('a', 'notepad')]));
    openMenu('m');
    expect(off(await target('chg'))).toBe(false);
    cleanup();
    show(lay([F('m', 'todo', { max: true, min: true }), F('a', 'notepad')]));
    openMenu('a');
    fireEvent.click(await target('chg'));
    expect(docked()).toContain('a');
  });

  it('after /clear the float stack and the chip order stay with the worksheet', async () => {
    const { rebindSheet } = await import('../workbook');
    // The active window is docked, so after a reload the floats would rank in layout order: c under m.
    show(lay([F('c', 'notepad', { x: 0.1 }), F('m', 'todo', { max: true }), F('x', 'activity', { min: true }), F('y', 'timeline', { min: true })]), 'chg');
    useWinCtl.setState({ stack: { S1: ['m', 'c'] }, mins: { S1: ['y', 'x'] } });
    act(() => { useApp.setState({ sessions: [{ ...session, id: 'S2' } as SessionView] }); rebindSheet('S1', 'S2'); });
    expect(z('c')).toBeGreaterThan(z('m'));
    expect(screen.getAllByTestId('min-chip').map((b) => b.getAttribute('data-spot'))).toEqual(['y', 'x']);
  });
});

describe.skipIf(!reactDevBuild)('the window ▾ menu fits on the screen (2026-11-23)', () => {
  const at = (top: number) => ({ left: 0, top, right: 120, bottom: top + 30, width: 120, height: 30, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const trigger = (id: string) => within(head(id)).getByRole('button', { name: 'Choose what this window shows' });

  it('a window low on a 1440-pixel screen: the menu is no taller than the room above its button, and scrolls', async () => {
    vi.stubGlobal('innerHeight', 1440);
    show(lay());
    vi.spyOn(trigger('term'), 'getBoundingClientRect').mockReturnValue(at(760));
    fireEvent.click(trigger('term'));
    const pop = await screen.findByTestId('window-menu');
    expect(pop.style.maxHeight).toBe(`${760 - 8}px`);
    expect(pop.style.overflowY).toBe('auto');
    expect(pop.style.boxSizing).toBe('border-box');
  });

  it('a window high on the screen: no taller than the room below it', async () => {
    vi.stubGlobal('innerHeight', 1440);
    show(lay());
    vi.spyOn(trigger('conv'), 'getBoundingClientRect').mockReturnValue(at(100));
    fireEvent.click(trigger('conv'));
    expect((await screen.findByTestId('window-menu')).style.maxHeight).toBe(`${1440 - 130 - 8}px`);
  });
});
