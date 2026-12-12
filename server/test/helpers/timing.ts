/**
 * Timing checks that hold up on a busy box (load 20 to 50, the whole suite running at once) and still fail on what they are
 * for: a path that went quadratic, or one that hangs.
 *
 * Why not one wall-clock ceiling: a single run can be descheduled for hundreds of ms by other processes, so "under 200 ms"
 * failed on code that takes 20 ms. Load only ever adds time, never takes it away, so the fastest of several runs is the
 * truest measure; and a run taking, say, 5 times its quiet-box time is still far from the seconds-to-hours a quadratic or
 * exponential path takes at these sizes. These helpers therefore (1) take the best of several runs, stopping at the first
 * one under the limit (a quiet box pays for one run), and (2) compare a big input to a small one run in turn, which
 * slows both alike.
 */

const now = () => performance.now();

/** Time of one call to `f`, in ms. */
export function timeOf(f: () => unknown): number {
  const t0 = now();
  f();
  return now() - t0;
}

/**
 * Runs `f` until one run takes under `ceilingMs`, at most `runs` times; fails with every time taken when none did.
 * `what` names it in the failure. Returns the best time.
 */
export function expectFast(what: string, f: () => unknown, ceilingMs: number, runs = 5): number {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const ms = timeOf(f);
    times.push(ms);
    if (ms < ceilingMs) return ms;
  }
  throw new Error(`${what}: no run of ${runs} was under ${ceilingMs} ms (took ${times.map((t) => t.toFixed(0)).join(', ')} ms)`);
}

export interface LinearOptions {
  /** How many times bigger the big input is than the small one (default 8). */
  factor?: number;
  /** The big run may take this many times the small one (default 24: linear is about `factor` = 8, quadratic about 64). */
  bound?: number;
  /** A big run under this many ms passes as it is: nothing worse than linear is that fast at these sizes (default 200). */
  floorMs?: number;
  /** The first big run over this many ms fails outright, a hang (default 30 s). */
  hangMs?: number;
  /** Rounds of small and big runs before giving up (default 8). */
  rounds?: number;
}

/**
 * Linear whatever the box's load: the reader on the big input (`make(small * factor)`) takes under `bound` times what it
 * takes on the small one (`make(small)`). Each is the best of the runs taken in turn (so a busy spell slows both alike),
 * after a warm-up, and the check passes at the first round that satisfies it. Inputs are built before any timing.
 */
export function expectLinear(name: string, make: (size: number) => () => unknown, small: number, opts: LinearOptions = {}): void {
  const { factor = 8, bound = 24, floorMs = 200, hangMs = 30_000, rounds = 8 } = opts;
  const a = make(small);
  const b = make(small * factor);
  a();
  let tb = timeOf(b);
  if (tb >= hangMs) throw new Error(`${name}: hang guard, ${tb.toFixed(0)} ms on ${small * factor}`);
  if (tb < floorMs) return;
  let ta = Infinity;
  for (let i = 0; i < rounds; i++) {
    ta = Math.min(ta, timeOf(a));
    if (i) tb = Math.min(tb, timeOf(b));
    if (tb < floorMs || tb / Math.max(ta, 0.5) < bound) return;
  }
  throw new Error(`${name}: ${ta.toFixed(1)} ms on ${small}, ${tb.toFixed(1)} ms on ${small * factor} (${(tb / Math.max(ta, 0.5)).toFixed(1)} times, the limit is ${bound})`);
}
