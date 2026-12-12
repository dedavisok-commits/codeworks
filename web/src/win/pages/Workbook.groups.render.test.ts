import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet, Win } from '../workbook';

// Window groups: a spot holding several windows as tabs. Its header is a tab strip; a tab
// click shows that window and keeps the others mounted (hidden); × closes one tab; the ▾ menu joins, splits and moves
// tabs. A Terminal in a hidden tab coming to the front never takes the session's size (only real use
// in a terminal does). Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.groups.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

/** How often each window body was mounted, and how often the stand-in Terminal saw real use (a key, a click or tap in it). */
const seen = vi.hoisted(() => ({ mounts: {} as Record<string, number>, uses: 0 }));
vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), api: vi.fn(async () => ({})) }));
vi.mock('../views', async () => {
  const { createElement: h, useEffect: ue, useRef: ur } = await import('react');
  /** The Terminal's own rule (panels/Terminal/index.tsx): only a key or a pointer press inside its host is use. */
  function Body(p: { kind: string; winId: string }) {
    const host = ur<HTMLDivElement>(null);
    ue(() => {
      seen.mounts[p.winId] = (seen.mounts[p.winId] ?? 0) + 1;
      const el = host.current;
      if (p.kind !== 'terminal' || !el) return;
      const use = () => { seen.uses++; };
      el.addEventListener('pointerdown', use, true);
      el.addEventListener('keydown', use, true);
      return () => { el.removeEventListener('pointerdown', use, true); el.removeEventListener('keydown', use, true); };
    }, [p.kind, p.winId]);
    return h('div', { ref: host, 'data-testid': `body-${p.kind}` }, p.kind);
  }
  return { ViewBody: Body };
});
vi.mock('../Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/ContextGauge', () => ({ TabGauge: () => null }));
vi.mock('../parts/messageBox', () => ({ insertIntoMessageBox: async () => true }));

const { default: Workbook } = await import('./Workbook');
const { useWorkbook, flushSaves } = await import('../workbook');
const { membersOf, frontOf, spotsOf } = await import('../docking');
const { useApp } = await import('../../store/app');
const { useNav } = await import('../nav');

const session = { id: 'S1', tmux: 'cw-S1', name: 'S1', project: 'test', cwd: '/srv/www/test', status: 'working', since: 100, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 100, source: 'codeworks' } as unknown as SessionView;
const W = (id: string, view: Win['view'], size = 50): Win => ({ id, view, size, scale: 1 });
/** Column 1: Conversation over a group (Waiting On You, Ask AI, Terminal; Waiting On You in front). Column 2: Changes. */
const grouped = (front?: string): Layout => ({ cols: [
  { id: 'c1', size: 60, windows: [W('conv', 'conversation'), { ...W('g', 'waitingonyou'), tabs: [{ id: 'ask', view: 'askclaude', scale: 1 }, { id: 'term', view: 'terminal', scale: 1.2 }], ...(front ? { front } : {}) }] },
  { id: 'c2', size: 40, windows: [W('chg', 'changes', 100)] },
] });
const sheet = (layout: Layout): Sheet => ({ sessionId: 'S1', tmux: 'cw-S1', cwd: '/srv/www/test', layout });
const layout = () => useWorkbook.getState().sheets[0].layout;
const spot = (id: string) => spotsOf(layout()).find((w) => membersOf(w).some((m) => m.id === id))!;
const show = (l: Layout) => {
  useWorkbook.setState({ sheets: [sheet(l)], active: 'S1' });
  return render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));
};
const strip = () => document.querySelector('[data-tab-strip="1"]') as HTMLElement;
const tab = (label: string) => within(strip()).getAllByRole('tab').find((t) => t.textContent?.includes(label)) as HTMLElement;
const member = (id: string) => document.querySelector(`[data-member="${id}"]`) as HTMLElement | null;
const openMenu = () => fireEvent.click(within(strip()).getByRole('button', { name: 'Choose what this window shows' }));

