import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { pageHidden } from '../../win/parts/statusLine';

/** GET /api/fuel-forecast (server/src/features/fuel-forecast/service.ts status()). */
export interface Rate { spanMin: number; perMin: number; from: { at: number; percent: number }; to: { at: number; percent: number } }
export type Forecast =
  | { show: true; fromMin: number; toMin: number; percent: number; resetsAt: number; readingAt: number; rates: Rate[]; widened: boolean; capped: boolean }
  | { show: false; why: string };
/** `hidden`: the person hid the session. `handsOff`: an automatic desk, which gets no buttons. */
export interface Share { sessionId: string; project: string; share: number; tokens: number; waiting: number; hidden: boolean; handsOff: boolean }
/** A line of the working: `{0}` and `{1}` stand for the raw times in `at`, written here in the browser's own clock. */
export interface HowLine { text: string; at?: number[] }
export interface AccountForecast { id: '1' | '2'; name: string; forecast: Forecast; how: HowLine[]; shares: Share[]; note: string }
export interface ForecastStatus { accounts: AccountForecast[]; now: number }

/** How often it is asked for again while CodeWorks shows. */
export const FORECAST_POLL_MS = 60_000;

export async function forecastStatus(): Promise<ForecastStatus> {
  const r = await api<ForecastStatus>('/api/fuel-forecast');
  if (!r || !Array.isArray(r.accounts)) throw new Error('The fuel forecast answered in a form this page does not know.');
  return r;
}
export const holdQueue = (sessionId: string) => api<{ held: number }>('/api/fuel-forecast/hold', { body: { sessionId } });
/** The Conversation window's Stop button: Esc, which can cut a step short. */
export const stopNow = (tmux: string) => api(`/api/sessions/${encodeURIComponent(tmux)}/keys`, { body: { keys: ['Escape'] } });

/** The forecast, asked when it mounts, every minute while CodeWorks shows, and when a new reading of the limits arrives. */
export function useForecast() {
  const [state, setState] = useState<{ status: ForecastStatus | null; error: string }>({ status: null, error: '' });
  const readingAt = useApp((a) => `${a.limits?.at ?? 0}:${a.limitsByAccount['2']?.at ?? 0}`);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (pageHidden()) return;
    const n = ++seq.current;
    try {
      const status = await forecastStatus();
      if (n === seq.current) setState({ status, error: '' });
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ status: cur.status, error: (e as Error).message }));
    }
  }, []);
  useEffect(() => { void load(); }, [load, readingAt]);
  useEffect(() => {
    const h = setInterval(() => void load(), FORECAST_POLL_MS);
    // CodeWorks shows again (restored, or its browser tab came back): ask at once, so the first look is current.
    const shown = () => { if (!pageHidden()) void load(); };
    document.addEventListener('visibilitychange', shown);
    return () => { clearInterval(h); document.removeEventListener('visibilitychange', shown); };
  }, [load]);
  return { ...state, reload: load };
}
