import * as dagre from '@dagrejs/dagre';
import { STATE_END, STATE_START, type DNode, type Diagram, type Direction, type Layout, type NodeShape } from './model/types';

/**
 * The Flowchart canvas's geometry: how big a box is, where boxes go when the
 * file gives them no place (auto-arrange, with dagre), where an arrow meets a box's edge, and the frames drawn behind a
 * subgraph's members. Pure: no React, no DOM. Positions are a box's top-left corner (what React Flow uses and what the
 * layout file stores).
 */

export interface Size { w: number; h: number }
export type Pos = { x: number; y: number };

const CHAR_W = 7.4;
const LINE_H = 18;

const labelLines = (label: string): string[] => (label || ' ').split(/<br\s*\/?>|\n/i);
const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/** The text of one table column as the Inspector and the box show it: `string name PK "comment"`. */
/** The least room between two boxes placed by themselves. */
const GAP = 16;

/**
 * A state diagram's start and end dots, always on the canvas: Mermaid can't write a lone `[*]`, so a dot only reaches the
 * file with its first arrow (addEdge from STATE_START or to STATE_END). Until then it is drawn here and has nothing to
 * delete. Every other kind comes back as it was.
 */
export function withStateDots(d: Diagram): Diagram {
  if (d.kind !== 'state') return d;
  const has = (id: string) => d.nodes.some((n) => n.id === id);
  const dots: DNode[] = [
    ...(has(STATE_START) ? [] : [{ id: STATE_START, label: 'Start', shape: 'start' as const }]),
    ...(has(STATE_END) ? [] : [{ id: STATE_END, label: 'End', shape: 'end' as const }]),
  ];
  return dots.length ? { ...d, nodes: [...d.nodes, ...dots] } : d;
}

export function attributeText(a: { type: string; name: string; keys: string[]; comment?: string }): string {
  return [a.type, a.name, a.keys.length ? a.keys.join(',') : '', a.comment ? `"${a.comment}"` : ''].filter(Boolean).join(' ');
}

/** A box's size in pixels, estimated from its label, shape and (database tables) columns. */
export function nodeSize(node: DNode): Size {
  const lines = labelLines(node.label);
  const chars = Math.max(1, ...lines.map((l) => l.length));
  const textW = chars * CHAR_W;
  const textH = lines.length * LINE_H;
  switch (node.shape) {
    case 'start':
    case 'end':
      return { w: 24, h: 24 };
    case 'choice':
      return { w: 32, h: 32 };
    case 'fork':
    case 'join':
      return { w: 90, h: 8 };
    case 'entity': {
      const rows = node.attributes ?? [];
      const rowW = Math.max(0, ...rows.map((a) => attributeText(a).length * CHAR_W + 28));
      return { w: Math.round(clamp(Math.max(textW + 40, rowW), 150, 380)), h: 34 + (rows.length ? rows.length * 22 + 6 : 12) };
    }
    case 'state': {
      const desc = node.description ? node.description.split('\n') : [];
      const descW = Math.max(0, ...desc.map((l) => l.length * 6.6));
      return { w: Math.round(clamp(Math.max(textW, descW) + 44, 100, 280)), h: Math.max(44, textH + 24 + desc.length * 16) };
    }
    case 'diamond': {
      const w = clamp(textW * 1.5 + 40, 110, 300);
      return { w: Math.round(w), h: Math.round(Math.max(70, w * 0.55, (textH + 24) * 1.6)) };
    }
    case 'circle':
    case 'doublecircle': {
      const d = clamp(Math.max(textW + 30, textH + 30), 64, 170) + (node.shape === 'doublecircle' ? 10 : 0);
      return { w: Math.round(d), h: Math.round(d) };
    }
    case 'hexagon':
    case 'parallelogram':
    case 'parallelogramAlt':
    case 'trapezoid':
    case 'trapezoidAlt':
    case 'asymmetric':
      return { w: Math.round(clamp(textW + 70, 110, 300)), h: Math.max(48, textH + 26) };
    case 'stadium':
    case 'subroutine':
      return { w: Math.round(clamp(textW + 56, 100, 290)), h: Math.max(44, textH + 24) };
    case 'cylinder':
      return { w: Math.round(clamp(textW + 40, 96, 280)), h: Math.max(62, textH + 38) };
    default:
      return { w: Math.round(clamp(textW + 40, 96, 280)), h: Math.max(44, textH + 24) };
  }
}

