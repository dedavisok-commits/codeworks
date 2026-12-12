import type { LaunchInput, LaunchPiece } from '../types.js';
import { GUIDE_DIR, guideInstalled, guideProblemsCached, readGuide } from './check.js';

/**
 * The Guide skill's part of a session's launch: one more --plugin-dir, mods/codeworks-guide, for project sessions.
 * Nothing when the folder is not there (the home edition), without a word. When it is there and fails its check the part throws,
 * the loader skips it, and the session's timeline says why; the session starts without it.
 */
export function guideLaunch(input: LaunchInput, dir: string = GUIDE_DIR): LaunchPiece | null {
  if (input.kind !== 'project') return null;
  if (!guideInstalled(dir)) return null;
  // the real folder is checked through the cache (nothing changed since the last look: no read of its 1.4 MB); any other is read
  const problems = dir === GUIDE_DIR ? guideProblemsCached(dir) : readGuide(dir).problems;
  if (problems.length) throw new Error(`the CodeWorks Guide was not loaded: ${problems.slice(0, 3).join('; ')}`.slice(0, 400));
  return { pluginDirs: [dir] };
}
