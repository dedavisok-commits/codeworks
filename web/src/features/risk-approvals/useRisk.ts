import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { isList, type RiskList } from './types';

/**
 * Risk-tiered approvals' held commands, for one session (its Conversation card) or all of them: read every `everyMs` while the
 * page shows, and after an answer. After a 404 (the feature was turned off) it reads again only every SLOW_MS, so turning the
 * feature back on shows the card again within a minute.
 */
/** How often the list is read again after a 404. */
export const SLOW_MS = 60_000;

export function useRisk(session: string | null, everyMs = 4000, base = '/api/risk-approvals') {
  const [list, setList] = useState<RiskList | null>(null);
  const [error, setError] = useState('');
  const gone = useRef(false);
  const seq = useRef(0);
  const url = session ? `${base}?session=${encodeURIComponent(session)}` : base;

  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const r = await api<RiskList>(url);
      gone.current = false;
      if (n === seq.current) { if (isList(r)) { setList(r); setError(''); } else setError('CodeWorks answered with something this card does not understand.'); }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) gone.current = true;
      if (n === seq.current) setError((e as Error).message);
    }
  }, [url]);

  useEffect(() => { gone.current = false; setList(null); void reload(); }, [reload]);
  useEffect(() => {
    let last = 0;
    const h = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (gone.current && Date.now() - last < SLOW_MS) return;
      last = Date.now();
      void reload();
    }, everyMs);
    return () => clearInterval(h);
  }, [reload, everyMs]);

  /** The person's answer, for the command the card showed (`hash`); throws with the server's words when it is refused (a word typed wrong, already answered). */
  const answer = useCallback(async (id: string, hash: string, ans: 'approve' | 'refuse', typed = '') => {
    try { await api(`${base}/answer`, { method: 'POST', body: { id, hash, answer: ans, typed } }); }
    finally { void reload(); }
  }, [reload, base]);

  return { list, error, reload, answer };
}
