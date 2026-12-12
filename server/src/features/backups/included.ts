import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { FolderProbe } from '../../lib/folderSafety.js';
import { listProjectDirs, scanRootsOf } from '../../services/projects.js';
import { journalProject } from '../work-journal/service.js';
import type { BackupSettings } from './store.js';

/**
 * What Backups and Take everything with me may take: an allow-list, never a sweep. Only folders in CodeWorks'
 * project list, each reached by its own real path (never a link), inside a project root, not locked or skipped
 * (lib/folderSafety.ts), and a project folder by work-journal journalProject: a project failing any of that is left out and listed with why. Never Claude Code's sign-in files, the browser
 * profile, CodeWorks' keys or password, or another folder of the home directory.
 */

export interface Included { name: string; path: string }
export interface Left { name: string; path: string; why: string }

const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return ''; } };

/** One project folder checked; its real path, or why it is left out. */
export function projectOk(ctx: Ctx, p: string): { real: string } | { why: string } {
  let st: fs.Stats;
  try { st = fs.lstatSync(p); } catch { return { why: 'It is gone.' }; }
  if (st.isSymbolicLink()) return { why: 'It is a link.' };
  if (!st.isDirectory()) return { why: 'It is not a folder.' };
  const real = realOr(p);
  if (!real) return { why: 'It is gone.' };
  const probe = new FolderProbe();
  if (probe.lockedWhy(real) || probe.skippedWhy(real)) return { why: 'It is a locked folder.' };
  if (journalProject(ctx, real) !== real) return { why: 'It is not a project folder inside a project root.' };
  return { real };
}

/** The projects a backup or an export takes now: the chosen ones (none chosen: every one that passes), and those left out. */
export function includedProjects(ctx: Ctx, s: Pick<BackupSettings, 'projects'>, only?: readonly string[]): { included: Included[]; left: Left[] } {
  const all = listProjectDirs(scanRootsOf(ctx.settings.get()));
  const wanted = only?.length ? new Set(only.map((p) => realOr(p) || path.resolve(p))) : s.projects.length ? new Set(s.projects.map((p) => realOr(p) || path.resolve(p))) : null;
  const included: Included[] = [];
  const left: Left[] = [];
  for (const p of all) {
    const r = realOr(p.path) || path.resolve(p.path);
    if (wanted && !wanted.has(r)) continue;
    const ok = projectOk(ctx, p.path);
    if ('why' in ok) { left.push({ name: p.name, path: p.path, why: ok.why }); continue; }
    if (included.some((x) => x.path === ok.real)) continue;
    included.push({ name: p.name, path: ok.real });
  }
  return { included, left };
}
