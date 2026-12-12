import { useApp } from '../store/app';
import { launchFolderOf, projectOfCwd } from '../win/parts/folderBrowser';
import type { ProjectInfo, SessionView } from './types';

/** A session's bare name: the custom name, else its tmux name, else its project. What the rename prompt pre-fills. */
export function bareLabel(s: SessionView): string {
  return s.name && !/^cw-/.test(s.name) ? s.name : s.tmux ? s.tmux.replace(/^cw-/, '') : s.project || s.id.slice(0, 8);
}
/**
 * What a session is called in tabs, lists and alerts.
 * A custom name, a session on a box, one started in its project's root and one with no known project keep their bare name.
 * One started in a folder inside a project says where: "shop › admin" (the folder under the project's root), with the
 * number of its tmux name after it when that is above 1: "shop › admin-2". A folder more than 2 levels below the project
 * shows only its last 2 levels: "shop › …/main/java".
 */
export function labelFor(s: SessionView, projects: ReadonlyArray<Pick<ProjectInfo, 'name' | 'path'>>): string {
  if ((s.name && !/^cw-/.test(s.name)) || s.host) return bareLabel(s);
  const folder = launchFolderOf(s).replace(/\/+$/, '');
  const p = projectOfCwd(projects, folder);
  if (!p || folder === p.path) return bareLabel(s);
  // The number is the LAST "-<digits>" of the tmux name (cw-foo-2024-1 is project foo-2024, number 1); the first one has none.
  const n = s.tmux ? Number(/^cw-.+-(\d+)$/.exec(s.tmux)?.[1] ?? 0) : 0;
  const levels = folder.slice(p.path.length + 1).split('/');
  const where = levels.length > 2 ? `…/${levels.slice(-2).join('/')}` : levels.join('/');
  return `${p.name} › ${where}${n > 1 ? `-${n}` : ''}`;
}
export function sessionLabel(s: SessionView): string {
  return labelFor(s, useApp.getState().projects);
}
