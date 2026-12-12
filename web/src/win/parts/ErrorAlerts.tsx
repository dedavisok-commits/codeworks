import { useEffect, useRef, useState } from 'react';
import { Button } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { go } from '../nav';

interface CameBack { id: number; message: string; project: string }

/**
 * Title-bar alert while an error the owner marked fixed has come back, plus one browser notification when it happens
 * (with notifications on in Settings). Clicking opens the Error inbox in the current worksheet.
 */
export default function ErrorAlerts() {
  const version = useApp((a) => a.errorsVersion);
  const notify = useApp((a) => a.settings?.notifications);
  const ready = useApp((a) => a.connected && a.settings !== null && a.health !== null);
  const [back, setBack] = useState<CameBack[]>([]);
  const seen = useRef<Set<number> | null>(null);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    api<{ cameBack: CameBack[] }>('/api/errors/summary').then((r) => {
      if (!alive) return;
      setBack(r.cameBack);
      const prev = seen.current;
      seen.current = new Set(r.cameBack.map((x) => x.id));
      if (!prev || !notify || typeof Notification === 'undefined' || Notification.permission !== 'granted') return; // first load: no burst
      for (const x of r.cameBack) {
        if (prev.has(x.id)) continue;
        try { new Notification('CodeWorks: an error came back', { body: `${x.project}: ${x.message.slice(0, 160)}`, tag: `cw-error-${x.id}` }); } catch { /* not allowed */ }
      }
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [version, ready, notify]);

  if (!back.length) return null;
  const open = () => { go({ page: 'sessions' }); void import('../pages/Workbook').then((m) => m.ensureWindow('errors')); };
  return (
    <Button size="small" className="cw-flash-red" data-testid="error-alert" style={{ color: '#fff', border: 'none', fontWeight: 700, flexShrink: 0, justifyContent: 'flex-start', maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      title={back.map((x) => `${x.project}: ${x.message}`).join('\n')} onClick={open}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{back.length === 1 ? `Error came back: ${back[0].message.slice(0, 60)}` : `${back.length} errors came back`}</span>
    </Button>
  );
}
