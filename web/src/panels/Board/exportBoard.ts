/**
 * Design board helpers: search inside boards, copy and file names, sorting, PNG / SVG / .excalidraw export, thumbnails,
 * downloads, and the progressive loader the board browser uses to read many boards without stalling the page.
 *
 * Everything above "Export" is pure and has no runtime Excalidraw dependency (types only), so this module is cheap to
 * import and unit-tested in exportBoard.test.ts. The export functions load Excalidraw on first use (it is already
 * loaded whenever the editor is open).
 */
import type { NonDeletedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { recordCopy } from '../../lib/clipboard';

// ---------------------------------------------------------------------------------------------------------------------
// Scenes

/**
 * A board as stored on disk (docs/design/<name>.excalidraw) or taken from the live editor. Elements stay loose: files
 * written by Claude or older Excalidraw versions may lack fields; Excalidraw's restore() fills them in on export.
 */
export interface BoardScene {
  type?: string;
  version?: number;
  source?: string;
  elements: readonly unknown[];
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
}

/** The element fields this module reads. Everything else passes through untouched. */
interface LooseElement {
  id?: unknown; type?: unknown; isDeleted?: unknown; text?: unknown; originalText?: unknown;
  containerId?: unknown; name?: unknown; link?: unknown;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Elements that are drawn: objects not marked deleted. */
export function liveElements(scene: Pick<BoardScene, 'elements'> | null | undefined): LooseElement[] {
  const els: readonly unknown[] = Array.isArray(scene?.elements) ? scene.elements : [];
  return els.filter((e): e is LooseElement => !!e && typeof e === 'object' && (e as LooseElement).isDeleted !== true);
}

export type TextKind = 'text' | 'label' | 'frame' | 'link';
export interface TextItem { kind: TextKind; text: string }

/** Every searchable string on a board: free text, labels bound to shapes and arrows, frame names, element links. */
export function sceneTexts(scene: Pick<BoardScene, 'elements'> | null | undefined): TextItem[] {
  const out: TextItem[] = [];
  for (const e of liveElements(scene)) {
    if (e.type === 'text') {
      const t = str(e.originalText) || str(e.text); // originalText is what was typed; text has wrap line breaks added
      if (t.trim()) out.push({ kind: e.containerId ? 'label' : 'text', text: t });
    } else if ((e.type === 'frame' || e.type === 'magicframe') && str(e.name).trim()) {
      out.push({ kind: 'frame', text: str(e.name) });
    }
    const link = str(e.link).trim();
    if (link) out.push({ kind: 'link', text: link });
  }
  return out;
}

/** Element kinds as people say them; Excalidraw types map onto these. */
const KIND_OF: Record<string, string> = {
  rectangle: 'shape', diamond: 'shape', ellipse: 'shape', arrow: 'arrow', line: 'line', text: 'text', freedraw: 'drawing',
  image: 'image', frame: 'frame', magicframe: 'frame', embeddable: 'embed', iframe: 'embed',
};
const KIND_WORDS: Array<[string, string, string]> = [
  ['shape', 'shape', 'shapes'], ['arrow', 'arrow', 'arrows'], ['line', 'line', 'lines'], ['text', 'text', 'texts'],
  ['drawing', 'drawing', 'drawings'], ['image', 'image', 'images'], ['frame', 'frame', 'frames'], ['embed', 'embed', 'embeds'],
  ['other', 'other element', 'other elements'],
];

/** A searchable text with its folded form (see foldText) computed once when the board is read. */
export interface SearchText extends TextItem { folded: string }

export interface SceneSummary {
  /** Drawn elements; a label inside a shape counts as its own element, as in Excalidraw. */
  elements: number;
  /** Counts per kind: shape, arrow, line, text, drawing, image, frame, embed, other. */
  kinds: Record<string, number>;
  texts: SearchText[];
  /** The board's canvas color as saved (Excalidraw's default is white). */
  background: string;
}

export function sceneBackground(scene: Pick<BoardScene, 'appState'> | null | undefined): string {
  const c = scene?.appState?.viewBackgroundColor;
  return typeof c === 'string' && c.trim() ? c.trim() : '#ffffff';
}

export function summarizeScene(scene: BoardScene | null | undefined): SceneSummary {
  const live = liveElements(scene);
  const kinds: Record<string, number> = {};
  for (const e of live) {
    const k = KIND_OF[str(e.type)] ?? 'other';
    kinds[k] = (kinds[k] ?? 0) + 1;
  }
  return {
    elements: live.length,
    kinds,
    texts: sceneTexts(scene).map((t) => ({ ...t, folded: foldText(t.text).s })),
    background: sceneBackground(scene),
  };
}

/** '3 shapes, 2 arrows, 1 text'; '' for none. */
export function describeKinds(kinds: Record<string, number>): string {
  return KIND_WORDS.filter(([k]) => (kinds[k] ?? 0) > 0).map(([k, one, many]) => `${kinds[k]} ${kinds[k] === 1 ? one : many}`).join(', ');
}

// ---------------------------------------------------------------------------------------------------------------------
// Search

export interface Folded {
  /** Search form: compatibility-decomposed, accents dropped, lower case, every run of whitespace one space. */
  s: string;
  /** For each UTF-16 unit of s, where its source character starts / ends in the original string. */
  start: number[];
  end: number[];
}

const SPACE_RE = /\s/u;
const MARKS_RE = /\p{M}/gu;

/**
 * Fold a string for searching, keeping a map back to the original so matches can be highlighted in place.
 * 'Café   Ünïcode' -> 'cafe unicode'; full-width and ligature forms fold to plain letters ('ﬁ' -> 'fi').
 */
export function foldText(text: string): Folded {
  let s = '';
  const start: number[] = [];
  const end: number[] = [];
  let i = 0;
  let inSpace = false;
  for (const ch of text) {
    const j = i + ch.length;
    if (SPACE_RE.test(ch)) {
      if (inSpace) end[end.length - 1] = j; // the one space stands for the whole run
      else { s += ' '; start.push(i); end.push(j); inSpace = true; }
    } else {
      const f = ch.normalize('NFKD').replace(MARKS_RE, '').toLowerCase();
      if (f) {
        s += f;
        for (let k = 0; k < f.length; k++) { start.push(i); end.push(j); }
        inSpace = false;
      }
    }
    i = j;
  }
  return { s, start, end };
}

/** Search terms: words, or "quoted phrases" (straight or curly quotes), folded like foldText, duplicates dropped. */
export function parseQuery(query: string): string[] {
  const terms: string[] = [];
  for (const m of query.matchAll(/["“”]([^"“”]*)["“”]?|(\S+)/g)) {
    const t = foldText(m[1] ?? m[2] ?? '').s.trim();
    if (t && !terms.includes(t)) terms.push(t);
  }
  return terms;
}

export type TextRange = [start: number, end: number];

/** Sorted, with overlapping or touching ranges joined. */
export function mergeRanges(ranges: readonly TextRange[]): TextRange[] {
  const out: TextRange[] = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Where the (folded) terms occur in text, as merged ranges of the original string; found[i] tells whether terms[i] occurs. */
export function findTerms(text: string, terms: readonly string[]): { ranges: TextRange[]; found: boolean[] } {
  const f = foldText(text);
  const raw: TextRange[] = [];
  const found = terms.map((t) => {
    if (!t) return false;
    let hit = false;
    for (let at = f.s.indexOf(t); at !== -1; at = f.s.indexOf(t, at + t.length)) {
      hit = true;
      raw.push([f.start[at], f.end[at + t.length - 1]]);
    }
    return hit;
  });
  return { ranges: mergeRanges(raw), found };
}

export interface BoardHit { kind: TextKind; text: string; ranges: TextRange[] }
export interface BoardMatch {
  /** Higher is better: name matches weigh most, then texts holding many of the terms. */
  score: number;
  /** Parts of the board name to highlight. */
  nameRanges: TextRange[];
  /** The best matching texts on the board (at most `limit`), with the parts to highlight. */
  hits: BoardHit[];
  /** How many different texts on the board match at least one term. */
  hitCount: number;
}

export const NO_SEARCH: BoardMatch = Object.freeze({ score: 0, nameRanges: [], hits: [], hitCount: 0 }) as BoardMatch;
const KIND_RANK: Record<TextKind, number> = { frame: 0, text: 1, label: 2, link: 3 };
const isWordStart = (s: string, at: number) => at === 0 || !/[\p{L}\p{N}]/u.test(s[at - 1]);

/**
 * Does a board match the search? Every term must occur in the board name or in some text on the board (terms may be
 * spread over several texts: "login error" finds a board with a "Login" box and an "error" arrow label).
 * null: no match. No terms: everything matches (NO_SEARCH).
 */
export function matchBoard(name: string, texts: readonly SearchText[], terms: readonly string[], limit = 3): BoardMatch | null {
  if (!terms.length) return NO_SEARCH;
  const nameFold = foldText(name).s;
  const covered = new Set<string>();
  let score = 0;
  for (const t of terms) {
    const at = nameFold.indexOf(t);
    if (at === -1) continue;
    covered.add(t);
    score += 10 + (isWordStart(nameFold, at) ? 5 : 0) + (nameFold === t ? 10 : 0);
  }
  const matched: Array<{ i: number; n: number }> = [];
  texts.forEach((x, i) => {
    let n = 0;
    for (const t of terms) if (x.folded.includes(t)) { n++; covered.add(t); }
    if (n) matched.push({ i, n });
  });
  if (!terms.every((t) => covered.has(t))) return null;
  matched.sort((a, b) => b.n - a.n || KIND_RANK[texts[a.i].kind] - KIND_RANK[texts[b.i].kind] || texts[a.i].text.length - texts[b.i].text.length || a.i - b.i);
  const seen = new Set<string>(); // the same label on several shapes is one hit
  const unique = matched.filter(({ i }) => !seen.has(texts[i].text) && !!seen.add(texts[i].text));
  score += Math.min(unique.length, 10) + (unique[0]?.n ?? 0) * 2;
  return {
    score,
    nameRanges: terms.some((t) => nameFold.includes(t)) ? findTerms(name, terms).ranges : [],
    hits: unique.slice(0, Math.max(0, limit)).map(({ i }) => ({ kind: texts[i].kind, text: texts[i].text, ranges: findTerms(texts[i].text, terms).ranges })),
    hitCount: unique.length,
  };
}

export interface Segment { text: string; hit: boolean }

const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Split text into plain and highlighted segments (ranges must be sorted and not overlapping, as from findTerms).
 * With max, only an excerpt of about max characters around the first range is kept, cut at word gaps where possible,
 * with '…' where it was cut. Whitespace runs (line breaks included) show as one space.
 */
export function highlight(text: string, ranges: readonly TextRange[], max = Infinity): Segment[] {
  let from = 0;
  let to = text.length;
  if (text.length > max) {
    const first = ranges[0];
    from = first ? Math.max(0, Math.min(first[0] - Math.floor(max / 3), text.length - max)) : 0;
    if (from > 0) { // start after a word gap when one is near (never past the first hit)
      const gap = text.slice(from, from + 15).search(/\s/);
      if (gap >= 0 && (!first || from + gap < first[0])) from += gap + 1;
    }
    to = Math.min(text.length, from + max);
    for (const [a, b] of ranges) if (a < to && b > to) to = b; // do not cut a hit in half
    if (to < text.length) { // end at a word gap when one is near
      const back = text.slice(Math.max(from, to - 15), to).search(/\s\S*$/);
      if (back >= 0) {
        const cut = Math.max(from, to - 15) + back;
        if (!ranges.some(([a, b]) => a < to && b > cut)) to = cut;
      }
    }
    if (from > 0 && isLowSurrogate(text.charCodeAt(from))) from++;
    if (to < text.length && isLowSurrogate(text.charCodeAt(to))) to++;
  }
  const out: Segment[] = [];
  const push = (t: string, hit: boolean) => {
    const v = t.replace(/\s+/g, ' ');
    if (!v) return;
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += v;
    else out.push({ text: v, hit });
  };
  if (from > 0) push('…', false);
  let pos = from;
  for (const [a0, b0] of ranges) {
    const a = Math.max(a0, from);
    const b = Math.min(b0, to);
    if (b <= a) continue;
    if (a > pos) push(text.slice(pos, a), false);
    push(text.slice(a, b), true);
    pos = b;
  }
  if (pos < to) push(text.slice(pos, to), false);
  if (to < text.length) push('…', false);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Names

/** Same rule as the server (routes/boards.ts): letters, digits, spaces, '-' and '_', starting with a letter or digit. */
export const BOARD_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;
export const MAX_BOARD_NAME = 61;

/** Make any text a valid board name ('My board: v2!' -> 'My board- v2'); fallback when nothing usable is left. */
export function toBoardName(text: string, fallback = 'board'): string {
  const name = text.normalize('NFKD').replace(MARKS_RE, '')
    .replace(/[^a-z0-9 _-]+/gi, '-').replace(/\s+/g, ' ')
    .replace(/^[^a-z0-9]+/i, '').slice(0, MAX_BOARD_NAME).replace(/[\s_-]+$/, '');
  return BOARD_NAME_RE.test(name) ? name : fallback;
}

/**
 * Name for a duplicate: '<name> copy', then '<name> copy 2', '<name> copy 3', ... the first one not taken (names
 * compare case-insensitively). Copying 'Plan copy' or 'Plan copy 2' continues the 'Plan copy N' series instead of
 * making 'Plan copy copy'. Long names are shortened so the result stays a valid board name.
 */
export function nextCopyName(name: string, existing: Iterable<string>): string {
  const taken = new Set<string>();
  for (const n of existing) taken.add(n.toLowerCase());
  const base = toBoardName(name);
  const m = /^(.*\S) copy(?: \d+)?$/i.exec(base);
  const root = m && BOARD_NAME_RE.test(m[1]) ? m[1] : base;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? ' copy' : ` copy ${n}`;
    const candidate = root.slice(0, MAX_BOARD_NAME - suffix.length).replace(/[\s_-]+$/, '') + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/**
 * A file name that is safe to download on Windows, macOS and Linux: no path separators, reserved characters or control
 * characters, no trailing dots or spaces, not a reserved device name (CON, NUL, COM1...), at most 120 characters
 * before the extension. ext without the dot ('png'); suffix is added before it ('Plan', 'png', 'dark' -> 'Plan (dark).png').
 */
export function safeFileName(name: string, ext?: string, suffix?: string): string {
  let base = name.normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '-')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (!base || /^[\s.-]*$/.test(base)) base = 'board';
  if (WINDOWS_RESERVED.test(base)) base = `${base}_`;
  const tag = (suffix ?? '').replace(/[\u0000-\u001f\u007f<>:"/\\|?*()]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const room = 120 - (tag ? tag.length + 3 : 0);
  if (base.length > room) {
    base = base.slice(0, room);
    if (/[\ud800-\udbff]$/.test(base)) base = base.slice(0, -1); // never split a surrogate pair
    base = base.replace(/[\s.]+$/, '') || 'board';
  }
  if (tag) base = `${base} (${tag})`;
  const e = (ext ?? '').replace(/^\.+/, '').replace(/[^a-z0-9]+/gi, '');
  return e ? `${base}.${e}` : base;
}

// ---------------------------------------------------------------------------------------------------------------------
// Sorting and formatting

export interface BoardRow { name: string; mtime: number; size: number }

export type BoardSort = 'recent' | 'oldest' | 'name' | 'name-desc' | 'elements' | 'size';
export const SORTS: Array<{ id: BoardSort; label: string }> = [
  { id: 'recent', label: 'Last changed' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'name', label: 'Name A–Z' },
  { id: 'name-desc', label: 'Name Z–A' },
  { id: 'elements', label: 'Most elements' },
  { id: 'size', label: 'Largest file' },
];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** A sorted copy. Name order is natural ('board 2' before 'board 10'); unknown element counts sort last. */
export function sortBoards<T extends BoardRow>(rows: readonly T[], by: BoardSort, elementsOf: (name: string) => number | undefined = () => undefined): T[] {
  const name = (a: T, b: T) => collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const recent = (a: T, b: T) => b.mtime - a.mtime || name(a, b);
  const cmp: Record<BoardSort, (a: T, b: T) => number> = {
    recent,
    oldest: (a, b) => a.mtime - b.mtime || name(a, b),
    name,
    'name-desc': (a, b) => name(b, a),
    elements: (a, b) => (elementsOf(b.name) ?? -1) - (elementsOf(a.name) ?? -1) || recent(a, b),
    size: (a, b) => b.size - a.size || name(a, b),
  };
  return [...rows].sort(cmp[by] ?? recent);
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** 'just now', '5 min ago', '3 hours ago', 'yesterday 3:12 PM', 'Mon 3:12 PM', 'Oct 3', 'Oct 3, 2025'. */
export function timeAgo(ts: number, now = Date.now(), locale?: string): string {
  const ago = now - ts;
  if (ago < 60_000) return 'just now';
  if (ago < 3_600_000) return `${Math.floor(ago / 60_000)} min ago`;
  const d = new Date(ts);
  const n = new Date(now);
  const dayOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayOf(n) - dayOf(d)) / 86_400_000);
  const time = d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return ago < 6 * 3_600_000 ? plural(Math.floor(ago / 3_600_000), 'hour') + ' ago' : `today ${time}`;
  if (days === 1) return `yesterday ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString(locale, { weekday: 'short' })} ${time}`;
  return d.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(d.getFullYear() === n.getFullYear() ? {} : { year: 'numeric' }) });
}

/** The color Excalidraw shows for `color` in dark mode (it draws through invert(93%) hue-rotate(180deg)). #rgb/#rrggbb only. */
export function darkModeColor(color: string): string {
  const c = color.trim().toLowerCase();
  if (c === 'transparent') return '#121212';
  const m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(c);
  if (!m) return '#121212';
  const hex = m[1].length <= 4 ? m[1].slice(0, 3).split('').map((x) => x + x).join('') : m[1].slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => 0.93 - 0.86 * (parseInt(hex.slice(i, i + 2), 16) / 255)); // invert(93%)
  const rot = [ // hue-rotate(180deg) matrix from the Filter Effects spec
    -0.574 * r + 1.43 * g + 0.144 * b,
    0.426 * r + 0.43 * g + 0.144 * b,
    0.426 * r + 1.43 * g - 0.856 * b,
  ];
  return `#${rot.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Export sizing

/** Canvas limits that hold in Chrome, Edge and Firefox (Firefox caps the area near 11180²). */
export const MAX_CANVAS_SIDE = 16384;
export const MAX_CANVAS_AREA = 100_000_000;

/** The largest scale <= wanted at which a width x height scene still fits a browser canvas. */
export function fitExportScale(width: number, height: number, wanted: number, maxSide = MAX_CANVAS_SIDE, maxArea = MAX_CANVAS_AREA): number {
  const want = Number.isFinite(wanted) && wanted > 0 ? wanted : 1;
  if (!(width > 0) || !(height > 0)) return want;
  return Math.min(want, maxSide / width, maxSide / height, Math.sqrt(maxArea / (width * height)));
}

/** Canvas size and scale to draw a width x height scene inside a boxW x boxH box (never enlarged more than maxScale). */
export function fitBox(width: number, height: number, boxW: number, boxH: number, maxScale = 2): { width: number; height: number; scale: number } {
  if (!(width > 0) || !(height > 0)) return { width: 1, height: 1, scale: 1 };
  const scale = Math.min(boxW / width, boxH / height, maxScale);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

// ---------------------------------------------------------------------------------------------------------------------
// Export (loads Excalidraw on first use)

type ExcalidrawModule = typeof import('@excalidraw/excalidraw');
let excalidraw: Promise<ExcalidrawModule> | null = null;

// Excalidraw 0.18's typings re-export these from an internal path that does not resolve, so they arrive untyped.
// This mirrors their declaration (dist/types/utils/export.d.ts) to keep the calls below type-checked.
type Dimensions = { width: number; height: number; scale?: number };
interface ExportBase {
  elements: readonly NonDeletedExcalidrawElement[];
  files: BinaryFiles | null;
  appState?: Partial<Omit<AppState, 'offsetTop' | 'offsetLeft'>>;
  exportPadding?: number;
}
interface ExportFns {
  exportToBlob(o: ExportBase & { mimeType?: string; quality?: number; getDimensions?: (width: number, height: number) => Dimensions }): Promise<Blob>;
  exportToSvg(o: ExportBase & { skipInliningFonts?: true; renderEmbeddables?: boolean; reuseImages?: boolean }): Promise<SVGSVGElement>;
}
const exportFns = async (): Promise<ExportFns> => (await loadExcalidraw()) as unknown as ExportFns;

/** The Excalidraw module, loaded once. Sets the self-hosted font path first in case the editor has not loaded yet. */
export function loadExcalidraw(): Promise<ExcalidrawModule> {
  const w = window as unknown as { EXCALIDRAW_ASSET_PATH?: string };
  if (!w.EXCALIDRAW_ASSET_PATH) w.EXCALIDRAW_ASSET_PATH = '/excalidraw-assets/';
  excalidraw ??= import('@excalidraw/excalidraw').catch((e: unknown) => { excalidraw = null; throw e; });
  return excalidraw;
}

const filesOf = (scene: BoardScene) => (scene.files ?? null) as BinaryFiles | null;

/**
 * The drawn elements, repaired the way the editor repairs a file it opens: hand-written boards (Claude's) often bind a
 * label to a shape without listing it on the shape, and Excalidraw only draws such a label after repairBindings.
 */
async function exportElements(scene: BoardScene): Promise<NonDeletedExcalidrawElement[]> {
  const live = liveElements(scene);
  if (!live.length) return [];
  const ex = await loadExcalidraw();
  type Imported = Parameters<ExcalidrawModule['restoreElements']>[0];
  return ex.restoreElements(live as unknown as Imported, null, { refreshDimensions: false, repairBindings: true })
    .filter((e) => !e.isDeleted) as NonDeletedExcalidrawElement[];
}

async function requireContent(scene: BoardScene): Promise<NonDeletedExcalidrawElement[]> {
  const els = await exportElements(scene);
  if (!els.length) throw new Error('The board is empty');
  return els;
}

export interface ImageExportOptions {
  /** Dark mode colors, as the board looks in the dark theme. Default light. */
  dark?: boolean;
  /** Include the board's canvas color (default true); false gives a transparent background. */
  background?: boolean;
  /** Margin around the drawing in scene pixels (default 24). */
  padding?: number;
  /** Embed the scene so excalidraw.com can open the image as an editable board (default false). */
  embedScene?: boolean;
}

/** The whole board as a PNG. scale 2 by default; lowered automatically when the board would exceed browser canvas limits. */
export async function exportScenePng(scene: BoardScene, o: ImageExportOptions & { scale?: number } = {}): Promise<Blob> {
  const elements = await requireContent(scene);
  const ex = await exportFns();
  const wanted = o.scale ?? 2;
  return ex.exportToBlob({
    elements,
    files: filesOf(scene),
    mimeType: 'image/png',
    exportPadding: o.padding ?? 24,
    appState: {
      exportBackground: o.background ?? true, exportWithDarkMode: !!o.dark, viewBackgroundColor: sceneBackground(scene),
      exportScale: wanted, exportEmbedScene: !!o.embedScene,
    },
    getDimensions: (w: number, h: number) => {
      const scale = fitExportScale(w, h, wanted);
      return { width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)), scale };
    },
  });
}

/** The whole board as an SVG element (fonts embedded, so it renders the same anywhere). */
export async function exportSceneSvgElement(scene: BoardScene, o: ImageExportOptions & { inlineFonts?: boolean } = {}): Promise<SVGSVGElement> {
  const elements = await requireContent(scene);
  const ex = await exportFns();
  return ex.exportToSvg({
    elements,
    files: filesOf(scene),
    exportPadding: o.padding ?? 24,
    appState: { exportBackground: o.background ?? true, exportWithDarkMode: !!o.dark, viewBackgroundColor: sceneBackground(scene), exportEmbedScene: !!o.embedScene },
    ...(o.inlineFonts === false ? { skipInliningFonts: true as const } : {}),
  });
}

/** The whole board as an .svg file. */
export async function exportSceneSvg(scene: BoardScene, o: ImageExportOptions & { inlineFonts?: boolean } = {}): Promise<Blob> {
  const svg = await exportSceneSvgElement(scene, o);
  return new Blob([svg.outerHTML], { type: 'image/svg+xml' });
}

/** The board as an .excalidraw file, formatted like the server writes it. */
export function exportSceneJson(scene: BoardScene): Blob {
  return new Blob([JSON.stringify(scene, null, 2)], { type: 'application/vnd.excalidraw+json' });
}

/**
 * A small raster preview fitted inside width x height (WebP where the browser can encode it, else PNG), or null for an
 * empty board. Drawn on a canvas like the editor, with the board's own fonts.
 */
export async function renderPreview(scene: BoardScene, o: { dark?: boolean; width?: number; height?: number; padding?: number; maxScale?: number } = {}): Promise<Blob | null> {
  const elements = await exportElements(scene);
  if (!elements.length) return null;
  const ex = await exportFns();
  const boxW = o.width ?? 640;
  const boxH = o.height ?? 400;
  return ex.exportToBlob({
    elements,
    files: filesOf(scene),
    mimeType: 'image/webp',
    quality: 0.86,
    exportPadding: o.padding ?? 16,
    appState: { exportBackground: true, exportWithDarkMode: !!o.dark, viewBackgroundColor: sceneBackground(scene) },
    getDimensions: (w: number, h: number) => fitBox(w, h, boxW, boxH, o.maxScale ?? 2),
  });
}

/** The editor's current content in the .excalidraw file format (includes edits not autosaved yet). */
export async function sceneFromEditor(editor: ExcalidrawImperativeAPI): Promise<BoardScene> {
  const ex = await loadExcalidraw();
  return JSON.parse(ex.serializeAsJSON(editor.getSceneElementsIncludingDeleted(), editor.getAppState(), editor.getFiles(), 'local')) as BoardScene;
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('Could not read the image'));
    r.readAsDataURL(blob);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Downloads and clipboard

/** Save a blob through the browser's download (goes to the Downloads folder of the PC running the browser). */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // the download reads the blob after click() returns
}

/** Copy an image to the clipboard. Pass the promise straight from the click so the browser keeps the user's permission. */
export async function copyImageToClipboard(blob: Blob | Promise<Blob>, type = 'image/png'): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('This browser cannot copy images here');
  await navigator.clipboard.write([new ClipboardItem({ [type]: blob })]);
}

export async function copyText(text: string): Promise<void> {
  recordCopy(text, 'board');
  if (!navigator.clipboard?.writeText) throw new Error('This browser cannot copy here');
  await navigator.clipboard.writeText(text);
}

// ---------------------------------------------------------------------------------------------------------------------
// Progressive loader

/** A tiny least-recently-used map (get() refreshes an entry). */
export class Lru<V> {
  private map = new Map<string, V>();
  constructor(private readonly max: number) {}
  get size() { return this.map.size; }
  has(key: string) { return this.map.has(key); }
  get(key: string): V | undefined {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key) as V;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }
  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
  delete(key: string) { return this.map.delete(key); }
  clear() { this.map.clear(); }
}

/** What is known about one board's content. stamp ties it to the list row it was read for. */
export interface BoardContent { stamp: string; hash?: string; summary?: SceneSummary; error?: string }

export type ThumbView =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; url: string }
  | { state: 'empty' }
  | { state: 'large'; elements: number }
  | { state: 'error'; error: string };

export interface LoaderIO<S> {
  read(name: string): Promise<{ scene: S; hash: string }>;
  summarize(scene: S): SceneSummary;
  /** Draw a preview: an image URL, or null for an empty board. variant is the theme ('dark' / 'light'). */
  thumbnail(scene: S, variant: string): Promise<string | null>;
  /** Called before each thumbnail (they draw on the main thread): give the page a moment to stay responsive. */
  pause?(): Promise<void>;
}

/** Caches that outlive one browser instance: reopening the browser is instant. */
export interface LoaderCaches {
  /** name -> content, for one project. */
  content: Map<string, BoardContent>;
  /** `${hash}|${variant}` -> preview URL, null for an empty board. Content-addressed: renames and copies reuse it. */
  thumbs: Lru<string | null>;
}

export const stampOf = (r: BoardRow) => `${r.mtime}:${r.size}`;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)) || 'Failed';

/**
 * Reads boards and draws their previews progressively: boards on screen first (in display order), then, while a
 * search needs every board's text, the rest. Reads run a few at a time; previews draw one at a time with a pause
 * between them, and only for boards still on screen. Content is reused until the board's mtime/size changes; a
 * changed board keeps showing its previous preview until the new one is ready.
 */
export class BoardLoader<S> {
  private rows = new Map<string, string>(); // name -> stamp of the current list
  private order: string[] = [];
  private visible = new Set<string>();
  private everything = false;
  private variant = '';
  private reading = new Set<string>();
  private drawing = new Set<string>();
  private thumbErrors = new Map<string, string>();
  private forced = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;
  private queued = false;
  private pumpQueued = false;
  private readonly concurrency: number;
  private readonly maxAuto: number;
  private readonly schedule: (fn: () => void) => void;

  constructor(
    private readonly io: LoaderIO<S>,
    private readonly caches: LoaderCaches,
    private readonly onChange: () => void,
    opts: { concurrency?: number; maxAutoElements?: number; schedule?: (fn: () => void) => void } = {},
  ) {
    this.concurrency = opts.concurrency ?? 4;
    this.maxAuto = opts.maxAutoElements ?? 4000;
    this.schedule = opts.schedule ?? ((fn) => { setTimeout(fn, 16); });
  }

  /** The board list (as listed by the server). Content of boards no longer listed is forgotten. */
  // Setters only record what changed; the work starts in a microtask, so a burst of calls (an IntersectionObserver
  // batch, a new list plus a new order) is planned once, in display order.

  setRows(rows: readonly BoardRow[]): void {
    this.rows = new Map(rows.map((r) => [r.name, stampOf(r)]));
    for (const name of [...this.caches.content.keys()]) if (!this.rows.has(name)) this.caches.content.delete(name);
    this.notify();
    this.pumpSoon();
  }
  /** Display order: earlier boards load first. */
  setOrder(names: readonly string[]): void { this.order = [...names]; this.pumpSoon(); }
  setVisible(name: string, on: boolean): void {
    if (on === this.visible.has(name)) return;
    if (on) this.visible.add(name); else this.visible.delete(name);
    if (on) this.pumpSoon();
  }
  /** Read every board (a search needs their text), not only the ones on screen. */
  setReadAll(on: boolean): void { if (this.everything !== on) { this.everything = on; this.pumpSoon(); } }
  setVariant(v: string): void { if (this.variant !== v) { this.variant = v; this.notify(); this.pumpSoon(); } }
  /** Draw a board that is too big to draw automatically. */
  drawLarge(name: string): void { this.forced.add(name); this.notify(); this.pumpSoon(); }
  /** Try failed boards again (all: forget every board's content and read again). */
  retry(all = false): void {
    for (const [name, c] of [...this.caches.content]) if (all || c.error) this.caches.content.delete(name);
    this.thumbErrors.clear();
    this.notify();
    this.pumpSoon();
  }
  dispose(): void { this.disposed = true; }

  content(name: string): BoardContent | undefined { return this.caches.content.get(name); }

  /** Listed boards whose current content is not read yet (failed ones count as read). */
  pending(): number {
    let n = 0;
    for (const [name, stamp] of this.rows) if (this.caches.content.get(name)?.stamp !== stamp) n++;
    return n;
  }
  busy(): boolean { return this.reading.size + this.drawing.size > 0; }

  thumb(name: string): ThumbView {
    const c = this.caches.content.get(name);
    if (!c || (!c.summary && !c.error)) return this.reading.has(name) || this.visible.has(name) ? { state: 'loading' } : { state: 'idle' };
    if (c.error || !c.summary || !c.hash) return { state: 'error', error: c.error ?? 'Unreadable board' };
    if (c.summary.elements === 0) return { state: 'empty' };
    const key = this.key(c.hash);
    const url = this.caches.thumbs.get(key);
    if (url) return { state: 'ready', url };
    if (url === null) return { state: 'empty' };
    const err = this.thumbErrors.get(key);
    if (err) return { state: 'error', error: err };
    if (this.tooLarge(name, c)) return { state: 'large', elements: c.summary.elements };
    return this.visible.has(name) || this.drawing.has(name) ? { state: 'loading' } : { state: 'idle' };
  }

  private key(hash: string) { return `${hash}|${this.variant}`; }
  private tooLarge(name: string, c: BoardContent) { return (c.summary?.elements ?? 0) > this.maxAuto && !this.forced.has(name); }
  private needsContent(name: string): boolean {
    const stamp = this.rows.get(name);
    return stamp !== undefined && this.caches.content.get(name)?.stamp !== stamp;
  }
  private needsThumb(name: string): boolean {
    if (!this.visible.has(name) || this.drawing.has(name)) return false;
    const c = this.caches.content.get(name);
    if (!c?.hash || !c.summary || c.error || c.summary.elements === 0 || this.tooLarge(name, c)) return false;
    const key = this.key(c.hash);
    return !this.caches.thumbs.has(key) && !this.thumbErrors.has(key);
  }
  private next(): string | undefined {
    const free = (n: string) => !this.reading.has(n) && !this.drawing.has(n);
    for (const n of this.order) if (free(n) && this.visible.has(n) && (this.needsContent(n) || this.needsThumb(n))) return n;
    for (const n of this.visible) if (free(n) && (this.needsContent(n) || this.needsThumb(n))) return n;
    if (this.everything) {
      for (const n of this.order) if (free(n) && this.needsContent(n)) return n;
      for (const n of this.rows.keys()) if (free(n) && this.needsContent(n)) return n;
    }
    return undefined;
  }
  private pumpSoon(): void {
    if (this.pumpQueued || this.disposed) return;
    this.pumpQueued = true;
    queueMicrotask(() => { this.pumpQueued = false; this.pump(); });
  }
  private pump(): void {
    if (this.disposed) return;
    while (this.reading.size < this.concurrency) {
      const name = this.next();
      if (!name) return;
      void this.run(name);
    }
  }

  private async run(name: string): Promise<void> {
    this.reading.add(name);
    this.notify();
    const stamp = this.rows.get(name) ?? '';
    let scene: S | undefined;
    try {
      let c = this.caches.content.get(name);
      if (!c || c.stamp !== stamp) {
        try {
          const r = await this.io.read(name);
          scene = r.scene;
          c = { stamp, hash: r.hash, summary: this.io.summarize(r.scene) };
        } catch (e) {
          c = { stamp, error: messageOf(e) };
        }
        if (this.rows.has(name)) this.caches.content.set(name, c); // not if it was removed meanwhile
      }
      if (!this.disposed && c.hash && this.needsThumb(name)) {
        const hash = c.hash;
        if (!scene) {
          try { scene = (await this.io.read(name)).scene; } catch (e) { this.thumbErrors.set(this.key(hash), messageOf(e)); }
        }
        if (scene !== undefined) this.draw(name, hash, scene);
      }
    } finally {
      this.reading.delete(name);
      this.notify();
      this.pump();
    }
  }

  private draw(name: string, hash: string, scene: S): void {
    const key = this.key(hash);
    const variant = this.variant;
    this.drawing.add(name);
    this.chain = this.chain.then(async () => {
      // Skip boards scrolled away meanwhile (they are drawn when they come back) and work already done.
      if (this.disposed || !this.visible.has(name) || this.caches.thumbs.has(key)) return;
      await this.io.pause?.();
      if (this.disposed) return;
      try { this.caches.thumbs.set(key, await this.io.thumbnail(scene, variant)); } catch (e) { this.thumbErrors.set(key, messageOf(e)); }
    }).catch(() => undefined).finally(() => {
      this.drawing.delete(name);
      this.notify();
      this.pump();
    });
  }

  private notify(): void {
    if (this.queued || this.disposed) return;
    this.queued = true;
    this.schedule(() => { this.queued = false; if (!this.disposed) this.onChange(); });
  }
}
