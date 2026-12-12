import { useEffect, useState } from 'react';
import AlertButton from '../../components/AlertButton';
import { api } from '../../lib/api';
import { clearAlert, raiseAlert } from '../../lib/alerts';
import type { Status } from './BackupsCard';

const LATE = 'backups:late';
const DRILL = 'backups:drill';
/** How often the top bar asks (a backup's lateness changes in hours, not seconds). */
const EVERY_MS = 10 * 60_000;

/**
 * Top bar (slot topbar.item): a button only when a backup is late or the last Restore drill failed. Draws nothing otherwise
 * (and nothing before Backups is set up). It only tells.
 */
export default function BackupAlert() {
  const [st, setSt] = useState<Status | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () => { void api<Status>('/api/backups').then((s) => { if (live) setSt(s); }).catch(() => { if (live) setSt(null); }); };
    ask();
    const t = setInterval(ask, EVERY_MS);
    return () => { live = false; clearInterval(t); };
  }, []);
  const late = !!st?.confirmed && !!st.late;
  const drillFailed = !!st?.confirmed && !!st.lastDrill && st.lastDrill.ok === false;
  useEffect(() => {
    if (late) raiseAlert({ key: LATE, source: 'backups', text: 'A backup is late', detail: `The last good backup was ${st?.lastGood ? new Date(st.lastGood.at).toLocaleString() : 'never'}. See Settings › Features › Backups.`, level: 'warn', dismissible: true });
    else clearAlert(LATE);
    if (drillFailed) raiseAlert({ key: DRILL, source: 'backups', text: 'The restore drill failed', detail: st?.lastDrill?.why ?? 'See Settings › Features › Backups.', level: 'error', dismissible: true });
    else clearAlert(DRILL);
    return () => { clearAlert(LATE); clearAlert(DRILL); };
  }, [late, drillFailed, st?.lastGood?.at, st?.lastDrill?.why]);
  return <AlertButton source="backups" />;
}
