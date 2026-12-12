/**
 * Mark up pictures before they go to Claude (Future idea): the pure parts. Which pictures a message holds, swapping a
 * picture's path for its marked copy, the marks themselves and how they are drawn, and the blur. Everything is in the
 * picture's own pixels (never the screen's), so the saved copy keeps the picture's full size.
 */

export type Tool = 'pen' | 'arrow' | 'box' | 'circle' | 'text' | 'crop' | 'blur';
export interface Pt { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }
export type Mark =
  | { kind: 'pen'; color: string; width: number; pts: Pt[] }
  | { kind: 'arrow' | 'box' | 'circle'; color: string; width: number; a: Pt; b: Pt }
  | { kind: 'text'; color: string; size: number; at: Pt; text: string }
  | { kind: 'blur'; a: Pt; b: Pt };

/** The colours offered, red first (the usual "look here"). */
export const COLORS = ['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#000000', '#ffffff'] as const;

const PICTURE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;

/**
 * The pictures in a message: absolute paths of picture files in an uploads folder (the project's .codeworks/uploads/, or
 * a folder session's own …/uploads/), as CodeWorks puts them in the box (a path with a space is in double quotes). Each
 * once, in the order they appear.
 */
export function picturePaths(text: string): string[] {
  const out: string[] = [];
  const re = /"(\/[^"\n]+)"|(\/[^\s"]+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // A bare path may end a sentence: "look at /…/shot.png." or "(/…/shot.png)".
    const p = m[1] ?? m[2].replace(/[.,;:!?)\]]+$/, '');
    if (!/\/uploads\/[^/]+$/.test(p) || !PICTURE_EXT.test(p)) continue;
    if (m[2] !== undefined && m.index > 0 && !/[\s(["'`]/.test(text[m.index - 1])) continue; // part of a longer word
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** `p` as CodeWorks writes a path into the message box: in double quotes when it has a space. */
export const pathToken = (p: string) => (/\s/.test(p) ? `"${p}"` : p);

// A bare mention of `p`: not inside a longer path or word on either side (a sentence's full stop after it is fine, a
// longer name such as a.png.bak is not).
const bareMention = (p: string, flags = 'g') =>
  new RegExp(`(^|[\\s(\\["'\`])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s)\\]"'\`]|[.,;:!?]+(?:$|[\\s)\\]"'\`]))`, flags);
const mentions = (text: string, p: string) => text.includes(`"${p}"`) || bareMention(p, '').test(text);

/**
 * The message with every mention of picture `from` swapped for `to` (quoted or bare, as whole paths only). When `to` is
 * in the message already (a blur that also removed another copy of the same picture), `from` is just taken out, so the
 * marked copy isn't there twice.
 */
export function replacePath(text: string, from: string, to: string): string {
  if (!from || from === to) return text;
  const drop = mentions(text, to);
  const put = drop ? '\u0000' : pathToken(to);
  let out = text.split(`"${from}"`).join(put);
  out = out.replace(bareMention(from), (_m, pre: string) => pre + put);
  // A path taken out takes one space beside it along, so no gap is left.
  return drop ? out.replace(/^\u0000[ \t]?/, '').replace(/[ \t]?\u0000/g, '') : out;
}

/** The rectangle between two corners, inside a w×h picture, in whole pixels. */
export function normRect(a: Pt, b: Pt, w: number, h: number): Rect {
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
  const x0 = Math.floor(clamp(Math.min(a.x, b.x), w));
  const y0 = Math.floor(clamp(Math.min(a.y, b.y), h));
  const x1 = Math.ceil(clamp(Math.max(a.x, b.x), w));
  const y1 = Math.ceil(clamp(Math.max(a.y, b.y), h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Where a pointer is on the picture, in the picture's own pixels (w x h), from the event's clientX/Y and the canvas's
 * getBoundingClientRect(). Both of those are in screen pixels, which the text size's page zoom (and a window's own zoom)
 * scales, while the canvas's CSS size is not; so the box on screen is the measure, never the CSS scale (2026-10-29: at 120%
 * a mark landed a fifth further from the corner than where it was drawn).
 */
export function pointOnPicture(client: { clientX: number; clientY: number }, box: { left: number; top: number; width: number; height: number }, w: number, h: number): Pt {
  return {
    x: Math.min(w, Math.max(0, ((client.clientX - box.left) / (box.width || 1)) * w)),
    y: Math.min(h, Math.max(0, ((client.clientY - box.top) / (box.height || 1)) * h)),
  };
}

/** The line width for a picture this size: thin on a small one, still easy to see on a 4K screenshot. */
export const strokeFor = (w: number, h: number) => Math.max(3, Math.round(Math.max(w, h) / 320));
/** The text size for a picture this size. */
export const textSizeFor = (w: number, h: number) => Math.max(16, Math.round(Math.max(w, h) / 45));

/**
 * How big the blur's squares are for a box: at least 24 pixels and a third of the box's shorter side, so a line of text
 * under it becomes a few flat squares, each the average of several letters, which can't be read back.
 */
export const blurBlock = (r: Rect) => Math.max(24, Math.ceil(Math.min(r.w, r.h) / 3));

/**
 * Blur box: every square of `block` pixels inside `r` becomes the average colour of that square, nudged by a little
 * random noise, in place, in RGBA pixels `data` of a picture `width` pixels wide. Only the pixels inside `r` change. The
 * noise (up to 6 levels of 255 per colour) can't be seen, but it stops a program from matching the squares' exact colours
 * against letters it draws itself, the way blurred text is sometimes read back.
 */
export function pixelate(data: Uint8ClampedArray, width: number, r: Rect, block = blurBlock(r), rand: () => number = Math.random): void {
  for (let by = r.y; by < r.y + r.h; by += block) {
    for (let bx = r.x; bx < r.x + r.w; bx += block) {
      const ex = Math.min(bx + block, r.x + r.w);
      const ey = Math.min(by + block, r.y + r.h);
      const sum = [0, 0, 0, 0];
      let n = 0;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) { const i = (y * width + x) * 4; for (let c = 0; c < 4; c++) sum[c] += data[i + c]; n++; }
      if (!n) continue;
      const avg = sum.map((v, c) => Math.round(v / n + (c < 3 ? (rand() * 2 - 1) * 6 : 0)));
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) { const i = (y * width + x) * 4; for (let c = 0; c < 4; c++) data[i + c] = avg[c]; }
    }
  }
}

/** The parts of a 2D canvas the marks are drawn with (a real canvas's context, or a test's stand-in). */
export interface Draw {
  strokeStyle: string | CanvasGradient | CanvasPattern; fillStyle: string | CanvasGradient | CanvasPattern; lineWidth: number;
  lineCap: CanvasLineCap; lineJoin: CanvasLineJoin; font: string; textBaseline: CanvasTextBaseline;
  beginPath(): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; stroke(): void; fill(): void; closePath(): void;
  strokeRect(x: number, y: number, w: number, h: number): void; ellipse(x: number, y: number, rx: number, ry: number, rot: number, a0: number, a1: number): void;
  fillText(t: string, x: number, y: number): void; strokeText(t: string, x: number, y: number): void; save(): void; restore(): void;
}

/** Draw one mark (not a blur: those change the picture itself, see applyBlurs) in picture pixels. */
export function drawMark(g: Draw, m: Mark): void {
  if (m.kind === 'blur') return;
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  if (m.kind === 'text') {
    g.font = `600 ${m.size}px system-ui, sans-serif`;
    g.textBaseline = 'top';
    // A dark (or light) edge keeps the words readable on any picture.
    g.lineWidth = Math.max(2, m.size / 9);
    g.strokeStyle = m.color === '#000000' ? '#ffffff' : '#000000';
    m.text.split('\n').forEach((line, i) => { g.strokeText(line, m.at.x, m.at.y + i * m.size * 1.2); g.fillStyle = m.color; g.fillText(line, m.at.x, m.at.y + i * m.size * 1.2); });
    g.restore();
    return;
  }
  g.strokeStyle = m.color;
  g.fillStyle = m.color;
  g.lineWidth = m.width;
  g.beginPath();
  if (m.kind === 'pen') {
    const [p0, ...rest] = m.pts;
    if (p0) { g.moveTo(p0.x, p0.y); if (!rest.length) g.lineTo(p0.x + 0.01, p0.y); for (const p of rest) g.lineTo(p.x, p.y); }
    g.stroke();
  } else if (m.kind === 'box') {
    g.strokeRect(Math.min(m.a.x, m.b.x), Math.min(m.a.y, m.b.y), Math.abs(m.b.x - m.a.x), Math.abs(m.b.y - m.a.y));
  } else if (m.kind === 'circle') {
    g.ellipse((m.a.x + m.b.x) / 2, (m.a.y + m.b.y) / 2, Math.abs(m.b.x - m.a.x) / 2, Math.abs(m.b.y - m.a.y) / 2, 0, 0, Math.PI * 2);
    g.stroke();
  } else {
    g.moveTo(m.a.x, m.a.y); g.lineTo(m.b.x, m.b.y); g.stroke();
    // The head: two short lines back from the tip, sized by the line.
    const ang = Math.atan2(m.b.y - m.a.y, m.b.x - m.a.x);
    const len = Math.max(14, m.width * 5);
    g.beginPath();
    g.moveTo(m.b.x, m.b.y);
    g.lineTo(m.b.x - len * Math.cos(ang - Math.PI / 7), m.b.y - len * Math.sin(ang - Math.PI / 7));
    g.lineTo(m.b.x - len * Math.cos(ang + Math.PI / 7), m.b.y - len * Math.sin(ang + Math.PI / 7));
    g.closePath();
    g.fill();
  }
  g.restore();
}

/** The parts of a canvas context the blur needs. */
export interface Pixels {
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray; width: number };
  putImageData(d: { data: Uint8ClampedArray; width: number }, x: number, y: number): void;
}

/** Blur every blur box into the picture drawn on `g` (w×h picture pixels). Returns how many boxes were blurred. */
export function applyBlurs(g: Pixels, marks: Mark[], w: number, h: number): number {
  let n = 0;
  for (const m of marks) {
    if (m.kind !== 'blur') continue;
    const r = normRect(m.a, m.b, w, h);
    if (r.w < 1 || r.h < 1) continue;
    const img = g.getImageData(r.x, r.y, r.w, r.h);
    pixelate(img.data, img.width, { x: 0, y: 0, w: r.w, h: r.h }, blurBlock(r));
    g.putImageData(img, r.x, r.y);
    n++;
  }
  return n;
}

/** Was anything blurred? Then the original must go (it holds what the blur hides). */
export const hasBlur = (marks: Mark[]) => marks.some((m) => m.kind === 'blur');

/** A mark too small to mean anything (a click without a drag), which is dropped instead of added. */
export function isEmptyMark(m: Mark): boolean {
  if (m.kind === 'pen') return m.pts.length === 0;
  if (m.kind === 'text') return !m.text.trim();
  return Math.abs(m.b.x - m.a.x) < 2 && Math.abs(m.b.y - m.a.y) < 2;
}

/** The part of the picture the saved copy keeps: the crop box, or the whole picture. */
export function keptArea(crop: Rect | null, w: number, h: number): Rect {
  if (!crop || crop.w < 2 || crop.h < 2) return { x: 0, y: 0, w, h };
  return normRect({ x: crop.x, y: crop.y }, { x: crop.x + crop.w, y: crop.y + crop.h }, w, h);
}
