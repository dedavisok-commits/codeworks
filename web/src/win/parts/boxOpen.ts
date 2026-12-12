/**
 * The sessions whose message box is open in this window now, so it hears `cw-insert` (the Composer registers while it is
 * mounted). Only the worksheet tab showing has its windows mounted (the Sessions page itself stays mounted while another
 * page shows): a session whose tab isn't showing, or that isn't running in CodeWorks, has no message box open, so text for
 * it (a Design window's Build this or Send changes in another session's tab, say) goes to its saved draft instead, which
 * the box loads when it opens. A count per session: a box can open again before the old one has closed.
 */
const listening = new Map<string, number>();
export function listenForInserts(sessionId: string): () => void {
  listening.set(sessionId, (listening.get(sessionId) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (listening.get(sessionId) ?? 1) - 1;
    if (n > 0) listening.set(sessionId, n); else listening.delete(sessionId);
  };
}
/** Is the session's message box open in this window now, to hear `cw-insert`? */
export function boxOpen(sessionId: string): boolean { return (listening.get(sessionId) ?? 0) > 0; }
