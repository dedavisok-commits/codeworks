import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, MessageBar, MessageBarBody, Switch, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { isState, type PrState } from './types';
import { refreshStates } from './usePrs';

const POLL_MS = 20_000;

/**
 * The pull request line at the top of the Changes window (slot changes.banner): a switch for this project, the line
 * ("PR #12 · 1 check failing · review needed"), Refresh, the two fix buttons (they line up a job in Up next, they never type over
 * anyone) and Open pull request, which shows the exact commands before anything is lined up.
 */
export default function PrBanner({ cwd, session }: SlotProps['changes.banner']) {
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<PrState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  /** The plan shown, with the project, branch and repository it was made for (Line it up sends those, so the server can refuse a stale one). */
  const [plan, setPlan] = useState<{ project: string; branch?: string; repo?: string; commands: string[] } | null>(null);
  // Another project picked in the Changes window (the banner stays mounted): nothing of the old project's stays on screen.
  const [shownFor, setShownFor] = useState(cwd);
  if (shownFor !== cwd) { setShownFor(cwd); setPlan(null); setNote(''); setError(''); setState(null); setEnabled(false); }
  // The newest read wins: an answer for a project no longer shown, or older than a later read, is dropped.
  const seq = useRef(0);
  const cwdNow = useRef(cwd);
  useEffect(() => { cwdNow.current = cwd; }, [cwd]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await api<{ enabled?: boolean; state?: unknown }>(`/api/pull-requests?project=${encodeURIComponent(cwd)}`);
      if (mine !== seq.current || cwdNow.current !== cwd) return;
      setEnabled(r?.enabled === true);
      setState(isState(r?.state) ? r.state : null);
    } catch { /* stays as it was */ }
  }, [cwd]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => { void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [enabled, load]);

  const run = async (f: () => Promise<void>) => {
    setBusy(true); setError(''); setNote('');
    try { await f(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const watch = (on: boolean) => run(async () => { await api('/api/pull-requests/watch', { body: { project: cwd, on } }); await load(); void refreshStates(); });
  const refresh = () => run(async () => { const r = await api<{ state?: unknown }>('/api/pull-requests/refresh', { body: { project: cwd } }); if (isState(r?.state)) setState(r.state); void refreshStates(); });
  const fix = (what: 'checks' | 'comments') => run(async () => {
    await api('/api/pull-requests/fix', { body: { project: cwd, session: session?.id, what } });
    setNote(what === 'checks' ? 'Lined up in the session\'s Up next list: fix the failing checks.' : 'Lined up in the session\'s Up next list: go through the review comments.');
  });
  const showPlan = () => run(async () => {
    const asked = cwd;
    const r = await api<{ branch?: unknown; repo?: unknown; commands?: unknown }>(`/api/pull-requests/open-plan?project=${encodeURIComponent(asked)}`);
    if (cwdNow.current !== asked) return;
    setPlan(Array.isArray(r?.commands) ? { project: asked, ...(typeof r.branch === 'string' ? { branch: r.branch } : {}), ...(typeof r.repo === 'string' ? { repo: r.repo } : {}), commands: r.commands.filter((c): c is string => typeof c === 'string') } : null);
  });
  const open = () => run(async () => {
    if (!plan || plan.project !== cwd) { setPlan(null); return; }
    await api('/api/pull-requests/open', { body: { project: cwd, session: session?.id, ...(plan.branch ? { branch: plan.branch } : {}), ...(plan.repo ? { repo: plan.repo } : {}) } });
    setPlan(null); setNote('Lined up in the session\'s Up next list: open the pull request with those two commands.');
  });

  const ok = state?.status === 'ok' && !!state.pr;
  const live = ok && state!.pr!.state === 'OPEN';
  return (
    <div style={{ display: 'grid', gap: 6, padding: '6px 10px' }} data-testid="pr-banner">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Switch checked={enabled} disabled={busy} onChange={(_, d) => void watch(d.checked)} label="Watch this project's pull request"
          aria-label="Watch this project's pull request" title="Reads the branch's pull request and checks with GitHub's gh program (no tokens). Opt-in per project." />
        {enabled && state && <Text size={200} data-testid="pr-line" style={{ fontWeight: ok ? 600 : 400 }}>{state.line}{ok && state.pr!.url ? <> · <a href={state.pr!.url} target="_blank" rel="noopener noreferrer">open on GitHub</a></> : null}</Text>}
        {enabled && <Button size="small" appearance="subtle" disabled={busy} onClick={() => void refresh()}>Refresh</Button>}
      </div>
      {enabled && live && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button size="small" disabled={busy || !session?.id || !state!.counts.failing} onClick={() => void fix('checks')} title="Lines a job up in the session's Up next list">Fix failing checks</Button>
          <Button size="small" disabled={busy || !session?.id} onClick={() => void fix('comments')} title="Only comments from the repository's owner, members and collaborators are handed over, fenced as data">Fix review comments</Button>
        </div>
      )}
      {enabled && state?.status === 'no-pr' && !plan && <div><Button size="small" disabled={busy || !session?.id} onClick={() => void showPlan()}>Open pull request</Button></div>}
      {plan && (
        <div style={{ display: 'grid', gap: 6 }} data-testid="pr-plan">
          <Text size={200}>These two commands will be lined up for the session to run, exactly as shown:</Text>
          <pre style={{ margin: 0, padding: 6, border: '1px solid var(--colorNeutralStroke2)', borderRadius: 4, whiteSpace: 'pre-wrap', fontSize: 12 }}>{plan.commands.join('\n')}</pre>
          <div style={{ display: 'flex', gap: 6 }}>
            <Button size="small" appearance="primary" disabled={busy} onClick={() => void open()}>Line it up</Button>
            <Button size="small" appearance="subtle" disabled={busy} onClick={() => setPlan(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {note && <MessageBar intent="success"><MessageBarBody>{note}</MessageBarBody></MessageBar>}
    </div>
  );
}
