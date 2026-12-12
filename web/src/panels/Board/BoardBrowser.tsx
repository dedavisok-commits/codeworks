import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, Menu,
  MenuDivider, MenuGroupHeader, MenuItem, MenuList, MenuPopover, MenuTrigger, MessageBar, MessageBarBody, Option, SearchBox,
  Skeleton, SkeletonItem, Slider, Spinner, Text, Tooltip, makeStyles, mergeClasses, tokens, type PositioningVirtualElement,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular, ArrowDownload20Regular, Board24Color, ChevronLeft20Regular, ChevronRight20Regular,
  ClipboardImage20Regular, Code20Regular, Copy20Regular, Delete20Regular, Dismiss20Regular, DocumentArrowDown20Regular,
  ErrorCircle20Regular, Eye20Regular, Image20Regular, Link20Regular, MoreHorizontal20Regular, Open20Regular, Rename20Regular,
  WeatherMoon20Regular, ZoomIn20Regular,
} from '@fluentui/react-icons';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { api, ApiError } from '../../lib/api';
import { useApp } from '../../store/app';
import {
  BOARD_NAME_RE, BoardLoader, Lru, NO_SEARCH, SORTS, blobToDataUrl, copyImageToClipboard, copyText, darkModeColor,
  describeKinds, downloadBlob, exportSceneJson, exportScenePng, exportSceneSvg, formatBytes, highlight, matchBoard,
  nextCopyName, parseQuery, plural, renderPreview, safeFileName, sceneFromEditor, sortBoards, stampOf, summarizeScene,
  timeAgo, type BoardContent, type BoardMatch, type BoardRow, type BoardScene, type BoardSort, type TextKind, type TextRange,
} from './exportBoard';

type Theme = 'dark' | 'light';
type NotifyKind = 'info' | 'error' | 'success';

export interface BoardBrowserProps {
  /** Absolute project folder; its boards are <project>/docs/design/<name>.excalidraw. */
  project: string;
  /** The board open in the editor: marked "Open now", and exported/duplicated live through getApi when given. */
  current?: string;
  theme: Theme;
  /** Open a board. The browser closes itself right after (it calls onClose). */
  onOpen(name: string): void;
  onClose(): void;
  notify(msg: string, kind?: NotifyKind): void;
  /** Optional: the live editor of `current`, so its Duplicate / Export include edits not autosaved yet. */
  getApi?: () => ExcalidrawImperativeAPI | null;
  /** Optional: a board was created (duplicate), renamed or deleted here; refresh the board picker without waiting for the watcher. */
  onBoardsChanged?(change: { type: 'created' | 'deleted' | 'renamed'; name: string; to?: string }): void;
  className?: string;
  /** The root covers its nearest positioned ancestor (position:absolute; inset:0; z-index:20); override here. */
  style?: CSSProperties;
}

interface ListedBoard extends BoardRow { hasPng?: boolean }
interface ReadResp { scene: BoardScene; hash: string; mtime: number; size: number }
type ExportKind = 'png' | 'png-dark' | 'svg' | 'svg-dark' | 'excalidraw' | 'copy-png';
type Act =
  | { type: 'open' | 'preview' | 'duplicate' | 'delete' | 'rename' | 'copy-path' | 'draw' }
  | { type: 'export'; kind: ExportKind }
  | { type: 'context'; x: number; y: number }
  | { type: 'move'; key: string; from: HTMLElement };
type OnAct = (name: string, act: Act) => void;

const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)) || 'Something went wrong';

// Shared across browser instances: reopening the browser, or switching back to a project, is instant.
const contentCaches = new Map<string, Map<string, BoardContent>>();
const thumbCache = new Lru<string | null>(400);
function contentCacheFor(project: string): Map<string, BoardContent> {
  let m = contentCaches.get(project);
  if (!m) { m = new Map(); contentCaches.set(project, m); }
  return m;
}

const PREFS_KEY = 'cw-board-browser';
const CARD_MIN = 200;
const CARD_MAX = 520;
interface Prefs { sort: BoardSort; card: number }
function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
    const card = Number(p.card);
    return {
      sort: SORTS.some((x) => x.id === p.sort) ? (p.sort as BoardSort) : 'recent',
      card: Number.isFinite(card) ? Math.min(CARD_MAX, Math.max(CARD_MIN, card)) : 300,
    };
  } catch { return { sort: 'recent', card: 300 }; }
}
function savePrefs(p: Prefs) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* storage unavailable */ } }

/** Previews draw on the main thread: let input and painting through between them. */
const pause = () => new Promise<void>((resolve) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 250 });
  else setTimeout(resolve, 16);
});

const virtualAt = (x: number, y: number): PositioningVirtualElement => ({
  getBoundingClientRect: () => ({ x, y, left: x, top: y, right: x, bottom: y, width: 0, height: 0 }),
});

/**
 * The color near the top-left corner of a loaded preview (the board's own background, after dark mode and image
 * compression), so the area around a preview that does not fill its box matches it exactly. null if unreadable.
 */
function cornerColor(img: HTMLImageElement): string | null {
  try {
    const c = document.createElement('canvas');
    c.width = 1; c.height = 1;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g || !img.naturalWidth) return null;
    const at = (n: number) => Math.min(4, n - 1); // a few pixels in: image compression smears the very edge
    g.drawImage(img, at(img.naturalWidth), at(img.naturalHeight), 1, 1, 0, 0, 1, 1);
    const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data;
    return a > 250 ? `rgb(${r}, ${gr}, ${b})` : null;
  } catch { return null; }
}

/** Escape inside our menus and dialogs must not also reach window listeners (the board's full-screen exit). */
const stopEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') e.stopPropagation(); };

