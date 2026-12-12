import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';

/**
 * Put text in a session's Conversation message box from the server side (phone screenshots, Android Share): every
 * open CodeWorks window is offered it, and the first Conversation window of that session to claim it inserts it,
 * unsent. Nobody claims it within the wait (no Conversation window open): the caller falls back to Claude's input
 * line in the terminal, as before.
 */
const pending = new Map<string, { resolve: (ok: boolean) => void }>();

export function offerToMessageBox(ctx: Ctx, sessionId: string, text: string, waitMs = 2500): Promise<boolean> {
  const id = crypto.randomUUID();
  const claimed = new Promise<boolean>((resolve) => {
    pending.set(id, { resolve });
    setTimeout(() => { if (pending.delete(id)) resolve(false); }, waitMs).unref();
  });
  ctx.bus.broadcast({ t: 'deliver', id, sessionId, text });
  return claimed;
}

/** A Conversation window takes the offer; only the first one gets true. */
export function claimDelivery(id: string): boolean {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  p.resolve(true);
  return true;
}
