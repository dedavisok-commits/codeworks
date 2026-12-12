import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearMarkup, flushMarkup, hasSavedMarkup, loadMarkup, markupKey, MAX_AGE_MS, MAX_PAST, onMarkupSaveResult, peekMarkup, resetMarkupStoreForTests, saveMarkup, SAVE_DELAY_MS,
  type SavedMarkup,
} from './markupStore';
import { EMPTY_SHEET, type Sheet } from './pageSheet';

// Mark up keeps a window's markup in memory and in the browser's database, so a restart of CodeWorks, a reload or a
// switch of worksheet finds it again. jsdom has no IndexedDB, so a small stand-in plays it.
//   cd web && NODE_ENV=test npx vitest run src/win/parts/markup/markupStore.test.ts

/** Just enough of IndexedDB for the store: one database, one object store, requests that answer a moment later. */
class FakeIndexedDB {
  data = new Map<string, unknown>();
  puts = 0;
  deletes = 0;
  opens = 0;
  closed = 0;
  /** Writes fail (the disk quota is used up). */
  failWrites = false;
  /** The open is blocked by another tab for a while (`blockedMs`), then goes through. */
  blockedMs = 0;
  open() {
    this.opens++;
    const rq: { result?: unknown; onsuccess?: () => void; onupgradeneeded?: () => void; onerror?: () => void; onblocked?: () => void } = {};
    const db = {
      close: () => { this.closed++; },
      createObjectStore: () => undefined,
      transaction: () => {
        const tx: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; objectStore?: () => unknown } = {};
        tx.objectStore = () => ({
          put: (v: unknown, k: string) => {
            if (this.failWrites) { queueMicrotask(() => tx.onabort?.()); return { result: undefined }; }
            this.puts++; this.data.set(k, v); return this.request(tx, undefined);
          },
          get: (k: string) => this.request(tx, this.data.get(k)),
          delete: (k: string) => { this.deletes++; this.data.delete(k); return this.request(tx, undefined); },
        });
        return tx;
      },
    };
    rq.result = db;
    if (this.blockedMs) { queueMicrotask(() => rq.onblocked?.()); setTimeout(() => { rq.onupgradeneeded?.(); rq.onsuccess?.(); }, this.blockedMs); return rq; }
    queueMicrotask(() => { rq.onupgradeneeded?.(); rq.onsuccess?.(); });
    return rq;
  }
  private request(tx: { oncomplete?: () => void }, result: unknown) {
    const rq = { result };
    queueMicrotask(() => tx.oncomplete?.());
    return rq;
  }
}

const sheet = (n: number): Sheet => ({ strokes: [{ kind: 'pen', pts: [{ x: n, y: n }] }], notes: [] });
const state = (over: Partial<Omit<SavedMarkup, 'savedAt'>> = {}): Omit<SavedMarkup, 'savedAt'> => ({
  frozen: { token: 't1', width: 800, height: 600, url: 'http://localhost/doc', title: 'Doc', place: { n: 3, of: 14 }, at: 1000 },
  picture: new Blob(['png bytes'], { type: 'image/png' }),
  hist: { past: [EMPTY_SHEET], now: sheet(1) },
  sheetNo: 3, sent: 2,
  ...over,
});
const K = markupKey('S1', 'W1');

