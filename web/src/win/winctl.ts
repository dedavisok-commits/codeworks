import { create } from 'zustand';
import { floatsOf, membersOf, type Float } from './docking';
import type { Layout } from './workbook';

/**
 * Windows 11 style window controls: what this page keeps in memory only, never in
 * the saved layout. The order floating windows stack in (front last) and the order windows were minimized in (the
 * Minimized bar's chips), by session. After a reload both start empty: floats stack in their saved order with the
 * active one on top, and chips follow their order in the layout.
 */
interface WinCtl {
  /** Floating spot ids by session, the one in front last; renamed with the spot when its id changes (followSpots). */
  stack: Record<string, string[]>;
  /** Minimized spot ids by session, in the order they were minimized (renamed the same way). */
  mins: Record<string, string[]>;
}
export const useWinCtl = create<WinCtl>(() => ({ stack: {}, mins: {} }));

const moveLast = (xs: string[] | undefined, id: string) => [...(xs ?? []).filter((x) => x !== id), id];

/** Bring a floating spot in front of every other floating one (z-index only: nothing in the page moves). */
export function bringToFront(sessionId: string, spotId: string) {
  const cur = useWinCtl.getState().stack[sessionId];
  if (cur && cur[cur.length - 1] === spotId) return;
  useWinCtl.setState((s) => ({ stack: { ...s.stack, [sessionId]: moveLast(s.stack[sessionId], spotId) } }));
}

/**
 * Which floating spots of `before` live on in `after` under another id, old id to new. A spot's id is its first tab's,
 * so closing a group's first tab, tearing it out or moving another tab to the first place renames the group; the stack
 * and the chips must follow it, or the group drops behind every float already clicked (third review, must-fix 3). All
 * (old, new) pairs sharing a window are matched at once, best first, each spot at most once: the most windows shared,
 * then the larger share of the old spot kept, then the one that kept the old spot's place and size, then the new spot
 * earlier in the layout (a group's rest, kept in its place, comes before a tab torn out of it, which goes last), and
 * only then the new spot of the old one's id. Never in the layout's order alone: a group's first tab dropped first on an
 * earlier float's strip makes that float take the group's id, and the group's rest must still keep its place (fourth
 * review). `null`: a floating spot of `before` that no floating spot continues (it closed or docked).
 */
export function spotRenames(before: Layout, after: Layout): Map<string, string | null> {
  const old = floatsOf(before);
  const out = new Map<string, string | null>(old.map((o) => [o.id, null]));
  const sameRect = (a: Float, b: Float) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  const pairs: { o: string; f: string; n: number; part: number; rect: boolean; at: number; own: boolean }[] = [];
  const news = floatsOf(after);
  for (const o of old) {
    const oms = new Set(membersOf(o).map((m) => m.id));
    news.forEach((f, at) => {
      const n = membersOf(f).filter((m) => oms.has(m.id)).length;
      if (n) pairs.push({ o: o.id, f: f.id, n, part: n / oms.size, rect: sameRect(o, f), at, own: o.id === f.id });
    });
  }
  pairs.sort((a, b) => b.n - a.n || b.part - a.part || Number(b.rect) - Number(a.rect) || a.at - b.at || Number(b.own) - Number(a.own));
  const usedOld = new Set<string>(), usedNew = new Set<string>();
  for (const p of pairs) {
    if (usedOld.has(p.o) || usedNew.has(p.f)) continue;
    usedOld.add(p.o); usedNew.add(p.f); out.set(p.o, p.f);
  }
  return out;
}

/** The stack and the chips after a layout change: renamed spots keep their place; spots that stopped floating go. */
export function followSpots(sessionId: string, before: Layout, after: Layout) {
  const s = useWinCtl.getState();
  const stack = s.stack[sessionId], mins = s.mins[sessionId];
  if (!stack?.length && !mins?.length) return;
  const ren = spotRenames(before, after);
  const map = (xs: string[] | undefined) => {
    if (!xs) return xs;
    const next = xs.flatMap((id) => { const r = ren.get(id); return r === undefined ? [id] : r === null ? [] : [r]; });
    return next.length === xs.length && next.every((id, i) => id === xs[i]) ? xs : next;
  };
  const ns = map(stack), nm = map(mins);
  if (ns === stack && nm === mins) return;
  useWinCtl.setState((x) => ({ stack: { ...x.stack, ...(ns ? { [sessionId]: ns } : {}) }, mins: { ...x.mins, ...(nm ? { [sessionId]: nm } : {}) } }));
}

/** A worksheet re-pointed to a new session id (/clear, a screen following main): its stack and chip order go with it. */
export function renameSession(from: string, to: string) {
  const s = useWinCtl.getState();
  if (from === to || (!(from in s.stack) && !(from in s.mins))) return;
  const move = (r: Record<string, string[]>) => { if (!(from in r)) return r; const { [from]: xs, ...rest } = r; return { ...rest, [to]: xs }; };
  useWinCtl.setState({ stack: move(s.stack), mins: move(s.mins) });
}

/** Note that a spot was just minimized (its chip goes last in the bar). */
export function noteMinimized(sessionId: string, spotId: string) {
  useWinCtl.setState((s) => ({ mins: { ...s.mins, [sessionId]: moveLast(s.mins[sessionId], spotId) } }));
}

/**
 * Each floating spot's place in the stack, 0 at the back. Spots this page hasn't stacked yet (after a reload) keep their
 * order in the layout, the active one on top of them; spots this page brought in front come after, in that order. Ids
 * that have gone are left out.
 */
export function stackRanks(order: string[] | undefined, floatIds: string[], activeSpot?: string): Map<string, number> {
  const have = new Set(floatIds);
  const stacked = (order ?? []).filter((id) => have.has(id));
  const known = new Set(stacked);
  const rest = floatIds.filter((id) => !known.has(id));
  const ai = activeSpot ? rest.indexOf(activeSpot) : -1;
  if (ai >= 0) rest.push(...rest.splice(ai, 1));
  return new Map([...rest, ...stacked].map((id, i) => [id, i]));
}

/** The minimized spots in chip order: those this page minimized in that order, after the rest in layout order. */
export function chipOrder(mins: string[] | undefined, minimizedIds: string[]): string[] {
  const have = new Set(minimizedIds);
  const noted = (mins ?? []).filter((id) => have.has(id));
  const known = new Set(noted);
  return [...minimizedIds.filter((id) => !known.has(id)), ...noted];
}

/** A float's z-index: 30 plus its place in the stack (at most 18), so a maximized docked window (29) stays under every
 *  float and the snap preview (52), the dragged float (53), the dock guide (55, 56) and the labels (60) stay above. */
export const floatZ = (rank: number) => 30 + Math.max(0, Math.min(18, rank));
