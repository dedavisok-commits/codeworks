// Cross-window UI coordination for pop-outs. Data comes from each window's own /ws socket;
// this channel only syncs UI intent such as "focus this session" or theme changes.
export type ChannelMsg =
  | { t: 'focus-session'; tmux: string }
  | { t: 'open-file'; project: string; path: string; line?: number }
  | { t: 'theme'; theme: 'dark' | 'light' }
  | { t: 'settings' }
  // Signed in with the password: other windows of this browser share the cookie, so they carry on without asking.
  | { t: 'signed-in' };

const ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('codeworks') : null;
const listeners = new Set<(m: ChannelMsg) => void>();
ch?.addEventListener('message', (e) => listeners.forEach((l) => l(e.data as ChannelMsg)));

/** Send to other windows AND to this window's listeners. */
export function publish(m: ChannelMsg) {
  ch?.postMessage(m);
  listeners.forEach((l) => l(m));
}
/** Send to the other windows only (this one has already acted on it). */
export function tellOthers(m: ChannelMsg) {
  ch?.postMessage(m);
}
export function subscribe(l: (m: ChannelMsg) => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
