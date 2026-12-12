import { memo, useEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react';
import { Handle, Position, useConnection, type Node, type NodeProps } from '@xyflow/react';
import { makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import type { DNode, Mark, NodeShape } from './model/types';
import { UNLABELLED_SHAPES } from './shapes';

/**
 * The Flowchart canvas's boxes: one renderer for every shape (an SVG outline
 * with the label laid over it), the table card for database layouts, the little dots and bars for state diagrams, the
 * dashed frame behind a subgraph, and the faded ghost of something that was removed.
 */

export const MARK_COLOR: Record<Mark, string> = { added: '#16a34a', changed: '#d97706' };
const GHOST_COLOR = '#dc2626';

export type BoxData = {
  node: DNode;
  w: number;
  h: number;
  mark?: Mark;
  ghost?: boolean;
  editing: boolean;
  readOnly: boolean;
  onStartEdit: () => void;
  onCommit: (label: string) => void;
  onCancel: () => void;
};
export type BoxNodeT = Node<BoxData, 'box'>;

export type FrameData = { label: string; w: number; h: number };
export type FrameNodeT = Node<FrameData, 'frame'>;

const useStyles = makeStyles({
  box: {
    position: 'relative', boxSizing: 'border-box', fontSize: tokens.fontSizeBase300, color: tokens.colorNeutralForeground1, borderRadius: '8px',
    '&[data-mark="added"]': { boxShadow: `0 0 0 3px ${MARK_COLOR.added}` },
    '&[data-mark="changed"]': { boxShadow: `0 0 0 3px ${MARK_COLOR.changed}` },
    '&:hover .fc-dot, &[data-selected="true"] .fc-dot': { opacity: 1 },
  },
  ghost: { opacity: 0.5, pointerEvents: 'none', outline: `2px dashed ${GHOST_COLOR}`, outlineOffset: '2px', background: 'rgba(220, 38, 38, 0.06)' },
  svg: { position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' },
  text: {
    position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
    padding: '4px 12px', overflow: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: '18px',
  },
  textTight: { padding: '4px 26%' },
  desc: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, fontWeight: 400 },
  bold: { fontWeight: tokens.fontWeightSemibold },
  input: {
    width: '90%', maxWidth: '100%', minWidth: 0, font: 'inherit', textAlign: 'center', padding: '2px 4px', color: tokens.colorNeutralForeground1,
    background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorBrandStroke1}`, borderRadius: '4px', outline: 'none',
  },
  badge: {
    position: 'absolute', top: '-10px', right: '-6px', zIndex: 3, padding: '0 6px', borderRadius: '8px', fontSize: '10px', lineHeight: '16px', fontWeight: 600,
    color: '#fff', pointerEvents: 'none', whiteSpace: 'nowrap',
  },
  dot: {
    width: '10px', height: '10px', minWidth: '10px', minHeight: '10px', borderRadius: '50%', background: tokens.colorBrandBackground, border: `2px solid ${tokens.colorNeutralBackground1}`,
    opacity: 0, transition: 'opacity .12s',
  },
  cover: { left: 0, top: 0, width: '100%', height: '100%', transform: 'none', borderRadius: 'inherit', background: 'transparent', border: 'none', opacity: 0 },
  startDot: { width: '100%', height: '100%', borderRadius: '50%', background: tokens.colorNeutralForeground1 },
  endDot: { width: '100%', height: '100%', borderRadius: '50%', border: `2px solid ${tokens.colorNeutralForeground1}`, display: 'grid', placeItems: 'center', boxSizing: 'border-box' },
  endInner: { width: '58%', height: '58%', borderRadius: '50%', background: tokens.colorNeutralForeground1 },
  choice: { width: '70%', height: '70%', margin: '15%', transform: 'rotate(45deg)', border: `2px solid ${tokens.colorNeutralForeground1}`, background: tokens.colorNeutralBackground1, boxSizing: 'border-box' },
  bar: { width: '100%', height: '100%', borderRadius: '3px', background: tokens.colorNeutralForeground1 },
  card: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: '6px', border: `1.5px solid ${tokens.colorNeutralStroke1}`, background: tokens.colorNeutralBackground1 },
  cardOn: { boxShadow: `0 0 0 1px ${tokens.colorBrandStroke1}`, borderTopColor: tokens.colorBrandStroke1, borderRightColor: tokens.colorBrandStroke1, borderBottomColor: tokens.colorBrandStroke1, borderLeftColor: tokens.colorBrandStroke1 },
  cardTitle: { height: '34px', flex: '0 0 34px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: tokens.fontWeightSemibold, background: tokens.colorNeutralBackground3, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, padding: '0 8px', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
  cardRows: { flex: 1, minHeight: 0, overflow: 'hidden', padding: '3px 0' },
  cardRow: { height: '22px', display: 'flex', alignItems: 'center', gap: '8px', padding: '0 10px', fontSize: tokens.fontSizeBase200, whiteSpace: 'nowrap' },
  rowType: { color: tokens.colorNeutralForeground3, flex: '0 0 auto' },
  rowName: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' },
  rowKey: { flex: '0 0 auto', fontWeight: 600, color: tokens.colorBrandForeground1, fontSize: '10px' },
  cardEmpty: { padding: '3px 10px', fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground4 },
  frame: { boxSizing: 'border-box', width: '100%', height: '100%', border: `1.5px dashed ${tokens.colorNeutralStroke1}`, borderRadius: '10px', background: tokens.colorNeutralBackground3, opacity: 0.85, pointerEvents: 'none' },
  frameLabel: { position: 'absolute', top: '3px', left: '10px', right: '10px', fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
});

/** The SVG outline of a flowchart shape, drawn in the box's own pixels. */
function Outline({ shape, w, h, stroke, sw }: { shape: NodeShape; w: number; h: number; stroke: string; sw: number }) {
  const o = sw / 2;
  const fill = tokens.colorNeutralBackground1;
  const common = { fill, stroke, strokeWidth: sw, strokeLinejoin: 'round' as const };
  const W = w - sw, H = h - sw;
  const poly = (pts: Array<[number, number]>) => <polygon {...common} points={pts.map(([x, y]) => `${x + o},${y + o}`).join(' ')} />;
  const s = Math.min(16, W / 5);
  switch (shape) {
    case 'round': return <rect {...common} x={o} y={o} width={W} height={H} rx={14} />;
    case 'stadium': return <rect {...common} x={o} y={o} width={W} height={H} rx={H / 2} />;
    case 'subroutine': return (<g><rect {...common} x={o} y={o} width={W} height={H} rx={3} /><line x1={o + 9} y1={o} x2={o + 9} y2={o + H} stroke={stroke} strokeWidth={sw} /><line x1={o + W - 9} y1={o} x2={o + W - 9} y2={o + H} stroke={stroke} strokeWidth={sw} /></g>);
    case 'cylinder': {
      const ry = Math.min(10, H / 4);
      return (<g><path {...common} d={`M${o},${o + ry} A${W / 2},${ry} 0 0 1 ${o + W},${o + ry} V${o + H - ry} A${W / 2},${ry} 0 0 1 ${o},${o + H - ry} Z`} /><path d={`M${o},${o + ry} A${W / 2},${ry} 0 0 0 ${o + W},${o + ry}`} fill="none" stroke={stroke} strokeWidth={sw} /></g>);
    }
    case 'circle': return <ellipse {...common} cx={w / 2} cy={h / 2} rx={W / 2} ry={H / 2} />;
    case 'doublecircle': return (<g><ellipse {...common} cx={w / 2} cy={h / 2} rx={W / 2} ry={H / 2} /><ellipse fill="none" stroke={stroke} strokeWidth={sw} cx={w / 2} cy={h / 2} rx={W / 2 - 5} ry={H / 2 - 5} /></g>);
    case 'asymmetric': return poly([[0, 0], [W, 0], [W, H], [0, H], [16, H / 2]]);
    case 'diamond': return poly([[W / 2, 0], [W, H / 2], [W / 2, H], [0, H / 2]]);
    case 'hexagon': { const c = Math.min(20, W / 4); return poly([[c, 0], [W - c, 0], [W, H / 2], [W - c, H], [c, H], [0, H / 2]]); }
    case 'parallelogram': return poly([[s, 0], [W, 0], [W - s, H], [0, H]]);
    case 'parallelogramAlt': return poly([[0, 0], [W - s, 0], [W, H], [s, H]]);
    case 'trapezoid': return poly([[s, 0], [W - s, 0], [W, H], [0, H]]);
    case 'trapezoidAlt': return poly([[0, 0], [W, 0], [W - s, H], [s, H]]);
    case 'state': return <rect {...common} x={o} y={o} width={W} height={H} rx={12} />;
    default: return <rect {...common} x={o} y={o} width={W} height={H} rx={4} />;
  }
}

const TIGHT: ReadonlySet<NodeShape> = new Set<NodeShape>(['diamond', 'circle', 'doublecircle']);

/** The label, or the box where it is being typed. Enter saves, Esc cancels, leaving the box saves. */
function LabelText({ d, className }: { d: BoxData; className?: string }) {
  const s = useStyles();
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { if (d.editing) { done.current = false; ref.current?.focus(); ref.current?.select(); } }, [d.editing]);
  if (!d.editing) return <span className={className}>{d.node.label.replace(/<br\s*\/?>/gi, '\n')}</span>;
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const v = ref.current?.value ?? d.node.label;
    if (save && v.trim() !== '' && v !== d.node.label) d.onCommit(v); else d.onCancel();
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  return (
    <input ref={ref} className={mergeClasses(s.input, 'nodrag', 'nopan', 'nowheel')} defaultValue={d.node.label} aria-label="Box label" onKeyDown={key} onBlur={() => finish(true)}
      onDoubleClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} />
  );
}

const BADGE_TEXT: Record<Mark, string> = { added: 'new', changed: 'changed' };

function BoxNodeView({ data, selected }: NodeProps<BoxNodeT>) {
  const s = useStyles();
  const connecting = useConnection((c) => c.inProgress);
  const { node, w, h, mark, ghost } = data;
  const color = ghost ? GHOST_COLOR : mark ? MARK_COLOR[mark] : selected ? tokens.colorBrandStroke1 : tokens.colorNeutralStroke1;
  const sw = selected || mark ? 2.5 : 1.5;
  const unlabelled = UNLABELLED_SHAPES.has(node.shape);
  const canEdit = !data.readOnly && !ghost && !unlabelled;
  const style: CSSProperties = { width: w, height: h };
  const entity = node.shape === 'entity';

  let body;
  if (node.shape === 'start') body = <div className={s.startDot} />;
  else if (node.shape === 'end') body = <div className={s.endDot}><div className={s.endInner} /></div>;
  else if (node.shape === 'choice') body = <div className={s.choice} />;
  else if (node.shape === 'fork' || node.shape === 'join') body = <div className={s.bar} />;
  else if (entity) {
    const rows = node.attributes ?? [];
    body = (
      <div className={mergeClasses(s.card, selected && s.cardOn)} style={mark || ghost ? { borderColor: color } : undefined}>
        <div className={s.cardTitle}><LabelText d={data} /></div>
        <div className={s.cardRows}>
          {rows.length === 0 && <div className={s.cardEmpty}>No columns yet</div>}
          {rows.map((a, i) => (
            <div key={i} className={s.cardRow}>
              <span className={s.rowType}>{a.type}</span>
              <span className={s.rowName}>{a.name}</span>
              {a.keys.length > 0 && <span className={s.rowKey}>{a.keys.join(',')}</span>}
            </div>
          ))}
        </div>
      </div>
    );
  } else {
    body = (
      <>
        <svg className={s.svg} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true"><Outline shape={node.shape} w={w} h={h} stroke={color} sw={sw} /></svg>
        <div className={mergeClasses(s.text, TIGHT.has(node.shape) && s.textTight)}>
          <LabelText d={data} className={node.description ? s.bold : undefined} />
          {node.description && !data.editing && <span className={s.desc}>{node.description}</span>}
        </div>
      </>
    );
  }

  return (
    <div className={mergeClasses(s.box, ghost && s.ghost)} style={style} data-testid={ghost ? undefined : `fc-node-${node.id}`} data-node-id={node.id} data-shape={node.shape} data-mark={mark ?? undefined}
      data-selected={selected ? 'true' : 'false'} data-ghost={ghost ? 'true' : undefined} title={unlabelled ? node.label : undefined}
      onDoubleClick={(e) => { if (canEdit) { e.stopPropagation(); data.onStartEdit(); } }}>
      {body}
      {mark && !ghost && <span className={s.badge} style={{ background: MARK_COLOR[mark] }} data-testid="fc-badge">{BADGE_TEXT[mark]}</span>}
      {ghost && <span className={s.badge} style={{ background: GHOST_COLOR }} data-testid="fc-badge">removed</span>}
      {!ghost && !data.readOnly && (
        <>
          <Handle type="source" position={Position.Top} id="t" className={mergeClasses(s.dot, 'fc-dot')} />
          <Handle type="source" position={Position.Right} id="r" className={mergeClasses(s.dot, 'fc-dot')} />
          <Handle type="source" position={Position.Bottom} id="b" className={mergeClasses(s.dot, 'fc-dot')} />
          <Handle type="source" position={Position.Left} id="l" className={mergeClasses(s.dot, 'fc-dot')} />
          {/* covers the whole box while an arrow is being drawn, so it can be dropped anywhere on a box */}
          <Handle type="target" position={Position.Top} id="body" isConnectableStart={false} className={s.cover} style={{ pointerEvents: connecting ? 'all' : 'none' }} />
        </>
      )}
      {(ghost || data.readOnly) && (
        <>
          <Handle type="source" position={Position.Top} id="t" isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
          <Handle type="target" position={Position.Top} id="body" isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
        </>
      )}
    </div>
  );
}

export const BoxNode = memo(BoxNodeView);

function FrameNodeView({ data }: NodeProps<FrameNodeT>) {
  const s = useStyles();
  return (
    <div style={{ width: data.w, height: data.h, position: 'relative' }} data-testid="fc-frame">
      <div className={s.frame} />
      <div className={s.frameLabel}>{data.label}</div>
    </div>
  );
}

export const FrameNode = memo(FrameNodeView);

export const nodeTypes = { box: BoxNode, frame: FrameNode };
