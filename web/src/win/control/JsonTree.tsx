import { useMemo, type ReactNode } from 'react';
import { makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown12Regular, ChevronRight12Regular, LockClosed12Regular } from '@fluentui/react-icons';
import { TEXT } from './palette';
import { childPath, prettyPath, searchJson, shownValue } from './lib';
import { MONO } from './ui';

const useStyles = makeStyles({
  tree: { fontFamily: MONO, fontSize: '12.5px', lineHeight: '1.6', overflow: 'auto', minWidth: 0 },
  row: { display: 'flex', alignItems: 'baseline', gap: '4px', borderRadius: '4px', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  toggle: {
    background: 'none', border: 'none', margin: 0, fontFamily: 'inherit', textAlign: 'left', padding: 0, fontSize: 'inherit', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', color: tokens.colorNeutralForeground1, borderRadius: '4px', whiteSpace: 'nowrap',
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  hit: { background: tokens.colorPaletteYellowBackground2, color: tokens.colorNeutralForeground1, borderRadius: '3px', padding: '0 2px' },
  secret: { color: TEXT.muted, display: 'inline-flex', alignItems: 'center', gap: '3px' },
  value: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', minWidth: 0 },
});

/**
 * A read-only JSON tree: objects and arrays open and close; `query` highlights matching keys and values and opens
 * the way to them. Secret values arrive as '••••' from the server; keys that look secret are masked here as well.
 */
export default function JsonTree({ value, query, open, onToggle }: { value: unknown; query: string; open: Set<string>; onToggle: (path: string) => void }) {
  const s = useStyles();
  const found = useMemo(() => searchJson(value, query), [value, query]);
  const f = query.trim().toLowerCase();
  const isOpen = (p: string) => open.has(p) || found.open.has(p);
  const has = (t: string) => !!f && t.toLowerCase().includes(f);

  const scalar = (k: string, v: unknown): ReactNode => {
    const sv = shownValue(k, v);
    if (sv.masked) return <span className={s.secret} title="Secret: hidden"><LockClosed12Regular />{sv.text}</span>;
    if (has(sv.text)) return <span className={`${s.value} ${s.hit}`}>{sv.text}</span>;
    const color = typeof v === 'string' ? TEXT.string : typeof v === 'number' ? TEXT.number : typeof v === 'boolean' ? TEXT.bool : TEXT.muted;
    return <span className={s.value} style={{ color }}>{sv.text}</span>;
  };
  const keyText = (k: string, isIndex: boolean) => (has(k) && !isIndex
    ? <span className={s.hit}>{k}</span>
    : <span style={{ color: isIndex ? TEXT.muted : TEXT.key }}>{isIndex ? `[${k}]` : k}</span>);

  const node = (k: string, v: unknown, p: string, depth: number, isIndex: boolean): ReactNode => {
    if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>);
      const arr = Array.isArray(v);
      const o = isOpen(p);
      return (
        <div key={p} role="treeitem" aria-expanded={o}>
          <div className={s.row} style={{ paddingLeft: depth * 16 }} title={prettyPath(p)}>
            <button className={s.toggle} onClick={() => onToggle(p)} aria-label={`${o ? 'Close' : 'Open'} ${prettyPath(p)}`}>
              {o ? <ChevronDown12Regular /> : <ChevronRight12Regular />}{keyText(k, isIndex)}
            </button>
            <span style={{ color: TEXT.muted }}>{arr ? `[${entries.length}]` : `{${entries.length}}`}</span>
          </div>
          {o && <div role="group">{entries.map(([ck, cv]) => node(ck, cv, childPath(p, ck), depth + 1, arr))}</div>}
        </div>
      );
    }
    return (
      <div key={p} role="treeitem" className={s.row} style={{ paddingLeft: depth * 16 + 16 }} title={prettyPath(p)}>
        <span style={{ whiteSpace: 'nowrap' }}>{keyText(k, isIndex)}<span style={{ color: TEXT.muted }}>:</span></span>{scalar(k, v)}
      </div>
    );
  };

  const root = value !== null && typeof value === 'object'
    ? Object.entries(value as Record<string, unknown>).map(([k, v]) => node(k, v, childPath('', k), 0, Array.isArray(value)))
    : <div className={s.row}>{scalar('', value)}</div>;
  return <div className={s.tree} role="tree" data-testid="json-tree" data-hits={found.hits.size}>{root}</div>;
}