// jsdom has no pointer capture: capturing does nothing here.
const proto = Element.prototype as unknown as { setPointerCapture?: () => void };
const hadCapture = 'setPointerCapture' in proto;
beforeEach(() => {
  if (!hadCapture) proto.setPointerCapture = () => undefined;
  seen.mounts = {}; seen.uses = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [session], settings: {} as never, showHidden: false });
  useNav.setState({ route: { page: 'sessions' } });
});
afterEach(() => { if (!hadCapture) delete proto.setPointerCapture; flushSaves(); cleanup(); vi.unstubAllGlobals(); localStorage.clear(); useWorkbook.setState({ sheets: [], active: null }); });

describe.skipIf(!reactDevBuild)('a window group', () => {
  it('shows a tab strip in its header, one tab per window, the front one marked; only the front window is mounted', () => {
    show(grouped());
    expect(document.querySelectorAll('[data-tab-strip="1"]')).toHaveLength(1);
    expect(strip().getAttribute('data-tab-drop')).toBe('g');
    expect(within(strip()).getAllByRole('tab').map((t) => t.textContent?.trim())).toEqual(['Waiting On You', 'Ask AI', 'Terminal']);
    expect(tab('Waiting On You').getAttribute('aria-selected')).toBe('true');
    expect(tab('Ask AI').getAttribute('aria-selected')).toBe('false');
    // Lazy: a tab never shown costs nothing.
    expect(member('g')).not.toBeNull();
    expect(member('ask')).toBeNull();
    expect(member('term')).toBeNull();
    // The frame says what it shows (e2e and drop-to-upload read these); its spot is the group's.
    const frame = strip().closest('[data-spot]') as HTMLElement;
    expect([frame.getAttribute('data-view'), frame.getAttribute('data-win-id'), frame.getAttribute('data-dock-id')]).toEqual(['waitingonyou', 'g', 'g']);
    // A plain window: no strip, but its header takes a drop to make a group.
    const conv = document.querySelector('[data-spot="conv"]') as HTMLElement;
    expect(conv.querySelector('[data-tab-strip]')).toBeNull();
    expect(conv.querySelector('[data-tab-drop="conv"]')).not.toBeNull();
    expect(conv.querySelector('[role="tab"]')).toBeNull();
  });

  it('clicking a tab shows that window and keeps the other mounted (hidden), saved as the front; the frame says what it shows', () => {
    show(grouped());
    fireEvent.click(tab('Ask AI'));
    expect(frontOf(spot('g')).id).toBe('ask');
    expect(useWorkbook.getState().sheets[0].activeWin).toBe('ask');
    expect(member('ask')!.style.display).toBe('');
    expect(member('g')!.style.display).toBe('none');
    expect(screen.getByTestId('body-askclaude')).toBeTruthy();
    const frame = strip().closest('[data-spot]') as HTMLElement;
    expect(frame.getAttribute('data-view')).toBe('askclaude');
    // Back again: the same body, never mounted twice.
    fireEvent.click(tab('Waiting On You'));
    expect(member('g')!.style.display).toBe('');
    expect(member('ask')!.style.display).toBe('none');
    expect(seen.mounts).toEqual({ conv: 1, g: 1, ask: 1, chg: 1 });
    expect(spot('g')).not.toHaveProperty('front');
  });

  it('× on a tab closes that window only; the group × closes them all; one left is a plain window', () => {
    show(grouped('ask'));
    fireEvent.click(within(tab('Terminal')).getByRole('button', { name: 'Close Terminal' }));
    expect(membersOf(spot('g')).map((m) => m.view)).toEqual(['waitingonyou', 'askclaude']);
    expect(frontOf(spot('g')).id).toBe('ask');
    fireEvent.click(within(tab('Waiting On You')).getByRole('button', { name: 'Close Waiting On You' }));
    // One left: a plain window in the same place, no strip.
    expect(layout().cols[0].windows[1]).toEqual({ id: 'ask', view: 'askclaude', size: 50, scale: 1 });
    expect(document.querySelector('[data-tab-strip]')).toBeNull();
    cleanup();
    show(grouped());
    fireEvent.click(screen.getByRole('button', { name: 'Close this group' }));
    expect(spotsOf(layout()).map((w) => w.id)).toEqual(['conv', 'chg']);
  });

  it('text size changes the window in front only', () => {
    show(grouped('term'));
    expect(within(strip().parentElement!).getByText('120%')).toBeTruthy();
    fireEvent.click(within(strip()).getByRole('button', { name: 'Bigger text in this window' }));
    expect(membersOf(spot('g')).map((m) => m.scale)).toEqual([1, 1, 1.3]);
  });

  it('the ▾ menu: kinds A to Z switch the front window, then Join with, Split off this tab, Move tab left / right, Move this window to, Help', async () => {
    show(grouped('ask'));
    openMenu();
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent?.trim());
    const at = (t: string) => items.indexOf(t);
    expect(at('Join with')).toBeGreaterThan(at('Waiting On You'));
    expect([at('Split off this tab'), at('Move tab left'), at('Move tab right'), at('Help for this window')].every((i, k, a) => i > at('Join with') && (k === 0 || i > a[k - 1]))).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Notepad' }));
    expect(membersOf(spot('g')).map((m) => m.view)).toEqual(['waitingonyou', 'notepad', 'terminal']);
  });

  it('the ▾ menu has Dock beside, Swap with and Float (the keyboard way to do what dragging does)', async () => {
    show(grouped('ask'));
    openMenu();
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent?.trim());
    expect(items.indexOf('Dock beside')).toBeGreaterThan(items.indexOf('Join with'));
    expect(items.indexOf('Swap with')).toBeGreaterThan(items.indexOf('Dock beside'));
    expect(items.indexOf('Float')).toBeGreaterThan(items.indexOf('Swap with'));
    expect(items.indexOf('Float')).toBeLessThan(items.indexOf('Split off this tab'));
    // Swap the group with the Changes window.
    const before = spotsOf(layout()).map((w) => w.id);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Swap with' }));
    fireEvent.click((await screen.findAllByRole('menuitem', { name: 'Changes' })).at(-1)!);
    expect(layout().cols[1].windows[0].id).toBe('g');
    expect(spotsOf(layout()).map((w) => w.id).sort()).toEqual(before.slice().sort());
  });

  it('Dock beside puts the whole group in a column of its own beside the chosen window; Float lifts it over the grid', async () => {
    show(grouped('ask'));
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Dock beside' }));
    fireEvent.click((await screen.findAllByRole('menuitem', { name: 'Changes' })).at(-1)!);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Right of it' }));
    const cols = layout().cols;
    expect(cols.map((c) => c.windows.map((w) => w.id))).toEqual([['conv'], ['chg'], ['g']]);
    expect(membersOf(cols[2].windows[0]).map((m) => m.id)).toEqual(['g', 'ask', 'term']); // every tab came along
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Float' }));
    expect((layout().floats ?? []).map((f) => f.id)).toEqual(['g']);
    openMenu();
    expect((await screen.findByRole('menuitem', { name: 'Float' })).getAttribute('aria-disabled')).toBe('true');
  });

  it('Dock beside and Swap with tell two windows of one kind apart', async () => {
    show({ cols: [{ id: 'c1', size: 100, windows: [W('t1', 'notepad'), W('t2', 'notepad'), W('chg', 'changes')] }] });
    const menuOf = (id: string) => fireEvent.click(document.querySelector(`[data-win-id="${id}"] button[aria-haspopup="menu"]`) as HTMLElement);
    menuOf('t1');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Swap with' }));
    const names = (await screen.findAllByRole('menuitem')).map((i) => i.textContent?.trim());
    expect(names).toContain('Notepad 2');
    expect(names).not.toContain('Notepad 1'); // the window itself is not offered
  });

  it('each new Float is offset from the last', async () => {
    show({ cols: [{ id: 'c1', size: 100, windows: [W('t1', 'notepad'), W('t2', 'notepad'), W('chg', 'changes')] }] });
    const menuOf = (id: string) => fireEvent.click(document.querySelector(`[data-win-id="${id}"] button[aria-haspopup="menu"]`) as HTMLElement);
    menuOf('t1');
    fireEvent.click(await screen.findByTestId('float-this-window'));
    menuOf('t2');
    fireEvent.click(await screen.findByTestId('float-this-window'));
    const [a, b] = layout().floats ?? [];
    expect(a && b && (a.x !== b.x || a.y !== b.y)).toBe(true);
  });

  it('Move tab left / right move the front tab, disabled at the ends; Split off floats it', async () => {
    show(grouped('ask'));
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move tab right' }));
    expect(membersOf(spot('g')).map((m) => m.id)).toEqual(['g', 'term', 'ask']);
    openMenu();
    expect((await screen.findByRole('menuitem', { name: 'Move tab right' })).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move tab left' }));
    expect(membersOf(spot('g')).map((m) => m.id)).toEqual(['g', 'ask', 'term']);
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Split off this tab' }));
    expect(membersOf(spot('g')).map((m) => m.id)).toEqual(['g', 'term']);
    expect(layout().floats?.map((f) => f.id)).toEqual(['ask']);
    expect(layout().floats![0]).not.toHaveProperty('tabs');
  });

  it('Join with ▸ puts this whole spot into another one as tabs (the keyboard and tablet way to group)', async () => {
    show(grouped());
    const conv = document.querySelector('[data-spot="conv"]') as HTMLElement;
    fireEvent.click(within(conv).getByRole('button', { name: 'Choose what this window shows' }));
    // A plain window has Join with but no tab items.
    expect(screen.queryByRole('menuitem', { name: 'Split off this tab' })).toBeNull();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Join with' }));
    const target = await screen.findByRole('menuitem', { name: 'Waiting On You (3 windows)' });
    expect(screen.getAllByRole('menuitem', { name: 'Changes' })).toHaveLength(2); // a kind to switch to, and a spot to join
    fireEvent.click(target);
    expect(spotsOf(layout()).map((w) => w.id)).toEqual(['g', 'chg']);
    expect(membersOf(spot('g')).map((m) => m.id)).toEqual(['g', 'ask', 'term', 'conv']);
    expect(frontOf(spot('g')).id).toBe('conv');
  });

  it('Join with ▸ lists the other spots A to Z by the name each shows', async () => {
    show(grouped());
    const conv = document.querySelector('[data-spot="conv"]') as HTMLElement;
    fireEvent.click(within(conv).getByRole('button', { name: 'Choose what this window shows' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Join with' }));
    const sub = (await screen.findByRole('menuitem', { name: 'Waiting On You (3 windows)' })).closest('[role="menu"]') as HTMLElement;
    expect(within(sub).getAllByRole('menuitem').map((i) => i.textContent?.trim())).toEqual(['Changes', 'Waiting On You (3 windows)']);
  });

  it('the window menu scrolls instead of running off a short screen (held to the room beside its button, in the zoomed page\'s pixels)', async () => {
    show(grouped());
    const conv = document.querySelector('[data-spot="conv"]') as HTMLElement;
    // jsdom lays nothing out: the button is at the top of the page, so the room is below it, and the text size zooms the page 1.25.
    document.documentElement.style.setProperty('zoom', '1.25');
    try {
      fireEvent.click(within(conv).getByRole('button', { name: 'Choose what this window shows' }));
      const menu = await screen.findByTestId('window-menu');
      expect(menu.style.overflowY).toBe('auto');
      expect(menu.style.maxHeight).toBe(`${Math.floor((window.innerHeight - 8) / 1.25)}px`);
    } finally { document.documentElement.style.removeProperty('zoom'); }
  });

  it('moving a tab to the first place (a new first window, so a new spot id) builds no window again, and moves no body', async () => {
    show(grouped('ask'));
    fireEvent.click(tab('Terminal'));
    const before = [...member('ask')!.parentElement!.children];
    expect(seen.mounts).toEqual({ conv: 1, ask: 1, term: 1, chg: 1 });
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move tab left' }));
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move tab left' }));
    expect(membersOf(spot('g')).map((m) => m.id)).toEqual(['term', 'g', 'ask']);
    expect(spotsOf(layout()).map((w) => w.id)).toEqual(['conv', 'term', 'chg']);
    expect(seen.mounts).toEqual({ conv: 1, ask: 1, term: 1, chg: 1 });
    // The bodies stay where they were in the page (an iframe moved in the page would load again).
    expect([...member('ask')!.parentElement!.children]).toEqual(before);
    expect(member('term')!.style.display).toBe('');
  });

  it("a hidden Terminal tab coming to the front doesn't take the session's size: never mounted while hidden, and a tab click isn't use", () => {
    show(grouped());
    expect(member('term')).toBeNull(); // hidden and never shown: no terminal attached at all
    fireEvent.pointerDown(tab('Terminal'), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(window, { pointerId: 1 }); // a tap: no drag
    fireEvent.click(tab('Terminal'));
    fireEvent.keyDown(tab('Terminal'), { key: 'Enter' });
    expect(member('term')).not.toBeNull();
    expect(member('term')!.style.display).toBe('');
    // The tab sits in the header, outside the terminal's own body.
    expect(member('term')!.contains(tab('Terminal'))).toBe(false);
    expect(seen.uses).toBe(0);
    // Back behind another tab it stays mounted, hidden with display: none (its fit is then null: no refit sent).
    fireEvent.click(tab('Ask AI'));
    expect(member('term')!.style.display).toBe('none');
    expect(seen.uses).toBe(0);
    fireEvent.click(tab('Terminal'));
    expect(seen.mounts.term).toBe(1);
    expect(seen.uses).toBe(0);
    // Real use in the terminal itself still counts.
    fireEvent.pointerDown(screen.getByTestId('body-terminal'));
    expect(seen.uses).toBe(1);
  });

  it('setActiveWin on a hidden tab (Send to, open a file) brings it to the front here', () => {
    show(grouped());
    act(() => useWorkbook.getState().setActiveWin('S1', 'ask'));
    expect(tab('Ask AI').getAttribute('aria-selected')).toBe('true');
    expect(member('ask')!.style.display).toBe('');
  });
});

describe.skipIf(!reactDevBuild)('dragging onto a header', () => {
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  it('a plain window dropped on a group\'s header joins it as a tab at the pointer, with "Add as a tab" and an insertion bar', () => {
    show(grouped());
    const doc = document as unknown as { elementsFromPoint?: (x: number, y: number) => Element[] };
    const had = doc.elementsFromPoint;
    try {
      vi.spyOn(screen.getByTestId('sheet-grid'), 'getBoundingClientRect').mockReturnValue(box(0, 0, 1000, 600));
      vi.spyOn(strip(), 'getBoundingClientRect').mockReturnValue(box(0, 300, 600, 30));
      const tabs = within(strip()).getAllByRole('tab');
      tabs.forEach((t, i) => vi.spyOn(t, 'getBoundingClientRect').mockReturnValue(box(i * 100, 300, 100, 30)));
      // The pointer over the group's second tab's right half: insertion point 2 (between Ask AI and Terminal).
      doc.elementsFromPoint = () => [tabs[1], strip()];
      const head = document.querySelector('[data-tab-drop="chg"]') as HTMLElement;
      fireEvent.pointerDown(head, { button: 0, clientX: 800, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 170, clientY: 310, pointerId: 1 });
      expect(screen.getByTestId('dock-zone').textContent).toBe('Add as a tab');
      expect(screen.getByTestId('tab-insert').style.left).toBe('199px');
      fireEvent.pointerUp(window, { clientX: 170, clientY: 310, pointerId: 1 });
      expect(membersOf(spot('g')).map((m) => m.id)).toEqual(['g', 'ask', 'chg', 'term']);
      expect(frontOf(spot('g')).id).toBe('chg');
      expect(layout().cols).toHaveLength(1); // its column emptied
    } finally {
      if (had) doc.elementsFromPoint = had; else delete doc.elementsFromPoint;
    }
  });

  it("a floating window dropped on the left half of a plain window's header joins it in front, and builds none of the others again", () => {
    show({ ...grouped(), floats: [{ ...W('note', 'notepad', 33), x: 0.3, y: 0.2, w: 0.3, h: 0.4 }] });
    const doc = document as unknown as { elementsFromPoint?: (x: number, y: number) => Element[] };
    const had = doc.elementsFromPoint;
    try {
      vi.spyOn(screen.getByTestId('sheet-grid'), 'getBoundingClientRect').mockReturnValue(box(0, 0, 1000, 600));
      const head = document.querySelector('[data-tab-drop="chg"]') as HTMLElement;
      vi.spyOn(head, 'getBoundingClientRect').mockReturnValue(box(600, 0, 400, 30));
      doc.elementsFromPoint = () => [head];
      expect(seen.mounts).toEqual({ conv: 1, g: 1, chg: 1, note: 1 });
      fireEvent.pointerDown(document.querySelector('[data-tab-drop="note"]') as HTMLElement, { button: 0, clientX: 400, clientY: 130, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 650, clientY: 10, pointerId: 1 });
      expect(screen.getByTestId('dock-zone').textContent).toBe('Add as a tab');
      fireEvent.pointerUp(window, { clientX: 650, clientY: 10, pointerId: 1 });
      expect(membersOf(spot('chg')).map((m) => m.id)).toEqual(['note', 'chg']);
      expect(frontOf(spot('chg')).id).toBe('note');
      expect(layout().floats ?? []).toEqual([]);
      // Only the window that moved is built again (in its new place); the window it joined keeps its body.
      expect(seen.mounts).toEqual({ conv: 1, g: 1, chg: 1, note: 2 });
    } finally {
      if (had) doc.elementsFromPoint = had; else delete doc.elementsFromPoint;
    }
  });

  it("a whole floating group of more windows dropped on a plain docked window's header keeps that window's place: no other window is built again", () => {
    show({ ...grouped(), floats: [{ ...W('n1', 'notepad', 33), tabs: [{ id: 'n2', view: 'timeline', scale: 1 }, { id: 'n3', view: 'ideas', scale: 1 }], x: 0.3, y: 0.2, w: 0.3, h: 0.4 }] });
    const doc = document as unknown as { elementsFromPoint?: (x: number, y: number) => Element[] };
    const had = doc.elementsFromPoint;
    try {
      vi.spyOn(screen.getByTestId('sheet-grid'), 'getBoundingClientRect').mockReturnValue(box(0, 0, 1000, 600));
      const head = document.querySelector('[data-tab-drop="chg"]') as HTMLElement;
      vi.spyOn(head, 'getBoundingClientRect').mockReturnValue(box(600, 0, 400, 30));
      doc.elementsFromPoint = () => [head];
      expect(seen.mounts).toEqual({ conv: 1, g: 1, chg: 1, n1: 1 });
      // The float's strip itself (not one of its tabs): the whole group moves.
      fireEvent.pointerDown(document.querySelector('[data-tab-drop="n1"]') as HTMLElement, { button: 0, clientX: 400, clientY: 130, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 900, clientY: 10, pointerId: 1 });
      fireEvent.pointerUp(window, { clientX: 900, clientY: 10, pointerId: 1 });
      expect(membersOf(spot('chg')).map((m) => m.id)).toEqual(['chg', 'n1', 'n2', 'n3']);
      expect(layout().floats ?? []).toEqual([]);
      // The docked windows keep their bodies: the column took the docked window's key, not the bigger float's.
      expect(seen.mounts.conv).toBe(1);
      expect(seen.mounts.g).toBe(1);
      expect(seen.mounts.chg).toBe(1);
    } finally {
      if (had) doc.elementsFromPoint = had; else delete doc.elementsFromPoint;
    }
  });
});
