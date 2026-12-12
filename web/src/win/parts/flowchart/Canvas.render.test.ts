import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { DEdge, DNode, Diagram, DiagramKind, EditOp, Highlights, Layout } from './model/types';

// The Flowchart canvas: boxes of every kind, typing a label in place, Delete,
// the Inspector, highlights from outside changes, and read-only. Hand-written diagrams (the parser has its own tests).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/flowchart/Canvas
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

beforeAll(() => {
  // React Flow measures with these; jsdom has neither.
  class RO { observe() { /* stub */ } unobserve() { /* stub */ } disconnect() { /* stub */ } }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
  class DM { m22 = 1; constructor(_t?: string) { /* stub */ } }
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = DM;
});

const { default: Canvas } = await import('./Canvas');

const node = (id: string, over: Partial<DNode> = {}): DNode => ({ id, label: id, shape: 'rect', ...over });
const edge = (from: string, to: string, over: Partial<DEdge> = {}): DEdge => ({ id: `${from}->${to}#0`, from, to, label: '', arrow: 'arrow', rawArrow: '-->', ...over });
const diagram = (kind: DiagramKind, nodes: DNode[], edges: DEdge[] = [], over: Partial<Diagram> = {}): Diagram => ({
  kind, header: kind === 'er' ? 'erDiagram' : kind === 'state' ? 'stateDiagram-v2' : 'flowchart TB', direction: kind === 'er' ? undefined : 'TB', nodes, edges, groups: [], editable: true, unknownLines: [], ...over,
});
const layoutOf = (...ids: string[]): Layout => ({ version: 1, nodes: Object.fromEntries(ids.map((id, i) => [id, { x: i * 200, y: i * 120 }])) });
const noHighlights = (over: Partial<Highlights> = {}): Highlights => ({ nodes: {}, edges: {}, removedNodes: [], removedEdges: [], linesAdded: 0, linesRemoved: 0, ...over });

const flow = diagram('flowchart', [node('A', { label: 'Start here' }), node('B', { label: 'Check it', shape: 'diamond' }), node('C', { label: 'Store', shape: 'cylinder' }), node('D', { label: 'Pill', shape: 'stadium' })],
  [edge('A', 'B'), edge('B', 'C', { label: 'yes' })]);

interface Rig { onEdit: ReturnType<typeof vi.fn>; onMove: ReturnType<typeof vi.fn>; ops: () => EditOp[] }
function mount(d: Diagram, opts: { layout?: Layout; highlights?: Highlights | null; readOnly?: boolean; newId?: string } = {}): Rig {
  const onEdit = vi.fn((_op: EditOp) => (opts.newId ? { text: '', newId: opts.newId } : { text: '' }));
  const onMove = vi.fn();
  render(createElement(FluentProvider, { theme: webLightTheme, style: { width: 900, height: 600 } },
    createElement(Canvas, { diagram: d, layout: opts.layout ?? layoutOf(...d.nodes.map((n) => n.id)), highlights: opts.highlights ?? null, onEdit, onMove, inspectorDelay: 0, readOnly: opts.readOnly })));
  return { onEdit, onMove, ops: () => onEdit.mock.calls.map((c) => c[0] as EditOp) };
}

afterEach(() => cleanup());

