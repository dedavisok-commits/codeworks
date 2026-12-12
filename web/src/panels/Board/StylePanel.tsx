import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Button, Dropdown, Input, Option, Popover, PopoverSurface, PopoverTrigger, Slider, SpinButton, Text, Tooltip, makeStyles,
  mergeClasses, tokens,
} from '@fluentui/react-components';
import {
  AlignBottom20Regular, AlignCenterHorizontal20Regular, AlignCenterVertical20Regular, AlignLeft20Regular, AlignRight20Regular,
  AlignSpaceEvenlyHorizontal20Regular, AlignSpaceEvenlyVertical20Regular, AlignTop20Regular, ChevronDoubleDown20Regular,
  ChevronDoubleUp20Regular, ChevronDown20Regular, ChevronUp20Regular, Copy20Regular, Delete20Regular, Eyedropper20Regular,
  Group20Regular, GroupDismiss20Regular, Info16Regular, LockClosed20Regular, LockOpen20Regular, PaintBrush20Regular,
  PanelRightContract20Regular, TextAlignCenter20Regular, TextAlignLeft20Regular, TextAlignRight20Regular,
} from '@fluentui/react-icons';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { Arrowhead, FillStyle, StrokeStyle, TextAlign, VerticalAlign } from '@excalidraw/excalidraw/element/types';
import {
  ARROWHEADS, FONTS, FONT_SIZES, alignSelection, applyStyle, applyTextMetrics, byId, deleteSelection, distributeSelection,
  duplicateSelection, fontById, groupSelection, isText, liveSelection, readStyle, reorder, toggleLock, ungroupSelection, unlockAll,
  type Alignment, type El, type SelectionResult, type StylePatch, type StyleSummary, type TextMetrics,
} from './sceneOps';

/** Props every Design-board tool takes (the lead wires them from BoardEditor). */
export interface BoardToolProps {
  /** The live Excalidraw API, or null while the editor is loading. */
  getApi: () => ExcalidrawImperativeAPI | null;
  project: string;
  name: string;
  theme: 'dark' | 'light';
  tmux?: string;
  notify(msg: string, kind?: 'info' | 'error' | 'success'): void;
}

/* ------------------------------------------------------------------ shared plumbing (also used by the other tools) */

let xlibPromise: Promise<typeof import('@excalidraw/excalidraw')> | null = null;
/** The Excalidraw runtime, loaded on first use (it is already in memory whenever a board is open). */
export const loadExcalidraw = () => (xlibPromise ??= import('@excalidraw/excalidraw'));

export type Capture = 'IMMEDIATELY' | 'EVENTUALLY' | 'NEVER';
/** updateScene with plain partial appState; IMMEDIATELY = one undo step. */
export function applyScene(api: ExcalidrawImperativeAPI, scene: { elements?: readonly El[]; appState?: Partial<AppState> }, capture: Capture = 'IMMEDIATELY') {
  api.updateScene({ elements: scene.elements, appState: scene.appState as Pick<AppState, keyof AppState> | undefined, captureUpdate: capture });
}

/**
 * Follows the board: `select` runs (at most once per animation frame, or every `throttleMs`) whenever Excalidraw reports
 * a change, and the component re-renders only when the result differs (`equal`). Copes with the editor not being ready
 * yet and with it being replaced (another board opened): it re-attaches to whatever getApi() returns.
 */
export function useSceneSelector<T>(getApi: () => ExcalidrawImperativeAPI | null, select: (api: ExcalidrawImperativeAPI) => T, equal: (a: T, b: T) => boolean, throttleMs = 0): T | null {
  const ref = useRef({ getApi, select, equal });
  ref.current = { getApi, select, equal };
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let api: ExcalidrawImperativeAPI | null = null;
    let unsub: (() => void) | null = null;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const read = () => {
      raf = 0; timer = undefined; last = Date.now();
      if (!api) return;
      let next: T;
      try { next = ref.current.select(api); } catch { return; }
      setValue((prev) => (prev !== null && ref.current.equal(prev, next) ? prev : next));
    };
    const schedule = () => {
      if (raf || timer) return;
      const wait = throttleMs - (Date.now() - last);
      if (wait > 0) timer = setTimeout(() => { raf = requestAnimationFrame(read); }, wait);
      else raf = requestAnimationFrame(read);
    };
    const attach = () => {
      const a = ref.current.getApi();
      if (a === api) return;
      unsub?.(); unsub = null; api = a;
      if (a) { unsub = a.onChange(schedule); read(); } else setValue(null);
    };
    attach();
    const poll = setInterval(attach, 500);
    return () => { clearInterval(poll); unsub?.(); if (raf) cancelAnimationFrame(raf); if (timer) clearTimeout(timer); };
  }, [throttleMs]);
  return value;
}

/** Keys typed into our inputs must not reach Excalidraw's shortcuts (Escape still closes popovers). */
export const stopKeys = (e: React.KeyboardEvent) => { if (e.key !== 'Escape') e.stopPropagation(); };

const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' ', 'Home', 'End', 'PageUp', 'PageDown']);
/**
 * For a tool's root element. A tool may sit inside Excalidraw's container, whose keydown handler would otherwise also
 * act on keys meant for our controls: typing in a field, or arrows / Enter / Space on a button or dropdown (which would
 * nudge the selection or start editing it). Shortcuts such as Delete or Ctrl+Z still reach the board.
 */
export function guardKeys(e: React.KeyboardEvent) {
  const t = e.target as HTMLElement;
  const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable;
  if (typing) { if (e.key !== 'Escape') e.stopPropagation(); return; }
  if (NAV_KEYS.has(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
}

const lsGet = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } };

/* ------------------------------------------------------------------ colours */

