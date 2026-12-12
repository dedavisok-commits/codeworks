import { create } from 'zustand';
import type { PickWait } from '../browserRequests';

/**
 * Before / after (server/src/services/beforeAfter.ts): what a window's comparison is, how two pictures are compared,
 * and the message 'Not yet' puts in the message box. The pictures are taken by CodeWorks' own browser on the server;
 * they are compared here, in the browser the owner looks at them in.
 */

/** One picture, as the server keeps it: its file in the session's uploads, the page, when, size in CSS pixels, scroll. */
export interface Snap { path: string; url: string; title: string; at: number; width: number; height: number; scroll: { x: number; y: number } }
/** A window's comparison (GET /api/compare). */
export interface CompareSummary {
  sessionId: string;
  kind: 'browser' | 'preview';
  from: 'pick' | 'snap';
  before: Snap;
  after: Snap | null;
  target?: { port: number; path: string; width: number; height: number };
}

/** A box on the pictures, in the after picture's own pixels. */
export interface Area { x: number; y: number; w: number; h: number }
/** Pixels as a canvas gives them (ImageData's shape): RGBA, 4 bytes each, row by row. */
export interface Pixels { width: number; height: number; data: ArrayLike<number> }

export interface DiffOptions {
  /** The grid the pictures are compared in, in pixels: a cell with one changed pixel counts as changed. */
  cell: number;
  /** How far a colour channel (0 to 255) may move before the pixel counts as changed (smoothing of text edges stays below it). */
  threshold: number;
  /** Changed cells this many cells apart still make one area. */
  gap: number;
  /** At most this many areas are outlined (the biggest); the rest are counted in `more`. */
  max: number;
}
export const DIFF_DEFAULTS: DiffOptions = { cell: 8, threshold: 40, gap: 1, max: 30 };

/**
 * Where two pictures differ: boxes around the changed areas, biggest areas kept when there are many. Pictures of
 * different sizes are compared where they overlap, and the part only one of them has counts as changed.
 */
export function changedAreas(a: Pixels, b: Pixels, opts: Partial<DiffOptions> = {}): { areas: Area[]; more: number; width: number; height: number } {
  const o = { ...DIFF_DEFAULTS, ...opts };
  const W = Math.max(a.width, b.width), H = Math.max(a.height, b.height);
  const cols = Math.ceil(W / o.cell), rows = Math.ceil(H / o.cell);
  const grid = new Uint8Array(cols * rows);
  const ow = Math.min(a.width, b.width), oh = Math.min(a.height, b.height);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = c * o.cell, y0 = r * o.cell;
      const x1 = Math.min(W, x0 + o.cell), y1 = Math.min(H, y0 + o.cell);
      if (x1 > ow || y1 > oh) { grid[r * cols + c] = 1; continue; } // only one picture reaches here
      let changed = false;
      for (let y = y0; y < y1 && !changed; y++) {
        let ia = (y * a.width + x0) * 4, ib = (y * b.width + x0) * 4;
        for (let x = x0; x < x1; x++, ia += 4, ib += 4) {
          if (Math.abs(a.data[ia] - b.data[ib]) > o.threshold || Math.abs(a.data[ia + 1] - b.data[ib + 1]) > o.threshold
            || Math.abs(a.data[ia + 2] - b.data[ib + 2]) > o.threshold || Math.abs(a.data[ia + 3] - b.data[ib + 3]) > o.threshold) { changed = true; break; }
        }
      }
      if (changed) grid[r * cols + c] = 1;
    }
  }
  // Changed cells close together make one area: each group's bounding box, in cells.
  const seen = new Uint8Array(cols * rows);
  const boxes: Array<{ c0: number; r0: number; c1: number; r1: number }> = [];
  const reach = o.gap + 1;
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i] || seen[i]) continue;
    const box = { c0: i % cols, r0: Math.floor(i / cols), c1: i % cols, r1: Math.floor(i / cols) };
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      const jc = j % cols, jr = Math.floor(j / cols);
      if (jc < box.c0) box.c0 = jc; if (jc > box.c1) box.c1 = jc; if (jr < box.r0) box.r0 = jr; if (jr > box.r1) box.r1 = jr;
      for (let dr = -reach; dr <= reach; dr++) {
        const nr = jr + dr;
        if (nr < 0 || nr >= rows) continue;
        for (let dc = -reach; dc <= reach; dc++) {
          const nc = jc + dc;
          if (nc < 0 || nc >= cols) continue;
          const k = nr * cols + nc;
          if (grid[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
        }
      }
    }
    boxes.push(box);
  }
  // Boxes that overlap after grouping become one.
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < boxes.length && !merged; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const p = boxes[i], q = boxes[j];
        if (p.c0 <= q.c1 && q.c0 <= p.c1 && p.r0 <= q.r1 && q.r0 <= p.r1) {
          boxes[i] = { c0: Math.min(p.c0, q.c0), r0: Math.min(p.r0, q.r0), c1: Math.max(p.c1, q.c1), r1: Math.max(p.r1, q.r1) };
          boxes.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }
  let areas = boxes.map((bx) => {
    const x = bx.c0 * o.cell, y = bx.r0 * o.cell;
    return { x, y, w: Math.min(W, (bx.c1 + 1) * o.cell) - x, h: Math.min(H, (bx.r1 + 1) * o.cell) - y };
  });
  const more = Math.max(0, areas.length - o.max);
  if (more) areas = [...areas].sort((p, q) => q.w * q.h - p.w * p.h).slice(0, o.max);
  areas.sort((p, q) => p.y - q.y || p.x - q.x);
  return { areas, more, width: W, height: H };
}

