import type { Pt } from './logic';

/**
 * Mark up a page: the pure parts of one marked page, a "sheet". A red pen for circling, a yellow
 * highlighter (a wide see-through stroke) and numbered notes placed at a spot, as many of each as the owner likes. Everything is in the frozen picture's own pixels, so the
 * picture that goes to Claude keeps its full size. Notes are numbered 1, 2, 3… in the order they are on the sheet; taking
 * one away numbers the rest again.
 */

export type PageTool = 'pen' | 'highlight' | 'note';
export interface Stroke { kind: 'pen' | 'highlight'; pts: Pt[] }
export interface PageNote { id: string; at: Pt; text: string }
export interface Sheet { strokes: Stroke[]; notes: PageNote[] }
export const EMPTY_SHEET: Sheet = { strokes: [], notes: [] };

export const PEN_COLOR = '#ef1c1c';
export const HIGHLIGHT_COLOR = '#ffe500';
export const MARKER_COLOR = '#dc2626';

/** The pen's width for a picture this size: thin on a small one, still easy to see on a big screen's picture. */
export const penWidth = (w: number, h: number) => Math.max(3, Math.round(Math.max(w, h) / 360));
/** The highlighter is wide, about a line of text. */
export const highlightWidth = (w: number, h: number) => Math.max(14, Math.round(Math.max(w, h) / 70));
/** A note marker's radius. */
export const markerRadius = (w: number, h: number) => Math.max(14, Math.round(Math.max(w, h) / 75));

/** The parts of a 2D canvas a sheet is drawn with (a real canvas's context, or a test's stand-in). */
export interface SheetDraw {
  strokeStyle: string | CanvasGradient | CanvasPattern; fillStyle: string | CanvasGradient | CanvasPattern; lineWidth: number;
  lineCap: CanvasLineCap; lineJoin: CanvasLineJoin; font: string; textBaseline: CanvasTextBaseline; textAlign: CanvasTextAlign;
  globalAlpha: number; globalCompositeOperation: GlobalCompositeOperation;
  beginPath(): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; stroke(): void; fill(): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void; fillText(t: string, x: number, y: number): void; save(): void; restore(): void;
}

/** One stroke. The highlighter multiplies its yellow into the page, so the words under it stay dark and readable. */
export function drawStroke(g: SheetDraw, s: Stroke, w: number, h: number): void {
  if (!s.pts.length) return;
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  if (s.kind === 'highlight') { g.globalAlpha = 0.45; g.globalCompositeOperation = 'multiply'; g.strokeStyle = HIGHLIGHT_COLOR; g.lineWidth = highlightWidth(w, h); }
  else { g.strokeStyle = PEN_COLOR; g.lineWidth = penWidth(w, h); }
  // One path for the whole stroke: a highlight crossing itself doesn't get darker where it overlaps.
  g.beginPath();
  const [p0, ...rest] = s.pts;
  g.moveTo(p0.x, p0.y);
  if (!rest.length) g.lineTo(p0.x + 0.01, p0.y);
  for (const p of rest) g.lineTo(p.x, p.y);
  g.stroke();
  g.restore();
}

/** A note's marker: a red disc with a white edge and its number. */
export function drawMarker(g: SheetDraw, at: Pt, n: number, w: number, h: number): void {
  const r = markerRadius(w, h);
  g.save();
  g.beginPath(); g.arc(at.x, at.y, r, 0, Math.PI * 2);
  g.fillStyle = MARKER_COLOR; g.fill();
  g.lineWidth = Math.max(2, r / 5); g.strokeStyle = '#ffffff'; g.stroke();
  g.fillStyle = '#ffffff';
  g.font = `700 ${Math.round(r * (n > 9 ? 1.05 : 1.25))}px system-ui, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(n), at.x, at.y + r * 0.06);
  g.restore();
}

/** The whole sheet: the strokes in the order they were drawn, then the note markers on top. */
export function drawSheet(g: SheetDraw, sheet: Sheet, w: number, h: number): void {
  for (const s of sheet.strokes) drawStroke(g, s, w, h);
  sheet.notes.forEach((n, i) => drawMarker(g, n.at, i + 1, w, h));
}

/** The note whose marker is at `p` (the top one when markers overlap), or null. `slack`: extra room around a marker. */
export function noteAt(sheet: Sheet, p: Pt, w: number, h: number, slack = 4): string | null {
  const r = markerRadius(w, h) + slack;
  for (let i = sheet.notes.length - 1; i >= 0; i--) {
    const n = sheet.notes[i];
    if ((n.at.x - p.x) ** 2 + (n.at.y - p.y) ** 2 <= r * r) return n.id;
  }
  return null;
}

let seq = 0;
export const newNoteId = () => `n${Date.now().toString(36)}${(++seq).toString(36)}`;

export const addStroke = (s: Sheet, st: Stroke): Sheet => ({ ...s, strokes: [...s.strokes, st] });
export const addNote = (s: Sheet, n: PageNote): Sheet => ({ ...s, notes: [...s.notes, n] });
export const moveNote = (s: Sheet, id: string, at: Pt): Sheet => ({ ...s, notes: s.notes.map((n) => (n.id === id ? { ...n, at } : n)) });
export const setNoteText = (s: Sheet, id: string, text: string): Sheet => ({ ...s, notes: s.notes.map((n) => (n.id === id ? { ...n, text } : n)) });
export const removeNote = (s: Sheet, id: string): Sheet => ({ ...s, notes: s.notes.filter((n) => n.id !== id) });
/** A note's number on the sheet (1 first), or 0 when it isn't there. */
export const noteNumber = (s: Sheet, id: string) => s.notes.findIndex((n) => n.id === id) + 1;

/** Anything on the sheet worth sending. */
export const isMarked = (s: Sheet) => s.strokes.length > 0 || s.notes.length > 0;

/** What goes with the picture: the notes by number, and how many strokes of each kind. */
export function sheetSummary(s: Sheet): { notes: Array<{ n: number; text: string }>; pens: number; highlights: number } {
  return {
    notes: s.notes.map((n, i) => ({ n: i + 1, text: n.text })),
    pens: s.strokes.filter((x) => x.kind === 'pen').length,
    highlights: s.strokes.filter((x) => x.kind === 'highlight').length,
  };
}

/** Undo, one mark at a time: the sheets before each change, newest last. */
export interface History { past: Sheet[]; now: Sheet }
export const commit = (h: History, next: Sheet): History => ({ past: [...h.past, h.now], now: next });
export const undo = (h: History): History => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1] } : h);
/** Change the sheet without an undo step (typing a note's words). */
export const edit = (h: History, next: Sheet): History => ({ ...h, now: next });
