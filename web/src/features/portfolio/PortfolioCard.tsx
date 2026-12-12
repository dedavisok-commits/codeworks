import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Checkbox, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { confirmOutsideRunning, lastUsedSession, openOrContinue } from '../../win/parts/actions';
import { SORT_LABELS, agoText, isPortfolio, openText, sortRows, tokensText } from './text';
import type { Portfolio, SortKey } from './types';

const useStyles = makeStyles({
  root: { padding: '8px 10px', display: 'grid', gap: '6px', minWidth: 0 },
  toggle: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent', color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' } },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  wrap: { overflowX: 'auto' },
  table: { borderCollapse: 'collapse', width: '100%', fontSize: tokens.fontSizeBase200 },
  th: { textAlign: 'left', padding: '2px 8px 2px 0', whiteSpace: 'nowrap' },
  td: { padding: '3px 8px 3px 0', verticalAlign: 'top', borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
  sortBtn: { border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', fontWeight: 600, cursor: 'pointer', padding: 0, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' } },
  hidden: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' },
  quiet: { color: tokens.colorPaletteMarigoldForeground2, fontWeight: 600 },
});

const KEYS: SortKey[] = ['name', 'phase', 'open', 'commit', 'activity', 'tokens'];

/**
 * The Portfolio board (slot home.card): every project in one table, from the projects' own files and git, sortable by any column, with
 * a "gone quiet" flag and a Continue last button per row. Read only while open. Columns say what they read: "Last commit" is a commit's
 * time, "Tokens this week" are new tokens (not a share of the plan's limit, not money).
 */
export function PortfolioCard() {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const id = useId();
  const [data, setData] = useState<Portfolio | null>(null);
  const [error, setError] = useState('');
  const [key, setKey] = useState<SortKey>('activity');
  const [desc, setDesc] = useState(true);
  const [quietOnly, setQuietOnly] = useState(false);
  const [said, setSaid] = useState('');
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    api<Portfolio>('/api/portfolio').then((r) => { if (n !== seq.current) return; if (isPortfolio(r)) { setData(r); setError(''); } else setError('CodeWorks answered with something this screen does not understand.'); })
      .catch((e: unknown) => { if (n === seq.current) setError(e instanceof Error ? e.message : String(e)); });
  }, []);
  useEffect(() => {
    if (!open) return;
    load();
    const h = setInterval(load, 60_000);
    return () => { clearInterval(h); seq.current++; };
  }, [open, load]);
  const sort = (k: SortKey) => { if (k === key) setDesc(!desc); else { setKey(k); setDesc(k !== 'name' && k !== 'phase'); } };
  const cont = async (name: string) => {
    setSaid('');
    try {
      const last = await lastUsedSession(name);
      if (!last) { setSaid(`${name} has no earlier session to continue.`); return; }
      await openOrContinue(last, { confirmOutside: confirmOutsideRunning });
    } catch (e) { setSaid(`Couldn't continue ${name}: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const rows = data ? sortRows(data.rows.filter((r) => !quietOnly || r.quiet), key, desc) : [];
  const now = data?.at ?? Date.now();
  return (
    <div className={s.root} data-testid="portfolio" role="region" aria-label="Portfolio board">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Portfolio board</Text>
        <Text size={200} className={s.muted}>every project at a glance, read from its own files</Text>
      </button>
      {open && (
        <div id={id} style={{ display: 'grid', gap: 6 }}>
          {error && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{error}</Text>}
          {!data && !error && <Text size={200}>Reading...</Text>}
          {data && <>
            <Checkbox label={`Gone quiet only (nothing for more than ${data.quietDays} days)`} checked={quietOnly} onChange={(_, d) => setQuietOnly(!!d.checked)} />
            {rows.length === 0 && <Text size={200} data-testid="portfolio-empty">{quietOnly ? 'No project has gone quiet.' : 'No projects to show.'}</Text>}
            {rows.length > 0 && (
              <div className={s.wrap}>
                <table className={s.table} aria-label="Projects">
                  <thead><tr>
                    {KEYS.map((k) => (
                      <th key={k} scope="col" className={s.th} aria-sort={k === key ? (desc ? 'descending' : 'ascending') : 'none'}>
                        <button type="button" className={s.sortBtn} onClick={() => sort(k)} data-testid={`sort-${k}`}>{SORT_LABELS[k]}{k === key ? (desc ? ' ▼' : ' ▲') : ''}</button>
                      </th>
                    ))}
                    <th scope="col" className={s.th}>Quiet</th>
                    <th scope="col" className={s.th}><span className={s.hidden}>Actions</span></th>
                  </tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.path} data-testid="portfolio-row">
                        <td className={s.td} title={r.path}><b>{r.name}</b>{r.sessions > 0 ? <span className={s.muted}> · {r.sessions} running</span> : null}</td>
                        <td className={s.td}>{r.phase ?? <span className={s.muted}>no phase</span>}</td>
                        <td className={s.td}>{openText(r)}</td>
                        <td className={s.td}>{agoText(r.lastCommit, now)}</td>
                        <td className={s.td}>{agoText(r.lastActivity, now)}</td>
                        <td className={s.td}>{tokensText(r.weekTokens)}</td>
                        <td className={s.td}>{r.quiet ? <span className={s.quiet} data-testid="quiet-flag">gone quiet</span> : ''}</td>
                        <td className={s.td}><Button size="small" appearance="subtle" aria-label={`Continue last session in ${r.name}`} onClick={() => void cont(r.name)}>Continue last</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {said && <Text size={200} role="status" data-testid="portfolio-said">{said}</Text>}
            <Text size={100} className={s.muted}>{data.note}{data.leftOut > 0 ? ` ${data.leftOut} project${data.leftOut === 1 ? ' is' : 's are'} left out.` : ''}</Text>
          </>}
        </div>
      )}
    </div>
  );
}
