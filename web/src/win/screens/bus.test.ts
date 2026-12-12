import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL, type ScreenMsg } from './protocol';
import { fakeChannel, fakeLocks, installLocks, restoreProps, settle, stubProp } from './testkit';

type Bus = typeof import('./bus');
/** A fresh copy of the bus, as a window loading the page has. */
async function freshBus(): Promise<Bus> {
  vi.resetModules();
  return import('./bus');
}
/** The bus of a window where screens work, on a fake channel with one other window. */
async function connected() {
  installLocks(fakeLocks().client('me'));
  const bus = await freshBus();
  const ch = fakeChannel();
  bus.setTransportForTest(ch.window('me'));
  const heard: ScreenMsg[] = [];
  bus.onMsg((m) => heard.push(m));
  return { bus, other: ch.window('other'), heard };
}

afterEach(() => {
  installLocks(null);
  restoreProps();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('where screens work', () => {
  it('nowhere without Web Locks (jsdom, older browsers): no channel is opened, nothing is sent, nothing waited for', async () => {
    const made = vi.fn();
    vi.stubGlobal('BroadcastChannel', class { constructor(name: string) { made(name); } postMessage() {} addEventListener() {} removeEventListener() {} close() {} });
    vi.useFakeTimers();
    const bus = await freshBus();
    expect(bus.screensSupported()).toBe(false);
    const off = bus.onMsg(() => undefined);
    bus.post({ t: 'roll-call', owner: 'M' });
    // At once, not after the time given.
    await expect(bus.waitFor(() => true, 60_000)).resolves.toBeNull();
    off();
    expect(made).not.toHaveBeenCalled();
  });

  it('on a computer with BroadcastChannel and Web Locks; not on a phone or tablet', async () => {
    installLocks(fakeLocks().client('me'));
    const bus = await freshBus();
    const ua = (s: string, touch = 0) => { stubProp(navigator, 'userAgent', s); stubProp(navigator, 'maxTouchPoints', touch); return bus.screensSupported(); };
    expect(ua('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36')).toBe(true);
    expect(ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36')).toBe(true);
    expect(ua('Mozilla/5.0 (Linux; Android 16; XT-2000B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36', 5)).toBe(false);
    expect(ua('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1', 5)).toBe(false);
    // iPadOS asks for pages as a Mac, but has a touch screen.
    expect(ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15', 5)).toBe(false);
    restoreProps();
    vi.stubGlobal('BroadcastChannel', undefined);
    expect(bus.screensSupported()).toBe(false);
  });
});

describe('messages between windows', () => {
  it('post stamps this build\'s protocol; a window never hears its own posts', async () => {
    const { bus, other, heard } = await connected();
    bus.post({ t: 'screen-hello', screen: 2 });
    await settle();
    expect(other.heard).toEqual([{ t: 'screen-hello', screen: 2, v: PROTOCOL }]);
    expect(heard).toEqual([]);
  });

  it('listeners get only messages of this protocol: another build\'s and junk are dropped', async () => {
    const { other, heard } = await connected();
    other.send({ t: 'main-hello', owner: 'M' });
    other.send({ t: 'main-hello', owner: 'older build', v: PROTOCOL - 1 });
    other.send({ t: 'main-hello', owner: 'newer build', v: PROTOCOL + 1 });
    other.post(null as never);
    other.post('main-hello' as never);
    other.post({ owner: 'no kind', v: PROTOCOL } as never);
    other.post({ t: 7, v: PROTOCOL } as never);
    await settle();
    expect(heard).toEqual([{ t: 'main-hello', owner: 'M', v: PROTOCOL }]);
  });

  it('a listener can stop listening, and one that throws does not stop the others', async () => {
    const { bus, other } = await connected();
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bad = vi.fn(() => { throw new Error('boom'); }), good = vi.fn();
    bus.onMsg(bad);
    const off = bus.onMsg(good);
    other.send({ t: 'roll-call', owner: 'M' });
    await settle();
    expect([bad.mock.calls.length, good.mock.calls.length]).toEqual([1, 1]);
    expect(err).toHaveBeenCalled();
    off();
    other.send({ t: 'roll-call', owner: 'M' });
    await settle();
    expect([bad.mock.calls.length, good.mock.calls.length]).toEqual([2, 1]);
  });

  it('waitFor: the first message that fits, or null when the time is up; it stops listening either way', async () => {
    vi.useFakeTimers();
    const { bus, other } = await connected();
    const ack = bus.waitFor((m) => m.t === 'move-ack' && m.id === 'x', 3000);
    other.send({ t: 'move-ack', id: 'y', ok: true });
    other.send({ t: 'move-ack', id: 'x', ok: true });
    other.send({ t: 'move-ack', id: 'x', ok: false });
    await settle();
    await expect(ack).resolves.toEqual({ t: 'move-ack', id: 'x', ok: true, v: PROTOCOL });

    const pred = vi.fn(() => false);
    let got: unknown = 'waiting';
    void bus.waitFor(pred, 1500).then((m) => { got = m; });
    await vi.advanceTimersByTimeAsync(1499);
    expect(got).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toBeNull();
    other.send({ t: 'route-ack', id: 'z', ok: true });
    await settle();
    expect(pred).not.toHaveBeenCalled();
  });

  it('newId: unique, and fits a window id', async () => {
    const bus = await freshBus();
    const ids = Array.from({ length: 2000 }, () => bus.newId());
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[\w-]{1,64}$/);
  });

  it('uses the real BroadcastChannel "codeworks-screens", opened on first use', async () => {
    installLocks(fakeLocks().client('me'));
    const bus = await freshBus();
    const other = new BroadcastChannel('codeworks-screens');
    try {
      const got: unknown[] = [];
      other.onmessage = (e) => got.push(e.data);
      const heard: ScreenMsg[] = [];
      bus.onMsg((m) => heard.push(m));
      bus.post({ t: 'screen-hello', screen: 3 });
      other.postMessage({ t: 'main-hello', owner: 'M', v: PROTOCOL });
      await vi.waitFor(() => {
        expect(got).toEqual([{ t: 'screen-hello', screen: 3, v: PROTOCOL }]);
        expect(heard).toEqual([{ t: 'main-hello', owner: 'M', v: PROTOCOL }]);
      });
    } finally {
      other.close();
      bus.setTransportForTest(fakeChannel().window('me')); // closes the bus's channel too
    }
  });
});
