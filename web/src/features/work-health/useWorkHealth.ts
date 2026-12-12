import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/api';
import type { CountedItem, Measure, WorkHealthReport } from './types';

/** The report is shaped like one (a server that answers something else, or an older one, is not drawn as one). */
export const isReport = (r: unknown): r is WorkHealthReport => {
  const d = r as Partial<WorkHealthReport> | null;
  return !!d && typeof d === 'object' && Array.isArray(d.weeks) && !!d.timeToDone && Array.isArray(d.timeToDone.rows) && !!d.waiting && Array.isArray(d.waiting.rows)
    && !!d.tests && Array.isArray(d.tests.rows) && !!d.rework && Array.isArray(d.rework.restores) && Array.isArray(d.rework.notYet) && !!d.definitions && Array.isArray(d.notes);
};

/**
 * The Work health report for a session's project, read only while `open` (a closed section costs nothing), again every minute
 * while the page shows. A 404 (the feature was turned off, or the session is in no project) stops it.
 */
export function useWorkHealth(sessionId: string, open: boolean, everyMs = 60_000) {
  // Kept with the session it was read for: a report or an error of another session is never shown for this one.
  const [state, setState] = useState<{ id: string; report: WorkHealthReport | null; error: string }>({ id: sessionId, report: null, error: '' });
  const report = state.id === sessionId ? state.report : null;
  const error = state.id === sessionId ? state.error : '';
  const gone = useRef(false);
  const seq = useRef(0);
  const url = `/api/work-health?session=${encodeURIComponent(sessionId)}`;

  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const r = await api<WorkHealthReport>(url);
      if (n !== seq.current) return;
      if (isReport(r)) setState({ id: sessionId, report: r, error: '' });
      else setState((s) => ({ id: sessionId, report: s.id === sessionId ? s.report : null, error: 'CodeWorks answered Work health with something this screen does not understand.' }));
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 409 || e.status === 403)) gone.current = true;
      if (n === seq.current) setState((s) => ({ id: sessionId, report: s.id === sessionId ? s.report : null, error: e instanceof Error ? e.message : String(e) }));
    }
  }, [url, sessionId]);

  useEffect(() => {
    if (!open) return;
    gone.current = false;
    setState((s) => (s.id === sessionId ? s : { id: sessionId, report: null, error: '' }));
    void reload();
    let h: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (gone.current) return;
      if (document.visibilityState === 'visible') void reload();
      h = setTimeout(tick, everyMs);
    };
    h = setTimeout(tick, everyMs);
    return () => clearTimeout(h);
  }, [open, reload, everyMs, sessionId]);

  // The server lists at most 200 (the newest); `total` says how many there were in all.
  const items = useCallback(async (measure: Measure, week: string): Promise<{ items: CountedItem[]; total: number }> => {
    const r = await api<{ items: CountedItem[]; total?: number }>(`/api/work-health/items?session=${encodeURIComponent(sessionId)}&measure=${measure}&week=${week}`);
    const list = Array.isArray(r?.items) ? r.items : [];
    return { items: list, total: typeof r?.total === 'number' ? Math.max(r.total, list.length) : list.length };
  }, [sessionId]);

  return { report, error, items };
}
