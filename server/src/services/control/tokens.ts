import crypto from 'node:crypto';

/**
 * Preview/apply tokens for the Control tab. A preview route stores exactly what it showed the owner (the command, the
 * patch, the diff) under a random token; the apply route takes that payload back and acts on it, never on anything the
 * browser sends with the token. Tokens are single-use (taking one removes it, whatever happens next) and expire after
 * 10 minutes. The payload is copied when stored, so later changes to the caller's object can't alter what is applied.
 *
 * API: create(payload) -> token; take(token) -> payload | null.
 * Put a discriminator in the payload (e.g. { kind: 'claude-plugin', ... }) and check it after take(), so one route's
 * token can never be applied by another.
 */

export const TOKEN_TTL_MS = 10 * 60_000;
const MAX_LIVE = 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;

export class TokenStore {
  private live = new Map<string, { payload: unknown; expires: number }>();

  constructor(private ttlMs = TOKEN_TTL_MS, private now: () => number = Date.now) {}

  create<T>(payload: T): string {
    const t = this.now();
    for (const [k, v] of this.live) if (v.expires <= t) this.live.delete(k);
    while (this.live.size >= MAX_LIVE) this.live.delete(this.live.keys().next().value as string); // oldest first
    const token = crypto.randomBytes(24).toString('base64url');
    this.live.set(token, { payload: structuredClone(payload), expires: t + this.ttlMs });
    return token;
  }

  /** The payload stored under `token`, once; null when it is malformed, unknown, already used or expired. */
  take<T = unknown>(token: unknown): T | null {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
    const hit = this.live.get(token);
    if (!hit) return null;
    this.live.delete(token);
    return hit.expires > this.now() ? (hit.payload as T) : null;
  }

  /** Number of unexpired tokens (tests). */
  size(): number {
    const t = this.now();
    let n = 0;
    for (const v of this.live.values()) if (v.expires > t) n++;
    return n;
  }
}

/** The process-wide store every Control route shares. */
export const tokens = new TokenStore();

export function create<T>(payload: T): string { return tokens.create(payload); }
export function take<T = unknown>(token: unknown): T | null { return tokens.take<T>(token); }
