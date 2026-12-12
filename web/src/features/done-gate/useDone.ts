import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { errorText } from './text';
import type { DoneStatus } from './types';

/**
 * The Done gate's status for a project (the Done tab) or for a session's project (the To-do row, the hand-back card),
 * read again every 8 s while the page shows (3 s while checks run), and after each action. An answer that comes back after
 * a newer one is dropped. `act` runs one of the person's actions (approve, run, ...) and shows what it answers. A 404 (the
 * feature was turned off, or the session is in no project) stops the polling.
 *
 * What the person approves is what they were shown: `seen` is the hash of done.md and of the list of files its commands depend
 * on from when they first looked (or last said they had read a change). A refresh that brings other hashes sets
 * `changedWhileLooking`, and `approve()` is refused until `acknowledge()`; `approve()` sends `seen`, not what is on screen now,
 * so a change in the gap is also caught by the server (409).
 */
export type DoneTarget = { project: string } | { session: string };

/** An answer shaped like a status (a server that answers something else, or an older one, is not drawn as one). */
export const isStatus = (s: unknown): s is DoneStatus => {
  const d = s as Partial<DoneStatus> | null;
  return !!d && typeof d === 'object' && typeof d.project === 'string' && Array.isArray(d.reports) && Array.isArray(d.log) && Array.isArray(d.warnings) && !!d.file && typeof d.file === 'object' && !!d.file.read && !!d.deps && Array.isArray(d.deps.files) && Array.isArray(d.deps.changed) && typeof d.deps.hash === 'string' && typeof d.sandbox === 'boolean';
};

const urlOf = (t: DoneTarget): string => ('project' in t ? `/api/done-gate?project=${encodeURIComponent(t.project)}` : `/api/done-gate/session?session=${encodeURIComponent(t.session)}`);

export interface Seen { file: string | null; deps: string }
const seenOf = (s: DoneStatus): Seen => ({ file: s.file.hash, deps: s.deps.hash });

export function useDone(target: DoneTarget, { slowMs = 8000, fastMs = 3000 }: { slowMs?: number; fastMs?: number } = {}) {
  const [status, setStatus] = useState<DoneStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState<Seen | null>(null);
  const seq = useRef(0);
  const gone = useRef(false);
  const key = urlOf(target);
  const running = useRef(false);
  running.current = !!status?.running;

  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const s = await api<DoneStatus>(key);
      if (n === seq.current) { if (isStatus(s)) { setStatus(s); setSeen((was) => was ?? seenOf(s)); setError(''); } else setError('CodeWorks answered the Done gate with something this screen does not understand.'); }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) gone.current = true;
      if (n === seq.current) setError(errorText(e));
    }
  }, [key]);

  useEffect(() => { gone.current = false; setStatus(null); setSeen(null); void reload(); }, [reload]);
  useEffect(() => {
    let h: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (gone.current) return;
      if (document.visibilityState === 'visible') void reload();
      h = setTimeout(tick, running.current ? fastMs : slowMs);
    };
    h = setTimeout(tick, running.current ? fastMs : slowMs);
    return () => clearTimeout(h);
  }, [reload, slowMs, fastMs]);

  const act = useCallback(async (name: 'init' | 'approve' | 'off' | 'accept' | 'dismiss' | 'run' | 'cancel', body: Record<string, unknown> = {}) => {
    if (!status) return;
    setBusy(true);
    seq.current++;
    try {
      const s = await api<DoneStatus>(`/api/done-gate/${name}`, { method: 'POST', body: { project: status.project, ...body } });
      if (isStatus(s)) {
        setStatus(s);
        // What the person saw is replaced only by their own approval (or by the file they just made): running or stopping the checks, or
        // any other click, must not quietly make a change that came meanwhile "seen".
        if (name === 'approve' || name === 'init') setSeen(seenOf(s));
        setError('');
      } else setError('CodeWorks answered the Done gate with something this screen does not understand.');
    } catch (e) { setError(errorText(e)); void reload(); /* a refused approval shows the file as it is now */ }
    finally { setBusy(false); }
  }, [status, reload]);

  const changedWhileLooking = !!(status && seen && (status.file.hash !== seen.file || status.deps.hash !== seen.deps));
  /** "I have read the new version": what is on screen now becomes what an approval names. */
  const acknowledge = useCallback(() => { if (status) setSeen(seenOf(status)); }, [status]);
  /** Approves what the person was shown (`seen`), never what has arrived since. */
  const approve = useCallback(() => act('approve', { hash: seen?.file ?? null, depsHash: seen?.deps ?? null }), [act, seen]);

  return { status, error, busy, reload, act, seen, changedWhileLooking, acknowledge, approve };
}
