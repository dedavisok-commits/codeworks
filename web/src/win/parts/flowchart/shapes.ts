import type { ArrowStyle, DiagramKind, ErEnd, NodeShape } from './model/types';

/** Plain-words names and menus for the Flowchart canvas (the Add box menu and the Inspector share them). */

export const SHAPE_NAMES: Record<NodeShape, string> = {
  rect: 'Box',
  round: 'Rounded box',
  stadium: 'Pill',
  subroutine: 'Box with side bars',
  cylinder: 'Database (cylinder)',
  circle: 'Circle',
  doublecircle: 'Double circle',
  asymmetric: 'Flag',
  diamond: 'Decision (diamond)',
  hexagon: 'Hexagon',
  parallelogram: 'Slanted box (right)',
  parallelogramAlt: 'Slanted box (left)',
  trapezoid: 'Trapezoid',
  trapezoidAlt: 'Trapezoid (upside down)',
  state: 'State',
  start: 'Start (filled dot)',
  end: 'End (ringed dot)',
  choice: 'Choice (small diamond)',
  fork: 'Fork (bar)',
  join: 'Join (bar)',
  entity: 'Table',
};

const FLOW_SHAPES: NodeShape[] = ['rect', 'round', 'diamond', 'stadium', 'circle', 'cylinder', 'hexagon'];
const ALL_FLOW_SHAPES: NodeShape[] = ['rect', 'round', 'stadium', 'subroutine', 'cylinder', 'circle', 'doublecircle', 'asymmetric', 'diamond', 'hexagon', 'parallelogram', 'parallelogramAlt', 'trapezoid', 'trapezoidAlt'];
/** Not start and end: Mermaid can't write a lone `[*]`, so a state diagram's canvas always shows both dots (Canvas.tsx). */
const STATE_SHAPES: NodeShape[] = ['state', 'choice', 'fork', 'join'];

/** More boxes or arrows than this and the canvas (auto-arrange above all) would freeze the tab: such a file opens as text and picture. */
export const CANVAS_MAX_BOXES = 400;
export const CANVAS_MAX_ARROWS = 800;

/** What the Add box menu offers for a kind of diagram. */
export function addMenuShapes(kind: DiagramKind): NodeShape[] {
  if (kind === 'state') return STATE_SHAPES;
  if (kind === 'er') return ['entity'];
  return FLOW_SHAPES;
}

/** The shapes the Inspector's shape picker offers for a kind of diagram. */
export function pickerShapes(kind: DiagramKind): NodeShape[] {
  if (kind === 'state') return STATE_SHAPES;
  if (kind === 'er') return ['entity'];
  return ALL_FLOW_SHAPES;
}

/** The name a screen flow gives the same shapes. */
export function shapeName(kind: DiagramKind, shape: NodeShape): string {
  if (kind === 'screenflow') {
    if (shape === 'round') return 'Screen';
    if (shape === 'diamond') return 'Decision';
  }
  return SHAPE_NAMES[shape];
}

/** The shape a new box gets when the user does not pick one. */
export function defaultShape(kind: DiagramKind): NodeShape {
  return kind === 'screenflow' ? 'round' : kind === 'state' ? 'state' : kind === 'er' ? 'entity' : 'rect';
}

/** The label a new box starts with. */
export function defaultLabel(kind: DiagramKind, shape: NodeShape): string {
  switch (shape) {
    case 'start': return 'Start';
    case 'end': return 'End';
    case 'choice': return 'Choice';
    case 'fork': return 'Fork';
    case 'join': return 'Join';
    case 'entity': return 'New table';
    case 'state': return 'New state';
    default: return kind === 'screenflow' ? 'New screen' : 'New box';
  }
}

/** Shapes with no text of their own on the box (the label would mean nothing). */
export const UNLABELLED_SHAPES: ReadonlySet<NodeShape> = new Set<NodeShape>(['start', 'end', 'choice', 'fork', 'join']);

/** The arrow styles the Inspector can set on a flowchart link. */
export const ARROW_CHOICES: Array<{ value: Exclude<ArrowStyle, 'other' | 'invisible'>; name: string }> = [
  { value: 'arrow', name: 'Arrow' },
  { value: 'line', name: 'Line (no arrow)' },
  { value: 'dotted', name: 'Dotted arrow' },
  { value: 'dottedLine', name: 'Dotted line (no arrow)' },
  { value: 'thick', name: 'Thick arrow' },
  { value: 'thickLine', name: 'Thick line (no arrow)' },
];

export const ER_END_CHOICES: Array<{ value: ErEnd; name: string }> = [
  { value: 'exactlyOne', name: 'exactly one' },
  { value: 'zeroOrOne', name: 'zero or one' },
  { value: 'zeroOrMore', name: 'zero or more' },
  { value: 'oneOrMore', name: 'one or more' },
];

export const DIRECTION_CHOICES = [
  { value: 'TB', name: 'Top to bottom' },
  { value: 'BT', name: 'Bottom to top' },
  { value: 'LR', name: 'Left to right' },
  { value: 'RL', name: 'Right to left' },
] as const;

/** What a kind of diagram is called in the Inspector's header. */
export function thingName(kind: DiagramKind, shape: NodeShape): string {
  if (kind === 'er') return 'Table';
  if (kind === 'state') return shape === 'state' ? 'State' : shapeName(kind, shape).split(' (')[0];
  if (kind === 'screenflow') return 'Screen';
  return 'Box';
}
