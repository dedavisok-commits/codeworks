/**
 * Pure element operations for the Design board (Excalidraw 0.18 scenes): style changes, align / distribute, z-order,
 * group / ungroup, lock, duplicate, delete, frames in reading order, image placement and the presenter's helpers.
 *
 * Rules every operation follows (so Excalidraw's undo history and CodeWorks' autosave both notice the change):
 * - takes the FULL element list (getSceneElementsIncludingDeleted) and returns a new full list for updateScene;
 * - a changed element is a new object with version + 1, a new versionNonce and `updated` set (Excalidraw's newElementWith);
 *   untouched elements keep their identity;
 * - elements that change place in the z-order get valid fractional indices (Excalidraw validates them in dev builds);
 * - mirrors Excalidraw's own actions (actionAlign, distribute, zindex, actionGroup, actionDuplicateSelection,
 *   actionDeleteSelected, actionProperties) closely, because the public API has no way to run those actions.
 * Nothing here imports the Excalidraw runtime: the module is cheap to load and unit-tested in jsdom.
 */
import type {
  Arrowhead, ExcalidrawArrowElement, ExcalidrawElement, ExcalidrawFrameLikeElement, ExcalidrawTextElement, FillStyle,
  FractionalIndex, StrokeStyle, TextAlign, VerticalAlign,
} from '@excalidraw/excalidraw/element/types';
import type { AppState } from '@excalidraw/excalidraw/types';
// The exact library (and version, 3.2.0) Excalidraw 0.18.1 uses for its element indices; hoisted from its dependencies.
import { generateNKeysBetween } from 'fractional-indexing';

export type El = ExcalidrawElement;
export type Ids = ReadonlySet<string>;
export type Delta = readonly [number, number];
type Writable<T> = { -readonly [K in keyof T]: T[K] };
type Patch = Record<string, unknown>;

/* ------------------------------------------------------------------ basics */

export const randomInt = (): number => Math.floor(Math.random() * 2 ** 31);

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';
/** A 21-character random id, like Excalidraw's nanoid ids. */
export function randomId(): string {
  const bytes = new Uint8Array(21);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let s = '';
  for (const b of bytes) s += ID_CHARS[b & 63];
  return s;
}

/** A changed copy of an element: version + 1, new versionNonce, `updated` = now (Excalidraw's newElementWith). */
export function bump<T extends El>(el: T, updates: Partial<Writable<T>> | Patch = {}): T {
  return { ...el, ...updates, version: el.version + 1, versionNonce: randomInt(), updated: Date.now() } as T;
}

export const byId = (elements: readonly El[]): Map<string, El> => new Map(elements.map((e) => [e.id, e]));
export const isFrameLike = (el: El): el is ExcalidrawFrameLikeElement => el.type === 'frame' || el.type === 'magicframe';
export const isText = (el: El): el is ExcalidrawTextElement => el.type === 'text';
export const isArrow = (el: El): el is ExcalidrawArrowElement => el.type === 'arrow';
export const isBoundText = (el: El): boolean => isText(el) && !!el.containerId;
export const boundTextIdOf = (el: El): string | null => el.boundElements?.find((b) => b.type === 'text')?.id ?? null;
const toRecord = (ids: Iterable<string>): Record<string, true> => Object.fromEntries([...ids].map((id) => [id, true as const]));

function findLastIndex<T>(arr: readonly T[], pred: (x: T) => boolean, from = arr.length - 1): number {
  for (let i = Math.min(from, arr.length - 1); i >= 0; i--) if (pred(arr[i])) return i;
  return -1;
}
function findIndexFrom<T>(arr: readonly T[], pred: (x: T) => boolean, from = 0): number {
  for (let i = Math.max(0, from); i < arr.length; i++) if (pred(arr[i])) return i;
  return -1;
}

/* Which style properties an element type has (Excalidraw's comparisons.ts). */
const typeIn = (...types: string[]) => (t: string) => types.includes(t);
export const hasStrokeColor = (t: string) => t !== 'image' && t !== 'frame' && t !== 'magicframe';
export const hasBackground = typeIn('rectangle', 'iframe', 'embeddable', 'ellipse', 'diamond', 'line', 'freedraw');
export const hasStrokeWidth = typeIn('rectangle', 'iframe', 'embeddable', 'ellipse', 'diamond', 'freedraw', 'arrow', 'line');
export const hasStrokeStyle = typeIn('rectangle', 'iframe', 'embeddable', 'ellipse', 'diamond', 'arrow', 'line');
export const canChangeRoundness = typeIn('rectangle', 'iframe', 'embeddable', 'line', 'diamond', 'image');
const usesAdaptiveRadius = typeIn('rectangle', 'embeddable', 'iframe', 'image');
/** Excalidraw ROUNDNESS.PROPORTIONAL_RADIUS / ADAPTIVE_RADIUS. */
export const ROUNDNESS_PROPORTIONAL = 2;
export const ROUNDNESS_ADAPTIVE = 3;

/* ------------------------------------------------------------------ selection */

/** The live (non-deleted) selected ids. */
export function liveSelection(elements: readonly El[], selectedElementIds: Readonly<Record<string, boolean>>): Set<string> {
  const out = new Set<string>();
  for (const el of elements) if (!el.isDeleted && selectedElementIds[el.id]) out.add(el.id);
  return out;
}

/** ids plus the text bound inside each of those containers (Excalidraw's includeBoundTextElement). */
export function withBoundText(elements: readonly El[], ids: Ids): Set<string> {
  const out = new Set(ids);
  for (const el of elements) if (!el.isDeleted && isText(el) && el.containerId && ids.has(el.containerId)) out.add(el.id);
  return out;
}

/** ids plus everything inside each selected frame (Excalidraw's includeElementsInFrames). */
export function withFrameChildren(elements: readonly El[], ids: Ids): Set<string> {
  const frames = new Set(elements.filter((e) => !e.isDeleted && ids.has(e.id) && isFrameLike(e)).map((e) => e.id));
  const out = new Set(ids);
  if (frames.size) for (const el of elements) if (!el.isDeleted && el.frameId && frames.has(el.frameId)) out.add(el.id);
  return out;
}

/* ------------------------------------------------------------------ geometry */

export interface Box { minX: number; minY: number; maxX: number; maxY: number }

/** Axis-aligned bounds of an element in scene coordinates (points for lines/arrows/freedraw, rotation included). */
export function boundsOf(el: El): Box {
  let x1 = 0, y1 = 0, x2 = el.width, y2 = el.height;
  if ((el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw') && el.points.length) {
    x1 = Infinity; y1 = Infinity; x2 = -Infinity; y2 = -Infinity;
    for (const p of el.points) {
      if (p[0] < x1) x1 = p[0];
      if (p[0] > x2) x2 = p[0];
      if (p[1] < y1) y1 = p[1];
      if (p[1] > y2) y2 = p[1];
    }
  }
  x1 += el.x; x2 += el.x; y1 += el.y; y2 += el.y;
  if (!el.angle) return { minX: x1, minY: y1, maxX: x2, maxY: y2 };
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, cos = Math.cos(el.angle), sin = Math.sin(el.angle);
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [px, py] of [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]) {
    const rx = cx + (px - cx) * cos - (py - cy) * sin;
    const ry = cy + (px - cx) * sin + (py - cy) * cos;
    box.minX = Math.min(box.minX, rx); box.maxX = Math.max(box.maxX, rx);
    box.minY = Math.min(box.minY, ry); box.maxY = Math.max(box.maxY, ry);
  }
  return box;
}

