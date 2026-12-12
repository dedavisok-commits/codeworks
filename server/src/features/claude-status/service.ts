import type { Ctx } from '../../ctx.js';
import { failureKind, fetchStatus, type FailureKind, type FetchFn, type StatusAnswer } from './status.js';

/** The answer is kept this long (failures included): at most one request a minute, and only after a failure was seen. */
export const KEEP_MS = 60_000;

/** The one reader of the status page for a CodeWorks: keeps its last answer and never asks twice at once. */
export class StatusReader {
  private last: StatusAnswer | null = null;
  private inflight: Promise<StatusAnswer> | null = null;
  constructor(private readonly fetchFn?: FetchFn, private readonly now: () => number = Date.now) {}

  async read(): Promise<StatusAnswer> {
    const t = this.now();
    if (this.last && t - this.last.checkedAt < KEEP_MS) return this.last;
    if (!this.inflight) {
      this.inflight = fetchStatus(this.fetchFn, t).then((a) => { this.last = a; return a; }).finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }
}

const readers = new WeakMap<object, StatusReader>();
/** This CodeWorks' reader (tests hand in their own fetch before the first use). */
export function statusReader(ctx: object, fetchFn?: FetchFn, now?: () => number): StatusReader {
  let r = readers.get(ctx);
  if (!r) { r = new StatusReader(fetchFn, now); readers.set(ctx, r); }
  return r;
}

/** Only a failure this recent is looked up: an old one says nothing about now. */
export const RECENT_MS = 30 * 60_000;

export interface Why {
  session: string;
  kind: FailureKind;
  why: 'failed' | 'retrying';
  /** When it happened: the error's time, or the retry line's first sighting. */
  at: number;
  /** failed: Claude Code's typed name for the error, if it gave one. */
  type?: string;
}

/**
 * Why there is anything to say: the sessions that ended in an error (its typed name decides what it points at) and those
 * showing the "API error, retrying" sign. Nothing is read from the status page for a quiet day.
 */
export function reasons(ctx: Pick<Ctx, 'sessions' | 'snapshot'>, only?: string, now = Date.now()): Why[] {
  const out: Why[] = [];
  const stuck = (ctx.snapshot as { stuck?: { sessions?: Record<string, Array<{ kind?: string; since?: number }>> } }).stuck?.sessions ?? {};
  for (const v of ctx.sessions.list()) {
    if (only && v.id !== only) continue;
    if (v.hostDown || v.test) continue;
    // A failure counts only when this error is what ended the session (an older lastError belongs to a failed tool, or the
    // session crashed or failed to restart later: those have no typed name to go by) and it was recent.
    if (v.status === 'failed' && v.lastError && v.lastError.at >= v.since) {
      if (now - v.lastError.at <= RECENT_MS) out.push({ session: v.id, kind: failureKind(v.lastError.type), why: 'failed', at: v.lastError.at, ...(v.lastError.type ? { type: v.lastError.type } : {}) });
      continue;
    }
    const retry = stuck[v.id]?.find((s) => s.kind === 'retrying');
    if (retry) out.push({ session: v.id, kind: 'service', why: 'retrying', at: typeof retry.since === 'number' ? retry.since : now });
  }
  return out;
}

export interface ClaudeStatusAnswer {
  /** What the failures point at: 'service' (the page was asked), 'account' (it wasn't), or 'none' (nothing to say). */
  kind: FailureKind;
  status: StatusAnswer | null;
  /** When the failure the line is about happened (the newest that points at `kind`), or null. */
  failedAt: number | null;
  /** account: Claude Code's own name for the error. */
  errorType: string | null;
}

/** The answer for one session, or for all of them. The page is read only when a failure points at the service. */
export async function answer(ctx: Ctx, only?: string): Promise<ClaudeStatusAnswer> {
  const why = reasons(ctx, only);
  const newest = (kind: FailureKind) => why.filter((w) => w.kind === kind).sort((a, b) => b.at - a.at)[0];
  const service = newest('service');
  if (service) return { kind: 'service', status: await statusReader(ctx).read(), failedAt: service.at, errorType: null };
  const account = newest('account');
  if (account) return { kind: 'account', status: null, failedAt: account.at, errorType: account.type ?? null };
  return { kind: 'none', status: null, failedAt: null, errorType: null };
}
