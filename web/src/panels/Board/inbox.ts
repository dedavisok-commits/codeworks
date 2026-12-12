/**
 * "Claude draws with you": the board side of the drawing inbox, and the prompts that teach Claude to use it.
 *
 * Claude writes <project>/docs/design/<name>.add.json: a Mermaid diagram, Excalidraw element skeletons and/or updates
 * to the owner's sticky notes. server/src/routes/boardAi.ts validates it and hands it to exactly one window (claim, apply,
 * done). This module turns it into board elements: Mermaid through @excalidraw/mermaid-to-excalidraw, skeletons through
 * convertToExcalidrawElements after cleaning them up. Arrows between ids are routed and bound here (also to elements
 * already on the board), the drawing is placed beside the existing content without overlapping it, selected and
 * scrolled into view, and the whole change is one Ctrl+Z step.
 *
 * Excalidraw is imported lazily (the editor has loaded it already), so this module is cheap to import anywhere.
 */
import type { ExcalidrawImperativeAPI, BinaryFileData } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import { generateNKeysBetween } from 'fractional-indexing';
import { api as call } from '../../lib/api';
import { owner, ownerPossessive } from '../../lib/owner';

/* ------------------------------------------------------------------ types */

export type InboxPosition = 'right' | 'below' | 'keep';
export interface InboxNoteUpdate { id: string; status?: 'done' | 'open'; reply?: string }
/** One drawing from Claude, as the server validated it (server/src/routes/boardAi.ts). */
export interface InboxItem {
  mermaid?: string;
  elements?: Array<Record<string, unknown>>;
  notes?: InboxNoteUpdate[];
  replace?: boolean;
  frame?: string;
  position?: InboxPosition;
  note?: string;
}
export interface InboxSummary {
  kind: 'mermaid' | 'elements' | 'notes';
  /** New elements on the board (shapes, texts, arrows, frames; labels inside them are not counted). */
  added: number;
  /** Elements removed by "replace" (they come back with Ctrl+Z). */
  replaced?: number;
  /** Mermaid diagram type in words ("flowchart", "sequence diagram", ...). */
  diagram?: string;
  /** Mermaid type that only exists as a picture (gantt, pie, ...). */
  picture?: boolean;
  frame?: string;
  notesDone?: number;
  notesReopened?: number;
  replies?: number;
  /** Claude's one-line note for the owner. */
  note?: string;
  /** Parts that were skipped or changed, in words. */
  warnings: string[];
}
export interface InboxClaim { item: InboxItem; token: string }
export type Notify = (msg: string, kind?: 'info' | 'error' | 'success') => void;
export type PullResult =
  | { status: 'empty' | 'skipped' }
  | { status: 'applied'; summary: InboxSummary }
  | { status: 'failed'; error: string };
/** Detail of the window event `cw-board-inbox`, sent whenever a pull applied a drawing or failed. */
export interface InboxEventDetail { project: string; name: string; summary?: InboxSummary; error?: string }
/** One open sticky note for Claude, with the context around it. */
export interface OpenNote {
  id: string;
  text: string;
  frame?: string;
  nearby: Array<{ id: string; kind: string; text: string }>;
  lastReply?: string;
}

type El = ExcalidrawElement;
/** The element fields this module reads, whatever the element type. */
interface Loose {
  id: string; type: string; x: number; y: number; width: number; height: number; angle?: number; isDeleted?: boolean;
  version: number; index?: string | null; frameId?: string | null; containerId?: string | null; text?: string;
  originalText?: string; fontSize?: number; name?: string | null; points?: ReadonlyArray<readonly number[]>;
  boundElements?: ReadonlyArray<{ id: string; type: string }> | null; customData?: Record<string, unknown>;
  startBinding?: { elementId: string } | null; endBinding?: { elementId: string } | null;
}
const L = (e: El): Loose => e as unknown as Loose;
type Pt = { x: number; y: number };
export interface Box { x1: number; y1: number; x2: number; y2: number }

/* ------------------------------------------------------------- constants */

/** Excalidraw palette colours: they stay readable in dark mode (Excalidraw inverts the canvas). */
export const NOTE_STYLE = { bg: '#ffec99', stroke: '#f08c00', text: '#1e1e1e', doneBg: '#b2f2bb', doneStroke: '#2f9e44', reply: '#1971c2' } as const;
export const NOTE_SIZE = { width: 260, height: 110 } as const;
/** Space between what is on the board and a new drawing. */
export const PLACE_GAP = 160;
/** Distance between an arrow tip and the outline of the element it points at. */
export const ARROW_GAP = 6;
/** Context radius for a sticky note (px between bounding boxes). */
export const NEARBY_PX = 300;
const FRAME_PAD = 40;
const MERMAID_TIMEOUT_MS = 30_000;
const DONE_MARK = ' ✅';

/* ----------------------------------------------------------- format help */

function helpText(file: string, dir: string, errName: string): string {
  return [
    'HOW TO DRAW ON THE CODEWORKS DESIGN BOARD',
    `Write ONE JSON file: ${file}`,
    'The open board adds it within seconds and deletes the file. Never edit the .excalidraw file to add things.',
    '',
    'Either a Mermaid diagram (flowchart, sequenceDiagram, classDiagram, erDiagram and stateDiagram-v2 become editable shapes; other types arrive as a picture; "mermaid" may also be an array of lines):',
    '{"mermaid": "flowchart LR\\n  ui[Web app] -->|REST| api[API]\\n  api --> db[(MariaDB)]", "note": "Request flow"}',
    '',
    'or Excalidraw elements:',
    '{"elements": [',
    '  {"type": "frame", "id": "login", "name": "Login screen", "children": ["title", "email", "go"]},',
    '  {"type": "text", "id": "title", "x": 0, "y": 0, "text": "Sign in", "fontSize": 28},',
    '  {"type": "rectangle", "id": "email", "x": 0, "y": 50, "width": 280, "height": 44, "label": {"text": "Email"}},',
    '  {"type": "rectangle", "id": "go", "x": 0, "y": 110, "width": 140, "height": 44, "label": {"text": "Sign in"}, "backgroundColor": "#a5d8ff", "fillStyle": "solid"},',
    '  {"type": "ellipse", "id": "api", "x": 420, "y": 100, "width": 170, "height": 70, "label": {"text": "POST /login"}},',
    '  {"type": "arrow", "start": {"id": "go"}, "end": {"id": "api"}, "label": {"text": "submit"}}',
    '], "note": "Login screen, first draft"}',
    '',
    'Elements:',
    '- type: rectangle, ellipse, diamond, text, arrow, line or frame. Units are pixels; x grows right, y grows down.',
    '- Shapes and text need x and y. width/height default to 100; a labelled shape grows to fit its label.',
    '- An arrow with "start" and "end" ids is drawn straight between them (no x/y needed). An id may also be an element already on the board (ids are in the .excalidraw file). Other arrows and lines need x, y and width/height or "points": [[0,0],[dx,dy],...].',
    '- A frame holds one screen or area: list its members in "children"; it sizes itself.',
    '- Optional style: strokeColor/backgroundColor (hex), fillStyle "solid"|"hachure"|"cross-hatch", strokeStyle "solid"|"dashed"|"dotted", strokeWidth 1|2|4, roughness 0 (neat)|1|2, fontSize, fontFamily "hand"|"normal"|"code", textAlign, startArrowhead/endArrowhead ("arrow", "triangle", "dot", "bar" or null).',
    '',
    'File options:',
    `- "note": one line shown to ${owner()} when the drawing arrives.`,
    '- "frame": "Title" puts the whole drawing (Mermaid too) in a new frame with that title.',
    '- "position": "right" (default: right of what is on the board), "below", or "keep" (your coordinates exactly). Arrows to existing elements place the drawing next to them.',
    `- "replace": true replaces the board (${ownerPossessive()} sticky notes stay; Ctrl+Z undoes it).`,
    '',
    'Rules: short labels (1-4 words); one frame per screen; a few colours with a meaning. One drawing per file: if the file is still there, the board has not taken the last one yet, so wait and check again (never overwrite it).',
    `Check: about 3 s after writing, list ${dir}. File gone = drawn. ${errName} newer than your file = read it, fix the problem and write the file again. File still there = the board is not open; it is drawn when ${owner()} opens it.`,
  ].join('\n');
}