export function commonBox(els: readonly El[]): Box {
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const el of els) {
    const b = boundsOf(el);
    box.minX = Math.min(box.minX, b.minX); box.minY = Math.min(box.minY, b.minY);
    box.maxX = Math.max(box.maxX, b.maxX); box.maxY = Math.max(box.maxY, b.maxY);
  }
  return box;
}

export const overlaps = (a: Box, b: Box): boolean => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

/* ------------------------------------------------------------------ fractional indices */

function indicesValid(arr: readonly El[]): boolean {
  for (let i = 0; i < arr.length; i++) {
    const cur = arr[i].index;
    if (!cur) return false;
    if (i > 0 && !((arr[i - 1].index as string) < cur)) return false;
  }
  return true;
}

/**
 * New fractional indices for the `moved` elements, which sit in their new array positions while everything else kept
 * its relative order (so the others' indices stay valid). Falls back to renumbering the whole scene if the existing
 * indices were already broken. Elements that get a new index are bumped.
 */
export function syncIndices(arr: readonly El[], moved: Ids): El[] {
  try {
    const out = arr.slice();
    for (let i = 0; i < out.length;) {
      if (!moved.has(out[i].id)) { i++; continue; }
      let j = i;
      while (j < out.length && moved.has(out[j].id)) j++;
      const keys = generateNKeysBetween(i > 0 ? out[i - 1].index : null, j < out.length ? out[j].index : null, j - i);
      for (let k = i; k < j; k++) out[k] = bump(out[k], { index: keys[k - i] as FractionalIndex });
      i = j;
    }
    if (indicesValid(out)) return out;
  } catch { /* the existing indices were broken: renumber below */ }
  const keys = generateNKeysBetween(null, null, arr.length);
  return arr.map((e, k) => (e.index === keys[k] ? e : bump(e, { index: keys[k] as FractionalIndex })));
}

const sameOrder = (a: readonly El[], b: readonly El[]) => a.length === b.length && a.every((e, i) => e.id === b[i].id);

/* ------------------------------------------------------------------ moving */

/** The unit an element moves with at the current group-editing level: its outermost group there, or itself. */
function unitKey(el: El, editingGroupId: string | null): string {
  const g = el.groupIds;
  if (editingGroupId) {
    const i = g.indexOf(editingGroupId);
    if (i > 0) return g[i - 1];
    if (i === 0) return el.id;
  }
  return g.length ? g[g.length - 1] : el.id;
}

/**
 * The selection split into units that move together (Excalidraw's getMaximumGroups): a group or a single element,
 * each with the text bound inside it; a selected frame carries everything inside it.
 */
export function moveUnits(elements: readonly El[], ids: Ids, editingGroupId: string | null = null): El[][] {
  const map = byId(elements);
  const units = new Map<string, Map<string, El>>();
  const frames = new Set(elements.filter((e) => !e.isDeleted && ids.has(e.id) && isFrameLike(e)).map((e) => e.id));
  const add = (key: string, el: El | undefined) => {
    if (!el || el.isDeleted) return;
    let u = units.get(key);
    if (!u) units.set(key, (u = new Map()));
    u.set(el.id, el);
    const t = boundTextIdOf(el);
    if (t && !u.has(t)) add(key, map.get(t));
  };
  for (const el of elements) {
    if (el.isDeleted || !ids.has(el.id)) continue;
    if (isText(el) && el.containerId && ids.has(el.containerId)) continue; // travels with its container
    if (el.frameId && frames.has(el.frameId)) continue; // travels with its frame
    const key = unitKey(el, editingGroupId);
    add(key, el);
    if (isFrameLike(el)) for (const c of elements) if (c.frameId === el.id) add(key, c);
  }
  return [...units.values()].map((u) => [...u.values()]);
}

/** A unit's box: a frame's own edges when it holds a frame (children may overflow and are clipped), else all of it. */
function unitBox(unit: readonly El[]): Box {
  const frames = unit.filter(isFrameLike);
  return commonBox(frames.length ? frames : unit);
}

/** A simple orthogonal route (horizontal, vertical, horizontal) from (0,0) to `end`, for elbow arrows. */
export function elbowRoute(end: readonly [number, number]): Array<[number, number]> {
  if (!end[0] || !end[1]) return [[0, 0], [end[0], end[1]]];
  return [[0, 0], [end[0] / 2, 0], [end[0] / 2, end[1]], [end[0], end[1]]];
}

