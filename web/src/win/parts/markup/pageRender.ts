import { drawSheet, type Sheet, type SheetDraw } from './pageSheet';

/**
 * Mark up a page: the part that needs a real browser canvas (the frozen picture with the sheet burned in, as a PNG at the
 * picture's own size). Kept apart from the window's code so its tests can stand in for it (jsdom has no canvas).
 */
export async function burnSheet(img: HTMLImageElement, sheet: Sheet): Promise<Blob> {
  const w = img.naturalWidth, h = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error("This browser can't draw the marked picture.");
  g.drawImage(img, 0, 0);
  drawSheet(g as unknown as SheetDraw, sheet, w, h);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("The marked picture couldn't be made."))), 'image/png'));
}
