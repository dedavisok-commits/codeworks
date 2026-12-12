import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Layout, ViewKind, Win } from './workbook';
import { moveWin, removeWin, removeSpot, addFloating, addFloatingAt, addGroup, sideAt, floatsOf, swapWins, winsOf, spotsOf, spotOf, hasView, gridLayout, joinTab, splitTab, reorderTab, setFront, mapWin, membersOf, frontOf, isGroup, withMembers } from './docking';

const W = (id: string, size = 50) => ({ id, view: 'files' as const, size, scale: 1 });
const base = (): Layout => ({ cols: [{ id: 'c1', size: 50, windows: [W('a'), W('b')] }, { id: 'c2', size: 50, windows: [W('c', 100)] }] });
const ids = (l: Layout) => l.cols.map((c) => c.windows.map((w) => w.id).join(''));
const sum = (xs: Array<{ size: number }>) => Math.round(xs.reduce((a, x) => a + x.size, 0));
let made = 0;
const mkv = (view: ViewKind): Win => ({ id: `v${made++}`, view, size: 0, scale: 1 });
const views = (l: Layout) => l.cols.flatMap((c) => c.windows.map((w) => w.view));

describe('docking', () => {
  it('docks below / above a window in its column, splitting its height', () => {
    const l = moveWin(base(), 'c', { winId: 'a', side: 'bottom' });
    expect(ids(l)).toEqual(['acb']); // c2 emptied and removed
    expect(sum(l.cols[0].windows)).toBe(100);
    expect(sum(l.cols)).toBe(100);
    expect(ids(moveWin(base(), 'c', { winId: 'b', side: 'top' }))).toEqual(['acb']);
  });
  it('docks left / right of a window as a new column', () => {
    const l = moveWin(base(), 'a', { winId: 'c', side: 'left' });
    expect(ids(l)).toEqual(['b', 'a', 'c']);
    expect(sum(l.cols)).toBe(100);
  });
  it('adds a column at either edge', () => {
    expect(ids(moveWin(base(), 'b', { edge: 'left' }))).toEqual(['b', 'a', 'c']);
    expect(ids(moveWin(base(), 'b', { edge: 'right' }))).toEqual(['a', 'c', 'b']);
  });
  it('centre swaps two windows, keeping each slot size', () => {
    const l = moveWin(base(), 'a', { winId: 'c', side: 'center' });
    expect(ids(l)).toEqual(['cb', 'a']);
    expect(l.cols[1].windows[0].size).toBe(100);
  });
  it('floats a docked window and docks a floating one', () => {
    let l = moveWin(base(), 'b', { float: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 } });
    expect(ids(l)).toEqual(['a', 'c']);
    expect(floatsOf(l).map((f) => f.id)).toEqual(['b']);
    l = moveWin(l, 'b', { winId: 'c', side: 'bottom' });
    expect(ids(l)).toEqual(['a', 'cb']);
    expect(floatsOf(l)).toEqual([]);
  });
  it('new windows start floating; floats stay on the grid', () => {
    const l = addFloating(base(), W('n'));
    expect(floatsOf(l)[0]).toMatchObject({ id: 'n' });
    const f = floatsOf(moveWin(l, 'n', { float: { x: 0.95, y: -1, w: 0.4, h: 0.4 } }))[0];
    expect(f.x + f.w).toBeLessThanOrEqual(1);
    expect(f.y).toBe(0);
  });
  it('swapping a floating and a docked window trades places', () => {
    const l = swapWins(addFloating(base(), W('n')), 'n', 'c');
    expect(ids(l)).toEqual(['ab', 'n']);
    expect(floatsOf(l).map((f) => f.id)).toEqual(['c']);
  });
  it('removing the last window of a column removes the column', () => {
    expect(ids(removeWin(base(), 'c').layout)).toEqual(['ab']);
  });
  it('picks the nearest edge, or the middle for a swap', () => {
    const r = { left: 0, top: 0, width: 100, height: 100 };
    expect(sideAt(r, 5, 50)).toBe('left');
    expect(sideAt(r, 95, 50)).toBe('right');
    expect(sideAt(r, 50, 8)).toBe('top');
    expect(sideAt(r, 50, 92)).toBe('bottom');
    expect(sideAt(r, 50, 50)).toBe('center');
  });
});

