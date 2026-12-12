import { useState } from 'react';
import { useApp } from '../../store/app';
import PromptButtons from './PromptButtons';
import { ago } from '../../components/StatusPill';
import { useNow } from '../../components/useNow';
import { openTerminal } from '../../layout/dock';
import { deriveNeeds, sessionLabel, type NeedItem } from './logic';
import { dismiss, useDismissed } from './dismissed';
import '../Dashboard/dashboard.css';


function Item({ it, now }: { it: NeedItem; now: number }) {
  const tmux = it.session.tmux;
  return (
    <div className={`nitem ${it.kind}`} data-testid={`need-${it.kind}`} data-session={it.session.id}>
      <div className="row">
        <strong>{sessionLabel(it.session)}</strong>
        <span className="chip">{it.session.project}</span>
        <span className="grow" />
        <span className="muted" style={{ fontSize: 12 }}>{it.title} · {ago(it.at, now)} ago</span>
      </div>
      <div className="msg">{it.message}</div>
      {it.detail && it.detail !== it.message && !it.message.includes(it.detail) && <code>{it.detail}</code>}
      <div className="acts">
        {it.kind === 'needs_input' && tmux && <PromptButtons tmux={tmux} active />}
        <span className="grow" />
        <button className="btn sm" disabled={!tmux} title={tmux ? 'Open this session’s terminal' : 'This session was not started from CodeWorks'} onClick={() => tmux && openTerminal(tmux)}>Go to terminal</button>
        <button className="btn sm ghost" onClick={() => dismiss(it.key)} title="Hide this item (it comes back only if there is something new)">Dismiss</button>
      </div>
    </div>
  );
}

function NotifyControls() {
  const settings = useApp((s) => s.settings);
  const save = useApp((s) => s.saveSettings);
  const supported = typeof Notification !== 'undefined';
  const perm = supported ? Notification.permission : 'denied';
  const [, force] = useState(0);
  const enable = async () => {
    if (!supported) return;
    const r = await Notification.requestPermission();
    force((n) => n + 1);
    if (r === 'granted') await save({ notifications: true });
  };
  return (
    <div className="row" style={{ flexWrap: 'wrap' }}>
      {!supported ? <span className="muted" style={{ fontSize: 12 }}>This browser does not support notifications.</span>
        : perm === 'granted' ? (
          <label className="row" style={{ fontSize: 12 }} title="Pop up a desktop notification when a session needs you or fails"><input type="checkbox" checked={!!settings?.notifications} onChange={(e) => void save({ notifications: e.target.checked })} /> Desktop notifications</label>
        ) : perm === 'denied' ? <span className="muted" style={{ fontSize: 12 }}>Notifications are blocked in this browser. Allow them in the site settings to get alerts.</span>
        : <button className="btn sm" onClick={() => void enable()} title="Your browser will ask for permission">Enable notifications</button>}
      <label className="row" style={{ fontSize: 12 }} title="Play a short chime when a session needs you or fails"><input type="checkbox" checked={!!settings?.sounds} onChange={(e) => void save({ sounds: e.target.checked })} /> Chime</label>
    </div>
  );
}

export default function NeedsYouPanel() {
  const sessions = useApp((s) => s.sessions);
  const events = useApp((s) => s.events);
  const dismissed = useDismissed();
  const now = useNow(5000);
  const items = deriveNeeds(sessions, events, dismissed, now);
  return (
    <div className="panel">
      <div className="panel-toolbar">
        <strong>Needs you</strong><span className="muted" style={{ fontSize: 12 }}>Questions and errors waiting on you</span>
        <span className="grow" />
        <NotifyControls />
        {items.some((i) => i.kind === 'failed') && <button className="btn sm ghost" onClick={() => dismiss(...items.filter((i) => i.kind !== 'needs_input').map((i) => i.key))} title="Dismiss every error, keeping open questions">Dismiss errors</button>}
      </div>
      <div className="panel-body ny">
        {items.length === 0 ? (
          <div className="empty"><h3>Nothing needs you</h3>When a session asks permission, asks a question or hits an error, it appears here with one-tap answers. Finished work is in the Finished work window.</div>
        ) : items.map((it) => <Item key={it.key} it={it} now={now} />)}
      </div>
    </div>
  );
}
