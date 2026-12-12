import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { RowView } from './RowView';
import { isReport, versionText } from './text';
import type { WhereReport } from './types';

const useStyles = makeStyles({
  root: { marginTop: '8px', paddingTop: '8px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, display: 'grid', gap: '6px' },
  toggle: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent', color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' } },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
});

/**
 * "Where it went", a collapsed section of the Tools & connectors window (slot tools.section): what is using room in this
 * session, ranked, each row with its fix. Read only while open (a closed section costs nothing). Advisory and approximate.
 */
export function WhereItWent({ session }: SlotProps['tools.section']) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const [state, setState] = useState<{ id: string; report: WhereReport | null; error: string }>({ id: session.id, report: null, error: '' });
  const seq = useRef(0);
  const report = state.id === session.id ? state.report : null;
  const error = state.id === session.id ? state.error : '';
  const load = useCallback(() => {
    const n = ++seq.current;
    api<WhereReport>(`/api/usage-where?session=${encodeURIComponent(session.id)}`).then((r) => {
      if (n !== seq.current) return;
      if (isReport(r)) setState({ id: session.id, report: r, error: '' });
      else setState((x) => ({ id: session.id, report: x.id === session.id ? x.report : null, error: 'CodeWorks answered with something this screen does not understand.' }));
    }).catch((e: unknown) => { if (n === seq.current) setState((x) => ({ id: session.id, report: x.id === session.id ? x.report : null, error: e instanceof Error ? e.message : String(e) })); });
  }, [session.id]);
  useEffect(() => {
    if (!open) return;
    load();
    const h = setInterval(load, 60_000);
    return () => { clearInterval(h); seq.current++; };
  }, [open, load]);
  return (
    <div className={s.root} data-testid="usage-where" role="region" aria-label="Where the usage went">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Where it went</Text>
        <Text size={200} className={s.muted}>what is using room in this session, with a fix for each</Text>
      </button>
      {open && (
        <div id={bodyId} style={{ display: 'grid', gap: 4 }}>
          {error && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{error}{report ? ' The list below is from the last time it was read.' : ''}</Text>}
          {!report && !error && <Text size={200}>Reading...</Text>}
          {report && <>
            {report.rows.length === 0 && <Text size={200}>Nothing stands out in this session.</Text>}
            <div role="list" aria-label="Rows, biggest first">{report.rows.map((r) => <RowView key={r.id} row={r} />)}</div>
            {report.limits.map((l) => <Text key={l} size={100} className={s.muted}>{l}</Text>)}
            <Text size={100} className={s.muted}>{versionText(report.version)} Nothing here runs by itself.</Text>
            <div><Button size="small" appearance="subtle" onClick={load}>Read again</Button></div>
          </>}
        </div>
      )}
    </div>
  );
}