function sizeOfPoints(points: ReadonlyArray<readonly [number, number]>): { width: number; height: number } {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/** An arrow whose bound shapes moved: its bound ends follow (start by ds, end by de); the middle points stay put. */
export function shiftArrowEnds(a: ExcalidrawArrowElement, ds: Delta | null, de: Delta | null): ExcalidrawArrowElement {
  if (ds && de && ds[0] === de[0] && ds[1] === de[1]) return bump(a, { x: a.x + ds[0], y: a.y + ds[1] });
  let pts: Array<[number, number]> = a.points.map((p) => [p[0], p[1]]);
  let { x, y } = a;
  if (ds) {
    x += ds[0]; y += ds[1];
    for (let i = 1; i < pts.length; i++) { pts[i][0] -= ds[0]; pts[i][1] -= ds[1]; }
  }
  if (de) { const l = pts.length - 1; pts[l][0] += de[0]; pts[l][1] += de[1]; }
  const extra: Patch = {};
  if (a.elbowed) { // keep it orthogonal; Excalidraw re-routes it properly the next time either end is dragged
    pts = elbowRoute(pts[pts.length - 1]);
    Object.assign(extra, { fixedSegments: null, startIsSpecial: null, endIsSpecial: null });
  }
  return bump(a, { x, y, points: pts, ...sizeOfPoints(pts), ...extra } as Patch);
}

/**
 * Moves elements by their deltas. Arrows bound to moved shapes follow them (and their labels), and an element moved
 * completely off its frame leaves the frame (it would be clipped out of sight otherwise).
 */
export function translate(elements: readonly El[], deltas: ReadonlyMap<string, Delta>): El[] {
  const out = elements.map((el) => {
    const d = deltas.get(el.id);
    return d && (d[0] || d[1]) && !el.isDeleted ? bump(el, { x: el.x + d[0], y: el.y + d[1] }) : el;
  });
  const labelMoves = new Map<string, Delta>();
  for (let i = 0; i < out.length; i++) {
    const a = out[i];
    if (a.isDeleted || !isArrow(a) || deltas.has(a.id)) continue;
    const ds = a.startBinding ? deltas.get(a.startBinding.elementId) ?? null : null;
    const de = a.endBinding ? deltas.get(a.endBinding.elementId) ?? null : null;
    if (!ds && !de) continue;
    out[i] = shiftArrowEnds(a, ds, de);
    const label = boundTextIdOf(a);
    if (label && !deltas.has(label)) labelMoves.set(label, [((ds?.[0] ?? 0) + (de?.[0] ?? 0)) / 2, ((ds?.[1] ?? 0) + (de?.[1] ?? 0)) / 2]);
  }
  for (let i = 0; i < out.length; i++) {
    const d = labelMoves.get(out[i].id);
    if (d) out[i] = bump(out[i], { x: out[i].x + d[0], y: out[i].y + d[1] });
  }
  const map = byId(out);
  for (let i = 0; i < out.length; i++) {
    const el = out[i];
    if (el === elements[i] || !el.frameId || el.isDeleted || !deltas.has(el.id)) continue;
    const frame = map.get(el.frameId);
    if (frame && !frame.isDeleted && !overlaps(boundsOf(el), boundsOf(frame))) out[i] = { ...el, frameId: null };
  }
  return out;
}

export type Alignment = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';

/** Aligns the selected units to the edge or centre of the selection (Excalidraw's alignElements). */
export function alignSelection(elements: readonly El[], ids: Ids, how: Alignment, editingGroupId: string | null = null): El[] {
  const units = moveUnits(elements, ids, editingGroupId);
  if (units.length < 2) return elements.slice();
  const boxes = units.map(unitBox);
  const all: Box = {
    minX: Math.min(...boxes.map((b) => b.minX)), minY: Math.min(...boxes.map((b) => b.minY)),
    maxX: Math.max(...boxes.map((b) => b.maxX)), maxY: Math.max(...boxes.map((b) => b.maxY)),
  };
  const deltas = new Map<string, Delta>();
  units.forEach((u, i) => {
    const b = boxes[i];
    let dx = 0, dy = 0;
    if (how === 'left') dx = all.minX - b.minX;
    else if (how === 'right') dx = all.maxX - b.maxX;
    else if (how === 'centerX') dx = (all.minX + all.maxX) / 2 - (b.minX + b.maxX) / 2;
    else if (how === 'top') dy = all.minY - b.minY;
    else if (how === 'bottom') dy = all.maxY - b.maxY;
    else dy = (all.minY + all.maxY) / 2 - (b.minY + b.maxY) / 2;
    if (dx || dy) for (const el of u) deltas.set(el.id, [dx, dy]);
  });
  return translate(elements, deltas);
}

/**
 * Spaces the selected units evenly along an axis (Excalidraw's distributeElements): equal gaps between them, the
 * outermost ones staying put; when they overlap too much for gaps, their centres are spread evenly instead.
 */
export function distributeSelection(elements: readonly El[], ids: Ids, axis: 'x' | 'y', editingGroupId: string | null = null): El[] {
  const units = moveUnits(elements, ids, editingGroupId);
  if (units.length < 3) return elements.slice();
  const [lo, hi] = axis === 'x' ? (['minX', 'maxX'] as const) : (['minY', 'maxY'] as const);
  const items = units.map((u) => ({ u, b: unitBox(u) }));
  const mid = (b: Box) => (b[lo] + b[hi]) / 2;
  items.sort((p, q) => mid(p.b) - mid(q.b));
  const start = Math.min(...items.map((i) => i.b[lo])), end = Math.max(...items.map((i) => i.b[hi]));
  const span = items.reduce((s, i) => s + (i.b[hi] - i.b[lo]), 0);
  const gap = (end - start - span) / (items.length - 1);
  const deltas = new Map<string, Delta>();
  const set = (u: El[], d: number) => { if (d) for (const el of u) deltas.set(el.id, axis === 'x' ? [d, 0] : [0, d]); };
  if (gap >= 0) {
    let pos = start;
    for (const { u, b } of items) { set(u, pos - b[lo]); pos += b[hi] - b[lo] + gap; }
  } else {
    const first = mid(items[0].b), step = (mid(items[items.length - 1].b) - first) / (items.length - 1);
    items.forEach(({ u, b }, i) => set(u, first + i * step - mid(b)));
  }
  return translate(elements, deltas);
}

/* ------------------------------------------------------------------ z-order (Excalidraw's zindex.ts) */

export type ZOrder = 'forward' | 'backward' | 'front' | 'back';
type Dir = 'left' | 'right';

const isOfFrame = (el: El, frameId: string) => el.frameId === frameId || el.id === frameId;

function frameRange(arr: readonly El[], frameId: string): El[] {
  let a = -1, b = -1;
  arr.forEach((e, i) => { if (isOfFrame(e, frameId)) { if (a === -1) a = i; b = i; } });
  return a === -1 ? [] : arr.slice(a, b + 1);
}

/** A neighbour that is a container or bound text: step over the pair together. */
function bindingAware(next: El, arr: readonly El[], dir: Dir): number | undefined {
  let other: El | undefined;
  if (isText(next) && next.containerId) other = arr.find((e) => e.id === next.containerId);
  else {
    const t = next.boundElements?.find((b) => b.type !== 'arrow')?.id;
    if (t) other = arr.find((e) => e.id === t);
  }
  if (!other) return undefined;
  const a = arr.indexOf(other), b = arr.indexOf(next);
  return dir === 'left' ? Math.min(a, b) : Math.max(a, b);
}

function targetIndex(arr: readonly El[], boundary: number, dir: Dir, containingFrame: string | null, editingGroupId: string | null): number {
  const source = arr[boundary];
  const ok = (el: El) => !el.isDeleted && (containingFrame ? el.frameId === containingFrame : editingGroupId ? el.groupIds.includes(editingGroupId) : true);
  const cand = dir === 'left' ? findLastIndex(arr, ok, Math.max(0, boundary - 1)) : findIndexFrom(arr, ok, boundary + 1);
  const next = arr[cand];
  if (!next) return -1;
  if (editingGroupId) {
    if (source?.groupIds.join('') === next.groupIds.join('')) return bindingAware(next, arr, dir) ?? cand;
    if (!next.groupIds.includes(editingGroupId)) return -1;
  }
  if (!containingFrame && (next.frameId || isFrameLike(next))) {
    const range = frameRange(arr, next.frameId || next.id);
    return dir === 'left' ? arr.indexOf(range[0]) : arr.indexOf(range[range.length - 1]);
  }
  if (!next.groupIds.length) return bindingAware(next, arr, dir) ?? cand;
  const sibling = editingGroupId ? next.groupIds[next.groupIds.indexOf(editingGroupId) - 1] : next.groupIds[next.groupIds.length - 1];
  const inSibling = arr.filter((e) => e.groupIds.includes(sibling));
  if (inSibling.length) return dir === 'left' ? arr.indexOf(inSibling[0]) : arr.indexOf(inSibling[inSibling.length - 1]);
  return cand;
}

function contiguousRuns(indices: number[]): number[][] {
  const runs: number[][] = [];
  for (const i of indices) {
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1] === i - 1) last.push(i); else runs.push([i]);
  }
  return runs;
}

function shiftByOne(elements: readonly El[], targets: Ids, dir: Dir, editingGroupId: string | null): El[] {
  let arr = elements.slice();
  const indices = arr.flatMap((e, i) => (targets.has(e.id) ? [i] : []));
  let runs = contiguousRuns(indices);
  if (dir === 'right') runs = runs.reverse();
  const selectedFrames = new Set(indices.filter((i) => isFrameLike(arr[i])).map((i) => arr[i].id));
  for (const run of runs) {
    const leading = run[0], trailing = run[run.length - 1];
    const boundary = dir === 'left' ? leading : trailing;
    const containingFrame = run.some((i) => arr[i].frameId && selectedFrames.has(arr[i].frameId!)) ? null : arr[boundary].frameId;
    const target = targetIndex(arr, boundary, dir, containingFrame, editingGroupId);
    if (target === -1 || target === boundary) continue;
    const moving = arr.slice(leading, trailing + 1);
    arr = dir === 'left'
      ? [...arr.slice(0, target), ...moving, ...arr.slice(target, leading), ...arr.slice(trailing + 1)]
      : [...arr.slice(0, leading), ...arr.slice(trailing + 1, target + 1), ...moving, ...arr.slice(target + 1)];
  }
  return arr;
}

