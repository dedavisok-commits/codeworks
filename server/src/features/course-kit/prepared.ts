import crypto from 'node:crypto';
import type { AssignmentPlan, Course } from './format.js';

/**
 * A course read by the preview, held in memory for a few minutes so Get assignment does not fetch again: a New project part is held
 * to a few seconds by the loader, and a network fetch can take longer. What Get uses is what the student was shown (same digest),
 * and a token is only good for the process that made it. Nothing is written to disk.
 */
export interface Prepared { token: string; at: number; source: string; commit: string; course: Course; plan: AssignmentPlan; /** The text read, by path from the repository's top: Get checks it again. */ files: Record<string, string> }

const KEEP_MS = 15 * 60_000;
const MAX = 8;
const held = new Map<string, Prepared>();

export function hold(p: Omit<Prepared, 'token' | 'at'>, now = Date.now()): Prepared {
  for (const [k, v] of held) if (now - v.at > KEEP_MS) held.delete(k);
  while (held.size >= MAX) held.delete(held.keys().next().value as string);
  const token = crypto.randomBytes(16).toString('hex');
  const full = { ...p, token, at: now };
  held.set(token, full);
  return full;
}

export function take(token: unknown, now = Date.now()): Prepared | null {
  if (typeof token !== 'string') return null;
  const p = held.get(token);
  if (!p || now - p.at > KEEP_MS) { held.delete(token as string); return null; }
  return p;
}

export function forgetAll(): void { held.clear(); }