/** The inbox format, with placeholders for the project and board. */
export const INBOX_FORMAT_HELP = helpText('<project>/docs/design/<board>.add.json', '<project>/docs/design/', '<board>.add.error.txt');

/** The inbox format with this board's real paths, ready to paste into Claude. */
export function inboxFormatHelp(project: string, name: string): string {
  return helpText(`${project}/docs/design/${name}.add.json`, `${project}/docs/design/`, `${name}.add.error.txt`);
}

/* --------------------------------------------------------------- prompts */

const boardRef = (project: string, name: string) => `the CodeWorks design board "${name}" (\`${project}/docs/design/${name}.excalidraw\`)`;

export interface DrawPromptInput { request: string; project: string; name: string; selectionSummary?: string }
/** "Ask Claude to draw": what to draw, on which board, the current selection, and the inbox format. */
export function buildDrawPrompt({ request, project, name, selectionSummary }: DrawPromptInput): string {
  const lines = [`Please draw this on ${boardRef(project, name)}: ${request.trim()}`];
  if (selectionSummary?.trim()) {
    lines.push('', `${owner()} has these elements selected on the board. Draw in relation to them; your arrows can connect to their ids:`, selectionSummary.trim());
  }
  lines.push('', 'Draw it through the drawing inbox described below. When it is on the board, tell me in one line what you drew.', '', inboxFormatHelp(project, name));
  return lines.join('\n');
}

/** "Draw what exists": Claude studies the project and draws its real structure, one frame per part. */
export function buildDrawWhatExistsPrompt({ project, name }: { project: string; name: string }): string {
  return [
    `Study this project (${project}) and draw its real structure on ${boardRef(project, name)}, so ${owner()} can see how it fits together. Read the code; don't guess.`,
    'Draw each part that applies as its own frame:',
    '1. "Pages & routes": the user-facing pages/screens and the API routes, and how they link.',
    '2. "Data model": the tables/entities with their key fields and relations (a Mermaid erDiagram works well).',
    '3. "Services": the main modules/services and the external systems (database, APIs, queues, files), and who calls whom.',
    'Use the real names from the code and short labels; at most about 25 boxes per frame. Send each part as its own drawing with "frame": "<title>": write one file, wait until the board has taken it (the file is gone), then write the next.',
    'When everything is on the board, summarise in a few lines what you drew and anything that surprised you.',
    '',
    inboxFormatHelp(project, name),
  ].join('\n');
}

export interface BuildThisInput { project: string; name: string; imagePath: string; scope: 'selection' | 'board'; selectionSummary?: string }
/** "Build this": goes into the owner's message box with the exported PNG; he can add to it before sending. */
export function buildBuildThisPrompt({ project, name, imagePath, scope, selectionSummary }: BuildThisInput): string {
  const img = /\s/.test(imagePath) ? `"${imagePath}"` : imagePath;
  const what = scope === 'selection' ? 'the selected part of the design board' : 'the design board';
  return [
    `Implement what this design shows in the project: ${img}`,
    `(a PNG of ${what} "${name}"; its editable source is docs/design/${name}.excalidraw in ${project}: read it for exact labels, notes and structure.)`,
    ...(selectionSummary?.trim() ? ['Selected:', selectionSummary.trim()] : []),
    'Ask me before big changes (new dependencies, database changes, deleting or rewriting files).',
  ].join('\n');
}

/** "Send notes": every open sticky note with its context, and how to mark each one done on the board. */
export function buildNotesPrompt({ project, name, notes }: { project: string; name: string; notes: OpenNote[] }): string {
  const file = `${project}/docs/design/${name}.add.json`;
  const lines = [
    `${owner()} left ${notes.length === 1 ? 'a note' : `${notes.length} notes`} for you on ${boardRef(project, name)}. Address each one in the project (code, docs or the board itself, whatever the note asks). Ask before big changes.`,
    '',
  ];
  notes.forEach((n, i) => {
    lines.push(`Note ${i + 1} (id "${n.id}"): ${n.text}`);
    if (n.frame) lines.push(`  In frame: "${n.frame}"`);
    if (n.nearby.length) lines.push(`  Near it: ${n.nearby.map((x) => `${x.kind} "${x.text}"`).join('; ')}`);
    if (n.lastReply) lines.push(`  Your last reply: ${n.lastReply}`);
  });
  lines.push(
    '',
    `When a note is done, mark it on the board by writing \`${file}\`:`,
    `{"notes": [{"id": "${notes[0]?.id ?? 'NOTE_ID'}", "status": "done", "reply": "Done: header is sticky now (Header.tsx)"}]}`,
    `The board turns the note green, appends ✅ to its text and shows "reply" (optional, one or two short sentences) under it. To ask ${owner()} something about a note, send only a "reply" (no "status"). Mark several notes in one file. If the file is still there, the board has not taken the previous one yet: wait a few seconds and check again (never overwrite it).`,
    `Check about 3 s after writing: file gone = done; ${name}.add.error.txt newer than your file = read it, fix the file and write it again.`,
    `In the .excalidraw file these notes are the elements whose customData.cwNote is true (customData.status is "open" or "done"); a note's text is in the text element whose containerId is the note's id. Don't edit the .excalidraw file to mark notes (${owner()} may be drawing); write the .add.json.`,
  );
  return lines.join('\n');
}

/* -------------------------------------------------------------- geometry */

const isLinearType = (t: string) => t === 'arrow' || t === 'line' || t === 'freedraw';

/** Axis-aligned bounds of an element (rotation included), or null for a deleted one. */
export function boxOf(el: El | null | undefined): Box | null {
  if (!el || el.isDeleted) return null;
  const e = L(el);
  if (isLinearType(e.type) && e.points?.length) {
    const xs = e.points.map((p) => p[0]), ys = e.points.map((p) => p[1]);
    return { x1: e.x + Math.min(...xs), y1: e.y + Math.min(...ys), x2: e.x + Math.max(...xs), y2: e.y + Math.max(...ys) };
  }
  const w = Math.abs(e.width || 0), h = Math.abs(e.height || 0);
  if (!e.angle) return { x1: e.x, y1: e.y, x2: e.x + w, y2: e.y + h };
  const cx = e.x + w / 2, cy = e.y + h / 2, c = Math.abs(Math.cos(e.angle)), s = Math.abs(Math.sin(e.angle));
  const hw = (w * c + h * s) / 2, hh = (w * s + h * c) / 2;
  return { x1: cx - hw, y1: cy - hh, x2: cx + hw, y2: cy + hh };
}

export function unionBox(boxes: ReadonlyArray<Box | null>): Box | null {
  let u: Box | null = null;
  for (const b of boxes) if (b) u = u ? { x1: Math.min(u.x1, b.x1), y1: Math.min(u.y1, b.y1), x2: Math.max(u.x2, b.x2), y2: Math.max(u.y2, b.y2) } : { ...b };
  return u;
}

/** Gap between two boxes (0 when they touch or overlap). */
export function boxDistance(a: Box, b: Box): number {
  return Math.hypot(Math.max(0, a.x1 - b.x2, b.x1 - a.x2), Math.max(0, a.y1 - b.y2, b.y1 - a.y2));
}

/** Where a new drawing goes: right of (or below) everything, or exactly where Claude put it. */
export function placementOffset(existing: Box | null, added: Box | null, position: InboxPosition = 'right', gap = PLACE_GAP): { dx: number; dy: number } {
  if (!existing || !added || position === 'keep') return { dx: 0, dy: 0 };
  if (position === 'below') return { dx: existing.x1 - added.x1, dy: existing.y2 + gap - added.y1 };
  return { dx: existing.x2 + gap - added.x1, dy: existing.y1 - added.y1 };
}

/**
 * A spot for a drawing next to `anchor` (the elements it connects to) that overlaps nothing: right of the anchor,
 * sliding down past whatever is in the way; then below it, sliding right; else right of everything.
 */
