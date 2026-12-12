import { useApp } from '../store/app';
import { checkLogin } from './keepAlive';

/** The longest wait between reconnects: CodeWorks is usually back within seconds of a restart, so a long wait only keeps the app on "Reconnecting…". */
export const MAX_RECONNECT_MS = 5_000;

/**
 * One /ws connection per window. Reconnects with backoff and backfills missed events from /api/events. The function it
 * returns stops it for good, a reconnect that is still waiting included: App stops it when the login runs out and starts
 * a new one after the password, so a leftover reconnect would be a second /ws that nothing ever closes.
 */
export function connectHub() {
  let ws: WebSocket | null = null;
  let retry = 0;
  let stopped = false;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    reconnect = undefined;
    if (stopped || (ws && ws.readyState <= WebSocket.OPEN)) return; // one connection at a time
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    // Each handler answers only for its own socket: the events of one that was replaced (a reconnect on focus or when the
    // network came back, while the old one was still closing) must not mark the new one closed or start a second reconnect.
    const sock = new WebSocket(`${proto}//${location.host}/ws`);
    ws = sock;
    sock.onopen = () => { if (ws !== sock) return; retry = 0; useApp.getState().setConnected(true); void useApp.getState().backfill(); };
    sock.onmessage = (m) => {
      if (ws !== sock) return;
      try { useApp.getState().onMessage(JSON.parse(m.data)); } catch { /* ignore */ }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      useApp.getState().setConnected(false);
      if (stopped) return;
      // The server refuses a reconnect without a login, and the browser doesn't say why. After a computer slept for
      // more than a day this is the first thing to fail: ask, so the sign-in page comes up instead of endless retries.
      void checkLogin(30_000);
      retry = Math.min(retry + 1, 6);
      clearTimeout(reconnect);
      reconnect = setTimeout(open, Math.min(MAX_RECONNECT_MS, 500 * 2 ** retry));
    };
  };
  open();
  // The network came back, or the tab was brought back to the front: don't wait out the rest of the wait.
  const retryNow = () => {
    if (stopped || (ws && ws.readyState <= WebSocket.OPEN)) return; // connecting or open already
    clearTimeout(reconnect);
    open();
  };
  const onVisible = () => { if (document.visibilityState === 'visible') retryNow(); };
  window.addEventListener('online', retryNow);
  window.addEventListener('focus', retryNow);
  document.addEventListener('visibilitychange', onVisible);
  const ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('{"t":"ping"}'), 25000);
  return () => {
    stopped = true; clearTimeout(reconnect); clearInterval(ping); ws?.close();
    window.removeEventListener('online', retryNow); window.removeEventListener('focus', retryNow); document.removeEventListener('visibilitychange', onVisible);
  };
}
