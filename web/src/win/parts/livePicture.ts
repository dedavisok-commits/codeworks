/**
 * How the Dev Console's live picture is sized (fit + zoom, scroll the copy).
 *
 * - 'fit' (the default): the whole picture shows, shrunk (or grown) to fit its box with its shape kept; the box centres it.
 * - 'full' (Zoom 100%): the picture at the page's own size, in a box that scrolls both ways. Only the viewer's copy
 *   scrolls: nothing is ever sent to the page in the server's Chrome.
 *
 * The box centres the picture itself (a flex box with margin: auto on the picture), so only the size is worked out here.
 */

export type PictureMode = 'fit' | 'full';

export interface Size { w: number; h: number }

/**
 * The picture's size in CSS pixels of its box. `zoom` is the box's own CSS zoom (the window's text size): at Zoom 100% the
 * picture is divided by it, so the page shows at its real size whatever the window's text size is. Whole pixels, rounded
 * down when fitted, so a fitted picture never spills over its box by a fraction of a pixel and gets clipped. A box or
 * picture with no size yet gives 0 x 0.
 */
export function pictureSize(box: Size, pic: Size, mode: PictureMode, zoom = 1): Size {
  if (!(pic.w > 0 && pic.h > 0)) return { w: 0, h: 0 };
  if (mode === 'full') {
    const z = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
    return { w: Math.round(pic.w / z), h: Math.round(pic.h / z) };
  }
  if (!(box.w > 0 && box.h > 0)) return { w: 0, h: 0 };
  const scale = Math.min(box.w / pic.w, box.h / pic.h);
  // The side that limits the scale gets the box's size exactly; the other is rounded down so it never spills over.
  return box.w / pic.w <= box.h / pic.h
    ? { w: Math.floor(box.w), h: Math.min(Math.floor(box.h), Math.floor(pic.h * scale)) }
    : { w: Math.min(Math.floor(box.w), Math.floor(pic.w * scale)), h: Math.floor(box.h) };
}

/** Each viewer's own choice, kept in this browser only (a convenience: without storage it is Fit every time). */
export const PICTURE_MODE_KEY = 'cw-devconsole-picture';

export function loadPictureMode(): PictureMode {
  try { return localStorage.getItem(PICTURE_MODE_KEY) === 'full' ? 'full' : 'fit'; } catch { return 'fit'; }
}

export function savePictureMode(mode: PictureMode) {
  try { localStorage.setItem(PICTURE_MODE_KEY, mode); } catch { /* storage blocked: the choice lasts until the picture starts again (a new job, or after Hand it back) */ }
}