export function findFreeSpot(obstacles: readonly Box[], anchor: Box, added: Box, gap = 80): { dx: number; dy: number } {
  const w = added.x2 - added.x1, h = added.y2 - added.y1, m = gap / 2;
  const blockers = (x: number, y: number) => obstacles.filter((o) => o.x1 < x + w + m && o.x2 > x - m && o.y1 < y + h + m && o.y2 > y - m);
  const at = (x: number, y: number) => ({ dx: x - added.x1, dy: y - added.y1 });
  let x = anchor.x2 + gap, y = anchor.y1;
  for (let i = 0; i < 50; i++) {
    const b = blockers(x, y);
    if (!b.length) return at(x, y);
    y = Math.max(...b.map((o) => o.y2)) + gap;
  }
  x = anchor.x1; y = anchor.y2 + gap;
  for (let i = 0; i < 50; i++) {
    const b = blockers(x, y);
    if (!b.length) return at(x, y);
    x = Math.max(...b.map((o) => o.x2)) + gap;
  }
  const all = unionBox(obstacles) ?? anchor;
  return at(all.x2 + gap, anchor.y1);
}

export const centerOf = (el: El): Pt => { const b = boxOf(el) ?? { x1: el.x, y1: el.y, x2: el.x, y2: el.y }; return { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 }; };

/** The point on `el`'s outline (rectangle, ellipse or diamond; rotation ignored) facing `toward`, pushed out by `gap`. */
export function outlinePoint(el: El, toward: Pt, gap = ARROW_GAP): Pt {
  const b = boxOf(el)!;
  const a = (b.x2 - b.x1) / 2, h = (b.y2 - b.y1) / 2, cx = b.x1 + a, cy = b.y1 + h;
  let dx = toward.x - cx, dy = toward.y - cy;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { x: cx + a + gap, y: cy };
  dx /= len; dy /= len;
  const A = Math.max(a, 1e-6), H = Math.max(h, 1e-6);
  let t: number;
  if (el.type === 'ellipse') t = 1 / Math.sqrt((dx / A) ** 2 + (dy / H) ** 2);
  else if (el.type === 'diamond') t = 1 / (Math.abs(dx) / A + Math.abs(dy) / H);
  else t = Math.min(Math.abs(dx) > 1e-9 ? a / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-9 ? h / Math.abs(dy) : Infinity);
  return { x: cx + dx * (t + gap), y: cy + dy * (t + gap) };
}

/** Straight arrow ends between two elements, or between an element and a fixed point. */
export function routeEnds(start: El | Pt, end: El | Pt, gap = ARROW_GAP): { from: Pt; to: Pt } {
  const isEl = (v: El | Pt): v is El => typeof (v as El).type === 'string';
  const ref = (v: El | Pt): Pt => (isEl(v) ? centerOf(v) : v);
  const from = isEl(start) ? outlinePoint(start, ref(end), gap) : start;
  const to = isEl(end) ? outlinePoint(end, isEl(start) ? centerOf(start) : start, gap) : end;
  return { from, to };
}

/* -------------------------------------------------------- element edits */

