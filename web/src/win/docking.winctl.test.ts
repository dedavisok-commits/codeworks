import { describe, it, expect } from 'vitest';
import type { Layout, Win } from './workbook';
import {
  addFloatingAt, clearDockedMax, fixFloat, floatsOf, gridLayout, moveWin, plainWin, removeWin, reorderTab, resizeRect, setMax, setMin, snapAt, snapFloat, snapRect, splitTab,
  swapWins, unsnapRect, dockWin, plainSpot, HANDLE_EDGES, type Float,
} from './docking';
import { bringToFront, chipOrder, floatZ, followSpots, spotRenames, stackRanks, useWinCtl } from './winctl';

// Windows 11 style windows: the pure functions on the layout.

const W = (id: string, extra: Partial<Win> = {}): Win => ({ id, view: 'files', size: 50, scale: 1, ...extra });
const F = (id: string, extra: Partial<Float> = {}): Float => ({ ...W(id), x: 0.2, y: 0.2, w: 0.4, h: 0.5, ...extra });
const base = (): Layout => ({ cols: [{ id: 'c1', size: 50, windows: [W('a'), W('b')] }, { id: 'c2', size: 50, windows: [W('c', { size: 100 })] }] });
const flagsIn = (l: Layout) => JSON.stringify(l).match(/"(max|min|snapped)"/g) ?? [];
const MIN = { w: 0.1, h: 0.1 };
const near = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
  for (const k of ['x', 'y', 'w', 'h'] as const) expect(a[k], k).toBeCloseTo(b[k], 9);
};

describe('resizeRect', () => {
  const start = { x: 0.3, y: 0.3, w: 0.4, h: 0.4 };
  it('moves only the edges of each handle, the opposite edge staying put', () => {
    near(resizeRect(start, HANDLE_EDGES.e, 0.1, 0.5, MIN), { x: 0.3, y: 0.3, w: 0.5, h: 0.4 });
    near(resizeRect(start, HANDLE_EDGES.w, -0.1, 0.5, MIN), { x: 0.2, y: 0.3, w: 0.5, h: 0.4 });
    near(resizeRect(start, HANDLE_EDGES.s, 0.5, 0.1, MIN), { x: 0.3, y: 0.3, w: 0.4, h: 0.5 });
    near(resizeRect(start, HANDLE_EDGES.n, 0.5, -0.1, MIN), { x: 0.3, y: 0.2, w: 0.4, h: 0.5 });
    near(resizeRect(start, HANDLE_EDGES.ne, 0.1, -0.1, MIN), { x: 0.3, y: 0.2, w: 0.5, h: 0.5 });
    near(resizeRect(start, HANDLE_EDGES.nw, -0.1, -0.1, MIN), { x: 0.2, y: 0.2, w: 0.5, h: 0.5 });
    near(resizeRect(start, HANDLE_EDGES.se, 0.1, 0.1, MIN), { x: 0.3, y: 0.3, w: 0.5, h: 0.5 });
    near(resizeRect(start, HANDLE_EDGES.sw, -0.1, 0.1, MIN), { x: 0.2, y: 0.3, w: 0.5, h: 0.5 });
  });
  it('never smaller than the minimum: the edge stops, the other edge stays', () => {
    near(resizeRect(start, HANDLE_EDGES.e, -0.39, 0, MIN), { x: 0.3, y: 0.3, w: 0.1, h: 0.4 });
    near(resizeRect(start, HANDLE_EDGES.w, 0.39, 0, MIN), { x: 0.6, y: 0.3, w: 0.1, h: 0.4 });
    near(resizeRect(start, HANDLE_EDGES.s, 0, -0.39, MIN), { x: 0.3, y: 0.3, w: 0.4, h: 0.1 });
    near(resizeRect(start, HANDLE_EDGES.n, 0, 0.39, MIN), { x: 0.3, y: 0.6, w: 0.4, h: 0.1 });
  });
  it('never outside the grid from any side', () => {
    near(resizeRect(start, HANDLE_EDGES.e, 2, 0, MIN), { x: 0.3, y: 0.3, w: 0.7, h: 0.4 });
    near(resizeRect(start, HANDLE_EDGES.w, -2, 0, MIN), { x: 0, y: 0.3, w: 0.7, h: 0.4 });
    near(resizeRect(start, HANDLE_EDGES.s, 0, 2, MIN), { x: 0.3, y: 0.3, w: 0.4, h: 0.7 });
    near(resizeRect(start, HANDLE_EDGES.n, 0, -2, MIN), { x: 0.3, y: 0, w: 0.4, h: 0.7 });
    const r = resizeRect(start, HANDLE_EDGES.se, 5, 5, MIN);
    expect(r.x + r.w).toBeLessThanOrEqual(1);
    expect(r.y + r.h).toBeLessThanOrEqual(1);
  });
  it('a minimum bigger than the room left pulls the window back onto the grid', () => {
    const r = resizeRect({ x: 0.9, y: 0.9, w: 0.1, h: 0.1 }, HANDLE_EDGES.e, 0, 0, { w: 0.3, h: 0.3 });
    near(r, { x: 0.7, y: 0.7, w: 0.3, h: 0.3 });
  });
});

