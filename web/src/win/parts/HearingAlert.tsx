import { Button } from '@fluentui/react-components';
import { useApp } from '../../store/app';
import { go } from '../nav';
import { alertDetail, alertText } from './hearing';

/** Settings opens on its Claude Code hooks card (the card is there once the page has drawn). */
export function openHooksSettings(): void {
  go({ page: 'settings' });
  let tries = 0;
  const look = () => {
    if (typeof document === 'undefined') return; // the page went away while waiting (a test's page torn down)
    const card = document.querySelector('[data-card="hooks"]');
    if (card) { card.scrollIntoView({ block: 'start' }); return; }
    if (++tries < 20) setTimeout(look, 100);
  };
  setTimeout(look, 50);
}

/**
 * Title-bar alert while CodeWorks can't hear Claude: its hooks are missing from Claude Code's settings, a key doesn't
 * match CodeWorks' own, or calls were refused for a wrong key in the last 10 minutes (server/src/services/hearing.ts).
 * Point at it for every problem; click it for Settings › Claude Code hooks.
 */
export default function HearingAlert() {
  const h = useApp((a) => a.hearing);
  const sessions = useApp((a) => a.sessions);
  const text = alertText(h);
  if (!h || !text) return null;
  const name = (id: string) => { const s = sessions.find((x) => x.id === id); return s ? (s.name || s.project || id.slice(0, 8)) : id.slice(0, 8); };
  return (
    <Button size="small" className="cw-flash-red" data-testid="hearing-alert" title={alertDetail(h, name)} onClick={openHooksSettings}
      style={{ color: '#fff', border: 'none', fontWeight: 700, flexShrink: 0, justifyContent: 'flex-start', maxWidth: 520, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{text}</span>
    </Button>
  );
}
