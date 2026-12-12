import type { Ctx } from '../../ctx.js';
import { FolderProbe, lockedSentence, pathProblem } from '../../lib/folderSafety.js';
import { HttpError } from '../../lib/fsafe.js';
import { scanRootsOf } from '../../services/projects.js';
import { projectFolderOf } from '../../services/sessions.js';
import { handsOffOf, slugOf } from '../../services/tempSpace.js';

/**
 * The project folder a check or an update may be for (the same gates the other project features use): a real project folder, not
 * locked or skipped, not a machine's folder (an always-on desk or a test copy). Returns the real path; throws HttpError in plain
 * words.
 */
export function projectGate(ctx: Ctx, folder: unknown, notProject = 'Dependency updates are for a project folder; this folder is not one.'): string {
  const fail = (code: number, msg: string) => new HttpError(code, msg);
  const bad = pathProblem(folder);
  if (bad) throw fail(400, bad);
  let real: string;
  try { real = ctx.sessions.resolveProjectDir(folder as string); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail(404, 'That folder no longer exists.');
    throw fail(400, (e as Error).message);
  }
  const probe = new FolderProbe();
  const locked = probe.lockedWhy(real);
  if (locked) throw fail(403, lockedSentence(locked));
  const skipped = probe.skippedWhy(real);
  if (skipped) throw fail(403, `CodeWorks never opens ${skipped}.`);
  if (projectFolderOf(real, scanRootsOf(ctx.settings.get()))?.path !== real) throw fail(400, notProject);
  if (handsOffOf(undefined, '', slugOf(real), ctx.sessions)) throw fail(403, "That folder belongs to a machine (an always-on desk or a test copy), so nothing is sent there.");
  return real;
}