function shiftToEnd(arr: readonly El[], dir: Dir, containingFrame: string | null, toMove: Ids, editingGroupId: string | null): El[] {
  const indices = arr.flatMap((e, i) => (toMove.has(e.id) ? [i] : []));
  if (!indices.length) return arr.slice();
  let leading: number, trailing: number;
  const groupEls = editingGroupId ? arr.filter((e) => e.groupIds.includes(editingGroupId)) : [];
  if (editingGroupId && !containingFrame && !groupEls.length) return arr.slice();
  if (dir === 'left') {
    leading = containingFrame ? arr.findIndex((e) => isOfFrame(e, containingFrame)) : editingGroupId ? arr.indexOf(groupEls[0]) : 0;
    trailing = indices[indices.length - 1];
  } else {
    trailing = containingFrame ? findLastIndex(arr, (e) => isOfFrame(e, containingFrame)) : editingGroupId ? arr.indexOf(groupEls[groupEls.length - 1]) : arr.length - 1;
    leading = indices[0];
  }
  if (leading === -1) leading = 0;
  const displaced: El[] = [];
  for (let i = leading; i <= trailing; i++) if (!toMove.has(arr[i].id)) displaced.push(arr[i]);
  const moving = indices.map((i) => arr[i]);
  return dir === 'left'
    ? [...arr.slice(0, leading), ...moving, ...displaced, ...arr.slice(trailing + 1)]
    : [...arr.slice(0, leading), ...displaced, ...moving, ...arr.slice(trailing + 1)];
}

/** To front / to back: elements inside a frame (whose frame is not selected) only go to the front/back of that frame. */
function shiftAllWithFrames(elements: readonly El[], targets: Ids, dir: Dir, editingGroupId: string | null): El[] {
  const fullFrames = new Set(elements.filter((e) => targets.has(e.id) && isFrameLike(e)).map((e) => e.id));
  const regular = new Set<string>();
  const inFrames = new Map<string, Set<string>>();
  for (const e of elements) {
    if (!targets.has(e.id)) continue;
    if (isFrameLike(e) || !e.frameId || fullFrames.has(e.frameId)) regular.add(e.id);
    else { let s = inFrames.get(e.frameId); if (!s) inFrames.set(e.frameId, (s = new Set())); s.add(e.id); }
  }
  let arr = elements.slice();
  for (const [frameId, ids] of inFrames) arr = shiftToEnd(arr, dir, frameId, ids, editingGroupId);
  return regular.size ? shiftToEnd(arr, dir, null, regular, editingGroupId) : arr;
}

/** Bring forward / send backward one step, or to the front / back (Excalidraw's zindex rules, frames and groups included). */
export function reorder(elements: readonly El[], ids: Ids, op: ZOrder, editingGroupId: string | null = null): El[] {
  const targets = withFrameChildren(elements, withBoundText(elements, ids));
  if (!targets.size) return elements.slice();
  const arr = op === 'forward' || op === 'backward'
    ? shiftByOne(elements, targets, op === 'backward' ? 'left' : 'right', editingGroupId)
    : shiftAllWithFrames(elements, targets, op === 'back' ? 'left' : 'right', editingGroupId);
  return sameOrder(elements, arr) ? elements.slice() : syncIndices(arr, targets);
}

/* ------------------------------------------------------------------ groups, lock, duplicate, delete */

export interface SelectionResult { elements: El[]; selectedElementIds: Record<string, true>; selectedGroupIds: Record<string, boolean> }

/** All of them already share a group (below the group being edited: inside it, everything shares that one). */
function allInSameGroup(els: readonly El[], editingGroupId: string | null): boolean {
  if (els.length < 2) return false;
  const g = els[0].groupIds;
  const at = editingGroupId ? g.indexOf(editingGroupId) : -1;
  return (at >= 0 ? g.slice(0, at) : g).some((id) => els.every((e) => e.groupIds.includes(id)));
}

/** Outermost groups (at the group-editing level) whose every live member is selected. */
export function fullySelectedGroups(elements: readonly El[], ids: Ids, editingGroupId: string | null = null): Record<string, boolean> {
  const members = new Map<string, El[]>();
  for (const e of elements) if (!e.isDeleted) for (const g of e.groupIds) { const m = members.get(g); if (m) m.push(e); else members.set(g, [e]); }
  const map = byId(elements);
  const out: Record<string, boolean> = {};
  for (const id of ids) {
    const el = map.get(id);
    if (!el || el.isDeleted) continue;
    const key = unitKey(el, editingGroupId);
    if (key !== el.id && (members.get(key) ?? []).every((m) => ids.has(m.id) || isBoundText(m))) out[key] = true;
  }
  return out;
}

/**
 * Can the selection be grouped? (Excalidraw's enableActionGroup, except that inside a group being edited a subset can be
 * grouped: Excalidraw refuses that because everything there shares the edited group.)
 */
export function canGroup(elements: readonly El[], ids: Ids, editingGroupId: string | null = null): boolean {
  const sel = elements.filter((e) => !e.isDeleted && withBoundText(elements, ids).has(e.id));
  const frames = new Set(sel.filter(isFrameLike).map((f) => f.id));
  return sel.length >= 2 && !allInSameGroup(sel, editingGroupId) && !sel.some((e) => e.frameId && frames.has(e.frameId));
}

/** Groups the selection under a new group id; its members become contiguous in the z-order (Excalidraw's actionGroup). */
export function groupSelection(elements: readonly El[], ids: Ids, editingGroupId: string | null = null, groupId = randomId()): SelectionResult | null {
  if (!canGroup(elements, ids, editingGroupId)) return null;
  const members = withBoundText(elements, ids);
  const live = elements.filter((e) => !e.isDeleted && members.has(e.id));
  const leaveFrames = new Set(live.map((e) => e.frameId ?? null)).size > 1; // grouping across frames takes them out
  const addTo = (g: readonly string[]) => {
    const at = editingGroupId ? g.indexOf(editingGroupId) : -1;
    const next = [...g];
    next.splice(at > -1 ? at : next.length, 0, groupId);
    return next;
  };
  let arr = elements.map((e) => (members.has(e.id) && !e.isDeleted
    ? bump(e, { groupIds: addTo(e.groupIds), ...(leaveFrames && e.frameId ? { frameId: null } : {}) })
    : e));
  const inGroup = new Set(live.map((e) => e.id));
  const last = findLastIndex(arr, (e) => inGroup.has(e.id));
  const group = arr.filter((e) => inGroup.has(e.id));
  const reordered = [...arr.slice(0, last + 1).filter((e) => !inGroup.has(e.id)), ...group, ...arr.slice(last + 1)];
  arr = sameOrder(arr, reordered) ? arr : syncIndices(reordered, inGroup);
  return { elements: arr, selectedElementIds: toRecord(live.filter((e) => !isBoundText(e)).map((e) => e.id)), selectedGroupIds: { [groupId]: true } };
}

