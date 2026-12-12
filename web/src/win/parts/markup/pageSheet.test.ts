import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  EMPTY_SHEET, addNote, addStroke, commit, drawSheet, edit, highlightWidth, isMarked, markerRadius, moveNote, noteAt, noteNumber, penWidth, removeNote,
  setNoteText, sheetSummary, undo, HIGHLIGHT_COLOR, PEN_COLOR, type Sheet, type SheetDraw,
} from './pageSheet';
import { burnSheet } from './pageRender';

// Mark up a page: one marked page ("sheet") of red pen strokes, yellow highlights and numbered notes, in picture pixels.

/** A canvas stand-in that writes down what is drawn, with the style each stroke and fill had. */
function recorder() {
  const log: string[] = [];
  const state = { strokeStyle: '', fillStyle: '', lineWidth: 0, globalAlpha: 1, globalCompositeOperation: 'source-over' };
  const stack: Array<typeof state> = [];
  const g = new Proxy(state as unknown as SheetDraw, {
    get: (_t, k: string) => {
      if (k in state) return (state as Record<string, unknown>)[k];
      if (k === 'save') return () => stack.push({ ...state });
      if (k === 'restore') return () => Object.assign(state, stack.pop());
      if (k === 'stroke') return () => log.push(`stroke ${state.strokeStyle} w${state.lineWidth} a${state.globalAlpha} ${state.globalCompositeOperation}`);
      if (k === 'fill') return () => log.push(`fill ${state.fillStyle}`);
      if (k === 'fillText') return (s: string) => log.push(`text ${s}`);
      if (k === 'moveTo' || k === 'lineTo') return (x: number, y: number) => log.push(`${k} ${Math.round(x)},${Math.round(y)}`);
      return () => undefined;
    },
    set: (_t, k: string, v) => { (state as Record<string, unknown>)[k] = v; return true; },
  });
  return { g, log };
}

afterEach(() => vi.restoreAllMocks());

describe('a marked page', () => {
  const a = { id: 'a', at: { x: 100, y: 100 }, text: 'first' };
  const b = { id: 'b', at: { x: 300, y: 100 }, text: 'second' };
  const c = { id: 'c', at: { x: 500, y: 100 }, text: '' };

  it('notes are numbered in order; taking one away numbers the rest again', () => {
    let s: Sheet = [a, b, c].reduce(addNote, EMPTY_SHEET);
    expect([noteNumber(s, 'a'), noteNumber(s, 'b'), noteNumber(s, 'c'), noteNumber(s, 'zz')]).toEqual([1, 2, 3, 0]);
    s = removeNote(s, 'a');
    expect([noteNumber(s, 'b'), noteNumber(s, 'c')]).toEqual([1, 2]);
    s = setNoteText(moveNote(s, 'c', { x: 9, y: 9 }), 'c', 'third');
    expect(s.notes[1]).toEqual({ id: 'c', at: { x: 9, y: 9 }, text: 'third' });
    expect(sheetSummary(addStroke(addStroke(s, { kind: 'pen', pts: [{ x: 1, y: 1 }] }), { kind: 'highlight', pts: [{ x: 1, y: 1 }] })))
      .toEqual({ notes: [{ n: 1, text: 'second' }, { n: 2, text: 'third' }], pens: 1, highlights: 1 });
  });

  it('a click finds the marker under it (the top one), with a little room around it', () => {
    const s = [a, { ...b, at: { x: 105, y: 100 } }].reduce(addNote, EMPTY_SHEET);
    const r = markerRadius(800, 600);
    expect(noteAt(s, { x: 104, y: 100 }, 800, 600)).toBe('b');
    expect(noteAt(s, { x: 105 + r + 3, y: 100 }, 800, 600)).toBe('b');
    expect(noteAt(s, { x: 400, y: 400 }, 800, 600)).toBeNull();
  });

  it('Undo goes back one mark at a time; typing a note is no undo step', () => {
    let h = { past: [] as Sheet[], now: EMPTY_SHEET };
    h = commit(h, addStroke(h.now, { kind: 'pen', pts: [{ x: 1, y: 1 }] }));
    h = commit(h, addNote(h.now, a));
    h = edit(h, setNoteText(h.now, 'a', 'typed'));
    expect(h.past).toHaveLength(2);
    expect(isMarked(h.now)).toBe(true);
    h = undo(h);
    expect(h.now.notes).toHaveLength(0);
    expect(h.now.strokes).toHaveLength(1);
    h = undo(undo(h));
    expect(h.now).toEqual(EMPTY_SHEET);
    expect(isMarked(h.now)).toBe(false);
  });

  it('draws the strokes in order (the highlighter wide, see-through, multiplied in) and the numbered markers on top', () => {
    const { g, log } = recorder();
    const s: Sheet = { strokes: [{ kind: 'highlight', pts: [{ x: 0, y: 10 }, { x: 100, y: 10 }] }, { kind: 'pen', pts: [{ x: 5, y: 5 }] }], notes: [a, b] };
    drawSheet(g, s, 1600, 900);
    expect(log).toEqual([
      'moveTo 0,10', 'lineTo 100,10', `stroke ${HIGHLIGHT_COLOR} w${highlightWidth(1600, 900)} a0.45 multiply`,
      'moveTo 5,5', 'lineTo 5,5', `stroke ${PEN_COLOR} w${penWidth(1600, 900)} a1 source-over`,
      'fill #dc2626', `stroke #ffffff w${markerRadius(1600, 900) / 5} a1 source-over`, 'text 1',
      'fill #dc2626', `stroke #ffffff w${markerRadius(1600, 900) / 5} a1 source-over`, 'text 2',
    ]);
  });

  it('the picture that goes to Claude is the frozen one at its own size with the sheet drawn in, as a PNG', async () => {
    const drawn: string[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return new Proxy({}, { get: (_t, k: string) => (k === 'drawImage' ? () => drawn.push(`picture on ${this.width}x${this.height}`) : k === 'fillText' ? (t: string) => drawn.push(`marker ${t}`) : () => undefined), set: () => true }) as never;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback, type?: string) { cb(new Blob([`${this.width}x${this.height}`], { type })); });
    const blob = await burnSheet({ naturalWidth: 1600, naturalHeight: 900 } as HTMLImageElement, { strokes: [], notes: [a] });
    expect(blob.type).toBe('image/png');
    expect(await blob.text()).toBe('1600x900');
    expect(drawn).toEqual(['picture on 1600x900', 'marker 1']);
  });
});