let idb: FakeIndexedDB;
beforeEach(() => {
  vi.useFakeTimers();
  idb = new FakeIndexedDB();
  vi.stubGlobal('indexedDB', idb);
  resetMarkupStoreForTests();
});
afterEach(() => {
  resetMarkupStoreForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('markup kept for a window', () => {
  it('is keyed by session and window', () => {
    expect(markupKey('S1', 'W1')).toBe('S1:W1');
  });

  it('save: the memory copy is there at once; the database copy a moment after the last change, written once', async () => {
    saveMarkup(K, state());
    expect(peekMarkup(K)?.sheetNo).toBe(3);
    expect(idb.puts).toBe(0);
    saveMarkup(K, state({ hist: { past: [], now: sheet(2) } }));
    saveMarkup(K, state({ hist: { past: [], now: sheet(3) } }));
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    expect(idb.puts).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(idb.puts).toBe(1); // one write for three changes, of the last
    expect((idb.data.get(K) as SavedMarkup).hist.now).toEqual(sheet(3));
  });

  it('restore: everything comes back, from memory at once, and from the database after a reload', async () => {
    const s = state();
    saveMarkup(K, s);
    await flushMarkup(K);
    expect(await loadMarkup(K)).toMatchObject({ frozen: s.frozen, hist: s.hist, sheetNo: 3, sent: 2 });
    // A reload: nothing in memory, the database remains.
    resetMarkupStoreForTests();
    expect(peekMarkup(K)).toBeNull();
    const back = await loadMarkup(K);
    expect(back).toMatchObject({ frozen: s.frozen, hist: s.hist, sheetNo: 3, sent: 2 });
    expect(back?.picture).toBeInstanceOf(Blob);
    expect(await hasSavedMarkup(K)).toBe(true);
    expect(peekMarkup(K)).not.toBeNull(); // and now it answers from memory
    // Another window has nothing.
    expect(await loadMarkup(markupKey('S1', 'W2'))).toBeNull();
  });

  it('clear: memory and database are emptied, and a save still waiting is dropped', async () => {
    saveMarkup(K, state());
    await flushMarkup(K);
    saveMarkup(K, state({ sheetNo: 9 })); // waiting
    clearMarkup(K);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 3);
    expect(peekMarkup(K)).toBeNull();
    expect(idb.data.has(K)).toBe(false);
    expect(idb.puts).toBe(1); // only the flushed one: the waiting save never landed after the clear
    resetMarkupStoreForTests();
    expect(await loadMarkup(K)).toBeNull();
  });

  it('flush writes at once; flushing everything writes every window that changed', async () => {
    saveMarkup(K, state());
    saveMarkup(markupKey('S1', 'W2'), state({ sheetNo: 5 }));
    await flushMarkup();
    expect(idb.puts).toBe(2);
    await flushMarkup(); // nothing new
    expect(idb.puts).toBe(2);
  });

  it('leaving the page (pagehide, or hidden) writes what is waiting', async () => {
    saveMarkup(K, state());
    expect(idb.puts).toBe(0);
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(idb.puts).toBe(1);
    saveMarkup(K, state({ sheetNo: 4 }));
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(idb.puts).toBe(2);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('the undo steps are bounded: the newest MAX_PAST stay', () => {
    const past = Array.from({ length: MAX_PAST + 50 }, (_, i) => sheet(i));
    saveMarkup(K, state({ hist: { past, now: sheet(999) } }));
    const kept = peekMarkup(K)!.hist;
    expect(kept.past).toHaveLength(MAX_PAST);
    expect(kept.past[0]).toEqual(sheet(50));
    expect(kept.past.at(-1)).toEqual(sheet(MAX_PAST + 49));
    expect(kept.now).toEqual(sheet(999));
  });

  it('an old markup is dropped when read, from memory and from the database', async () => {
    saveMarkup(K, state());
    await flushMarkup(K);
    await vi.advanceTimersByTimeAsync(MAX_AGE_MS + 1000);
    expect(peekMarkup(K)).toBeNull();
    expect(await loadMarkup(K)).toBeNull();
    expect(idb.data.has(K)).toBe(false); // gone from the database too
    // One written long ago, found only there.
    idb.data.set(K, { ...state(), savedAt: Date.now() - MAX_AGE_MS - 1 });
    expect(await loadMarkup(K)).toBeNull();
    expect(idb.data.has(K)).toBe(false);
  });

  it('something in the database that is not a markup is ignored and removed', async () => {
    idb.data.set(K, { savedAt: Date.now(), frozen: {}, hist: {}, picture: 'not a blob' });
    expect(await loadMarkup(K)).toBeNull();
    expect(idb.data.has(K)).toBe(false);
  });
});

describe('a save that fails is told', () => {
  it('a full or refused database: false, then true once a write goes through; the memory copy keeps working', async () => {
    const told: boolean[] = [];
    onMarkupSaveResult((ok) => told.push(ok));
    idb.failWrites = true;
    saveMarkup(K, state());
    await flushMarkup(K);
    expect(told).toEqual([false]);
    expect(peekMarkup(K)?.sheetNo).toBe(3);
    idb.failWrites = false;
    saveMarkup(K, state({ sheetNo: 4 }));
    await flushMarkup(K);
    expect(told).toEqual([false, true]);
  });

  it('no database at all is not a failure to warn about; a database that will not open is', async () => {
    const told: boolean[] = [];
    onMarkupSaveResult((ok) => told.push(ok));
    vi.stubGlobal('indexedDB', undefined);
    resetMarkupStoreForTests();
    onMarkupSaveResult((ok) => told.push(ok));
    saveMarkup(K, state());
    await flushMarkup(K);
    expect(told).toEqual([]);
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('SecurityError'); } });
    saveMarkup(K, state());
    await flushMarkup(K);
    expect(told).toEqual([false]);
  });

  it('a database that opens after a blocked open was given up is closed, not left holding the database', async () => {
    idb.blockedMs = 200;
    saveMarkup(K, state());
    await flushMarkup(K); // the open was blocked: nothing was kept
    expect(idb.puts).toBe(0);
    expect(idb.closed).toBe(0);
    await vi.advanceTimersByTimeAsync(300);
    expect(idb.closed).toBe(1); // the late connection was closed
    idb.blockedMs = 0;
    saveMarkup(K, state({ sheetNo: 6 }));
    await flushMarkup(K); // and the next save opens again and works
    expect(idb.puts).toBe(1);
  });

  it('what a page on its way had got to, and a message the box refused, are kept and come back', async () => {
    const run = { sendId: 'send-0001', sendSheet: '{"x":1}', moveId: 'move-0001', moved: true };
    const unsent = { text: 'PAGE MESSAGE', why: 'Claude is asking you something' };
    saveMarkup(K, state({ run, unsent }));
    await flushMarkup(K);
    resetMarkupStoreForTests();
    expect(await loadMarkup(K)).toMatchObject({ run, unsent });
  });
});