describe('gridLayout', () => {
  let k = 0;
  const mk = (view: 'files') => ({ id: `n${k++}`, view, size: 0, scale: 1 });
  it('fills a bigger grid with the existing windows first, then useful views', async () => {
    const { gridLayout } = await import('./docking');
    const l = gridLayout(base(), 3, 2, mk as never);
    expect(l.cols).toHaveLength(3);
    expect(l.cols.every((c) => c.windows.length === 2)).toBe(true);
    expect(l.cols[0].windows.map((w) => w.id)).toEqual(['a', 'b']);
    expect(l.cols[1].windows[0].id).toBe('c');
    expect(new Set(l.cols.flatMap((c) => c.windows.map((w) => w.view))).size).toBeGreaterThan(1);
    expect(sum(l.cols)).toBe(100);
  });
  it('a smaller grid floats the windows that no longer fit', async () => {
    const { gridLayout } = await import('./docking');
    const l = gridLayout(base(), 1, 1, mk as never);
    expect(ids(l)).toEqual(['a']);
    expect(floatsOf(l).map((f) => f.id)).toEqual(['b', 'c']);
  });

  it('a 4×4 on an empty worksheet gets 16 different views', () => {
    const v = views(gridLayout({ cols: [] }, 4, 4, mkv));
    expect(v).toHaveLength(16);
    expect(new Set(v).size).toBe(16);
    expect(v).not.toContain('ideas');
  });
  it('a bigger one gets Future ideas too, after the other useful views; Files pads the rest', () => {
    const v = views(gridLayout({ cols: [] }, 5, 4, mkv));
    expect(v.slice(16)).toEqual(['ideas', 'files', 'files', 'files']);
    expect(new Set(v).size).toBe(17);
  });
  it('leaves out the views this session shows on its other screens; Files pads what is left', () => {
    expect(views(gridLayout({ cols: [] }, 2, 2, mkv, ['conversation', 'terminal']))).toEqual(['changes', 'activity', 'status', 'todo']);
    // Windows already here stay, even when another screen shows the same view.
    expect(views(gridLayout(base(), 2, 2, mkv, new Set<ViewKind>(['files', 'conversation'])))).toEqual(['files', 'files', 'files', 'terminal']);
    const everything = views(gridLayout({ cols: [] }, 5, 4, mkv));
    expect(views(gridLayout({ cols: [] }, 2, 1, mkv, everything))).toEqual(['files', 'files']);
  });
});

