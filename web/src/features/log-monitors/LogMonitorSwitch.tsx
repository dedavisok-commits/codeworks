import { useCallback, useEffect, useState } from 'react';
import { Switch, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import type { SlotProps } from '../types';

/**
 * Log monitors' part of the Error inbox's button row (server: server/src/features/log-monitors/): one switch for the
 * project, off until the owner turns it on. While it is on, Claude hears of new PHP and Apache errors in this project with its
 * next tool result (a note with counts and ids, never log text). The switch is kept in CodeWorks' database; only the owner's own
 * browser can change it.
 */
export default function LogMonitorSwitch({ project }: SlotProps['errors.button']) {
  const [on, setOn] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!project) { setOn(null); return; }
    try { const r = await api<unknown>(`/api/log-monitors/status?project=${encodeURIComponent(project)}`); setOn((r as { on?: unknown })?.on === true); setNote(''); } catch (e) { setOn(null); setNote((e as Error).message || 'The switch could not be read.'); }
  }, [project]);
  useEffect(() => { setNote(''); setOn(null); void load(); }, [load]);

  const flip = async (next: boolean) => {
    if (!project) return;
    setBusy(true); setNote('');
    try {
      const r = await api<{ on?: unknown }>('/api/log-monitors/setting', { body: { project, on: next } });
      setOn(r?.on === true);
    } catch (e) { setNote((e as Error).message); }
    setBusy(false);
  };
  if (!project) return null;
  return (
    <span data-testid="log-monitors" style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <Switch label="Tell Claude about new errors" checked={on === true} disabled={on === null || busy} onChange={(_, d) => void flip(d.checked)} data-testid="log-monitors-switch" />
      <button type="button" className="btn sm ghost" onClick={() => openHelp('log-monitors')} aria-label="What the log monitors do and do not catch">How it works</button>
      {on === null && note && <button type="button" className="btn sm" onClick={() => void load()}>Try again</button>}
      {note && <Text size={200} role="status" style={{ color: tokens.colorPaletteRedForeground1 }}>{note}</Text>}
    </span>
  );
}
