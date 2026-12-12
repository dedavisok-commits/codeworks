import { PROFILE } from '../profile';

/**
 * The owner's name in wording ("the owner" at home; on a clean server the first name typed at setup, which the server sends
 * with /api/edition and /api/me). Read at render time, so module-level text that names the owner must be a function.
 */
let name: string | null = PROFILE.ownerName;

export function owner(): string { return name ?? 'the owner'; }
/** "Alex's" / "Chris'" / "the owner's". */
export function ownerPossessive(): string { const n = owner(); return n.endsWith('s') ? `${n}'` : `${n}'s`; }
/** The server said who the owner is (App.tsx). An empty or missing name keeps the current one. */
export function setOwner(n: unknown): void { if (typeof n === 'string' && n.trim()) name = n.trim().slice(0, 60); }
