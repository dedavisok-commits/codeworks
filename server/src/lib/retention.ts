/**
 * How long CodeWorks keeps its own records (server/src/features/retention/). One place the
 * stores' prunes read their periods from: the activity record (events, lib/db.ts EventStore.prune, called by index.ts),
 * the error inbox's fixed and ignored entries (services/errorInbox.ts), the clipboard history's unpinned items (a count,
 * routes/clipboard.ts), and the ordinary restore points (services/restorePoints.ts; the starter, stays pinned and
 * is never pruned by age). Fleet search follows the activity record.
 *
 * The defaults are what CodeWorks always kept, so nothing changes unless the person changes it. While the retention feature
 * is on, its service hands its own settings in (setRetentionSource); off, the defaults apply again. Only CodeWorks' own
 * stores read this: never Claude Code's transcripts, a project's files or anything outside CodeWorks' database and folders.
 */

export interface Retention {
  /** Activity events, in days. */
  eventsDays: number;
  /** Fixed and ignored error inbox entries, in days (open ones stay). */
  errorsDays: number;
  /** Unpinned clipboard items kept (a count, the newest; pinned items stay). */
  clipboardKeep: number;
  /** Ordinary restore points, in hours (the starter is pinned and stays). */
  restoreHours: number;
}

export const RETENTION_DEFAULTS: Readonly<Retention> = Object.freeze({ eventsDays: 30, errorsDays: 30, clipboardKeep: 50, restoreHours: 48 });

/** The limits each period may take. */
export const RETENTION_LIMITS: Readonly<Record<keyof Retention, { min: number; max: number }>> = Object.freeze({
  eventsDays: { min: 1, max: 3650 },
  errorsDays: { min: 1, max: 3650 },
  clipboardKeep: { min: 1, max: 1000 },
  restoreHours: { min: 1, max: 8760 },
});

let source: (() => Partial<Retention> | undefined) | null = null;

/** The retention feature's service sets this while it is on, and clears it (null) when it stops. */
export function setRetentionSource(fn: (() => Partial<Retention> | undefined) | null): void { source = fn; }

/** The periods now: each value checked against its limits, anything missing or wrong taking its default. */
export function retention(): Retention {
  let got: Partial<Retention> | undefined;
  try { got = source?.(); } catch { got = undefined; }
  const out = { ...RETENTION_DEFAULTS };
  for (const k of Object.keys(RETENTION_LIMITS) as Array<keyof Retention>) {
    const v = got?.[k];
    const l = RETENTION_LIMITS[k];
    if (typeof v === 'number' && Number.isInteger(v) && v >= l.min && v <= l.max) out[k] = v;
  }
  return out;
}

/** The ordinary restore points' keeping time in milliseconds. */
export const restoreKeepMs = (): number => retention().restoreHours * 3600_000;
