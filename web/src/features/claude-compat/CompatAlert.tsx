import { useEffect, useState } from 'react';
import AlertButton from '../../components/AlertButton';
import { api } from '../../lib/api';
import { clearAlert, raiseAlert } from '../../lib/alerts';
import { isCompat, warningsFor, type Compat } from './text';

const SOURCE = 'claude-compat';
const EVERY_MS = 10 * 60_000;

/**
 * Top bar (slot topbar.item): a warning button while the Claude Code on this server is newer than the one this CodeWorks
 * was tested with, or the tested date has passed. Asked when the page loads and every 10 minutes; draws nothing otherwise.
 * It only tells.
 */
export default function CompatAlert() {
  const [compat, setCompat] = useState<Compat | null>(null);
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try { const c = await api<unknown>('/api/claude-compat'); if (!gone) setCompat(isCompat(c) ? c : null); } catch { if (!gone) setCompat(null); }
      if (!gone) timer = setTimeout(() => void look(), EVERY_MS);
    };
    void look();
    return () => { gone = true; clearTimeout(timer); };
  }, []);
  // Re-raised only when the warnings themselves change, not at every look (a new answer object each time): a Dismiss would
  // otherwise be undone ten minutes later.
  const warns = warningsFor(compat);
  const sig = JSON.stringify(warns);
  useEffect(() => {
    const list = JSON.parse(sig) as ReturnType<typeof warningsFor>;
    for (const w of list) raiseAlert({ key: w.key, source: SOURCE, text: w.text, detail: w.detail, level: 'warn', dismissible: true });
    return () => { for (const w of list) clearAlert(w.key); };
  }, [sig]);
  return <AlertButton source={SOURCE} />;
}