describe('windows across screens', () => {
  afterEach(() => vi.restoreAllMocks());

  it('column ids fit the Browser tab key and differ between windows started in the same millisecond', async () => {
    // Two CodeWorks windows each count from 0; a window moved between them keeps its id.
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    vi.resetModules();
    const one = await import('./docking');
    vi.resetModules();
    const two = await import('./docking');
    const colIds = (m: typeof one) => [...m.gridLayout({ cols: [] }, 4, 1, mkv).cols.map((c) => c.id), ...m.moveWin(base(), 'b', { edge: 'left' }).cols.map((c) => c.id)];
    const all = [...colIds(one), ...colIds(two)].filter((id) => !['c1', 'c2'].includes(id));
    expect(all).toHaveLength(10);
    for (const id of all) expect(id).toMatch(/^c[\w-]{1,63}$/);
    expect(new Set(all).size).toBe(all.length);
  });

  it('winsOf lists docked windows, then floating ones; hasView looks at both', () => {
    const l = addFloating(base(), { id: 'f', view: 'notepad', size: 33, scale: 1 });
    expect(winsOf(l).map((w) => w.id)).toEqual(['a', 'b', 'c', 'f']);
    expect(hasView(l, 'files')).toBe(true);
    expect(hasView(l, 'notepad')).toBe(true);
    expect(hasView(l, 'conversation')).toBe(false);
    expect(winsOf({ cols: [] })).toEqual([]);
  });

  it('addFloatingAt keeps a moved window and its rect, kept on the grid; without a rect it goes where new windows go', () => {
    const w: Win = { id: 'm', view: 'activity', size: 50, scale: 1.3 };
    const l = addFloatingAt(base(), w, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
    expect(floatsOf(l)).toEqual([{ ...w, x: 0.1, y: 0.2, w: 0.3, h: 0.4 }]);
    expect(ids(l)).toEqual(ids(base()));
    expect(floatsOf(addFloatingAt(base(), w, { x: 0.9, y: -0.5, w: 0.5, h: 2 }))[0]).toMatchObject({ x: 0.5, y: 0, w: 0.5, h: 1 });
    expect(floatsOf(addFloatingAt(base(), w, { x: 0, y: 0, w: 0.01, h: 0.01 }))[0]).toMatchObject({ w: 0.03, h: 0.05 }); // the floor only guards bad data (win11-windows: the real minimum is 260 x 160 px)
    const cascade = floatsOf(addFloating(base(), w));
    expect(floatsOf(addFloatingAt(base(), w))).toEqual(cascade);
    expect(floatsOf(addFloatingAt(base(), w, null))).toEqual(cascade);
    expect(floatsOf(addFloatingAt(base(), w, { x: Number.NaN, y: 0, w: 0.3, h: 0.3 }))).toEqual(cascade);
    // An existing float stays; the new one goes on top.
    expect(floatsOf(addFloatingAt(l, { ...w, id: 'm2' }, { x: 0.5, y: 0.5, w: 0.3, h: 0.3 })).map((f) => f.id)).toEqual(['m', 'm2']);
  });
});

describe('window groups', () => {
  // A spot holding several windows as tabs: its first window (the host) gives the spot its
  // id; the others are in `tabs`; `front` names the one shown when it isn't the host.
  const T = (id: string, view: ViewKind = 'files') => ({ id, view, scale: 1 });
  const G = (id: string, size: number, tabs: Array<ReturnType<typeof T>>, front?: string): Win => ({ id, view: 'waitingonyou', size, scale: 1, tabs, ...(front ? { front } : {}) });
  /** Column 1: a group g (g, t1, t2, t2 in front) over a; column 2: c. */
  const grouped = (): Layout => ({ cols: [
    { id: 'c1', size: 50, windows: [G('g', 60, [T('t1', 'askclaude'), T('t2', 'errors')], 't2'), W('a', 40)] },
    { id: 'c2', size: 50, windows: [W('c', 100)] },
  ] });
  const tabIds = (w: Win | undefined) => (w ? membersOf(w).map((m) => m.id) : []);
  const spot = (l: Layout, id: string) => spotOf(l, id)?.spot;
  /** Every window id in a layout, to check none is lost or doubled. */
  const allIds = (l: Layout) => winsOf(l).map((w) => w.id).sort();
  /** No spot anywhere has an empty tabs list or a front naming its host. */
  const tidy = (l: Layout) => spotsOf(l).every((w) => (!('tabs' in w) || (w.tabs!.length > 0)) && (!('front' in w) || (w.front !== w.id && w.tabs!.some((t) => t.id === w.front))));

  it('membersOf, frontOf, isGroup, withMembers', () => {
    const g = grouped().cols[0].windows[0];
    expect(isGroup(g)).toBe(true);
    expect(isGroup(W('a'))).toBe(false);
    expect(isGroup({ ...W('a'), tabs: [] })).toBe(false);
    expect(tabIds(g)).toEqual(['g', 't1', 't2']);
    expect(frontOf(g).id).toBe('t2');
    expect(frontOf({ ...g, front: 'nope' }).id).toBe('g');
    expect(membersOf(W('a'))).toEqual([{ id: 'a', view: 'files', scale: 1 }]);
    // One window left: no tabs or front keys at all, so it saves byte for byte as a plain window.
    expect(withMembers(g, [T('t1', 'askclaude')])).toEqual({ id: 't1', view: 'askclaude', size: 60, scale: 1 });
    // A front naming the host is dropped.
    expect(withMembers(g, membersOf(g), 'g')).not.toHaveProperty('front');
    expect(withMembers(g, membersOf(g), 't1').front).toBe('t1');
  });

  it('winsOf and hasView see every window of a group; spotsOf one entry per spot', () => {
    const l = grouped();
    expect(winsOf(l).map((w) => w.id)).toEqual(['g', 't1', 't2', 'a', 'c']);
    expect(winsOf(l).find((w) => w.id === 't1')).toEqual({ id: 't1', view: 'askclaude', scale: 1, size: 60 });
    expect(hasView(l, 'errors')).toBe(true);
    expect(hasView(l, 'askclaude')).toBe(true);
    expect(spotsOf(l).map((w) => w.id)).toEqual(['g', 'a', 'c']);
  });

  it('join: a plain window onto a plain one makes a group of two, in front, the target keeping its place and size', () => {
    const l = joinTab(base(), 'c', 'a', 1);
    expect(ids(l)).toEqual(['ab']); // column 2 emptied
    const a = spot(l, 'a')!;
    expect(tabIds(a)).toEqual(['a', 'c']);
    expect(a.front).toBe('c');
    expect(a.size).toBe(50);
    expect(tidy(l)).toBe(true);
    // At index 0 the window comes first and becomes the host: the spot takes its id, in the same place.
    const l0 = joinTab(base(), 'c', 'a', 0);
    expect(ids(l0)).toEqual(['cb']);
    expect(tabIds(spot(l0, 'c'))).toEqual(['c', 'a']);
    expect(spot(l0, 'c')).not.toHaveProperty('front');
  });

  it('join: a window onto a group at an index; a whole group onto a group; moveWin with side tab does the same', () => {
    let l = joinTab(grouped(), 'c', 'g', 1);
    expect(tabIds(spot(l, 'g'))).toEqual(['g', 'c', 't1', 't2']);
    expect(spot(l, 'g')!.front).toBe('c');
    expect(moveWin(grouped(), 'c', { winId: 'g', side: 'tab', index: 1 })).toEqual(l);
    // Default index: the end.
    expect(tabIds(spot(joinTab(grouped(), 'a', 'g'), 'g'))).toEqual(['g', 't1', 't2', 'a']);
    // A whole group onto another spot: every tab goes, in order, the first in front.
    l = joinTab(grouped(), 't1', 'c', 1, { whole: true });
    expect(spotsOf(l).map((w) => w.id)).toEqual(['a', 'c']);
    expect(tabIds(spot(l, 'c'))).toEqual(['c', 'g', 't1', 't2']);
    expect(spot(l, 'c')!.front).toBe('g');
    expect(allIds(l)).toEqual(allIds(grouped()));
    expect(tidy(l)).toBe(true);
    // Onto itself, or onto a spot that isn't there: unchanged.
    expect(joinTab(grouped(), 'g', 'g', 0, { whole: true })).toEqual(grouped());
    expect(joinTab(grouped(), 'a', 'a', 1)).toEqual(grouped());
    expect(joinTab(grouped(), 'a', 'gone', 1)).toEqual(grouped());
  });

  it('a tab dropped on its own strip moves there (reorder), and comes to the front', () => {
    const l = joinTab(grouped(), 't2', 'g', 0);
    expect(tabIds(spot(l, 't2'))).toEqual(['t2', 'g', 't1']);
    expect(spot(l, 't2')).not.toHaveProperty('front');
    expect(tabIds(spot(reorderTab(grouped(), 'g', 3), 't1'))).toEqual(['t1', 't2', 'g']);
    expect(spot(reorderTab(grouped(), 'g', 3), 't1')!.front).toBe('g');
    // Its own place: only brought to the front.
    expect(tabIds(spot(reorderTab(grouped(), 't1', 1), 'g'))).toEqual(['g', 't1', 't2']);
    expect(spot(reorderTab(grouped(), 't1', 2), 'g')!.front).toBe('t1');
    expect(reorderTab(base(), 'a', 1)).toEqual(base()); // a plain window has no tabs to move
  });

  it('split: a tab floats off as a plain window; the group keeps the rest', () => {
    const l = splitTab(grouped(), 't1');
    expect(tabIds(spot(l, 'g'))).toEqual(['g', 't2']);
    expect(floatsOf(l).map((f) => f.id)).toEqual(['t1']);
    expect(floatsOf(l)[0]).not.toHaveProperty('tabs');
    expect(floatsOf(l)[0].view).toBe('askclaude');
    expect(splitTab(base(), 'a')).toEqual(base());
  });

  it('a tab dragged out to an edge or another window docks there alone; beside its own group too', () => {
    let l = moveWin(grouped(), 't1', { winId: 'c', side: 'bottom' });
    expect(tabIds(spot(l, 'g'))).toEqual(['g', 't2']);
    expect(l.cols[1].windows.map((w) => w.id)).toEqual(['c', 't1']);
    // The host tab dragged out beside its own group: the spot's id becomes the next window's, and it still docks by it.
    l = moveWin(grouped(), 'g', { winId: 'g', side: 'top' });
    expect(l.cols[0].windows.map((w) => w.id)).toEqual(['g', 't1', 'a']);
    expect(spot(l, 't1')!.front).toBe('t2');
    expect(allIds(l)).toEqual(allIds(grouped()));
    // The whole group moves with `whole`.
    l = moveWin(grouped(), 'g', { edge: 'right' }, { whole: true });
    expect(ids(l)).toEqual(['a', 'c', 'g']);
    expect(tabIds(spot(l, 'g'))).toEqual(['g', 't1', 't2']);
    // Floating, whole or one tab.
    expect(tabIds(floatsOf(moveWin(grouped(), 'g', { float: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } }, { whole: true }))[0])).toEqual(['g', 't1', 't2']);
    expect(tabIds(floatsOf(moveWin(grouped(), 't2', { float: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } }))[0])).toEqual(['t2']);
    // Onto its own spot whole, or its own middle: unchanged.
    expect(moveWin(grouped(), 'g', { winId: 'g', side: 'left' }, { whole: true })).toEqual(grouped());
    expect(moveWin(grouped(), 't1', { winId: 'g', side: 'center' })).toEqual(grouped());
  });

  it('close a tab; close the host tab (the next becomes host, same place and size); removeSpot takes the whole group', () => {
    let r = removeWin(grouped(), 't1');
    expect(r.win).toEqual({ id: 't1', view: 'askclaude', scale: 1, size: 60 });
    expect(r.float).toBeNull();
    expect(tabIds(spot(r.layout, 'g'))).toEqual(['g', 't2']);
    expect(spot(r.layout, 'g')!.front).toBe('t2');
    // The shown tab closed: its neighbour comes to the front.
    r = removeWin(grouped(), 't2');
    expect(spot(r.layout, 'g')).toEqual({ id: 'g', view: 'waitingonyou', size: 60, scale: 1, tabs: [T('t1', 'askclaude')], front: 't1' });
    // The host: the next window is the host, in the group's place at its size; the shown tab stays shown.
    r = removeWin(grouped(), 'g');
    expect(r.win).toEqual({ id: 'g', view: 'waitingonyou', scale: 1, size: 60 });
    expect(r.layout.cols[0].windows.map((w) => w.id)).toEqual(['t1', 'a']);
    expect(r.layout.cols[0].windows[0]).toEqual({ id: 't1', view: 'askclaude', size: 60, scale: 1, tabs: [T('t2', 'errors')], front: 't2' });
    // The host shown and closed: the new host is shown (no front key).
    r = removeWin({ cols: [{ id: 'c', size: 100, windows: [G('g', 100, [T('t1')])] }] }, 'g');
    expect(r.layout.cols[0].windows[0]).toEqual({ id: 't1', view: 'files', size: 100, scale: 1 });
    // Down to one: a plain window, no tabs or front keys.
    const two = removeWin(removeWin(grouped(), 't1').layout, 't2').layout;
    expect(two.cols[0].windows[0]).toEqual({ id: 'g', view: 'waitingonyou', size: 60, scale: 1 });
    // removeSpot: every tab goes, and the column re-spreads.
    const all = removeSpot(grouped(), 't1');
    expect(all.win && tabIds(all.win)).toEqual(['g', 't1', 't2']);
    expect(all.layout.cols[0].windows.map((w) => [w.id, w.size])).toEqual([['a', 100]]);
  });

  it('a tab of a floating group: removeWin leaves the float where it is and gives no float rect', () => {
    const l = addFloatingAt({ cols: [] }, G('g', 33, [T('t1')]), { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
    const r = removeWin(l, 't1');
    expect(r.float).toBeNull();
    expect(floatsOf(r.layout)).toEqual([{ id: 'g', view: 'waitingonyou', size: 33, scale: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.4 }]);
    // A plain float still gives its rect (Move to puts it back there).
    expect(removeWin(r.layout, 'g').float).toMatchObject({ x: 0.1, y: 0.2 });
  });

  it('swap with groups: whole spots trade places; a tab dropped in the middle of another spot trades places with it', () => {
    let l = swapWins(grouped(), 't1', 'c');
    expect(l.cols.map((c) => c.windows.map((w) => w.id))).toEqual([['c', 'a'], ['g']]);
    expect(tabIds(l.cols[1].windows[0])).toEqual(['g', 't1', 't2']);
    expect(l.cols[1].windows[0].size).toBe(100);
    expect(moveWin(grouped(), 'g', { winId: 'c', side: 'center' }, { whole: true })).toEqual(l);
    // One tab in the middle of c: the tab takes c's place alone, and c goes into the group where the tab was.
    l = moveWin(grouped(), 't1', { winId: 'c', side: 'center' });
    expect(l.cols[1].windows).toEqual([{ id: 't1', view: 'askclaude', scale: 1, size: 100 }]);
    expect(tabIds(spot(l, 'g'))).toEqual(['g', 'c', 't2']);
    expect(spot(l, 'g')!.front).toBe('c');
    expect(allIds(l)).toEqual(allIds(grouped()));
  });

  it('mapWin on a tab changes only that window (kind and text size)', () => {
    const l = mapWin(grouped(), 't1', (w) => ({ ...w, view: 'notepad', scale: 1.3, size: 5 }));
    expect(spot(l, 'g')!.tabs![0]).toEqual({ id: 't1', view: 'notepad', scale: 1.3 });
    expect(spot(l, 'g')!.size).toBe(60);
    const h = mapWin(grouped(), 'g', (w) => ({ ...w, scale: 2 }));
    expect(spot(h, 'g')).toMatchObject({ id: 'g', scale: 2, front: 't2' });
    expect(spot(h, 'g')!.tabs).toEqual(grouped().cols[0].windows[0].tabs);
  });

  it('setFront', () => {
    expect(spot(setFront(grouped(), 'g'), 'g')).not.toHaveProperty('front');
    expect(spot(setFront(grouped(), 't1'), 'g')!.front).toBe('t1');
    expect(setFront(grouped(), 't2')).toEqual(grouped());
    expect(setFront(base(), 'a')).toEqual(base());
  });

  it('addGroup floats one new spot with those kinds as tabs, fresh unique ids, the front asked for', () => {
    const { layout, frontId } = addGroup(base(), ['waitingonyou', 'askclaude', 'errors'], 'askclaude');
    const f = floatsOf(layout)[0];
    expect(membersOf(f).map((m) => m.view)).toEqual(['waitingonyou', 'askclaude', 'errors']);
    expect(frontOf(f).id).toBe(frontId);
    expect(frontOf(f).view).toBe('askclaude');
    expect(new Set(tabIds(f)).size).toBe(3);
    for (const id of tabIds(f)) expect(id).toMatch(/^w[\w-]{1,63}$/);
    expect(addGroup(base(), []).layout).toEqual(base());
  });

  it('gridLayout keeps a group as one cell with its tabs, and counts its kinds as shown', () => {
    const l = gridLayout(grouped(), 2, 2, mkv);
    expect(tabIds(l.cols[0].windows[0])).toEqual(['g', 't1', 't2']);
    const v = winsOf(l).map((w) => w.view);
    expect(v.filter((k) => k === 'errors')).toHaveLength(1);
    expect(spotsOf(l)).toHaveLength(4);
  });

  it('a plain window never gains tabs or front keys from moving, docking, swapping or a grid', () => {
    let l = base();
    l = moveWin(l, 'a', { winId: 'c', side: 'left' });
    l = swapWins(l, 'b', 'c');
    l = moveWin(l, 'c', { float: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } });
    l = gridLayout(l, 2, 2, mkv);
    l = mapWin(l, 'a', (w) => ({ ...w, scale: 1.2 }));
    for (const w of spotsOf(l)) { expect(w).not.toHaveProperty('tabs'); expect(w).not.toHaveProperty('front'); }
    // A group split back to single windows is plain again.
    const back = splitTab(splitTab(grouped(), 't1'), 't2');
    for (const w of spotsOf(back)) { expect(w).not.toHaveProperty('tabs'); expect(w).not.toHaveProperty('front'); }
  });
});