describe('without a database', () => {
  it('no IndexedDB (a private window, jsdom): the memory copy works and nothing throws', async () => {
    vi.stubGlobal('indexedDB', undefined);
    resetMarkupStoreForTests();
    expect(() => saveMarkup(K, state())).not.toThrow();
    await expect(flushMarkup()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 2);
    expect((await loadMarkup(K))?.sheetNo).toBe(3);
    expect(() => clearMarkup(K)).not.toThrow();
    expect(await loadMarkup(K)).toBeNull();
  });

  it('a database that refuses to open, or fails in the middle, never throws either', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('SecurityError'); } });
    resetMarkupStoreForTests();
    saveMarkup(K, state());
    await flushMarkup(K);
    expect((await loadMarkup(K))?.sheetNo).toBe(3);
    clearMarkup(K);
    // A transaction that throws.
    vi.stubGlobal('indexedDB', { open: () => { const rq: { result: unknown; onsuccess?: () => void } = { result: { transaction: () => { throw new Error('InvalidStateError'); } } }; queueMicrotask(() => rq.onsuccess?.()); return rq; } });
    resetMarkupStoreForTests();
    saveMarkup(K, state());
    await expect(flushMarkup(K)).resolves.toBeUndefined();
    expect((await loadMarkup(K))?.sheetNo).toBe(3);
  });

  it('a database that could not open is tried again next time', async () => {
    vi.stubGlobal('indexedDB', undefined);
    resetMarkupStoreForTests();
    saveMarkup(K, state());
    await flushMarkup(K);
    vi.stubGlobal('indexedDB', idb);
    saveMarkup(K, state({ sheetNo: 7 }));
    await flushMarkup(K);
    expect(idb.puts).toBe(1);
    expect((idb.data.get(K) as SavedMarkup).sheetNo).toBe(7);
  });
});