/** Removes the selected groups (the outermost fully selected ones when Excalidraw did not record any). */
export function ungroupSelection(elements: readonly El[], ids: Ids, selectedGroupIds: Readonly<Record<string, boolean>> = {}, editingGroupId: string | null = null): SelectionResult | null {
  let groups = Object.keys(selectedGroupIds).filter((g) => selectedGroupIds[g]);
  if (!groups.length) groups = Object.keys(fullySelectedGroups(elements, ids, editingGroupId));
  if (!groups.length) return null;
  const drop = new Set(groups);
  const arr = elements.map((e) => (e.groupIds.some((g) => drop.has(g)) ? bump(e, { groupIds: e.groupIds.filter((g) => !drop.has(g)) }) : e));
  const map = byId(arr);
  const keep = new Set([...ids].filter((id) => { const el = map.get(id); return !!el && !el.isDeleted && !isBoundText(el); }));
  return { elements: arr, selectedElementIds: toRecord(keep), selectedGroupIds: fullySelectedGroups(arr, keep, editingGroupId) };
}

/** Locks the selection (and what is inside selected frames), or unlocks it when all of it is locked already. */
export function toggleLock(elements: readonly El[], ids: Ids): El[] | null {
  const targets = withFrameChildren(elements, ids);
  const sel = elements.filter((e) => !e.isDeleted && targets.has(e.id));
  if (!sel.length) return null;
  const lock = !sel.every((e) => e.locked);
  return elements.map((e) => (!e.isDeleted && targets.has(e.id) && e.locked !== lock ? bump(e, { locked: lock }) : e));
}

/** Unlocks every locked element and selects them (locked elements cannot be clicked, so this is how they come back). */
export function unlockAll(elements: readonly El[]): SelectionResult | null {
  const locked = elements.filter((e) => !e.isDeleted && e.locked);
  if (!locked.length) return null;
  const ids = new Set(locked.map((e) => e.id));
  return {
    elements: elements.map((e) => (ids.has(e.id) ? bump(e, { locked: false }) : e)),
    selectedElementIds: toRecord(locked.filter((e) => !isBoundText(e)).map((e) => e.id)),
    selectedGroupIds: fullySelectedGroups(elements, ids),
  };
}

/**
 * Copies the selection (with bound text and frame contents) `offset` px down-right, just above the originals in the
 * z-order. Groups, containers, arrow bindings and frames inside the copy point at the copies; bindings to things left
 * behind are dropped. The copies are selected.
 */
export function duplicateSelection(elements: readonly El[], ids: Ids, editingGroupId: string | null = null, offset = 10): SelectionResult | null {
  const sel = withFrameChildren(elements, withBoundText(elements, ids));
  const originals = elements.filter((e) => !e.isDeleted && sel.has(e.id));
  if (!originals.length) return null;
  const idMap = new Map(originals.map((e) => [e.id, randomId()]));
  const groupMap = new Map<string, string>();
  const newGroup = (g: string) => { let n = groupMap.get(g); if (!n) groupMap.set(g, (n = randomId())); return n; };
  const now = Date.now();
  const copies = originals.map((e) => {
    const editAt = editingGroupId ? e.groupIds.indexOf(editingGroupId) : -1;
    const copy: Patch = {
      ...e,
      id: idMap.get(e.id)!,
      x: e.x + offset, y: e.y + offset,
      seed: randomInt(), version: 1, versionNonce: randomInt(), updated: now, index: null,
      groupIds: e.groupIds.map((g, i) => (editAt >= 0 && i >= editAt ? g : newGroup(g))),
      frameId: e.frameId && idMap.has(e.frameId) ? idMap.get(e.frameId)! : e.frameId,
    };
    const bound = (e.boundElements ?? []).filter((b) => idMap.has(b.id)).map((b) => ({ ...b, id: idMap.get(b.id)! }));
    copy.boundElements = bound.length ? bound : null;
    if (isText(e)) copy.containerId = e.containerId && idMap.has(e.containerId) ? idMap.get(e.containerId)! : null;
    if (isArrow(e) || e.type === 'line') {
      const l = e as ExcalidrawArrowElement;
      copy.startBinding = l.startBinding && idMap.has(l.startBinding.elementId) ? { ...l.startBinding, elementId: idMap.get(l.startBinding.elementId)! } : null;
      copy.endBinding = l.endBinding && idMap.has(l.endBinding.elementId) ? { ...l.endBinding, elementId: idMap.get(l.endBinding.elementId)! } : null;
    }
    return copy as unknown as El;
  });
  const last = findLastIndex(elements, (e) => sel.has(e.id) && !e.isDeleted);
  const arr = syncIndices([...elements.slice(0, last + 1), ...copies, ...elements.slice(last + 1)], new Set(copies.map((c) => c.id)));
  const picked = [...ids].filter((id) => idMap.has(id)).map((id) => idMap.get(id)!);
  const pickedGroups = Object.fromEntries(Object.keys(fullySelectedGroups(elements, ids, editingGroupId)).filter((g) => groupMap.has(g)).map((g) => [groupMap.get(g)!, true]));
  const copyMap = byId(copies);
  return { elements: arr, selectedElementIds: toRecord(picked.filter((id) => !isBoundText(copyMap.get(id)!))), selectedGroupIds: pickedGroups };
}

/**
 * Deletes the selection with its bound text and frame contents (locked elements stay). Arrows that pointed at a deleted
 * shape stay where they are but come unbound; shapes forget deleted arrows and labels.
 */
export function deleteSelection(elements: readonly El[], ids: Ids): El[] | null {
  const sel = withFrameChildren(elements, withBoundText(elements, ids));
  const del = new Set(elements.filter((e) => !e.isDeleted && !e.locked && sel.has(e.id)).map((e) => e.id));
  if (!del.size) return null;
  return elements.map((e) => {
    if (del.has(e.id)) return bump(e, { isDeleted: true });
    if (e.isDeleted) return e;
    const patch: Patch = {};
    if (isArrow(e) || e.type === 'line') {
      const l = e as ExcalidrawArrowElement;
      if (l.startBinding && del.has(l.startBinding.elementId)) patch.startBinding = null;
      if (l.endBinding && del.has(l.endBinding.elementId)) patch.endBinding = null;
    }
    if (e.boundElements?.some((b) => del.has(b.id))) {
      const rest = e.boundElements.filter((b) => !del.has(b.id));
      patch.boundElements = rest.length ? rest : null;
    }
    if (isText(e) && e.containerId && del.has(e.containerId)) patch.containerId = null;
    if (e.frameId && del.has(e.frameId)) patch.frameId = null;
    return Object.keys(patch).length ? bump(e, patch) : e;
  });
}

/* ------------------------------------------------------------------ style */

export interface StyleValues {
  strokeColor: string;
  backgroundColor: string;
  fillStyle: FillStyle;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  roughness: number;
  roundness: 'sharp' | 'round';
  opacity: number;
  fontSize: number;
  fontFamily: number;
  textAlign: TextAlign;
  verticalAlign: VerticalAlign;
  startArrowhead: Arrowhead | null;
  endArrowhead: Arrowhead | null;
  arrowType: 'sharp' | 'round' | 'elbow';
}
export type StyleKey = keyof StyleValues;
export type StylePatch = Partial<StyleValues>;
export const STYLE_KEYS: readonly StyleKey[] = [
  'strokeColor', 'backgroundColor', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'roundness', 'opacity',
  'fontSize', 'fontFamily', 'textAlign', 'verticalAlign', 'startArrowhead', 'endArrowhead', 'arrowType',
];

