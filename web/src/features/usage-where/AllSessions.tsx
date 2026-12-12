import { useEffect, useId, useRef, useState } from 'react';
import { Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { labelFor } from '../../lib/sessionLabel';
import { RowView } from './RowView';
import { isAll, tokensText, versionText } from './text';
import type { AllReport } from './types';

const useStyles = makeStyles({
  root: { padding: '8px 10px', display: 'grid', gap: '6px', minWidth: 0 },
  toggle: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent', color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' } },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
});

/** A Home card (slot home.card): every running session, biggest user of the last 24 hours first, each with its top rows. Read while open only. */
export function AllSessions() {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const id = useId();
  const [data, setData] = useState<AllReport | null>(null);
  const [error, setError] = useState('');
  const projects = useApp((a) => a.projects);
  const sessions = useApp((a) => a.sessions);
  const showHidden = useApp((a) => a.showHidden);
  const seq = useRef(0);
  useEffect(() => {
    if (!open) return;
    const load = () => {
      const n = ++seq.current;
      api<AllReport>(showHidden ? '/api/usage-where/all?hidden=1' : '/api/usage-where/all').then((r) => { if (n !== seq.current) return; if (isAll(r)) { setData(r); setError(''); } else setError('CodeWorks answered with something this screen does not understand.'); })
        .catch((e: unknown) => { if (n === seq.current) setError(e instanceof Error ? e.message : String(e)); });
    };
    load();
    const h = setInterval(load, 60_000);
    return () => { clearInterval(h); seq.current++; };
  }, [open, showHidden]);
  // The server leaves hidden sessions out (before its cut to 30) unless Show hidden asks; this filter only covers the moment
  // between Show hidden going off and the next answer.
  const rows = (data?.sessions ?? []).filter((r) => showHidden || !r.hidden);
  return (
    <div className={s.root} data-testid="usage-where-all" role="region" aria-label="Where the usage went, all sessions">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Where the usage went</Text>
        <Text size={200} className={s.muted}>every session, biggest first, last 24 hours</Text>
      </button>
      {open && (
        <div id={id} style={{ display: 'grid', gap: 6 }}>
          {error && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{error}</Text>}
          {!data && !error && <Text size={200}>Reading...</Text>}
          {data && rows.length === 0 && <Text size={200}>No session has used anything in the last 24 hours.</Text>}
          {rows.map((r) => {
            const v = sessions.find((x) => x.id === r.sessionId);
            return (
              <div key={r.sessionId} style={{ display: 'grid', gap: 2 }} data-testid="usage-session" role="group" aria-label={v ? labelFor(v, projects) : r.project}>
                <Text size={200} weight="semibold">{v ? labelFor(v, projects) : r.project || 'a session'}: {tokensText(r.tokens)} of new tokens</Text>
                <div role="list" aria-label="Its biggest rows">{r.top.map((t) => <RowView key={t.id} row={t} compact />)}</div>
              </div>
            );
          })}
          {data && (data.more ?? 0) > 0 && <Text size={200} className={s.muted}>{data.more} more session{data.more === 1 ? '' : 's'} used tokens too; only the biggest {data.sessions.length} are listed.</Text>}
          {data && <Text size={100} className={s.muted}>{versionText(data.version)} Open a session's Tools &amp; connectors window for the fixes.</Text>}
        </div>
      )}
    </div>
  );
}
