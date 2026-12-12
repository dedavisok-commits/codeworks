import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { SessionHearing } from '../../lib/types';
import { heardLine } from './hearing';

const EVERY_MS = 5000;

/**
 * Status & helpers' "Heard" row: when CodeWorks last heard this session's hooks and its bridge mod ("hooks heard 4 s
 * ago · bridge 12 s ago"), and, in red, a session where one keeps arriving while the other has been silent or refused
 * for 3 minutes (server/src/services/hearing.ts). Asks CodeWorks every 5 seconds while it shows. Sessions on another
 * box reach CodeWorks another way, so they have no row.
 */
export default function HeardLine({ sessionId, labelClass }: { sessionId: string; labelClass?: string }) {
  const [h, setH] = useState<SessionHearing | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    const look = () => {
      api<SessionHearing>(`/api/hearing/sessions/${encodeURIComponent(sessionId)}`)
        .then((r) => { if (alive && r && typeof r === 'object' && 'hookAt' in r) { setH(r); setNow(Date.now()); } })
        .catch(() => undefined);
    };
    look();
    const t = setInterval(look, EVERY_MS);
    return () => { alive = false; clearInterval(t); };
  }, [sessionId]);
  if (!h) return null;
  return (
    <>
      <span className={labelClass}>Heard</span>
      <span data-testid="heard-line">
        {heardLine(h, now)}
        {h.flag && <span data-testid="heard-flag" role="alert" style={{ display: 'block', color: '#dc2626', fontWeight: 600 }}>{h.flag.text}</span>}
      </span>
    </>
  );
}
