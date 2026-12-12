import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Text, Tooltip, Spinner, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { Search16Regular, Pin16Regular, Pin16Filled, Copy16Regular, Delete16Regular, Eye16Regular, Dismiss16Regular, LockClosed16Regular, ClipboardTextLtr20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { isPresenting, usePresenting } from '../../features/projector/store';
import { hostClipboard, openClipboard, pasteTarget, watchCopies, watchFocus } from '../../lib/clipboard';
import { ago } from './actions';

interface Item { id: number; ts: number; source: string; pinned: boolean; secret: boolean; length: number; preview: string }

const SOURCE: Record<string, string> = {
  terminal: 'Terminal', conversation: 'Conversation', 'message-box': 'Message box', notepad: 'Notepad', files: 'Files',
  control: 'Control', board: 'Design board', browser: 'Browser', status: 'Status', timeline: 'Timeline', ideas: 'Future ideas', waitingonyou: 'Waiting On You', devconsole: 'Dev Console', artifacts: 'Artifacts', plan: 'Plan', other: 'CodeWorks',
};
const W = 460;
const zoomOf = () => parseFloat(getComputedStyle(document.documentElement).zoom) || 1;

const useStyles = makeStyles({
  panel: {
    position: 'fixed', zIndex: 1000, width: `${W}px`, display: 'grid', gridTemplateRows: 'auto auto 1fr', gap: '8px',
    padding: '10px', background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke1}`, borderRadius: '10px',
    boxShadow: tokens.shadow28,
  },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  list: { overflowY: 'auto', display: 'grid', gap: '2px', alignContent: 'start', minHeight: '60px' },
  group: { fontSize: tokens.fontSizeBase100, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground3, textTransform: 'uppercase', letterSpacing: '.05em', padding: '6px 6px 2px' },
  row: {
    display: 'grid', gridTemplateColumns: '1fr auto', gap: '6px', alignItems: 'start', padding: '6px', borderRadius: '6px', cursor: 'pointer',
    ':hover': { background: tokens.colorSubtleBackgroundHover },
  },
  on: { background: tokens.colorSubtleBackgroundSelected },
  meta: { fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3, display: 'flex', gap: '6px', alignItems: 'center', marginBottom: '2px' },
  text: {
    fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    display: '-webkit-box', WebkitLineClamp: '3', WebkitBoxOrient: 'vertical', overflow: 'hidden',
  },
  shown: { WebkitLineClamp: '12' },
  hidden: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, display: 'flex', gap: '6px', alignItems: 'center' },
  acts: { display: 'flex', gap: '0' },
});

/** The clipboard list: opened from the title bar, the message box toolbar or the terminal's right-click menu. */
export default function ClipboardHistory() {
  const s = useStyles();
  const [at, setAt] = useState<{ x: number; y: number; above: boolean; vh: number } | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState(0);
  const [shown, setShown] = useState<Record<number, string>>({});
  const [note, setNote] = useState('');
  const version = useApp((a) => a.clipboardVersion);
  const panel = useRef<HTMLDivElement>(null);
  // Projector layout: stays mounted (its watchers keep running) but cannot be opened, and closes if open.
  const presenting = usePresenting();
  useEffect(() => { if (presenting) setAt(null); }, [presenting]);

  useEffect(() => { const a = watchCopies(); const b = watchFocus(); const c = hostClipboard(); return () => { a(); b(); c(); }; }, []);
  useEffect(() => {
    const open = (e: Event) => {
      if (isPresenting()) return;
      const p = (e as CustomEvent<{ x: number; y: number; above?: boolean } | null>).detail;
      // The page is zoomed by the UI scale: mouse and button positions arrive zoomed, CSS positions get zoomed again.
      const z = zoomOf();
      const vw = window.innerWidth / z, vh = window.innerHeight / z;
      const px = p ? p.x / z : vw - W - 16, py = p ? p.y / z : 48;
      const x = Math.max(8, Math.min(px, vw - W - 8));
      const y = p?.above ? Math.max(200, Math.min(py, vh - 8)) : Math.max(8, Math.min(py, vh - 200));
      setAt({ x, y, above: !!p?.above, vh }); setQ(''); setPick(0); setShown({}); setNote('');
    };
    window.addEventListener('cw-clipboard-open', open);
    return () => window.removeEventListener('cw-clipboard-open', open);
  }, []);

  const load = useCallback(async () => {
    try { setItems((await api<{ items: Item[] }>(`/api/clipboard${q ? `?q=${encodeURIComponent(q)}` : ''}`)).items); }
    catch (e) { setNote((e as Error).message); }
  }, [q]);
  useEffect(() => {
    if (!at) return;
    const t = window.setTimeout(() => void load(), q ? 200 : 0); // one request when typing pauses, not one per key
    return () => window.clearTimeout(t);
  }, [at, load, version]);
  useEffect(() => setPick(0), [q]);

  const close = () => { setAt(null); setItems(null); setShown({}); };
  /** Closed without picking: the cursor goes back where it was. */
  const dismiss = () => { close(); pasteTarget()?.focus?.(); };
  useEffect(() => {
    if (!at) return;
    const down = (e: MouseEvent) => { if (!panel.current?.contains(e.target as Node)) close(); };
    window.addEventListener('mousedown', down, true);
    return () => window.removeEventListener('mousedown', down, true);
  }, [at]);

  const textOf = async (it: Item) => shown[it.id] ?? (await api<{ text: string }>(`/api/clipboard/${it.id}`)).text;
  const paste = async (it: Item) => {
    try {
      const text = await textOf(it);
      const t = pasteTarget();
      close();
      if (t && t.accepts && !t.accepts(text)) { await navigator.clipboard.writeText(text); flashNote(`Too long to type into ${t.label}, so it was copied: press Ctrl+V there.`); }
      else if (!t || !t.insert(text)) { await navigator.clipboard.writeText(text); flashNote('No text box was selected, so it was copied: press Ctrl+V where you want it.'); }
    } catch (e) { setNote((e as Error).message); }
  };
  const copy = async (it: Item) => {
    try { await navigator.clipboard.writeText(await textOf(it)); setNote('Copied to the clipboard.'); }
    catch (e) { setNote((e as Error).message); }
  };
  const pin = async (it: Item) => { try { await api(`/api/clipboard/${it.id}`, { method: 'PUT', body: { pinned: !it.pinned } }); void load(); } catch (e) { setNote((e as Error).message); } };
  const del = async (it: Item) => { try { await api(`/api/clipboard/${it.id}`, { method: 'DELETE' }); void load(); } catch (e) { setNote((e as Error).message); } };
  const reveal = async (it: Item) => { try { const text = await textOf(it); setShown((m) => ({ ...m, [it.id]: text })); } catch (e) { setNote((e as Error).message); } };

  if (!at) return <><Toast /></>; // same tree shape open or closed, so the toast survives closing the list
  const list = items ?? [];
  const target = pasteTarget();
  const pinned = list.filter((i) => i.pinned), recent = list.filter((i) => !i.pinned);
  const order = [...pinned, ...recent];

  const row = (it: Item) => {
    const idx = order.indexOf(it);
    const text = shown[it.id];
    return (
      <div key={it.id} role="option" aria-selected={idx === pick} data-testid="clip-item" className={mergeClasses(s.row, idx === pick && s.on)}
        onMouseEnter={() => setPick(idx)} onClick={() => void paste(it)}>
        <div style={{ minWidth: 0 }}>
          <div className={s.meta}><span>{SOURCE[it.source] ?? it.source}</span><span>·</span><span>{ago(it.ts)}</span>{it.length > 400 && !it.secret && <span>· {it.length.toLocaleString()} characters</span>}</div>
          {it.secret && text === undefined
            ? <div className={s.hidden}><LockClosed16Regular />Hidden: looks like a password or key ({it.length} characters)</div>
            : <div className={mergeClasses(s.text, text !== undefined && s.shown)}>{text ?? it.preview}</div>}
        </div>
        <div className={s.acts} onClick={(e) => e.stopPropagation()}>
          {it.secret && text === undefined && <Tooltip content="Show it" relationship="label"><Button size="small" appearance="subtle" icon={<Eye16Regular />} onClick={() => void reveal(it)} aria-label="Show" /></Tooltip>}
          <Tooltip content={it.pinned ? 'Unpin' : 'Pin: never drops off the list'} relationship="label"><Button size="small" appearance="subtle" icon={it.pinned ? <Pin16Filled style={{ color: '#2563eb' }} /> : <Pin16Regular />} onClick={() => void pin(it)} aria-label={it.pinned ? 'Unpin' : 'Pin'} /></Tooltip>
          <Tooltip content="Copy to the clipboard (without pasting)" relationship="label"><Button size="small" appearance="subtle" icon={<Copy16Regular />} onClick={() => void copy(it)} aria-label="Copy" /></Tooltip>
          <Tooltip content="Remove from the list" relationship="label"><Button size="small" appearance="subtle" icon={<Delete16Regular />} onClick={() => void del(it)} aria-label="Remove" /></Tooltip>
        </div>
      </div>
    );
  };

  return (<>
    <Toast />
    <div ref={panel} className={s.panel} style={{ left: at.x, ...(at.above ? { bottom: at.vh - at.y } : { top: at.y }), maxHeight: Math.min(at.vh * 0.7, at.above ? at.y - 8 : at.vh - at.y - 8) }} data-cw-clipboard role="dialog" aria-label="Clipboard history"
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).closest('button')) return; // a focused button presses itself
        if (e.key === 'Escape') { e.preventDefault(); dismiss(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => Math.min(order.length - 1, p + 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => Math.max(0, p - 1)); }
        else if (e.key === 'Enter' && order[pick]) { e.preventDefault(); void paste(order[pick]); }
      }}>
      <div className={s.head}>
        <Text weight="semibold">Clipboard</Text>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {target ? `Click an item to paste it into ${target.label}` : 'Click an item to copy it'}
        </Text>
        <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} onClick={dismiss} aria-label="Close" />
      </div>
      <div>
        <Input autoFocus size="small" contentBefore={<Search16Regular />} placeholder="Search what you copied…" value={q} onChange={(_, d) => setQ(d.value)} style={{ width: '100%' }} />
        {note && <Text size={200} block style={{ marginTop: 4, color: tokens.colorNeutralForeground2 }}>{note}</Text>}
      </div>
      <div className={s.list} role="listbox">
        {items === null && <Spinner size="tiny" />}
        {items && list.length === 0 && <Text size={200} style={{ color: tokens.colorNeutralForeground3, padding: 6 }}>{q ? 'Nothing matches.' : 'Nothing copied yet. Anything you copy in CodeWorks shows up here.'}</Text>}
        {pinned.length > 0 && <div className={s.group}>Pinned</div>}
        {pinned.map(row)}
        {pinned.length > 0 && recent.length > 0 && <div className={s.group}>Recent</div>}
        {recent.map(row)}
      </div>
    </div>
  </>);
}

/* A short message after the list closes (e.g. "copied: press Ctrl+V"). */
let showToast: ((m: string) => void) | null = null;
function flashNote(m: string) { showToast?.(m); }
function Toast() {
  const [m, setM] = useState('');
  useEffect(() => {
    let t = 0;
    showToast = (x) => { setM(x); window.clearTimeout(t); t = window.setTimeout(() => setM(''), 4000); };
    return () => { showToast = null; window.clearTimeout(t); };
  }, []);
  if (!m) return null;
  return (
    <div style={{ position: 'fixed', right: 16, top: 52, zIndex: 1000, padding: '8px 12px', borderRadius: 8, background: tokens.colorNeutralBackgroundInverted, color: tokens.colorNeutralForegroundInverted, boxShadow: tokens.shadow16, fontSize: 13 }}>
      {m}
    </div>
  );
}

/** Title-bar button. */
export function ClipboardButton() {
  return (
    <Tooltip content="Clipboard history: what you copied in CodeWorks" relationship="label">
      <Button size="small" appearance="subtle" data-testid="clipboard-open" icon={<ClipboardTextLtr20Regular />}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openClipboard({ x: r.right - W * zoomOf(), y: r.bottom + 6 }); }} />
    </Tooltip>
  );
}
