import { useCallback, useEffect, useState } from 'react';
import { Button, Text, Tooltip, tokens } from '@fluentui/react-components';
import { ScanText20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openHelp } from '../../help/open';
import { ago } from '../../win/parts/actions';
import type { SlotProps } from '../types';
import { cleanStatus, notReady, summaryLine, type CheckStatus } from './text';

/**
 * The Code check button in the Error inbox's button row (server: server/src/features/code-check/). It scans the
 * project with Opengrep and CodeWorks' own rules (no model, no tokens) and the findings arrive as rows under Security. The line
 * beside it says what the last scan came to; a scan that did not run says "nothing was checked", never a pass.
 */
/** How often the window asks while a scan is going, and the longest it keeps asking (the server's own limit is 3 minutes). */
export const POLL_MS = 2_000;
export const POLL_MAX_MS = 5 * 60_000;

export default function CodeCheck({ project }: SlotProps['errors.button']) {
  const version = useApp((a) => a.errorsVersion);
  const [status, setStatus] = useState<CheckStatus | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  /**
   * Set while our own press is going: the stamp of the result shown before the press (null when there was none). The scan's result
   * is stamped by the server's clock, so it is told apart by being a different result, never by comparing it with this browser's clock.
   */
  const [since, setSince] = useState<{ before: number | null } | null>(null);

  const load = useCallback(async () => {
    if (!project) { setStatus(null); return; }
    try { setStatus(cleanStatus(await api<unknown>(`/api/code-check/status?project=${encodeURIComponent(project)}`))); } catch { setStatus(null); }
  }, [project]);
  // A note belongs to the project it was made for.
  useEffect(() => { setNote(null); setSince(null); setStatus(null); }, [project]);
  useEffect(() => { void load(); }, [load, version]);

  // While a scan runs (started here or elsewhere) the window asks again every few seconds.
  const going = since !== null || !!status?.running;
  useEffect(() => {
    if (!going) return;
    const began = Date.now();
    const h = setInterval(() => {
      if (Date.now() - began > POLL_MAX_MS) { setSince(null); clearInterval(h); return; }
      void load();
    }, POLL_MS);
    return () => clearInterval(h);
  }, [going, load]);
  // Our own press is over when the status shows no scan going and a result other than the one shown before the press.
  useEffect(() => {
    if (since === null || !status || status.running) return;
    if (status.last && status.last.at !== since.before) {
      setNote({ ok: status.last.state === 'complete', text: summaryLine(status.last, ago) });
      setSince(null);
    }
  }, [status, since]);

  const why = !project ? "This session isn't in a project, so there is no project to check." : status?.busyWith ? `A scan of ${status.busyWith} is going; wait for it to finish.` : notReady(status);
  const press = async () => {
    if (!project) return;
    setNote(null);
    const before = status?.last?.at ?? null;
    try {
      await api('/api/code-check/run', { body: { project } });
      setSince({ before });
      await load();
    } catch (e) { setNote({ ok: false, text: (e as Error).message }); }
  };
  const line = note ? null : going ? 'Checking… this can take a few minutes.' : status?.last ? summaryLine(status.last, ago) : why;
  return (
    <span data-testid="code-check" style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <Tooltip content={why || 'Scans this project with Opengrep and CodeWorks\' own rules and files what matches under Security. Uses no Claude allowance.'} relationship="description">
        <Button size="small" icon={<ScanText20Regular />} disabled={!!why || going} onClick={() => void press()} data-testid="code-check-run" aria-label="Code check">{going ? 'Checking…' : 'Code check'}</Button>
      </Tooltip>
      <Button size="small" appearance="subtle" onClick={() => openHelp('code-check')} aria-label="What the code check does not catch">What it doesn&apos;t catch</Button>
      {line && <Text size={100} style={{ color: tokens.colorNeutralForeground3 }} data-testid="code-check-status">{line}</Text>}
      {note && <Text size={200} role="status" style={{ color: note.ok ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>{note.text}</Text>}
    </span>
  );
}