const useStyles = makeStyles({
  root: {
    position: 'absolute', inset: 0, zIndex: 20, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0,
    background: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground1, fontFamily: tokens.fontFamilyBase,
  },
  header: {
    display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px 14px',
    background: tokens.colorNeutralBackground1, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  titleBox: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: '1 1 220px' },
  titleText: { display: 'grid', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  tools: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  search: { width: '340px', maxWidth: '100%' },
  sizer: { display: 'flex', alignItems: 'center', gap: '2px', color: tokens.colorNeutralForeground3 },
  status: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 16px', fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2, borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, background: tokens.colorNeutralBackground2,
  },
  scroll: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px' },
  grid: { display: 'grid', gap: '16px', listStyleType: 'none', margin: 0, padding: 0, alignContent: 'start' },
  card: {
    position: 'relative', display: 'flex', flexDirection: 'column', minWidth: 0, borderRadius: '10px', overflow: 'hidden',
    background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, boxShadow: tokens.shadow4,
    transitionProperty: 'box-shadow, transform, border-color', transitionDuration: '150ms', outlineStyle: 'none',
    ':hover': { boxShadow: tokens.shadow16, transform: 'translateY(-2px)' },
    ':hover .cw-bb-peek': { opacity: 1 },
    ':focus-within .cw-bb-peek': { opacity: 1 },
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  current: { border: `2px solid ${tokens.colorBrandStroke1}` },
  flash: {
    animationName: {
      '0%': { boxShadow: `0 0 0 0 ${tokens.colorBrandStroke1}` },
      '40%': { boxShadow: `0 0 0 5px ${tokens.colorBrandStroke1}` },
      '100%': { boxShadow: tokens.shadow4 },
    },
    animationDuration: '900ms', animationIterationCount: '2', animationTimingFunction: 'ease-out',
  },
  thumbWrap: { position: 'relative', aspectRatio: '16 / 10', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  thumb: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', overflow: 'hidden', cursor: 'pointer' },
  img: {
    width: '100%', height: '100%', objectFit: 'contain', display: 'block', userSelect: 'none',
    animationName: { from: { opacity: 0 }, to: { opacity: 1 } }, animationDuration: '250ms',
  },
  skeleton: { position: 'absolute', inset: '10px', display: 'grid' },
  skeletonItem: { width: '100%', height: '100%' },
  placeholder: {
    display: 'grid', justifyItems: 'center', gap: '6px', padding: '10px', textAlign: 'center', maxWidth: '90%', minWidth: 0, boxSizing: 'border-box',
    borderRadius: '8px', background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground2, fontSize: tokens.fontSizeBase200,
  },
  note: { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: tokens.colorNeutralForeground3 },
  openBadge: { position: 'absolute', top: '8px', left: '8px' },
  peek: { position: 'absolute', top: '8px', right: '8px', opacity: 0, transitionProperty: 'opacity', transitionDuration: '120ms', boxShadow: tokens.shadow4 },
  busy: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: tokens.colorBackgroundOverlay },
  busyPill: { background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, borderRadius: '999px', padding: '6px 14px', boxShadow: tokens.shadow8 },
  body: { display: 'grid', gap: '4px', padding: '10px 12px 10px', minWidth: 0 },
  name: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  meta: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  hits: { display: 'grid', gap: '2px', fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2, minWidth: 0 },
  hit: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  hitKind: { color: tokens.colorNeutralForeground3, marginRight: '4px' },
  mark: { background: tokens.colorPaletteMarigoldBackground2, color: tokens.colorNeutralForeground1, borderRadius: '2px', padding: '0 1px' },
  actions: { display: 'flex', alignItems: 'center', gap: '2px', marginTop: '4px', flexWrap: 'wrap' },
  grow: { flex: 1 },
  danger: { color: tokens.colorPaletteRedForeground1 },
  center: { display: 'grid', placeItems: 'center', gap: '12px', padding: '48px 16px', textAlign: 'center', color: tokens.colorNeutralForeground2 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  lookFrame: {
    position: 'relative', minHeight: 0, height: '100%', display: 'grid', placeItems: 'center', overflow: 'hidden',
    borderRadius: '8px', border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  lookImg: { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', display: 'block' },
});

const KIND_LABEL: Record<TextKind, string> = { text: 'Text', label: 'Label', frame: 'Frame', link: 'Link' };

function Marked({ text, ranges, max, className }: { text: string; ranges: readonly TextRange[]; max?: number; className: string }) {
  return <>{highlight(text, ranges, max).map((seg, i) => (seg.hit ? <mark key={i} className={className}>{seg.text}</mark> : <span key={i}>{seg.text}</span>))}</>;
}

function ExportItems({ go }: { go: (k: ExportKind) => void }) {
  return (
    <>
      <MenuGroupHeader>Download</MenuGroupHeader>
      <MenuItem icon={<Image20Regular />} onClick={() => go('png')}>PNG image</MenuItem>
      <MenuItem icon={<WeatherMoon20Regular />} onClick={() => go('png-dark')}>PNG image, dark</MenuItem>
      <MenuItem icon={<Code20Regular />} onClick={() => go('svg')}>SVG image</MenuItem>
      <MenuItem icon={<WeatherMoon20Regular />} onClick={() => go('svg-dark')}>SVG image, dark</MenuItem>
      <MenuItem icon={<DocumentArrowDown20Regular />} onClick={() => go('excalidraw')}>Excalidraw file (.excalidraw)</MenuItem>
      <MenuDivider />
      <MenuItem icon={<ClipboardImage20Regular />} onClick={() => go('copy-png')}>Copy as image</MenuItem>
    </>
  );
}

function MoreItems({ name, isCurrent, act }: { name: string; isCurrent: boolean; act: OnAct }) {
  return (
    <>
      <MenuItem icon={<Eye20Regular />} secondaryContent="Space" onClick={() => act(name, { type: 'preview' })}>Quick look</MenuItem>
      <MenuItem icon={<Rename20Regular />} secondaryContent="F2" disabled={isCurrent} onClick={() => act(name, { type: 'rename' })}>
        {isCurrent ? 'Rename (use the toolbar for the open board)' : 'Rename…'}
      </MenuItem>
      <MenuItem icon={<Link20Regular />} onClick={() => act(name, { type: 'copy-path' })}>Copy file path</MenuItem>
      <MenuDivider />
      <MenuItem icon={<Delete20Regular />} secondaryContent="Del" onClick={() => act(name, { type: 'delete' })}>Delete…</MenuItem>
    </>
  );
}

interface CardProps {
  row: ListedBoard;
  content?: BoardContent;
  match: BoardMatch;
  thumbState: string;
  thumbUrl?: string;
  thumbNote?: string;
  isCurrent: boolean;
  busy?: string;
  flash: boolean;
  dark: boolean;
  register(name: string, el: HTMLElement | null): void;
  act: OnAct;
}

const BoardCard = memo(function BoardCard({ row, content, match, thumbState, thumbUrl, thumbNote, isCurrent, busy, flash, dark, register, act }: CardProps) {
  const s = useStyles();
  const { name } = row;
  const ref = useCallback((el: HTMLLIElement | null) => register(name, el), [name, register]);
  const summary = content?.summary;
  const [edge, setEdge] = useState<{ url: string; color: string } | null>(null);
  const onImg = (e: SyntheticEvent<HTMLImageElement>) => {
    const color = cornerColor(e.currentTarget);
    if (color && thumbUrl) setEdge({ url: thumbUrl, color });
  };
  const guess = summary ? (dark ? darkModeColor(summary.background) : summary.background) : dark ? '#121212' : '#ffffff';
  const bg = thumbState === 'ready' && edge && edge.url === thumbUrl ? edge.color : guess;
  const kinds = summary ? describeKinds(summary.kinds) : '';
  const onKey = (e: KeyboardEvent<HTMLLIElement>) => {
    if (e.target !== e.currentTarget) return;
    const key = e.key;
    const take = (a: Act) => { e.preventDefault(); e.stopPropagation(); act(name, a); };
    if (key === 'Enter') take({ type: 'open' });
    else if (key === ' ') take({ type: 'preview' });
    else if (key === 'Delete') take({ type: 'delete' });
    else if (key === 'F2') take({ type: 'rename' });
    else if (key === 'ContextMenu' || (key === 'F10' && e.shiftKey)) {
      const r = e.currentTarget.getBoundingClientRect();
      take({ type: 'context', x: r.left + 24, y: r.top + 24 });
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) take({ type: 'move', key, from: e.currentTarget });
  };

  let thumb: ReactNode;
  if (thumbState === 'ready' && thumbUrl) thumb = <img className={s.img} src={thumbUrl} alt="" draggable={false} decoding="async" onLoad={onImg} />;
  else if (thumbState === 'empty') thumb = <div className={s.placeholder}><Board24Color />Empty board</div>;
  else if (thumbState === 'large') {
    thumb = (
      <div className={s.placeholder}>
        <span>Large board: {thumbNote} elements</span>
        <Button size="small" onClick={(e) => { e.stopPropagation(); act(name, { type: 'draw' }); }}>Draw preview</Button>
      </div>
    );
  } else if (thumbState === 'error') {
    thumb = <div className={s.placeholder} title={thumbNote}><ErrorCircle20Regular className={s.danger} />Preview unavailable<div className={s.note}>{thumbNote}</div></div>;
  } else thumb = <Skeleton className={s.skeleton} aria-label="Loading preview"><SkeletonItem shape="rectangle" className={s.skeletonItem} /></Skeleton>;

  const shownHits = match.hits.slice(0, 2);
  const more = match.hitCount - shownHits.length;

  return (
    <li
      ref={ref} data-board={name} tabIndex={0} aria-label={`${name}${isCurrent ? ' (open now)' : ''}`}
      className={mergeClasses(s.card, isCurrent && s.current, flash && s.flash)}
      onKeyDown={onKey}
      onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('button')) act(name, { type: 'open' }); }}
      onContextMenu={(e) => { e.preventDefault(); act(name, { type: 'context', x: e.clientX, y: e.clientY }); }}
    >
      <div className={s.thumbWrap} style={{ background: bg }}>
        <div className={s.thumb} onClick={() => act(name, { type: 'open' })} title={`Open ${name}`}>{thumb}</div>
        {isCurrent && <Badge className={s.openBadge} appearance="filled" color="brand">Open now</Badge>}
        <Tooltip content="Quick look (Space)" relationship="label" withArrow>
          <Button className={mergeClasses('cw-bb-peek', s.peek)} size="small" appearance="secondary" icon={<Eye20Regular />} onClick={() => act(name, { type: 'preview' })} />
        </Tooltip>
        {busy && <div className={s.busy}><div className={s.busyPill}><Spinner size="tiny" label={busy} /></div></div>}
      </div>
      <div className={s.body}>
        <div className={s.name} title={name}><Marked text={name} ranges={match.nameRanges} className={s.mark} /></div>
        <div className={s.meta}>
          <span title={new Date(row.mtime).toLocaleString()}>{timeAgo(row.mtime)}</span>
          {' · '}
          <span title={kinds || undefined}>{summary ? plural(summary.elements, 'element') : content?.error ? 'unreadable' : '…'}</span>
          {' · '}
          {formatBytes(row.size)}
        </div>
        {shownHits.length > 0 && (
          <div className={s.hits}>
            {shownHits.map((h, i) => (
              <div key={i} className={s.hit} title={h.text}>
                <span className={s.hitKind}>{KIND_LABEL[h.kind]}:</span>
                <Marked text={h.text} ranges={h.ranges} max={90} className={s.mark} />
              </div>
            ))}
            {more > 0 && <span className={s.hitKind}>+{plural(more, 'more match', 'more matches')}</span>}
          </div>
        )}
        <div className={s.actions}>
          <Button size="small" appearance="primary" icon={<Open20Regular />} onClick={() => act(name, { type: 'open' })} disabled={!!busy}>
            {isCurrent ? 'Back to it' : 'Open'}
          </Button>
          <span className={s.grow} />
          <Tooltip content="Duplicate" relationship="label" withArrow>
            <Button size="small" appearance="subtle" icon={<Copy20Regular />} disabled={!!busy} onClick={() => act(name, { type: 'duplicate' })} />
          </Tooltip>
          <Menu positioning={{ autoSize: true }}>
            <MenuTrigger disableButtonEnhancement>
              <Tooltip content="Export" relationship="label" withArrow>
                <Button size="small" appearance="subtle" icon={<ArrowDownload20Regular />} disabled={!!busy} />
              </Tooltip>
            </MenuTrigger>
            <MenuPopover onKeyDown={stopEscape}>
              <MenuList><ExportItems go={(kind) => act(name, { type: 'export', kind })} /></MenuList>
            </MenuPopover>
          </Menu>
          <Tooltip content="Delete…" relationship="label" withArrow>
            <Button size="small" appearance="subtle" className={s.danger} icon={<Delete20Regular />} disabled={!!busy} onClick={() => act(name, { type: 'delete' })} />
          </Tooltip>
          <Menu positioning={{ autoSize: true }}>
            <MenuTrigger disableButtonEnhancement>
              <Tooltip content="More" relationship="label" withArrow>
                <Button size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} />
              </Tooltip>
            </MenuTrigger>
            <MenuPopover onKeyDown={stopEscape}>
              <MenuList><MoreItems name={name} isCurrent={isCurrent} act={act} /></MenuList>
            </MenuPopover>
          </Menu>
        </div>
      </div>
    </li>
  );
});

