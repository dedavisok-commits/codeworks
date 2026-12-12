import { HZ, type ProcNode } from './procs.js';

/**
 * The badges. They tell and never act, in plain words and never as a verdict.
 *  - spinning: the program has used about a full core for its whole life, and has run at least SPIN_MIN_SEC. This comes from its
 *    own CPU time, so it needs no watching.
 *  - silent: while a view of the session was open, the program slept with no CPU time, no reads and no writes for SILENT_MIN_SEC.
 *    This needs watching (a view open), so the text says so. A program waiting on a network reply looks silent.
 * The times are placeholders to set from use, not measured.
 */
export const SPIN_MIN_SEC = 10 * 60;
export const SPIN_SHARE = 0.9;
export const SILENT_MIN_SEC = 12 * 60;
/** Readings further apart than this are not one watch: the quiet clock starts again. */
export const WATCH_GAP_MS = 5 * 60_000;
const MAX_WATCHED = 600;

export interface Badge { kind: 'spinning' | 'silent'; text: string }

interface Seen { ticks: number; rchar: number | null; wchar: number | null; at: number; quietSince: number; cpu: number | null }

const minutes = (sec: number): string => { const m = Math.max(1, Math.round(sec / 60)); return `${m} minute${m === 1 ? '' : 's'}`; };

export class Watcher {
  private seen = new Map<string, Seen>();
  private order: string[] = [];

  /** Takes one reading of the tree: the CPU share since the last one, and each program's badge. */
  update(nodes: ProcNode[], now: number): Map<number, { cpu: number | null; badge?: Badge }> {
    const out = new Map<number, { cpu: number | null; badge?: Badge }>();
    const live = new Set<string>();
    for (const n of nodes) {
      const key = `${n.pid}:${n.start}`;
      live.add(key);
      const prev = this.seen.get(key);
      let cpu: number | null = null;
      let quietSince = now;
      if (prev) {
        const dt = (now - prev.at) / 1000;
        if (dt >= 1) cpu = Math.max(0, Math.round(((n.ticks - prev.ticks) / HZ / dt) * 1000) / 10);
        else cpu = prev.cpu;
        const same = n.ticks === prev.ticks && n.rchar === prev.rchar && n.wchar === prev.wchar;
        quietSince = now - prev.at > WATCH_GAP_MS || !same ? now : prev.quietSince;
      } else this.order.push(key);
      this.seen.set(key, { ticks: n.ticks, rchar: n.rchar, wchar: n.wchar, at: now, quietSince, cpu });
      let badge: Badge | undefined;
      if (n.kind !== 'terminal' && n.elapsedSec >= SPIN_MIN_SEC && n.ticks / HZ >= n.elapsedSec * SPIN_SHARE) {
        badge = { kind: 'spinning', text: `Has used about a full core for its ${minutes(n.elapsedSec)} of running` };
      } else if (n.kind !== 'terminal' && n.state === 'S' && (now - quietSince) / 1000 >= SILENT_MIN_SEC && prev) {
        badge = { kind: 'silent', text: `No CPU, reads or writes for ${minutes((now - quietSince) / 1000)} while watched (a program waiting on a network reply looks like this)` };
      }
      out.set(n.pid, { cpu, ...(badge ? { badge } : {}) });
    }
    // Forget programs that are gone, and keep the table small.
    for (const k of [...this.order]) if (!live.has(k)) { this.seen.delete(k); this.order.splice(this.order.indexOf(k), 1); }
    while (this.order.length > MAX_WATCHED) { const k = this.order.shift()!; this.seen.delete(k); }
    return out;
  }
}
