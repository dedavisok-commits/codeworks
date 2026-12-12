import type { Col, Layout, Tab, ViewKind, Win } from './workbook';

/**
 * Moving windows around a worksheet: dock a window above/below another (same column), beside it (a new column),
 * swap two windows, add a column at either edge, or leave it floating over the grid. Pure functions on the layout.
 *
 * A spot (a column cell, or a float) may hold several windows as tabs: a window group. Its
 * first window is the host: the spot's id is the host's, and the others are in `tabs`. A spot with no tabs is a plain
 * window, saved exactly as before groups.
 */

/** A rectangle in fractions of the grid (0..1 each way). */
export type FloatRect = { x: number; y: number; w: number; h: number };
/**
 * A window floating over the grid; position and size are fractions of the grid (so they survive window resizes). They
 * are its own place and size, kept as they are while it is maximized (`max`, from Win), so Restore puts it back exactly.
 */
export interface Float extends Win {
  x: number; y: number; w: number; h: number;
  /** Waiting in the Minimized bar: still mounted, not shown. Floats only; never saved as false (the key is dropped). */
  min?: true;
  /** Snapped to a half or quarter: the size it had before the first snap (dragging it away gives this size back).
   *  Floats only; cleared by an edge resize. */
  snapped?: { w: number; h: number };
}
export type DockSide = 'top' | 'bottom' | 'left' | 'right' | 'center' | 'tab';
/** `side: 'tab'` adds the window to that spot's tabs at `index` (a drop on its header). */
export type DockTarget = { winId: string; side: DockSide; index?: number } | { edge: 'left' | 'right' };

