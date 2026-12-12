import { Component, createContext, useCallback, useContext, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Badge, Button, Spinner, Text, Tooltip, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { ArrowClockwise16Regular, Checkmark16Regular, Copy16Regular, PlugDisconnected20Regular, ErrorCircle20Regular } from '@fluentui/react-icons';
import { api, ApiError } from '../../lib/api';
import { DOT, TEXT, hue as hueOf, type Hue } from './palette';
import { diffKind, fmtAgo, type Dot } from './lib';
import { recordCopy } from '../../lib/clipboard';

/** Building blocks shared by the three Control columns: columns, cards, data loading, dots, code blocks, copy. */

export const MONO = '"Cascadia Code", "Cascadia Mono", Consolas, ui-monospace, monospace';

export const useUi = makeStyles({
  column: {
    // One column track that never grows past the column (a long header summary is cut with … instead).
    display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', gridTemplateColumns: 'minmax(0, 1fr)', minHeight: 0, minWidth: 0, borderRadius: '10px', overflow: 'hidden',
    background: tokens.colorNeutralBackground2, border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  colHead: { display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 10px 8px 14px', minHeight: '46px', borderTop: '4px solid transparent' },
  colTitle: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightBold, letterSpacing: '0.06em', textTransform: 'uppercase', whiteSpace: 'nowrap' },
  colSummary: { fontSize: tokens.fontSizeBase300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 },
  // Cards flow two across when the column is wide (very wide screen), one across otherwise; `half` cards pair up.
  colBody: {
    overflowY: 'auto', minHeight: 0, padding: '10px', display: 'grid', gap: '10px', alignContent: 'start',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 540px), 1fr))',
    // Rows take their content's height and the column scrolls; without this the rows shrink to fit the column
    // (cards are overflow: hidden, so their automatic minimum height is 0) and long cards get cut off.
    gridAutoRows: 'max-content',
  },
  card: {
    gridColumn: '1 / -1', display: 'grid', gridTemplateRows: 'auto 1fr', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0, background: tokens.colorNeutralBackground1,
    borderRadius: '8px', overflow: 'hidden', boxShadow: tokens.shadow4, border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  half: { gridColumn: 'auto' },
  cardHead: { display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 8px 5px 10px', minHeight: '38px', borderLeft: '4px solid transparent', flexWrap: 'wrap' },
  cardTitle: { fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold, whiteSpace: 'nowrap' },
  cardBody: { padding: '10px 12px 12px', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '10px', alignContent: 'start', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  small: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  empty: { display: 'flex', alignItems: 'center', gap: '8px', color: tokens.colorNeutralForeground3, padding: '6px 0' },
  dot: { width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0, display: 'inline-block' },
  code: {
    margin: 0, fontFamily: MONO, fontSize: '12.5px', lineHeight: '1.45', padding: '8px 10px', borderRadius: '6px', background: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground1, whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflow: 'auto', border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  row: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 6px', borderRadius: '6px', minWidth: 0,
    ':hover': { background: tokens.colorSubtleBackgroundHover },
  },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '4px' },
  label: { fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground3, textTransform: 'uppercase', letterSpacing: '0.04em' },
  trunc: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
});

/* ---------- refresh ---------- */

/** Bumped to reload every card under it (the page's Refresh, a column's Refresh, or a change applied in that column). */
export const TickCtx = createContext(0);

/* ---------- data loading ---------- */

export interface Res<T> {
  data: T | null;
  /** missing = this part of the server isn't wired in yet (404), so the card says "Not available yet". */
  state: 'loading' | 'ok' | 'missing' | 'error';
  error: string;
  at: number;
  busy: boolean;
  reload(): void;
}

/**
 * GET `url` (null = don't load), again on reload(), when the surrounding TickCtx changes and, with `every`, on a timer
 * while the page is visible. A failed refresh keeps the last good data and reports the error beside it.
 */
export function useResource<T>(url: string | null, opts: { every?: number } = {}): Res<T> {
  const tick = useContext(TickCtx);
  const [n, setN] = useState(0);
  const [busy, setBusy] = useState(false);
  const [s, setS] = useState<{ data: T | null; state: Res<T>['state']; error: string; at: number }>({ data: null, state: 'loading', error: '', at: 0 });
  useEffect(() => {
    if (!url) return;
    let live = true;
    setBusy(true);
    api<T>(url).then((data) => {
      if (!live) return;
      if (data === null || typeof data !== 'object') setS({ data: null, state: 'missing', error: '', at: Date.now() });
      else setS({ data, state: 'ok', error: '', at: Date.now() });
    }).catch((e: unknown) => {
      if (!live) return;
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 404 || status === 501) setS({ data: null, state: 'missing', error: '', at: Date.now() });
      else setS((p) => ({ ...p, state: p.data ? 'ok' : 'error', error: (e as Error).message || 'Request failed' }));
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [url, n, tick]);
  useEffect(() => {
    if (!opts.every || !url) return;
    const h = setInterval(() => { if (!document.hidden) setN((x) => x + 1); }, opts.every);
    return () => clearInterval(h);
  }, [opts.every, url]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { ...s, busy, reload };
}

/** Error text for a failed call: the server's message, or "not wired in yet" for a route the server doesn't have. */
export function errText(e: unknown): string {
  if (e instanceof ApiError && e.status === 404 && /^(not found|route .* not found)$/i.test(e.message.trim())) return 'Not available yet (this part of CodeWorks is not wired in).';
  return (e as Error)?.message || String(e);
}

/* ---------- column ---------- */

export function Column({ title, icon, hue, summary, children, onRefresh, busy, testid }: {
  title: string; icon: ReactNode; hue: Hue; summary?: ReactNode; children: ReactNode; onRefresh?: () => void; busy?: boolean; testid?: string;
}) {
  const s = useUi();
  const c = hueOf(hue);
  return (
    <section className={s.column} data-testid={testid} aria-label={title}>
      <header className={s.colHead} style={{ background: c.bg, color: c.fg, borderTopColor: c.accent }}>
        {icon}
        <span className={s.colTitle}>{title}</span>
        <span className={s.colSummary} title={typeof summary === 'string' ? summary : undefined}>{summary}</span>
        {onRefresh && (
          <Tooltip content={`Refresh everything in ${title}`} relationship="label">
            <Button size="small" appearance="subtle" style={{ color: c.fg }} icon={busy ? <Spinner size="extra-tiny" /> : <ArrowClockwise16Regular />} onClick={onRefresh} />
          </Tooltip>
        )}
      </header>
      <div className={s.colBody}>{children}</div>
    </section>
  );
}

/* ---------- card ---------- */

class CardBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('[Control card]', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" style={{ display: 'grid', gap: 6 }}>
        <Text style={{ color: TEXT.error }}>This card hit a problem: {this.state.error.message}</Text>
        <div><Button size="small" onClick={() => this.setState({ error: null })}>Try again</Button></div>
      </div>
    );
  }
}

export function NotAvailable({ text = 'Not available yet' }: { text?: string }) {
  const s = useUi();
  return <div className={s.empty} data-testid="not-available"><PlugDisconnected20Regular /><Text>{text}</Text></div>;
}

/**
 * A card with a colored header. With `res`, the card shows loading / "Not available yet" / an error itself and only
 * renders its body once data is there (pass the body as a function so it can read the data safely).
 */
export function Card({ title, icon, hue, count, actions, res, half, children, testid, style }: {
  title: string; icon: ReactNode; hue: Hue; count?: ReactNode; actions?: ReactNode; res?: Res<unknown>; half?: boolean;
  children: ReactNode | (() => ReactNode); testid?: string; style?: CSSProperties;
}) {
  const s = useUi();
  const c = hueOf(hue);
  const body = (): ReactNode => {
    if (res) {
      if (res.state === 'missing') return <NotAvailable />;
      if (res.state === 'loading' || (res.busy && !res.data && res.state !== 'error')) return <Spinner size="tiny" label="Loading…" labelPosition="after" style={{ justifyContent: 'flex-start' }} />;
      if (res.state === 'error' && !res.data) {
        return (
          <div className={s.empty} role="alert"><ErrorCircle20Regular style={{ color: TEXT.error }} /><Text style={{ color: TEXT.error }}>{res.error}</Text>
            <Button size="small" onClick={res.reload}>Retry</Button></div>
        );
      }
    }
    return typeof children === 'function' ? (children as () => ReactNode)() : children;
  };
  return (
    <article className={mergeClasses(s.card, half && s.half)} data-testid={testid} aria-label={title} style={style}>
      <div className={s.cardHead} style={{ background: c.soft, color: c.fg, borderLeftColor: c.accent }}>
        {icon}
        <span className={s.cardTitle}>{title}</span>
        {count !== undefined && count !== null && count !== '' && <Badge appearance="filled" color="informative" size="small">{count}</Badge>}
        <span style={{ flex: 1 }} />
        {actions}
        {res && res.state !== 'missing' && (
          <Tooltip content={res.error ? `Couldn't refresh: ${res.error}` : res.at ? `Updated ${fmtAgo(res.at)}. Refresh now` : 'Refresh now'} relationship="label">
            <Button size="small" appearance="subtle" style={{ color: res.error ? TEXT.error : c.fg }} aria-label={`Refresh ${title}`}
              icon={res.busy ? <Spinner size="extra-tiny" /> : res.error ? <ErrorCircle20Regular /> : <ArrowClockwise16Regular />} onClick={res.reload} />
          </Tooltip>
        )}
      </div>
      <div className={s.cardBody}><CardBoundary>{body()}</CardBoundary></div>
    </article>
  );
}

/* ---------- small pieces ---------- */

export function StatusDot({ dot, label, title }: { dot: Dot; label?: ReactNode; title?: string }) {
  const s = useUi();
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }} title={title}>
      <span className={s.dot} style={{ background: DOT[dot] }} aria-hidden />
      {label !== undefined && <span className={s.trunc}>{label}</span>}
    </span>
  );
}

