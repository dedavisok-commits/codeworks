/**
 * A three-way merge of text lines: the window's unsaved edits (ours) and a
 * change on disk (theirs), both made from the text last read (base). Changes to different lines are combined; the same
 * change on both sides is taken once; different changes to the same lines (or touching the same spot) are a clash:
 * clean false, and the text is theirs (the window keeps ours as a separate diagram, so nothing is lost).
 */
import type { MergeResult } from './types';
import { lineDiff } from './diff';

/** Lines with their line breaks, so joining them gives the text back byte for byte. */
function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** One change of a side: base lines [start, end) replaced by `lines`. */
interface Hunk { start: number; end: number; lines: string[]; side: 'ours' | 'theirs' }

function hunks(base: string[], other: string[], side: Hunk['side']): Hunk[] {
  const out: Hunk[] = [];
  let cur: Hunk | null = null;
  let ai = 0;
  for (const op of lineDiff(base, other)) {
    if (op.t === '=') {
      if (cur) { out.push(cur); cur = null; }
      ai = op.a + 1;
      continue;
    }
    if (!cur) cur = { start: ai, end: ai, lines: [], side };
    if (op.t === '-') { cur.end = op.a + 1; ai = op.a + 1; } else cur.lines.push(other[op.b]);
  }
  if (cur) out.push(cur);
  return out;
}

/** True when a hunk overlaps the region, or touches it where one of them only inserts (both would land in one spot). */
function overlaps(h: Hunk, s: number, e: number): boolean {
  if (h.start < e && s < h.end) return true;
  if (h.start === h.end && s <= h.start && h.start <= e) return true;
  if (s === e && h.start <= s && s <= h.end) return true;
  return false;
}

/** The region [s, e) of base with one side's hunks applied. */
function applyIn(base: string[], s: number, e: number, hs: Hunk[]): string {
  let out = '';
  let pos = s;
  for (const h of hs) {
    out += base.slice(pos, h.start).join('') + h.lines.join('');
    pos = h.end;
  }
  return out + base.slice(pos, e).join('');
}

export function merge3(base: string, ours: string, theirs: string): MergeResult {
  if (ours === theirs) return { text: ours, clean: true };
  if (ours === base) return { text: theirs, clean: true };
  if (theirs === base) return { text: ours, clean: true };
  const b = linesOf(base);
  const all = [...hunks(b, linesOf(ours), 'ours'), ...hunks(b, linesOf(theirs), 'theirs')].sort((x, y) => x.start - y.start || x.end - y.end);
  let out = '';
  let pos = 0;
  let i = 0;
  while (i < all.length) {
    let s = all[i].start;
    let e = all[i].end;
    const group = [all[i++]];
    for (let grew = true; grew; ) {
      grew = false;
      for (let j = i; j < all.length; j++) {
        if (overlaps(all[j], s, e)) {
          s = Math.min(s, all[j].start);
          e = Math.max(e, all[j].end);
          group.push(...all.splice(j, 1));
          grew = true;
          break;
        }
      }
    }
    const o = group.filter((h) => h.side === 'ours').sort((x, y) => x.start - y.start);
    const t = group.filter((h) => h.side === 'theirs').sort((x, y) => x.start - y.start);
    const ot = applyIn(b, s, e, o);
    const tt = applyIn(b, s, e, t);
    if (o.length && t.length && ot !== tt) return { text: theirs, clean: false };
    out += b.slice(pos, s).join('') + (o.length ? ot : tt);
    pos = e;
  }
  return { text: out + b.slice(pos).join(''), clean: true };
}
