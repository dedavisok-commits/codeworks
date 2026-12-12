import { PROTOCOL, type ScreenMsg, type ScreenMsgBody } from './protocol';
import type { Transport } from './bus';

/*
 * Tests only (nothing in the app imports this): stand-ins for what the screens need from the browser, so a test can
 * play the other windows. A fake BroadcastChannel (fakeChannel) and fake Web Locks (fakeLocks, installLocks).
 * Both act a promise turn later, as the real ones act later too: `await settle()` lets them, also under fake timers.
 *
 *   const ch = fakeChannel(), locks = fakeLocks();
 *   bus.setTransportForTest(ch.window('me'));        // the window under test
 *   installLocks(locks.client('me'));                 // its navigator.locks
 *   const main = ch.window('main');                   // the test plays main
 *   const letGo = await locks.hold('main', 'cw-owner');
 *   main.send({ t: 'main-hello', owner: 'M' });
 *   await settle();
 *   main.heardOf('screen-state');                     // what the window under test said
 */

/** Let every waiting promise callback run (fake lock grants and fake channel deliveries are promise callbacks). */
export async function settle(rounds = 50) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

export interface FakeWindow extends Transport {
  readonly name: string;
  /** What this window heard from the others, oldest first. */
  readonly heard: ScreenMsg[];
  /** What this window posted. */
  readonly sent: ScreenMsg[];
  /** Post as this window; `v` is added (PROTOCOL) unless the message has its own. Anything goes, junk included. */
  send(m: ScreenMsgBody | Record<string, unknown> | null): void;
  /** The messages of one kind it heard. */
  heardOf<T extends ScreenMsg['t']>(t: T): Array<Extract<ScreenMsg, { t: T }>>;
  /** Hears nothing more (the window closed). */
  close(): void;
}

/** A fake BroadcastChannel: each window hears the others' posts (never its own), each its own copy, a promise turn later. */
export function fakeChannel() {
  const wins = new Set<FakeWindow & { deliver(m: unknown): void; closed: boolean }>();
  const all: Array<{ from: string; m: unknown }> = [];
  const makeWindow = (name: string): FakeWindow => {
    const fns = new Set<(data: unknown) => void>();
    const w = {
      name, heard: [] as ScreenMsg[], sent: [] as ScreenMsg[], closed: false,
      post(m: ScreenMsg) {
        if (w.closed) return;
        w.sent.push(m);
        all.push({ from: name, m });
        const targets = [...wins].filter((x) => x !== w);
        void Promise.resolve().then(() => { for (const x of targets) x.deliver(structuredClone(m)); });
      },
      listen(fn: (data: unknown) => void) { fns.add(fn); return () => { fns.delete(fn); }; },
      deliver(m: unknown) {
        if (w.closed) return;
        w.heard.push(m as ScreenMsg);
        for (const fn of [...fns]) fn(m);
      },
      send(m: ScreenMsgBody | Record<string, unknown> | null) {
        w.post((m && typeof m === 'object' && !('v' in m) ? { ...m, v: PROTOCOL } : m) as ScreenMsg);
      },
      heardOf<T extends ScreenMsg['t']>(t: T) { return w.heard.filter((x) => !!x && x.t === t) as Array<Extract<ScreenMsg, { t: T }>>; },
      close() { w.closed = true; wins.delete(w); },
    };
    wins.add(w);
    return w;
  };
  return {
    /** A window on the channel (a fake one, or the transport of the window under test). */
    window: makeWindow,
    /** Every post on the channel, in order, and who posted it. */
    all,
  };
}

export interface FakeLockInfo { name: string; mode: 'exclusive'; clientId: string }
type Grant = { name: string; mode: 'exclusive' } | null;
type Opts = { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal };
/** One window's navigator.locks (exclusive locks: what the screens use). */
export interface FakeLockManager {
  request(name: string, cb: (lock: Grant) => unknown): Promise<unknown>;
  request(name: string, opts: Opts, cb: (lock: Grant) => unknown): Promise<unknown>;
  query(): Promise<{ held: FakeLockInfo[]; pending: FakeLockInfo[] }>;
}

/**
 * Fake Web Locks for several windows (clients): a lock is held until its callback's promise settles, the next request
 * in line gets it then, `ifAvailable` gets null at once when it is taken or someone waits, and a `signal` takes a
 * waiting request out of the line (AbortError). As in browsers, `signal` with `ifAvailable` or `steal` is refused.
 */
