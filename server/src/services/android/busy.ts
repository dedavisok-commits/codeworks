/**
 * Which phones have something running on them, shared by the routes that must not overlap: an install, an uninstall or
 * clear (routes/androidApps.ts) and a mobile flow run (features/android-flows). Keys are adb serials AND the phone's
 * own id (testPhones.readIdentity: ro.serialno, or avd:<name> for an emulator), so the same phone on two connections
 * (USB and Wi-Fi) counts once. Every route takes its keys through a PhoneHold, which refuses a key something else holds.
 */
export const installing = new Set<string>();
export const removing = new Set<string>();
export const flowRuns = new Set<string>();

export type Busy = 'install' | 'remove' | 'flow';
const SETS: Record<Busy, Set<string>> = { install: installing, remove: removing, flow: flowRuns };
const ORDER: Busy[] = ['install', 'remove', 'flow'];

/**
 * What runs on this key (an adb serial or a phone id), not counting what `held` holds itself, or null. A key is in a set
 * only while one job holds it (a job takes a key only after checking it is free), so skipping the caller's own holds is
 * exact: on USB the adb serial IS the phone's id, and a job that holds it as its serial must not refuse itself.
 */
export function busyOn(key: string, held: ReadonlyArray<readonly [Busy, string]> = []): Busy | null {
  for (const k of ORDER) if (SETS[k].has(key) && !held.some(([hk, hv]) => hk === k && hv === key)) return k;
  return null;
}

/** One job's keys on a phone: take() each key (its serial, then its id once read) before adb runs; release() at the end. */
export class PhoneHold {
  private held: Array<[Busy, string]> = [];
  constructor(private readonly kind: Busy) {}
  /** null when the key is now held by this job; otherwise what runs there, and nothing is taken. */
  take(key: string): Busy | null {
    const b = busyOn(key, this.held);
    if (b) return b;
    if (!this.held.some(([k, v]) => k === this.kind && v === key)) { SETS[this.kind].add(key); this.held.push([this.kind, key]); }
    return null;
  }
  release(): void {
    for (const [k, v] of this.held) SETS[k].delete(v);
    this.held = [];
  }
}
