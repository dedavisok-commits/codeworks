import type { CwEvent, ProjectInfo, SessionView } from '../../lib/types';

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);
export const RECENT_MS = 2 * 60 * 1000;

/** Join a possibly-relative path onto cwd, collapsing . and .. segments. */
export function absPath(cwd: string | undefined, p: string): string {
  const parts = (p.startsWith('/') ? p : `${cwd ?? ''}/${p}`).split('/');
  const out: string[] = [];
  for (const s of parts) {
    if (!s || s === '.') continue;
    if (s === '..') out.pop(); else out.push(s);
  }
  return '/' + out.join('/');
}

/**
 * The active session as the Files page follows it: a session on another box counts as none, since its folder is a path on
 * the box (this server's folder at the same path is a different one), so the page never opens a this server project for it.
 */
export function localSession<T extends Pick<SessionView, 'host'>>(s: T | undefined): T | undefined {
  return s?.host ? undefined : s;
}

/** The project (longest matching path) that contains `abs`. */
export function projectFor(projects: Pick<ProjectInfo, 'path'>[], abs: string): string | null {
  let best: string | null = null;
  for (const p of projects) {
    if ((abs === p.path || abs.startsWith(p.path + '/')) && (!best || p.path.length > best.length)) best = p.path;
  }
  return best;
}

/** Resolve the panel params the terminal sends ({cwd, path, line}) to a project + project-relative path. */
export function resolveOpen(params: { cwd?: string; path?: string; line?: number } | undefined, projects: Pick<ProjectInfo, 'path'>[]): { project: string; rel: string; line?: number } | null {
  if (!params?.path) return null;
  const abs = absPath(params.cwd, params.path);
  const project = projectFor(projects, abs);
  if (!project) return null;
  return { project, rel: abs === project ? '' : abs.slice(project.length + 1), line: params.line };
}

/** True while the session is working and recently ran Edit/Write/MultiEdit on `abs`. */
export function claudeEditing(session: Pick<SessionView, 'status' | 'id'> | undefined, events: CwEvent[], abs: string, now = Date.now()): boolean {
  if (!session || session.status !== 'working') return false;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (now - e.ts > RECENT_MS) break;
    if (e.session_id !== session.id || (e.kind !== 'pre_tool_use' && e.kind !== 'post_tool_use')) continue;
    const p = e.payload as { tool_name?: string; tool_input?: { file_path?: string } } | null;
    if (p?.tool_name && EDIT_TOOLS.has(p.tool_name) && p.tool_input?.file_path === abs) return true;
  }
  return false;
}
