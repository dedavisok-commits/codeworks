import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { pageHidden } from '../../win/parts/statusLine';

export interface Candidate { id: string; label: string; project: string; folder: string; status: string; repo: boolean; changed: number | null; commit: boolean; commitWhy: string | null; mates: string[] }
export interface Left { id: string; label: string; project: string; why: string; text: string }
export interface ParkRow { id: string; label: string; project: string; folder: string; state: string; file: string; commitBranch: string | null; why?: string; found?: { bytes: number; at: number } | null; addedAt: number }
export interface ParkStatus { picked: { ask: Candidate[]; leave: Left[] }; /** How many can be asked and how many are left alone (the poll gives these; the list itself comes with the sheet). */ counts: { ask: number; leave: number }; state: { at: number; rows: Record<string, ParkRow>; slow: string[]; returning: boolean } | null; gapSeconds: number }

/** A server answer of another shape (older server, failed read) becomes an empty one, never a throw. */
export function clean(x: unknown): ParkStatus {
  const r = (x && typeof x === 'object' ? x : {}) as Partial<ParkStatus>;
  const p = (r.picked && typeof r.picked === 'object' ? r.picked : {}) as Partial<ParkStatus['picked']>;
  const st = r.state && typeof r.state === 'object' && r.state.rows && typeof r.state.rows === 'object' ? r.state : null;
  const c = (r.counts && typeof r.counts === 'object' ? r.counts : {}) as Partial<ParkStatus['counts']>;
  const ask = Array.isArray(p.ask) ? p.ask.map((x) => ({ ...x, mates: Array.isArray(x?.mates) ? x.mates : [] })) : [];
  const leave = Array.isArray(p.leave) ? p.leave : [];
  return {
    counts: { ask: typeof c.ask === 'number' ? c.ask : ask.length, leave: typeof c.leave === 'number' ? c.leave : leave.length },
    picked: { ask, leave },
    state: st ? { at: st.at ?? 0, rows: st.rows, slow: Array.isArray(st.slow) ? st.slow : [], returning: st.returning === true } : null,
    gapSeconds: r.gapSeconds ?? 10,
  };
}

export const parkStatus = async (hidden = false, sheet = false) => clean(await api(`/api/park${sheet || hidden ? '?' : ''}${[sheet ? 'sheet=1' : '', hidden ? 'hidden=1' : ''].filter(Boolean).join('&')}`));
export const parkStart = (ids: string[], hidden: boolean) => api('/api/park/start', { body: { ids, hidden } });
export const parkSkip = (id: string) => api('/api/park/skip', { body: { id } });
export const parkBack = (ids?: string[]) => api('/api/park/back', { body: ids ? { ids } : {} });
export const parkStop = () => api('/api/park/stop', { body: {} });
export const parkClear = () => api('/api/park/clear', { body: {} });

/** The status, asked when the card mounts, every 5 s while a list is open, and every 30 s otherwise. */
export function usePark() {
  const [data, setData] = useState<ParkStatus | null>(null);
  const [error, setError] = useState('');
  const open = useRef(false);
  const inflight = useRef(false);
  const hidden = useApp((a) => a.showHidden);
  const load = useCallback(async () => {
    if (pageHidden() || inflight.current) return; // one poll at a time: a slow answer is waited for, not stacked
    inflight.current = true;
    try { const d = await parkStatus(hidden); open.current = !!d.state; setData(d); setError(''); } catch (e) { setError((e as Error).message); } finally { inflight.current = false; }
  }, [hidden]);
  useEffect(() => {
    void load();
    let n = 0;
    const h = setInterval(() => { if (open.current || ++n % 6 === 0) void load(); }, 5000);
    return () => clearInterval(h);
  }, [load]);
  return { data, error, hidden, reload: load };
}
