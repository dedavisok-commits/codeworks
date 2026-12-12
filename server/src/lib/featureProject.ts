import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { lockedWhy, skippedWhy } from './folderSafety.js';
import { scanRootsOf } from '../services/projects.js';
import { boxOfRequest } from '../services/remote/boxOfSession.js';
import { notOnBoxesMessage } from '../services/remote/sessionBox.js';
import { projectFolderOf } from '../services/sessions.js';
import { ownCopyAt } from '../features/own-copies/record.js';

/**
 * The gate a feature route puts a `project` folder through before it reads or writes in it (the same checks as the Rules &
 * memory routes, the Rule budget and Helper memory): a session on another box is refused (its files are there), the folder must be
 * absolute and one resolveProjectDir accepts, a project folder (not a root, not outside one), and neither locked nor skipped by the
 * folder picker's lists, all on the REAL path. Throws an error with `statusCode`. Returns the project folder's real path.
 */
export function projectGate(ctx: Ctx, p: unknown): string { return projectGateFolder(ctx, p).path; }

/** projectGate, answering the project folder's name (as Home and History know it) as well as its real path. */
export function projectGateFolder(ctx: Ctx, p: unknown): { name: string; path: string } {
  const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
  const box = boxOfRequest(ctx, { project: p });
  if (box) throw bad(409, notOnBoxesMessage(box));
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw bad(400, 'project must be an absolute folder path');
  let real: string;
  try { real = ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
  const folder = projectFolderOf(real, scanRootsOf(ctx.settings.get()));
  if (!folder) throw bad(400, "That folder isn't a project folder (it is a project root or isn't inside one).");
  const locked = lockedWhy(folder.path) ?? skippedWhy(folder.path);
  if (locked) throw bad(403, `CodeWorks doesn't read that folder: ${typeof locked === 'string' ? locked : 'it is locked'}.`);
  return folder;
}

/**
 * projectGate, also taking a folder in an own copy CodeWorks recorded (features/own-copies), which lives outside every project:
 * resolveProjectDir checks the copy (recorded, still a checkout of its project), its project passes projectGate (a project
 * folder, not locked or skipped), and the answer is the copy's own folder, where its files are. For read-only features that
 * read a file of the folder a session works in (Preview's launch.json). Anything else throws as projectGate does.
 */
export function projectOrCopyGate(ctx: Ctx, p: unknown): string {
  let real = '';
  if (typeof p === 'string' && path.isAbsolute(p)) { try { real = fs.realpathSync(p); } catch { /* projectGate says why */ } }
  const copy = real ? ownCopyAt(real) : null;
  if (!copy) return projectGate(ctx, p);
  const box = boxOfRequest(ctx, { project: p });
  if (box) throw Object.assign(new Error(notOnBoxesMessage(box)), { statusCode: 409 });
  try { ctx.sessions.resolveProjectDir(real); } catch (e) { throw Object.assign(new Error((e as Error).message), { statusCode: 400 }); }
  projectGate(ctx, copy.project);
  return copy.path;
}

/**
 * The project folder of the own copy (features/own-copies) `dir` is in, or null: the copy must be one CodeWorks recorded and
 * resolveProjectDir accepts (under the copies root, still a checkout of its project), and its project a project folder itself.
 * For features that count a session working in a copy as its project's (Log monitors, Work health). Locked and
 * skipped checks stay the caller's, as they are for projectFolderOf.
 */
export function ownCopyProjectFolder(ctx: Ctx, dir: string | null | undefined): { name: string; path: string } | null {
  const copy = dir ? ownCopyAt(dir) : null;
  if (!copy) return null;
  try { ctx.sessions.resolveProjectDir(dir as string); } catch { return null; }
  const folder = projectFolderOf(copy.project, scanRootsOf(ctx.settings.get()));
  let real: string;
  try { real = fs.realpathSync(copy.project); } catch { return null; }
  return folder && folder.path === real ? folder : null;
}
