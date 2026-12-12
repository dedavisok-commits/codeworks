import { create } from 'zustand';
import { api } from '../../lib/api';

/**
 * Every project's journal state for Home's buttons, asked once for all rows (GET /api/work-journal/projects) and asked
 * again after the dialog changes something, or when it is older than STALE_MS when a row draws.
 */
export type JournalState = 'recording' | 'paused' | 'off';
interface ProjectsAnswer { recordNew: boolean; projects: Record<string, { state: JournalState; noticed: boolean }> }

const STALE_MS = 30_000;

interface Store {
  answer: ProjectsAnswer | null;
  at: number;
  asking: Promise<void> | null;
  load(force?: boolean): Promise<void>;
}

export const useJournalStates = create<Store>((set, get) => ({
  answer: null,
  at: 0,
  asking: null,
  load: (force = false) => {
    const s = get();
    if (s.asking) return s.asking;
    if (!force && s.answer && Date.now() - s.at < STALE_MS) return Promise.resolve();
    const asking = api<ProjectsAnswer>('/api/work-journal/projects')
      // Anything but the expected shape (an older server, a stand-in) counts as no answer: the buttons then say nothing about the state.
      .then((answer) => set({ answer: answer && typeof answer === 'object' && answer.projects && typeof answer.projects === 'object' ? answer : null, at: Date.now() }))
      .catch(() => set({ at: Date.now() }))
      .finally(() => set({ asking: null }));
    set({ asking });
    return asking;
  },
}));

/** A project's state as the server keys it (a project with no row: recording only when "Record new projects" is on). */
export function stateOf(a: ProjectsAnswer | null, project: string): { state: JournalState; noticed: boolean } | null {
  if (!a?.projects) return null;
  return (Object.hasOwn(a.projects, project) ? a.projects[project] : undefined) ?? { state: a.recordNew ? 'recording' : 'off', noticed: true };
}
