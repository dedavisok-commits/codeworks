import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { isGradeStatus, type GradeStatus } from './grade';

/**
 * Autograding's status for a project, read again every 8 s while the page shows (3 s while tests run), and after each action.
 * What the person approves is what they were shown: `seen` is the hash of grading.json and of the files its commands depend on from
 * when they first looked (or last said they had read a change). A refresh that brings other hashes sets `changedWhileLooking`, and
 * `approve()` is refused until `acknowledge()`; `approve()` sends `seen`, not what is on screen now (the server checks it too: 409).
 */
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function useGrade(project: string, { slowMs = 8000, fastMs = 3000 }: { slowMs?: number; fastMs?: number } = {}) {
  const [status, setStatus] = useState<GradeStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState<{ file: string | null; deps: string } | null>(null);
  const seq = useRef(0);
  const gone = useRef(false);
  const running = useRef(false);
  running.current = !!status?.running;
  const url = `/api/autograding?project=${encodeURIComponent(project)}`;

  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const s = await api<GradeStatus>(url);
      if (n === seq.current) {
        if (isGradeStatus(s)) { setStatus(s); setSeen((was) => was ?? { file: s.file.hash, deps: s.deps.hash }); setError(''); }
        else setError('CodeWorks answered Autograding with something this screen does not understand.');
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) gone.current = true;
      if (n === seq.current) setError(messageOf(e));
    }
  }, [url]);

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

  const act = useCallback(async (name: 'approve' | 'run' | 'stop' | 'timer' | 'name', body: Record<string, unknown> = {}) => {
    setBusy(true);
    seq.current++;
    try {
      const s = await api<unknown>(`/api/autograding/${name}`, { method: 'POST', body: { project, ...body } });
      if (isGradeStatus(s)) {
        setStatus(s);
        // What the person saw is replaced only by their own approval: any other click must not quietly make a change that came meanwhile "seen".
        if (name === 'approve') setSeen({ file: s.file.hash, deps: s.deps.hash });
      }
      setError('');
      if (name === 'run' || name === 'stop') void reload();
    } catch (e) { setError(messageOf(e)); void reload(); /* a refused approval shows the file as it is now */ }
    finally { setBusy(false); }
  }, [project, reload]);

  const changedWhileLooking = !!(status && seen && (status.file.hash !== seen.file || status.deps.hash !== seen.deps));
  const acknowledge = useCallback(() => { if (status) setSeen({ file: status.file.hash, deps: status.deps.hash }); }, [status]);
  const approve = useCallback(() => act('approve', { hash: seen?.file ?? null, depsHash: seen?.deps ?? null }), [act, seen]);
  return { status, error, busy, reload, act, approve, changedWhileLooking, acknowledge };
}
