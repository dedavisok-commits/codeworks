import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { labelFor } from '../../lib/sessionLabel';
import { NO_DATA, PERIODS, acceptText, baseName, isReport, keptText, shareText, tokensText } from './text';
import type { LedgerReport, Share } from './types';

const useStyles = makeStyles({
  root: { padding: '8px 10px', display: 'grid', gap: '6px', minWidth: 0 },
  toggle: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent', color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' } },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  row: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '2px 10px', fontSize: tokens.fontSizeBase200, alignItems: 'center' },
  bar: { height: '5px', borderRadius: '3px', background: tokens.colorNeutralForeground3, gridColumn: '1 / -1' },
  block: { display: 'grid', gap: '2px', minWidth: 0 },
});

function Shares({ title, rows, label }: { title: string; rows: Share[]; label?: (s: Share) => { text: string; tip?: string } }) {
  const s = useStyles();
  if (!rows.length) return null;
  return (
    <div className={s.block} role="group" aria-label={title}>
      <Text weight="semibold" size={200}>{title}</Text>
      {rows.slice(0, 10).map((r) => {
        const l = label?.(r) ?? { text: r.name };
        return (
          <div key={r.name} className={s.row} data-testid="ledger-row">
            <span title={l.tip} style={{ overflowWrap: 'anywhere' }}>{l.text}</span>
            <span>{shareText(r.share)} · {tokensText(r.tokens)}</span>
            <span className={s.bar} style={{ width: `${Math.min(100, Math.max(1, r.share))}%` }} aria-hidden="true" />
          </div>
        );
      })}
    </div>
  );
}

/**
 * The Usage ledger card on Home (slot home.card): new tokens by project, session and model as shares of the period's total,
 * the cache's share of what was read, skills started, and edits accepted and rejected, from Claude Code's own telemetry. Tokens and
 * shares, never money. Read only while open. "Delete the ledger" asks first, and only the person's own browser may do it.
 */
export function LedgerCard() {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const id = useId();
  const [days, setDays] = useState<number>(7);
  const [report, setReport] = useState<LedgerReport | null>(null);
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  const [said, setSaid] = useState('');
  const projects = useApp((a) => a.projects);
  const sessions = useApp((a) => a.sessions);
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    api<LedgerReport>(`/api/usage-ledger?days=${days}`).then((r) => { if (n !== seq.current) return; if (isReport(r)) { setReport(r); setError(''); } else setError('CodeWorks answered with something this screen does not understand.'); })
      .catch((e: unknown) => { if (n === seq.current) setError(e instanceof Error ? e.message : String(e)); });
  }, [days]);
  useEffect(() => {
    if (!open) return;
    load();
    const h = setInterval(load, 60_000);
    return () => { clearInterval(h); seq.current++; };
  }, [open, load]);
  const del = async () => {
    setSure(false);
    try { const r = await api<{ deleted: number }>('/api/usage-ledger', { method: 'DELETE' }); setSaid(`Deleted ${r.deleted} saved total${r.deleted === 1 ? '' : 's'}.`); load(); }
    catch (e) { setSaid(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div className={s.root} data-testid="usage-ledger" role="region" aria-label="Usage ledger">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Usage ledger</Text>
        <Text size={200} className={s.muted}>from Claude Code's own numbers, kept on this server only</Text>
      </button>
      {open && (
        <div id={id} style={{ display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }} role="group" aria-label="Period">
            {PERIODS.map((p) => <Button key={p} size="small" appearance={p === days ? 'primary' : 'secondary'} aria-pressed={p === days} onClick={() => setDays(p)}>Last {p} days</Button>)}
          </div>
          {error && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{error}</Text>}
          {!report && !error && <Text size={200}>Reading...</Text>}
          {report && report.newTokens === 0 && report.skills.length === 0 && report.edits.accept + report.edits.reject === 0 && <Text size={200} data-testid="ledger-empty">{NO_DATA}</Text>}
          {report && (report.newTokens > 0 || report.skills.length > 0 || report.edits.accept + report.edits.reject > 0) && <>
            <Text size={200} data-testid="ledger-total">
              {tokensText(report.newTokens)} of new tokens (input, cache writes and output) from {report.sessions} session{report.sessions === 1 ? '' : 's'}.
              {report.cacheHit !== null ? ` The cache supplied ${shareText(report.cacheHit)} of what was read.` : ''}
            </Text>
            <Shares title="By project" rows={report.byProject} label={(r) => ({ text: baseName(r.name), tip: r.name })} />
            <Shares title="By session" rows={report.bySession} label={(r) => {
              const x = r as Share & { sessionId: string; project: string };
              const v = sessions.find((q) => q.id === x.sessionId);
              return { text: v ? labelFor(v, projects) : `${baseName(x.project || 'a session')} (ended)`, tip: x.sessionId };
            }} />
            <Shares title="By model" rows={report.byModel} />
            {report.skills.length > 0 && (
              <div className={s.block} role="group" aria-label="Skills started">
                <Text weight="semibold" size={200}>Skills started</Text>
                {report.skills.slice(0, 10).map((k) => <Text key={`${k.plugin}/${k.name}`} size={200} data-testid="ledger-skill">{k.name}{k.plugin ? ` (${k.plugin})` : ''}: {k.count} time{k.count === 1 ? '' : 's'}</Text>)}
                <Text size={100} className={s.muted}>Claude Code shows a plugin from outside its own list as "third-party" and may call a skill "custom_skill": real names are not asked for, because that would also send the commands Claude runs.</Text>
              </div>
            )}
            {acceptText(report.edits) && <Text size={200} data-testid="ledger-edits">Edits: {acceptText(report.edits)}.</Text>}
          </>}
          <Text size={100} className={s.muted}>Shares are of the new tokens recorded in this period, not of your plan's limit. No prices are kept. No prompt text is asked for or stored. Days are UTC days. <span data-testid="ledger-kept">{keptText(report)}</span>{report?.refused ? ` ${report.refused} export${report.refused === 1 ? ' was' : 's were'} turned away without a good key since CodeWorks started (programs a session runs inherit its settings and send too).` : ''}</Text>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {!sure ? <Button size="small" appearance="subtle" onClick={() => { setSaid(''); setSure(true); }}>Delete the ledger</Button> : <>
              <Text size={200}>Delete every saved total? This can't be undone.</Text>
              <Button size="small" appearance="primary" onClick={() => void del()}>Yes, delete it</Button>
              <Button size="small" appearance="subtle" onClick={() => setSure(false)}>Keep it</Button>
            </>}
            {said && <Text size={200} role="status" data-testid="ledger-said">{said}</Text>}
          </div>
        </div>
      )}
    </div>
  );
}