describe('snapAt', () => {
  const grid = { w: 1000, h: 600 };
  for (const z of [1, 1.2, 2]) {
    it(`each zone at zoom ${z}`, () => {
      const E = 28 * z, Q = Math.max(80 * z, 90);
      expect(snapAt(E - 1, 300, grid, z)).toBe('left');
      expect(snapAt(-50, 300, grid, z)).toBe('left'); // beyond the edge
      expect(snapAt(grid.w - E + 1, 300, grid, z)).toBe('right');
      expect(snapAt(grid.w + 40, 300, grid, z)).toBe('right');
      expect(snapAt(2, Q - 1, grid, z)).toBe('tl');
      expect(snapAt(2, grid.h - Q + 1, grid, z)).toBe('bl');
      expect(snapAt(grid.w - 2, Q - 1, grid, z)).toBe('tr');
      expect(snapAt(grid.w - 2, grid.h - Q + 1, grid, z)).toBe('br');
      expect(snapAt(500, 8 * z - 1, grid, z)).toBe('max');
      expect(snapAt(500, -30, grid, z)).toBe('max'); // above the grid
      expect(snapAt(2, -30, grid, z)).toBe('tl');
      expect(snapAt(grid.w - 2, 1, grid, z)).toBe('tr');
      expect(snapAt(500, 300, grid, z)).toBeNull(); // the middle
      expect(snapAt(500, grid.h - 1, grid, z)).toBeNull(); // the bottom edge snaps nothing
      expect(snapAt(500, grid.h + 50, grid, z)).toBeNull();
      expect(snapAt(E + 1, 300, grid, z)).toBeNull();
    });
  }
  it('the corner band is 15 % of a tall grid', () => {
    expect(snapAt(2, 140, { w: 1000, h: 1000 }, 1)).toBe('tl');
    expect(snapAt(2, 160, { w: 1000, h: 1000 }, 1)).toBe('left');
  });
});