const STROKE_PICKS = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00'];
const BG_PICKS = ['transparent', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99'];
/** Excalidraw's palette (open-color shades 0/2/4/6/8, radix bronze), one column per hue. */
const HUES: ReadonlyArray<[string, string[]]> = [
  ['gray', ['#f8f9fa', '#e9ecef', '#ced4da', '#868e96', '#343a40']],
  ['red', ['#fff5f5', '#ffc9c9', '#ff8787', '#fa5252', '#e03131']],
  ['pink', ['#fff0f6', '#fcc2d7', '#f783ac', '#e64980', '#c2255c']],
  ['grape', ['#f8f0fc', '#eebefa', '#da77f2', '#be4bdb', '#9c36b5']],
  ['violet', ['#f3f0ff', '#d0bfff', '#9775fa', '#7950f2', '#6741d9']],
  ['blue', ['#e7f5ff', '#a5d8ff', '#4dabf7', '#228be6', '#1971c2']],
  ['cyan', ['#e3fafc', '#99e9f2', '#3bc9db', '#15aabf', '#0c8599']],
  ['teal', ['#e6fcf5', '#96f2d7', '#38d9a9', '#12b886', '#099268']],
  ['green', ['#ebfbee', '#b2f2bb', '#69db7c', '#40c057', '#2f9e44']],
  ['yellow', ['#fff9db', '#ffec99', '#ffd43b', '#fab005', '#f08c00']],
  ['orange', ['#fff4e6', '#ffd8a8', '#ffa94d', '#fd7e14', '#e8590c']],
  ['bronze', ['#f8f1ee', '#eaddd7', '#d2bab0', '#a18072', '#846358']],
];
const NAMED: Record<string, string> = { transparent: 'Transparent', '#ffffff': 'White', '#1e1e1e': 'Black' };
for (const [hue, shades] of HUES) shades.forEach((c, i) => { NAMED[c] ??= `${hue[0].toUpperCase()}${hue.slice(1)} ${i + 1}`; });
const colorName = (c: string) => NAMED[c.toLowerCase()] ?? c;
/** In dark mode Excalidraw draws the board through this filter (and shows its own swatches through it too). */
const THEME_FILTER = 'invert(93%) hue-rotate(180deg)';
const DarkBoard = createContext(false);
/** Inline style that paints a swatch the way the colour will look on the board. */
const swatchStyle = (color: string, dark: boolean): React.CSSProperties => ({ ...(color === 'transparent' ? {} : { background: color }), ...(dark ? { filter: THEME_FILTER } : {}) });
const RECENT_KEY = 'cw-board-recent-colors';
const recentColors = (): string[] => { try { const v = JSON.parse(lsGet(RECENT_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 10) : []; } catch { return []; } };
const remember = (c: string) => { if (!NAMED[c.toLowerCase()]) lsSet(RECENT_KEY, JSON.stringify([c, ...recentColors().filter((x) => x !== c)].slice(0, 10))); };
/** "#abc" / "abc" / "#aabbcc" / "#aabbccdd" -> "#aabbcc..." (lower case), "transparent" stays; null if not a colour. */
export function normalizeColor(v: string): string | null {
  const s = v.trim().toLowerCase();
  if (s === 'transparent') return s;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return `#${h}`;
}

/* ------------------------------------------------------------------ small icons (20 px, currentColor) */

const Ico = ({ children, w = 1.6 }: { children: ReactNode; w?: number }) => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const ICONS = {
  hachure: <Ico><rect x="3" y="3" width="14" height="14" rx="2" /><path d="M3 9 9 3M3 15 15 3M7 17 17 7M13 17l4-4" strokeWidth="1.1" /></Ico>,
  'cross-hatch': <Ico><rect x="3" y="3" width="14" height="14" rx="2" /><path d="M3 9 9 3M3 15 15 3M7 17 17 7M9 17 3 11M15 17 3 5M17 13 7 3" strokeWidth="1.1" /></Ico>,
  solid: <Ico><rect x="3" y="3" width="14" height="14" rx="2" fill="currentColor" /></Ico>,
  zigzag: <Ico><rect x="3" y="3" width="14" height="14" rx="2" /><path d="m5 8 2.5-2.5L10 8l2.5-2.5L15 8M5 14l2.5-2.5L10 14l2.5-2.5L15 14" strokeWidth="1.1" /></Ico>,
  w1: <Ico w={1}><path d="M3 10h14" /></Ico>,
  w2: <Ico w={2.4}><path d="M3 10h14" /></Ico>,
  w4: <Ico w={4.2}><path d="M3 10h14" /></Ico>,
  solidLine: <Ico w={2}><path d="M3 10h14" /></Ico>,
  dashed: <Ico w={2}><path d="M3 10h14" strokeDasharray="4 3" strokeLinecap="butt" /></Ico>,
  dotted: <Ico w={2}><path d="M3 10h14" strokeDasharray="0.1 3.4" /></Ico>,
  architect: <Ico><path d="M3 15Q10 2 17 15" /></Ico>,
  artist: <Ico><path d="M3 15Q10 2 17 15" /><path d="M4 14.5Q10 4 16.5 15.5" strokeWidth="1" /></Ico>,
  cartoonist: <Ico><path d="M3 15q2-9 5-7t4-3 5 10" /><path d="M3.5 14q3-8 5-6.5t3.5-2.5 4.5 9.5" strokeWidth="1" /></Ico>,
  sharp: <Ico><path d="M4 16V4h12" /></Ico>,
  round: <Ico><path d="M4 16v-6a6 6 0 0 1 6-6h6" /></Ico>,
  arrowSharp: <Ico><path d="M3 16 9 7l8 3" /><path d="m13.5 7.2 3.5 2.8-4.4 1" /></Ico>,
  arrowRound: <Ico><path d="M3 16C4 8 11 5 17 8" /><path d="m13 5.2 4 2.8-4.2 2" /></Ico>,
  arrowElbow: <Ico><path d="M3 16V9h14" /><path d="m14 6 3 3-3 3" /></Ico>,
  vTop: <Ico><rect x="3" y="3" width="14" height="14" rx="2" /><path d="M6 6.5h8M6 9h5" /></Ico>,
  vMiddle: <Ico><rect x="3" y="3" width="14" height="14" rx="2" /><path d="M6 8.8h8M6 11.2h5" /></Ico>,
  vBottom: <Ico><rect x="3" y="3" width="14" height="14" rx="2" /><path d="M6 11h8M6 13.5h5" /></Ico>,
};
const HEAD_PATHS: Record<string, ReactNode> = {
  arrow: <path d="m12 6 5 4-5 4" />,
  triangle: <path d="m12 6 5 4-5 4z" fill="currentColor" />,
  triangle_outline: <path d="m12 6 5 4-5 4z" />,
  bar: <path d="M17 5v10" />,
  dot: <circle cx="16" cy="10" r="2" fill="currentColor" />,
  circle: <circle cx="14.5" cy="10" r="3" fill="currentColor" />,
  circle_outline: <circle cx="14.5" cy="10" r="3" />,
  diamond: <path d="m17 10-3-3-3 3 3 3z" fill="currentColor" />,
  diamond_outline: <path d="m17 10-3-3-3 3 3 3z" />,
  crowfoot_one: <path d="M14 5v10" />,
  crowfoot_many: <path d="m12 10 5-5M12 10h5M12 10l5 5" />,
  crowfoot_one_or_many: <path d="m12 10 5-5M12 10h5M12 10l5 5M10.5 5v10" />,
};
const HeadIcon = ({ head, flip }: { head: Arrowhead | null; flip?: boolean }) => (
  <span style={{ display: 'inline-flex', transform: flip ? 'scaleX(-1)' : undefined }}>
    <Ico><path d={head && head !== 'bar' && head !== 'crowfoot_one' ? 'M3 10h9' : 'M3 10h14'} />{head ? HEAD_PATHS[head] : null}</Ico>
  </span>
);

/* ------------------------------------------------------------------ styles */

const useStyles = makeStyles({
  root: {
    width: '256px', maxHeight: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
    background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge, boxShadow: tokens.shadow16, overflow: 'hidden', fontSize: tokens.fontSizeBase200,
  },
  rootCollapsed: { width: 'auto' },
  header: {
    display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 4px 4px 10px', minHeight: '36px', boxSizing: 'border-box',
    background: tokens.colorNeutralBackground2, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  title: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase300, whiteSpace: 'nowrap' },
  count: { color: tokens.colorNeutralForeground2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1, minWidth: 0 },
  body: { overflowY: 'auto', overflowX: 'hidden', padding: '8px 10px 12px', display: 'grid', gap: '10px', alignContent: 'start' },
  section: { display: 'grid', gap: '4px' },
  label: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', fontSize: '12px', fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground2 },
  note: { fontWeight: tokens.fontWeightRegular, color: tokens.colorNeutralForeground2, fontStyle: 'italic' },
  row: { display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' },
  seg: { minWidth: '34px', height: '30px', padding: '0 6px' },
  segOn: {
    background: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1, border: `1px solid ${tokens.colorBrandStroke1}`,
    ':hover': { background: tokens.colorBrandBackground2Hover, color: tokens.colorBrandForeground1 },
  },
  swatch: {
    width: '24px', height: '24px', minWidth: '24px', padding: 0, borderRadius: '6px', cursor: 'pointer', boxSizing: 'border-box',
    border: `1px solid ${tokens.colorNeutralStroke1}`, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  swatchSmall: { width: '20px', height: '20px', minWidth: '20px', borderRadius: '4px' },
  swatchOn: { outline: `2px solid ${tokens.colorBrandStroke1}`, outlineOffset: '2px' },
  checker: { backgroundImage: 'conic-gradient(#c8c8c8 25%, #ffffff 0 50%, #c8c8c8 0 75%, #ffffff 0)', backgroundSize: '10px 10px' },
  more: { minWidth: '30px', height: '26px', padding: '0 4px', gap: '4px' },
  palette: { display: 'grid', gap: '10px', width: '300px' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(12, 20px)', gap: '4px' },
  hint: {
    display: 'flex', gap: '6px', alignItems: 'flex-start', padding: '6px 8px', borderRadius: tokens.borderRadiusMedium,
    background: tokens.colorBrandBackground2, color: tokens.colorNeutralForeground1, lineHeight: '1.35',
  },
  muted: { color: tokens.colorNeutralForeground2 },
  divider: { height: '1px', background: tokens.colorNeutralStroke2, margin: '2px 0' },
  danger: { color: tokens.colorPaletteRedForeground1 },
  dropdown: { minWidth: 0, width: '100%' },
  collapsedBody: { display: 'grid', gap: '6px', padding: '6px', justifyItems: 'center' },
});

/* ------------------------------------------------------------------ building blocks */

function Section({ label, note, children }: { label: string; note?: string | null; children: ReactNode }) {
  const s = useStyles();
  return (
    <div className={s.section} role="group" aria-label={label}>
      <div className={s.label}><span>{label}</span>{note ? <span className={s.note}>{note}</span> : null}</div>
      {children}
    </div>
  );
}

interface SegOption<V> { value: V; label: string; icon: JSX.Element; hint?: string }
/** A row of icon toggle buttons; the current value is highlighted (none when mixed). */
function Seg<V>({ options, value, onPick, label }: { options: ReadonlyArray<SegOption<V>>; value: V | null; onPick: (v: V) => void; label: string }) {
  const s = useStyles();
  return (
    <div className={s.row} role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const on = value !== null && JSON.stringify(o.value) === JSON.stringify(value);
        return (
          <Tooltip key={o.label} content={o.hint ?? o.label} relationship="label" withArrow>
            <Button size="small" appearance="subtle" role="radio" aria-checked={on} className={mergeClasses(s.seg, on && s.segOn)} icon={o.icon} onClick={() => onPick(o.value)} />
          </Tooltip>
        );
      })}
    </div>
  );
}

function Swatch({ color, on, small, onPick }: { color: string; on: boolean; small?: boolean; onPick: (c: string) => void }) {
  const s = useStyles();
  const dark = useContext(DarkBoard);
  return (
    <Tooltip content={`${colorName(color)}${color.startsWith('#') ? ` (${color})` : ''}`} relationship="label" withArrow>
      <button type="button" aria-pressed={on} className={mergeClasses(s.swatch, small && s.swatchSmall, on && s.swatchOn, color === 'transparent' && s.checker)}
        style={swatchStyle(color, dark)} onClick={() => onPick(color)} />
    </Tooltip>
  );
}

/** Top picks, plus a popover with the full palette, recent colours, a hex field and the screen eyedropper. */
function ColorPicker({ label, value, picks, onPick, allowTransparent }: { label: string; value: string | null; picks: string[]; onPick: (c: string) => void; allowTransparent?: boolean }) {
  const s = useStyles();
  const dark = useContext(DarkBoard);
  const [open, setOpen] = useState(false);
  const [hex, setHex] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const cur = value?.toLowerCase() ?? null;
  const pick = (c: string) => { remember(c); onPick(c); };
  const fromHex = () => { const c = normalizeColor(hex); if (c && (c !== 'transparent' || allowTransparent)) { pick(c); setOpen(false); } };
  const EyeDropperCtor = (window as unknown as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
  const eyedrop = async () => {
    if (!EyeDropperCtor) return;
    setOpen(false);
    try { const r = await new EyeDropperCtor().open(); const c = normalizeColor(r.sRGBHex); if (c) pick(c); } catch { /* cancelled */ }
  };
  return (
    <div className={s.row}>
      {picks.map((c) => <Swatch key={c} color={c} on={cur === c} onPick={pick} />)}
      <Popover open={open} onOpenChange={(_, d) => { setOpen(d.open); if (d.open) { setHex(cur && cur !== 'transparent' ? cur : ''); setRecent(recentColors()); } }} positioning="below-end" withArrow trapFocus>
        <PopoverTrigger disableButtonEnhancement>
          <Tooltip content={`More ${label.toLowerCase()} colours`} relationship="label" withArrow>
            <Button size="small" appearance="outline" className={s.more}>
              <span aria-hidden="true" className={mergeClasses(s.swatch, s.swatchSmall, cur === 'transparent' && s.checker)} style={cur ? swatchStyle(cur, dark) : undefined} />
            </Button>
          </Tooltip>
        </PopoverTrigger>
        <PopoverSurface aria-label={`${label} colour`} onKeyDown={stopKeys}>
          <div className={s.palette}>
            <div className={s.row}>
              {allowTransparent && <Swatch small color="transparent" on={cur === 'transparent'} onPick={(c) => { pick(c); setOpen(false); }} />}
              {['#ffffff', '#1e1e1e'].map((c) => <Swatch key={c} small color={c} on={cur === c} onPick={(x) => { pick(x); setOpen(false); }} />)}
            </div>
            <div className={s.grid} role="grid" aria-label="Palette">
              {[0, 1, 2, 3, 4].flatMap((shade) => HUES.map(([hue, shades]) => (
                <Swatch key={`${hue}${shade}`} small color={shades[shade]} on={cur === shades[shade]} onPick={(x) => { pick(x); setOpen(false); }} />
              )))}
            </div>
            {recent.length > 0 && (
              <div className={s.section}>
                <span className={s.muted}>Recent</span>
                <div className={s.row}>{recent.map((c) => <Swatch key={c} small color={c} on={cur === c} onPick={(x) => { pick(x); setOpen(false); }} />)}</div>
              </div>
            )}
            <div className={s.row} style={{ flexWrap: 'nowrap' }}>
              <Input size="small" aria-label="Hex colour" placeholder="#1971c2" value={hex} onChange={(_, d) => setHex(d.value)} onKeyDown={(e) => { stopKeys(e); if (e.key === 'Enter') fromHex(); }} style={{ flex: 1, minWidth: 0 }} />
              <Button size="small" appearance="primary" disabled={!normalizeColor(hex)} onClick={fromHex}>Use</Button>
              {EyeDropperCtor && (
                <Tooltip content="Pick a colour from the screen" relationship="label" withArrow>
                  <Button size="small" icon={<Eyedropper20Regular />} onClick={() => void eyedrop()} />
                </Tooltip>
              )}
            </div>
          </div>
        </PopoverSurface>
      </Popover>
    </div>
  );
}

function ActionButton({ label, keys, icon, disabled, danger, onClick }: { label: string; keys?: string; icon: JSX.Element; disabled?: boolean; danger?: boolean; onClick: () => void }) {
  const s = useStyles();
  return (
    <Tooltip content={keys ? `${label} (${keys})` : label} relationship="label" withArrow>
      <Button size="small" appearance="subtle" className={mergeClasses(s.seg, danger && s.danger)} icon={icon} disabled={disabled} onClick={onClick} />
    </Tooltip>
  );
}

/* ------------------------------------------------------------------ text measuring (Excalidraw's own) */

const FONT_LOAD_TIMEOUT = 2500;
/** Waits (briefly) for the fonts the text will use, so the measurement uses the real glyphs. */
async function ensureFonts(texts: El[]) {
  if (!document.fonts?.load) return;
  const wanted = new Map<string, string>();
  for (const t of texts) {
    if (!isText(t)) continue;
    const f = fontById(t.fontFamily);
    const key = f ? `${t.fontSize}px "${f.css}"` : '';
    if (f) wanted.set(key, ((wanted.get(key) ?? '') + t.text).slice(0, 200));
  }
  await Promise.race([
    Promise.all([...wanted].map(([font, sample]) => document.fonts.load(font, sample || 'Ag').catch(() => []))),
    new Promise((r) => setTimeout(r, FONT_LOAD_TIMEOUT)),
  ]);
}

const CONTAINERS = new Set(['rectangle', 'ellipse', 'diamond']);
const PAD = 5; // Excalidraw's BOUND_TEXT_PADDING

/** Measures text the way Excalidraw does: through convertToExcalidrawElements (its text layout), never by guessing. */
export async function measureTexts(elements: readonly El[], ids: readonly string[]): Promise<Map<string, TextMetrics>> {
  const { convertToExcalidrawElements } = await loadExcalidraw();
  const map = byId(elements);
  const out = new Map<string, TextMetrics>();
  for (const id of ids) {
    const t = map.get(id);
    if (!t || !isText(t)) continue;
    const label = { text: t.originalText || t.text, fontSize: t.fontSize, fontFamily: t.fontFamily, textAlign: t.textAlign, verticalAlign: t.verticalAlign, lineHeight: t.lineHeight };
    try {
      if (t.containerId) {
        const c = map.get(t.containerId) as (El & { points?: unknown }) | undefined;
        if (!c || (!CONTAINERS.has(c.type) && c.type !== 'arrow')) continue;
        const skel = { type: c.type, x: c.x, y: c.y, width: c.width, height: c.height, angle: c.angle, roundness: c.roundness, strokeWidth: c.strokeWidth, ...(c.type === 'arrow' ? { points: c.points } : {}), label };
        const res = convertToExcalidrawElements([skel as never], { regenerateIds: true });
        const mt = res.find((e) => e.type === 'text') as (El & { text: string; lineHeight: number }) | undefined;
        const mc = res.find((e) => e.type !== 'text');
        if (mt) out.set(id, { text: mt.text, width: mt.width, height: mt.height, lineHeight: mt.lineHeight, x: mt.x, y: mt.y, container: mc && c.type !== 'arrow' ? { width: mc.width, height: mc.height } : null });
      } else if (!t.autoResize) {
        const res = convertToExcalidrawElements([{ type: 'rectangle', x: 0, y: 0, width: t.width + PAD * 2, height: 10, label } as never], { regenerateIds: true });
        const mt = res.find((e) => e.type === 'text') as (El & { text: string; lineHeight: number }) | undefined;
        if (mt) out.set(id, { text: mt.text, width: t.width, height: mt.height, lineHeight: mt.lineHeight });
      } else {
        const [mt] = convertToExcalidrawElements([{ type: 'text', x: 0, y: 0, text: label.text, fontSize: t.fontSize, fontFamily: t.fontFamily, lineHeight: t.lineHeight, textAlign: 'left', verticalAlign: 'top' } as never], { regenerateIds: true }) as unknown as Array<El & { text: string; lineHeight: number }>;
        if (mt) out.set(id, { text: mt.text, width: mt.width, height: mt.height, lineHeight: mt.lineHeight });
      }
    } catch { /* keep the old box rather than fail the whole change */ }
  }
  return out;
}

/* ------------------------------------------------------------------ the panel */

const OPEN_KEY = 'cw-board-style-open';
const sameSummary = (a: StyleSummary, b: StyleSummary) => JSON.stringify(a) === JSON.stringify(b);

export interface StylePanelProps extends BoardToolProps {
  /** Start collapsed (the open/closed choice is remembered per browser after that). */
  defaultCollapsed?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Always-visible style panel for the Design board. With a selection it edits those elements (Excalidraw's own rules for
 * which property applies to which shape, bound text included); with nothing selected it sets the style of the NEXT
 * shapes (appState.currentItem*). Also: layer order, align, distribute, group, lock, duplicate, delete.
 */
export default function StylePanel({ getApi, notify, theme, defaultCollapsed, className, style }: StylePanelProps) {
  const s = useStyles();
  const [open, setOpen] = useState(() => { const v = lsGet(OPEN_KEY); return v === null ? !defaultCollapsed : v === '1'; });
  const toggle = () => setOpen((o) => { lsSet(OPEN_KEY, o ? '0' : '1'); return !o; });
  const sum = useSceneSelector(getApi, (a) => readStyle(a.getSceneElementsIncludingDeleted(), a.getAppState()), sameSummary);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  useEffect(() => { void loadExcalidraw().catch(() => undefined); }, []);

  /** Applies a style patch to the selection (or the next-shape defaults), measuring text again when needed. Queued. */
  const applyPatch = useRef<(patch: StylePatch) => Promise<void>>(async () => undefined);
  const setStyle = useCallback((patch: StylePatch) => { chain.current = chain.current.then(() => applyPatch.current(patch)); return chain.current; }, []);
  applyPatch.current = async (patch: StylePatch) => {
    const a = getApi();
    if (!a) return;
    try {
      let els = a.getSceneElementsIncludingDeleted();
      let st = a.getAppState();
      let sel = liveSelection(els, st.selectedElementIds);
      if (sel.size && (patch.fontSize !== undefined || patch.fontFamily !== undefined)) {
        const preview = applyStyle(els, sel, patch).elements.filter((e) => isText(e) && !e.isDeleted);
        await ensureFonts(preview);
        els = a.getSceneElementsIncludingDeleted(); st = a.getAppState(); sel = liveSelection(els, st.selectedElementIds); // fresh after the wait
      }
      const r = applyStyle(els, sel, patch);
      let next = r.elements;
      if (r.remeasure.length) next = applyTextMetrics(next, byId(els), await measureTexts(next, r.remeasure), new Set(r.resized));
      if (r.changed) applyScene(a, { elements: next, appState: r.appState });
      else applyScene(a, { appState: r.appState }, 'EVENTUALLY');
    } catch (e) {
      notifyRef.current(`Could not change the style: ${(e as Error).message}`, 'error');
    }
  };

  /** Runs a scene operation on the selection; SelectionResult also sets the new selection. */
  const run = useCallback((what: string, op: (els: El[], sel: Set<string>, st: AppState) => El[] | SelectionResult | null, clearSelection = false) => {
    const a = getApi();
    if (!a) return;
    try {
      const els = a.getSceneElementsIncludingDeleted() as El[];
      const st = a.getAppState();
      const res = op(els, liveSelection(els, st.selectedElementIds), st);
      if (!res) return;
      if (Array.isArray(res)) {
        if (res.length === els.length && res.every((e, i) => e === els[i])) return;
        applyScene(a, { elements: res, appState: clearSelection ? { selectedElementIds: {}, selectedGroupIds: {} } : undefined });
      } else {
        applyScene(a, { elements: res.elements, appState: { selectedElementIds: res.selectedElementIds, selectedGroupIds: res.selectedGroupIds } });
      }
    } catch (e) {
      notifyRef.current(`${what} failed: ${(e as Error).message}`, 'error');
    }
  }, [getApi]);

  if (!open) {
    return (
      <div className={mergeClasses(s.root, s.rootCollapsed, className)} style={style} data-testid="board-style-panel" data-collapsed="true">
        <div className={s.collapsedBody}>
          <Tooltip content="Show the style panel" relationship="label" withArrow>
            <Button appearance="subtle" icon={<PaintBrush20Regular />} onClick={toggle} aria-expanded={false} />
          </Tooltip>
          {sum && sum.values.strokeColor && <span aria-hidden="true" className={mergeClasses(s.swatch, s.swatchSmall)} style={swatchStyle(sum.values.strokeColor, theme === 'dark')} />}
          {sum && sum.values.backgroundColor && <span aria-hidden="true" className={mergeClasses(s.swatch, s.swatchSmall, sum.values.backgroundColor === 'transparent' && s.checker)} style={swatchStyle(sum.values.backgroundColor, theme === 'dark')} />}
        </div>
      </div>
    );
  }

  const v = sum?.values;
  const ap = sum?.applies;
  const has = sum ? sum.count > 0 : false;
  const mixed = (k: keyof StyleSummary['mixed']) => (has && sum?.mixed[k] ? 'mixed' : null);
  const what = !sum ? 'Waiting for the board…' : has ? `${sum.count} selected` : sum.tool ? `New ${sum.tool === 'freedraw' ? 'drawings' : `${sum.tool}s`}` : 'New shapes';
  const nothingApplies = !!sum && Object.values(sum.applies).every((x) => !x);
  const offeredFamilies = FONTS.filter((f) => f.offered);
  const familyIsLegacy = v?.fontFamily != null && !offeredFamilies.some((f) => f.id === v.fontFamily);

  return (
    <DarkBoard.Provider value={theme === 'dark'}>
    <div className={mergeClasses(s.root, className)} style={style} data-testid="board-style-panel" onKeyDown={guardKeys}>
      <div className={s.header}>
        <PaintBrush20Regular aria-hidden="true" />
        <span className={s.title}>Style</span>
        <span className={s.count} aria-live="polite">{what}</span>
        <Tooltip content="Hide the style panel" relationship="label" withArrow>
          <Button size="small" appearance="subtle" icon={<PanelRightContract20Regular />} onClick={toggle} aria-expanded />
        </Tooltip>
      </div>
      {sum && v && ap && (
        <div className={s.body}>
          {!has && (
            <div className={s.hint} role="note">
              <Info16Regular style={{ flexShrink: 0, marginTop: 2 }} />
              <span>Nothing selected: these apply to new shapes{sum.tool ? ` (${sum.tool})` : ''}. Select shapes to change them.</span>
            </div>
          )}
          {nothingApplies && <Text className={s.muted}>{sum.hasFrame || sum.tool === 'frame' ? 'Frames have no style of their own.' : 'No style options for this.'}</Text>}

          {ap.strokeColor && (
            <Section label={sum.applies.fontSize && !sum.applies.strokeWidth ? 'Text colour' : 'Stroke'} note={mixed('strokeColor')}>
              <ColorPicker label="Stroke" value={v.strokeColor} picks={STROKE_PICKS} onPick={(c) => void setStyle({ strokeColor: c })} />
            </Section>
          )}
          {ap.backgroundColor && (
            <Section label="Background" note={mixed('backgroundColor')}>
              <ColorPicker label="Background" value={v.backgroundColor} picks={BG_PICKS} allowTransparent onPick={(c) => void setStyle({ backgroundColor: c })} />
            </Section>
          )}
          {ap.fillStyle && (
            <Section label="Fill" note={mixed('fillStyle')}>
              <Seg<FillStyle> label="Fill" value={v.fillStyle} onPick={(x) => void setStyle({ fillStyle: x })} options={[
                { value: 'hachure', label: 'Hachure', icon: ICONS.hachure }, { value: 'cross-hatch', label: 'Cross-hatch', icon: ICONS['cross-hatch'] },
                { value: 'solid', label: 'Solid', icon: ICONS.solid }, { value: 'zigzag', label: 'Zigzag', icon: ICONS.zigzag },
              ]} />
            </Section>
          )}
          {ap.strokeWidth && (
            <Section label="Stroke width" note={mixed('strokeWidth')}>
              <Seg<number> label="Stroke width" value={v.strokeWidth} onPick={(x) => void setStyle({ strokeWidth: x })} options={[
                { value: 1, label: 'Thin', icon: ICONS.w1 }, { value: 2, label: 'Bold', icon: ICONS.w2 }, { value: 4, label: 'Extra bold', icon: ICONS.w4 },
              ]} />
            </Section>
          )}
          {ap.strokeStyle && (
            <Section label="Stroke style" note={mixed('strokeStyle')}>
              <Seg<StrokeStyle> label="Stroke style" value={v.strokeStyle} onPick={(x) => void setStyle({ strokeStyle: x })} options={[
                { value: 'solid', label: 'Solid', icon: ICONS.solidLine }, { value: 'dashed', label: 'Dashed', icon: ICONS.dashed }, { value: 'dotted', label: 'Dotted', icon: ICONS.dotted },
              ]} />
            </Section>
          )}
          {ap.roughness && (
            <Section label="Sloppiness" note={mixed('roughness')}>
              <Seg<number> label="Sloppiness" value={v.roughness} onPick={(x) => void setStyle({ roughness: x })} options={[
                { value: 0, label: 'Architect', hint: 'Architect: clean lines', icon: ICONS.architect },
                { value: 1, label: 'Artist', hint: 'Artist: a little hand-drawn', icon: ICONS.artist },
                { value: 2, label: 'Cartoonist', hint: 'Cartoonist: very hand-drawn', icon: ICONS.cartoonist },
              ]} />
            </Section>
          )}
          {ap.roundness && (
            <Section label="Edges" note={mixed('roundness')}>
              <Seg<'sharp' | 'round'> label="Edges" value={v.roundness} onPick={(x) => void setStyle({ roundness: x })} options={[
                { value: 'sharp', label: 'Sharp', icon: ICONS.sharp }, { value: 'round', label: 'Round', icon: ICONS.round },
              ]} />
            </Section>
          )}
          {ap.arrowType && (
            <Section label="Arrow type" note={mixed('arrowType')}>
              <Seg<'sharp' | 'round' | 'elbow'> label="Arrow type" value={v.arrowType} onPick={(x) => {
                if (x === 'elbow' && sum.hasNonElbowArrow) notify('Existing arrows can\'t be turned into elbow arrows here: delete the arrow and draw it again. New arrows you draw now will be elbow arrows.', 'info');
                void setStyle({ arrowType: x });
              }} options={[
                { value: 'sharp', label: 'Sharp', icon: ICONS.arrowSharp }, { value: 'round', label: 'Curved', icon: ICONS.arrowRound },
                { value: 'elbow', label: 'Elbow', hint: 'Elbow (right angles)', icon: ICONS.arrowElbow },
              ]} />
            </Section>
          )}
          {(ap.startArrowhead || ap.endArrowhead) && (
            <Section label="Arrowheads">
              <div className={s.row} style={{ flexWrap: 'nowrap' }}>
                {(['startArrowhead', 'endArrowhead'] as const).map((k) => {
                  const cur = v[k];
                  const curLabel = mixed(k) ? 'Mixed' : ARROWHEADS.find((h) => h.value === cur)?.label ?? 'None';
                  return (
                    <Dropdown key={k} size="small" className={s.dropdown} aria-label={k === 'startArrowhead' ? 'Start arrowhead' : 'End arrowhead'}
                      button={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, overflow: 'hidden' }}><HeadIcon head={cur} flip={k === 'startArrowhead'} /><span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{curLabel}</span></span>}
                      selectedOptions={mixed(k) ? [] : [String(cur)]}
                      onOptionSelect={(_, d) => { const h = ARROWHEADS.find((x) => String(x.value) === d.optionValue); if (h) void setStyle({ [k]: h.value }); }}>
                      {ARROWHEADS.map((h) => (
                        <Option key={String(h.value)} value={String(h.value)} text={h.label}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><HeadIcon head={h.value} flip={k === 'startArrowhead'} />{h.label}</span>
                        </Option>
                      ))}
                    </Dropdown>
                  );
                })}
              </div>
            </Section>
          )}
          {ap.fontFamily && (
            <Section label="Font" note={mixed('fontFamily') ?? (familyIsLegacy ? fontById(v.fontFamily!)?.label ?? null : null)}>
              <div className={s.row}>
                {offeredFamilies.map((f) => {
                  const on = v.fontFamily === f.id;
                  return (
                    <Tooltip key={f.id} content={`${f.label} (${f.css})`} relationship="label" withArrow>
                      <Button size="small" appearance="subtle" aria-pressed={on} className={mergeClasses(s.seg, on && s.segOn)} style={{ fontFamily: `"${f.css}", ${tokens.fontFamilyBase}`, fontSize: 14 }} onClick={() => void setStyle({ fontFamily: f.id })}>
                        {f.id === 8 ? '</>' : 'Aa'}
                      </Button>
                    </Tooltip>
                  );
                })}
              </div>
            </Section>
          )}
          {ap.fontSize && (
            <Section label="Font size" note={mixed('fontSize')}>
              <div className={s.row}>
                {FONT_SIZES.map((f) => {
                  const on = v.fontSize === f.size;
                  return (
                    <Tooltip key={f.label} content={`${f.label}: ${f.size}px`} relationship="label" withArrow>
                      <Button size="small" appearance="subtle" aria-pressed={on} className={mergeClasses(s.seg, on && s.segOn)} onClick={() => void setStyle({ fontSize: f.size })}>{f.label}</Button>
                    </Tooltip>
                  );
                })}
                <SpinButton size="small" aria-label="Font size in pixels" min={4} max={400} step={2} value={v.fontSize ?? null} displayValue={v.fontSize == null ? '' : undefined}
                  style={{ width: 64 }} onKeyDown={stopKeys}
                  onChange={(_, d) => { const n = d.value ?? (d.displayValue ? Number(d.displayValue) : NaN); if (Number.isFinite(n) && n >= 4 && n <= 400) void setStyle({ fontSize: Math.round(n) }); }} />
              </div>
            </Section>
          )}
          {ap.textAlign && (
            <Section label="Text align" note={mixed('textAlign')}>
              <Seg<TextAlign> label="Text align" value={v.textAlign} onPick={(x) => void setStyle({ textAlign: x })} options={[
                { value: 'left', label: 'Left', icon: <TextAlignLeft20Regular /> }, { value: 'center', label: 'Centre', icon: <TextAlignCenter20Regular /> },
                { value: 'right', label: 'Right', icon: <TextAlignRight20Regular /> },
              ]} />
            </Section>
          )}
          {ap.verticalAlign && has && (
            <Section label="Text position in shape" note={mixed('verticalAlign')}>
              <Seg<VerticalAlign> label="Vertical alignment" value={v.verticalAlign} onPick={(x) => void setStyle({ verticalAlign: x })} options={[
                { value: 'top', label: 'Top', icon: ICONS.vTop }, { value: 'middle', label: 'Middle', icon: ICONS.vMiddle }, { value: 'bottom', label: 'Bottom', icon: ICONS.vBottom },
              ]} />
            </Section>
          )}
          {ap.opacity && (
            <Section label="Opacity" note={mixed('opacity') ?? `${v.opacity ?? 100}%`}>
              <Slider size="small" min={0} max={100} step={10} value={v.opacity ?? 100} aria-label="Opacity" onKeyDown={stopKeys}
                onChange={(_, d) => void setStyle({ opacity: d.value })} />
            </Section>
          )}

          {has && (
            <>
              <div className={s.divider} />
              <Section label="Layers">
                <div className={s.row}>
                  <ActionButton label="Send to back" keys="Ctrl+Shift+[" icon={<ChevronDoubleDown20Regular />} onClick={() => run('Send to back', (e, sel, st) => reorder(e, sel, 'back', st.editingGroupId))} />
                  <ActionButton label="Send backward" keys="Ctrl+[" icon={<ChevronDown20Regular />} onClick={() => run('Send backward', (e, sel, st) => reorder(e, sel, 'backward', st.editingGroupId))} />
                  <ActionButton label="Bring forward" keys="Ctrl+]" icon={<ChevronUp20Regular />} onClick={() => run('Bring forward', (e, sel, st) => reorder(e, sel, 'forward', st.editingGroupId))} />
                  <ActionButton label="Bring to front" keys="Ctrl+Shift+]" icon={<ChevronDoubleUp20Regular />} onClick={() => run('Bring to front', (e, sel, st) => reorder(e, sel, 'front', st.editingGroupId))} />
                </div>
              </Section>
              <Section label="Align" note={sum.units < 2 ? 'select 2 or more' : null}>
                <div className={s.row}>
                  {([
                    ['left', 'Align left', 'Ctrl+Shift+Left', <AlignLeft20Regular key="i" />], ['centerX', 'Centre horizontally', undefined, <AlignCenterHorizontal20Regular key="i" />],
                    ['right', 'Align right', 'Ctrl+Shift+Right', <AlignRight20Regular key="i" />], ['top', 'Align top', 'Ctrl+Shift+Up', <AlignTop20Regular key="i" />],
                    ['centerY', 'Centre vertically', undefined, <AlignCenterVertical20Regular key="i" />], ['bottom', 'Align bottom', 'Ctrl+Shift+Down', <AlignBottom20Regular key="i" />],
                  ] as Array<[Alignment, string, string | undefined, JSX.Element]>).map(([how, label, keys, icon]) => (
                    <ActionButton key={how} label={label} keys={keys} icon={icon} disabled={sum.units < 2} onClick={() => run(label, (e, sel, st) => alignSelection(e, sel, how, st.editingGroupId))} />
                  ))}
                </div>
              </Section>
              <Section label="Distribute" note={sum.units < 3 ? 'select 3 or more' : null}>
                <div className={s.row}>
                  <ActionButton label="Distribute horizontally" keys="Alt+H" icon={<AlignSpaceEvenlyHorizontal20Regular />} disabled={sum.units < 3} onClick={() => run('Distribute', (e, sel, st) => distributeSelection(e, sel, 'x', st.editingGroupId))} />
                  <ActionButton label="Distribute vertically" keys="Alt+V" icon={<AlignSpaceEvenlyVertical20Regular />} disabled={sum.units < 3} onClick={() => run('Distribute', (e, sel, st) => distributeSelection(e, sel, 'y', st.editingGroupId))} />
                </div>
              </Section>
              <Section label="Arrange">
                <div className={s.row}>
                  <ActionButton label="Group" keys="Ctrl+G" icon={<Group20Regular />} disabled={!sum.canGroup} onClick={() => run('Group', (e, sel, st) => groupSelection(e, sel, st.editingGroupId))} />
                  <ActionButton label="Ungroup" keys="Ctrl+Shift+G" icon={<GroupDismiss20Regular />} disabled={!sum.canUngroup} onClick={() => run('Ungroup', (e, sel, st) => ungroupSelection(e, sel, st.selectedGroupIds, st.editingGroupId))} />
                  <ActionButton label={sum.allLocked ? 'Unlock' : 'Lock'} keys="Ctrl+Shift+L" icon={sum.allLocked ? <LockOpen20Regular /> : <LockClosed20Regular />} onClick={() => run('Lock', (e, sel) => toggleLock(e, sel))} />
                  <ActionButton label="Duplicate" keys="Ctrl+D" icon={<Copy20Regular />} onClick={() => run('Duplicate', (e, sel, st) => duplicateSelection(e, sel, st.editingGroupId))} />
                  <ActionButton label="Delete" keys="Delete" danger icon={<Delete20Regular />} onClick={() => run('Delete', (e, sel) => deleteSelection(e, sel), true)} />
                </div>
              </Section>
            </>
          )}
          {sum.lockedInScene > 0 && (
            <Button size="small" appearance="secondary" icon={<LockOpen20Regular />} onClick={() => run('Unlock all', (e) => unlockAll(e))}>
              Unlock all ({sum.lockedInScene} locked)
            </Button>
          )}
        </div>
      )}
    </div>
    </DarkBoard.Provider>
  );
}