/** Copy text to the clipboard (the async API, or the old way when the browser refuses it). */
export async function copyText(text: string): Promise<boolean> {
  recordCopy(text, 'control');
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

export function CopyButton({ text, label = 'Copy', title, testid }: { text: string; label?: string; title?: string; testid?: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'err'>('idle');
  useEffect(() => { if (state === 'idle') return; const h = setTimeout(() => setState('idle'), 1800); return () => clearTimeout(h); }, [state]);
  return (
    <Tooltip content={title ?? 'Copy to the clipboard'} relationship="description">
      <Button size="small" appearance="subtle" data-testid={testid} icon={state === 'ok' ? <Checkmark16Regular style={{ color: TEXT.ok }} /> : <Copy16Regular />}
        onClick={(e) => { e.stopPropagation(); void copyText(text).then((ok) => setState(ok ? 'ok' : 'err')); }}>
        {state === 'ok' ? 'Copied' : state === 'err' ? "Couldn't copy" : label}
      </Button>
    </Tooltip>
  );
}

export function Code({ children, maxHeight, testid }: { children: ReactNode; maxHeight?: number | string; testid?: string }) {
  const s = useUi();
  return <pre className={s.code} style={{ maxHeight }} data-testid={testid}>{children}</pre>;
}

/** A unified diff with added / removed lines tinted. */
export function DiffView({ diff, maxHeight = 'calc(40dvh / var(--cw-scale, 1))' }: { diff: string; maxHeight?: number | string }) {
  const s = useUi();
  const lines = diff.replace(/\n$/, '').split('\n');
  const style = (l: string): CSSProperties => {
    switch (diffKind(l)) {
      case 'add': return { color: tokens.colorPaletteGreenForeground1, background: tokens.colorPaletteGreenBackground1 };
      case 'del': return { color: tokens.colorPaletteRedForeground1, background: tokens.colorPaletteRedBackground1 };
      case 'hunk': return { color: tokens.colorPaletteBerryForeground1 };
      case 'meta': return { color: tokens.colorNeutralForeground3 };
      default: return {};
    }
  };
  return (
    <pre className={s.code} style={{ maxHeight, padding: '6px 0' }} data-testid="diff">
      {lines.map((l, i) => <div key={i} style={{ padding: '0 10px', ...style(l) }}>{l || ' '}</div>)}
    </pre>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  const s = useUi();
  return <div style={{ display: 'grid', gap: 4, minWidth: 0 }}><span className={s.label}>{label}</span>{children}</div>;
}