describe('snapRect, snapFloat, unsnapRect', () => {
  it('halves and quarters of the grid', () => {
    expect(snapRect('left')).toEqual({ x: 0, y: 0, w: 0.5, h: 1 });
    expect(snapRect('right')).toEqual({ x: 0.5, y: 0, w: 0.5, h: 1 });
    expect(snapRect('tl')).toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 });
    expect(snapRect('tr')).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 });
    expect(snapRect('bl')).toEqual({ x: 0, y: 0.5, w: 0.5, h: 0.5 });
    expect(snapRect('br')).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
    expect(snapRect('max')).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
  it('left then right keeps the size it had before the first snap', () => {
    const before = { x: 0.2, y: 0.2, w: 0.4, h: 0.5 };
    let l: Layout = { cols: [], floats: [F('f')] };
    l = snapFloat(l, 'f', 'left', before);
    expect(floatsOf(l)[0]).toMatchObject({ x: 0, y: 0, w: 0.5, h: 1, snapped: { w: 0.4, h: 0.5 } });
    l = snapFloat(l, 'f', 'right', snapRect('left'));
    expect(floatsOf(l)[0]).toMatchObject({ x: 0.5, w: 0.5, snapped: { w: 0.4, h: 0.5 } });
    expect(floatsOf(l)[0]).not.toHaveProperty('max');
  });
  it("'max' keeps the rect it had before the drag", () => {
    const l = snapFloat({ cols: [], floats: [F('f', { x: 0.5, y: 0.5 })] }, 'f', 'max', { x: 0.2, y: 0.2, w: 0.4, h: 0.5 });
    expect(floatsOf(l)[0]).toMatchObject({ x: 0.2, y: 0.2, w: 0.4, h: 0.5, max: true });
  });
  it('a docked spot never snaps', () => {
    const l = base();
    expect(snapFloat(l, 'a', 'left', { x: 0, y: 0, w: 1, h: 1 })).toBe(l);
  });
  it('dragged away, a snapped float gets its own size back under the pointer, kept on the grid', () => {
    const f = F('f', { ...snapRect('left'), snapped: { w: 0.4, h: 0.5 } });
    near(unsnapRect(f, 0.25, 0.3, 0.5, 0.01), { x: 0.05, y: 0.29, w: 0.4, h: 0.5 });
    near(unsnapRect(f, 0.01, 0.3, 0.5, 0.01), { x: 0, y: 0.29, w: 0.4, h: 0.5 });
    near(unsnapRect(f, 0.99, 0.99, 0.5, 0.01), { x: 0.6, y: 0.5, w: 0.4, h: 0.5 });
    // Maximized (not snapped): its own size.
    near(unsnapRect(F('g', { max: true }), 0.5, 0.1, 0.25, 0), { x: 0.4, y: 0.1, w: 0.4, h: 0.5 });
  });
});

describe('setMax, setMin, clearDockedMax', () => {
  it('one docked window maximized at most; restoring clears it', () => {
    let l = setMax(base(), 'a', true);
    expect(l.cols[0].windows[0].max).toBe(true);
    l = setMax(l, 'c', true);
    expect(l.cols[0].windows[0]).not.toHaveProperty('max');
    expect(l.cols[1].windows[0].max).toBe(true);
    l = setMax(l, 'c', false);
    expect(flagsIn(l)).toEqual([]);
  });
  it('several floats can be maximized; their rects stay', () => {
    let l: Layout = { cols: [], floats: [F('f'), F('g')] };
    l = setMax(setMax(l, 'f', true), 'g', true);
    expect(floatsOf(l).map((f) => f.max)).toEqual([true, true]);
    expect(floatsOf(l)[0]).toMatchObject({ x: 0.2, y: 0.2, w: 0.4, h: 0.5 });
    l = setMax(l, 'f', false);
    expect(floatsOf(l)[0]).not.toHaveProperty('max');
    expect(floatsOf(l)[1].max).toBe(true);
  });
  it('a window of a group stands for its spot', () => {
    const l = setMax({ cols: [], floats: [F('f', { tabs: [{ id: 't', view: 'files', scale: 1 }] })] }, 't', true);
    expect(floatsOf(l)[0].max).toBe(true);
  });
  it('minimize: floats only, a docked spot unchanged', () => {
    const d = base();
    expect(setMin(d, 'a', true)).toBe(d);
    let l: Layout = { cols: [], floats: [F('f', { max: true })] };
    l = setMin(l, 'f', true);
    expect(floatsOf(l)[0]).toMatchObject({ min: true, max: true }); // comes back maximized
    l = setMin(l, 'f', false);
    expect(floatsOf(l)[0]).not.toHaveProperty('min');
  });
  it('clearDockedMax leaves floats as they are, and a layout with none as the same object', () => {
    const l: Layout = { cols: [{ id: 'c', size: 100, windows: [W('a', { max: true })] }], floats: [F('f', { max: true })] };
    const out = clearDockedMax(l);
    expect(out.cols[0].windows[0]).not.toHaveProperty('max');
    expect(floatsOf(out)[0].max).toBe(true);
    const plain = base();
    expect(clearDockedMax(plain)).toBe(plain);
  });
});

