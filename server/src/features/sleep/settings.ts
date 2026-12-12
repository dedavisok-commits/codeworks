import type { FeatureSettings } from '../types.js';

/**
 * Sleep's settings (kv `feature:sleep:settings`, through the generic settings route). The switch turns on the buttons (Sleep now,
 * Wake, the pin); `auto` is the owner's separate yes to the timer, so turning the feature on never closes a session by itself.
 */
export interface SleepSettings {
  /** The timer: a session that has been idle for `idleMinutes` sleeps by itself. Off until the owner says so. */
  auto: boolean;
  /** Idle time before the timer puts a session to sleep, 5 to 1440 minutes. */
  idleMinutes: number;
  /** Optional: the timer only acts while available memory is under this percent of the total (1 to 90). null: no memory test. */
  memoryUnderPercent: number | null;
}

export const DEFAULT_IDLE_MINUTES = 30;
export const defaults: SleepSettings = { auto: false, idleMinutes: DEFAULT_IDLE_MINUTES, memoryUnderPercent: null };

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

export const settings: FeatureSettings<SleepSettings> = {
  defaults,
  parse(input: unknown): SleepSettings {
    if (input === undefined || input === null) return { ...defaults };
    if (!isObj(input)) throw new Error('Sleep settings are an object: { auto, idleMinutes, memoryUnderPercent }.');
    const auto = input.auto === undefined ? defaults.auto : input.auto;
    if (typeof auto !== 'boolean') throw new Error('auto is true or false.');
    const idle = input.idleMinutes === undefined ? defaults.idleMinutes : input.idleMinutes;
    if (typeof idle !== 'number' || !Number.isInteger(idle) || idle < 5 || idle > 1440) throw new Error('The idle time is a whole number of minutes from 5 to 1440.');
    const mem = input.memoryUnderPercent === undefined ? null : input.memoryUnderPercent;
    if (mem !== null && (typeof mem !== 'number' || !Number.isInteger(mem) || mem < 1 || mem > 90)) throw new Error('The memory share is a whole percent from 1 to 90, or null for no memory test.');
    return { auto, idleMinutes: idle, memoryUnderPercent: mem };
  },
};
