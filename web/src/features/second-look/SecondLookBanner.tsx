import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, MessageBar, MessageBarBody, Radio, RadioGroup, Select, Text } from '@fluentui/react-components';
import { Eye16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import type { Finding, Review } from './types';

const COMMITS = [1, 3, 5, 10];
const POLL_MS = 4000;
/** The model the server says it will start the reviewer on (Opus at home, a clean server's default for new sessions), as a name. */
const modelName = (m?: string): string => {
  const w = typeof m === 'string' ? m.replace(/[^A-Za-z0-9.\-[\] ]/g, '').slice(0, 40) : '';
  return w ? w[0].toUpperCase() + w.slice(1) : 'on the model the server picks';
};
const SEVERITY: Record<Finding['severity'], 'danger' | 'warning' | 'informative'> = { high: 'danger', medium: 'warning', low: 'informative' };

/**
 * Second look, in the Changes window (slot changes.banner): the button, a panel that says what will be sent and what it costs
 * before anything starts, and the latest reviews with their findings. Send to the session lines the finding up in the session's
 * Up next list; Dismiss hides it. A review never edits anything.
 */
export default function SecondLookBanner({ cwd, session }: SlotProps['changes.banner']) {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<'uncommitted' | 'commits'>('uncommitted');
  const [commits, setCommits] = useState(3);
  const [limits, setLimits] = useState<{ maxDiffKb: number; model?: string } | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  /** The findings a Send or Dismiss is in flight for ("<review>:<n>"): their buttons wait, so a double click sends once. */
  const [acting, setActing] = useState<ReadonlySet<string>>(new Set());
  const actingRef = useRef(new Set<string>());
  /** The project shown now: an answer for another one (the window switched project meanwhile) is dropped. */
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  const load = useCallback(async () => {
    try {
      const r = await api<{ reviews?: Review[] }>(`/api/second-look/reviews?project=${encodeURIComponent(cwd)}`);
      if (cwdRef.current !== cwd) return;
      setReviews(Array.isArray(r?.reviews) ? r.reviews : []);
    } catch { /* the list stays as it was */ }
  }, [cwd]);

  // A new project starts with nothing of the old one's: its reviews, error and note go before its own list is asked for.
  useEffect(() => { setReviews([]); setError(''); setNote(''); void load(); }, [load]);
  const waiting = reviews.some((r) => r.status === 'waiting' && !r.endedWithoutReport);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => { void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [waiting, load]);
  useEffect(() => {
    if (!open || limits) return;
    void api<{ maxDiffKb: number; model?: string }>('/api/second-look/limits').then((l) => setLimits(l ?? null)).catch(() => undefined);
  }, [open, limits]);

  const start = async () => {
    setBusy(true); setError(''); setNote('');
    try {
      await api('/api/second-look/start', { body: { project: cwd, session: session?.id, range, ...(range === 'commits' ? { commits } : {}) } });
      setOpen(false);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const dismissReview = async (r: Review) => {
    setError(''); setNote('');
    try { await api('/api/second-look/dismiss-review', { body: { project: cwd, id: r.id } }); setReviews((list) => list.filter((x) => x.id !== r.id)); } catch (e) { setError((e as Error).message); }
  };

  const act = async (verb: 'send' | 'dismiss', r: Review, n: number) => {
    const key = `${r.id}:${n}`;
    if (actingRef.current.has(key)) return;
    actingRef.current.add(key); setActing(new Set(actingRef.current));
    setError(''); setNote('');
    try {
      const res = await api<{ review?: Review }>(`/api/second-look/${verb}`, { body: { project: cwd, id: r.id, ...(verb === 'send' ? { numbers: [n] } : { number: n }) } });
      if (res?.review) setReviews((list) => list.map((x) => (x.id === r.id ? res.review! : x)));
      if (verb === 'send') setNote('Lined up in the session\'s Up next list.');
    } catch (e) { setError((e as Error).message); } finally { actingRef.current.delete(key); setActing(new Set(actingRef.current)); }
  };

  const shown = reviews.slice(0, 3);
  return (
    <div style={{ display: 'grid', gap: 8, padding: '6px 10px' }} data-testid="second-look-banner">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button size="small" icon={<Eye16Regular />} aria-expanded={open} onClick={() => setOpen((x) => !x)}
          title="A fresh helper that has not seen how the work was done reads your changes and reports what it finds. It never edits.">Second look</Button>
        {!open && !shown.length && <Text size={200} style={{ opacity: 0.75 }}>A fresh pair of eyes on your changes. It only reports.</Text>}
        {waiting && <Text size={200} role="status">Reviewing…</Text>}
      </div>
      {open && (
        <div style={{ display: 'grid', gap: 8 }}>
          <RadioGroup layout="horizontal" value={range} onChange={(_, d) => setRange(d.value === 'commits' ? 'commits' : 'uncommitted')} aria-label="What to look at">
            <Radio value="uncommitted" label="My uncommitted changes" />
            <Radio value="commits" label="My last commits" />
          </RadioGroup>
          {range === 'commits' && (
            <Select size="small" value={String(commits)} onChange={(_, d) => setCommits(Number(d.value))} aria-label="How many commits" style={{ maxWidth: 200 }}>
              {COMMITS.map((n) => <option key={n} value={n}>{n === 1 ? 'The last commit' : `The last ${n} commits`}</option>)}
            </Select>
          )}
          <Text size={200} data-testid="second-look-cost">
            This starts a whole extra Claude session ({modelName(limits?.model)}, in plan mode, with no way to edit or run anything: it can only read). It is sent a copy of {range === 'commits' ? 'those commits' : 'your uncommitted changes'}
            {limits ? ` (up to ${limits.maxDiffKb} KB, the biggest files first, lines that look secret masked)` : ''} and your project's Requirements file, and it reads the project files they name.
            The model reads your code, as in any session. That comes out of your own Claude usage. It starts only when you press Start.
          </Text>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="small" appearance="primary" disabled={busy} onClick={() => void start()}>{busy ? 'Starting…' : 'Start the second look'}</Button>
            <Button size="small" appearance="subtle" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {note && <MessageBar intent="success"><MessageBarBody>{note}</MessageBarBody></MessageBar>}
      {shown.map((r) => (
        <section key={r.id} aria-label={`Second look ${r.id}`} style={{ display: 'grid', gap: 6, border: '1px solid var(--colorNeutralStroke2)', borderRadius: 4, padding: 8 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Text size={200} weight="semibold">{r.status === 'waiting' && !r.endedWithoutReport ? 'Second look in progress' : 'Second look'} · {r.covers}</Text>
            <Button size="small" appearance="subtle" onClick={() => void dismissReview(r)} aria-label={`Dismiss the review of ${r.covers}`}>Dismiss review</Button>
          </div>
          {r.endedWithoutReport && <Text size={200}>The helper ended without a report, so there are no findings. Start another second look, or dismiss this one.</Text>}
          {r.status === 'reported' && r.summary && <Text size={200}>{r.summary}</Text>}
          {r.status === 'reported' && !r.findings.length && <Text size={200}>Found nothing. That doesn&apos;t mean it&apos;s safe.</Text>}
          {r.capped && <Text size={200}>More findings were reported than are kept; these are the first {r.findings.length}.</Text>}
          {r.findings.map((f, i) => (
            <div key={i} style={{ display: 'grid', gap: 2, opacity: f.state === 'dismissed' ? 0.5 : 1 }} data-testid="second-look-finding">
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <Badge appearance="filled" color={SEVERITY[f.severity]}>{f.severity}</Badge>
                <Text size={200} weight="semibold">{f.file}{f.line ? `:${f.line}` : ''}</Text>
                <Text size={200}>{f.summary}</Text>
                {f.state !== 'open' && <Badge appearance="outline">{f.state === 'sent' ? 'sent to the session' : 'dismissed'}</Badge>}
              </div>
              {f.scenario && <Text size={200} style={{ opacity: 0.8 }}>{f.scenario}</Text>}
              {f.state === 'open' && (
                <div style={{ display: 'flex', gap: 6 }}>
                  {r.canSend && <Button size="small" disabled={acting.has(`${r.id}:${i + 1}`)} onClick={() => void act('send', r, i + 1)} aria-label={`Send finding ${i + 1} to the session`}>Send to the session</Button>}
                  <Button size="small" appearance="subtle" disabled={acting.has(`${r.id}:${i + 1}`)} onClick={() => void act('dismiss', r, i + 1)} aria-label={`Dismiss finding ${i + 1}`}>Dismiss</Button>
                </div>
              )}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
