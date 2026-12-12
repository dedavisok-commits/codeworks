import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Popover, PopoverSurface, PopoverTrigger, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';

/**
 * The sessions one tmux check ended because their tmux sessions vanished (SessionView.vanishedAt), when there were two or
 * more: the newest such check. A session linked back, or running in a pane again, no longer counts.
 */
export function vanishedAtOnce(sessions: SessionView[]): { at: number; sessions: SessionView[] } | null {
  const byAt = new Map<number, SessionView[]>();
  for (const x of sessions) {
    if (typeof x.vanishedAt !== 'number' || x.tmux) continue;
    byAt.set(x.vanishedAt, [...(byAt.get(x.vanishedAt) ?? []), x]);
  }
  const at = [...byAt.keys()].filter((t) => byAt.get(t)!.length >= 2).sort((a, b) => b - a)[0];
  return at === undefined ? null : { at, sessions: byAt.get(at)! };
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/**
 * Title-bar alert while two or more sessions vanished from tmux at the same check (built like the context and error
 * alerts), plus one browser notification when it happens (with notifications on in Settings). Clicking explains what
 * happened and which sessions; Got it dismisses it on every device.
 */
export default function VanishAlerts({ label }: { label: (s: SessionView) => string }) {
  const all = useApp((a) => a.sessions);
  // Sessions the owner hid (SessionView.hidden) stay out of this alert unless he turned "Show them" on.
  const showHidden = useApp((a) => a.showHidden);
  const sessions = useMemo(() => (showHidden ? all : all.filter((x) => !x.hidden)), [all, showHidden]);
  const notify = useApp((a) => a.settings?.notifications);
  // Take the first snapshot only from the server's hello (not the empty store before it), so a reload doesn't notify.
  const ready = useApp((a) => a.connected && a.settings !== null && a.health !== null);
  const seen = useRef<number | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const group = vanishedAtOnce(sessions);
  const at = group?.at ?? null;

  useEffect(() => {
    if (!ready) return;
    const prev = seen.current;
    seen.current = at;
    if (prev === undefined || at === null || at === prev || !group) return; // first load: no burst
    if (!notify || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try { new Notification('CodeWorks: sessions vanished at once', { body: `${group.sessions.length} sessions: ${group.sessions.map(label).join(', ')}`.slice(0, 200), tag: `cw-vanished-${at}` }); } catch { /* not allowed */ }
  }, [at, ready, notify, group, label]);

  if (!group) return null;
  const names = group.sessions.map(label);
  const dismiss = () => {
    setError('');
    api('/api/vanished-sessions/dismiss', { body: { at: group.at } }).then(() => setOpen(false)).catch((e: Error) => setError(e.message));
  };
  return (
    <Popover open={open} onOpenChange={(_, d) => setOpen(d.open)} positioning="below-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <Button size="small" className="cw-flash-red" data-testid="vanish-alert" style={{ color: '#fff', border: 'none', fontWeight: 700, flexShrink: 0 }}
          title={`Vanished from tmux at ${clock(group.at)}:\n${names.join('\n')}`}>
          {`${group.sessions.length} sessions vanished at once`}
        </Button>
      </PopoverTrigger>
      <PopoverSurface style={{ maxWidth: 460 }} data-testid="vanish-details">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Text weight="semibold">{group.sessions.length} sessions vanished at once</Text>
          <Text>At {clock(group.at)} tmux stopped listing these sessions, at two checks in a row, so CodeWorks marked them ended:</Text>
          <ul style={{ margin: 0, paddingLeft: 20 }}>{group.sessions.map((x) => <li key={x.id}>{label(x)}</li>)}</ul>
          <Text>That many at once usually means tmux itself stopped (and the Claudes in it), or CodeWorks lost sight of them, rather than each Claude quitting. If they are still running, CodeWorks links each one back by itself as soon as tmux lists it again, and it drops off this list.</Text>
          <Text>Before you resume one from Home, check that it isn't still running (in a terminal on the machine it ran on: <code>tmux -L codeworks ls</code>), or two Claudes could end up working on the same conversation.</Text>
          {error && <Text style={{ color: '#dc2626' }}>{error}</Text>}
          <div><Button appearance="primary" onClick={dismiss}>Got it</Button></div>
        </div>
      </PopoverSurface>
    </Popover>
  );
}
