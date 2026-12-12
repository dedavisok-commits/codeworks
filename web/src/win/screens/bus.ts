import { CHANNEL, PROTOCOL, SCREEN, type ScreenMsg, type ScreenMsgBody } from './protocol';

/**
 * The line between this browser's CodeWorks windows: main and its extra screens post the messages in
 * protocol.ts to each other on the BroadcastChannel CHANNEL. A window never hears its own posts. Receivers drop
 * anything that doesn't carry this build's PROTOCOL in `v` (a window still on an older build, or junk).
 */

/** How messages travel: the BroadcastChannel, or a fake one in tests (testkit.ts). */
export interface Transport { post(m: ScreenMsg): void; listen(fn: (data: unknown) => void): () => void; close?(): void }

const MOBILE = /Android|iPhone|iPad|iPod/i;

/** Screens need the BroadcastChannel and Web Locks, on a computer (not a phone or tablet). jsdom has no Web Locks. */
export function screensSupported(): boolean {
  if (typeof navigator === 'undefined' || !navigator.locks || typeof BroadcastChannel === 'undefined') return false;
  const ua = navigator.userAgent ?? '';
  // iPadOS asks for pages as a Mac does; a Mac has no touch screen.
  return !MOBILE.test(ua) && !(/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

let testTransport: Transport | null = null;
let channel: Transport | null = null;

function openChannel(): Transport {
  const ch = new BroadcastChannel(CHANNEL);
  return {
    post: (m) => ch.postMessage(m),
    listen: (fn) => {
      const h = (e: MessageEvent) => fn(e.data);
      ch.addEventListener('message', h);
      return () => ch.removeEventListener('message', h);
    },
    close: () => ch.close(),
  };
}
/** Opened on first use, and only where screens work. */
const transport = () => testTransport ?? (channel ??= openChannel());

const listeners = new Set<(m: ScreenMsg) => void>();
let unlisten: (() => void) | null = null;

/** Hear the transport once someone here listens. */
function wire() {
  if (unlisten || !listeners.size || !screensSupported()) return;
  unlisten = transport().listen((data) => {
    const m = data as ScreenMsg | null;
    if (!m || typeof m !== 'object' || m.v !== PROTOCOL || typeof m.t !== 'string') return;
    for (const fn of [...listeners]) {
      try { fn(m); } catch (e) { console.error('[screens]', e); }
    }
  });
}

/** Send to the other windows (not this one). Does nothing where screens don't work. */
export function post(m: ScreenMsgBody) {
  if (!screensSupported()) return;
  try { transport().post({ ...m, v: PROTOCOL }); } catch (e) { console.error('[screens] post', e); }
}

/** Hear the other windows' messages. Returns the function that stops it. */
export function onMsg(fn: (m: ScreenMsg) => void): () => void {
  listeners.add(fn);
  wire();
  return () => { listeners.delete(fn); };
}

/**
 * The first message that `pred` accepts, or null after `ms` (at once where screens don't work). Start waiting before
 * posting the request it answers.
 */
export function waitFor<T extends ScreenMsg = ScreenMsg>(pred: (m: ScreenMsg) => boolean, ms: number): Promise<T | null> {
  if (!screensSupported()) return Promise.resolve(null);
  return new Promise((resolve) => {
    let off = () => {};
    const timer = setTimeout(() => { off(); resolve(null); }, ms);
    off = onMsg((m) => {
      if (!pred(m)) return;
      clearTimeout(timer);
      off();
      resolve(m as T);
    });
  });
}

let n = 0;
/** An id for one request (a move, a route) and its answer: unique across windows. */
export function newId(): string {
  return `${SCREEN}${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Tests: messages go through `t` instead of the BroadcastChannel (null: back to the channel). */
export function setTransportForTest(t: Transport | null) {
  unlisten?.();
  unlisten = null;
  if (t && channel) { channel.close?.(); channel = null; }
  testTransport = t;
  wire();
}

/** What this window does to itself. Tests swap these out: jsdom can't reload a page, and closing one tears it down. */
export const thisWindow = {
  reload: () => location.reload(),
  close: () => window.close(),
};
