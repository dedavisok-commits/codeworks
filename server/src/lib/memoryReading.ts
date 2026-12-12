import fs from 'node:fs';
import { parseMeminfo, parsePressure, type MemInfo, type MemPressure } from '../services/system.js';

/**
 * One reading of this server's memory, meant to be the same for everyone who asks: the headroom check before something
 * heavy starts, the health history and its alerts. (The System route, GET /api/system, still reads /proc/meminfo itself
 * with parseMeminfo; it moves here when a feature needs the two to agree.) Free memory is what the kernel can still hand
 * out (`MemAvailable`: it counts what sessions are using but could give back), never "free" in the narrow sense.
 *
 * `read` is the reader for a /proc file (default: the real one; a test passes fixtures). A file that can't be read gives the
 * empty text, so a missing file is a zero reading with `ok: false`, never an exception.
 */
export interface MemoryReading extends MemInfo {
  /** The reading was taken (milliseconds). */
  at: number;
  /** /proc/meminfo was read and had a total. */
  ok: boolean;
  /** Swap use as a percent of its size; 0 when there is no swap. */
  swapPercent: number;
  /** Stalling for memory over the last 10 seconds, or null where the kernel doesn't say. */
  pressure: MemPressure | null;
}

export type ProcReader = (file: string) => string;

const realRead: ProcReader = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
};

export function memoryReading(read: ProcReader = realRead, now: number = Date.now()): MemoryReading {
  const mem = parseMeminfo(read('/proc/meminfo'));
  return {
    ...mem,
    at: now,
    ok: mem.totalKb > 0,
    swapPercent: mem.swapTotalKb > 0 ? Math.round((mem.swapUsedKb / mem.swapTotalKb) * 1000) / 10 : 0,
    pressure: parsePressure(read('/proc/pressure/memory')),
  };
}
