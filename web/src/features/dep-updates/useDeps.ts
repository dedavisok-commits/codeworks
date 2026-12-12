import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { pageHidden } from '../../win/parts/statusLine';

/** The Dependency updates list as the server gives it (GET /api/dep-updates) and what a person does with a row. */
export type Step = 'patch' | 'minor' | 'major';
export interface DepRow {
  key: string; token: string; ecosystem: 'npm' | 'pypi' | 'packagist'; name: string; current: string; latest: string; step: Step; dev: boolean;
  from: 'lock' | 'range'; advisories: string[]; state: 'new' | 'planned' | 'applying';
}
export interface Deps {
  project: string; watched: boolean; checkedAt: number | null; notes: string[]; unchecked: Array<{ ecosystem: string; name: string; why: string }>;
  rows: DepRow[]; applying: string | null; sessions: Array<{ id: string; name: string }>;
}

export const DEPS_POLL_MS = 60_000;
const q = encodeURIComponent;
export async function depsList(project: string): Promise<Deps> {
  const r = await api<Deps>(`/api/dep-updates?project=${q(project)}`);
  if (!r || !Array.isArray(r.rows) || !Array.isArray(r.sessions)) throw new Error('Dependency updates answered in a form this page does not know.');
  return r;
}
export const depsCheck = (project: string) => api<Deps>('/api/dep-updates/check', { body: { project } });
export const depsPlan = (project: string, r: DepRow, sessionId: string) => api<Deps>('/api/dep-updates/plan', { body: { project, key: r.key, token: r.token, sessionId } });
export const depsPlanSession = (project: string, r: DepRow) => api<Deps>('/api/dep-updates/plan-session', { body: { project, key: r.key, token: r.token } });
export const depsApply = (project: string, r: DepRow, sessionId: string, go: string) => api<Deps>('/api/dep-updates/apply', { body: { project, key: r.key, token: r.token, sessionId, go } });
export const depsFinish = (project: string, r: DepRow) => api<Deps>('/api/dep-updates/finish', { body: { project, key: r.key } });

export function useDeps(project: string) {
  // The rows belong to the project they were loaded for: another project's rows are never shown, and a folder the server
  // refuses (moved, locked, not allowed) drops its rows instead of keeping old ones with live buttons.
  const [state, setState] = useState<{ project: string; deps: Deps | null; error: string }>({ project, deps: null, error: '' });
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (pageHidden()) return;
    const n = ++seq.current;
    try { const deps = await depsList(project); if (n === seq.current) setState({ project, deps, error: '' }); } catch (e) {
      if (n !== seq.current) return;
      const refused = e instanceof ApiError && [400, 403, 404].includes(e.status);
      setState((c) => ({ project, deps: refused || c.project !== project ? null : c.deps, error: refused ? 'not available for this folder.' : (e as Error).message }));
    }
  }, [project]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const t = setInterval(() => { void load(); }, DEPS_POLL_MS); return () => clearInterval(t); }, [load]);
  const set = (deps: Deps) => { seq.current++; setState({ project, deps, error: '' }); };
  const mine = state.project === project;
  return { deps: mine ? state.deps : null, error: mine ? state.error : '', reload: load, set };
}
