import { useEffect, useMemo } from 'react';
import AlertButton from '../../components/AlertButton';
import { clearAlert, raiseAlert } from '../../lib/alerts';
import { useApp } from '../../store/app';
import { stuckRows } from '../../win/parts/stuck';
import { lineFor } from './text';
import { useClaudeStatus } from './useClaudeStatus';

const KEY = 'claude-status:retrying';

/**
 * Top bar (slot topbar.item): while a session sits on an "API error, retrying" line (the "may be stuck" sign of that name),
 * one button with what Anthropic's status page says, next to the stuck alert. Draws nothing otherwise, and asks the server
 * only while such a sign shows. It only tells.
 */
export default function StatusAlert() {
  const stuck = useApp((a) => a.stuck);
  const sessions = useApp((a) => a.sessions);
  const showHidden = useApp((a) => a.showHidden); // stuckRows leaves out hidden sessions until "Show them" is on
  // The sessions the stuck alert itself shows (working, not hidden, not a test session, box up): both ask about the same one.
  const row = useMemo(() => stuckRows(stuck, sessions).find((r) => r.signs.some((s) => s.kind === 'retrying')), [stuck, sessions, showHidden]);
  const retrying = !!row;
  const line = lineFor(useClaudeStatus(retrying, row?.session.id ?? ''));
  useEffect(() => {
    if (!retrying || !line) { clearAlert(KEY); return; }
    raiseAlert({ key: KEY, source: 'claude-status', text: line.short, detail: line.full, level: 'warn', dismissible: true });
    return () => clearAlert(KEY);
  }, [retrying, line?.short, line?.full]);
  return <AlertButton source="claude-status" />;
}
