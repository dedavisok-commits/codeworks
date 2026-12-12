import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { pageHidden } from '../../win/parts/statusLine';

/**
 * The Hard fuel stop's status as the server gives it (GET /api/fuel-stop, server/src/features/fuel-stop/fuel.ts status()),
 * and the two things a person does: set a ceiling and raise one. The server refuses both unless the call is the person's own.
 */
export type StandingState = 'ok' | 'warn' | 'over' | 'lifted' | 'no-reading';
export interface Standing {
  state: StandingState; noWindow?: boolean; kind: 'account' | 'session'; account: '1' | '2'; ceiling: number; used: number | null;
  resetsAt: number | null; readingAt: number | null; windowEnded: boolean; noBaseline: boolean;
}
export interface AccountStatus { id: '1' | '2'; name: string; ceiling: number | null; liftedUntil: number | null; standing: Standing | null; text: string }
export interface SessionStatus { rise: number | null; liftedUntil: number | null; standing: Standing | null; text: string }
export interface PausedStatus { sessionId: string; at: number; how: 'prompt' | 'turn' | 'queue'; kind: 'account' | 'session'; account: '1' | '2'; text: string }
export interface FuelStatus { accounts: AccountStatus[]; session: SessionStatus | null; paused: PausedStatus[]; defaultCeiling: number }

/** How often the status is asked for again while it shows. */
export const FUEL_POLL_MS = 30_000;

const q = encodeURIComponent;
/** The status, checked: a reply of another shape (an older server) is an error to show, never a crash. */
export async function fuelStatus(sessionId?: string): Promise<FuelStatus> {
  const r = await api<FuelStatus>(`/api/fuel-stop${sessionId ? `?session=${q(sessionId)}` : ''}`);
  if (!r || !Array.isArray(r.accounts) || !Array.isArray(r.paused)) throw new Error('The fuel stop answered in a form this page does not know.');
  return r;
}
export type Target = { scope: 'account'; account: '1' | '2' } | { scope: 'session'; sessionId: string };
export const fuelRaise = (t: Target, mode: 'step' | 'lift') => api<FuelStatus & { said: string }>('/api/fuel-stop/raise', { body: { ...t, mode } });
export const fuelSet = (t: Target, value: number | null) => api<FuelStatus>('/api/fuel-stop/ceiling', { body: { ...t, value } });

/** The status, asked when it mounts, every 30 s while CodeWorks shows, and when a new reading of the limits arrives. */
export function useFuel(sessionId?: string) {
  const [state, setState] = useState<{ status: FuelStatus | null; error: string }>({ status: null, error: '' });
  const readingAt = useApp((a) => `${a.limits?.at ?? 0}:${a.limitsByAccount['2']?.at ?? 0}`);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (pageHidden()) return;
    const n = ++seq.current;
    try {
      const status = await fuelStatus(sessionId);
      if (n === seq.current) setState({ status, error: '' });
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ status: cur.status, error: (e as Error).message }));
    }
  }, [sessionId]);
  useEffect(() => { void load(); }, [load, readingAt]);
  useEffect(() => {
    const h = setInterval(() => void load(), FUEL_POLL_MS);
    return () => clearInterval(h);
  }, [load]);
  return { ...state, reload: load, set: (status: FuelStatus) => setState({ status, error: '' }) };
}