export function fakeLocks() {
  interface Req { name: string; client: string; cb: (lock: Grant) => unknown; resolve(v: unknown): void; reject(e: unknown): void; signal?: AbortSignal; onAbort?: () => void }
  const held = new Map<string, Req>();
  const queue: Req[] = [];
  const dead = new Set<string>();

  const pump = (name: string) => {
    if (held.has(name)) return;
    const i = queue.findIndex((q) => q.name === name);
    if (i < 0) return;
    const [req] = queue.splice(i, 1);
    if (req.onAbort) req.signal?.removeEventListener('abort', req.onAbort);
    held.set(name, req);
    void Promise.resolve().then(() => req.cb({ name, mode: 'exclusive' })).then(
      (v) => { letGo(req); req.resolve(v); },
      (e) => { letGo(req); req.reject(e); },
    );
  };
  const letGo = (req: Req) => {
    if (held.get(req.name) !== req) return;
    held.delete(req.name);
    pump(req.name);
  };

  const client = (id: string): FakeLockManager => ({
    request(name: string, a: Opts | ((lock: Grant) => unknown), b?: (lock: Grant) => unknown) {
      const opts: Opts = typeof a === 'function' ? {} : a ?? {};
      const cb = (typeof a === 'function' ? a : b)!;
      return new Promise((resolve, reject) => {
        if (dead.has(id)) return; // a closed window asks nothing
        if (opts.signal && (opts.ifAvailable || opts.steal)) { reject(new DOMException('signal with ifAvailable or steal', 'NotSupportedError')); return; }
        if (opts.signal?.aborted) { reject(new DOMException('The request was aborted.', 'AbortError')); return; }
        if (opts.ifAvailable && (held.has(name) || queue.some((q) => q.name === name))) {
          void Promise.resolve().then(() => cb(null)).then(resolve, reject);
          return;
        }
        const req: Req = { name, client: id, cb, resolve, reject, signal: opts.signal };
        if (opts.signal) {
          req.onAbort = () => {
            const i = queue.indexOf(req);
            if (i < 0) return; // already granted: a signal no longer matters
            queue.splice(i, 1);
            reject(new DOMException('The request was aborted.', 'AbortError'));
          };
          opts.signal.addEventListener('abort', req.onAbort, { once: true });
        }
        queue.push(req);
        pump(name);
      });
    },
    async query() {
      return {
        held: [...held.values()].map((r) => ({ name: r.name, mode: 'exclusive' as const, clientId: r.client })),
        pending: queue.map((r) => ({ name: r.name, mode: 'exclusive' as const, clientId: r.client })),
      };
    },
  });

  return {
    /** The navigator.locks of one window. */
    client,
    /** Another window takes `name` (waiting in line if need be) and keeps it until the function it resolves to is called. */
    hold(clientId: string, name: string): Promise<() => void> {
      return new Promise((granted) => {
        void client(clientId).request(name, () => new Promise<void>((letGoNow) => granted(() => letGoNow())));
      });
    },
    /** That window closed: what it held is let go, what it waited for is dropped, and it asks for nothing more. */
    close(clientId: string) {
      dead.add(clientId);
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].client === clientId) queue.splice(i, 1);
      for (const req of [...held.values()]) if (req.client === clientId) letGo(req);
    },
    held: (): FakeLockInfo[] => [...held.values()].map((r) => ({ name: r.name, mode: 'exclusive', clientId: r.client })),
    pending: (): FakeLockInfo[] => queue.map((r) => ({ name: r.name, mode: 'exclusive', clientId: r.client })),
  };
}

/** Give this test window a navigator.locks (jsdom has none, so screens count as unsupported), or take it away (null). */
export function installLocks(m: FakeLockManager | null) {
  if (m) Object.defineProperty(navigator, 'locks', { value: m, configurable: true, writable: true });
  else delete (navigator as unknown as { locks?: unknown }).locks;
}

const restores: Array<() => void> = [];
/**
 * Set a property of a browser object for one test (window.screenX, window.open, screen.availWidth, navigator.userAgent,
 * document.visibilityState...): jsdom's are getters that vi.spyOn can't always replace. restoreProps puts them back.
 */
export function stubProp(o: object, key: string, value: unknown) {
  const own = Object.getOwnPropertyDescriptor(o, key);
  Object.defineProperty(o, key, { value, configurable: true, writable: true });
  restores.push(() => { if (own) Object.defineProperty(o, key, own); else delete (o as Record<string, unknown>)[key]; });
}
export function restoreProps() {
  while (restores.length) restores.pop()!();
}