describe('a moved spot never carries its state', () => {
  const maxed = (): Layout => ({ cols: [{ id: 'c1', size: 50, windows: [W('a', { max: true }), W('b')] }, { id: 'c2', size: 50, windows: [W('c', { size: 100 })] }], floats: [F('f', { min: true, snapped: { w: 0.3, h: 0.3 } })] });
  it('plainWin drops the keys, and returns the same object without them', () => {
    expect(plainWin(F('f', { max: true, min: true, snapped: { w: 0.1, h: 0.1 } }))).toEqual(F('f'));
    const w = W('a');
    expect(plainWin(w)).toBe(w);
  });
  it('a maximized docked window dragged out to float is a plain float', () => {
    const l = moveWin(maxed(), 'a', { float: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } });
    expect(floatsOf(l).find((f) => f.id === 'a')).not.toHaveProperty('max');
  });
  it('a float that docks (side, edge) carries nothing into the column, and docking clears a docked max', () => {
    for (const to of [{ winId: 'c', side: 'bottom' as const }, { edge: 'left' as const }, { winId: 'b', side: 'right' as const }]) {
      const l = moveWin(maxed(), 'f', to);
      expect(flagsIn(l), JSON.stringify(to)).toEqual([]);
    }
  });
  it('a drop as a tab keeps the target maximized', () => {
    const l = moveWin(maxed(), 'c', { winId: 'a', side: 'tab' });
    expect(l.cols[0].windows[0].max).toBe(true);
  });
  it('swapWins between a maximized docked window and a float carries no flag either way', () => {
    const l = swapWins(maxed(), 'a', 'f');
    expect(flagsIn(l)).toEqual([]);
    expect(floatsOf(l)[0].id).toBe('a');
    expect(l.cols[0].windows[0].id).toBe('f');
  });
  it('swapOut (a tab dropped in the middle of a spot) carries no flag into the column', () => {
    const l0: Layout = { cols: [{ id: 'c1', size: 100, windows: [W('a', { max: true })] }], floats: [F('g', { tabs: [{ id: 't', view: 'files', scale: 1 }], snapped: { w: 0.3, h: 0.3 } })] };
    const l = moveWin(l0, 't', { winId: 'a', side: 'center' });
    expect(l.cols[0].windows[0].id).toBe('t');
    expect(l.cols[0].windows[0]).not.toHaveProperty('max');
    expect(l.cols[0].windows[0]).not.toHaveProperty('snapped');
  });
  it("splitTab floats the tab plain; dockWin's vanished-target fallback carries nothing", () => {
    const l0: Layout = { cols: [], floats: [F('g', { max: true, tabs: [{ id: 't', view: 'files', scale: 1 }] })] };
    const l = splitTab(l0, 't');
    expect(floatsOf(l).find((f) => f.id === 't')).not.toHaveProperty('max');
    expect(floatsOf(l).find((f) => f.id === 'g')?.max).toBe(true); // the group stays as it was
    const v = dockWin({ cols: [] }, F('x', { max: true, min: true }) as Win, { winId: 'gone', side: 'left' });
    expect(flagsIn(v)).toEqual([]);
  });
  it('gridLayout (Layout › Apply) un-maximizes docked windows; floats keep theirs', () => {
    const l = gridLayout(maxed(), 2, 2, (view) => W(`n-${view}`, { view }));
    expect(l.cols.flatMap((c) => c.windows).some((w) => 'max' in w)).toBe(false);
    expect(floatsOf(l)[0].min).toBe(true);
    // A maximized docked window that no longer fits the grid floats, not maximized.
    const last: Layout = { cols: [{ id: 'c1', size: 50, windows: [W('a'), W('b', { max: true })] }] };
    const over = gridLayout(last, 1, 1, (view) => W(`n-${view}`, { view }));
    expect(floatsOf(over).map((f) => f.id)).toEqual(['b']);
    expect(floatsOf(over)[0]).not.toHaveProperty('max');
  });
  it('addFloatingAt keeps a moved float maximized or snapped', () => {
    const l = addFloatingAt({ cols: [] }, W('m'), { x: 0.1, y: 0.1, w: 0.3, h: 0.3, max: true, snapped: { w: 0.2, h: 0.2 } });
    expect(floatsOf(l)[0]).toMatchObject({ max: true, snapped: { w: 0.2, h: 0.2 } });
    expect(floatsOf(addFloatingAt({ cols: [] }, W('m'), { x: 0.1, y: 0.1, w: 0.3, h: 0.3 }))[0]).not.toHaveProperty('max');
  });
});

