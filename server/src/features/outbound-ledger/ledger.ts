import type { Ctx } from '../../ctx.js';
import type { ProxyConnection } from '../../services/browserProxy.js';

/**
 * The Outbound ledger's record (step 1): every outside host the Browser window's proxy reached, refused or
 * couldn't reach, one row per host and port, with when it was first and last seen and how many times each way. It is a
 * record, not a judgement: "reached" never means "safe".
 *
 * What is kept: host and port only (a path or a query can hold a key), never which page asked. One proxy serves the whole
 * Browser window, so a row can't say which session or project's tab made the connection.
 * Kept in CodeWorks' own database (kv `outbound-ledger:rows`), at most MAX_ROWS rows (the longest unseen go first) and
 * KEEP_DAYS days; saved at most every SAVE_EVERY_MS. Nothing clears it by hand in this step.
 */

export const KV_KEY = 'outbound-ledger:rows';
export const MAX_ROWS = 1000;
export const KEEP_DAYS = 30;
export const SAVE_EVERY_MS = 5000;
const DAY = 24 * 3600_000;

export type Outcome = ProxyConnection['outcome'];
export interface LedgerRow {
  host: string;
  port: number;
  first: number;
  last: number;
  reached: number;
  refused: number;
  failed: number;
  /** The outcome of the last connection. */
  lastOutcome: Outcome;
}

const keyOf = (host: string, port: number) => `${host}:${port}`;
const HOST = /^[a-z0-9.:_-]{1,253}$/;

function clean(raw: unknown): Map<string, LedgerRow> {
  const out = new Map<string, LedgerRow>();
  if (!Array.isArray(raw)) return out;
  for (const r of raw.slice(0, MAX_ROWS)) {
    if (!r || typeof r !== 'object') continue;
    const x = r as Record<string, unknown>;
    if (typeof x.host !== 'string' || !HOST.test(x.host) || !Number.isInteger(x.port) || (x.port as number) < 1 || (x.port as number) > 65535) continue;
    const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
    const lastOutcome = x.lastOutcome === 'refused' || x.lastOutcome === 'failed' ? x.lastOutcome : 'reached';
    out.set(keyOf(x.host, x.port as number), { host: x.host, port: x.port as number, first: n(x.first), last: n(x.last), reached: n(x.reached), refused: n(x.refused), failed: n(x.failed), lastOutcome });
  }
  return out;
}

export class Ledger {
  private rows: Map<string, LedgerRow>;
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(private ctx: Ctx, private now: () => number = Date.now) {
    this.rows = clean(ctx.kv.get<unknown>(KV_KEY, []));
  }

  /** Take one connection in. Returns false when it was dropped (bad host or port). */
  record(c: ProxyConnection): boolean {
    const host = String(c.host ?? '').toLowerCase();
    if (!HOST.test(host) || !Number.isInteger(c.port) || c.port < 1 || c.port > 65535) return false;
    const at = Number.isFinite(c.at) ? c.at : this.now();
    const k = keyOf(host, c.port);
    const row = this.rows.get(k) ?? { host, port: c.port, first: at, last: at, reached: 0, refused: 0, failed: 0, lastOutcome: c.outcome };
    row.last = Math.max(row.last, at);
    row[c.outcome] += 1;
    row.lastOutcome = c.outcome;
    this.rows.delete(k);
    this.rows.set(k, row); // newest last, so the longest unseen are first when the list is cut
    while (this.rows.size > MAX_ROWS) this.rows.delete(this.rows.keys().next().value as string);
    this.dirty = true;
    if (!this.timer) {
      this.timer = setTimeout(() => { this.timer = null; this.save(); }, SAVE_EVERY_MS);
      this.timer.unref?.(); // never keeps CodeWorks running on its own; the service's stop saves what is left
    }
    return true;
  }

  /** Newest first. */
  list(): LedgerRow[] {
    return [...this.rows.values()].sort((a, b) => b.last - a.last);
  }

  /** Drop rows not seen for KEEP_DAYS before `now` (the loader's hourly prune passes its own). Returns how many went. */
  prune(now = this.now()): number {
    const cut = now - KEEP_DAYS * DAY;
    let n = 0;
    for (const [k, r] of this.rows) if (r.last < cut) { this.rows.delete(k); n++; }
    if (n) this.dirty = true;
    this.save();
    return n;
  }

  save(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.dirty) return;
    this.dirty = false;
    try { this.ctx.kv.set(KV_KEY, [...this.rows.values()]); } catch { this.dirty = true; }
  }
}

let current: Ledger | null = null;
let currentCtx: Ctx | null = null;
/** The ledger of this CodeWorks (one per ctx, made on first use). */
export function ledgerFor(ctx: Ctx): Ledger {
  if (!current || currentCtx !== ctx) { current = new Ledger(ctx); currentCtx = ctx; }
  return current;
}
