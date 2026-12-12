import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The live-events socket (/ws) and its reconnects. The store and the login check are stand-ins: this is only about
// which sockets connectHub opens and closes.
const h = vi.hoisted(() => ({ connected: [] as boolean[], messages: [] as unknown[], checks: 0 }));
vi.mock('../store/app', () => ({
  useApp: {
    getState: () => ({
      setConnected: (on: boolean) => { h.connected.push(on); },
      backfill: async () => undefined,
      onMessage: (m: unknown) => { h.messages.push(m); },
    }),
  },
}));
vi.mock('./keepAlive', () => ({ checkLogin: async () => { h.checks++; } }));

const { connectHub } = await import('./ws');

/** The browser's WebSocket, with the test playing the server: accept() or drop() a connection. */
class StandInSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: StandInSocket[] = [];
  readyState = StandInSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) { StandInSocket.all.push(this); }
  send() { /* pings */ }
  accept() { this.readyState = StandInSocket.OPEN; this.onopen?.(); }
  say(m: unknown) { if (this.readyState === StandInSocket.OPEN) this.onmessage?.({ data: JSON.stringify(m) }); }
  /** The server (or the network) ends it. */
  drop() { this.readyState = StandInSocket.CLOSED; this.onclose?.(); }
  /** The page ends it: the close event follows a moment later, as in a browser. */
  close() {
    if (this.readyState >= StandInSocket.CLOSING) return;
    this.readyState = StandInSocket.CLOSING;
    queueMicrotask(() => { this.readyState = StandInSocket.CLOSED; this.onclose?.(); });
  }
}
const open = () => StandInSocket.all.filter((s) => s.readyState < StandInSocket.CLOSING);

beforeEach(() => {
  StandInSocket.all = [];
  Object.assign(h, { connected: [], messages: [], checks: 0 });
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', StandInSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the live-events connection (/ws)', () => {
  it('after a drop: asks whether the login is still good, then reconnects with a growing wait', async () => {
    const stop = connectHub();
    expect(StandInSocket.all).toHaveLength(1);
    expect(StandInSocket.all[0].url).toBe(`ws://${location.host}/ws`);
    StandInSocket.all[0].accept();
    StandInSocket.all[0].drop();
    expect(h.checks).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(StandInSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(StandInSocket.all).toHaveLength(2);
    StandInSocket.all[1].drop(); // refused again before it opened: the wait doubles
    await vi.advanceTimersByTimeAsync(1999);
    expect(StandInSocket.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(StandInSocket.all).toHaveLength(3);
    stop();
  });

  it('the wait between reconnects stops growing at 5 s, so the app is not left on "Reconnecting…"', async () => {
    const stop = connectHub();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const before = StandInSocket.all.length;
      StandInSocket.all[before - 1].drop();
      // Find how long the next try takes, to the second.
      let t = 0;
      while (StandInSocket.all.length === before) { await vi.advanceTimersByTimeAsync(500); t += 500; }
      waits.push(t);
    }
    expect(waits).toEqual([1000, 2000, 4000, 5000, 5000, 5000, 5000]);
    stop();
  });

  it('the network or the tab coming back reconnects at once, without waiting out the rest of the wait', async () => {
    const stop = connectHub();
    StandInSocket.all[0].accept();
    StandInSocket.all[0].drop(); // waiting 1 s
    expect(StandInSocket.all).toHaveLength(1);
    window.dispatchEvent(new Event('online'));
    expect(StandInSocket.all).toHaveLength(2);
    // The old wait is gone: no third socket when it would have been due.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(StandInSocket.all).toHaveLength(2);
    // Connecting or open already: nothing more is opened.
    window.dispatchEvent(new Event('focus'));
    StandInSocket.all[1].accept();
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(StandInSocket.all).toHaveLength(2);
    // Dropped again; the tab is hidden (nothing), then shown (at once).
    StandInSocket.all[1].drop();
    const state = vi.spyOn(document, 'visibilityState', 'get');
    state.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(StandInSocket.all).toHaveLength(2);
    state.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(StandInSocket.all).toHaveLength(3);
    state.mockRestore();
    stop();
    // Stopped: the events do nothing.
    StandInSocket.all[2].drop();
    window.dispatchEvent(new Event('online'));
    expect(StandInSocket.all).toHaveLength(3);
  });

  it('a socket that was replaced cannot undo its replacement: its late close does not mark the new one closed or start a second reconnect, and stop() reaches the live one', async () => {
    const stop = connectHub();
    const old = StandInSocket.all[0];
    old.accept();
    old.readyState = StandInSocket.CLOSING; // closing on its own; the close event has not come yet
    window.dispatchEvent(new Event('online')); // the network is back: a new one at once
    expect(StandInSocket.all).toHaveLength(2);
    const live = StandInSocket.all[1];
    live.accept();
    expect(h.connected.at(-1)).toBe(true);
    old.drop(); // the old one's close arrives late
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.connected.at(-1)).toBe(true);
    expect(StandInSocket.all).toHaveLength(2); // no second reconnect
    expect(h.checks).toBe(0);
    live.say({ t: 'event', n: 1 });
    old.readyState = StandInSocket.OPEN; old.say({ t: 'event', n: 2 }); old.readyState = StandInSocket.CLOSED; // and its late words are not heard
    expect(h.messages).toEqual([{ t: 'event', n: 1 }]);
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(open()).toHaveLength(0); // nothing is left running
  });

  it('stopped while a reconnect waits (the login ran out after the drop): no socket opens afterwards', async () => {
    const stop = connectHub();
    StandInSocket.all[0].accept();
    StandInSocket.all[0].drop(); // a reconnect is now waiting
    stop(); // App stops the live events when the sign-in comes up
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(StandInSocket.all).toHaveLength(1);
    expect(open()).toHaveLength(0);
  });

  it('signed in again before that reconnect was due: exactly one /ws, and each event arrives once', async () => {
    const stop1 = connectHub();
    StandInSocket.all[0].accept();
    StandInSocket.all[0].drop();
    stop1();
    const stop2 = connectHub(); // the password, a few seconds later
    StandInSocket.all[1].accept();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(open()).toEqual([StandInSocket.all[1]]);
    // A stray socket still connecting would be let in now (the login is good again), and every event would come twice.
    for (const s of StandInSocket.all) if (s.readyState === StandInSocket.CONNECTING) s.accept();
    for (const s of StandInSocket.all) s.say({ t: 'event', n: 1 });
    expect(h.messages).toEqual([{ t: 'event', n: 1 }]);
    stop2();
    await vi.advanceTimersByTimeAsync(0);
    expect(open()).toHaveLength(0);
    expect(h.connected.at(-1)).toBe(false);
  });

  it('stopped while still connecting: that socket is closed and nothing reconnects', async () => {
    const stop = connectHub();
    stop();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(StandInSocket.all).toHaveLength(1);
    expect(StandInSocket.all[0].readyState).toBe(StandInSocket.CLOSED);
    expect(h.checks).toBe(0);
  });
});
