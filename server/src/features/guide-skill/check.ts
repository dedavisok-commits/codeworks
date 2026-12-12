import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../config.js';
import { readPack, type PackRead } from '../skills-pack/check.js';

/**
 * The CodeWorks Guide skill's folder and the check it passes before any session gets it. The folder is made when the clean
 * edition is packed (scripts/guide-skill.ts, from web/src/help/guideSkill.ts); the home edition has none, and then everything
 * here says "not there" quietly. It is read with the same check as the skills pack (features/skills-pack/check.ts readPack), plus
 * the `reference` folder of plain Markdown files each skill may hold, which is data and not held to the skill-text rules.
 */
export const GUIDE_DIR = path.join(REPO_ROOT, 'mods', 'codeworks-guide');
/** The plugin's name, as web/src/help/guideSkill.ts GUIDE_PLUGIN makes it (a test keeps the two the same). */
export const GUIDE_NAME = 'cw-guide';

/** Whether the folder is there at all (a plain plugin.json): the home edition and a source tree not yet packed have none. */
export function guideInstalled(dir: string = GUIDE_DIR): boolean {
  try {
    const st = fs.lstatSync(path.join(dir, '.claude-plugin', 'plugin.json'));
    return st.isFile();
  } catch { return false; }
}

export function readGuide(dir: string = GUIDE_DIR, offLimits?: string[]): PackRead {
  return readPack(dir, offLimits, { name: GUIDE_NAME, reference: true });
}

/** What the folder looks like from outside, cheaply: every path part's type, size and modified time. A change to any file changes it. */
function fingerprint(dir: string): string {
  const parts: string[] = [];
  const visit = (abs: string, rel: string, depth: number) => {
    let names: string[];
    try { names = fs.readdirSync(abs).sort(); } catch { parts.push(`${rel}!`); return; }
    for (const n of names.slice(0, 400)) {
      const r = `${rel}/${n}`;
      let st: fs.Stats;
      try { st = fs.lstatSync(path.join(abs, n)); } catch { parts.push(`${r}!`); continue; }
      parts.push(`${r}:${st.isDirectory() ? 'd' : st.isFile() ? 'f' : 'x'}:${st.size}:${st.mtimeMs}:${st.ino}`);
      if (st.isDirectory() && depth < 5) visit(path.join(abs, n), r, depth + 1);
    }
  };
  visit(dir, '', 0);
  return parts.join('|');
}

let cached: { dir: string; print: string; problems: string[] } | null = null;
/**
 * The guide's problems with the real off-limits names, remembered while no file changed (by size, modified time and inode of
 * each, so a launch costs about a hundred lstat calls, not a read of the 1.4 MB of Help). The slash list and every launch use it.
 */
export function guideProblemsCached(dir: string = GUIDE_DIR): string[] {
  const print = fingerprint(dir);
  if (cached && cached.dir === dir && cached.print === print) return cached.problems;
  const problems = readGuide(dir).problems;
  cached = { dir, print, problems };
  return problems;
}

/** Whether the guide is there and passes its check. */
export function guideUsable(): boolean {
  return guideInstalled() && guideProblemsCached().length === 0;
}
export function forgetGuideUsableForTests(): void { cached = null; }
