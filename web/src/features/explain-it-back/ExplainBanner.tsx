import { useEffect, useState } from 'react';
import { Button, MessageBar, MessageBarBody, Radio, RadioGroup, Select, Text } from '@fluentui/react-components';
import { QuestionCircle16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { openSheet } from '../../win/parts/actions';
import type { SlotProps } from '../types';

const COMMITS = [1, 3, 5, 10];

/**
 * Explain it back, in the Changes window (slot changes.banner): the "Explain my work" button. It opens a small panel to pick
 * what to be asked about (uncommitted changes, or the last few commits), says what it costs, and starts a session whose
 * worksheet opens on the Interview window. Typing is the way to answer; the Dictate button is there where it is installed.
 */
export default function ExplainBanner({ cwd }: SlotProps['changes.banner']) {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<'uncommitted' | 'commits'>('uncommitted');
  const [commits, setCommits] = useState(3);
  const [limits, setLimits] = useState<{ maxDiffKb: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || limits) return;
    void api<{ maxDiffKb: number }>('/api/explain-it-back/limits').then(setLimits).catch(() => undefined);
  }, [open, limits]);

  const start = async () => {
    setBusy(true); setError('');
    try {
      const r = await api<{ tmux: string; sessionId: string }>('/api/explain-it-back/start', { body: { project: cwd, range, ...(range === 'commits' ? { commits } : {}) } });
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd, interview: true });
      setOpen(false);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div style={{ display: 'grid', gap: 8, padding: '6px 10px' }} data-testid="explain-banner">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button size="small" icon={<QuestionCircle16Regular />} aria-expanded={open} onClick={() => setOpen((x) => !x)}
          title="Claude asks you questions about your own changes, so you find out what you can explain. Practice: no score.">Explain my work</Button>
        {!open && <Text size={200} style={{ opacity: 0.75 }}>Practice questions about your own changes. No score.</Text>}
      </div>
      {open && (
        <div style={{ display: 'grid', gap: 8 }}>
          <RadioGroup layout="horizontal" value={range} onChange={(_, d) => setRange(d.value === 'commits' ? 'commits' : 'uncommitted')} aria-label="What to be asked about">
            <Radio value="uncommitted" label="My uncommitted changes" />
            <Radio value="commits" label="My last commits" />
          </RadioGroup>
          {range === 'commits' && (
            <Select size="small" value={String(commits)} onChange={(_, d) => setCommits(Number(d.value))} aria-label="How many commits" style={{ maxWidth: 200 }}>
              {COMMITS.map((n) => <option key={n} value={n}>{n === 1 ? 'The last commit' : `The last ${n} commits`}</option>)}
            </Select>
          )}
          <Text size={200} data-testid="explain-cost">
            Claude reads {limits ? `up to ${limits.maxDiffKb} KB of` : ''} your changes (the biggest files first) and asks 5 to 8 questions, one at a time. That comes out of your own Claude usage. It is practice: no score, no pass or fail, and nothing is sent anywhere.
          </Text>
          {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="small" appearance="primary" disabled={busy} onClick={() => void start()}>{busy ? 'Starting…' : 'Start the questions'}</Button>
            <Button size="small" appearance="subtle" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}
