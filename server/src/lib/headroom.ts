import { memoryReading, type MemoryReading } from './memoryReading.js';

/**
 * The memory headroom check: before something heavy starts, compare the memory the kernel can still hand out right now
 * (`MemAvailable`, which already counts what sessions hold but could give back) with what that thing needs, and say so in plain
 * words. It warns and never blocks. The figures are the install options' own (Chrome about 1 GB); nothing here is measured beyond
 * that, so every sentence says "about" and "right now". A language server's need is "not measured" until it is.
 *
 * The check is switched on and off by the memory-headroom feature: its service sets the hooks below while the feature is on, and
 * the places that use them (the Browser's launch, the Mods window's list) call the `…Note` functions, which give null while no
 * hook is set. Core code therefore never imports a feature.
 */

export type HeadroomVerdict = 'ok' | 'tight' | 'short' | 'unknown';

export interface Headroom {
  verdict: HeadroomVerdict;
  freeMb: number;
  /** What it needs in MB, or null when that is not measured. */
  needMb: number | null;
  /** The plain sentence, or null when there is nothing to say (enough room, or nothing could be read). */
  sentence: string | null;
}

/** What the heavy things need, MB. Chrome's is the install options' figure (0.5 to 1.5 GB, taken as 1 GB). */
export const NEEDS = {
  browser: { label: 'Chrome', needMb: 1000 as number | null },
  languageServer: { label: 'A language server', needMb: null as number | null },
} as const;
export type Heavy = keyof typeof NEEDS;

/** Tight: free memory minus the need leaves less than this share of the total. A proposal, not a measurement. */
export const TIGHT_SHARE = 0.1;
/** Swap this full or fuller gets its second sentence. */
export const SWAP_BUSY = 50;

const gb = (mb: number): string => `${(Math.round((mb / 1024) * 10) / 10).toString()} GB`;
/** Free and need written so they differ when they are different: in GB, or in MB when the tenths of a GB would read the same. */
const pair = (freeMb: number, needMb: number): [string, string] => (gb(freeMb) === gb(needMb) && freeMb !== needMb ? [`${freeMb} MB`, `${needMb} MB`] : [gb(freeMb), gb(needMb)]);

export function headroom(what: Heavy, mem: MemoryReading): Headroom {
  const { label, needMb } = NEEDS[what];
  const freeMb = Math.max(0, Math.round(mem.availableKb / 1024));
  if (!mem.ok) return { verdict: 'unknown', freeMb: 0, needMb, sentence: null };
  const swap = mem.swapPercent >= SWAP_BUSY
    ? ' The server is already using a lot of its swap space (disk standing in for memory), so it will be slower than these numbers suggest.'
    : '';
  if (needMb === null) {
    return { verdict: 'unknown', freeMb, needMb, sentence: `${label} comes with this. How much memory it needs is not measured yet. About ${gb(freeMb)} is free right now.${swap}` };
  }
  const totalMb = mem.totalKb / 1024;
  if (freeMb < needMb) {
    return { verdict: 'short', freeMb, needMb, sentence: `About ${pair(freeMb, needMb)[0]} is free right now and ${label} needs about ${pair(freeMb, needMb)[1]}. It may slow the server to a crawl. If it does, close this window or a session.${swap}` };
  }
  if (freeMb - needMb < totalMb * TIGHT_SHARE) {
    return { verdict: 'tight', freeMb, needMb, sentence: `About ${pair(freeMb, needMb)[0]} is free right now and ${label} needs about ${pair(freeMb, needMb)[1]}, which leaves little room. The server may slow down if a build starts. If it does, close this window or a session.${swap}` };
  }
  return { verdict: 'ok', freeMb, needMb, sentence: null };
}

/** The hooks the feature sets while it is on. */
const hooks: { on: boolean } = { on: false };
export function setHeadroomOn(on: boolean): void { hooks.on = on; }
export const headroomOn = (): boolean => hooks.on;

/** The sentence for starting Chrome, or null (feature off, or nothing to say). Reads the memory now. */
export function browserNote(read: () => MemoryReading = memoryReading): string | null {
  if (!hooks.on) return null;
  try { return headroom('browser', read()).sentence; } catch { return null; }
}

/** The sentence for a mod that brings a language server, or null. Reads the memory now. */
export function languageServerNote(read: () => MemoryReading = memoryReading): string | null {
  if (!hooks.on) return null;
  try { return headroom('languageServer', read()).sentence; } catch { return null; }
}
