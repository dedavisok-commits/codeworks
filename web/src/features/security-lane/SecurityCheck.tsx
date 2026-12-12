import { useCallback, useEffect, useState } from 'react';
import { Button, Text, Tooltip, tokens } from '@fluentui/react-components';
import { ShieldCheckmark20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openHelp } from '../../help/open';
import { ago } from '../../win/parts/actions';
import type { SlotProps } from '../types';
import WeeklyPass from './WeeklyPass';
import { cleanStatus, statusLines, type LaneStatus } from './text';

/**
 * Security lane's part of the Error inbox's button row: the Security check button and what is and isn't running for the
 * project. The button lines /security-review up in this session's Up next (it costs usage only when pressed); findings come
 * back as rows under the Security filter. Server: server/src/features/security-lane/.
 */
export default function SecurityCheck({ session, project }: SlotProps['errors.button']) {
  const version = useApp((a) => a.errorsVersion);
  const [status, setStatus] = useState<LaneStatus | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!project) { setStatus(null); return; }
    try { setStatus(cleanStatus(await api<unknown>(`/api/security-lane/status?project=${encodeURIComponent(project)}`))); } catch { setStatus(null); }
  }, [project]);
  useEffect(() => { void load(); }, [load, version]);

  const running = !!session.tmux && session.status !== 'done';
  const why = !project ? "This session isn't in a project, so there is no project to check."
    : !running ? 'This session is not running in CodeWorks, so it can\'t be asked to run the check.' : '';
  const press = async () => {
    if (!project) return;
    setBusy(true); setNote(null);
    try {
      const r = await api<{ already: boolean; failed?: boolean }>('/api/security-lane/check', { body: { project, sessionId: session.id } });
      if (r.failed) setNote({ ok: false, text: "The security check already in this session's Up next did not send, and it holds Up next until it does. Open Up next and press Try again on it." });
      else setNote({ ok: true, text: r.already ? "A security check is already lined up in this session's Up next." : "Lined up in this session's Up next. Claude runs /security-review when it is free and records what it finds here, under Security." });
    } catch (e) { setNote({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };
  const lines = statusLines(status, ago);
  return (
    <span data-testid="security-lane" style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <Tooltip content={why || "Asks this session to run /security-review on the branch's changes and record what it finds. Uses your Claude allowance only when pressed."} relationship="description">
        <Button size="small" icon={<ShieldCheckmark20Regular />} disabled={!!why || busy} onClick={() => void press()} data-testid="security-check" aria-label="Security check">Security check</Button>
      </Tooltip>
      <Button size="small" appearance="subtle" onClick={() => openHelp('security-lane')} aria-label="What the security check does not catch">What it doesn&apos;t catch</Button>
      <WeeklyPass project={project} />
      {lines.length > 0 && <Text size={100} style={{ color: tokens.colorNeutralForeground3 }} data-testid="security-status">{lines.join(' ')}</Text>}
      {note && <Text size={200} role="status" style={{ color: note.ok ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>{note.text}</Text>}
    </span>
  );
}
