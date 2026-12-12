import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { pageHidden } from '../../win/parts/statusLine';

export interface RecoveryRow {
  id: string; label: string; project: string; folder: string; lastActiveAt: number; lostAt: number; was: string;
  bytes: number | null; tokens: number | null; account: '1' | '2'; helper: boolean; noConversation: boolean; folderBusy: string[];
}
export interface BatchRow { id: string; state: 'waiting' | 'starting' | 'started' | 'failed' | 'skipped' | 'stopped'; why?: string; tmux?: string }
export interface Recovery {
  rows: RecoveryRow[]; bootAt: number | null; cause: 'reboot' | 'tmux'; usage: Array<{ id: '1' | '2'; name: string; window: '5-hour' | 'weekly' | null; percent: number | null }>;
  totalTokens: number; counted: number; gapSeconds: number;
  batch: { startedAt: number; running: boolean; gapMs: number; rows: BatchRow[] } | null;
}

/** A server answer of another shape (older server, failed read) becomes an empty list, never a throw. */
export function clean(x: unknown): Recovery {
  const r = (x && typeof x === 'object' ? x : {}) as Partial<Recovery>;
  return {
    rows: Array.isArray(r.rows) ? r.rows.map((x) => ({ ...x, folderBusy: Array.isArray(x?.folderBusy) ? x.folderBusy : [] })) : [],
    bootAt: typeof r.bootAt === 'number' ? r.bootAt : null, cause: r.cause === 'reboot' ? 'reboot' : 'tmux',
    usage: Array.isArray(r.usage) ? r.usage.filter((u) => u && typeof u.name === 'string') : [], totalTokens: r.totalTokens ?? 0, counted: r.counted ?? 0, gapSeconds: r.gapSeconds ?? 15,
    batch: r.batch && Array.isArray(r.batch.rows) ? r.batch : null,
  };
}

export const recoveryStatus = async (hidden = false) => clean(await api(`/api/recovery${hidden ? '?hidden=1' : ''}`));
export const recoveryResume = (ids: string[]) => api('/api/recovery/resume', { body: { ids } });
export const recoveryStop = () => api('/api/recovery/stop', { body: {} });
export const recoveryDismiss = (ids?: string[]) => api('/api/recovery/dismiss', { body: ids ? { ids } : {} });

/** The list, asked when the card mounts and every 15 s while CodeWorks shows (every 3 s while a recovery runs). */
export function useRecovery() {
  const [data, setData] = useState<Recovery | null>(null);
  const [error, setError] = useState('');
  const running = useRef(false);
  // Home's Show hidden: hidden sessions are listed only when it is on.
  const hidden = useApp((a) => a.showHidden);
  const load = useCallback(async () => {
    if (pageHidden()) return;
    try { const d = await recoveryStatus(hidden); running.current = !!d.batch?.running; setData(d); setError(''); } catch (e) { setError((e as Error).message); }
  }, [hidden]);
  useEffect(() => {
    void load();
    let n = 0;
    const h = setInterval(() => { if (running.current || ++n % 5 === 0) void load(); }, 3000);
    return () => clearInterval(h);
  }, [load]);
  return { data, error, reload: load };
}