/** Excalidraw font families: the four it offers, then the legacy ones still found in older boards. */
export const FONTS: ReadonlyArray<{ id: number; css: string; label: string; offered: boolean; lineHeight: number }> = [
  { id: 5, css: 'Excalifont', label: 'Hand-drawn', offered: true, lineHeight: 1.25 },
  { id: 6, css: 'Nunito', label: 'Normal', offered: true, lineHeight: 1.35 },
  { id: 8, css: 'Comic Shanns', label: 'Code', offered: true, lineHeight: 1.25 },
  { id: 7, css: 'Lilita One', label: 'Headline', offered: true, lineHeight: 1.15 },
  { id: 1, css: 'Virgil', label: 'Virgil (old hand-drawn)', offered: false, lineHeight: 1.25 },
  { id: 2, css: 'Helvetica', label: 'Helvetica (old)', offered: false, lineHeight: 1.15 },
  { id: 3, css: 'Cascadia', label: 'Cascadia (old code)', offered: false, lineHeight: 1.2 },
  { id: 9, css: 'Liberation Sans', label: 'Liberation Sans', offered: false, lineHeight: 1.15 },
];
export const fontById = (id: number) => FONTS.find((f) => f.id === id);
/** Excalidraw's S / M / L / XL text sizes. */
export const FONT_SIZES = [{ label: 'S', size: 16 }, { label: 'M', size: 20 }, { label: 'L', size: 28 }, { label: 'XL', size: 36 }] as const;
export const ARROWHEADS: ReadonlyArray<{ value: Arrowhead | null; label: string }> = [
  { value: null, label: 'None' }, { value: 'arrow', label: 'Arrow' }, { value: 'triangle', label: 'Triangle' },
  { value: 'triangle_outline', label: 'Triangle (outline)' }, { value: 'bar', label: 'Bar' }, { value: 'dot', label: 'Dot' },
  { value: 'circle', label: 'Circle' }, { value: 'circle_outline', label: 'Circle (outline)' }, { value: 'diamond', label: 'Diamond' },
  { value: 'diamond_outline', label: 'Diamond (outline)' }, { value: 'crowfoot_one', label: 'One (crow\'s foot)' },
  { value: 'crowfoot_many', label: 'Many (crow\'s foot)' }, { value: 'crowfoot_one_or_many', label: 'One or many (crow\'s foot)' },
];

interface Prop {
  /** Applies to this element (also decides whether the control shows for a selection). */
  applies(el: El): boolean;
  read(el: El): unknown;
  /** The element changes for value v, or null when this element cannot take it. */
  write(el: El, v: never): Patch | null;
  /** Also applies to the text bound inside selected containers. */
  boundText: boolean;
  current?: keyof AppState;
}
const plain = (key: StyleKey, applies: (el: El) => boolean, boundText: boolean, current?: keyof AppState): Prop => ({
  applies, boundText, current, read: (el) => (el as unknown as Patch)[key], write: (_el, v) => ({ [key]: v }),
});
const notFrame = (el: El) => !isFrameLike(el);
const PROPS: Record<StyleKey, Prop> = {
  strokeColor: plain('strokeColor', (el) => hasStrokeColor(el.type), true, 'currentItemStrokeColor'),
  backgroundColor: plain('backgroundColor', (el) => hasBackground(el.type), false, 'currentItemBackgroundColor'),
  fillStyle: plain('fillStyle', (el) => hasBackground(el.type), false, 'currentItemFillStyle'),
  strokeWidth: plain('strokeWidth', (el) => hasStrokeWidth(el.type), false, 'currentItemStrokeWidth'),
  strokeStyle: plain('strokeStyle', (el) => hasStrokeStyle(el.type), false, 'currentItemStrokeStyle'),
  roughness: { ...plain('roughness', (el) => hasStrokeStyle(el.type), false, 'currentItemRoughness'), write: (_el, v: number) => ({ roughness: v, seed: randomInt() }) },
  roundness: {
    applies: (el) => canChangeRoundness(el.type), boundText: false, current: 'currentItemRoundness',
    read: (el) => (el.roundness ? 'round' : 'sharp'),
    write: (el, v: 'sharp' | 'round') => ({ roundness: v === 'round' ? { type: usesAdaptiveRadius(el.type) ? ROUNDNESS_ADAPTIVE : ROUNDNESS_PROPORTIONAL } : null }),
  },
  opacity: plain('opacity', notFrame, true, 'currentItemOpacity'),
  fontSize: plain('fontSize', isText, true, 'currentItemFontSize'),
  fontFamily: {
    ...plain('fontFamily', isText, true, 'currentItemFontFamily'),
    write: (_el, v: number) => ({ fontFamily: v, ...(fontById(v) ? { lineHeight: fontById(v)!.lineHeight } : {}) }),
  },
  textAlign: plain('textAlign', isText, true, 'currentItemTextAlign'),
  verticalAlign: plain('verticalAlign', (el) => isText(el) && !!el.containerId, true),
  startArrowhead: plain('startArrowhead', isArrow, false, 'currentItemStartArrowhead'),
  endArrowhead: plain('endArrowhead', isArrow, false, 'currentItemEndArrowhead'),
  arrowType: {
    applies: isArrow, boundText: false, current: 'currentItemArrowType',
    read: (el) => ((el as ExcalidrawArrowElement).elbowed ? 'elbow' : el.roundness ? 'round' : 'sharp'),
    // Turning an existing arrow INTO an elbow arrow needs Excalidraw's router; that one is left to Excalidraw's own menu.
    write: (el, v: 'sharp' | 'round' | 'elbow') => {
      if (v === 'elbow') return null;
      const elbowOff = (el as ExcalidrawArrowElement).elbowed ? { elbowed: false, fixedSegments: null, startIsSpecial: null, endIsSpecial: null } : {};
      return { roundness: v === 'round' ? { type: ROUNDNESS_PROPORTIONAL } : null, ...elbowOff };
    },
  },
};
/** Properties whose change moves or resizes text, so it has to be measured again. */
export const TEXT_LAYOUT_KEYS: ReadonlySet<StyleKey> = new Set(['fontSize', 'fontFamily', 'textAlign', 'verticalAlign']);

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The appState currentItem* changes for a patch, so the NEXT shapes are drawn in this style too. */
export function currentItemPatch(patch: StylePatch): Partial<AppState> {
  const out: Patch = {};
  for (const k of STYLE_KEYS) if (patch[k] !== undefined && PROPS[k].current) out[PROPS[k].current!] = patch[k];
  return out as Partial<AppState>;
}

export interface StyleResult {
  elements: El[];
  appState: Partial<AppState>;
  /** Text elements whose size or place must be measured again (font size, family, alignment changed). */
  remeasure: string[];
  /** Elements whose font size changed (their measured box is re-anchored the way Excalidraw does it). */
  resized: string[];
  changed: number;
}