type RankDir = 'TB' | 'BT' | 'LR' | 'RL';
function rankDir(diagram: Diagram): RankDir {
  if (diagram.kind === 'er') return 'LR';
  const d: Direction | undefined = diagram.direction;
  return d === 'BT' || d === 'LR' || d === 'RL' ? d : 'TB';
}

/** dagre's answer for every box, as top-left corners. Throws when dagre can't lay the graph out. */
function dagrePositions(diagram: Diagram, compound: boolean): Record<string, Pos> {
  const dir = rankDir(diagram);
  const g = new dagre.graphlib.Graph({ multigraph: true, compound });
  g.setGraph({ rankdir: dir, nodesep: dir === 'LR' || dir === 'RL' ? 36 : 48, ranksep: diagram.kind === 'er' ? 90 : 64, edgesep: 20, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  const sizes: Record<string, Size> = {};
  const ids = new Set<string>();
  for (const n of diagram.nodes) {
    sizes[n.id] = nodeSize(n);
    ids.add(n.id);
    g.setNode(n.id, { width: sizes[n.id].w, height: sizes[n.id].h });
  }
  if (compound) {
    const groupIds = new Set(diagram.groups.map((gr) => gr.id));
    for (const gr of diagram.groups) g.setNode(`g:${gr.id}`, {});
    for (const gr of diagram.groups) if (gr.parent && groupIds.has(gr.parent)) g.setParent(`g:${gr.id}`, `g:${gr.parent}`);
    for (const n of diagram.nodes) if (n.group && groupIds.has(n.group)) g.setParent(n.id, `g:${n.group}`);
  }
  for (const e of diagram.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    const lab = e.label ? { width: Math.min(160, e.label.length * 6.6 + 10), height: 18, labelpos: 'c' } : {};
    g.setEdge(e.from, e.to, lab, e.id);
  }
  dagre.layout(g);
  const out: Record<string, Pos> = {};
  for (const n of diagram.nodes) {
    const p = g.node(n.id);
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new Error('dagre gave no place for ' + n.id);
    out[n.id] = { x: Math.round(p.x - sizes[n.id].w / 2), y: Math.round(p.y - sizes[n.id].h / 2) };
  }
  return out;
}

/** A plain grid, the last resort when dagre fails. */
function gridPositions(diagram: Diagram): Record<string, Pos> {
  const out: Record<string, Pos> = {};
  const cols = Math.max(1, Math.ceil(Math.sqrt(diagram.nodes.length)));
  diagram.nodes.forEach((n, i) => { out[n.id] = { x: (i % cols) * 240, y: Math.floor(i / cols) * 140 }; });
  return out;
}

function allPositions(diagram: Diagram): Record<string, Pos> {
  const compound = diagram.groups.length > 0;
  try { return dagrePositions(diagram, compound); } catch { /* try again without the subgraph nesting */ }
  if (compound) { try { return dagrePositions(diagram, false); } catch { /* fall through */ } }
  return gridPositions(diagram);
}

/**
 * Places the diagram's boxes. all = true: every box gets dagre's place (the Auto-arrange button). all = false: boxes the
 * layout already places stay exactly where they are, and only the missing ones are placed (by dagre, shifted by how far
 * the kept boxes sit from dagre's own picture of them, so a new box lands next to its neighbours). Ids the diagram no
 * longer has are dropped.
 */
export function autoLayout(diagram: Diagram, layout: Layout, all: boolean): Layout {
  const valid = (p: unknown): p is Pos => !!p && typeof (p as Pos).x === 'number' && typeof (p as Pos).y === 'number' && Number.isFinite((p as Pos).x) && Number.isFinite((p as Pos).y);
  const kept: Record<string, Pos> = {};
  if (!all) for (const n of diagram.nodes) { const p = layout.nodes[n.id]; if (valid(p)) kept[n.id] = { x: p.x, y: p.y }; }
  const missing = diagram.nodes.filter((n) => !kept[n.id]);
  if (!missing.length) return { version: 1, nodes: kept };
  const auto = allPositions(diagram);
  const keptIds = Object.keys(kept);
  let dx = 0, dy = 0;
  if (keptIds.length) {
    dx = Math.round(keptIds.reduce((s, id) => s + (kept[id].x - auto[id].x), 0) / keptIds.length);
    dy = Math.round(keptIds.reduce((s, id) => s + (kept[id].y - auto[id].y), 0) / keptIds.length);
  }
  const nodes: Record<string, Pos> = { ...kept };
  // Kept boxes may have been moved or grown since, so dagre's place can be taken: step down until it is free.
  const sizeOf = new Map(diagram.nodes.map((n) => [n.id, nodeSize(n)]));
  const clash = (id: string, p: Pos) => Object.entries(nodes).some(([o, q]) => {
    const a = sizeOf.get(id), b = sizeOf.get(o);
    return !!a && !!b && p.x < q.x + b.w + GAP && q.x < p.x + a.w + GAP && p.y < q.y + b.h + GAP && q.y < p.y + a.h + GAP;
  });
  for (const n of missing) {
    const p = { x: auto[n.id].x + dx, y: auto[n.id].y + dy };
    for (let i = 0; i < diagram.nodes.length + 1 && clash(n.id, p); i++) p.y += (sizeOf.get(n.id)?.h ?? 60) + GAP;
    nodes[n.id] = p;
  }
  return { version: 1, nodes };
}

type Outline = 'rect' | 'diamond' | 'ellipse';
function outlineOf(shape: NodeShape): Outline {
  if (shape === 'diamond' || shape === 'choice') return 'diamond';
  if (shape === 'circle' || shape === 'doublecircle' || shape === 'start' || shape === 'end') return 'ellipse';
  return 'rect';
}

/** Where a line from a box's centre toward (tx, ty) leaves the box's outline. (Arrows are drawn between these points.) */
export function borderPoint(shape: NodeShape, x: number, y: number, w: number, h: number, tx: number, ty: number): Pos {
  const cx = x + w / 2, cy = y + h / 2;
  const dx = tx - cx, dy = ty - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const a = Math.abs(dx) / (w / 2), b = Math.abs(dy) / (h / 2);
  const o = outlineOf(shape);
  const k = o === 'rect' ? Math.max(a, b) : o === 'diamond' ? a + b : Math.sqrt(a * a + b * b);
  return { x: cx + dx / k, y: cy + dy / k };
}

export interface Frame { id: string; label: string; x: number; y: number; w: number; h: number; depth: number }
interface Box { x0: number; y0: number; x1: number; y1: number }
const FRAME_PAD = 18;
const FRAME_TOP = 24;

/**
 * The rectangles drawn behind subgraphs: each fits its members (and its inner subgraphs) plus padding. A group with no
 * placed member gets no frame.
 */
export function groupFrames(diagram: Diagram, positions: Record<string, Pos>): Frame[] {
  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));
  const groups = new Map(diagram.groups.map((g) => [g.id, g]));
  const done = new Map<string, Box | null>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    let d = 0; let cur = groups.get(id)?.parent; const seen = new Set<string>();
    while (cur && groups.has(cur) && !seen.has(cur)) { seen.add(cur); d++; cur = groups.get(cur)?.parent; }
    return d;
  };
  const boxOf = (id: string): Box | null => {
    if (done.has(id)) return done.get(id) ?? null;
    if (visiting.has(id)) return null;
    visiting.add(id);
    const g = groups.get(id);
    const members = new Set<string>((g?.members ?? []).filter((m) => byId.has(m)));
    for (const n of diagram.nodes) if (n.group === id) members.add(n.id);
    let b: Box | null = null;
    const grow = (c: Box) => { b = b ? { x0: Math.min(b.x0, c.x0), y0: Math.min(b.y0, c.y0), x1: Math.max(b.x1, c.x1), y1: Math.max(b.y1, c.y1) } : c; };
    for (const m of members) {
      const p = positions[m]; const n = byId.get(m);
      if (!p || !n) continue;
      const s = nodeSize(n);
      grow({ x0: p.x, y0: p.y, x1: p.x + s.w, y1: p.y + s.h });
    }
    for (const c of diagram.groups) if (c.parent === id) { const cb = boxOf(c.id); if (cb) grow(cb); }
    const bb = b as Box | null;
    const padded = bb ? { x0: bb.x0 - FRAME_PAD, y0: bb.y0 - FRAME_TOP, x1: bb.x1 + FRAME_PAD, y1: bb.y1 + FRAME_PAD } : null;
    visiting.delete(id);
    done.set(id, padded);
    return padded;
  };
  const out: Frame[] = [];
  for (const g of diagram.groups) {
    const b = boxOf(g.id);
    if (b) out.push({ id: g.id, label: g.label, x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0, depth: depthOf(g.id) });
  }
  return out.sort((a, b) => a.depth - b.depth);
}
