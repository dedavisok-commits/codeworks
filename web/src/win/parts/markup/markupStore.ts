import type { History } from './pageSheet';

/**
 * Mark up a page: one window's markup kept safe. Everything PageMarkup shows (the frozen
 * picture, the marks and their undo steps, the page number, how many pages went) is saved here after every change, in
 * memory (a window that is closed and opened again, or a worksheet switch, gets it back at once) and in the browser's own
 * database (IndexedDB: a page reload, a restart of the browser tab or of CodeWorks gets it back). It is cleared when the
 * markup closes normally. Nothing here ever throws: with no database (a private window, a test) the memory copy still
 * works.
 */

/** What the server said about the frozen picture (POST /api/browser/markup/freeze), plus when it was taken. */
export interface SavedFrozen {
  token: string; width: number; height: number; url: string; title: string; place: { n: number; of: number } | null;
  /** The server's clock when the picture was taken (ms): a tab opened after it means the browser has restarted since. */
  at?: number;
}

/**
 * Where a page on its way had got to, so a window opened again in the middle of it neither sends the page twice nor moves
 * on twice: the ids it asked with (the server answers a repeat of an id with the first answer), the sheet the send id is
 * for, and whether the tab already moved on.
 */
export interface SavedRun { sendId?: string; sendSheet?: string; moveId?: string; moved?: boolean; last?: boolean }

export interface SavedMarkup {
  frozen: SavedFrozen;
  /** The frozen picture itself, a PNG. */
  picture: Blob;
  hist: History;
  sheetNo: number;
  sent: number;
  /** A page that was saved but whose message the message box refused: kept to try again. */
  unsent?: { text: string; why: string };
  run?: SavedRun;
  savedAt: number;
}

/** Undo steps kept (the oldest go first): a sheet with hundreds of strokes would otherwise grow without end. */
export const MAX_PAST = 100;
/** A saved markup older than this is dropped when read. */
export const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Saves wait this long after the last change (a stroke is many changes), and go at once when the page is left. */
export const SAVE_DELAY_MS = 300;

const DB_NAME = 'cw-markup';
const STORE = 'markups';

export const markupKey = (sessionId: string, winId: string) => `${sessionId}:${winId}`;

const memory = new Map<string, SavedMarkup>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const dirty = new Set<string>();

/** The state with its undo steps bounded. */
function bounded(s: SavedMarkup): SavedMarkup {
  return s.hist.past.length > MAX_PAST ? { ...s, hist: { ...s.hist, past: s.hist.past.slice(-MAX_PAST) } } : s;
}
const fresh = (s: SavedMarkup | undefined | null, now = Date.now()): s is SavedMarkup => !!s && now - s.savedAt <= MAX_AGE_MS;

/* ---- IndexedDB, every call guarded ---- */

let dbPromise: Promise<IDBDatabase | null> | null = null;
const hasIndexedDb = () => !!(globalThis as { indexedDB?: IDBFactory }).indexedDB;
function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    // A database that opens after the wait was given up (blocked by another tab, then freed) is closed at once, so it
    // doesn't hold the database against the next open or an upgrade.
    const done = (db: IDBDatabase | null) => { if (settled) { try { db?.close(); } catch { /* closed */ } return; } settled = true; resolve(db); };
    try {
      const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
      if (!idb) { done(null); return; }
      const rq = idb.open(DB_NAME, 1);
      rq.onupgradeneeded = () => { try { rq.result.createObjectStore(STORE); } catch { /* exists */ } };
      rq.onsuccess = () => done(rq.result);
      rq.onerror = () => done(null);
      rq.onblocked = () => done(null);
    } catch { done(null); }
  });
  // A database that couldn't open is tried again next time (a private window may allow it later), not remembered as failed.
  void dbPromise.then((db) => { if (!db) dbPromise = null; });
  return dbPromise;
}