/** Applies a style patch to the selection (Excalidraw's actionProperties rules), plus the currentItem* defaults. */
export function applyStyle(elements: readonly El[], ids: Ids, patch: StylePatch): StyleResult {
  const withText = withBoundText(elements, ids);
  const changes = new Map<string, Patch>();
  for (const key of STYLE_KEYS) {
    const v = patch[key];
    if (v === undefined) continue;
    const prop = PROPS[key];
    const targets = prop.boundText ? withText : ids;
    for (const el of elements) {
      if (el.isDeleted || !targets.has(el.id) || !prop.applies(el) || same(prop.read(el), v)) continue;
      const w = prop.write(el, v as never);
      if (w) changes.set(el.id, { ...changes.get(el.id), ...w });
    }
  }
  const remeasure: string[] = [], resized: string[] = [];
  const out = elements.map((e) => {
    const c = changes.get(e.id);
    if (!c) return e;
    if (isText(e) && Object.keys(c).some((k) => TEXT_LAYOUT_KEYS.has(k as StyleKey))) remeasure.push(e.id);
    if (isText(e) && 'fontSize' in c) resized.push(e.id);
    return bump(e, c);
  });
  return { elements: out, appState: currentItemPatch(patch), remeasure, resized, changed: changes.size };
}

/** Measured text: from Excalidraw's own text measurement (convertToExcalidrawElements), done in the browser. */
export interface TextMetrics {
  text: string;
  width: number;
  height: number;
  lineHeight?: number;
  /** Bound text: where it sits inside its container. */
  x?: number;
  y?: number;
  /** Bound text: the container's size after growing to fit the text. */
  container?: { width: number; height: number } | null;
}

/**
 * Puts measured text sizes into the scene. Free text whose font size changed keeps its anchor the way Excalidraw does
 * (left/centre/right edge by its alignment, vertical centre); other free text keeps its top-left corner. Bound text
 * takes its measured place, and its container grows when the text no longer fits.
 */
export function applyTextMetrics(elements: readonly El[], before: ReadonlyMap<string, El>, metrics: ReadonlyMap<string, TextMetrics>, resized: Ids = new Set()): El[] {
  const grow = new Map<string, { width: number; height: number }>();
  const out = elements.map((el) => {
    const m = metrics.get(el.id);
    if (!m || !isText(el) || el.isDeleted) return el;
    const prev = (before.get(el.id) ?? el) as ExcalidrawTextElement;
    const patch: Patch = { text: m.text, height: m.height };
    if (m.lineHeight) patch.lineHeight = m.lineHeight;
    if (el.containerId) {
      patch.width = m.width;
      if (m.x !== undefined) patch.x = m.x;
      if (m.y !== undefined) patch.y = m.y;
      if (m.container) grow.set(el.containerId, m.container);
    } else if (!el.autoResize) {
      patch.width = el.width; // fixed-width text wraps inside its box
    } else {
      patch.width = m.width;
      if (resized.has(el.id)) {
        patch.x = prev.textAlign === 'left' ? prev.x : prev.x + (prev.width - m.width) / (prev.textAlign === 'center' ? 2 : 1);
        patch.y = prev.y + (prev.height - m.height) / 2;
      }
    }
    return bump(el, patch);
  });
  if (!grow.size) return out;
  return out.map((el) => {
    const g = grow.get(el.id);
    if (!g || el.type === 'arrow' || (Math.abs(g.width - el.width) < 0.01 && Math.abs(g.height - el.height) < 0.01)) return el;
    return bump(el, { width: Math.max(el.width, g.width), height: Math.max(el.height, g.height) });
  });
}

export interface StyleSummary {
  /** Selected (live) elements; 0 = nothing selected, the panel then edits the style of the NEXT shapes. */
  count: number;
  /** Units that would move separately (groups count once): align needs 2, distribute 3. */
  units: number;
  /** Which controls apply (all of them with nothing selected). */
  applies: Record<StyleKey, boolean>;
  /** The common value of each property (null when mixed; arrowheads can also be null for "none": see `mixed`). */
  values: { [K in StyleKey]: StyleValues[K] | null };
  /** The selection mixes values for this property. */
  mixed: Record<StyleKey, boolean>;
  hasFrame: boolean;
  allLocked: boolean;
  lockedInScene: number;
  canGroup: boolean;
  canUngroup: boolean;
  /** The selection includes an arrow that is not an elbow arrow (it cannot be turned into one here). */
  hasNonElbowArrow: boolean;
  /** With nothing selected and a drawing tool active: that tool (the controls are then the ones it uses). */
  tool: string | null;
}