/** Text from the page on one line, cut short (its address is the page's, not the owner's). */
const flat = (t: string, max: number) => { const x = t.replace(/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim(); return x.length > max ? `${x.slice(0, max)}…` : x; };

/**
 * The message 'Not yet' puts in the message box (not sent): the owner's note first, then both pictures and where they
 * differ, in the page's own CSS pixels (`scale`: CSS pixels per picture pixel).
 */
export function notYetMessage(c: { before: Snap; after: Snap }, note: string, areas: Area[], scale: number, more = 0): string {
  const said = note.trim();
  const where = c.after.url === c.before.url ? `on ${flat(c.after.url, 300)}` : `(${flat(c.before.url, 300)}, now ${flat(c.after.url, 300)})`;
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const px = (n: number) => Math.round(n * s);
  const list = areas.slice(0, 12).map((a) => `${px(a.x)},${px(a.y)} ${px(a.w)}×${px(a.h)}`);
  const extra = areas.length - list.length + more;
  const changed = areas.length
    ? `The parts that changed (x,y from the top left of what the window shows, then width×height, in CSS pixels): ${list.join('; ')}${extra > 0 ? `; and ${extra} more` : ''}.`
    : 'CodeWorks found no difference between the two pictures.';
  return [
    `Not yet: ${said || '(no note)'}`,
    '',
    `I compared the page ${where} before and after your change.`,
    `Before: ${c.before.path}`,
    `After: ${c.after.path}`,
    changed,
    '',
    'Please look at both pictures, fix what still isn\'t right, then tell me what you changed.',
  ].join('\n');
}

/** What shows that a prompt carried this 'Not yet' message: the file names of its pictures. */
export const notYetMarks = (c: { before: Snap; after: Snap }) => [c.after.path, c.before.path].map((p) => p.split('/').pop() ?? p).filter(Boolean);

/** The address of a picture (GET /api/compare/image); `at` makes a newer picture a new address. */
export const imageUrl = (sessionId: string, win: string, which: 'before' | 'after', at: number) =>
  `/api/compare/image?session=${encodeURIComponent(sessionId)}&win=${encodeURIComponent(win)}&which=${which}&at=${at}`;

/** A picture's pixels, read through a canvas (the browser decodes the PNG). */
export async function loadPixels(url: string): Promise<Pixels> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(res.status === 404 ? 'That picture is gone.' : `The picture couldn't be read (${res.status}).`);
  const bmp = await createImageBitmap(await res.blob());
  try {
    const cv = document.createElement('canvas');
    cv.width = bmp.width; cv.height = bmp.height;
    const g = cv.getContext('2d', { willReadFrequently: true });
    if (!g) throw new Error("The browser wouldn't read the picture.");
    g.drawImage(bmp, 0, 0);
    return g.getImageData(0, 0, bmp.width, bmp.height);
  } finally { bmp.close(); }
}

/**
 * A window's comparison as the web app keeps it, so it outlives the window's component (a worksheet switch unmounts it):
 * the server's summary, whether the view is open, and for a Preview window the wait for Claude's turn (a Browser window
 * keeps its wait with its picks, browserRequests.ts). Keyed by `${sessionId}:${winId}`.
 */
export interface WinCompare { compare: CompareSummary | null; open: boolean; wait: PickWait | null }
export const NO_COMPARE: WinCompare = { compare: null, open: false, wait: null };
export const useCompares = create<{ wins: Record<string, WinCompare>; patch(key: string, p: Partial<WinCompare> | ((cur: WinCompare) => Partial<WinCompare>)): void }>((set) => ({
  wins: {},
  patch: (key, p) => set((s) => {
    const cur = s.wins[key] ?? NO_COMPARE;
    return { wins: { ...s.wins, [key]: { ...cur, ...(typeof p === 'function' ? p(cur) : p) } } };
  }),
}));

/** "14:05" for a picture's time, on this PC's clock. */
export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
