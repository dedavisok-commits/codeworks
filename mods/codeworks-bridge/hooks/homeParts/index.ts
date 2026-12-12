import type { On } from 'claude-code'

/**
 * The home edition's own bridge parts: written like the parts in
 * ../parts/ (see ../parts/kit.ts), listed here the same way, one import line (A to Z) and one call line (lowest order
 * first, ties by id). They register after every part of ../parts/index.ts. The clean edition leaves their files out and
 * gets this file with an empty registerHomeParts (scripts/pack-clean.sh, and the clean source).
 */

/** Registers every home part, in order. */
export function registerHomeParts(on: On): void {
  void on // the list may be empty (and is, in the clean edition)
}
