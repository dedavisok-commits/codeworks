/**
 * The Flowchart window's diagram model: the shapes every part of the window
 * shares. The Mermaid file is the truth; this is what the editor understood of it. Pure types, no code.
 */

/** What a diagram file is, from its first statement (and, for a screen flow, its marker comment). */
export type DiagramKind = 'flowchart' | 'screenflow' | 'state' | 'er' | 'sequence' | 'other';

/** The kinds the drag-and-drop canvas edits. Sequence and other kinds are text + picture only. */
export const CANVAS_KINDS: readonly DiagramKind[] = ['flowchart', 'screenflow', 'state', 'er'];

/** Flowchart direction (`flowchart LR`). TB and TD are the same in Mermaid; the model keeps what the file says. */
export type Direction = 'TB' | 'TD' | 'BT' | 'LR' | 'RL';

/**
 * A box's shape. Flowchart shapes map to Mermaid's bracket forms:
 * rect `A[x]`, round `A(x)`, stadium `A([x])`, subroutine `A[[x]]`, cylinder `A[(x)]`, circle `A((x))`,
 * doublecircle `A(((x)))`, asymmetric `A>x]`, diamond `A{x}`, hexagon `A{{x}}`, parallelogram `A[/x/]`,
 * parallelogramAlt `A[\x\]`, trapezoid `A[/x\]`, trapezoidAlt `A[\x/]`.
 * State diagrams: state (a plain state), start and end (`[*]`), choice, fork, join (`state X <<choice>>`).
 * Database layouts: entity.
 */
export type NodeShape =
  | 'rect' | 'round' | 'stadium' | 'subroutine' | 'cylinder' | 'circle' | 'doublecircle' | 'asymmetric' | 'diamond'
  | 'hexagon' | 'parallelogram' | 'parallelogramAlt' | 'trapezoid' | 'trapezoidAlt'
  | 'state' | 'start' | 'end' | 'choice' | 'fork' | 'join'
  | 'entity';

/** The id the model gives the start and end of a state diagram (both written `[*]` in the file). */
export const STATE_START = '[*]start';
export const STATE_END = '[*]end';

/** One attribute line of a database table: `string name PK "the user's name"`. */
export interface ErAttribute { type: string; name: string; keys: string[]; comment?: string }

export interface DNode {
  /** The Mermaid id (what edges and the layout file use). */
  id: string;
  /** What the box shows: the label, or the id when the file gives none. Markdown/quote marks already taken off. */
  label: string;
  /** True when the file gives this node no label of its own (the box shows its id). */
  bareId?: boolean;
  shape: NodeShape;
  /** The subgraph it is in (flowcharts), by group id. */
  group?: string;
  /** Database layouts: the table's columns, in file order. */
  attributes?: ErAttribute[];
  /** State diagrams: `S1 : waiting for input` description lines, joined with line breaks. */
  description?: string;
}

/** How a link is drawn. `other` covers tokens the editor keeps but can't pick in its menu (`--o`, `<-->`, longer forms). */
export type ArrowStyle = 'arrow' | 'line' | 'dotted' | 'dottedLine' | 'thick' | 'thickLine' | 'invisible' | 'other';

/** One end of a database relationship, read from the side it is written on: `||` exactly one, `o|`/`|o` zero or one, ... */
export type ErEnd = 'exactlyOne' | 'zeroOrOne' | 'zeroOrMore' | 'oneOrMore';
export interface ErLink { fromEnd: ErEnd; toEnd: ErEnd; /** `--` (true) or `..` (false) */ identifying: boolean }

export interface DEdge {
  /**
   * `<from>-><to>#<n>`: n counts the links between the same two nodes in file order, from 0. Stable while the file's
   * links keep their order; the highlights and the canvas use it.
   */
  id: string;
  from: string;
  to: string;
  label: string;
  arrow: ArrowStyle;
  /** The link token as the file writes it (`-->`, `-.->`, `==>`, `---`, `||--o{` ...). */
  rawArrow: string;
  /** Database layouts only. */
  er?: ErLink;
}

/** A flowchart subgraph: drawn as a frame around its members, not draggable itself. */
export interface DGroup { id: string; label: string; members: string[]; parent?: string }

export interface Diagram {
  kind: DiagramKind;
  /** The diagram's first statement as written (`flowchart LR`, `stateDiagram-v2`, `erDiagram`, `sequenceDiagram`...). */
  header: string;
  direction?: Direction;
  nodes: DNode[];
  edges: DEdge[];
  groups: DGroup[];
  /**
   * The canvas may edit this file. False for sequence and other kinds, and for any canvas kind with a line the editor
   * doesn't understand: it then shows the picture and the text only, and never writes the file from the canvas.
   */
  editable: boolean;
  /** When not editable: why, in plain words, naming the line (`Line 7 ("A@{ shape: cloud }") uses ...`). */
  why?: string;
  /** 1-based line numbers the editor did not understand (empty when editable). */
  unknownLines: number[];
}

/** Positions saved beside the file (docs/diagrams/<name>.layout.json). Nodes without one are placed by auto-arrange. */
export interface Layout { version: 1; nodes: Record<string, { x: number; y: number }> }

/** One change the canvas asks for. Applied to the TEXT (model/edit.ts applyEdit), so lines it doesn't touch stay byte for byte. */
export type EditOp =
  | { op: 'addNode'; label: string; shape?: NodeShape; id?: string }
  | { op: 'setLabel'; id: string; label: string }
  | { op: 'setShape'; id: string; shape: NodeShape }
  | { op: 'deleteNodes'; ids: string[] }
  | { op: 'addEdge'; from: string; to: string; label?: string; arrow?: ArrowStyle; er?: ErLink }
  | { op: 'setEdgeLabel'; edge: string; label: string }
  | { op: 'setEdgeArrow'; edge: string; arrow: Exclude<ArrowStyle, 'other'> }
  | { op: 'setErEnds'; edge: string; er: ErLink }
  | { op: 'deleteEdges'; edges: string[] }
  /** Database layouts: replace a table's column lines (one attribute per line, as written in the file). */
  | { op: 'setAttributes'; id: string; lines: string[] }
  /** State diagrams: replace a state's description lines (`S1 : ...`). */
  | { op: 'setDescription'; id: string; description: string }
  | { op: 'setDirection'; direction: Direction };

export interface EditResult {
  text: string;
  /** addNode: the id it made. setLabel on a database table: its new id (a table's name is its id), so its place can move with it. */
  newId?: string;
}

/** What changed between two versions of a diagram (an outside change: Claude, git, another editor). */
export type Mark = 'added' | 'changed';
export interface Highlights {
  nodes: Record<string, Mark>;
  edges: Record<string, Mark>;
  /** Gone in the new version: drawn as faded red ghosts where they were until Seen. */
  removedNodes: DNode[];
  removedEdges: DEdge[];
  /** Text lines added and removed (every kind; the only summary for sequence and other kinds). */
  linesAdded: number;
  linesRemoved: number;
}

/** A three-way merge of text lines (model/merge.ts). clean false: the two sides changed the same lines differently. */
export interface MergeResult { text: string; clean: boolean }
