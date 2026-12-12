import type { WindowUseEvent } from '../../win/workbook';

/**
 * Window use, the page's side of the count: what is posted for each window event. Adds are counted each time; a
 * window brought to the front is counted at most once an hour per window kind and project, so clicking around does not make
 * noise. The project is used only to tell those apart here, in this tab's memory; it is never sent (only the kind and how are).
 * Pure apart from `post`, so it can be tried with a clock of its own.
 */
export const FRONT_EVERY_MS = 60 * 60_000;
/** The most (kind, project) pairs remembered for that hour, so a long-open tab cannot grow without end. */
const REMEMBER_MAX = 500;

export interface Recorder { (e: WindowUseEvent): void }

export function makeRecorder(post: (kind: string, how: string) => void, known: (kind: string) => boolean, now: () => number = Date.now): Recorder {
  const lastFront = new Map<string, number>();
  return (e) => {
    if (!known(e.kind)) return;
    if (e.how === 'front') {
      const key = `${e.project}\u0000${e.kind}`;
      const t = now();
      const was = lastFront.get(key);
      if (was !== undefined && t - was < FRONT_EVERY_MS) return;
      lastFront.delete(key);
      lastFront.set(key, t);
      while (lastFront.size > REMEMBER_MAX) lastFront.delete(lastFront.keys().next().value as string);
    }
    post(e.kind, e.how);
  };
}
