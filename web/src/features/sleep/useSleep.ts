import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { pageHidden } from '../../win/parts/statusLine';

/** What GET /api/sleep says (server/src/features/sleep/routes.ts). */
export interface SleepStatus {
  settings: { auto: boolean; idleMinutes: number; memoryUnderPercent: number | null };
  asleep: Array<{ id: string; label: string; at: number; auto: boolean }>;
  pinned: string[];
  /** Sleeping sessions with a job due that you did not line up from your own browser: nothing starts until you press Wake. */
  waitingToWake: string[];
  wakeCost: string;
  session?: { id: string; label: string; canSleep: boolean; why?: string; text: string };
}

const q = encodeURIComponent;
export const sleepStatus = (id?: string) => api<SleepStatus>(`/api/sleep${id ? `?id=${q(id)}` : ''}`);
export const sleepNow = (id: string) => api<{ ok: true }>('/api/sleep/now', { body: { id } });
export const sleepWake = (id: string, text?: string) => api<{ ok: true; tmux: string; sent?: boolean; warning?: string }>('/api/sleep/wake', { body: { id, ...(text ? { text } : {}) } });
export const sleepPin = (id: string, pinned: boolean) => api<{ ok: true; pinned: string[] }>('/api/sleep/pin', { body: { id, pinned } });

/**
 * The pins and the sleepers waiting for you, from ONE poll shared by every row and strip on screen (GET /api/sleep, every 30 s
 * while anything shows and CodeWorks is visible, and once when the first one mounts).
 */
const shared = { pins: [] as string[], waiting: [] as string[], subs: new Set<() => void>(), timer: null as ReturnType<typeof setInterval> | null, busy: false };
const emit = () => { for (const f of shared.subs) f(); };
async function poll() {
  if (pageHidden() || shared.busy) return;
  shared.busy = true;
  try {
    const st = await sleepStatus();
    // A partial answer (an older server, a failed read) never leaves the lists undefined.
    shared.pins = Array.isArray(st?.pinned) ? st.pinned : [];
    shared.waiting = Array.isArray(st?.waitingToWake) ? st.waitingToWake : [];
    emit();
  } catch { /* the next look */ } finally { shared.busy = false; }
}
function subscribe(f: () => void): () => void {
  shared.subs.add(f);
  if (!shared.timer) { shared.timer = setInterval(() => void poll(), 30_000); void poll(); }
  return () => {
    shared.subs.delete(f);
    if (!shared.subs.size && shared.timer) { clearInterval(shared.timer); shared.timer = null; }
  };
}
export function usePins() {
  const [, bump] = useState(0);
  useEffect(() => subscribe(() => bump((n) => n + 1)), []);
  const set = useCallback((pins: string[]) => { shared.pins = Array.isArray(pins) ? pins : []; emit(); }, []);
  return { pins: shared.pins, waiting: shared.waiting, reload: poll, set };
}
