/**
 * What changed between two versions of a diagram: boxes by id, arrows by
 * edge id, the removed ones kept whole so the canvas can draw them as ghosts, and how many text lines came and went.
 * Also the line diff model/merge.ts builds on.
 */
import type { DEdge, DNode, Diagram, Highlights } from './types';

export type LineOp = { t: '=' ; a: number; b: number } | { t: '-'; a: number } | { t: '+'; b: number };

/** Past this much work the middle of a diff is treated as all replaced: still right, just not the smallest. */
const MAX_TRACE = 4_000_000;

/** The shortest line edit from a to b (Myers' algorithm, the same result as a longest common subsequence). */
export function lineDiff(a: string[], b: string[]): LineOp[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const ops: LineOp[] = [];
  for (let i = 0; i < pre; i++) ops.push({ t: '=', a: i, b: i });
  ops.push(...middle(a, b, pre, a.length - suf, pre, b.length - suf));
  for (let i = suf; i > 0; i--) ops.push({ t: '=', a: a.length - i, b: b.length - i });
  return ops;
}

function middle(a: string[], b: string[], a0: number, a1: number, b0: number, b1: number): LineOp[] {
  const n = a1 - a0;
  const m = b1 - b0;
  const replaceAll = () => {
    const out: LineOp[] = [];
    for (let i = a0; i < a1; i++) out.push({ t: '-', a: i });
    for (let j = b0; j < b1; j++) out.push({ t: '+', b: j });
    return out;
  };
  if (!n || !m) return replaceAll();
  const max = n + m;
  const off = max;
  let v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let work = 0;
  let found = -1;
  for (let d = 0; d <= max; d++) {
    // Round d only reads diagonals -d..d of the round before, so that window is all it keeps.
    trace.push(v.slice(off - d, off + d + 1));
    work += 2 * d + 1;
    if (work > MAX_TRACE) return replaceAll();
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++; }
      next[off + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    v = next;
    if (found !== -1) break;
  }
  // Walk back through the saved rounds (trace[d] is how far each diagonal reached before round d) to recover the edit.
  const out: LineOp[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const pv = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && pv[d + k - 1] < pv[d + k + 1]);
    const pk = down ? k + 1 : k - 1;
    const px = pv[d + pk];
    const py = px - pk;
    const sx = down ? px : px + 1;
    while (x > sx) { out.push({ t: '=', a: a0 + x - 1, b: b0 + y - 1 }); x--; y--; }
    if (down) out.push({ t: '+', b: b0 + py });
    else out.push({ t: '-', a: a0 + px });
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) { out.push({ t: '=', a: a0 + x - 1, b: b0 + y - 1 }); x--; y--; }
  return out.reverse();
}

/** A text's lines for counting (line breaks off, no empty line after a final break). */
export function textLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r?\n$/, '').split(/\r?\n/);
}

function sameAttrs(x: DNode, y: DNode): boolean {
  return JSON.stringify(x.attributes ?? []) === JSON.stringify(y.attributes ?? []);
}

function nodeChanged(x: DNode, y: DNode): boolean {
  return x.label !== y.label || x.shape !== y.shape || (x.group ?? '') !== (y.group ?? '') || !sameAttrs(x, y) || (x.description ?? '') !== (y.description ?? '');
}

function edgeChanged(x: DEdge, y: DEdge): boolean {
  if (x.label !== y.label || x.arrow !== y.arrow || x.rawArrow !== y.rawArrow) return true;
  const ex = x.er;
  const ey = y.er;
  if (!ex || !ey) return !!ex !== !!ey;
  return ex.fromEnd !== ey.fromEnd || ex.toEnd !== ey.toEnd || ex.identifying !== ey.identifying;
}

export function diffDiagrams(before: Diagram, beforeText: string, after: Diagram, afterText: string): Highlights {
  const h: Highlights = { nodes: {}, edges: {}, removedNodes: [], removedEdges: [], linesAdded: 0, linesRemoved: 0 };
  const bn = new Map(before.nodes.map((n) => [n.id, n]));
  const an = new Map(after.nodes.map((n) => [n.id, n]));
  for (const n of after.nodes) {
    const old = bn.get(n.id);
    if (!old) h.nodes[n.id] = 'added';
    else if (nodeChanged(old, n)) h.nodes[n.id] = 'changed';
  }
  for (const n of before.nodes) if (!an.has(n.id)) h.removedNodes.push(n);
  const be = new Map(before.edges.map((e) => [e.id, e]));
  const ae = new Map(after.edges.map((e) => [e.id, e]));
  for (const e of after.edges) {
    const old = be.get(e.id);
    if (!old) h.edges[e.id] = 'added';
    else if (edgeChanged(old, e)) h.edges[e.id] = 'changed';
  }
  for (const e of before.edges) if (!ae.has(e.id)) h.removedEdges.push(e);
  if (beforeText !== afterText) {
    for (const op of lineDiff(textLines(beforeText), textLines(afterText))) {
      if (op.t === '+') h.linesAdded++;
      else if (op.t === '-') h.linesRemoved++;
    }
  }
  return h;
}