/** One request in its own transaction: `ok` once the transaction completed, with the request's answer. */
async function idbRun<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | null): Promise<{ ok: boolean; value?: T }> {
  try {
    const db = await openDb();
    if (!db) return { ok: false };
    return await new Promise<{ ok: boolean; value?: T }>((resolve) => {
      try {
        const tx = db.transaction(STORE, mode);
        const rq = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve({ ok: true, value: rq ? (rq.result as T) : undefined });
        tx.onerror = () => resolve({ ok: false });
        tx.onabort = () => resolve({ ok: false });
      } catch { resolve({ ok: false }); }
    });
  } catch { return { ok: false }; }
}

/** Told after every write to the database: true when it was kept, false when it could not be (full, blocked, refused). */
const listeners = new Set<(ok: boolean) => void>();
export function onMarkupSaveResult(fn: (ok: boolean) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
const told = (ok: boolean) => { for (const fn of [...listeners]) { try { fn(ok); } catch { /* a listener's own trouble */ } } };

/* ---- saving ---- */

async function writeNow(key: string): Promise<void> {
  clearTimeout(timers.get(key)); timers.delete(key);
  if (!dirty.delete(key)) return;
  const s = memory.get(key);
  if (!s) return;
  // No database at all (jsdom, an old browser) is not a failure to warn about; one that refuses or is full is.
  if (!hasIndexedDb()) return;
  const r = await idbRun('readwrite', (st) => st.put(s, key));
  told(r.ok);
}

/**
 * Remember this window's markup. The memory copy is updated at once; the database copy a moment after the last change
 * (so a stroke being drawn isn't written again for every point), or sooner when the page is left (flushMarkup).
 */
export function saveMarkup(key: string, state: Omit<SavedMarkup, 'savedAt'>): void {
  try {
    installLeaveFlush();
    memory.set(key, bounded({ ...state, savedAt: Date.now() }));
    dirty.add(key);
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { void writeNow(key); }, SAVE_DELAY_MS));
  } catch { /* never in the way of drawing */ }
}

/** Write what is waiting now: one window's, or every window's. Called when the page is hidden or closing. */
export async function flushMarkup(key?: string): Promise<void> {
  try { await Promise.all([...(key ? [key] : [...dirty])].map((k) => writeNow(k))); } catch { /* ignore */ }
}

/** The markup closed normally (or was given up): nothing is kept, and a save still waiting is dropped. */
export function clearMarkup(key: string): void {
  try {
    memory.delete(key); dirty.delete(key);
    clearTimeout(timers.get(key)); timers.delete(key);
    void idbRun('readwrite', (st) => st.delete(key));
  } catch { /* ignore */ }
}

/* ---- reading ---- */

/** The memory copy only (answers at once); null when there is none or it is too old. */
export function peekMarkup(key: string): SavedMarkup | null {
  const s = memory.get(key);
  if (fresh(s)) return s;
  if (s) memory.delete(key);
  return null;
}

/** This window's saved markup: the memory copy, else the database's. Too old a copy is dropped. Null when there is none. */
export async function loadMarkup(key: string): Promise<SavedMarkup | null> {
  const m = peekMarkup(key);
  if (m) return m;
  try {
    const s = (await idbRun<SavedMarkup>('readonly', (st) => st.get(key))).value;
    if (!s) return null;
    if (!fresh(s) || !(s.picture instanceof Blob) || !s.frozen || !s.hist?.now) { void idbRun('readwrite', (st) => st.delete(key)); return null; }
    memory.set(key, s);
    return s;
  } catch { return null; }
}

/** Whether a (fresh) markup is kept for this window: memory first, then the database. */
export async function hasSavedMarkup(key: string): Promise<boolean> {
  return !!(await loadMarkup(key));
}

/* ---- leaving the page ---- */

let leaving = false;
/** Flush when the page is hidden or going away. Installed once, the first time something is saved. */
export function installLeaveFlush(): void {
  if (leaving || typeof window === 'undefined') return;
  leaving = true;
  const flush = () => { void flushMarkup(); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
}

/** For tests: forget everything held in memory and any waiting save (the database copy is not touched). */
export function resetMarkupStoreForTests(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear(); dirty.clear(); memory.clear(); dbPromise = null; listeners.clear();
}