describe.skipIf(!reactDevBuild)('Canvas', () => {
  it('draws a box for every node, whatever its shape', () => {
    mount(flow);
    for (const t of ['Start here', 'Check it', 'Store', 'Pill', 'yes']) expect(screen.getAllByText(t).length).toBeGreaterThan(0);
    expect(screen.getByTestId('fc-node-B').getAttribute('data-shape')).toBe('diamond');
    expect(screen.getByTestId('fc-node-C').getAttribute('data-shape')).toBe('cylinder');
    expect(screen.queryByTestId('fc-hint')).toBeNull();
  });

  it('draws state diagram markers and a database table with its columns', () => {
    const st = diagram('state', [node('[*]start', { shape: 'start', label: '[*]' }), node('S', { shape: 'state', label: 'Waiting', description: 'for the user' }), node('[*]end', { shape: 'end', label: '[*]' }), node('Ch', { shape: 'choice', label: 'pick' }), node('F', { shape: 'fork', label: 'f' })], [edge('[*]start', 'S')]);
    mount(st);
    expect(screen.getByText('Waiting')).toBeTruthy();
    expect(screen.getByText('for the user')).toBeTruthy();
    expect(screen.getByTestId('fc-node-[*]start').getAttribute('data-shape')).toBe('start');
    expect(screen.getByTestId('fc-node-[*]end').getAttribute('data-shape')).toBe('end');
    cleanup();
    const er = diagram('er', [node('CUSTOMER', { shape: 'entity', attributes: [{ type: 'int', name: 'id', keys: ['PK'] }, { type: 'string', name: 'email', keys: [] }] })]);
    mount(er);
    expect(screen.getByText('CUSTOMER')).toBeTruthy();
    expect(screen.getByText('email')).toBeTruthy();
    expect(screen.getByText('PK')).toBeTruthy();
  });

  it('draws a subgraph frame with its title', () => {
    const g = diagram('flowchart', [node('A', { group: 'g1' }), node('B')], [], { groups: [{ id: 'g1', label: 'Back end', members: ['A'] }] });
    mount(g);
    expect(screen.getByText('Back end')).toBeTruthy();
    expect(screen.getByTestId('fc-frame')).toBeTruthy();
  });

  it('shows the hint on an empty diagram', () => {
    mount(diagram('flowchart', []));
    expect(screen.getByTestId('fc-hint').textContent).toContain('Double-click to add a box. Point at a box to see its dots');
  });

  it('double-click on a box, typing and Enter sets its label', () => {
    const rig = mount(flow);
    fireEvent.doubleClick(screen.getByText('Start here'));
    const input = screen.getByLabelText('Box label') as HTMLInputElement;
    expect(input.value).toBe('Start here');
    fireEvent.change(input, { target: { value: 'Begin' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(rig.ops()).toContainEqual({ op: 'setLabel', id: 'A', label: 'Begin' });
    expect(screen.queryByLabelText('Box label')).toBeNull();
  });

  it('Esc cancels a label edit', () => {
    const rig = mount(flow);
    fireEvent.doubleClick(screen.getByText('Start here'));
    const input = screen.getByLabelText('Box label') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Nope' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(rig.ops()).toEqual([]);
    expect(screen.queryByLabelText('Box label')).toBeNull();
  });

  it('double-click on an arrow label edits it', () => {
    const rig = mount(flow);
    fireEvent.doubleClick(screen.getByText('yes'));
    const input = screen.getByLabelText('Arrow label') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'always' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(rig.ops()).toContainEqual({ op: 'setEdgeLabel', edge: 'B->C#0', label: 'always' });
  });

  it('double-click on empty canvas adds a box and places it where you clicked', () => {
    const rig = mount(diagram('flowchart', []), { newId: 'n1' });
    const pane = document.querySelector('.react-flow__pane') as HTMLElement;
    expect(pane).toBeTruthy();
    fireEvent.doubleClick(pane, { clientX: 300, clientY: 200 });
    expect(rig.ops()).toHaveLength(1);
    expect(rig.ops()[0]).toMatchObject({ op: 'addNode', label: 'New box', shape: 'rect' });
    expect(rig.onMove).toHaveBeenCalledTimes(1);
    const [pos, final] = rig.onMove.mock.calls[0];
    expect(final).toBe(true);
    expect(Object.keys(pos)).toEqual(['n1']);
    expect(Number.isFinite(pos.n1.x) && Number.isFinite(pos.n1.y)).toBe(true);
  });

  it('a new box gets the default shape of its kind', () => {
    for (const [kind, shape] of [['screenflow', 'round'], ['state', 'state'], ['er', 'entity']] as const) {
      const rig = mount(diagram(kind, []), { newId: 'n1' });
      fireEvent.doubleClick(document.querySelector('.react-flow__pane') as HTMLElement, { clientX: 10, clientY: 10 });
      expect(rig.ops()[0]).toMatchObject({ op: 'addNode', shape });
      cleanup();
    }
  });

  it('leaves no focus timer behind once it is closed', () => {
    const set = vi.spyOn(globalThis, 'setTimeout');
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    try {
      mount(flow);
      fireEvent.doubleClick(screen.getByText('Start here'));
      set.mockClear();
      fireEvent.keyDown(screen.getByLabelText('Box label'), { key: 'Escape' });
      const focus = set.mock.results[set.mock.calls.findIndex((c) => c[1] === 30)]?.value;
      expect(focus).toBeDefined();
      cleanup();
      expect(clear.mock.calls.some((c) => c[0] === focus)).toBe(true);
    } finally { set.mockRestore(); clear.mockRestore(); }
  });

  it('Delete deletes the selected box, but not while typing', () => {
    const rig = mount(flow);
    const a = screen.getByTestId('fc-node-A');
    fireEvent.click(a);
    expect(a.getAttribute('data-selected')).toBe('true');
    // typing in the Inspector's label box does not delete the box
    const label = within(screen.getByTestId('fc-inspector')).getByLabelText('Label') as HTMLInputElement;
    fireEvent.keyDown(label, { key: 'Backspace' });
    expect(rig.ops()).toEqual([]);
    fireEvent.keyDown(a, { key: 'Delete' });
    expect(rig.ops()).toEqual([{ op: 'deleteNodes', ids: ['A'] }]);
  });

  it('Delete on a selected arrow deletes the arrow only', () => {
    const rig = mount(flow);
    fireEvent.click(document.querySelector('[data-edge-id="B->C#0"] path') as Element);
    fireEvent.keyDown(screen.getByTestId('fc-canvas'), { key: 'Delete' });
    expect(rig.ops()).toEqual([{ op: 'deleteEdges', edges: ['B->C#0'] }]);
  });

  it('the Inspector changes a box\'s shape', () => {
    const rig = mount(flow);
    fireEvent.click(screen.getByTestId('fc-node-A'));
    const sel = within(screen.getByTestId('fc-inspector')).getByLabelText('Shape') as HTMLSelectElement;
    expect(sel.value).toBe('rect');
    fireEvent.change(sel, { target: { value: 'hexagon' } });
    expect(rig.ops()).toContainEqual({ op: 'setShape', id: 'A', shape: 'hexagon' });
  });

  it('the Inspector saves a label on Enter', () => {
    const rig = mount(flow);
    fireEvent.click(screen.getByTestId('fc-node-D'));
    const box = within(screen.getByTestId('fc-inspector')).getByLabelText('Label') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'Rounded' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(rig.ops()).toContainEqual({ op: 'setLabel', id: 'D', label: 'Rounded' });
  });

  it('the toolbar sets the direction, and the Inspector waits until something is selected', () => {
    const rig = mount(flow);
    expect(screen.queryByTestId('fc-inspector')).toBeNull();
    const sel = screen.getByLabelText('Direction') as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: 'LR' } });
    expect(rig.ops()).toEqual([{ op: 'setDirection', direction: 'LR' }]);
  });

  it('a database table: columns are saved on blur, one per line', () => {
    const er = diagram('er', [node('CUSTOMER', { shape: 'entity', attributes: [{ type: 'int', name: 'id', keys: ['PK'] }] }), node('ORDER', { shape: 'entity' })]);
    const rig = mount(er);
    fireEvent.click(screen.getByTestId('fc-node-CUSTOMER'));
    const ta = within(screen.getByTestId('fc-inspector')).getByLabelText('Columns') as HTMLTextAreaElement;
    expect(ta.value).toBe('int id PK');
    fireEvent.change(ta, { target: { value: 'int id PK\n\nstring email ' } });
    fireEvent.blur(ta);
    expect(rig.ops()).toContainEqual({ op: 'setAttributes', id: 'CUSTOMER', lines: ['int id PK', 'string email'] });
  });

  it('a state: its description is saved on blur', () => {
    const st = diagram('state', [node('S', { shape: 'state', label: 'Waiting' })]);
    const rig = mount(st);
    fireEvent.click(screen.getByTestId('fc-node-S'));
    const ta = within(screen.getByTestId('fc-inspector')).getByLabelText('Description') as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: 'for input' } });
    fireEvent.blur(ta);
    expect(rig.ops()).toContainEqual({ op: 'setDescription', id: 'S', description: 'for input' });
  });

  it('a database link: each end has four plain choices, and the solid line is a switch', () => {
    const er = diagram('er', [node('CUSTOMER', { shape: 'entity' }), node('ORDER', { shape: 'entity' })],
      [edge('CUSTOMER', 'ORDER', { id: 'CUSTOMER->ORDER#0', label: 'places', rawArrow: '||--o{', er: { fromEnd: 'exactlyOne', toEnd: 'zeroOrMore', identifying: true } })]);
    const rig = mount(er);
    const insp = () => within(screen.getByTestId('fc-inspector'));
    fireEvent.click(document.querySelector('[data-edge-id="CUSTOMER->ORDER#0"] path') as Element);
    const to = insp().getByLabelText('How many ORDER') as HTMLSelectElement;
    expect(Array.from(to.options).map((o) => o.textContent)).toEqual(['exactly one', 'zero or one', 'zero or more', 'one or more']);
    fireEvent.change(to, { target: { value: 'oneOrMore' } });
    expect(rig.ops()).toContainEqual({ op: 'setErEnds', edge: 'CUSTOMER->ORDER#0', er: { fromEnd: 'exactlyOne', toEnd: 'oneOrMore', identifying: true } });
    fireEvent.click(insp().getByLabelText('Must exist (solid line)'));
    expect(rig.ops()).toContainEqual({ op: 'setErEnds', edge: 'CUSTOMER->ORDER#0', er: { fromEnd: 'exactlyOne', toEnd: 'zeroOrMore', identifying: false } });
  });

  it('a flowchart arrow: the Inspector sets the arrow style', () => {
    const rig = mount(flow);
    fireEvent.click(document.querySelector('[data-edge-id="A->B#0"] path') as Element);
    const sel = within(screen.getByTestId('fc-inspector')).getByLabelText('Arrow style') as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.textContent)).toContain('Dotted arrow');
    fireEvent.change(sel, { target: { value: 'dotted' } });
    expect(rig.ops()).toContainEqual({ op: 'setEdgeArrow', edge: 'A->B#0', arrow: 'dotted' });
  });

  it('Add box offers the shapes of the kind, and Auto-arrange moves every box', async () => {
    const rig = mount(flow, { newId: 'n1' });
    fireEvent.click(screen.getByRole('button', { name: 'Add box' }));
    const item = await screen.findByRole('menuitem', { name: 'Decision (diamond)' });
    expect(screen.getByRole('menuitem', { name: 'Hexagon' })).toBeTruthy();
    fireEvent.click(item);
    expect(rig.ops()).toContainEqual({ op: 'addNode', label: 'New box', shape: 'diamond' });
    expect(Object.keys(rig.onMove.mock.calls[0][0])).toEqual(['n1']);
    fireEvent.click(screen.getByRole('button', { name: 'Auto-arrange' }));
    const call = rig.onMove.mock.calls[rig.onMove.mock.calls.length - 1];
    expect(call[1]).toBe(true);
    expect(Object.keys(call[0]).sort()).toEqual(['A', 'B', 'C', 'D']);
  });

  it('marks added and changed boxes with an outline mark and a badge', () => {
    mount(flow, { highlights: noHighlights({ nodes: { A: 'added', B: 'changed' }, edges: { 'A->B#0': 'added' } }) });
    expect(screen.getByTestId('fc-node-A').getAttribute('data-mark')).toBe('added');
    expect(screen.getByTestId('fc-node-B').getAttribute('data-mark')).toBe('changed');
    expect(screen.getByTestId('fc-node-C').getAttribute('data-mark')).toBeNull();
    const badges = screen.getAllByTestId('fc-badge').map((b) => b.textContent);
    expect(badges).toContain('new');
    expect(badges).toContain('changed');
    expect(document.querySelector('[data-edge-id="A->B#0"]')?.getAttribute('data-mark')).toBe('added');
  });

  it('draws removed boxes as ghosts that cannot be selected', () => {
    const gone = node('Z', { label: 'Old step' });
    const rig = mount(flow, { highlights: noHighlights({ removedNodes: [gone], removedEdges: [edge('A', 'Z')] }), layout: { version: 1, nodes: { A: { x: 0, y: 0 }, B: { x: 0, y: 100 }, C: { x: 0, y: 200 }, D: { x: 0, y: 300 }, Z: { x: 300, y: 0 } } } });
    expect(screen.getByText('Old step')).toBeTruthy();
    const ghost = document.querySelector('[data-node-id="Z"][data-ghost="true"]') as HTMLElement;
    expect(ghost).toBeTruthy();
    expect(screen.getByText('removed')).toBeTruthy();
    fireEvent.click(ghost);
    fireEvent.keyDown(ghost, { key: 'Delete' });
    expect(rig.ops()).toEqual([]);
  });

  it('read-only: no editing, no Inspector, no Add box', () => {
    const rig = mount(flow, { readOnly: true });
    expect(screen.queryByTestId('fc-inspector')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add box' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Auto-arrange' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Fit view' })).toBeTruthy();
    fireEvent.doubleClick(screen.getByText('Start here'));
    expect(screen.queryByLabelText('Box label')).toBeNull();
    fireEvent.click(screen.getByTestId('fc-node-A'));
    fireEvent.keyDown(screen.getByTestId('fc-node-A'), { key: 'Delete' });
    fireEvent.doubleClick(document.querySelector('.react-flow__pane') as HTMLElement, { clientX: 5, clientY: 5 });
    expect(rig.ops()).toEqual([]);
    expect(rig.onMove).not.toHaveBeenCalled();
  });

  it('shows a refusal from the editor in plain words', () => {
    const onEdit = vi.fn(() => { throw new Error('This diagram uses something the editor does not understand.'); });
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Canvas, { diagram: flow, layout: layoutOf('A', 'B', 'C', 'D'), highlights: null, onEdit, onMove: vi.fn() })));
    fireEvent.doubleClick(screen.getByText('Start here'));
    const input = screen.getByLabelText('Box label') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'X' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('does not understand');
  });
});
