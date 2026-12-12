import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Popover, PopoverSurface, PopoverTrigger, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SessionView, StuckSign } from '../../lib/types';
import { useApp } from '../../store/app';
import { alertText, alertTitle, clock, stuckRows, tabText } from './stuck';

/**
 * Title-bar alert while a working session may be stuck (server/src/services/stuck.ts), built like the context, error and
 * vanish alerts, plus one browser notification per new sign (with notifications on in Settings). Click it for what was
 * seen, with Open, Stop Claude and Not stuck for each session. It never acts by itself: Stop Claude is only ever the owner's
 * click, and sends the same Esc as the Stop Claude button in the menu bar.
 */
export default function StuckAlerts({ label, open }: { label: (s: SessionView) => string; open: (s: SessionView) => void }) {
  const state = useApp((a) => a.stuck);
  const sessions = useApp((a) => a.sessions);
  const notify = useApp((a) => a.settings?.notifications);
  // Take the first snapshot only from the server's hello (not the empty store before it), so a reload doesn't notify.
  const ready = useApp((a) => a.connected && a.settings !== null && a.health !== null);
  const showHidden = useApp((a) => a.showHidden); // stuckRows leaves out hidden sessions (forYou) until "Show them" is on
  const rows = useMemo(() => stuckRows(state, sessions), [state, sessions, showHidden]);
  const seen = useRef<Set<string> | null>(null);
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<Record<string, boolean>>({});
  // Sessions whose "Show the screen" is open (the masked copy of a screen Claude Code stopped at).
  const [screens, setScreens] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!ready) return;
    const prev = seen.current;
    const now = new Set(rows.flatMap((r) => r.signs.map((s) => `${r.session.id}:${s.key}`)));
    seen.current = now;
    if (!prev || !notify || typeof Notification === 'undefined' || Notification.permission !== 'granted') return; // first load: no burst
    for (const r of rows) {
      const fresh = r.signs.find((s) => !prev.has(`${r.session.id}:${s.key}`));
      if (!fresh) continue;
      try { new Notification('CodeWorks: a session may be stuck', { body: `${label(r.session)}: ${fresh.text}`.slice(0, 200), tag: `cw-stuck-${r.session.id}` }); } catch { /* not allowed */ }
    }
  }, [rows, ready, notify, label]);

  useEffect(() => { if (!rows.length) setShow(false); }, [rows.length]);
  if (!rows.length) return null;

  const stop = (x: SessionView) => {
    if (!x.tmux) return;
    setError('');
    api(`/api/sessions/${encodeURIComponent(x.tmux)}/keys`, { body: { keys: ['Escape'] } })
      .then(() => setSent((m) => ({ ...m, [x.id]: true }))).catch((e: Error) => setError(e.message));
  };
  const notStuck = (x: SessionView) => {
    setError('');
    api('/api/stuck/dismiss', { body: { id: x.id } }).catch((e: Error) => setError(e.message));
  };
  return (
    <Popover open={show} onOpenChange={(_, d) => setShow(d.open)} positioning="below-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <Button size="small" className="cw-flash-red" data-testid="stuck-alert" title={alertTitle(rows, label)}
          style={{ color: '#fff', border: 'none', fontWeight: 700, flexShrink: 0, maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {alertText(rows, label)}
        </Button>
      </PopoverTrigger>
      <PopoverSurface style={{ maxWidth: 520 }} data-testid="stuck-details">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Text weight="semibold">{rows.length === 1 ? 'A session may be stuck' : `${rows.length} sessions may be stuck`}</Text>
          {rows.map(({ session: x, signs }) => (
            <div key={x.id} data-testid="stuck-row" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <Text weight="semibold">{label(x)}</Text>
              <ul style={{ margin: 0, paddingLeft: 20 }}>{signs.map((s) => <li key={s.key}>{s.text} <Text size={200} style={{ opacity: 0.75 }}>(since {clock(s.since)})</Text></li>)}</ul>
              {signs.some((s) => s.kind === 'stop' && s.screen) && (
                <div data-testid="stuck-screen-part">
                  <Button size="small" appearance="subtle" aria-expanded={!!screens[x.id]} onClick={() => setScreens((m) => ({ ...m, [x.id]: !m[x.id] }))}>{screens[x.id] ? 'Hide the screen' : 'Show the screen'}</Button>
                  {screens[x.id] && (
                    <pre data-testid="stuck-screen" aria-label="The bottom of Claude's screen, with anything that looks secret taken out" style={{ margin: '4px 0 0', padding: 8, maxHeight: 260, overflow: 'auto', fontSize: 11, lineHeight: 1.25, background: 'rgba(127,127,127,0.15)', borderRadius: 4, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{signs.find((s) => s.kind === 'stop')!.screen}</pre>
                  )}
                </div>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <Button size="small" appearance="primary" disabled={!x.tmux} title={x.tmux ? (signs.some((s) => s.kind === 'stop') ? 'Open its worksheet, where its Terminal window is: answer the screen there' : 'Open its worksheet') : 'It runs outside CodeWorks: open it from Home'} onClick={() => { setShow(false); open(x); }}>Open</Button>
                <Button size="small" disabled={!x.tmux} title={x.tmux ? 'Interrupt what Claude is doing (Esc). The session keeps running.' : 'Only for sessions running in CodeWorks'} onClick={() => stop(x)}>Stop Claude</Button>
                <Button size="small" appearance="subtle" title="Hide what is shown now, on every device, until CodeWorks sees another sign" onClick={() => notStuck(x)}>Not stuck</Button>
                {sent[x.id] && <Text size={200}>Esc sent</Text>}
              </div>
            </div>
          ))}
          <Text size={200}>CodeWorks only shows what it saw: it never stops or changes a session by itself.</Text>
          {error && <Text style={{ color: '#dc2626' }}>{error}</Text>}
        </div>
      </PopoverSurface>
    </Popover>
  );
}

/** A session's signs, for its worksheet tab. */
export function useStuckSigns(sessionId: string): StuckSign[] | undefined {
  return useApp((a) => a.stuck?.sessions[sessionId]);
}

/**
 * The small mark on a worksheet tab whose session may be stuck: a sign in the tab's own text colour, with no background,
 * flash or colour of its own (the owner's tab colours, win.css › .cw-tab, stay exactly as they are).
 */
export function StuckTabMark({ session }: { session?: SessionView }) {
  const signs = useStuckSigns(session?.id ?? '');
  // Working, or idle at Claude Code's first-run screens with a stop sign (server stuck.ts).
  if (!session || session.hostDown || !signs?.length || !(session.status === 'working' || (session.status === 'idle' && signs.some((s) => s.kind === 'stop')))) return null;
  return <span data-testid="sheet-stuck" role="img" aria-label={tabText(signs)} style={{ color: 'inherit', fontWeight: 700 }}>{'⚠︎'}</span>;
}