/** Drawing tools that make elements of the same type. */
const SHAPE_TOOLS = new Set(['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'frame', 'image']);

function defaultsFrom(appState: Partial<AppState>): StyleValues {
  return {
    strokeColor: appState.currentItemStrokeColor ?? '#1e1e1e',
    backgroundColor: appState.currentItemBackgroundColor ?? 'transparent',
    fillStyle: appState.currentItemFillStyle ?? 'solid',
    strokeWidth: appState.currentItemStrokeWidth ?? 2,
    strokeStyle: appState.currentItemStrokeStyle ?? 'solid',
    roughness: appState.currentItemRoughness ?? 1,
    roundness: appState.currentItemRoundness ?? 'round',
    opacity: appState.currentItemOpacity ?? 100,
    fontSize: appState.currentItemFontSize ?? 20,
    fontFamily: appState.currentItemFontFamily ?? 5,
    textAlign: appState.currentItemTextAlign ?? 'left',
    verticalAlign: 'middle',
    startArrowhead: appState.currentItemStartArrowhead ?? null,
    endArrowhead: appState.currentItemEndArrowhead === undefined ? 'arrow' : appState.currentItemEndArrowhead,
    arrowType: appState.currentItemArrowType ?? 'round',
  };
}

/** What the style panel shows for the current selection (or for new shapes when nothing is selected). */
export function readStyle(elements: readonly El[], appState: Partial<AppState>): StyleSummary {
  const ids = liveSelection(elements, appState.selectedElementIds ?? {});
  const defaults = defaultsFrom(appState);
  const applies = {} as Record<StyleKey, boolean>;
  const values = {} as Record<StyleKey, unknown>;
  const mixed = Object.fromEntries(STYLE_KEYS.map((k) => [k, false])) as Record<StyleKey, boolean>;
  const lockedInScene = elements.filter((e) => !e.isDeleted && e.locked).length;
  if (!ids.size) {
    const tool = appState.activeTool?.type ?? null;
    const probe = tool && SHAPE_TOOLS.has(tool) ? ({ type: tool, containerId: null, elbowed: false } as unknown as El) : null;
    for (const k of STYLE_KEYS) { applies[k] = probe ? PROPS[k].applies(probe) : true; values[k] = defaults[k]; }
    return {
      count: 0, units: 0, applies, values: values as StyleSummary['values'], mixed, hasFrame: false, allLocked: false, lockedInScene,
      canGroup: false, canUngroup: false, hasNonElbowArrow: false, tool: probe ? tool : null,
    };
  }
  const withText = withBoundText(elements, ids);
  for (const k of STYLE_KEYS) {
    const prop = PROPS[k];
    const targets = prop.boundText ? withText : ids;
    const relevant = elements.filter((e) => !e.isDeleted && targets.has(e.id) && prop.applies(e));
    applies[k] = relevant.length > 0;
    if (!relevant.length) { values[k] = defaults[k]; continue; }
    const first = prop.read(relevant[0]);
    mixed[k] = !relevant.every((e) => same(prop.read(e), first));
    values[k] = mixed[k] ? null : first;
  }
  const sel = elements.filter((e) => !e.isDeleted && ids.has(e.id));
  return {
    count: ids.size,
    units: moveUnits(elements, ids, appState.editingGroupId ?? null).length,
    applies,
    values: values as StyleSummary['values'],
    mixed,
    hasFrame: sel.some(isFrameLike),
    allLocked: sel.every((e) => e.locked),
    lockedInScene,
    canGroup: canGroup(elements, ids, appState.editingGroupId ?? null),
    canUngroup: Object.values(appState.selectedGroupIds ?? {}).some(Boolean) || Object.keys(fullySelectedGroups(elements, ids, appState.editingGroupId ?? null)).length > 0,
    hasNonElbowArrow: sel.some((e) => isArrow(e) && !e.elbowed),
    tool: null,
  };
}

/* ------------------------------------------------------------------ frames */

/** Items in reading order: rows top to bottom (an item joins a row when its top is above the row's first item's middle), each row left to right. */
export function readingOrder<T extends { x: number; y: number; width: number; height: number }>(items: readonly T[]): T[] {
  const sorted = items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: T[][] = [];
  let anchor: T | null = null;
  for (const it of sorted) {
    if (anchor && it.y < anchor.y + anchor.height / 2) rows[rows.length - 1].push(it);
    else { rows.push([it]); anchor = it; }
  }
  return rows.flatMap((r) => r.sort((a, b) => a.x - b.x || a.y - b.y));
}

/** The board's live frames (frame and AI frame elements) in reading order. */
export function framesInOrder(elements: readonly El[]): ExcalidrawFrameLikeElement[] {
  return readingOrder(elements.filter((e): e is ExcalidrawFrameLikeElement => !e.isDeleted && isFrameLike(e)));
}

/** A frame's display name: its own, else "Frame 3" (by reading position). */
export function frameLabel(frame: { name: string | null; type: string }, index: number): string {
  return frame.name?.trim() || `${frame.type === 'magicframe' ? 'AI frame' : 'Frame'} ${index + 1}`;
}

/** Live elements inside a frame. */
export function frameChildren(elements: readonly El[], frameId: string): El[] {
  return elements.filter((e) => !e.isDeleted && e.frameId === frameId);
}

/** Changes whenever anything that shows inside the frame changes (cheap enough to compute on every scene change). */
export function frameSignature(elements: readonly El[], frame: El): string {
  const box = boundsOf(frame);
  let n = 0, sum = 0;
  for (const e of elements) {
    if (e.isDeleted || e.id === frame.id) continue;
    if (e.frameId === frame.id || overlaps(boundsOf(e), box)) { n++; sum += e.version * 31 + (e.versionNonce % 997); }
  }
  return `${frame.id}:${frame.version}:${n}:${sum}`;
}

/** Renames a frame (empty name = back to the default label). */
export function renameFrame(elements: readonly El[], frameId: string, name: string): El[] {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 120);
  return elements.map((e) => (e.id === frameId && isFrameLike(e) && (e.name ?? '') !== clean ? bump(e, { name: clean || null }) : e));
}

/** The topmost live frame that wholly contains `box` (what Excalidraw would put a new element into), or null. */
export function frameContaining(elements: readonly El[], box: Box): ExcalidrawFrameLikeElement | null {
  for (let i = elements.length - 1; i >= 0; i--) {
    const f = elements[i];
    if (f.isDeleted || !isFrameLike(f)) continue;
    const b = boundsOf(f);
    if (box.minX >= b.minX && box.maxX <= b.maxX && box.minY >= b.minY && box.maxY <= b.maxY) return f;
  }
  return null;
}

/**
 * Adds a new element: on top of everything, or, when it belongs to a frame, just below that frame element (where
 * Excalidraw keeps a frame's children). It gets a valid fractional index.
 */
export function insertElement(elements: readonly El[], el: El): El[] {
  const fresh = { ...el, index: null } as unknown as El;
  const at = el.frameId ? elements.findIndex((e) => e.id === el.frameId) : -1;
  const arr = at >= 0 ? [...elements.slice(0, at), fresh, ...elements.slice(at)] : [...elements, fresh];
  return syncIndices(arr, new Set([el.id]));
}

/* ------------------------------------------------------------------ images */

/** Fits an image inside maxW x maxH, keeping its aspect ratio and never enlarging it. */
export function fitWithin(w: number, h: number, maxW = 900, maxH = 1200): { width: number; height: number } {
  if (!(w > 0 && h > 0)) return { width: Math.min(maxW, 400), height: Math.min(maxH, 300) };
  const s = Math.min(1, maxW / w, maxH / h);
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** Size to re-encode an image to before it goes into the board file (null = small enough already). */
export function downscaleSize(w: number, h: number, maxSide = 1920): { width: number; height: number } | null {
  if (!(w > 0 && h > 0) || Math.max(w, h) <= maxSide) return null;
  const s = maxSide / Math.max(w, h);
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** The scene point at the centre of the visible canvas. */
export function viewportCenter(st: { scrollX: number; scrollY: number; width: number; height: number; zoom: { value: number } }): { x: number; y: number } {
  const z = st.zoom?.value || 1;
  return { x: st.width / 2 / z - st.scrollX, y: st.height / 2 / z - st.scrollY };
}

/** "3.4 MB" style sizes. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** A download file name such as "Login flow - Step 1.png". */
export function downloadName(board: string, part: string, ext: string): string {
  const clean = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const base = [clean(board), clean(part)].filter(Boolean).join(' - ').slice(0, 120) || 'board';
  return `${base}.${ext}`;
}

/* ------------------------------------------------------------------ presenter */

export type SlideAction = 'next' | 'prev' | 'first' | 'last' | 'close' | 'laser' | 'background' | 'fullscreen' | 'overview';

/** What a key does in presentation mode (null = not ours). Modifier chords are left to the browser. */
export function slideAction(e: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): SlideAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case 'ArrowRight': case 'ArrowDown': case 'PageDown': case 'Enter': case 'n': case 'N': return 'next';
    case ' ': case 'Spacebar': return e.shiftKey ? 'prev' : 'next';
    case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace': case 'p': case 'P': return 'prev';
    case 'Home': return 'first';
    case 'End': return 'last';
    case 'Escape': return 'close';
    case 'l': case 'L': return 'laser';
    case 'b': case 'B': case 'w': case 'W': return 'background';
    case 'f': case 'F': return 'fullscreen';
    case 'g': case 'G': case 'o': case 'O': return 'overview';
    default: return null;
  }
}

export const clampSlide = (i: number, n: number): number => (n <= 0 ? 0 : Math.min(n - 1, Math.max(0, Math.round(i))));

export interface TrailPoint { x: number; y: number; t: number }
export const LASER_LIFE_MS = 900;

/** Laser trail points still alive at `now`. */
export const pruneTrail = (pts: readonly TrailPoint[], now: number, life = LASER_LIFE_MS): TrailPoint[] => pts.filter((p) => now - p.t < life);

/** The trail as segments to stroke: the newest part is widest and opaque, older parts thin out and fade. */
export function trailSegments(pts: readonly TrailPoint[], now: number, life = LASER_LIFE_MS, maxWidth = 8): Array<{ x1: number; y1: number; x2: number; y2: number; alpha: number; width: number }> {
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const k = 1 - Math.min(1, Math.max(0, now - b.t) / life);
    if (k <= 0) continue;
    out.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, alpha: k, width: Math.max(1, maxWidth * k) });
  }
  return out;
}
