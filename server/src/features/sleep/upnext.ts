import type { SessionView } from '../../lib/state.js';
import { featureOn } from '../loader.js';

/**
 * Up next's view of a sleeping session (services/upNext.ts check()). A session asleep is not an ended one: its jobs are not
 * paused. A job that comes due wakes it only when the job was lined up from the person's own browser (UpNextJob.byPerson,
 * recorded by routes/upNext.ts with lib/personCheck.ts, the same proof Wake needs). Any other due job (a Claude session or
 * anything else that can write the list) only marks the session "waiting to wake": nothing is started or sent until the person
 * presses Wake. Light on purpose (no imports of the sleeper), as fuel-stop/hold.ts is: the feature's service sets the hooks while
 * it is on and clears them when it is turned off.
 */
export interface Waker { wake(sessionId: string): void; pending(sessionId: string, on: boolean): void }
let waker: Waker | null = null;
export function setWaker(w: Waker | null): void { waker = w; }

/** True when the session is asleep and the feature is on (Up next then leaves it alone). `due`: who lined up the job that is ready, or null. */
export function sleepingFor(v: SessionView, due: () => 'person' | 'other' | null): boolean {
  try {
    if (!v.asleep || v.tmux || !featureOn('sleep')) return false;
    const d = due();
    if (waker) {
      if (d === 'person') { waker.pending(v.id, false); waker.wake(v.id); } else waker.pending(v.id, d === 'other');
    }
    return true;
  } catch { return false; }
}
