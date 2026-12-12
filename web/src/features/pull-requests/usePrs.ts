import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { isState, type PrState } from './types';

/**
 * The watched projects' states, one shared request for every chip on the screen (tabs and Home rows), read every 20 s while any
 * chip is showing. A session belongs to the project whose folder holds its own.
 */
const EVERY_MS = 20_000;
let states: PrState[] = [];
const watchers = new Set<(s: PrState[]) => void>();
let timer: ReturnType<typeof setInterval> | null = null;

export async function refreshStates(): Promise<void> {
  try {
    const r = await api<{ projects?: unknown }>('/api/pull-requests/all');
    states = Array.isArray(r?.projects) ? r.projects.filter(isState) : [];
    watchers.forEach((w) => w(states));
  } catch { /* the chips stay as they were */ }
}

export function usePrStates(): PrState[] {
  const [now, setNow] = useState(states);
  useEffect(() => {
    watchers.add(setNow);
    if (!timer) timer = setInterval(() => { void refreshStates(); }, EVERY_MS);
    void refreshStates();
    return () => {
      watchers.delete(setNow);
      if (!watchers.size && timer) { clearInterval(timer); timer = null; }
    };
  }, []);
  return now;
}

/** The state of the project that holds this folder (the longest matching project folder), or null. */
export function stateForCwd(list: PrState[], cwd: string | undefined): PrState | null {
  if (!cwd) return null;
  let best: PrState | null = null;
  for (const s of list) if ((cwd === s.project || cwd.startsWith(`${s.project}/`)) && (!best || s.project.length > best.project.length)) best = s;
  return best;
}