/** Big preview of one board; the arrow keys step through the boards on show. */
function QuickLook({ names, index, theme, current, getScene, contentOf, onIndex, onOpen, onClose }: {
  names: string[]; index: number; theme: Theme; current?: string;
  getScene(name: string): Promise<BoardScene>; contentOf(name: string): BoardContent | undefined;
  onIndex(i: number): void; onOpen(name: string): void; onClose(): void;
}) {
  const s = useStyles();
  const name = names[index];
  const [view, setView] = useState<{ url?: string; error?: string; busy: boolean }>({ busy: true });
  useEffect(() => {
    let live = true;
    let made = '';
    setView({ busy: true });
    void (async () => {
      try {
        const scene = await getScene(name);
        const blob = await renderPreview(scene, { dark: theme === 'dark', width: 2400, height: 1500, maxScale: 3, padding: 32 });
        if (!live) return;
        if (!blob) { setView({ busy: false, error: 'This board is empty.' }); return; }
        made = URL.createObjectURL(blob);
        setView({ busy: false, url: made });
      } catch (e) {
        if (live) setView({ busy: false, error: messageOf(e) });
      }
    })();
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [name, theme, getScene]);

  const summary = contentOf(name)?.summary;
  const [edge, setEdge] = useState<{ url: string; color: string } | null>(null);
  const bg = view.url && edge?.url === view.url ? edge.color : summary ? (theme === 'dark' ? darkModeColor(summary.background) : summary.background) : undefined;
  const go = (d: number) => { const i = index + d; if (i >= 0 && i < names.length) onIndex(i); };
  const onKey = (e: KeyboardEvent) => {
    stopEscape(e);
    if ((e.target as HTMLElement).closest('input, textarea')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface onKeyDown={onKey} style={{ width: 'min(2200px, calc(94vw / var(--cw-scale, 1)))', maxWidth: 'none', height: 'calc(90vh / var(--cw-scale, 1))', boxSizing: 'border-box' }} aria-label={`Quick look: ${name}`}>
        <DialogBody style={{ height: '100%', maxHeight: 'none', gridTemplateRows: 'auto minmax(0, 1fr) auto' }}>
          <DialogTitle action={<Button appearance="subtle" aria-label="Close" icon={<Dismiss20Regular />} onClick={onClose} />}>
            <span style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
              <span>{name}</span>
              {name === current && <Badge appearance="filled" color="brand">Open now</Badge>}
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                {index + 1} of {names.length}{summary ? ` · ${describeKinds(summary.kinds) || 'empty'}` : ''}
              </Text>
            </span>
          </DialogTitle>
          <DialogContent className={s.lookFrame} style={{ background: bg }}>
            {view.busy ? <Spinner label="Drawing preview…" />
              : view.error ? <MessageBar intent={view.error === 'This board is empty.' ? 'info' : 'error'}><MessageBarBody>{view.error}</MessageBarBody></MessageBar>
                : <img className={s.lookImg} src={view.url} alt={`Preview of ${name}`} onLoad={(e) => { const color = cornerColor(e.currentTarget); if (color && view.url) setEdge({ url: view.url, color }); }} />}
          </DialogContent>
          <DialogActions fluid>
            <Button icon={<ChevronLeft20Regular />} disabled={index <= 0} onClick={() => go(-1)}>Previous</Button>
            <Button icon={<ChevronRight20Regular />} iconPosition="after" disabled={index >= names.length - 1} onClick={() => go(1)}>Next</Button>
            <span style={{ flex: 1 }} />
            <Button onClick={onClose}>Close</Button>
            <Button appearance="primary" icon={<Open20Regular />} onClick={() => onOpen(name)}>{name === current ? 'Back to it' : 'Open board'}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function DeleteDialog({ name, isCurrent, onCancel, onConfirm }: { name: string; isCurrent: boolean; onCancel(): void; onConfirm(): Promise<void> }) {
  const s = useStyles();
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) onCancel(); }}>
      <DialogSurface onKeyDown={stopEscape}>
        <DialogBody>
          <DialogTitle>Delete “{name}”?</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 10 }}>
            <span>This removes <span className={s.code}>docs/design/{name}.excalidraw</span> and its PNG from the project.</span>
            <span>Its version history stays in <span className={s.code}>.codeworks/board-history</span>, so the content can be brought back.</span>
            {isCurrent && <MessageBar intent="warning"><MessageBarBody>This board is open in the editor.</MessageBarBody></MessageBar>}
          </DialogContent>
          <DialogActions>
            <Button onClick={onCancel} disabled={busy}>Cancel</Button>
            <Button appearance="primary" icon={<Delete20Regular />} disabled={busy} style={{ background: '#c42b1c', color: '#ffffff' }} onClick={() => void go()}>
              {busy ? 'Deleting…' : 'Delete'}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function RenameDialog({ name, names, onCancel, onRename }: { name: string; names: string[]; onCancel(): void; onRename(to: string): Promise<void> }) {
  const [to, setTo] = useState(name);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const t = to.trim();
  const clash = t.toLowerCase() !== name.toLowerCase() && names.some((n) => n.toLowerCase() === t.toLowerCase());
  const problem = !t ? '' : !BOARD_NAME_RE.test(t) ? 'Use letters, digits, spaces, "-" and "_" (up to 61 characters, starting with a letter or digit).' : clash ? 'A board with that name already exists.' : '';
  const ok = !!t && !problem && t !== name;
  const go = async () => {
    if (!ok || busy) return;
    setBusy(true); setErr('');
    try { await onRename(t); } catch (e) { setErr(messageOf(e)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) onCancel(); }}>
      <DialogSurface onKeyDown={stopEscape}>
        <DialogBody>
          <DialogTitle>Rename “{name}”</DialogTitle>
          <DialogContent>
            <Field label="New name" validationState={problem || err ? 'error' : 'none'} validationMessage={problem || err || undefined} hint={`Saved as docs/design/${t || '…'}.excalidraw`}>
              <Input value={to} autoFocus onChange={(_, d) => setTo(d.value)} onKeyDown={(e) => { if (e.key === 'Enter') void go(); }} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={onCancel} disabled={busy}>Cancel</Button>
            <Button appearance="primary" icon={<Rename20Regular />} disabled={!ok || busy} onClick={() => void go()}>{busy ? 'Renaming…' : 'Rename'}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/**
 * Board browser: every board of the project as a card with a live preview. Search names and the text inside boards,
 * sort, resize the cards, and open, quick-look, duplicate, export, rename or delete. Fills its nearest positioned
 * ancestor; Esc clears the search, then closes.
 */
export default function BoardBrowser({ project, current, theme, onOpen, onClose, notify, getApi, onBoardsChanged, className, style }: BoardBrowserProps) {
  const s = useStyles();
  const [rows, setRows] = useState<ListedBoard[] | null>(null);
  const [listError, setListError] = useState('');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [prefs, setPrefsState] = useState(loadPrefs);
  const [loader, setLoader] = useState<BoardLoader<BoardScene> | null>(null);
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [flash, setFlash] = useState<Record<string, true>>({});
  const [dialog, setDialog] = useState<{ type: 'delete' | 'rename'; name: string } | null>(null);
  const [look, setLook] = useState<string | null>(null);
  const [ctx, setCtx] = useState<{ name: string; target: PositioningVirtualElement } | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const observer = useRef<IntersectionObserver | null>(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const prevStamps = useRef<Map<string, string> | null>(null);
  const focusAfter = useRef<{ name: string; until: number } | null>(null);
  const scrolledToCurrent = useRef(false);
  const projectName = project.split('/').filter(Boolean).pop() ?? project;
  const dark = theme === 'dark';

  const setPrefs = (p: Partial<Prefs>) => setPrefsState((cur) => { const next = { ...cur, ...p }; savePrefs(next); return next; });

  // One loader per project (created in an effect so StrictMode's double mount gets a live one).
  useEffect(() => {
    const l = new BoardLoader<BoardScene>({
      read: (name) => api<ReadResp>(`/api/boards/read?${qs({ project, name })}`),
      summarize: summarizeScene,
      thumbnail: async (scene, variant) => {
        const blob = await renderPreview(scene, { dark: variant === 'dark' });
        return blob ? blobToDataUrl(blob) : null;
      },
      pause,
    }, { content: contentCacheFor(project), thumbs: thumbCache }, () => setTick((n) => n + 1));
    setLoader(l);
    return () => l.dispose();
  }, [project]);

  // The board list: on open, on project change, and whenever something under docs/design changes on disk.
  const listSeq = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++listSeq.current; // only the newest answer counts (a slow one may belong to the previous project)
    try {
      const r = await api<{ boards: ListedBoard[] }>(`/api/boards?${qs({ project })}`);
      if (seq !== listSeq.current) return;
      setRows(r.boards);
      setListError('');
    } catch (e) {
      if (seq !== listSeq.current) return;
      setListError(messageOf(e));
      setRows((cur) => cur ?? []);
    }
  }, [project]);
  useEffect(() => {
    setRows(null); setBusy({}); setDialog(null); setLook(null); setCtx(null);
    prevStamps.current = null;
    scrolledToCurrent.current = false;
    void refresh();
  }, [refresh]);
  const designKey = useApp((st) => {
    const prefix = `${project}:docs/design/`;
    let k = '';
    for (const [key, v] of Object.entries(st.fileVersions)) if (key.startsWith(prefix)) k += `${key}=${v}|`;
    return k;
  });
  useEffect(() => {
    if (!designKey) return;
    const t = setTimeout(() => void refresh(), 250);
    return () => clearTimeout(t);
  }, [designKey, refresh]);

  const flashCards = useCallback((names: string[]) => {
    if (!names.length) return;
    setFlash((f) => { const n = { ...f }; for (const x of names) n[x] = true; return n; });
    setTimeout(() => setFlash((f) => { const n = { ...f }; for (const x of names) delete n[x]; return n; }), 2000);
  }, []);

  // Hand the list to the loader; boards that changed while the browser is open flash.
  useEffect(() => {
    if (!rows || !loader) return;
    const next = new Map(rows.map((r) => [r.name, stampOf(r)]));
    const prev = prevStamps.current;
    if (prev) flashCards(rows.filter((r) => prev.get(r.name) !== next.get(r.name)).map((r) => r.name));
    prevStamps.current = next;
    loader.setRows(rows);
  }, [rows, loader, flashCards]);
  useEffect(() => { loader?.setVariant(theme); }, [loader, theme]);

  // Previews only for cards on screen (plus a margin), via one IntersectionObserver.
  const register = useCallback((name: string, el: HTMLElement | null) => {
    const prev = cardEls.current.get(name);
    if (prev && prev !== el) {
      observer.current?.unobserve(prev);
      cardEls.current.delete(name);
      loaderRef.current?.setVisible(name, false);
    }
    if (el && prev !== el) {
      cardEls.current.set(name, el);
      if (observer.current) observer.current.observe(el);
      else if (typeof IntersectionObserver === 'undefined') loaderRef.current?.setVisible(name, true);
    }
  }, []);
  useEffect(() => {
    if (!loader) return;
    if (typeof IntersectionObserver === 'undefined') {
      for (const n of cardEls.current.keys()) loader.setVisible(n, true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const name = (e.target as HTMLElement).dataset.board;
        if (name !== undefined) loader.setVisible(name, e.isIntersecting);
      }
    }, { root: scrollRef.current, rootMargin: '400px 0px' });
    observer.current = io;
    for (const el of cardEls.current.values()) io.observe(el);
    return () => { io.disconnect(); if (observer.current === io) observer.current = null; };
  }, [loader]);

  // Search (names and text inside boards) and sort.
  const terms = useMemo(() => parseQuery(deferredQuery), [deferredQuery]);
  const termsKey = terms.join('\u0000');
  useEffect(() => { loader?.setReadAll(terms.length > 0); }, [loader, terms.length]);
  const matchMemo = useRef(new Map<string, { content?: BoardContent; termsKey: string; match: BoardMatch | null }>());
  const shown = (() => {
    if (!rows) return [];
    const out: Array<ListedBoard & { row: ListedBoard; match: BoardMatch }> = [];
    for (const row of rows) {
      let match: BoardMatch | null = NO_SEARCH;
      if (terms.length) {
        const content = loader?.content(row.name);
        const memo = matchMemo.current.get(row.name);
        if (memo && memo.content === content && memo.termsKey === termsKey) match = memo.match;
        else {
          match = matchBoard(row.name, content?.summary?.texts ?? [], terms);
          matchMemo.current.set(row.name, { content, termsKey, match });
        }
      }
      if (match) out.push({ ...row, row, match });
    }
    return sortBoards(out, prefs.sort, (n) => loader?.content(n)?.summary?.elements);
  })();
  const shownNames = shown.map((x) => x.name);
  const orderKey = shownNames.join('\u0000');
  useEffect(() => { loader?.setOrder(orderKey ? orderKey.split('\u0000') : []); }, [loader, orderKey]);

  // Bring a just-created or renamed board, or (once) the open board, into view. Quick look closes if its board goes.
  useEffect(() => {
    const want = focusAfter.current;
    if (want && Date.now() > want.until) focusAfter.current = null; // never showed up (e.g. hidden by the search)
    else if (want) {
      const el = cardEls.current.get(want.name);
      if (el) { focusAfter.current = null; el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus({ preventScroll: true }); flashCards([want.name]); }
    } else if (!scrolledToCurrent.current && current && rows?.length) {
      scrolledToCurrent.current = true;
      cardEls.current.get(current)?.scrollIntoView({ block: 'nearest' });
    }
    if (look && rows && !shownNames.includes(look)) setLook(null);
  });
  const showSoon = (name: string) => { focusAfter.current = { name, until: Date.now() + 8000 }; };

  useEffect(() => { searchRef.current?.focus(); }, []);

  // Actions -----------------------------------------------------------------------------------------------------------

  const getScene = useCallback(async (name: string): Promise<BoardScene> => {
    const editor = name === current ? getApi?.() : null;
    if (editor) return sceneFromEditor(editor);
    return (await api<ReadResp>(`/api/boards/read?${qs({ project, name })}`)).scene;
  }, [project, current, getApi]);

  const withBusy = async (name: string, label: string, fn: () => Promise<void>, failure: string) => {
    setBusy((b) => ({ ...b, [name]: label }));
    try { await fn(); } catch (e) { notify(`${failure}: ${messageOf(e)}`, 'error'); } finally {
      setBusy((b) => { const n = { ...b }; delete n[name]; return n; });
    }
  };

  const duplicate = (name: string) => withBusy(name, 'Duplicating…', async () => {
    const scene = await getScene(name);
    const taken = new Set((rows ?? []).map((r) => r.name));
    let target = '';
    let hash = '';
    for (let attempt = 0; attempt < 8 && !hash; attempt++) {
      target = nextCopyName(name, taken);
      try {
        hash = (await api<{ hash: string }>('/api/boards/create', { body: { project, name: target, template: 'blank' } })).hash;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) { taken.add(target); continue; } // taken meanwhile: next number
        throw e;
      }
    }
    if (!hash) throw new Error('no free name for the copy');
    try {
      await api('/api/boards/write', { method: 'PUT', body: { project, name: target, scene, baseHash: hash } });
    } catch (e) {
      await api(`/api/boards?${qs({ project, name: target })}`, { method: 'DELETE' }).catch(() => undefined); // no empty leftover
      throw e;
    }
    showSoon(target);
    notify(`Duplicated “${name}” as “${target}”`, 'success');
    onBoardsChanged?.({ type: 'created', name: target });
    await refresh();
  }, `Could not duplicate “${name}”`);

  const exportAs = (name: string, kind: ExportKind) => {
    if (kind === 'copy-png') {
      // Give the clipboard the pending image right away, inside the click, so the browser keeps the permission.
      const png = getScene(name).then((sc) => exportScenePng(sc, { scale: 2 }));
      png.catch(() => undefined); // its failure is reported through the clipboard write below
      return withBusy(name, 'Copying…', async () => {
        await copyImageToClipboard(png);
        notify(`Copied “${name}” to the clipboard as an image`, 'success');
      }, `Could not copy “${name}”`);
    }
    return withBusy(name, 'Exporting…', async () => {
      const sc = await getScene(name);
      let blob: Blob;
      let file: string;
      if (kind === 'png' || kind === 'png-dark') {
        blob = await exportScenePng(sc, { dark: kind === 'png-dark', scale: 2 });
        file = safeFileName(name, 'png', kind === 'png-dark' ? 'dark' : undefined);
      } else if (kind === 'svg' || kind === 'svg-dark') {
        blob = await exportSceneSvg(sc, { dark: kind === 'svg-dark' });
        file = safeFileName(name, 'svg', kind === 'svg-dark' ? 'dark' : undefined);
      } else {
        blob = exportSceneJson(sc);
        file = safeFileName(name, 'excalidraw');
      }
      downloadBlob(blob, file);
      notify(`Downloaded ${file}`, 'success');
    }, `Could not export “${name}”`);
  };

  const remove = async (name: string) => {
    await withBusy(name, 'Deleting…', async () => {
      await api(`/api/boards?${qs({ project, name })}`, { method: 'DELETE' });
      setRows((cur) => cur?.filter((r) => r.name !== name) ?? cur);
      notify(`Deleted “${name}”. Its version history is kept.`, 'success');
      onBoardsChanged?.({ type: 'deleted', name });
      void refresh();
    }, `Could not delete “${name}”`);
    setDialog(null);
  };

  const rename = async (name: string, to: string) => {
    await api('/api/boards/rename', { body: { project, name, to } });
    setDialog(null);
    showSoon(to);
    notify(`Renamed “${name}” to “${to}”`, 'success');
    onBoardsChanged?.({ type: 'renamed', name, to });
    await refresh();
  };

  const open = (name: string) => { onOpen(name); onClose(); };

  const moveFocus = (from: HTMLElement, key: string) => {
    const cards = Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-board]') ?? []);
    const i = cards.indexOf(from);
    if (i < 0 || !cards.length) return;
    const cols = Math.max(1, cards.filter((c) => Math.abs(c.offsetTop - cards[0].offsetTop) < 2).length);
    const j = key === 'ArrowLeft' ? i - 1 : key === 'ArrowRight' ? i + 1 : key === 'ArrowUp' ? i - cols : key === 'ArrowDown' ? i + cols : key === 'Home' ? 0 : cards.length - 1;
    const to = cards[Math.min(cards.length - 1, Math.max(0, j))];
    to.focus({ preventScroll: true });
    to.scrollIntoView({ block: 'nearest' });
  };

  // Cards get one stable callback; it always runs the latest handlers.
  const handlers = useRef<OnAct>(() => undefined);
  handlers.current = (name, a) => {
    switch (a.type) {
      case 'open': open(name); break;
      case 'preview': setLook(name); break;
      case 'duplicate': void duplicate(name); break;
      case 'export': void exportAs(name, a.kind); break;
      case 'delete': setDialog({ type: 'delete', name }); break;
      case 'rename':
        if (name === current) notify('Rename the open board with Rename in the toolbar.', 'info');
        else setDialog({ type: 'rename', name });
        break;
      case 'copy-path':
        copyText(`docs/design/${name}.excalidraw`).then(() => notify(`Copied docs/design/${name}.excalidraw`, 'success'), (e: unknown) => notify(messageOf(e), 'error'));
        break;
      case 'draw': loader?.drawLarge(name); break;
      case 'context': setCtx({ name, target: virtualAt(a.x, a.y) }); break;
      case 'move': moveFocus(a.from, a.key); break;
    }
  };
  const act = useCallback<OnAct>((name, a) => handlers.current(name, a), []);

  const onRootKey = (e: KeyboardEvent<HTMLElement>) => {
    if (!rootRef.current?.contains(e.target as Node)) return; // menus and dialogs live in portals and handle their own keys
    if (e.key === 'Escape') {
      if (e.defaultPrevented) return; // a control (dropdown, menu) used it
      e.preventDefault(); e.stopPropagation();
      if (query) { setQuery(''); searchRef.current?.focus(); } else onClose();
      return;
    }
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"], [role="combobox"]')) return;
    if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
      e.preventDefault(); e.stopPropagation();
      searchRef.current?.focus(); searchRef.current?.select();
    } else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Type anywhere to search: focus moves to the search box and the key lands there (and is not a global shortcut).
      e.stopPropagation();
      searchRef.current?.focus();
    }
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && shown.length && terms.length) { e.preventDefault(); open(shown[0].name); }
    if (e.key === 'ArrowDown') {
      const first = gridRef.current?.querySelector<HTMLElement>('[data-board]');
      if (first) { e.preventDefault(); first.focus(); }
    }
  };

  // Render ------------------------------------------------------------------------------------------------------------

  const total = rows?.reduce((n, r) => n + r.size, 0) ?? 0;
  const pending = terms.length && loader ? loader.pending() : 0;
  const ctxCurrent = ctx?.name === current;

  let body: ReactNode;
  if (rows === null) body = <div className={s.center}><Spinner label="Loading boards…" /></div>;
  else if (listError && !rows.length) {
    body = (
      <div className={s.center}>
        <MessageBar intent="error"><MessageBarBody>Could not list the boards: {listError}</MessageBarBody></MessageBar>
        <Button icon={<ArrowClockwise20Regular />} onClick={() => void refresh()}>Try again</Button>
      </div>
    );
  } else if (!rows.length) {
    body = (
      <div className={s.center}>
        <Board24Color />
        <Text weight="semibold" size={400}>No boards in {projectName} yet</Text>
        <Text>Boards are saved as <span className={s.code}>docs/design/&lt;name&gt;.excalidraw</span>. Create one with New board.</Text>
      </div>
    );
  } else if (!shown.length) {
    body = (
      <div className={s.center}>
        <Text weight="semibold" size={400}>No boards match “{query.trim()}”</Text>
        {pending > 0 ? <Spinner size="tiny" label={`Still searching inside ${plural(pending, 'board')}…`} /> : <Text>Names and the text on every board were searched.</Text>}
        <Button onClick={() => { setQuery(''); searchRef.current?.focus(); }}>Clear search</Button>
      </div>
    );
  } else {
    body = (
      <ul ref={gridRef} className={s.grid} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${prefs.card}px, 100%), 1fr))` }} aria-label="Boards">
        {shown.map((x) => {
          const t = loader?.thumb(x.name) ?? { state: 'loading' as const };
          return (
            <BoardCard
              key={x.name}
              row={x.row}
              content={loader?.content(x.name)}
              match={x.match}
              thumbState={t.state}
              thumbUrl={t.state === 'ready' ? t.url : undefined}
              thumbNote={t.state === 'error' ? t.error : t.state === 'large' ? t.elements.toLocaleString() : undefined}
              isCurrent={x.name === current}
              busy={busy[x.name]}
              flash={!!flash[x.name]}
              dark={dark}
              register={register}
              act={act}
            />
          );
        })}
      </ul>
    );
  }

  return (
    <section ref={rootRef} className={mergeClasses(s.root, className)} style={style} onKeyDown={onRootKey} aria-label={`Boards in ${projectName}`} data-testid="board-browser">
      <header className={s.header}>
        <div className={s.titleBox}>
          <Board24Color />
          <div className={s.titleText}>
            <Text weight="semibold" size={500}>Boards {rows && <Badge appearance="tint" color="brand">{rows.length}</Badge>}</Text>
            <span className={s.muted} title={`${project}/docs/design`}>{projectName} · docs/design{rows?.length ? ` · ${formatBytes(total)}` : ''}</span>
          </div>
        </div>
        <div className={s.tools}>
          <SearchBox
            ref={searchRef} className={s.search} value={query} placeholder="Search names and text on boards"
            title="Search board names and the text on every board. Press / to come back here; Enter opens the first match."
            onChange={(_, d) => setQuery(d.value)} onKeyDown={onSearchKey} aria-label="Search boards"
          />
          <Dropdown
            aria-label="Sort boards" style={{ minWidth: 150 }} value={SORTS.find((x) => x.id === prefs.sort)?.label ?? ''}
            selectedOptions={[prefs.sort]} onOptionSelect={(_, d) => { if (d.optionValue) setPrefs({ sort: d.optionValue as BoardSort }); }}
          >
            {SORTS.map((x) => <Option key={x.id} value={x.id}>{x.label}</Option>)}
          </Dropdown>
          <Tooltip content="Card size" relationship="label" withArrow>
            <div className={s.sizer}>
              <ZoomIn20Regular />
              <Slider aria-label="Card size" min={CARD_MIN} max={CARD_MAX} step={20} value={prefs.card} style={{ width: 110 }} onChange={(_, d) => setPrefs({ card: d.value })} />
            </div>
          </Tooltip>
          <Tooltip content="Refresh (reads every board again)" relationship="label" withArrow>
            <Button appearance="subtle" icon={<ArrowClockwise20Regular />} onClick={() => { loader?.retry(true); void refresh(); }} />
          </Tooltip>
          <Tooltip content="Close (Esc)" relationship="label" withArrow>
            <Button appearance="subtle" icon={<Dismiss20Regular />} onClick={onClose} />
          </Tooltip>
        </div>
      </header>
      {terms.length > 0 && rows && rows.length > 0 && (
        <div className={s.status} role="status">
          <span>{shown.length} of {plural(rows.length, 'board')} match</span>
          {pending > 0 && <Spinner size="extra-tiny" label={`searching inside ${plural(pending, 'more board')}…`} />}
          {shown.length > 0 && <span className={s.muted}>Enter opens the first one</span>}
        </div>
      )}
      {listError && !!rows?.length && (
        <MessageBar intent="warning"><MessageBarBody>Could not refresh the list: {listError}</MessageBarBody></MessageBar>
      )}
      <div ref={scrollRef} className={s.scroll}>{body}</div>

      {ctx && (
        <Menu open onOpenChange={(_, d) => { if (!d.open) setCtx(null); }} positioning={{ target: ctx.target, position: 'below', align: 'start', autoSize: true }}>
          <MenuPopover onKeyDown={stopEscape}>
            <MenuList>
              <MenuItem icon={<Open20Regular />} onClick={() => act(ctx.name, { type: 'open' })}>{ctxCurrent ? 'Back to it' : 'Open'}</MenuItem>
              <MenuItem icon={<Copy20Regular />} onClick={() => act(ctx.name, { type: 'duplicate' })}>Duplicate</MenuItem>
              <MenuDivider />
              <ExportItems go={(kind) => act(ctx.name, { type: 'export', kind })} />
              <MenuDivider />
              <MoreItems name={ctx.name} isCurrent={ctxCurrent} act={act} />
            </MenuList>
          </MenuPopover>
        </Menu>
      )}
      {look && shownNames.includes(look) && (
        <QuickLook
          names={shownNames} index={shownNames.indexOf(look)} theme={theme} current={current} getScene={getScene}
          contentOf={(n) => loader?.content(n)} onIndex={(i) => setLook(shownNames[i])} onOpen={open} onClose={() => setLook(null)}
        />
      )}
      {dialog?.type === 'delete' && (
        <DeleteDialog name={dialog.name} isCurrent={dialog.name === current} onCancel={() => setDialog(null)} onConfirm={() => remove(dialog.name)} />
      )}
      {dialog?.type === 'rename' && (
        <RenameDialog name={dialog.name} names={(rows ?? []).map((r) => r.name)} onCancel={() => setDialog(null)} onRename={(to) => rename(dialog.name, to)} />
      )}
    </section>
  );
}
