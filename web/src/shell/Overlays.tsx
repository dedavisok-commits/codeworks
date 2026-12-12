import { useEffect, useMemo, useRef } from 'react';
import { useApp } from '../store/app';
import { openPanel, openTerminal } from '../layout/dock';
import { bannerText, deriveNeeds, sessionLabel, urgentCount } from '../panels/NeedsYou/logic';
import { useDismissed } from '../panels/NeedsYou/dismissed';
import type { SessionView } from '../lib/types';
import { forYou } from '../lib/testRuns';
import '../panels/Dashboard/dashboard.css';

/** Short two-note chime. Browsers may keep audio suspended until the user has clicked once; failures are silent. */
function chime() {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    void ctx.resume();
    [[880, 0], [1175, 0.14]].forEach(([f, t]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.3);
      o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.32);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch { /* audio unavailable */ }
}

const openSession = (s: SessionView) => (s.tmux ? openTerminal(s.tmux) : openPanel('needsyou'));

/** Key for one "needs you" episode: a new question or failure gets a new key, so alerts fire on transitions only. */
const episodeKey = (s: SessionView) => (s.status === 'needs_input' ? `need:${s.id}:${s.needs?.at ?? s.since}` : s.status === 'failed' ? `fail:${s.id}:${s.lastError?.at ?? s.since}` : '');

export default function Overlays() {
  // CodeWorks' own test sessions (lib/testRuns.ts) count nowhere here: not in the title, the banner or a notification.
  const all = useApp((s) => s.sessions);
  // forYou also leaves out the sessions the owner hid, until "Show them" is on: turning it on or off takes effect at once.
  const showHidden = useApp((a) => a.showHidden);
  const sessions = useMemo(() => forYou(all), [all, showHidden]);
  const events = useApp((s) => s.events);
  const connected = useApp((s) => s.connected);
  const settings = useApp((s) => s.settings);
  const helloSeen = useApp((s) => s.health !== null);
  const dismissed = useDismissed();
  const alerted = useRef<Set<string> | null>(null);

  const waiting = useMemo(() => sessions.filter((s) => s.status === 'needs_input'), [sessions]);
  const urgent = urgentCount(deriveNeeds(sessions, events, dismissed));

  // Page title: "(2) CodeWorks".
  useEffect(() => { document.title = urgent ? `(${urgent}) CodeWorks` : 'CodeWorks'; }, [urgent]);

  // Banner pushes the app down instead of covering the header.
  const showBanner = waiting.length > 0;
  useEffect(() => {
    // The Windows 11 shell shows "needs you" in its title bar; only the classic layout uses this banner.
    document.body.style.paddingTop = showBanner && !document.body.classList.contains('win') ? '36px' : '';
    return () => { document.body.style.paddingTop = ''; };
  }, [showBanner]);

  // Chime + browser notification on transitions only.
  useEffect(() => {
    if (!connected || !settings || !helloSeen) return;
    const keys = sessions.map(episodeKey).filter(Boolean);
    if (alerted.current === null) { alerted.current = new Set(keys); return; } // first snapshot: do not alert for what was already pending
    const fresh = sessions.filter((s) => { const k = episodeKey(s); return k && !alerted.current!.has(k); });
    if (!fresh.length) return;
    keys.forEach((k) => alerted.current!.add(k));
    // CodeWorks 2.0 spec: flash only, never a sound. The chime remains only for the classic 1.x layout.
    if (settings.sounds && !document.body.classList.contains('win')) chime();
    if (settings.notifications && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      for (const s of fresh) {
        const n = new Notification(s.status === 'failed' ? `${sessionLabel(s)} hit an error` : `${sessionLabel(s)} needs you`, {
          body: s.status === 'failed' ? s.lastError?.message ?? s.activity : s.needs?.message ?? s.activity,
          tag: episodeKey(s),
        });
        n.onclick = () => { window.focus(); openSession(s); n.close(); };
      }
    }
  }, [sessions, connected, settings, helloSeen]);

  if (!showBanner) return null;
  const first = waiting[0];
  return (
    <div className="cw-banner" role="alert" data-testid="needs-banner">
      <button onClick={() => openSession(first)} title="Open this session’s terminal and answer">{bannerText(first)}</button>
      {waiting.length > 1 && <button className="more" style={{ flex: 'none' }} onClick={() => openPanel('needsyou')} title="See everything waiting on you">+{waiting.length - 1} more</button>}
    </div>
  );
}
