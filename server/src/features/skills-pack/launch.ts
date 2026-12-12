import type { LaunchInput, LaunchPiece } from '../types.js';
import { PACK_DIR, readPack } from './check.js';

/**
 * The skills pack's part of a session's launch: one more --plugin-dir, the folder mods/codeworks-skills, for
 * project sessions only (the skills work on a project's files). Nothing is written into the project or the person's own
 * ~/.claude: the pack is read from CodeWorks' own folder. The pack is checked at every launch (check.ts readPack); if it is
 * out of shape the part throws, the loader skips it and the session's timeline says why, and the session starts without it.
 */
export function skillsPackLaunch(input: LaunchInput): LaunchPiece | null {
  if (input.kind !== 'project') return null;
  const pack = readPack();
  if (pack.problems.length) throw new Error(`the skills pack was not loaded: ${pack.problems.slice(0, 3).join('; ')}`.slice(0, 400));
  return { pluginDirs: [PACK_DIR] };
}
