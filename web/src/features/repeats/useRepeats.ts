import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { pageHidden } from '../../win/parts/statusLine';

/**
 * The repeating jobs as the server gives them (GET /api/repeats, server/src/features/repeats/routes.ts), and what a person does:
 * preview, add, pause or resume, delete. The server refuses every one unless the call is the person's own browser.
 */
export type RunStatus = 'running' | 'done' | 'skipped' | 'stopped' | 'missed' | 'failed';
export interface Run { at: number; status: RunStatus; why?: string; sessionId?: string; tokens?: number; endedAt?: number; reportedAt?: number }
export interface Job {
  id: string; project: string; name: string; schedule: string; cron: string; text: string; model: string; mode: string; account: '1' | '2';
  tokenCap: number; maxAccountPercent: number; maxWeekPercent: number; paused: boolean; pausedWhy?: string; addedAt: number; nextAt: number | null;
  runs: Run[]; sends: string; next: number[];
}
export interface Facts {
  models: string[]; modes: string[]; maxPerProject: number; maxJobs: number; minIntervalMinutes: number; maxText: number;
  minCap: number; maxCap: number; defaultCap: number; defaultAccountPercent: number; defaultWeekPercent: number;
}
export interface Listing extends Facts { jobs: Job[] }
export interface Draft { name: string; schedule: string; text: string; model: string; mode: string; tokenCap: number; maxAccountPercent: number; maxWeekPercent: number; account: '1' | '2' }
export interface Preview { sends: string; next: number[]; approval: string; cron: string; warnings: string[] }

/** How often the list is asked for again while it shows. */
export const REPEATS_POLL_MS = 30_000;

const q = encodeURIComponent;
/** The list, checked: an answer of another shape (an older server) is an error to show, never a crash. */
export async function repeatsList(project: string): Promise<Listing> {
  const r = await api<Listing>(`/api/repeats?project=${q(project)}`);
  if (!r || !Array.isArray(r.jobs)) throw new Error('The repeating jobs answered in a form this page does not know.');
  return r;
}
export const repeatsPreview = (project: string, d: Draft) => api<Preview>('/api/repeats/preview', { body: { project, ...d } });
export const repeatsAdd = (project: string, d: Draft, approval: string) => api<Job>('/api/repeats', { body: { project, ...d, approval } });
export const repeatsPause = (id: string, paused: boolean) => api<Job>(`/api/repeats/${q(id)}`, { method: 'PATCH', body: { paused } });
export const repeatsDelete = (id: string) => api<{ ok: true }>(`/api/repeats/${q(id)}`, { method: 'DELETE' });

/** The project's jobs, asked when it mounts and every 30 s while CodeWorks shows. */
export function useRepeats(project: string) {
  const [state, setState] = useState<{ list: Listing | null; error: string }>({ list: null, error: '' });
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (pageHidden()) return;
    const n = ++seq.current;
    try {
      const list = await repeatsList(project);
      if (n === seq.current) setState({ list, error: '' });
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ list: cur.list, error: (e as Error).message }));
    }
  }, [project]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { void load(); }, REPEATS_POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  return { ...state, reload: load };
}
