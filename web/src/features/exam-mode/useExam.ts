import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

/** GET /api/exam-mode's answer (server/src/features/exam-mode/index.ts). Every field may be missing: never trusted whole. */
export interface ExamAnswer { exam?: { until?: number; untilText?: string; held?: boolean; heldWhy?: string } | null }

/** This server's exam now, or null: asked at once and every minute, and dropped the moment its end time passes here. */
export interface ExamNow { until: number; untilText: string; held: boolean; heldWhy: string }

const EVERY_MS = 60_000;

/** The answer read safely: an exam only with a numeric end time still to come. */
export function examOf(a: unknown, now = Date.now()): ExamNow | null {
  const e = a && typeof a === 'object' ? (a as ExamAnswer).exam : null;
  if (!e || typeof e !== 'object' || typeof e.until !== 'number' || !Number.isFinite(e.until) || e.until <= now) return null;
  const d = new Date(e.until);
  const fallback = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return {
    until: e.until,
    untilText: typeof e.untilText === 'string' && /^\d\d:\d\d$/.test(e.untilText) ? e.untilText : fallback,
    held: e.held !== false,
    heldWhy: typeof e.heldWhy === 'string' ? e.heldWhy.slice(0, 600) : '',
  };
}

export function useExam(): ExamNow | null {
  const [answer, setAnswer] = useState<unknown>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let live = true;
    const ask = async () => { try { const a = await api<unknown>('/api/exam-mode'); if (live) setAnswer(a); } catch { /* no line: nothing to say */ } };
    void ask();
    const h = setInterval(() => { setNow(Date.now()); void ask(); }, EVERY_MS);
    return () => { live = false; clearInterval(h); };
  }, []);
  return examOf(answer, now);
}
