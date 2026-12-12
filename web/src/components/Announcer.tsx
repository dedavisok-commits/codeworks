import { useEffect, useMemo, useRef, useState } from 'react';
import '../lib/a11yPrefs'; // applies the saved tab choice to the page as soon as the app is up
import { useApp } from '../store/app';
import { sessionLabel } from '../lib/sessionLabel';
import { forYou } from '../lib/testRuns';
import { usePresenting } from '../features/projector/store';
import type { SessionView } from '../lib/types';

/**
 * Spoken announcements (WCAG 4.1.3): one polite live region that says, in plain words, when a session starts needing the
 * person, stops with an error, or finishes a turn. It is visually hidden, draws nothing for sighted people and never repeats a
 * state it has already said. Quiet while presenting (the words carry session names).
 */
export function announcementFor(prev: SessionView['status'] | undefined, s: Pick<SessionView, 'status'>, name: string): string {
  if (prev === s.status) return '';
  if (s.status === 'needs_input') return `${name} needs you.`;
  if (s.status === 'failed') return `${name} stopped with an error.`;
  if (prev === 'working' && (s.status === 'idle' || s.status === 'done')) return `${name} finished.`;
  return '';
}

const HIDDEN = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 } as const;

export default function Announcer() {
  const all = useApp((a) => a.sessions);
  const showHidden = useApp((a) => a.showHidden);
  const connected = useApp((a) => a.connected);
  const heard = useApp((a) => a.health !== null);
  // Hidden sessions and CodeWorks' own test sessions are not announced, as in the other alerts (lib/testRuns.ts).
  const sessions = useMemo(() => forYou(all), [all, showHidden]);
  const presenting = usePresenting();
  const seen = useRef<Map<string, SessionView['status']> | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    // The first list is not news, and neither is the one after a reconnect: wait until the server has spoken (as Overlays does).
    if (!connected || !heard) { seen.current = null; return; }
    const prev = seen.current;
    seen.current = new Map(sessions.map((s) => [s.id, s.status]));
    if (!prev || presenting) return;
    // A helper session's end is not the person's news.
    const lines = sessions.map((s) => (s.helper && s.status !== 'needs_input' && s.status !== 'failed' ? '' : announcementFor(prev.get(s.id), s, sessionLabel(s)))).filter(Boolean);
    if (!lines.length) return;
    const text = lines.slice(0, 3).join(' ') + (lines.length > 3 ? ` And ${lines.length - 3} more.` : '');
    // The same words twice are spoken twice only if the area is emptied first.
    setSaid('');
    requestAnimationFrame(() => setSaid(text));
  }, [sessions, presenting, connected, heard]);
  return <div role="status" aria-live="polite" aria-atomic="true" data-testid="announcer" style={HIDDEN}>{said}</div>;
}