describe('fixFloat floor', () => {
  it('guards only against bad data: 0.03 x 0.05 at the least', () => {
    expect(fixFloat(F('f', { w: 0.01, h: 0.01 }))).toMatchObject({ w: 0.03, h: 0.05 });
    expect(fixFloat(F('f', { w: 0.06, h: 0.08 }))).toMatchObject({ w: 0.06, h: 0.08 });
  });
});

describe('stacking order (winctl)', () => {
  it('unstacked floats keep their layout order with the active one on top; stacked ones come after, front last', () => {
    expect([...stackRanks(undefined, ['a', 'b', 'c'], 'a')]).toEqual([['b', 0], ['c', 1], ['a', 2]]);
    expect([...stackRanks(['b'], ['a', 'b', 'c'])]).toEqual([['a', 0], ['c', 1], ['b', 2]]);
    expect([...stackRanks(['gone', 'a'], ['a', 'b'])]).toEqual([['b', 0], ['a', 1]]);
  });
  it('bringToFront moves a spot to the end of its session only', () => {
    useWinCtl.setState({ stack: {}, mins: {} });
    bringToFront('S', 'a');
    bringToFront('S', 'b');
    bringToFront('S', 'a');
    bringToFront('T', 'x');
    expect(useWinCtl.getState().stack).toEqual({ S: ['b', 'a'], T: ['x'] });
  });
  it('chips: minimized here in that order, after the rest in layout order', () => {
    expect(chipOrder(['c', 'a'], ['a', 'b', 'c'])).toEqual(['b', 'c', 'a']);
    expect(chipOrder(undefined, ['a', 'b'])).toEqual(['a', 'b']);
  });
  // Third review, must-fix 3: a spot's id is its first tab's, so the stack follows a group whose id changes.
  const T = (id: string) => ({ id, view: 'files' as const, scale: 1 });
  const two = (): Layout => ({ cols: base().cols, floats: [F('m', { max: true }), F('g', { tabs: [T('td')] })] });
  it("spotRenames: a group whose first tab closes, is torn out or moves keeps its place under the new id; the torn tab isn't it", () => {
    expect([...spotRenames(two(), removeWin(two(), 'g').layout)]).toEqual([['m', 'm'], ['g', 'td']]);
    const torn = moveWin(two(), 'g', { float: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } });
    expect(floatsOf(torn).map((f) => f.id)).toEqual(['m', 'td', 'g']);
    expect([...spotRenames(two(), torn)]).toEqual([['m', 'm'], ['g', 'td']]);
    expect([...spotRenames(two(), moveWin(two(), 'td', { float: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } }))]).toEqual([['m', 'm'], ['g', 'g']]);
    expect([...spotRenames(two(), reorderTab(two(), 'td', 0))]).toEqual([['m', 'm'], ['g', 'td']]);
    // Docked (or closed), it no longer floats: null.
    expect(spotRenames(two(), moveWin(two(), 'g', { edge: 'left' }, { whole: true })).get('g')).toBeNull();
  });
  // Fourth review: matched all at once, never in layout order alone. A group's first tab dropped at index 0 on an earlier
  // float's strip gives that float the group's id; the group's rest keeps the group's place, in either layout order.
  // Group p = [p, q] and float k (ids apart from base()'s docked a, b, c).
  const three = (order: 'kp' | 'pk'): Layout => {
    const k = F('k', { x: 0.5, y: 0.1, w: 0.3, h: 0.3 }), p = F('p', { tabs: [T('q')] });
    return { cols: base().cols, floats: [F('m', { max: true }), ...(order === 'kp' ? [k, p] : [p, k])] };
  };
  it('spotRenames: first tab onto an earlier float at index 0 with a maximized float in the stack', () => {
    for (const order of ['kp', 'pk'] as const) {
      const after = moveWin(three(order), 'p', { winId: 'k', side: 'tab', index: 0 });
      expect(floatsOf(after).map((f) => [f.id, ...(f.tabs ?? []).map((t) => t.id)]).sort()).toEqual([['m'], ['p', 'k'], ['q']]);
      const ren = spotRenames(three(order), after);
      expect(ren.get('k'), order).toBe('p');
      expect(ren.get('p'), order).toBe('q');
      expect(ren.get('m'), order).toBe('m');
      // The stack keeps all three, m at the back: nothing drops under the maximized float.
      useWinCtl.setState({ stack: { S: ['m', 'k', 'p'] }, mins: {} });
      followSpots('S', three(order), after);
      expect(useWinCtl.getState().stack.S, order).toEqual(['m', 'p', 'q']);
      expect(stackRanks(useWinCtl.getState().stack.S, floatsOf(after).map((f) => f.id)).get('m'), order).toBe(0);
    }
  });
  it('spotRenames: the rest of a group keeps its place before the tab torn out of it, even at the same place and size', () => {
    const torn = moveWin(two(), 'g', { float: { x: 0.2, y: 0.2, w: 0.4, h: 0.5 } });
    expect([...spotRenames(two(), torn)]).toEqual([['m', 'm'], ['g', 'td']]);
  });
  it('followSpots renames the stack and the chips of that session only; a spot that stopped floating leaves them', () => {
    useWinCtl.setState({ stack: { S: ['g', 'm'], T: ['g'] }, mins: { S: ['g'] } });
    followSpots('S', two(), removeWin(two(), 'g').layout);
    expect(useWinCtl.getState().stack).toEqual({ S: ['td', 'm'], T: ['g'] });
    expect(useWinCtl.getState().mins).toEqual({ S: ['td'] });
    useWinCtl.setState({ stack: { S: ['g', 'm'] }, mins: {} });
    const st = useWinCtl.getState();
    followSpots('S', two(), two());
    expect(useWinCtl.getState()).toBe(st); // nothing renamed: nothing set
    followSpots('S', two(), moveWin(two(), 'm', { edge: 'left' }));
    expect(useWinCtl.getState().stack.S).toEqual(['g']);
  });
  it('z-index 30 + rank, at most 48', () => {
    expect(floatZ(0)).toBe(30);
    expect(floatZ(5)).toBe(35);
    expect(floatZ(40)).toBe(48);
  });
});

describe('plainSpot', () => {
  it('drops the state of the spot holding the window, where it is; without any, the same layout', () => {
    const l: Layout = { cols: [{ id: 'c', size: 100, windows: [W('a', { max: true, tabs: [{ id: 't', view: 'files', scale: 1 }] })] }], floats: [F('f', { snapped: { w: 0.2, h: 0.2 }, max: true })] };
    const a = plainSpot(l, 't');
    expect(a.cols[0].windows[0]).not.toHaveProperty('max');
    expect(floatsOf(a)[0].max).toBe(true);
    const b = plainSpot(l, 'f');
    expect(floatsOf(b)[0]).toEqual(F('f'));
    const plain = base();
    expect(plainSpot(plain, 'a')).toBe(plain);
  });
});
