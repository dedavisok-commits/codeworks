import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import { launchFolderOf, projectOfCwd } from './folderBrowser';

/**
 * The project folder a session's window hands to features' parts (the `project` of slots such as upnext.section): the project
 * the session was started in, as an absolute path, or null when its folder isn't in one (a folder session) or it runs on
 * another box (a path there is no project here).
 */
export function useSlotProject(session: Pick<SessionView, 'cwd' | 'taskFile' | 'host'>): string | null {
  return useApp((s) => (session.host ? null : projectOfCwd(s.projects, launchFolderOf(session))?.path ?? null));
}
