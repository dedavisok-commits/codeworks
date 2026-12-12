/**
 * Rewrite's Revert (RewriteButton.tsx): the owner's own words from before his first Rewrite press, and whether they held text
 * CodeWorks had put there (messageBox.ts markInserted), so Revert puts that mark back as it was. Kept beside the draft
 * (cw-draft:<session>), so a reload or a CodeWorks restart keeps Revert working; gone once he sends, empties the box or
 * presses Revert.
 */
export interface RewriteOriginal { text: string; inserted: boolean }

export const rewriteOriginalKey = (sessionId: string) => `cw-draft-original:${sessionId}`;

export function readRewriteOriginal(sessionId: string): RewriteOriginal | null {
  try {
    const j = JSON.parse(localStorage.getItem(rewriteOriginalKey(sessionId)) ?? 'null') as Partial<RewriteOriginal> | null;
    return j && typeof j.text === 'string' && j.text ? { text: j.text, inserted: j.inserted === true } : null;
  } catch { return null; }
}
export function saveRewriteOriginal(sessionId: string, o: RewriteOriginal): void {
  try { localStorage.setItem(rewriteOriginalKey(sessionId), JSON.stringify(o)); } catch { /* storage blocked */ }
}
export function clearRewriteOriginal(sessionId: string): void {
  try { localStorage.removeItem(rewriteOriginalKey(sessionId)); } catch { /* storage blocked */ }
}
