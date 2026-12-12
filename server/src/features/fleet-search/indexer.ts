import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { safeJson } from '../../lib/db.js';
import { rowOf, type RunCache } from './build.js';
import { DONE_KEY, addRows, erasedProjects } from './store.js';

/**
 * Fleet search's indexer: reads CodeWorks' own event record forward from the last event it looked at (kept in kv
 * under DONE_KEY, so a restart carries on and nothing is indexed twice), and adds what build.ts allows. The first run reads
 * the events already there (the backfill); afterwards each new event wakes it.
 *
 * It never blocks CodeWorks: it reads at most CHUNK finished or failed steps at a time, reads the clock after each, and past
 * SLICE_MS of work pauses YIELD_MS (a timer, so a long backfill never keeps a core busy). A burst of new events wakes it once
 * (WAKE_MS). It reads only the events table, never a key file, a project folder or a transcript. Pruning is left to the
 * features' hourly prune. A project erased meanwhile (store.ts eraseProjectRows) is not indexed again.
 */

const CHUNK = 50;
const SLICE_MS = 15;
const WAKE_MS = 1000;
const YIELD_MS = 5;

/** `toGo`: the finished and failed steps after the place reached (what the card's "to go" shows), counted up to TO_GO_MAX. */
export interface IndexerState { indexedTo: number; latest: number; toGo: number; running: boolean }
const TO_GO_MAX = 100_000;

const states = new WeakMap<Ctx, { indexedTo: number; latest: number; running: boolean }>();
export const indexerState = (ctx: Ctx): IndexerState => {
  const latest = (ctx.db.prepare('SELECT MAX(id) AS id FROM events').get() as { id: number | null }).id ?? 0;
  const s = states.get(ctx);
  const indexedTo = s?.indexedTo ?? ctx.kv.get<number>(DONE_KEY, 0);
  const toGo = latest > indexedTo
    ? (ctx.db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM events WHERE id > ? AND kind IN ('post_tool_use', 'tool_failure') LIMIT ${TO_GO_MAX})`).get(indexedTo) as { n: number }).n
    : 0;
  return { indexedTo, latest, toGo, running: !!s?.running };
};

/** Index events after the last one looked at, a slice at a time. Resolves when it has caught up or was stopped. */
export async function catchUp(ctx: Ctx, isStopped: () => boolean = () => false): Promise<number> {
  const st = states.get(ctx) ?? { indexedTo: ctx.kv.get<number>(DONE_KEY, 0), latest: 0, running: false };
  states.set(ctx, st);
  if (st.running) return 0;
  st.running = true;
  // The place kept in kv is the truth (a restart reads it; nothing else writes it).
  st.indexedTo = ctx.kv.get<number>(DONE_KEY, st.indexedTo);
  let added = 0;
  try {
    // Only finished and failed steps are read; the place reached still moves to the newest event looked over.
    const read = ctx.db.prepare(`SELECT * FROM events WHERE id > ? AND id <= ? AND kind IN ('post_tool_use', 'tool_failure') ORDER BY id LIMIT ${CHUNK}`);
    const cache: RunCache = { projects: new Map(), erased: {} };
    for (;;) {
      if (isStopped()) break;
      const top = (ctx.db.prepare('SELECT MAX(id) AS id FROM events').get() as { id: number | null }).id ?? 0;
      if (top <= st.indexedTo) break;
      const rows = read.all(st.indexedTo, top) as Array<Omit<CwEvent, 'payload'> & { payload: string; host: string | null }>;
      cache.erased = erasedProjects(ctx.kv);
      const out = [];
      const started = Date.now();
      let last = st.indexedTo;
      let sliceFull = false;
      for (const r of rows) {
        const e = { ...r, payload: safeJson(r.payload), ...(r.host ? { host: r.host } : { host: undefined }) } as CwEvent;
        try { const row = rowOf(ctx, e, cache); if (row) out.push(row); } catch { /* a step that can't be read is left out */ }
        last = r.id;
        // The clock is read after every event: past SLICE_MS the rest waits for the next slice.
        if (Date.now() - started >= SLICE_MS) { sliceFull = true; break; }
      }
      added += addRows(ctx.db, out);
      st.indexedTo = !sliceFull && rows.length < CHUNK ? top : last;
      ctx.kv.set(DONE_KEY, st.indexedTo);
      // A pause between slices (not setImmediate), so a long backfill never keeps a core busy.
      await new Promise((r) => setTimeout(r, YIELD_MS));
    }
  } finally { st.running = false; }
  return added;
}

/** The work still under way (tests wait for it). */
const pending = new Set<Promise<unknown>>();
export async function indexerIdle(): Promise<void> { while (pending.size) await Promise.all([...pending]); }

/** The service: a catch-up now, and one shortly after new steps arrive. The function it returns stops it. */
export function startIndexer(ctx: Ctx, wakeMs = WAKE_MS): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const run = () => {
    timer = null;
    if (stopped) return;
    const job = catchUp(ctx, () => stopped).then((n) => {
      // Events that came in while it ran are picked up by the next wake.
      if (!stopped && indexerState(ctx).latest > (states.get(ctx)?.indexedTo ?? 0)) wake();
      return n;
    }).catch((err: Error) => { console.error(`CodeWorks fleet search: indexing stopped for now: ${err.message}`); });
    pending.add(job);
    void job.finally(() => pending.delete(job));
  };
  const wake = () => { if (!stopped && !timer) { timer = setTimeout(run, wakeMs); timer.unref?.(); } };
  // Every event wakes it (once per burst), so the place reached keeps up with the record (indexerState counts the steps to go).
  const listener = () => wake();
  ctx.bus.on('event', listener);
  const first = setImmediate(run);
  return () => { stopped = true; clearImmediate(first); if (timer) clearTimeout(timer); ctx.bus.off('event', listener); };
}