let n = 0;
/** Unique across windows too: each window's counter starts at 0, and windows move between screens. */
const uid = (p: string) => `${p}${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Is this spot a window group (more than one window, as tabs)? */
export const isGroup = (w: Win): boolean => Array.isArray(w.tabs) && w.tabs.length > 0;
/** A spot's windows in tab order: its own (the host) first, then its tabs. */
export function membersOf(w: Win): Tab[] { return [{ id: w.id, view: w.view, scale: w.scale }, ...(isGroup(w) ? w.tabs! : [])]; }
/** The window a spot shows in front: its `front` when that names one of its windows, else its own. */
export function frontOf(w: Win): Tab { const ms = membersOf(w); return ms.find((m) => m.id === w.front) ?? ms[0]; }

/**
 * A spot built back from its windows: the first is the host (its id, kind and text size become the spot's), the size and
 * anything else the spot has (a float's rect) are kept. `front` is kept only when it names a window other than the host,
 * and a spot of one window has no `tabs` key at all, so a plain window saves exactly as it did before groups.
 */
export function withMembers(w: Win, members: Tab[], front: string | undefined = w.front): Win {
  const { tabs: _tabs, front: _front, ...rest } = w;
  if (!members.length) return { ...rest };
  const [host, ...more] = members;
  const keepFront = more.length > 0 && !!front && front !== host.id && more.some((m) => m.id === front);
  return { ...rest, id: host.id, view: host.view, scale: host.scale, ...(more.length ? { tabs: more } : {}), ...(keepFront ? { front } : {}) };
}

/** The spot holding the window `memberId` (any of its tabs), and whether it floats. */
export function spotOf(l: Layout, memberId: string): { spot: Win; float: boolean } | null {
  for (const c of l.cols) for (const w of c.windows) if (membersOf(w).some((m) => m.id === memberId)) return { spot: w, float: false };
  for (const f of floatsOf(l)) if (membersOf(f).some((m) => m.id === memberId)) return { spot: f, float: true };
  return null;
}

/** One window of a spot as a plain window: its own id, kind and text size, at the spot's size. */
const asWin = (m: Tab, spot: Win): Win => ({ id: m.id, view: m.view, scale: m.scale, size: spot.size });
/** Put a changed spot back where `oldId` was (column or floating). */
function replaceSpot(l: Layout, oldId: string, spot: Win): Layout {
  return withFloats(
    l.cols.map((c) => (c.windows.some((w) => w.id === oldId) ? { ...c, windows: c.windows.map((w) => (w.id === oldId ? spot : w)) } : c)),
    floatsOf(l).map((f) => (f.id === oldId ? spot as Float : f)),
  );
}

/** Make sizes in a list add up to 100 (keeping their proportions). */
function to100<T extends { size: number }>(xs: T[]): T[] {
  const sum = xs.reduce((a, x) => a + (x.size > 0 ? x.size : 0), 0);
  if (!xs.length) return xs;
  return xs.map((x) => ({ ...x, size: sum > 0 ? ((x.size > 0 ? x.size : 0) / sum) * 100 : 100 / xs.length }));
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/**
 * A float kept on the grid. The fractional floor only guards against bad saved data; the real smallest size is 260 x 160
 * CSS px, held while it is resized (resizeRect) and by the box's own min size.
 */
export const fixFloat = (f: Float): Float => {
  const w = clamp(f.w, 0.03, 1), h = clamp(f.h, 0.05, 1);
  return { ...f, w, h, x: clamp(f.x, 0, 1 - w), y: clamp(f.y, 0, 1 - h) };
};

/**
 * A window without its window-control state: not maximized, minimized or snapped. A window that docks, swaps places or
 * is split off never carries a float's state into a column (or a docked window's into a float). Without any of the keys,
 * the very same object.
 */
export function plainWin<T extends Win>(w: T): T {
  if (!w || (!('max' in w) && !('min' in w) && !('snapped' in w))) return w;
  const { max: _max, min: _min, snapped: _snapped, ...rest } = w as T & { min?: true; snapped?: unknown };
  return rest as T;
}

export function floatsOf(l: Layout): Float[] { return (l.floats as Float[] | undefined) ?? []; }
const withFloats = (cols: Col[], floats: Float[]): Layout => ({ cols, ...(floats.length ? { floats } : {}) });
/** Every spot in the layout, a group counting once: docked (column by column, top to bottom), then floating. */
export function spotsOf(l: Layout): Win[] { return [...l.cols.flatMap((c) => c.windows), ...floatsOf(l)]; }
/**
 * Every window in the layout, each window of a group too: docked (column by column, top to bottom, tab order), then
 * floating. A plain window or a group's host is its spot itself; a group's other windows come as plain windows at their
 * spot's size.
 */
export function winsOf(l: Layout): Win[] { return spotsOf(l).flatMap((w) => (isGroup(w) ? [w, ...w.tabs!.map((t) => asWin(t, w))] : [w])); }
/** Does the layout show this kind of window anywhere, docked or floating, in front or in a tab? */
export function hasView(l: Layout, view: ViewKind): boolean { return winsOf(l).some((w) => w.view === view); }

/**
 * Take one window out of the layout (column or floating). From a group, only that window goes: the spot stays where it
 * is with the rest (one left: a plain window again). The spot's id is its host's, so with a group's id this takes out
 * its host and the next window becomes the host, in the same place at the same size. The window in front stays in
 * front; when it is the one taken out, its neighbour (the next, else the one before) comes to the front. `win` is the
 * window taken out, as a plain window; `float` is set only when a whole floating spot went (a plain floating window).
 */
export function removeWin(l: Layout, id: string): { layout: Layout; win: Win | null; float: Float | null } {
  const at = spotOf(l, id);
  if (!at || !isGroup(at.spot)) return removeSpot(l, id);
  const { spot } = at;
  const ms = membersOf(spot);
  const i = ms.findIndex((m) => m.id === id);
  const rest = ms.filter((m) => m.id !== id);
  const shown = frontOf(spot).id;
  const front = shown === id ? rest[Math.min(i, rest.length - 1)].id : shown;
  const size = spot.size > 0 ? spot.size : 50;
  return { layout: replaceSpot(l, spot.id, withMembers(spot, rest, front)), win: { ...asWin(ms[i], spot), size }, float: null };
}

/**
 * Take a whole spot out of the layout, every window of a group with it (`id`: the spot's, or any of its windows').
 * Emptied columns disappear; sizes are re-spread. `win` is the spot as a docked window (its tabs kept).
 */
export function removeSpot(l: Layout, id: string): { layout: Layout; win: Win | null; float: Float | null } {
  const sid = spotOf(l, id)?.spot.id ?? id;
  const fl = floatsOf(l).find((f) => f.id === sid) ?? null;
  if (fl) return { layout: withFloats(l.cols, floatsOf(l).filter((f) => f.id !== sid)), win: stripFloat(fl), float: fl };
  let found: Win | null = null;
  const cols = l.cols.map((c) => {
    const w = c.windows.find((x) => x.id === sid);
    if (!w) return c;
    found = w;
    return { ...c, windows: to100(c.windows.filter((x) => x.id !== sid)) };
  }).filter((c) => c.windows.length);
  return { layout: withFloats(to100(cols), floatsOf(l)), win: found, float: null };
}

function stripFloat(f: Float): Win {
  const { x: _x, y: _y, w: _w, h: _h, ...win } = plainWin(f);
  return { ...win, size: win.size > 0 ? win.size : 50 };
}

/** Put a (removed) window at a docking target. */
export function dockWin(l: Layout, win: Win, target: DockTarget): Layout {
  const floats = floatsOf(l);
  if ('edge' in target) {
    const share = 100 / (l.cols.length + 1);
    const col: Col = { id: uid('c'), size: share, windows: [{ ...win, size: 100 }] };
    const rest = l.cols.map((c) => ({ ...c, size: (c.size * (100 - share)) / 100 }));
    return withFloats(target.edge === 'left' ? [col, ...rest] : [...rest, col], floats);
  }
  const ci = l.cols.findIndex((c) => c.windows.some((w) => w.id === target.winId));
  if (ci < 0) return withFloats([...l.cols], [...floats, fixFloat({ ...plainWin(win), x: 0.3, y: 0.2, w: 0.4, h: 0.55 })]); // target vanished: float it
  const col = l.cols[ci];
  if (target.side === 'top' || target.side === 'bottom') {
    const wi = col.windows.findIndex((w) => w.id === target.winId);
    const t = col.windows[wi];
    const half = t.size / 2;
    const windows = [...col.windows];
    windows[wi] = { ...t, size: half };
    windows.splice(target.side === 'top' ? wi : wi + 1, 0, { ...win, size: half });
    const cols = [...l.cols];
    cols[ci] = { ...col, windows };
    return withFloats(cols, floats);
  }
  if (target.side === 'left' || target.side === 'right') {
    const half = col.size / 2;
    const cols = [...l.cols];
    cols[ci] = { ...col, size: half };
    cols.splice(target.side === 'left' ? ci : ci + 1, 0, { id: uid('c'), size: half, windows: [{ ...win, size: 100 }] });
    return withFloats(cols, floats);
  }
  return l; // 'center' is a swap and 'tab' a join: see moveWin
}

/**
 * Drag-and-drop: move window `id` to a target, or float it at a rect. Center = swap places with the target; `side: 'tab'`
 * = join the target's tabs. A window of a group moves alone (it splits off); `whole` moves its whole spot, every tab
 * with it (a group dragged by its header). A plain window is both.
 */
export function moveWin(l: Layout, id: string, to: DockTarget | { float: FloatRect }, opts: { whole?: boolean } = {}): Layout {
  const at = spotOf(l, id);
  if (!at) return l;
  const whole = !!opts.whole || !isGroup(at.spot);
  if ('winId' in to && to.side === 'tab') return joinTab(l, id, to.winId, to.index, { whole });
  const target = 'winId' in to ? spotOf(l, to.winId)?.spot : undefined;
  if (target && 'winId' in to && target.id === at.spot.id && (whole || to.side === 'center')) return l; // onto itself
  if ('winId' in to && to.side === 'center') {
    if (!target) return l;
    return whole ? swapWins(l, at.spot.id, target.id) : swapOut(l, id, target.id);
  }
  // A window of the target's own group keeps a window of it to find the spot by: its id changes when its host goes.
  const anchor = target ? membersOf(target).find((m) => m.id !== id)?.id : undefined;
  const { layout, win: moved } = whole ? removeSpot(l, id) : removeWin(l, id);
  if (!moved) return l;
  // The moved spot never keeps its maximized, minimized or snapped state, whichever way it goes.
  const win = plainWin(moved);
  if ('float' in to) return withFloats(layout.cols, [...floatsOf(layout), fixFloat({ ...win, ...to.float })]);
  // A dock changes the columns: a docked window still maximized would hide the change just made.
  if ('edge' in to) return clearDockedMax(dockWin(layout, win, to));
  return clearDockedMax(dockWin(layout, win, { ...to, winId: (anchor && spotOf(layout, anchor)?.spot.id) ?? to.winId }));
}

/**
 * One window of a group dropped in the middle of another spot: they trade places. The window comes out as a plain
 * window in that spot's place, and that spot's windows go into the group as tabs where the window was (the first of
 * them in front), so nothing is left floating.
 */
function swapOut(l: Layout, memberId: string, targetId: string): Layout {
  const src = spotOf(l, memberId)?.spot, dst = spotOf(l, targetId)?.spot;
  if (!src || !dst || src.id === dst.id) return l;
  const ms = membersOf(src);
  const i = ms.findIndex((m) => m.id === memberId);
  const incoming = membersOf(dst);
  // The group stays where it is (its own state stays with its place); the window that changes place leaves its state behind.
  const group = withMembers(src, [...ms.slice(0, i), ...incoming, ...ms.slice(i + 1)], incoming[0].id);
  const alone: Win = plainWin(withMembers(dst, [ms[i]]));
  // Two replacements at once: the target's place gets the window, the group's place the group (its id may change).
  return clearDockedMax(withFloats(
    l.cols.map((c) => ({ ...c, windows: c.windows.map((w) => (w.id === dst.id ? { ...stripFloatIf(alone), size: w.size } : w.id === src.id ? group : w)) })),
    floatsOf(l).map((f) => (f.id === dst.id ? fixFloat({ ...stripFloatIf(alone), x: f.x, y: f.y, w: f.w, h: f.h }) : f.id === src.id ? group as Float : f)),
  ));
}

/** Swap two spots' places (docked↔docked keeps each slot's size; floating↔docked trades places too). A window of a group stands for its spot. */
export function swapWins(l: Layout, a: string, b: string): Layout {
  const wa = spotOf(l, a)?.spot, wb = spotOf(l, b)?.spot;
  if (!wa || !wb) return l;
  const pick = (w: Win) => (w.id === wa.id ? wb : w.id === wb.id ? wa : w);
  const cols = l.cols.map((c) => ({ ...c, windows: c.windows.map((w) => { const p = pick(w); return p === w ? w : { ...stripFloatIf(p), size: w.size }; }) }));
  const floats = floatsOf(l).map((f) => { const p = pick(f); return p === f ? f : fixFloat({ ...stripFloatIf(p), x: f.x, y: f.y, w: f.w, h: f.h }); });
  return clearDockedMax(withFloats(cols, floats));
}
/** A spot as it goes into another place: a float's rect and every spot's window-control state left behind. */
const stripFloatIf = (w: Win | Float): Win => ('x' in w ? stripFloat(w as Float) : plainWin(w));

/**
 * Change one window wherever it is (column or floating). A window of a group (its host too) is given to `fn` as a plain
 * window at its spot's size, and only the kind and text size `fn` returns are kept for it.
 */
export function mapWin(l: Layout, id: string, fn: (w: Win) => Win): Layout {
  const at = spotOf(l, id);
  if (at && isGroup(at.spot)) {
    const spot = at.spot;
    const ms = membersOf(spot).map((m) => { if (m.id !== id) return m; const r = fn(asWin(m, spot)); return { ...m, view: r.view, scale: r.scale }; });
    return replaceSpot(l, spot.id, withMembers(spot, ms));
  }
  return withFloats(
    l.cols.map((c) => ({ ...c, windows: c.windows.map((w) => (w.id === id ? fn(w) : w)) })),
    floatsOf(l).map((f) => (f.id === id ? { ...f, ...fn(f) } as Float : f)),
  );
}

/**
 * Add a window, or every window of its spot (`whole`), to another spot's tabs at `index` (its insertion point among
 * them; default: the end); the (first) window added comes to the front. The target keeps its place and size. Within the
 * same spot this moves the tab to `index`. Onto itself, or with either spot gone, nothing changes.
 */
export function joinTab(l: Layout, dragId: string, targetSpotId: string, index?: number, opts: { whole?: boolean } = {}): Layout {
  const src = spotOf(l, dragId)?.spot, dst = spotOf(l, targetSpotId)?.spot;
  if (!src || !dst) return l;
  const whole = !!opts.whole || !isGroup(src);
  if (src.id === dst.id) return whole ? l : reorderTab(l, dragId, index ?? membersOf(dst).length);
  const moving = whole ? membersOf(src) : membersOf(src).filter((m) => m.id === dragId);
  const { layout } = whole ? removeSpot(l, src.id) : removeWin(l, dragId);
  const target = spotOf(layout, dst.id)?.spot;
  if (!target) return l;
  const ms = membersOf(target);
  const at = Math.max(0, Math.min(ms.length, index ?? ms.length));
  return replaceSpot(layout, target.id, withMembers(target, [...ms.slice(0, at), ...moving, ...ms.slice(at)], moving[0].id));
}

/** Take one window out of its group and float it (where new windows go). A plain window stays as it is. */
export function splitTab(l: Layout, memberId: string): Layout {
  const at = spotOf(l, memberId);
  if (!at || !isGroup(at.spot)) return l;
  const { layout, win } = removeWin(l, memberId);
  return win ? addFloating(layout, win) : l;
}

/**
 * Move a tab to `index`, its insertion point among its group's tabs as they are now (0: before the first; the count:
 * after the last), and bring it to the front.
 */
export function reorderTab(l: Layout, memberId: string, index: number): Layout {
  const at = spotOf(l, memberId);
  if (!at || !isGroup(at.spot)) return l;
  const ms = membersOf(at.spot);
  const from = ms.findIndex((m) => m.id === memberId);
  const at2 = Math.max(0, Math.min(ms.length, Math.round(index)));
  const to = at2 > from ? at2 - 1 : at2; // the tab's own place no longer counts once it is taken out
  const out = ms.filter((m) => m.id !== memberId);
  out.splice(to, 0, ms[from]);
  if (to === from) return setFront(l, memberId);
  return replaceSpot(l, at.spot.id, withMembers(at.spot, out, memberId));
}

/** Show this window of its group in front. */
export function setFront(l: Layout, memberId: string): Layout {
  const at = spotOf(l, memberId);
  if (!at || !isGroup(at.spot) || frontOf(at.spot).id === memberId) return l;
  return replaceSpot(l, at.spot.id, withMembers(at.spot, membersOf(at.spot), memberId));
}

/** A new floating spot holding these kinds as tabs, in this order (Add window › a ready-made group); `front` is shown first. */
export function addGroup(l: Layout, kinds: ViewKind[], front?: ViewKind): { layout: Layout; frontId: string } {
  if (!kinds.length) return { layout: l, frontId: '' };
  const ms: Tab[] = kinds.map((view) => ({ id: uid('w'), view, scale: 1 }));
  const frontId = (ms.find((m) => m.view === front) ?? ms[0]).id;
  return { layout: addFloating(l, withMembers({ id: ms[0].id, view: ms[0].view, size: 33, scale: 1 }, ms, frontId)), frontId };
}

/** New windows start floating in the middle of the worksheet, ready to be dragged to a docking point. */
export function addFloating(l: Layout, win: Win): Layout {
  const k = floatsOf(l).length % 5;
  return withFloats(l.cols, [...floatsOf(l), fixFloat({ ...win, x: 0.3 + k * 0.03, y: 0.18 + k * 0.04, w: 0.36, h: 0.55 })]);
}

/** Float a window at a rect (one moved here from another screen keeps its place, kept on the grid; maximized or
 * snapped there, it stays so: `max`, `snapped`); without a usable rect it goes where new windows go. */
export function addFloatingAt(l: Layout, win: Win, rect?: (FloatRect & Pick<Float, 'max' | 'snapped'>) | null): Layout {
  if (!rect || ![rect.x, rect.y, rect.w, rect.h].every((v) => Number.isFinite(v))) return addFloating(l, win);
  const { x, y, w, h, max, snapped } = rect;
  return withFloats(l.cols, [...floatsOf(l), fixFloat({ ...plainWin(win), x, y, w, h, ...(max === true ? { max } : {}), ...(snapped ? { snapped } : {}) })]);
}

/** Which docking target the pointer is over, given the target window's rect (side = nearest edge; middle = swap). */
export function sideAt(rect: { left: number; top: number; width: number; height: number }, x: number, y: number): Exclude<DockSide, 'tab'> {
  const fx = (x - rect.left) / rect.width, fy = (y - rect.top) / rect.height;
  if (fx > 0.3 && fx < 0.7 && fy > 0.3 && fy < 0.7) return 'center';
  const d = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
  return (Object.keys(d) as Array<keyof typeof d>).sort((p, q) => d[p] - d[q])[0];
}

/** What empty cells get when a grid has more cells than windows (most useful first, no duplicates). */
const FILL: ViewKind[] = ['conversation', 'terminal', 'changes', 'activity', 'status', 'todo', 'preview', 'files', 'timeline', 'design', 'browser', 'notepad', 'errors', 'tools', 'style', 'rules', 'ideas'];

/**
 * Rearrange into an even `cols` × `rows` grid. Docked windows keep their order (column by column, top to bottom)
 * and fill the cells; windows that don't fit start floating (nothing is lost); empty cells get useful views, other
 * than those in `also` (the views this session shows on its other screens). Files pads what is left. A group is one
 * cell and keeps its tabs; every window of it counts as shown.
 */
export function gridLayout(l: Layout, cols: number, rows: number, mk: (view: ViewKind) => Win, also: Iterable<ViewKind> = []): Layout {
  const c = Math.max(1, Math.min(8, Math.round(cols))), r = Math.max(1, Math.min(6, Math.round(rows)));
  const docked = l.cols.flatMap((x) => x.windows);
  const cells = c * r;
  const keep = docked.slice(0, cells);
  const have = new Set([...[...keep, ...floatsOf(l)].flatMap((w) => membersOf(w).map((m) => m.view)), ...also]);
  for (const v of FILL) { if (keep.length >= cells) break; if (!have.has(v)) { keep.push(mk(v)); have.add(v); } }
  while (keep.length < cells) keep.push(mk('files'));
  const out: Col[] = [];
  // Layout › Apply shows the new grid: a docked window maximized would hide it (floats keep theirs).
  for (let i = 0; i < c; i++) out.push({ id: uid('c'), size: 100 / c, windows: keep.slice(i * r, i * r + r).map((w) => ({ ...plainWin(w), size: 100 / r })) });
  let lay = withFloats(out, floatsOf(l));
  for (const extra of docked.slice(cells)) lay = addFloating(lay, plainWin(extra));
  return lay;
}

/** The grid a layout has now, if it is a regular one (for the Layout picker's starting values). */
export function gridShape(l: Layout): { cols: number; rows: number } {
  const cols = Math.max(1, l.cols.length);
  const rows = Math.max(1, ...l.cols.map((c) => c.windows.length));
  return { cols, rows };
}

/* ---- Windows 11 style window controls ---- */

/** Which edges of a floating window an edge or corner handle moves. */
export type Edges = { n?: true; s?: true; e?: true; w?: true };
/** The handles around a floating window, by the edges each moves. */
export const HANDLE_EDGES: Record<'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw', Edges> = {
  n: { n: true }, s: { s: true }, e: { e: true }, w: { w: true },
  ne: { n: true, e: true }, nw: { n: true, w: true }, se: { s: true, e: true }, sw: { s: true, w: true },
};

/**
 * A floating window's rect with some edges moved by (dx, dy), all in grid fractions: the opposite edge stays put, it is
 * never smaller than `min` (capped at the whole grid) and never outside 0..1.
 */
export function resizeRect(start: FloatRect, edges: Edges, dx: number, dy: number, min: { w: number; h: number }): FloatRect {
  const mw = clamp(min.w, 0, 1), mh = clamp(min.h, 0, 1);
  let { x, y, w, h } = start;
  if (edges.e) w = Math.max(mw, Math.min(start.w + dx, 1 - start.x));
  if (edges.w) { const right = start.x + start.w; x = clamp(start.x + dx, 0, right - mw); w = right - x; }
  if (edges.s) h = Math.max(mh, Math.min(start.h + dy, 1 - start.y));
  if (edges.n) { const bottom = start.y + start.h; y = clamp(start.y + dy, 0, bottom - mh); h = bottom - y; }
  w = clamp(w, mw, 1); h = clamp(h, mh, 1);
  return { x: clamp(x, 0, 1 - w), y: clamp(y, 0, 1 - h), w, h };
}

/** Where a floating window dragged to an edge snaps: a half, a quarter, or the whole worksheet ('max'). */
export type SnapKind = 'left' | 'right' | 'tl' | 'tr' | 'bl' | 'br' | 'max';
/** What the snap preview says for each. */
export const SNAP_LABEL: Record<SnapKind, string> = {
  left: 'Left half', right: 'Right half', tl: 'Top-left quarter', tr: 'Top-right quarter', bl: 'Bottom-left quarter', br: 'Bottom-right quarter', max: 'Fill the worksheet',
};
/** The rect of a half or quarter of the grid ('max': the whole grid, for the preview). */
export function snapRect(k: SnapKind): FloatRect {
  const left = k === 'left' || k === 'tl' || k === 'bl';
  if (k === 'max') return { x: 0, y: 0, w: 1, h: 1 };
  if (k === 'left' || k === 'right') return { x: left ? 0 : 0.5, y: 0, w: 0.5, h: 1 };
  return { x: left ? 0 : 0.5, y: k === 'tl' || k === 'tr' ? 0 : 0.5, w: 0.5, h: 0.5 };
}

/**
 * The snap zone the pointer is in, or null. (px, py): the pointer from the grid's top-left in client px; `grid`: its size
 * in client px; `z`: client px per CSS px (the page zoom). The bands are E = 28 CSS px at the left and right edges and
 * 8 CSS px at the top, each including everything beyond the edge (a captured pointer can leave the grid); the corners
 * take Q = max(80 CSS px, 15 % of the grid's height) at the top and bottom of each side band. The bottom edge snaps
 * nothing.
 */
export function snapAt(px: number, py: number, grid: { w: number; h: number }, z: number): SnapKind | null {
  const E = 28 * z, T = 8 * z, Q = Math.max(80 * z, 0.15 * grid.h);
  const atLeft = px < E, atRight = px > grid.w - E;
  if (py < T) return atLeft ? 'tl' : atRight ? 'tr' : 'max';
  if (atLeft) return py < Q ? 'tl' : py > grid.h - Q ? 'bl' : 'left';
  if (atRight) return py < Q ? 'tr' : py > grid.h - Q ? 'br' : 'right';
  return null;
}

/** Every docked window shown normally again (none maximized). The same layout when none was. */
export function clearDockedMax(l: Layout): Layout {
  if (!l.cols.some((c) => c.windows.some((w) => 'max' in w))) return l;
  return withFloats(l.cols.map((c) => (c.windows.some((w) => 'max' in w) ? { ...c, windows: c.windows.map((w) => { if (!('max' in w)) return w; const { max: _m, ...rest } = w; return rest; }) } : c)), floatsOf(l));
}

/** Without the key at all (never saved as false). */
const without = <T extends object, K extends string>(o: T, k: K): T => { if (!(k in o)) return o; const c = { ...o } as Record<string, unknown>; delete c[k]; return c as T; };

/**
 * Maximize (or restore) the spot holding `spotId` (any of its windows). Docked: it is lifted over the grid and every
 * other docked spot is restored (at most one per worksheet). Floating: its own flag; its rect stays as it was.
 */
export function setMax(l: Layout, spotId: string, on: boolean): Layout {
  const at = spotOf(l, spotId);
  if (!at) return l;
  const sid = at.spot.id;
  if (at.float) return withFloats(l.cols, floatsOf(l).map((f) => (f.id !== sid ? f : on ? { ...f, max: true as const } : without(f, 'max'))));
  const base = clearDockedMax(l);
  if (!on) return base;
  return withFloats(base.cols.map((c) => (c.windows.some((w) => w.id === sid) ? { ...c, windows: c.windows.map((w) => (w.id === sid ? { ...w, max: true as const } : w)) } : c)), floatsOf(base));
}

/** Minimize (or bring back) a floating spot; a docked one is left as it is (docked windows don't minimize). */
export function setMin(l: Layout, spotId: string, on: boolean): Layout {
  const at = spotOf(l, spotId);
  if (!at || !at.float) return l;
  const sid = at.spot.id;
  return withFloats(l.cols, floatsOf(l).map((f) => (f.id !== sid ? f : on ? { ...f, min: true as const } : without(f, 'min'))));
}

/**
 * A floating spot dropped on a snap zone. 'max': back at `before` (where it was when the drag started), maximized.
 * A half or quarter: that rect, remembering the size it had before its first snap (left then right still remembers its
 * real size), not maximized.
 */
export function snapFloat(l: Layout, spotId: string, k: SnapKind, before: FloatRect): Layout {
  const at = spotOf(l, spotId);
  if (!at || !at.float) return l;
  const sid = at.spot.id;
  return withFloats(l.cols, floatsOf(l).map((f) => {
    if (f.id !== sid) return f;
    if (k === 'max') return fixFloat({ ...without(f, 'min'), ...before, max: true });
    const snapped = f.snapped ?? { w: before.w, h: before.h };
    return fixFloat({ ...without(without(f, 'max'), 'min'), ...snapRect(k), snapped });
  }));
}

/**
 * Where a maximized or snapped float goes when it is dragged away: its own size back (`snapped`, else its own w/h),
 * placed so the pointer (fx, fy, grid fractions) keeps the same place across the title bar (`grabFx`, 0..1 of its width)
 * and the same distance below its top (`grabDy`, grid fraction), kept inside the grid.
 */
export function unsnapRect(f: Float, fx: number, fy: number, grabFx: number, grabDy = 0.01): FloatRect {
  const w = clamp(f.snapped?.w ?? f.w, 0.03, 1), h = clamp(f.snapped?.h ?? f.h, 0.05, 1);
  return { x: clamp(fx - clamp(grabFx, 0, 1) * w, 0, 1 - w), y: clamp(fy - grabDy, 0, 1 - h), w, h };
}

/** The spot holding `id` (any of its windows) without its maximized, minimized or snapped state, where it is. */
export function plainSpot(l: Layout, id: string): Layout {
  const at = spotOf(l, id);
  if (!at) return l;
  const p = plainWin(at.spot);
  return p === at.spot ? l : replaceSpot(l, at.spot.id, p);
}
