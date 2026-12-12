import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import {
  Background, MiniMap, Panel, Position, ReactFlow, ReactFlowProvider, useReactFlow,
  type Connection, type Edge, type EdgeChange, type Node, type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Select, Text, Tooltip, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { Add16Regular, ArrowAutofitContentRegular, ArrowMaximize16Regular, Dismiss12Regular } from '@fluentui/react-icons';
import type { DNode, Diagram, Direction, EditOp, EditResult, Highlights, Layout, NodeShape } from './model/types';
import { autoLayout, groupFrames, nodeSize, withStateDots, type Pos } from './layout';
import { DIRECTION_CHOICES, addMenuShapes, defaultLabel, defaultShape, shapeName } from './shapes';
import { nodeTypes, type BoxNodeT, type FrameNodeT } from './nodes';
import { edgeTypes, type ArrowEdgeT } from './edges';
import Inspector from './Inspector';

/**
 * The Flowchart window's drag-and-drop canvas. It draws a Diagram at the
 * positions of a Layout and never changes either itself: every change it wants goes out as an EditOp through onEdit (the
 * window applies it to the Mermaid text), and every move through onMove.
 */

export interface CanvasProps {
  diagram: Diagram;
  layout: Layout;
  highlights: Highlights | null;
  /** Applies a change to the diagram's text. May throw a plain-worded Error; the canvas then shows it. */
  onEdit(op: EditOp): EditResult | undefined;
  /** Boxes moved. final = false while dragging, true on drop, after Auto-arrange and for a new box's first place. */
  onMove(positions: Record<string, { x: number; y: number }>, final: boolean): void;
  readOnly?: boolean;
  /** The window's text size (CSS zoom on the window): React Flow measures the mouse in plain pixels, so the canvas cancels it out. */
  scale?: number;
  /** How long after a click the Inspector opens (tests use 0). */
  inspectorDelay?: number;
}

type AppNode = BoxNodeT | FrameNodeT;
type AppEdge = ArrowEdgeT;

const INSPECTOR_W = 250;

const useStyles = makeStyles({
  root: { position: 'relative', display: 'flex', width: '100%', height: '100%', minHeight: 0, minWidth: 0, background: tokens.colorNeutralBackground2, outline: 'none' },
  stage: {
    position: 'relative', flex: '1 1 0', minWidth: 0, height: '100%',
    '& .react-flow': {
      '--xy-background-color': tokens.colorNeutralBackground2,
      '--xy-minimap-background-color': tokens.colorNeutralBackground1,
      '--xy-minimap-node-background-color': tokens.colorNeutralStroke1,
      '--xy-minimap-mask-background-color': 'rgba(120, 120, 120, 0.18)',
      '--xy-background-pattern-color': tokens.colorNeutralStroke2,
      '--xy-selection-background-color': 'rgba(37, 99, 235, 0.08)',
      '--xy-edge-stroke': tokens.colorNeutralForeground3,
    },
    '& .react-flow__attribution': { background: 'transparent', opacity: 0.6 },
    '& .react-flow__node-frame': { pointerEvents: 'none' },
  },
  // Over the right of the canvas, only while something is selected: on a laptop a fixed column would leave no room to draw.
  side: { position: 'absolute', top: 0, right: 0, bottom: 0, width: `${INSPECTOR_W}px`, maxWidth: '70%', zIndex: 6, boxShadow: tokens.shadow8 },
  toolbar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', padding: '6px', borderRadius: '8px', background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, boxShadow: tokens.shadow4 },
  hint: { position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', textAlign: 'center', padding: '24px', pointerEvents: 'none', color: tokens.colorNeutralForeground3, zIndex: 4 },
  note: {
    position: 'absolute', left: '50%', bottom: '14px', transform: 'translateX(-50%)', zIndex: 10, display: 'flex', alignItems: 'center', gap: '8px', maxWidth: '80%',
    padding: '6px 8px 6px 12px', borderRadius: '8px', background: tokens.colorPaletteRedBackground2, color: tokens.colorPaletteRedForeground2, border: `1px solid ${tokens.colorPaletteRedBorder1}`, fontSize: tokens.fontSizeBase200,
  },
});

const EDGE_GAP = 18;
const INSPECTOR_DELAY_MS = 300;
/** A small diagram fits on screen, and the map would only sit on top of its boxes. */
const MINIMAP_FROM = 12;
/** Fit view leaves room for the toolbar over the top of the canvas (a plain percentage left the first box under it). */
const FIT = { padding: { top: '64px', right: '40px', bottom: '28px', left: '40px' } as const, maxZoom: 1.25 };
/** A tooltip stays out of the mouse's way: it opens over the next button in the toolbar. */
const tip = (children: string) => ({ children, style: { pointerEvents: 'none' as const } });
/** The handles every box has (see nodes.tsx), told to React Flow up front so arrows draw before the boxes are measured. */
const handlesFor = (w: number, h: number) => [
  { id: 't', type: 'source' as const, position: Position.Top, x: w / 2 - 5, y: -5, width: 10, height: 10 },
  { id: 'r', type: 'source' as const, position: Position.Right, x: w - 5, y: h / 2 - 5, width: 10, height: 10 },
  { id: 'b', type: 'source' as const, position: Position.Bottom, x: w / 2 - 5, y: h - 5, width: 10, height: 10 },
  { id: 'l', type: 'source' as const, position: Position.Left, x: -5, y: h / 2 - 5, width: 10, height: 10 },
  { id: 'body', type: 'target' as const, position: Position.Top, x: 0, y: 0, width: w, height: h },
];
const round = (n: number): number => Math.round(n);
const TYPING = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return TYPING.has(el.tagName) || el.isContentEditable === true || !!el.closest?.('[contenteditable="true"], [role="listbox"], [role="menu"], [role="dialog"]');
}

function Inner({ diagram: file, layout, highlights, onEdit, onMove, readOnly, scale = 1, inspectorDelay = INSPECTOR_DELAY_MS }: CanvasProps) {
  const diagram = useMemo(() => withStateDots(file), [file]);
  const s = useStyles();
  const rf = useReactFlow<AppNode, AppEdge>();
  const wrap = useRef<HTMLDivElement>(null);
  const [selNodes, setSelNodes] = useState<string[]>([]);
  const [selEdges, setSelEdges] = useState<string[]>([]);
  const [editNode, setEditNode] = useState<string | null>(null);
  const [editEdge, setEditEdge] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<Record<string, Pos> | null>(null);
  const [note, setNote] = useState('');
  const [pendingEdit, setPendingEdit] = useState<string | null>(null);
  const fitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const added = useRef(0);
  const dragging = useRef(false);
  const keyMoved = useRef<Record<string, Pos> | null>(null);
  const keyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keyFlush = useRef<(() => void) | null>(null);
  const ro = !!readOnly;
  const hasDirection = diagram.kind === 'flowchart' || diagram.kind === 'screenflow' || diagram.kind === 'state';
  const dir: Direction = !diagram.direction || diagram.direction === 'TD' ? 'TB' : diagram.direction;

  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { if (fitTimer.current) clearTimeout(fitTimer.current); if (keyTimer.current) clearTimeout(keyTimer.current); if (focusTimer.current) clearTimeout(focusTimer.current); keyFlush.current?.(); }, []);

  /** Runs an edit; a refusal is shown in plain words instead of breaking the canvas. */
  const run = useCallback((op: EditOp): EditResult | undefined => {
    if (ro) return undefined;
    try { setNote(''); return onEdit(op); } catch (e) { setNote((e as Error).message || 'That change could not be made.'); return undefined; }
  }, [onEdit, ro]);

  const nodeById = useMemo(() => new Map(diagram.nodes.map((n) => [n.id, n])), [diagram.nodes]);

  // Where every box is: the saved place, else auto-arrange's (not saved until the user moves something), else mid-drag.
  const basePos = useMemo(() => autoLayout(diagram, layout, false).nodes, [diagram, layout]);
  const positions = useMemo(() => (dragPos ? { ...basePos, ...dragPos } : basePos), [basePos, dragPos]);

  // A box without a saved place sits where auto-arrange puts it, and auto-arrange lines the unplaced up with the placed. So the
  // first box moved or added would drag every unplaced one along: they are saved where they are shown, with it.
  const placeTheRest = useCallback((moved: Record<string, Pos>): Record<string, Pos> => {
    const out = { ...moved };
    for (const [id, p] of Object.entries(basePos)) if (!layout.nodes[id] && !out[id]) out[id] = p;
    return out;
  }, [basePos, layout.nodes]);

  // The Inspector opens a moment after a click, so a double-click's second click still lands on the box, and the view moves
  // when it would cover the box.
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const clearOfInspector = useCallback((id: string | undefined) => {
    const box = wrap.current?.getBoundingClientRect(), n = id ? nodeById.get(id) : undefined, p = id ? positions[id] : undefined;
    if (!box || !n || !p) return;
    const right = rf.flowToScreenPosition({ x: p.x + nodeSize(n).w, y: p.y }).x, limit = box.right - INSPECTOR_W - 16;
    if (right <= limit) return;
    const vp = rf.getViewport();
    void rf.setViewport({ ...vp, x: vp.x - (right - limit) }, { duration: 200 });
  }, [nodeById, positions, rf]);
  const clearRef = useRef(clearOfInspector);
  clearRef.current = clearOfInspector;

  // Selection only keeps what still exists.
  const liveNodes = useMemo(() => selNodes.filter((id) => nodeById.has(id)), [selNodes, nodeById]);
  const liveEdges = useMemo(() => { const ids = new Set(diagram.edges.map((e) => e.id)); return selEdges.filter((id) => ids.has(id)); }, [selEdges, diagram.edges]);

  /** Keys go back to the canvas once a label box closes or something is deleted: Ctrl+Z and Delete keep working. */
  const refocus = useCallback(() => { clearTimeout(focusTimer.current); focusTimer.current = setTimeout(() => { if (document.activeElement === document.body) wrap.current?.focus({ preventScroll: true }); }, 30); }, []);
  const startNodeEdit = useCallback((id: string) => { setEditEdge(null); setEditNode(id); setSelNodes([id]); setSelEdges([]); }, []);
  const startEdgeEdit = useCallback((id: string) => { setEditNode(null); setEditEdge(id); setSelEdges([id]); setSelNodes([]); }, []);
  const picked = liveNodes.length + liveEdges.length > 0;
  const firstPicked = liveNodes[0];
  useEffect(() => {
    if (!picked) { setInspectorOpen(false); return; }
    if (!inspectorDelay) { setInspectorOpen(true); return; }
    const t = setTimeout(() => { setInspectorOpen(true); clearRef.current(firstPicked); }, inspectorDelay);
    return () => clearTimeout(t);
  }, [picked, firstPicked, inspectorDelay]);

  // A box just added opens its label for typing, as soon as the window has it.
  useEffect(() => {
    if (!pendingEdit) return;
    const n = nodeById.get(pendingEdit);
    if (!n) return;
    setPendingEdit(null);
    if (n.shape !== 'start' && n.shape !== 'end' && n.shape !== 'choice' && n.shape !== 'fork' && n.shape !== 'join') startNodeEdit(n.id); else { setSelNodes([n.id]); setSelEdges([]); }
  }, [pendingEdit, nodeById, startNodeEdit]);

  // Each node says its `measured` size: these objects are rebuilt on every change, and without it React Flow takes them for
  // unmeasured and leaves Fit view waiting for ever.
  const nodes = useMemo<AppNode[]>(() => {
    const out: AppNode[] = [];
    for (const f of groupFrames(diagram, positions)) {
      out.push({ id: `frame:${f.id}`, type: 'frame', position: { x: f.x, y: f.y }, width: f.w, height: f.h, measured: { width: f.w, height: f.h }, data: { label: f.label, w: f.w, h: f.h }, zIndex: -20 + f.depth, selectable: false, draggable: false, connectable: false, focusable: false, deletable: false });
    }
    // Things removed by an outside change: faded red ghosts where they were, not selectable.
    const ghosts = highlights?.removedNodes ?? [];
    let maxX = 0;
    for (const p of Object.values(positions)) maxX = Math.max(maxX, p.x + 300);
    ghosts.forEach((g, i) => {
      const p = layout.nodes[g.id] ?? { x: maxX + 40, y: i * 90 };
      const z = nodeSize(g);
      out.push({
        id: `ghost:${g.id}`, type: 'box', position: { x: p.x, y: p.y }, width: z.w, height: z.h, measured: { width: z.w, height: z.h }, handles: handlesFor(z.w, z.h),
        data: { node: g, w: z.w, h: z.h, ghost: true, editing: false, readOnly: true, onStartEdit: () => undefined, onCommit: () => undefined, onCancel: () => undefined },
        selectable: false, draggable: false, connectable: false, focusable: false, deletable: false, zIndex: -1,
      });
    });
    const sel = new Set(liveNodes);
    for (const n of diagram.nodes) {
      const z = nodeSize(n);
      const p = positions[n.id] ?? { x: 0, y: 0 };
      out.push({
        id: n.id, type: 'box', position: { x: p.x, y: p.y }, width: z.w, height: z.h, measured: { width: z.w, height: z.h }, handles: handlesFor(z.w, z.h), selected: sel.has(n.id),
        data: {
          node: n, w: z.w, h: z.h, mark: highlights?.nodes[n.id], editing: !ro && editNode === n.id, readOnly: ro,
          onStartEdit: () => startNodeEdit(n.id),
          onCommit: (label) => { setEditNode(null); run({ op: 'setLabel', id: n.id, label }); refocus(); },
          onCancel: () => { setEditNode(null); refocus(); },
        },
        draggable: !ro, connectable: !ro, deletable: false,
      });
    }
    return out;
  }, [diagram, positions, highlights, layout, liveNodes, editNode, ro, run, startNodeEdit, refocus]);

  const edges = useMemo<AppEdge[]>(() => {
    const out: AppEdge[] = [];
    const shapeOf = (id: string): NodeShape | undefined => nodeById.get(id)?.shape ?? highlights?.removedNodes.find((g) => g.id === id)?.shape;
    // Arrows between the same two boxes are spread out sideways.
    const groups = new Map<string, string[]>();
    for (const e of diagram.edges) {
      if (e.from === e.to) continue;
      const k = e.from < e.to ? `${e.from}\u0000${e.to}` : `${e.to}\u0000${e.from}`;
      groups.set(k, [...(groups.get(k) ?? []), e.id]);
    }
    const shiftOf = (e: { id: string; from: string; to: string }): number => {
      if (e.from === e.to) return 0;
      const k = e.from < e.to ? `${e.from}\u0000${e.to}` : `${e.to}\u0000${e.from}`;
      const list = groups.get(k) ?? [e.id];
      return (list.indexOf(e.id) - (list.length - 1) / 2) * EDGE_GAP * (e.from < e.to ? 1 : -1);
    };
    const sel = new Set(liveEdges);
    for (const e of diagram.edges) {
      if (!nodeById.has(e.from) || !nodeById.has(e.to)) continue;
      out.push({
        id: e.id, type: 'arrow', source: e.from, target: e.to, selected: sel.has(e.id), deletable: false,
        data: {
          edge: e, fromShape: nodeById.get(e.from)!.shape, toShape: nodeById.get(e.to)!.shape, shift: shiftOf(e), mark: highlights?.edges[e.id],
          editing: !ro && editEdge === e.id, readOnly: ro,
          onStartEdit: () => startEdgeEdit(e.id),
          onCommit: (label) => { setEditEdge(null); run({ op: 'setEdgeLabel', edge: e.id, label }); refocus(); },
          onCancel: () => { setEditEdge(null); refocus(); },
        },
      });
    }
    // Removed arrows: faded red dashes, where both ends still show.
    for (const e of highlights?.removedEdges ?? []) {
      const live = (id: string) => nodeById.has(id) ? id : highlights?.removedNodes.some((g) => g.id === id) ? `ghost:${id}` : null;
      const from = live(e.from), to = live(e.to);
      const fs = shapeOf(e.from), ts = shapeOf(e.to);
      if (!from || !to || !fs || !ts) continue;
      out.push({
        id: `ghost:${e.id}`, type: 'arrow', source: from, target: to, selectable: false, focusable: false, deletable: false,
        data: { edge: e, fromShape: fs, toShape: ts, shift: 0, ghost: true, editing: false, readOnly: true, onStartEdit: () => undefined, onCommit: () => undefined, onCancel: () => undefined },
      });
    }
    return out;
  }, [diagram.edges, nodeById, highlights, liveEdges, editEdge, ro, run, startEdgeEdit, refocus]);

  const onNodesChange = useCallback((changes: NodeChange<AppNode>[]) => {
    let moved: Record<string, Pos> | null = null;
    for (const c of changes) {
      if (c.type === 'select') {
        if (c.id.startsWith('frame:') || c.id.startsWith('ghost:')) continue;
        setSelNodes((cur) => (c.selected ? (cur.includes(c.id) ? cur : [...cur, c.id]) : cur.filter((x) => x !== c.id)));
      } else if (c.type === 'position' && c.position && !ro) {
        moved = { ...(moved ?? {}), [c.id]: { x: c.position.x, y: c.position.y } };
      }
    }
    if (moved) {
      const m = moved;
      setDragPos((cur) => ({ ...(cur ?? {}), ...m }));
      keyMoved.current = { ...(keyMoved.current ?? {}), ...m };
      if (!dragging.current) {
        // The arrow keys move a selected box too, with no drag to end: saved when the keys pause.
        if (keyTimer.current) clearTimeout(keyTimer.current);
        keyFlush.current = () => {
          keyFlush.current = null;
          const out = keyMoved.current;
          keyMoved.current = null;
          if (!out) return;
          const rounded: Record<string, Pos> = {};
          for (const [id, p] of Object.entries(out)) rounded[id] = { x: round(p.x), y: round(p.y) };
          onMove(placeTheRest(rounded), true);
          setDragPos(null);
        };
        keyTimer.current = setTimeout(() => keyFlush.current?.(), 350);
      }
    }
  }, [onMove, placeTheRest, ro]);

  const onEdgesChange = useCallback((changes: EdgeChange<AppEdge>[]) => {
    for (const c of changes) {
      if (c.type !== 'select' || c.id.startsWith('ghost:')) continue;
      setSelEdges((cur) => (c.selected ? (cur.includes(c.id) ? cur : [...cur, c.id]) : cur.filter((x) => x !== c.id)));
    }
  }, []);

  const onNodeDragStop = useCallback((_e: unknown, _n: Node, dragged: Node[]) => {
    const out: Record<string, Pos> = {};
    for (const n of dragged) if (!n.id.startsWith('frame:') && !n.id.startsWith('ghost:')) out[n.id] = { x: round(n.position.x), y: round(n.position.y) };
    if (!ro && Object.keys(out).length) onMove(placeTheRest(out), true);
    setDragPos(null);
    keyMoved.current = null;
    if (keyTimer.current) clearTimeout(keyTimer.current);
    setTimeout(() => { dragging.current = false; keyMoved.current = null; }, 60); // the drop's own last position change comes around now
  }, [onMove, placeTheRest, ro]);

  const onConnect = useCallback((c: Connection) => {
    if (ro || !c.source || !c.target) return;
    const er = diagram.kind === 'er' ? { fromEnd: 'exactlyOne' as const, toEnd: 'zeroOrMore' as const, identifying: true } : undefined;
    run({ op: 'addEdge', from: c.source, to: c.target, ...(er ? { er } : {}) });
  }, [diagram.kind, ro, run]);

  const isValidConnection = useCallback((c: Connection | Edge) => {
    const a = nodeById.get(c.source), b = nodeById.get(c.target);
    return !!a && !!b && a.id !== b.id && a.shape !== 'end' && b.shape !== 'start';
  }, [nodeById]);

  const deleteSelected = useCallback(() => {
    if (ro) return;
    const gone = new Set(liveNodes);
    const es = liveEdges.filter((id) => { const e = diagram.edges.find((x) => x.id === id); return e && !gone.has(e.from) && !gone.has(e.to); });
    if (es.length) run({ op: 'deleteEdges', edges: es });
    // A state diagram's dots that aren't in the file yet have nothing to delete.
    const real = liveNodes.filter((id) => file.nodes.some((n) => n.id === id));
    if (real.length) run({ op: 'deleteNodes', ids: real });
    setSelNodes([]); setSelEdges([]); setEditNode(null); setEditEdge(null);
    refocus();
  }, [diagram.edges, file.nodes, liveEdges, liveNodes, refocus, ro, run]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (ro || e.defaultPrevented || isTyping(e.target)) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!liveNodes.length && !liveEdges.length) return;
      e.preventDefault();
      deleteSelected();
    }
  };

  /** Adds a box, then puts it where the user pointed (or the middle of the view) and opens its label for typing. */
  const addAt = useCallback((shape: NodeShape, flow: Pos | null) => {
    const kind = diagram.kind;
    const label = defaultLabel(kind, shape);
    const z = nodeSize({ id: '', label, shape } as DNode);
    let c = flow;
    if (!c) {
      const r = wrap.current?.getBoundingClientRect();
      const jitter = (added.current++ % 6) * 26;
      c = rf.screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 0) / 2 + jitter, y: (r?.top ?? 0) + (r?.height ?? 0) / 2 + jitter });
    }
    const res = run({ op: 'addNode', label, shape });
    if (res?.newId) {
      onMove(placeTheRest({ [res.newId]: { x: round(c.x - z.w / 2), y: round(c.y - z.h / 2) } }), true);
      setPendingEdit(res.newId);
    }
  }, [diagram.kind, onMove, placeTheRest, rf, run]);

  const onPaneDouble = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (ro) return;
    const t = e.target as HTMLElement;
    if (!t.classList?.contains('react-flow__pane')) return;
    addAt(defaultShape(diagram.kind), rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  };

  const fit = useCallback(() => { void rf.fitView({ ...FIT, duration: 250 }); }, [rf]);
  const arrange = () => {
    if (ro) return;
    onMove(autoLayout(diagram, layout, true).nodes, true);
    if (fitTimer.current) clearTimeout(fitTimer.current);
    fitTimer.current = setTimeout(fit, 80);
  };

  const shapes = addMenuShapes(diagram.kind);
  const empty = diagram.nodes.length === 0;

  return (
    <div className={s.root} ref={wrap} tabIndex={-1} onKeyDown={onKeyDown} data-testid="fc-canvas" style={scale !== 1 ? { zoom: 1 / scale } : undefined}>
      <div className={s.stage}>
        <ReactFlow<AppNode, AppEdge>
          nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
          onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onNodeDragStart={() => { dragging.current = true; }} onNodeDragStop={onNodeDragStop}
          onConnect={onConnect} isValidConnection={isValidConnection} connectionRadius={30}
          onNodeClick={(e, n) => { if (n.id.startsWith('frame:') || n.id.startsWith('ghost:') || e.shiftKey || e.metaKey || e.ctrlKey) return; if (!liveNodes.includes(n.id)) { setSelNodes([n.id]); setSelEdges([]); } }}
          onEdgeClick={(e, ed) => { if (ed.id.startsWith('ghost:') || e.shiftKey || e.metaKey || e.ctrlKey) return; if (!liveEdges.includes(ed.id)) { setSelEdges([ed.id]); setSelNodes([]); } }}
          onEdgeDoubleClick={(_e, ed) => { if (!ro && !ed.id.startsWith('ghost:')) startEdgeEdit(ed.id); }}
          onPaneClick={() => { setSelNodes([]); setSelEdges([]); setEditNode(null); setEditEdge(null); }}
          onDoubleClick={onPaneDouble}
          deleteKeyCode={null} zoomOnDoubleClick={false} nodesDraggable={!ro} nodesConnectable={!ro} elementsSelectable
          minZoom={0.15} maxZoom={2.5} fitView fitViewOptions={FIT} selectNodesOnDrag
          proOptions={{ hideAttribution: false }} aria-label="Diagram canvas"
        >
          <Background gap={22} size={1.5} />
          {diagram.nodes.length > MINIMAP_FROM && <MiniMap pannable zoomable style={{ width: 130, height: 90 }} />}
          <Panel position="top-left">
            <div className={s.toolbar} role="toolbar" aria-label="Diagram tools">
              {!ro && (
                <Menu>
                  <Tooltip content={tip('Add a new box to the diagram. Pick its shape from the list.')} relationship="description">
                    <MenuTrigger disableButtonEnhancement>
                      <Button size="small" icon={<Add16Regular />} aria-label="Add box">Add box</Button>
                    </MenuTrigger>
                  </Tooltip>
                  <MenuPopover>
                    <MenuList>
                      {shapes.map((sh) => <MenuItem key={sh} onClick={() => addAt(sh, null)}>{shapeName(diagram.kind, sh)}</MenuItem>)}
                    </MenuList>
                  </MenuPopover>
                </Menu>
              )}
              {!ro && (
                <Tooltip content={tip('Tidy up: place every box neatly by itself, following the arrows. This moves all boxes.')} relationship="description">
                  <Button size="small" icon={<ArrowAutofitContentRegular />} onClick={arrange} aria-label="Auto-arrange">Auto-arrange</Button>
                </Tooltip>
              )}
              <Tooltip content={tip('Zoom and move the view so the whole diagram fits.')} relationship="description">
                <Button size="small" icon={<ArrowMaximize16Regular />} onClick={fit} aria-label="Fit view">Fit view</Button>
              </Tooltip>
              {!ro && hasDirection && (
                <Tooltip content={tip('Which way the diagram flows. Press Auto-arrange afterwards to re-flow the boxes.')} relationship="description">
                  <Select size="small" aria-label="Direction" value={dir} onChange={(_, d) => { if (d.value !== dir) run({ op: 'setDirection', direction: d.value as Direction }); }}>
                    {DIRECTION_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
                  </Select>
                </Tooltip>
              )}
            </div>
          </Panel>
        </ReactFlow>
        {empty && (
          <div className={s.hint} data-testid="fc-hint">
            <Text>Double-click to add a box. Point at a box to see its dots, then drag from a dot to another box to draw an arrow.</Text>
          </div>
        )}
        {note && (
          <div className={mergeClasses(s.note)} role="alert" data-testid="fc-note">
            <span>{note}</span>
            <Button size="small" appearance="subtle" icon={<Dismiss12Regular />} aria-label="Dismiss" onClick={() => setNote('')} />
          </div>
        )}
      </div>
      {!ro && inspectorOpen && liveNodes.length + liveEdges.length > 0 && !editNode && !editEdge && (
        <div className={s.side}>
          <Inspector diagram={diagram} nodeIds={liveNodes} edgeIds={liveEdges} onEdit={(op) => { const r = run(op); refocus(); return r; }} onDelete={deleteSelected} />
        </div>
      )}
    </div>
  );
}

export default function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}