const randomInt = () => Math.floor(Math.random() * 2 ** 31);
export const randomId = () => `cw${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** A changed copy with version, versionNonce and updated bumped, so Excalidraw (and the autosave) notice the change. */
export function bump<T extends El>(el: T, updates: Record<string, unknown>): T {
  return { ...el, ...updates, version: el.version + 1, versionNonce: randomInt(), updated: Date.now() } as T;
}

/** Fractional indices for elements appended after `scene`, so they render on top in this order. */
export function withIndices(scene: readonly El[], additions: readonly El[]): El[] {
  let last: string | null = null;
  for (let i = scene.length - 1; i >= 0 && !last; i--) last = L(scene[i]).index ?? null;
  try {
    const keys = generateNKeysBetween(last, null, additions.length);
    return additions.map((e, i) => ({ ...e, index: keys[i] }) as El);
  } catch {
    return additions.map((e) => ({ ...e, index: null }) as unknown as El); // Excalidraw repairs missing indices
  }
}

/** Text elements bound to a container, by container id (live elements only). */
export function boundTexts(elements: readonly El[]): Map<string, El> {
  const m = new Map<string, El>();
  for (const e of elements) if (!e.isDeleted && e.type === 'text' && L(e).containerId) m.set(L(e).containerId!, e);
  return m;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** What an element says: its text, its label, or a frame's name (one line, at most 80 characters). */
export function textOf(el: El, bound: Map<string, El>): string {
  const e = L(el);
  let t: string;
  if (e.type === 'text') t = e.containerId ? '' : (e.originalText ?? e.text ?? '');
  else if (e.type === 'frame' || e.type === 'magicframe') t = e.name ?? '';
  else { const b = bound.get(e.id); t = b ? (L(b).originalText ?? L(b).text ?? '') : ''; }
  return clip(t.replace(/\s+/g, ' ').trim(), 80);
}

/* ---------------------------------------------------------- selection */

export function selectedIdsOf(appState: { selectedElementIds?: Readonly<Record<string, boolean>> }): Set<string> {
  return new Set(Object.entries(appState.selectedElementIds ?? {}).filter(([, v]) => v).map(([k]) => k));
}

/** What to export for "Build this": the selection with its labels and frame contents, or the whole board. */
export function exportSetFor(elements: readonly El[], selected: ReadonlySet<string>): El[] {
  const live = elements.filter((e) => !e.isDeleted);
  if (!selected.size) return live;
  const keep = new Set(selected);
  for (const e of live) if (L(e).frameId && keep.has(L(e).frameId!)) keep.add(e.id);
  for (const e of live) if (L(e).containerId && keep.has(L(e).containerId!)) keep.add(e.id);
  return live.filter((e) => keep.has(e.id));
}

/**
 * PNG size for "Build this": twice the board size for sharp text, but never more than `maxSide` px on the long side
 * (Claude reads images up to 8000 px and scales big ones down anyway). For exportToBlob's getDimensions.
 */
export function exportDimensions(width: number, height: number, maxSide = 4000): { width: number; height: number; scale: number } {
  const scale = Math.max(0.05, Math.min(2, maxSide / Math.max(width, height, 1)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

/** The selection in words, with ids and positions, so Claude can draw next to it and connect arrows to it. */
export function summarizeSelection(elements: readonly El[], selected: ReadonlySet<string>, max = 25): string {
  if (!selected.size) return '';
  const live = elements.filter((e) => !e.isDeleted);
  const bound = boundTexts(live);
  const byId = new Map(live.map((e) => [e.id, e]));
  const picked = live.filter((e) => selected.has(e.id) && !(L(e).containerId && selected.has(L(e).containerId!)) && !(L(e).frameId && selected.has(L(e).frameId!)));
  const lines = picked.slice(0, max).map((e) => {
    const b = boxOf(e)!;
    const t = textOf(e, bound);
    let line = `- ${e.type} id "${e.id}"${t ? `: "${t}"` : ''} at (${Math.round(b.x1)}, ${Math.round(b.y1)}), ${Math.round(b.x2 - b.x1)}×${Math.round(b.y2 - b.y1)}`;
    if (e.type === 'frame') {
      const kids = live.filter((k) => L(k).frameId === e.id && !L(k).containerId);
      const names = kids.map((k) => textOf(k, bound)).filter(Boolean).slice(0, 8);
      line += `, ${kids.length} element${kids.length === 1 ? '' : 's'} inside${names.length ? ` (${names.join(', ')})` : ''}`;
    }
    if (e.type === 'arrow') {
      const end = (id?: string) => { const x = id ? byId.get(id) : undefined; return x ? `"${textOf(x, bound) || x.id}"` : 'nothing'; };
      line += `, from ${end(L(e).startBinding?.elementId)} to ${end(L(e).endBinding?.elementId)}`;
    }
    return line;
  });
  if (picked.length > max) lines.push(`- …and ${picked.length - max} more`);
  return lines.join('\n');
}

/* -------------------------------------------------------- sticky notes */

export const isNote = (e: El) => !e.isDeleted && L(e).customData?.cwNote === true;
const stripDone = (s: string) => s.replace(/\s*✅\s*$/u, '');

/** How many notes "Send notes" would send (cheap: no context search). */
export function countOpenNotes(elements: readonly El[]): number {
  const open = new Set<string>();
  for (const e of elements) if (isNote(e) && L(e).customData?.status !== 'done') open.add(e.id);
  if (!open.size) return 0;
  let n = 0;
  for (const e of elements) if (!e.isDeleted && L(e).containerId && open.has(L(e).containerId!) && stripDone(L(e).originalText ?? L(e).text ?? '').trim()) n++;
  return n;
}

/** Open notes (with text) and what is near them, for "Send notes". */
export function collectOpenNotes(elements: readonly El[], radius = NEARBY_PX): OpenNote[] {
  const live = elements.filter((e) => !e.isDeleted);
  const bound = boundTexts(live);
  const byId = new Map(live.map((e) => [e.id, e]));
  const out: OpenNote[] = [];
  for (const note of live) {
    if (!isNote(note) || L(note).customData?.status === 'done') continue;
    const t = bound.get(note.id);
    const text = stripDone((t ? (L(t).originalText ?? L(t).text) : '') ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const nb = boxOf(note)!;
    const nearby = live
      .filter((e) => e.id !== note.id && e.id !== L(note).frameId && !isNote(e) && !L(e).containerId && !L(e).customData?.cwNoteReply)
      .map((e) => ({ e, d: boxDistance(nb, boxOf(e)!), text: textOf(e, bound) }))
      .filter((x) => x.text && x.d <= radius)
      .sort((a, b) => a.d - b.d)
      .slice(0, 10)
      .map(({ e, text: tx }) => ({ id: e.id, kind: e.type, text: tx }));
    const frame = L(note).frameId ? byId.get(L(note).frameId!) : undefined;
    const lastReply = typeof L(note).customData?.reply === 'string' ? String(L(note).customData!.reply) : undefined;
    out.push({ id: note.id, text: clip(text, 1000), nearby, ...(frame ? { frame: textOf(frame, bound) || 'Frame' } : {}), ...(lastReply ? { lastReply } : {}) });
  }
  return out;
}

/** A yellow sticky note with its text, as an Excalidraw skeleton (customData marks it as a note for Claude). */
export function noteSkeleton(text: string, at: Pt, id: string = randomId()): ExcalidrawElementSkeleton {
  return {
    type: 'rectangle', id, x: Math.round(at.x), y: Math.round(at.y), width: NOTE_SIZE.width, height: NOTE_SIZE.height,
    backgroundColor: NOTE_STYLE.bg, strokeColor: NOTE_STYLE.stroke, fillStyle: 'solid', strokeWidth: 1, roughness: 1,
    roundness: { type: 3 }, customData: { cwNote: true, status: 'open', createdAt: Date.now() },
    label: { text: text.trim(), fontSize: 18, textAlign: 'left', verticalAlign: 'top', strokeColor: NOTE_STYLE.text },
  } as ExcalidrawElementSkeleton;
}

/** The middle of what the owner sees, in scene coordinates. */
export function viewportCenter(s: { scrollX: number; scrollY: number; width: number; height: number; zoom: { value: number } }): Pt {
  const z = s.zoom?.value || 1;
  return { x: -s.scrollX + s.width / 2 / z, y: -s.scrollY + s.height / 2 / z };
}

/** Where a new note goes: beside the selection (it is probably about it), else in the middle of the view. */
export function notePosition(view: Parameters<typeof viewportCenter>[0], selection: Box | null): Pt {
  if (selection) return { x: selection.x2 + 40, y: selection.y1 };
  const c = viewportCenter(view);
  return { x: c.x - NOTE_SIZE.width / 2, y: c.y - NOTE_SIZE.height / 2 };
}

/** Word-wrap for reply texts (Excalidraw text elements do not wrap by themselves). */
export function wrapText(s: string, width = 46): string {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else { out.push(line); line = word; }
      while (line.length > width) { out.push(line.slice(0, width)); line = line.slice(width); }
    }
    out.push(line);
  }
  return out.join('\n').trim();
}

/** Text skeleton for Claude's reply under a note. */
export function replySkeleton(note: El, reply: string): ExcalidrawElementSkeleton {
  return {
    type: 'text', id: randomId(), x: note.x, y: note.y + note.height + 10, text: wrapText(`Claude: ${reply}`),
    fontSize: 16, strokeColor: NOTE_STYLE.reply, customData: { cwNoteReply: note.id },
  } as ExcalidrawElementSkeleton;
}

/**
 * Apply Claude's note updates: done (green, ✅ appended), reopened, and replies (a blue text under the note, replacing
 * the previous one). `makeReply` turns a reply skeleton into elements (Excalidraw measures the text).
 */
export function applyNoteUpdates(scene: readonly El[], updates: readonly InboxNoteUpdate[], makeReply: (note: El, reply: string) => El[]):
  { elements: El[]; created: El[]; done: number; reopened: number; replied: number; warnings: string[] } {
  const elements = scene.slice();
  const created: El[] = [];
  const warnings: string[] = [];
  let done = 0, reopened = 0, replied = 0;
  const now = Date.now();
  for (const u of updates) {
    const i = elements.findIndex((e) => e.id === u.id && !e.isDeleted);
    if (i < 0 || !isNote(elements[i])) { warnings.push(`note "${u.id}" is not on the board any more`); continue; }
    let note = elements[i];
    const cd = L(note).customData ?? {};
    const ti = elements.findIndex((e) => !e.isDeleted && L(e).containerId === note.id);
    const setText = (fn: (s: string) => string) => {
      if (ti < 0) return;
      const t = L(elements[ti]);
      const text = fn(t.text ?? ''), original = fn(t.originalText ?? t.text ?? '');
      if (text !== t.text || original !== t.originalText) elements[ti] = bump(elements[ti], { text, originalText: original });
    };
    if (u.status === 'done' && cd.status !== 'done') {
      note = bump(note, { backgroundColor: NOTE_STYLE.doneBg, strokeColor: NOTE_STYLE.doneStroke, customData: { ...cd, status: 'done', doneAt: now } });
      setText((s) => (/✅\s*$/u.test(s) ? s : `${s.replace(/\s+$/, '')}${DONE_MARK}`));
      done++;
    } else if (u.status === 'open' && cd.status === 'done') {
      note = bump(note, { backgroundColor: NOTE_STYLE.bg, strokeColor: NOTE_STYLE.stroke, customData: { ...cd, status: 'open', doneAt: null } });
      setText(stripDone);
      reopened++;
    }
    if (u.reply) {
      for (let j = 0; j < elements.length; j++) {
        const e = elements[j];
        if (!e.isDeleted && L(e).customData?.cwNoteReply === note.id) elements[j] = bump(e, { isDeleted: true });
      }
      created.push(...makeReply(note, u.reply).map((e) => ({ ...e, frameId: L(note).frameId ?? null }) as El));
      note = note === elements[i] ? bump(note, { customData: { ...(L(note).customData ?? {}), reply: u.reply } }) : ({ ...note, customData: { ...(L(note).customData ?? {}), reply: u.reply } } as El);
      replied++;
    }
    elements[i] = note;
  }
  return { elements, created, done, reopened, replied, warnings };
}

/**
 * "replace": every element goes (as a deletion, so Ctrl+Z restores it) except the owner's sticky notes with their texts
 * and Claude's replies; links from kept notes to removed frames or arrows are dropped.
 */
export function clearForReplace(scene: readonly El[]): { elements: El[]; removed: number } {
  const keep = new Set<string>();
  for (const e of scene) if (isNote(e)) keep.add(e.id);
  for (const e of scene) {
    if (e.isDeleted) continue;
    const owner = L(e).containerId ?? (L(e).customData?.cwNoteReply as string | undefined);
    if (owner && keep.has(owner)) keep.add(e.id);
  }
  let removed = 0;
  const elements = scene.map((e) => {
    if (e.isDeleted) return e;
    if (!keep.has(e.id)) { removed++; return bump(e, { isDeleted: true }); }
    const frameGone = L(e).frameId && !keep.has(L(e).frameId!);
    const bound = L(e).boundElements;
    const boundKept = bound?.filter((b) => keep.has(b.id));
    if (!frameGone && (!bound || boundKept!.length === bound.length)) return e;
    return bump(e, { ...(frameGone ? { frameId: null } : {}), ...(bound && boundKept!.length !== bound.length ? { boundElements: boundKept } : {}) });
  });
  return { elements, removed };
}

/* ------------------------------------------------- skeleton preparation */

const SHAPES = new Set(['rectangle', 'ellipse', 'diamond']);
const TYPES = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line', 'frame']);
const FILLS = ['hachure', 'cross-hatch', 'solid', 'zigzag'];
const STROKES = ['solid', 'dashed', 'dotted'];
const ARROWHEADS = ['arrow', 'bar', 'dot', 'circle', 'circle_outline', 'triangle', 'triangle_outline', 'diamond', 'diamond_outline'];
const ALIGN = ['left', 'center', 'right'];
const VALIGN = ['top', 'middle', 'bottom'];
const COLOR_RE = /^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|[a-z]{3,24}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%a-z]+\))$/i;
const FONT_NAMES: Record<string, number> = { hand: 5, handwritten: 5, excalifont: 5, virgil: 1, normal: 6, sans: 6, nunito: 6, helvetica: 2, code: 8, mono: 8, monospace: 8, cascadia: 3 };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clampNum = (lo: number, hi: number) => (v: unknown) => (num(v) ? Math.min(hi, Math.max(lo, v)) : undefined);
const oneOf = (list: string[]) => (v: unknown) => (typeof v === 'string' && list.includes(v) ? v : undefined);
const colorOf = (v: unknown) => (typeof v === 'string' && COLOR_RE.test(v.trim()) ? v.trim() : undefined);
const fontOf = (v: unknown) => (num(v) && v >= 1 && v <= 9 ? Math.round(v) : typeof v === 'string' ? FONT_NAMES[v.toLowerCase()] : undefined);
const arrowheadOf = (v: unknown) => (v === null || v === 'none' ? null : oneOf(ARROWHEADS)(v));
function roundnessOf(v: unknown): { type: number; value?: number } | null | undefined {
  if (v === true || v === 'round' || v === 'rounded') return { type: 3 };
  if (v === false || v === null || v === 'sharp') return null;
  if (isObj(v) && num(v.type) && [1, 2, 3].includes(v.type)) return { type: v.type, ...(num(v.value) ? { value: v.value } : {}) };
  return undefined;
}
const STYLE: Record<string, (v: unknown) => unknown> = {
  strokeColor: colorOf, backgroundColor: colorOf, fillStyle: oneOf(FILLS), strokeStyle: oneOf(STROKES),
  strokeWidth: clampNum(0.5, 20), roughness: clampNum(0, 2), opacity: clampNum(0, 100), angle: (v) => (num(v) ? v : undefined),
  roundness: roundnessOf, locked: (v) => (typeof v === 'boolean' ? v : undefined),
  link: (v) => (typeof v === 'string' && /^(https?:\/\/|mailto:)/i.test(v) ? v.slice(0, 2000) : undefined),
  customData: (v) => (isObj(v) && JSON.stringify(v).length <= 10_000 ? v : undefined),
};
const TEXT_STYLE: Record<string, (v: unknown) => unknown> = {
  fontSize: clampNum(4, 200), fontFamily: fontOf, textAlign: oneOf(ALIGN), verticalAlign: oneOf(VALIGN), strokeColor: colorOf,
};

export interface BindingSpec { arrowId: string; start?: string; end?: string; routed: boolean }
export interface Prepared { skeletons: ExcalidrawElementSkeleton[]; bindings: BindingSpec[]; warnings: string[] }

/**
 * Clean Claude's element skeletons for convertToExcalidrawElements: known properties only, valid style values, ids made
 * unique on this board, groups kept separate from existing ones, frame children resolved. Arrow ends given by id are
 * taken out and returned as `bindings` (they may point at elements already on the board); bindArrows() routes them
 * after conversion and placement.
 */
export function prepareSkeletons(raw: ReadonlyArray<Record<string, unknown>>, opts: { live: ReadonlySet<string>; taken: ReadonlySet<string>; newId?: () => string }): Prepared {
  const newId = opts.newId ?? randomId;
  const warnings: string[] = [];
  const used = new Set(opts.taken);
  const idMap = new Map<string, string>();
  const finalIds = raw.map((r) => {
    if (typeof r.id !== 'string' || !r.id) return undefined;
    let id = r.id;
    for (let n = 2; used.has(id); n++) id = `${r.id}-${n}`;
    used.add(id);
    if (!idMap.has(r.id)) idMap.set(r.id, id);
    return id;
  });
  const groups = new Map<string, string>();
  const out: Array<Record<string, unknown>> = [];
  const bindings: BindingSpec[] = [];
  const routedIds = new Set<string>();
  let badStyle = 0;
  const copy = (src: Record<string, unknown>, dst: Record<string, unknown>, rules: Record<string, (v: unknown) => unknown>) => {
    for (const [k, fn] of Object.entries(rules)) {
      if (src[k] === undefined) continue;
      const v = fn(src[k]);
      if (v === undefined) badStyle++; else dst[k] = v;
    }
  };

  raw.forEach((r, i) => {
    const type = String(r.type);
    const id = finalIds[i];
    const where = `${type}${typeof r.id === 'string' ? ` "${r.id}"` : ` #${i + 1}`}`;
    if (!TYPES.has(type)) { warnings.push(`${where} was skipped: unsupported type`); return; }
    const sk: Record<string, unknown> = { type };
    if (id) sk.id = id;
    const hasXY = num(r.x) && num(r.y);
    if (hasXY) { sk.x = r.x; sk.y = r.y; }
    for (const k of ['width', 'height'] as const) if (num(r[k])) sk[k] = isLinearType(type) ? r[k] : Math.abs(r[k] as number);
    copy(r, sk, STYLE);
    if (Array.isArray(r.groupIds)) {
      sk.groupIds = r.groupIds.filter((g): g is string => typeof g === 'string' && !!g).map((g) => { if (!groups.has(g)) groups.set(g, newId()); return groups.get(g)!; });
    }
    if (type === 'text') {
      if (typeof r.text !== 'string' || !r.text.trim()) { warnings.push(`${where} was skipped: it has no text`); return; }
      sk.text = r.text;
      copy(r, sk, { fontSize: TEXT_STYLE.fontSize, fontFamily: TEXT_STYLE.fontFamily, textAlign: TEXT_STYLE.textAlign, verticalAlign: TEXT_STYLE.verticalAlign });
      delete sk.width; delete sk.height; // measured by Excalidraw
    }
    if ((SHAPES.has(type) || type === 'arrow') && r.label !== undefined) {
      const lab = typeof r.label === 'string' ? { text: r.label } : isObj(r.label) ? r.label : {};
      if (typeof lab.text === 'string' && lab.text.trim()) {
        const label: Record<string, unknown> = { text: lab.text };
        copy(lab, label, TEXT_STYLE);
        sk.label = label;
      }
    }
    if (isLinearType(type) && r.points !== undefined) {
      const pts = r.points;
      if (Array.isArray(pts) && pts.length >= 2 && pts.every((p) => Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]))) {
        const [ox, oy] = pts[0] as number[];
        sk.points = (pts as number[][]).map(([px, py]) => [px - ox, py - oy]);
        if (hasXY) { sk.x = (r.x as number) + ox; sk.y = (r.y as number) + oy; }
        delete sk.width; delete sk.height;
      } else warnings.push(`${where}: its points were not [x, y] pairs, so they were ignored`);
    }
    if (type === 'arrow') {
      copy(r, sk, { startArrowhead: arrowheadOf, endArrowhead: arrowheadOf });
      const resolved: { start?: string; end?: string } = {};
      for (const k of ['start', 'end'] as const) {
        const v = r[k];
        if (!isObj(v)) continue;
        if (typeof v.id === 'string' && v.id) {
          const target = idMap.get(v.id) ?? (opts.live.has(v.id) ? v.id : undefined);
          if (target) resolved[k] = target;
          else warnings.push(`${where}: its ${k} "${v.id}" is neither in this drawing nor on the board, so that end is not connected`);
        } else if (typeof v.type === 'string' && (SHAPES.has(v.type) || v.type === 'text')) {
          // Excalidraw draws that shape at this end of the arrow.
          const auto: Record<string, unknown> = { type: v.type };
          if (v.type === 'text') { if (typeof v.text !== 'string' || !v.text.trim()) continue; auto.text = v.text; }
          for (const dim of ['width', 'height'] as const) if (num(v[dim]) && v[dim] > 0) auto[dim] = v[dim];
          copy(v, auto, { strokeColor: colorOf, backgroundColor: colorOf, fillStyle: oneOf(FILLS) });
          sk[k] = auto;
        }
      }
      if (resolved.start && resolved.start === resolved.end) {
        warnings.push(`${where} pointed from an element to itself, so it is not connected`);
        delete resolved.start; delete resolved.end;
      }
      const routed = !!(resolved.start && resolved.end);
      if (!hasXY && !routed) { warnings.push(`${where} was skipped: it has no x/y and its two ends could not both be connected`); return; }
      if (!hasXY) { sk.x = 0; sk.y = 0; }
      if (resolved.start || resolved.end) {
        const arrowId = (sk.id as string | undefined) ?? newId();
        sk.id = arrowId;
        bindings.push({ arrowId, ...resolved, routed });
        if (routed) { routedIds.add(arrowId); delete sk.points; delete sk.width; delete sk.height; }
      }
    } else if (type !== 'frame' && !hasXY) {
      warnings.push(`${where} was skipped: it has no x and y`);
      return;
    }
    if (type === 'frame') {
      if (typeof r.name === 'string' && r.name.trim()) sk.name = r.name.trim().slice(0, 100);
      sk.children = Array.isArray(r.children) ? r.children : [];
      if (!sk.id) sk.id = newId();
    }
    out.push(sk);
  });

  // Frames: children by their final ids, only elements that made it; routed arrows join their frame after routing.
  const present = new Set(out.map((s) => s.id as string | undefined).filter(Boolean) as string[]);
  const kept = out.filter((sk) => {
    if (sk.type !== 'frame') return true;
    const mapped = (sk.children as unknown[]).map((c) => (typeof c === 'string' ? idMap.get(c) : undefined));
    const missing = mapped.filter((c) => !c || !present.has(c)).length;
    const kids = mapped.filter((c): c is string => !!c && present.has(c) && !routedIds.has(c));
    sk.children = [...new Set(kids)];
    if (!kids.length && !(num(sk.x) && num(sk.y) && num(sk.width) && num(sk.height))) {
      warnings.push(`frame${sk.name ? ` "${sk.name}"` : ''} was skipped: none of its children are in the drawing`);
      return false;
    }
    if (missing > 0 && kids.length) warnings.push(`frame${sk.name ? ` "${sk.name}"` : ''}: ${missing} of its children are not in the drawing`);
    return true;
  });
  if (badStyle) warnings.push(`${badStyle} style value${badStyle === 1 ? ' was' : 's were'} not valid and ${badStyle === 1 ? 'was' : 'were'} ignored`);
  return { skeletons: kept as unknown as ExcalidrawElementSkeleton[], bindings, warnings };
}

/**
 * Route and bind the arrows prepareSkeletons() took the ends from: straight between the two elements' outlines
 * (or from one element to the arrow's free end), with startBinding/endBinding set and the arrow listed in each target's
 * boundElements (targets already on the board get a bumped copy in `scene`). Arrow labels move to the new midpoint;
 * an arrow between two elements of one frame joins that frame.
 */
export function bindArrows(drawn: readonly El[], scene: readonly El[], bindings: readonly BindingSpec[], gap = ARROW_GAP): { drawn: El[]; scene: El[]; warnings: string[] } {
  const out = drawn.slice();
  const sc = scene.slice();
  const warnings: string[] = [];
  const iOut = new Map(out.map((e, i) => [e.id, i]));
  const iScene = new Map(sc.map((e, i) => [e.id, i]));
  const current = (id: string): El | undefined => {
    const i = iOut.get(id);
    if (i !== undefined) return out[i];
    const j = iScene.get(id);
    return j !== undefined && !sc[j].isDeleted ? sc[j] : undefined;
  };
  const target = (id: string): El | undefined => { const e = current(id); return e && L(e).containerId ? current(L(e).containerId!) : e; };
  const put = (e: El) => { const i = iOut.get(e.id); if (i !== undefined) out[i] = e; else { const j = iScene.get(e.id)!; sc[j] = bump(sc[j], { boundElements: L(e).boundElements }); } };
  const drop = new Set<string>();

  for (const b of bindings) {
    const arrow = current(b.arrowId);
    if (!arrow || arrow.type !== 'arrow') continue;
    const s = b.start ? target(b.start) : undefined;
    const t = b.end ? target(b.end) : undefined;
    if ((b.start && !s) || (b.end && !t)) {
      warnings.push(`an arrow lost its ${b.start && !s ? 'start' : 'end'}: that element is not on the board`);
      if (b.routed) { drop.add(arrow.id); continue; }
    }
    if (!s && !t) continue;
    const pts = L(arrow).points ?? [[0, 0], [arrow.width || 100, arrow.height || 0]];
    const first = { x: arrow.x + pts[0][0], y: arrow.y + pts[0][1] };
    const last = { x: arrow.x + pts[pts.length - 1][0], y: arrow.y + pts[pts.length - 1][1] };
    const { from, to } = routeEnds(s ?? first, t ?? last, gap);
    const dx = to.x - from.x, dy = to.y - from.y;
    const sameFrame = s && t && L(s).frameId && L(s).frameId === L(t).frameId ? L(s).frameId! : undefined;
    const routedArrow = {
      ...arrow, x: from.x, y: from.y, points: [[0, 0], [dx, dy]], width: Math.abs(dx), height: Math.abs(dy),
      startBinding: s ? { elementId: s.id, focus: 0, gap } : null, endBinding: t ? { elementId: t.id, focus: 0, gap } : null,
      ...(sameFrame && iOut.has(arrow.id) ? { frameId: sameFrame } : {}),
    } as unknown as El;
    out[iOut.get(arrow.id)!] = routedArrow;
    for (const tgt of [s, t]) {
      if (!tgt) continue;
      const fresh = current(tgt.id)!;
      const list = L(fresh).boundElements ?? [];
      if (!list.some((x) => x.id === arrow.id)) put({ ...fresh, boundElements: [...list, { id: arrow.id, type: 'arrow' }] } as unknown as El);
    }
    const li = out.findIndex((e) => L(e).containerId === arrow.id);
    if (li >= 0) {
      const lab = out[li];
      out[li] = { ...lab, x: from.x + dx / 2 - lab.width / 2, y: from.y + dy / 2 - lab.height / 2, ...(sameFrame ? { frameId: sameFrame } : {}) } as El;
    }
  }
  if (drop.size) {
    for (let i = out.length - 1; i >= 0; i--) if (drop.has(out[i].id) || drop.has(L(out[i]).containerId ?? '')) out.splice(i, 1);
  }
  return { drawn: out, scene: sc, warnings };
}

/** Elements to select and count: no labels inside containers, no members of a frame that is itself new. */
export function topLevelOf(els: readonly El[]): El[] {
  const frames = new Set(els.filter((e) => e.type === 'frame').map((e) => e.id));
  return els.filter((e) => !L(e).containerId && !(L(e).frameId && frames.has(L(e).frameId!)));
}

const translate = (els: readonly El[], dx: number, dy: number): El[] => (dx || dy ? els.map((e) => ({ ...e, x: e.x + dx, y: e.y + dy }) as El) : els.slice());

/** "flowchart", "sequence diagram"... from the first line of a Mermaid definition. */
export function mermaidKind(src: string): string {
  const lines = src.split('\n').map((l) => l.trim());
  let i = 0;
  if (lines[0] === '---') { i = lines.indexOf('---', 1) + 1; if (i <= 0) i = 1; }
  const first = lines.slice(i).find((l) => l && !l.startsWith('%%')) ?? '';
  const word = first.split(/[\s:{]/)[0].toLowerCase();
  const NAMES: Record<string, string> = {
    flowchart: 'flowchart', graph: 'flowchart', sequencediagram: 'sequence diagram', classdiagram: 'class diagram',
    erdiagram: 'ER diagram', statediagram: 'state diagram', 'statediagram-v2': 'state diagram', gantt: 'Gantt chart',
    pie: 'pie chart', mindmap: 'mind map', journey: 'user journey', timeline: 'timeline', gitgraph: 'git graph',
    quadrantchart: 'quadrant chart', 'xychart-beta': 'XY chart', 'sankey-beta': 'Sankey diagram', c4context: 'C4 diagram',
    requirementdiagram: 'requirement diagram', 'block-beta': 'block diagram', 'architecture-beta': 'architecture diagram',
  };
  return NAMES[word] ?? 'diagram';
}

/* -------------------------------------------------------------- applying */

const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });

const firstLines = (s: string, n = 4) => s.split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, n).join(' / ');

/** Remove the render id that Mermaid >= 11.13 puts in front of every element id ("<renderId>-entity-USER-0"). */
export function unprefixSvgIds(svg: string, renderId: string): string {
  return svg.split(`id="${renderId}-`).join('id="').split(`id='${renderId}-`).join("id='");
}

let mermaidShim: Promise<void> | null = null;
/**
 * Compatibility shim: @excalidraw/mermaid-to-excalidraw 2.2.2 finds ER, class and state diagram nodes by their plain
 * ids, but the installed Mermaid (11.17) prefixes them with the render id, so those diagrams fell back to a picture.
 * Unprefix the ids in the SVG that render() returns (the flowchart and sequence parsers match either way). Harmless
 * once both libraries agree again; remove it then. Also fixes the same diagrams in Excalidraw's own Mermaid dialog.
 */
function ensureMermaidShim(): Promise<void> {
  mermaidShim ??= import('mermaid').then((m) => {
    const mermaid = m.default as unknown as { render: (id: string, text: string, el?: Element) => Promise<{ svg: string }>; __cwUnprefixed?: boolean };
    if (mermaid.__cwUnprefixed || typeof mermaid.render !== 'function') return;
    const render = mermaid.render.bind(mermaid);
    mermaid.render = async (id, text, el) => {
      const r = await render(id, text, el);
      return typeof r?.svg === 'string' ? { ...r, svg: unprefixSvgIds(r.svg, id) } : r;
    };
    mermaid.__cwUnprefixed = true;
  }).catch(() => undefined); // without it, those diagram types still arrive as a picture
  return mermaidShim;
}

/** Thrown when the board changed (another board opened) while a drawing was being converted. */
export class InboxAbort extends Error {}

/**
 * Put one inbox item on the board: note updates, then the drawing (Mermaid or skeletons), replacing the board when
 * asked. One updateScene call, so it is all or nothing and a single Ctrl+Z. New elements are selected and scrolled
 * into view (note updates leave the owner's view alone). Throws with a readable message when the drawing cannot be used.
 */
export async function applyInboxItem(api: ExcalidrawImperativeAPI, item: InboxItem, opts: { scroll?: boolean; isCurrent?: () => boolean } = {}): Promise<InboxSummary> {
  const X = await import('@excalidraw/excalidraw');
  const hasDrawing = item.mermaid !== undefined || (item.elements?.length ?? 0) > 0;
  const summary: InboxSummary = { kind: item.mermaid !== undefined ? 'mermaid' : item.elements?.length ? 'elements' : 'notes', added: 0, warnings: [] };
  if (item.note) summary.note = item.note;
  const convert = (sk: readonly ExcalidrawElementSkeleton[], regenerateIds: boolean) => X.convertToExcalidrawElements(sk as ExcalidrawElementSkeleton[], { regenerateIds }) as unknown as El[];

  // Convert first (the slow, failure-prone part), then read the scene, so nothing the owner did meanwhile is lost.
  let mermaid: { elements: El[]; files: BinaryFileData[] } | null = null;
  if (item.mermaid !== undefined) {
    const [{ parseMermaidToExcalidraw }] = await Promise.all([import('@excalidraw/mermaid-to-excalidraw'), ensureMermaidShim()]);
    let parsed: Awaited<ReturnType<typeof parseMermaidToExcalidraw>>;
    try { parsed = await withTimeout(parseMermaidToExcalidraw(item.mermaid), MERMAID_TIMEOUT_MS, 'Reading the Mermaid diagram'); }
    catch (e) { throw new Error(`Mermaid could not read the diagram: ${firstLines(String((e as Error)?.message ?? e))}`, { cause: e }); }
    const files = Object.values(parsed.files ?? {}).map((f) => ({ ...f, created: (f as BinaryFileData).created ?? Date.now() }) as BinaryFileData);
    mermaid = { elements: convert(parsed.elements as unknown as ExcalidrawElementSkeleton[], true), files };
    summary.diagram = mermaidKind(item.mermaid);
    summary.picture = mermaid.elements.some((e) => e.type === 'image');
  }
  if (opts.isCurrent && !opts.isCurrent()) throw new InboxAbort('The board changed before the drawing was added');

  const before = api.getSceneElementsIncludingDeleted();
  let scene: El[] = before.slice();
  const extras: El[] = [];

  if (item.notes?.length) {
    const r = applyNoteUpdates(scene, item.notes, (note, reply) => convert([replySkeleton(note, reply)], false));
    scene = r.elements;
    extras.push(...r.created);
    if (r.done) summary.notesDone = r.done;
    if (r.reopened) summary.notesReopened = r.reopened;
    if (r.replied) summary.replies = r.replied;
    summary.warnings.push(...r.warnings);
  }

  let drawn: El[] = [];
  let files: BinaryFileData[] = [];
  if (hasDrawing) {
    if (item.replace) { const r = clearForReplace(scene); scene = r.elements; summary.replaced = r.removed; }
    const live = scene.filter((e) => !e.isDeleted);
    let bindings: BindingSpec[] = [];
    if (mermaid) { drawn = mermaid.elements; files = mermaid.files; }
    else {
      const prep = prepareSkeletons(item.elements ?? [], { live: new Set(live.map((e) => e.id)), taken: new Set(scene.map((e) => e.id)) });
      summary.warnings.push(...prep.warnings);
      bindings = prep.bindings;
      if (!prep.skeletons.length) throw new Error(`None of the elements could be drawn${prep.warnings.length ? ` (${prep.warnings.slice(0, 3).join('; ')})` : ''}`);
      try { drawn = convert(prep.skeletons, false); }
      catch (e) { throw new Error(`Excalidraw could not build the elements: ${(e as Error).message}`, { cause: e }); }
    }
    if (!drawn.length) throw new Error('The drawing has no elements the board can show');

    // Placement. Arrows that are routed below still sit at a placeholder spot: leave them (and their labels) out.
    const routed = new Set(bindings.filter((b) => b.routed).map((b) => b.arrowId));
    const placed = drawn.filter((e) => !routed.has(e.id) && !routed.has(L(e).containerId ?? ''));
    const addedBox = unionBox(placed.map(boxOf));
    const liveBoxes = live.map(boxOf).filter((b): b is Box => !!b);
    const inDrawing = new Set(drawn.map((e) => e.id));
    const anchors = bindings.flatMap((b) => [b.start, b.end]).filter((id): id is string => !!id && !inDrawing.has(id));
    let off = { dx: 0, dy: 0 };
    if (addedBox && item.position !== 'keep') {
      const anchorBox = unionBox(live.filter((e) => anchors.includes(e.id)).map(boxOf));
      off = anchorBox && !item.position ? findFreeSpot(liveBoxes, anchorBox, addedBox) : placementOffset(unionBox(liveBoxes), addedBox, item.position ?? 'right');
    }
    drawn = translate(drawn, off.dx, off.dy);
    if (bindings.length) {
      const r = bindArrows(drawn, scene, bindings);
      drawn = r.drawn; scene = r.scene;
      summary.warnings.push(...r.warnings);
    }

    if (item.frame) {
      if (drawn.some((e) => e.type === 'frame')) summary.warnings.push(`the drawing has its own frames, so it was not put in a frame "${item.frame}"`);
      else {
        const b = unionBox(drawn.map(boxOf))!;
        const id = randomId();
        const [frame] = X.restoreElements([{ type: 'frame', id, name: item.frame, x: b.x1 - FRAME_PAD, y: b.y1 - FRAME_PAD, width: b.x2 - b.x1 + 2 * FRAME_PAD, height: b.y2 - b.y1 + 2 * FRAME_PAD } as unknown as El], null) as unknown as El[];
        drawn = [frame, ...drawn.map((e) => (L(e).frameId ? e : ({ ...e, frameId: id }) as El))];
        summary.frame = item.frame;
      }
    }
    // What Claude drew: labels inside shapes and the frame added for "frame" are not counted.
    summary.added = drawn.filter((e) => !L(e).containerId).length - (summary.frame ? 1 : 0);
  }

  if (!hasDrawing && !extras.length && scene.every((e, i) => e === before[i])) return summary; // nothing changed (e.g. notes already done)
  if (opts.isCurrent && !opts.isCurrent()) throw new InboxAbort('The board changed before the drawing was added');
  const additions = withIndices(scene, [...drawn, ...extras]);
  if (files.length) api.addFiles(files);
  const top = topLevelOf(additions.slice(0, drawn.length));
  api.updateScene({
    elements: [...scene, ...additions],
    ...(hasDrawing ? { appState: { selectedElementIds: Object.fromEntries(top.map((e) => [e.id, true as const])), selectedGroupIds: {} } } : {}),
    captureUpdate: X.CaptureUpdateAction.IMMEDIATELY,
  });
  if (hasDrawing && opts.scroll !== false && top.length) {
    try { api.scrollToContent(additions.slice(0, drawn.length), { fitToContent: true, animate: true, duration: 400 }); } catch { /* cosmetic */ }
  }
  return summary;
}

/** Wait until the editor has loaded its scene (adding to a board that is still loading would be overwritten). */
export async function editorReady(api: ExcalidrawImperativeAPI, timeoutMs = 15_000): Promise<void> {
  const t0 = Date.now();
  while (api.getAppState().isLoading && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 60)); // let the editor record the loaded scene as saved before we change it
}

/* --------------------------------------------------------------- network */

const enc = encodeURIComponent;

/** Claim the waiting drawing (if any). Finish it with finishInbox, or it is handed out again after 20 s. */
export async function claimInbox(project: string, name: string): Promise<InboxClaim | null> {
  const r = await call<{ item: InboxItem | null; token?: string }>(`/api/boards/inbox?project=${enc(project)}&name=${enc(name)}&quiet=1`);
  return r.item && r.token ? { item: r.item, token: r.token } : null;
}

/** Confirm a claim (ok), or report why it could not be added (the reason goes to <name>.add.error.txt for Claude). */
export async function finishInbox(project: string, name: string, token: string, ok: boolean, error?: string): Promise<void> {
  await call('/api/boards/inbox/done', { body: { project, name, token, ok, ...(error ? { error: error.slice(0, 4000) } : {}) } });
}

/**
 * One-shot: take the waiting drawing and consume it at once (null when there is none). Prefer pullInbox(), which only
 * consumes it once it is on the board.
 */
export async function fetchInbox(project: string, name: string): Promise<InboxItem | null> {
  const c = await claimInbox(project, name);
  if (!c) return null;
  await finishInbox(project, name, c.token, true).catch(() => undefined);
  return c.item;
}

/** A readable one-liner for the owner. */
export function describeInboxResult(s: InboxSummary): string {
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const acts: string[] = [];
  if (s.kind !== 'notes') {
    const d = s.diagram ?? 'diagram';
    const what = s.kind === 'mermaid' ? `${/^([aeiouAEIOU]|ER\b|XY\b)/.test(d) ? 'an' : 'a'} ${d}${s.picture ? ' (as a picture)' : ` (${n(s.added, 'element')})`}` : n(s.added, 'element');
    const where = s.frame ? ` in frame "${s.frame}"` : '';
    acts.push(s.replaced !== undefined ? `replaced the board with ${what}${where} (${n(s.replaced, 'old element')} removed; Ctrl+Z brings them back)` : `added ${what}${where}`);
  }
  if (s.notesDone) acts.push(`finished ${n(s.notesDone, 'note')}`);
  if (s.notesReopened) acts.push(`reopened ${n(s.notesReopened, 'note')}`);
  if (s.replies) acts.push(`replied to ${n(s.replies, 'note')}`);
  if (!acts.length) acts.push('sent an update with nothing left to change');
  const list = acts.length > 1 ? `${acts.slice(0, -1).join(', ')} and ${acts[acts.length - 1]}` : acts[0];
  let msg = `Claude ${list}${s.note ? `: ${s.note}` : ''}.`;
  if (s.warnings.length) msg += ` Note: ${s.warnings[0]}${s.warnings.length > 1 ? ` (+${s.warnings.length - 1} more)` : ''}.`;
  return msg;
}

const inflight = new Map<string, Promise<PullResult>>();
const again = new Set<string>();

/**
 * The one call the board needs: on open and whenever the watcher says <name>.add.json changed. Waits for the editor,
 * claims the drawing, adds it, confirms it (or records why not for Claude), tells the owner, and dispatches
 * `cw-board-inbox`. Calls for one board never overlap; a call during a pull makes it look again when done. If the
 * board switches mid-way, the claim is left to expire and the drawing is handed out again later.
 */
export function pullInbox(o: { getApi: () => ExcalidrawImperativeAPI | null; project: string; name: string; notify?: Notify }): Promise<PullResult> {
  const key = `${o.project}\n${o.name}`;
  const running = inflight.get(key);
  if (running) { again.add(key); return running; }
  const p = (async () => {
    let result: PullResult = { status: 'empty' };
    for (let round = 0; round < 10; round++) {
      again.delete(key);
      const r = await pullOnce(o);
      if (r.status !== 'empty') result = r;
      if (r.status === 'skipped' && !again.has(key)) break; // a call that came in meanwhile (e.g. the new board's editor) runs
      if (r.status !== 'applied' && !again.has(key)) break; // after a drawing, look for the next one straight away
    }
    return result;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function pullOnce(o: { getApi: () => ExcalidrawImperativeAPI | null; project: string; name: string; notify?: Notify }): Promise<PullResult> {
  const api = o.getApi();
  if (!api) return { status: 'skipped' };
  await editorReady(api);
  const isCurrent = () => o.getApi() === api;
  if (!isCurrent()) return { status: 'skipped' };
  const emit = (detail: Omit<InboxEventDetail, 'project' | 'name'>) => {
    try { window.dispatchEvent(new CustomEvent<InboxEventDetail>('cw-board-inbox', { detail: { project: o.project, name: o.name, ...detail } })); } catch { /* no window (tests) */ }
  };
  let claim: InboxClaim | null;
  try { claim = await claimInbox(o.project, o.name); } catch (e) {
    const error = (e as Error).message;
    o.notify?.(error, 'error'); emit({ error });
    return { status: 'failed', error };
  }
  if (!claim) return { status: 'empty' };
  if (!isCurrent()) return { status: 'skipped' };
  try {
    const summary = await applyInboxItem(api, claim.item, { isCurrent });
    await finishInbox(o.project, o.name, claim.token, true).catch(() => undefined);
    o.notify?.(describeInboxResult(summary), summary.warnings.length ? 'info' : 'success');
    emit({ summary });
    return { status: 'applied', summary };
  } catch (e) {
    if (e instanceof InboxAbort) return { status: 'skipped' };
    const reason = (e as Error)?.message || String(e);
    await finishInbox(o.project, o.name, claim.token, false, reason).catch(() => undefined);
    const error = `Claude's drawing for "${o.name}" could not be added: ${firstLines(reason, 2)}. The reason is in docs/design/${o.name}.add.error.txt for Claude.`;
    o.notify?.(error, 'error'); emit({ error });
    return { status: 'failed', error };
  }
}
