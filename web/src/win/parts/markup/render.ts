import { applyBlurs, drawMark, keptArea, type Draw, type Mark, type Rect } from './logic';

/**
 * Mark up: the parts that need a real browser canvas (loading the picture, the picture with its blurs, the saved copy).
 * Kept apart from the editor so its tests can stand in for them (jsdom has no canvas).
 */

/** The picture, loaded for drawing: from an address, or from picture bytes kept in the browser (a Blob). */
export function loadPicture(src: string | Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Bytes get a short-lived address of their own; the image keeps what it decoded once it has loaded.
    const own = typeof src === 'string' ? null : URL.createObjectURL(src);
    const free = () => { if (own) URL.revokeObjectURL(own); };
    img.onload = () => { free(); resolve(img); };
    img.onerror = () => { free(); reject(new Error("This picture can't be opened here (the browser can't show this kind of picture, or it is gone).")); };
    img.src = own ?? (src as string);
  });
}

const canvas = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

/** The picture at its full size with every blur box blurred into it: what the editor shows under the marks. */
export function blurredBase(img: HTMLImageElement, marks: Mark[]): HTMLCanvasElement {
  const w = img.naturalWidth, h = img.naturalHeight;
  const c = canvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return c;
  g.drawImage(img, 0, 0);
  applyBlurs(g, marks, w, h);
  return c;
}

/** The saved copy: the picture with its blurs and marks, cut to the crop box, as a PNG at the picture's own size. */
export async function exportPicture(img: HTMLImageElement, marks: Mark[], crop: Rect | null): Promise<Blob> {
  const w = img.naturalWidth, h = img.naturalHeight;
  const full = blurredBase(img, marks);
  const g = full.getContext('2d');
  if (!g) throw new Error("This browser can't draw the marked picture.");
  for (const m of marks) drawMark(g as unknown as Draw, m);
  const k = keptArea(crop, w, h);
  const out = canvas(k.w, k.h);
  const og = out.getContext('2d');
  if (!og) throw new Error("This browser can't draw the marked picture.");
  // Only the kept area is copied: nothing outside the crop (and none of the picture under a blur) is in the saved file.
  og.drawImage(full, k.x, k.y, k.w, k.h, 0, 0, k.w, k.h);
  return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error("The marked picture couldn't be made."))), 'image/png'));
}
