import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { pageHidden } from '../../win/parts/statusLine';

/**
 * The Handoff Desk's list as the server gives it (server/src/features/handoff-desk/routes.ts, POST /api/handoff-desk/list,
 * person-only): every request waiting for the owner's Send, oldest first, each with the sessions that could take it now.
 */
export interface DeskSession { id: string; name: string; tmux: string; status: string; lastEventAt: number }
export interface DeskRequest {
  id: string;
  from: { sessionId: string; project: string; projectPath: string };
  to: { project: string; projectPath: string };
  title: string;
  prompt: string;
  masked: boolean;
  addedAt: number;
  editedAt?: number;
  expiresAt: number;
  /** The line Send puts in front of the prompt. */
  header: string;
  fromRunning: boolean;
  sessions: DeskSession[];
}

/** The reply's requests, each checked, so a bad reply shows nothing rather than breaking the window. */
export function cleanRequests(r: unknown): DeskRequest[] {
  const list = r && typeof r === 'object' ? (r as { requests?: unknown }).requests : undefined;
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is DeskRequest => !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.title === 'string'
    && typeof x.prompt === 'string' && !!x.from && !!x.to && Array.isArray(x.sessions) && typeof x.header === 'string');
}

/**
 * The line Send puts in front, with the Title box's text in place of the saved title: Send uses the box's text, so the line
 * shown is the line that goes. The server's spacing is copied (one line, runs of spaces made one); a key it would mask in a
 * title still shows here as typed.
 */
export function headerWith(r: Pick<DeskRequest, 'header' | 'title'>, title: string): string {
  const mark = `titled "${r.title}".`;
  const at = r.header.lastIndexOf(mark);
  const t = title.replace(/\s+/g, ' ').trim();
  if (at < 0 || !t) return r.header;
  return `${r.header.slice(0, at)}titled "${t}".${r.header.slice(at + mark.length)}`;
}

/** How often the list is asked for again while CodeWorks shows. */
export const DESK_POLL_MS = 30_000;
/**
 * How many requests wait (POST /api/handoff-desk/count, person-only, no texts): the top bar button's number, asked on the
 * same occasions as the list.
 */
export function useDeskCount(): number {
  const [count, setCount] = useState(0);
  const deskEvent = useApp((a) => { for (let k = a.events.length - 1; k >= 0; k--) if (a.events[k].kind.startsWith('handoff_desk_')) return a.events[k].id; return 0; });
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (pageHidden()) return;
    const n = ++seq.current;
    try {
      const r = await api<{ count?: unknown }>('/api/handoff-desk/count', { body: {} });
      if (n === seq.current) setCount(typeof r?.count === 'number' && Number.isFinite(r.count) ? r.count : 0);
    } catch { /* keep what was shown */ }
  }, []);
  useEffect(() => { void reload(); }, [reload, deskEvent]);
  useEffect(() => {
    const h = () => void reload();
    window.addEventListener('cw-refresh', h);
    window.addEventListener(DESK_CHANGED, h);
    const iv = setInterval(h, DESK_POLL_MS);
    return () => { window.removeEventListener('cw-refresh', h); window.removeEventListener(DESK_CHANGED, h); clearInterval(iv); };
  }, [reload]);
  return count;
}

/** Fired after this browser changed the Desk (an edit, a dismiss, a send), so every Desk list here asks again. */
export const DESK_CHANGED = 'cw-handoff-desk-changed';

/**
 * The Desk's requests: asked when shown, every 30 s, on Refresh, when a handoff_desk_ event arrives (a request dropped,
 * edited, sent or dismissed) and after this browser changed it. Nothing is asked while CodeWorks is out of sight.
 * `error`: why the list couldn't be read, when it couldn't.
 */
export function useDesk(): { requests: DeskRequest[]; loaded: boolean; error: string; reload: () => Promise<void> } {
  const [state, setState] = useState<{ requests: DeskRequest[]; loaded: boolean; error: string }>({ requests: [], loaded: false, error: '' });
  const deskEvent = useApp((a) => { for (let k = a.events.length - 1; k >= 0; k--) if (a.events[k].kind.startsWith('handoff_desk_')) return a.events[k].id; return 0; });
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (pageHidden()) return;
    const n = ++seq.current;
    try {
      const r = await api<unknown>('/api/handoff-desk/list', { body: {} });
      if (n === seq.current) setState({ requests: cleanRequests(r), loaded: true, error: '' });
    } catch (e) { if (n === seq.current) setState((s) => ({ ...s, loaded: true, error: (e as Error).message })); }
  }, []);
  useEffect(() => { void reload(); }, [reload, deskEvent]);
  useEffect(() => {
    const h = () => void reload();
    window.addEventListener('cw-refresh', h);
    window.addEventListener(DESK_CHANGED, h);
    const iv = setInterval(h, DESK_POLL_MS);
    return () => { window.removeEventListener('cw-refresh', h); window.removeEventListener(DESK_CHANGED, h); clearInterval(iv); };
  }, [reload]);
  return { ...state, reload };
}
