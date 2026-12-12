import { memo, useEffect, useRef, type KeyboardEvent } from 'react';
import { BaseEdge, EdgeLabelRenderer, useInternalNode, type Edge, type EdgeProps } from '@xyflow/react';
import { makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import type { DEdge, ErEnd, Mark, NodeShape } from './model/types';
import { borderPoint, type Pos } from './layout';
import { MARK_COLOR } from './nodes';

/**
 * The Flowchart canvas's arrows: a line from the edge of one box to the edge
 * of the next, with the head the file's link token asks for (arrow, circle, cross), dashes for dotted and a heavier
 * stroke for thick; database relationships end in crow's-foot marks; a label in the middle that is typed in place.
 */

export type ArrowEdgeData = {
  edge: DEdge;
  fromShape: NodeShape;
  toShape: NodeShape;
  /** Sideways shift in pixels, so arrows between the same two boxes do not lie on top of each other. */
  shift: number;
  mark?: Mark;
  ghost?: boolean;
  editing: boolean;
  readOnly: boolean;
  onStartEdit: () => void;
  onCommit: (label: string) => void;
  onCancel: () => void;
};
export type ArrowEdgeT = Edge<ArrowEdgeData, 'arrow'>;

const GHOST_COLOR = '#dc2626';

const useStyles = makeStyles({
  label: {
    position: 'absolute', pointerEvents: 'all', padding: '0 5px', borderRadius: '4px', fontSize: tokens.fontSizeBase200, lineHeight: '18px', whiteSpace: 'nowrap',
    background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground2, maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'text',
  },
  input: {
    width: '140px', font: 'inherit', textAlign: 'center', padding: '1px 4px', color: tokens.colorNeutralForeground1, background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorBrandStroke1}`, borderRadius: '4px', outline: 'none',
  },
  badge: { marginLeft: '4px', padding: '0 5px', borderRadius: '8px', fontSize: '10px', lineHeight: '14px', fontWeight: 600, color: '#fff' },
});

const sub = (a: Pos, b: Pos): Pos => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a: Pos): number => Math.hypot(a.x, a.y) || 1;
const unit = (a: Pos): Pos => { const l = len(a); return { x: a.x / l, y: a.y / l }; };
const at = (p: Pos, u: Pos, d: number, n: Pos, side = 0): Pos => ({ x: p.x + u.x * d + n.x * side, y: p.y + u.y * d + n.y * side });
const pt = (p: Pos): string => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;

/** The marks at one end of a database relationship. p is where the line meets the table; u points from there along the line. */
function erEnd(p: Pos, u: Pos, end: ErEnd): { d: string; circle?: Pos } {
  const n = { x: -u.y, y: u.x };
  const tick = (dist: number) => `M${pt(at(p, u, dist, n, -7))} L${pt(at(p, u, dist, n, 7))}`;
  const foot = `M${pt(at(p, u, 13, n, 0))} L${pt(at(p, u, 0, n, 7))} M${pt(at(p, u, 13, n, 0))} L${pt(at(p, u, 0, n, -7))}`;
  switch (end) {
    case 'exactlyOne': return { d: `${tick(8)} ${tick(13)}` };
    case 'zeroOrOne': return { d: tick(8), circle: at(p, u, 16, n) };
    case 'zeroOrMore': return { d: foot, circle: at(p, u, 19, n) };
    case 'oneOrMore': return { d: `${foot} ${tick(17)}` };
  }
}

/** The head drawn at the tip: p is the tip, u points from the tip back along the line. */
function head(p: Pos, u: Pos, kind: '>' | 'o' | 'x'): { d?: string; circle?: Pos; fill: boolean } {
  const n = { x: -u.y, y: u.x };
  if (kind === 'o') return { circle: at(p, u, 5, n), fill: false };
  if (kind === 'x') return { d: `M${pt(at(p, u, 1, n, -5))} L${pt(at(p, u, 11, n, 5))} M${pt(at(p, u, 1, n, 5))} L${pt(at(p, u, 11, n, -5))}`, fill: false };
  return { d: `M${pt(p)} L${pt(at(p, u, 11, n, -5.5))} L${pt(at(p, u, 11, n, 5.5))} Z`, fill: true };
}

function style(e: DEdge): { dashed: boolean; thick: boolean; faint: boolean; endHead: '>' | 'o' | 'x' | null; startHead: '>' | 'o' | 'x' | null } {
  const raw = e.rawArrow || '';
  if (e.er) return { dashed: !e.er.identifying, thick: false, faint: false, endHead: null, startHead: null };
  if (!raw) {
    return { dashed: e.arrow === 'dotted' || e.arrow === 'dottedLine', thick: e.arrow === 'thick' || e.arrow === 'thickLine', faint: e.arrow === 'invisible', endHead: e.arrow === 'arrow' || e.arrow === 'dotted' || e.arrow === 'thick' ? '>' : null, startHead: null };
  }
  const endCh = raw[raw.length - 1];
  const startCh = raw[0];
  const endHead = endCh === '>' ? '>' : endCh === 'o' ? 'o' : endCh === 'x' ? 'x' : null;
  const startHead = startCh === '<' ? '>' : startCh === 'o' ? 'o' : startCh === 'x' ? 'x' : null;
  return { dashed: raw.includes('.'), thick: raw.includes('='), faint: raw.includes('~'), endHead, startHead };
}

function ArrowEdgeView({ id, source, target, data, selected, interactionWidth }: EdgeProps<ArrowEdgeT>) {
  const s = useStyles();
  const a = useInternalNode(source);
  const b = useInternalNode(target);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const editing = !!data?.editing;
  useEffect(() => { if (editing) { done.current = false; ref.current?.focus(); ref.current?.select(); } }, [editing]);
  if (!data || !a || !b) return null;
  const { edge, ghost, mark } = data;
  const dim = (n: typeof a) => ({ x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y, w: n.measured.width ?? n.width ?? 100, h: n.measured.height ?? n.height ?? 40 });
  const A = dim(a), B = dim(b);
  const st = style(edge);
  const color = ghost ? GHOST_COLOR : mark ? MARK_COLOR[mark] : selected ? tokens.colorBrandStroke1 : tokens.colorNeutralForeground3;

  let start: Pos, end: Pos, labelAt: Pos, d: string;
  if (source === target) {
    const x = A.x + A.w, y = A.y + A.h * 0.25;
    start = { x: A.x + A.w * 0.75, y: A.y };
    end = { x, y };
    d = `M${pt(start)} C${pt({ x: start.x, y: A.y - 50 })} ${pt({ x: x + 50, y: A.y - 50 })} ${pt({ x: x + 50, y })} C${pt({ x: x + 50, y: y + 22 })} ${pt({ x: x + 24, y: y + 22 })} ${pt(end)}`;
    labelAt = { x: x + 44, y: A.y - 30 };
  } else {
    const ca = { x: A.x + A.w / 2, y: A.y + A.h / 2 }, cb = { x: B.x + B.w / 2, y: B.y + B.h / 2 };
    const dir = unit(sub(cb, ca));
    const n = { x: -dir.y * data.shift, y: dir.x * data.shift };
    start = borderPoint(data.fromShape, A.x, A.y, A.w, A.h, cb.x + n.x, cb.y + n.y);
    end = borderPoint(data.toShape, B.x, B.y, B.w, B.h, ca.x + n.x, ca.y + n.y);
    d = `M${pt(start)} L${pt(end)}`;
    labelAt = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  }

  const uStart = source === target ? { x: 0, y: -1 } : unit(sub(end, start));
  const uEnd = source === target ? { x: -1, y: 0.2 } : unit(sub(start, end));
  const marks: Array<{ d?: string; circle?: Pos; fill: boolean }> = [];
  if (edge.er) {
    const f = erEnd(start, uStart, edge.er.fromEnd), t = erEnd(end, uEnd, edge.er.toEnd);
    marks.push({ ...f, fill: false }, { ...t, fill: false });
  } else {
    if (st.endHead) marks.push(head(end, source === target ? { x: 1, y: 0.2 } : uEnd, st.endHead));
    if (st.startHead && source !== target) marks.push(head(start, uStart, st.startHead));
  }

  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const v = ref.current?.value ?? edge.label;
    if (save && v !== edge.label) data.onCommit(v); else data.onCancel();
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };

  const lineStyle = {
    stroke: color, strokeWidth: st.thick ? 3.2 : selected || mark ? 2.4 : 1.6, strokeDasharray: st.dashed || ghost ? '6 5' : undefined,
    opacity: ghost ? 0.5 : st.faint ? 0.25 : 1, fill: 'none',
  };
  const showLabel = !!edge.label || editing;

  return (
    <g data-testid={ghost ? undefined : `fc-edge-${id}`} data-edge-id={edge.id} data-mark={mark ?? undefined}>
      <BaseEdge id={id} path={d} style={lineStyle} interactionWidth={ghost ? 0 : interactionWidth ?? 20} />
      {marks.map((m, i) => (
        <g key={i} stroke={color} strokeWidth={lineStyle.strokeWidth > 2.5 ? 2 : 1.6} fill="none" opacity={lineStyle.opacity} style={{ pointerEvents: 'none' }}>
          {m.d && <path d={m.d} fill={m.fill ? color : 'none'} strokeLinejoin="round" />}
          {m.circle && <circle cx={m.circle.x} cy={m.circle.y} r={4.5} fill={tokens.colorNeutralBackground1} />}
        </g>
      ))}
      {showLabel && (
        <EdgeLabelRenderer>
          <div className={mergeClasses(s.label, 'nodrag', 'nopan')} data-testid="fc-edge-label" style={{ transform: `translate(-50%, -50%) translate(${labelAt.x}px, ${labelAt.y}px)`, opacity: ghost ? 0.5 : 1, pointerEvents: ghost ? 'none' : 'all' }}
            onDoubleClick={(e) => { e.stopPropagation(); if (!data.readOnly && !ghost) data.onStartEdit(); }}>
            {editing
              ? <input ref={ref} className={mergeClasses(s.input, 'nodrag', 'nopan', 'nowheel')} defaultValue={edge.label} aria-label="Arrow label" onKeyDown={key} onBlur={() => finish(true)} onDoubleClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} />
              : <>{edge.label}</>}
            {ghost && <span className={s.badge} style={{ background: GHOST_COLOR }}>removed</span>}
          </div>
        </EdgeLabelRenderer>
      )}
    </g>
  );
}

export const ArrowEdge = memo(ArrowEdgeView);

export const edgeTypes = { arrow: ArrowEdge };
