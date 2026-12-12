import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { pageHidden } from '../../win/parts/statusLine';

/**
 * The Finished-work queue as the server gives it (server/src/features/finished-work/routes.ts, GET /api/finished-work). Every
 * answer is checked here, so a reply of another shape (an older server, a failed read) shows an empty list and never throws.
 */
export interface FinishedFile { path: string; edits: number; at: number }
export interface FinishedCommit { hash: string; branch: string; message: string; at: number }
export interface FinishedFacts {
  asked: string; reply: string; files: FinishedFile[]; fileCount: number; commits: FinishedCommit[]; turns: number;
  lastEditAt: number | null; lastCheckAt: number | null; failedChecks: string[];
}
export type FinishedStatus = 'open' | 'sent_back' | 'parked' | 'reviewed';
export interface FinishedCard {
  id: number; /** The last turn folded into the card: sent back with Land, Send back and Park, so a card that grew is refused. */ lastEvent: number; sessionId: string; label: string; project: string; projectPath: string; copy: string | null;
  status: FinishedStatus; parkedUntil: number | null; firstAt: number; lastAt: number; note: string; reviewedAt: number | null;
  session: { live: boolean; status: string; cwd: string; tmux: string | null } | null;
  facts: FinishedFacts; line: string; notVerified: string[]; uncommitted: number | null;
}
export interface FinishedList { now: number; debt: number; oldest: number | null; cards: FinishedCard[]; reviewed: FinishedCard[] }

const num = (x: unknown, d = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const arr = <T,>(x: unknown): T[] => (Array.isArray(x) ? x as T[] : []);

function cleanCard(x: unknown): FinishedCard | null {
  if (!x || typeof x !== 'object') return null;
  const c = x as Record<string, unknown>;
  if (typeof c.id !== 'number' || typeof c.sessionId !== 'string') return null;
  const f = (c.facts && typeof c.facts === 'object' ? c.facts : {}) as Record<string, unknown>;
  const s = c.session && typeof c.session === 'object' ? c.session as Record<string, unknown> : null;
  const status = ['open', 'sent_back', 'parked', 'reviewed'].includes(str(c.status)) ? c.status as FinishedStatus : 'open';
  return {
    id: c.id, lastEvent: num(c.lastEvent), sessionId: c.sessionId, label: str(c.label), project: str(c.project), projectPath: str(c.projectPath), copy: typeof c.copy === 'string' ? c.copy : null,
    status, parkedUntil: typeof c.parkedUntil === 'number' ? c.parkedUntil : null, firstAt: num(c.firstAt), lastAt: num(c.lastAt), note: str(c.note),
    reviewedAt: typeof c.reviewedAt === 'number' ? c.reviewedAt : null,
    session: s ? { live: s.live === true, status: str(s.status), cwd: str(s.cwd), tmux: typeof s.tmux === 'string' ? s.tmux : null } : null,
    facts: {
      asked: str(f.asked), reply: str(f.reply), files: arr<FinishedFile>(f.files), fileCount: num(f.fileCount), commits: arr<FinishedCommit>(f.commits), turns: num(f.turns, 1),
      lastEditAt: typeof f.lastEditAt === 'number' ? f.lastEditAt : null, lastCheckAt: typeof f.lastCheckAt === 'number' ? f.lastCheckAt : null,
      failedChecks: arr<unknown>(f.failedChecks).filter((m): m is string => typeof m === 'string'),
    },
    line: str(c.line), notVerified: arr<unknown>(c.notVerified).filter((m): m is string => typeof m === 'string'), uncommitted: typeof c.uncommitted === 'number' ? c.uncommitted : null,
  };
}

export function cleanList(x: unknown): FinishedList {
  const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const cards = arr<unknown>(r.cards).map(cleanCard).filter((c): c is FinishedCard => !!c);
  return { now: num(r.now, Date.now()), debt: num(r.debt), oldest: typeof r.oldest === 'number' ? r.oldest : null, cards, reviewed: arr<unknown>(r.reviewed).map(cleanCard).filter((c): c is FinishedCard => !!c) };
}

export const loadFinished = async () => cleanList(await api('/api/finished-work'));
export const finishedPost = <T,>(verb: string, body: Record<string, unknown>) => api<T>(`/api/finished-work/${verb}`, { body });

/** The newest stop event's id: a turn ended, so the list may have a new card. */
const useStopMark = () => useApp((a) => { for (let k = a.events.length - 1; k >= 0; k--) if (a.events[k].kind === 'stop') return a.events[k].id; return 0; });

export interface HomeRow { id: number; label: string; project: string; line: string; firstAt: number; notVerified: number }
export interface FinishedCount { count: number; oldest: number | null; rows: HomeRow[] }

/** A server message `finished-work:changed` (any device pressed a button, or a card was made) reaches the store, which re-sends it as this window event. */
const useChanged = (reload: () => void) => {
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<{ t?: string }>).detail?.t === 'finished-work:changed') reload(); };
    window.addEventListener('cw-feature-message', h);
    return () => window.removeEventListener('cw-feature-message', h);
  }, [reload]);
};

/** How often the list is asked for again while CodeWorks shows. */
export const FINISHED_POLL_MS = 30_000;

/** The list, asked when it mounts, 2 s after a turn ends anywhere, and every 30 s. */
export function useFinished(): { data: FinishedList | null; error: string; reload: () => Promise<void> } {
  const [data, setData] = useState<FinishedList | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const mark = useStopMark();
  const reload = useCallback(async () => {
    if (pageHidden()) return;
    const n = ++seq.current;
    try { const d = await loadFinished(); if (n === seq.current) { setData(d); setError(''); } } catch (e) { if (n === seq.current) setError((e as Error).message); }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void reload(), mark ? 2000 : 0);
    return () => clearTimeout(t);
  }, [reload, mark]);
  useEffect(() => { const h = setInterval(() => void reload(), FINISHED_POLL_MS); return () => clearInterval(h); }, [reload]);
  useChanged(() => void reload());
  return { data, error, reload };
}

/** The number, the oldest time and Home's few rows (GET /api/finished-work/count: no git, no long texts). */
export function useFinishedCount(): FinishedCount {
  const [v, setV] = useState<FinishedCount>({ count: 0, oldest: null, rows: [] });
  const mark = useStopMark();
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (pageHidden()) return;
    const n = ++seq.current;
    try {
      const r = await api<{ count?: unknown; oldest?: unknown; rows?: unknown }>('/api/finished-work/count');
      const rows = arr<Record<string, unknown>>(r?.rows).filter((x) => x && typeof x.id === 'number').map((x) => ({ id: x.id as number, label: str(x.label), project: str(x.project), line: str(x.line), firstAt: num(x.firstAt), notVerified: num(x.notVerified) }));
      if (n === seq.current) setV({ count: num(r?.count), oldest: typeof r?.oldest === 'number' ? r.oldest : null, rows });
    } catch { /* the number stays as it was */ }
  }, []);
  useEffect(() => { const t = setTimeout(() => void reload(), mark ? 2000 : 0); return () => clearTimeout(t); }, [reload, mark]);
  useEffect(() => { const h = setInterval(() => void reload(), FINISHED_POLL_MS); return () => clearInterval(h); }, [reload]);
  useChanged(() => void reload());
  return v;
}

/** Open the Finished work window in the worksheet in front (the Workbook page's ensureWindow). */
export async function openFinished(): Promise<void> {
  const { go } = await import('../../win/nav');
  go({ page: 'sessions' });
  const m = await import('../../win/pages/Workbook');
  m.ensureWindow('finished');
}
