import { api } from '../../../lib/api';
import { replacePath } from './logic';

/** A picture in the session's uploads folder, as the server serves it to the thumbnails and the editor (never cached). */
export const pictureUrl = (sessionId: string, file: string) => `/api/pictures?session=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(file)}`;

export interface SavedPicture { path: string; bytes: number; removed: string[] }

/** Save the marked copy beside the picture; `removeOriginal` deletes the picture it came from, its earlier versions and the other copies marked from them. */
export async function saveMarkedPicture(sessionId: string, from: string, png: Blob, removeOriginal: boolean): Promise<SavedPicture> {
  const fd = new FormData();
  // The fields first: the server reads them before the picture.
  fd.append('session', sessionId);
  fd.append('from', from);
  fd.append('removeOriginal', removeOriginal ? '1' : '0');
  fd.append('file', png, 'marked.png');
  return api<SavedPicture>('/api/pictures/markup', { body: fd });
}

/**
 * The marked copy takes the picture's place in the session's message box: the open box hears `cw-picture-replaced`, and
 * the saved draft is changed too (a box in a tab that isn't showing loads it when the owner switches there, and the box on
 * another CodeWorks screen follows the saved draft).
 */
export function pictureReplaced(sessionId: string, from: string, to: string) {
  try {
    const key = `cw-draft:${sessionId}`;
    const cur = localStorage.getItem(key);
    if (cur) { const next = replacePath(cur, from, to); if (next !== cur) localStorage.setItem(key, next); }
  } catch { /* storage blocked: the open box still hears the event */ }
  window.dispatchEvent(new CustomEvent('cw-picture-replaced', { detail: { sessionId, from, to } }));
}

/**
 * A marked copy was saved: it takes the picture's place in the message box, and every other picture the save removed (the
 * earlier versions and the other copies marked from the same picture, after a blur) goes out of the box too. A removed
 * picture that is in the box without the one marked takes the copy's place instead, so the box never keeps a copy
 * showing what the blur hides.
 */
export function pictureSaved(sessionId: string, from: string, r: SavedPicture) {
  pictureReplaced(sessionId, from, r.path);
  for (const x of r.removed ?? []) if (x !== from) pictureReplaced(sessionId, x, r.path);
}
