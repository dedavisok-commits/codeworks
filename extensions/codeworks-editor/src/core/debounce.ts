// One call after the changes stop for `ms` milliseconds, however many changes came.
export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface Debounced {
  /** Schedules the call (moving it back if one is already waiting). */
  schedule(): void;
  /** Makes the waiting call now, if one is waiting. */
  flush(): void;
  /** Drops the waiting call. */
  cancel(): void;
  /** True while a call is waiting. */
  pending(): boolean;
}

export function debounce(fn: () => void, ms: number, timers: Timers = realTimers): Debounced {
  let handle: unknown = null;
  const run = () => { handle = null; fn(); };
  return {
    schedule() {
      if (handle !== null) timers.clearTimeout(handle);
      handle = timers.setTimeout(run, ms);
    },
    flush() {
      if (handle === null) return;
      timers.clearTimeout(handle);
      run();
    },
    cancel() {
      if (handle !== null) timers.clearTimeout(handle);
      handle = null;
    },
    pending: () => handle !== null,
  };
}
