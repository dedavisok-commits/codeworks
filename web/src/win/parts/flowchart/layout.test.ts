import { describe, it, expect } from 'vitest';
import { attributeText, autoLayout, borderPoint, groupFrames, nodeSize } from './layout';
import type { DEdge, DNode, Diagram, Layout, NodeShape } from './model/types';

const node = (id: string, over: Partial<DNode> = {}): DNode => ({ id, label: id, shape: 'rect', ...over });
const edge = (from: string, to: string, over: Partial<DEdge> = {}): DEdge => ({ id: `${from}->${to}#0`, from, to, label: '', arrow: 'arrow', rawArrow: '-->', ...over });
const diagram = (nodes: DNode[], edges: DEdge[], over: Partial<Diagram> = {}): Diagram => ({
  kind: 'flowchart', header: 'flowchart TB', direction: 'TB', nodes, edges, groups: [], editable: true, unknownLines: [], ...over,
});
const empty: Layout = { version: 1, nodes: {} };

describe('nodeSize', () => {
  it('grows with the label and stays inside limits', () => {
    const small = nodeSize(node('a', { label: 'Hi' }));
    const big = nodeSize(node('a', { label: 'A much longer label for a box that explains something' }));
    expect(big.w).toBeGreaterThan(small.w);
    expect(big.w).toBeLessThanOrEqual(280);
    expect(small.w).toBeGreaterThanOrEqual(96);
  });
  it('makes taller boxes for several lines', () => {
    expect(nodeSize(node('a', { label: 'one<br/>two<br/>three' })).h).toBeGreaterThan(nodeSize(node('a')).h);
  });
  it('gives every shape a positive size', () => {
    const shapes: NodeShape[] = ['rect', 'round', 'stadium', 'subroutine', 'cylinder', 'circle', 'doublecircle', 'asymmetric', 'diamond', 'hexagon', 'parallelogram', 'parallelogramAlt', 'trapezoid', 'trapezoidAlt', 'state', 'start', 'end', 'choice', 'fork', 'join', 'entity'];
    for (const shape of shapes) {
      const s = nodeSize(node('x', { shape, label: 'Label' }));
      expect(s.w, shape).toBeGreaterThan(0);
      expect(s.h, shape).toBeGreaterThan(0);
    }
  });
  it('small markers are small, circles are round', () => {
    expect(nodeSize(node('s', { shape: 'start' }))).toEqual({ w: 24, h: 24 });
    expect(nodeSize(node('f', { shape: 'fork' })).h).toBeLessThan(12);
    const c = nodeSize(node('c', { shape: 'circle', label: 'ok' }));
    expect(c.w).toBe(c.h);
  });
  it('makes a table as tall as its columns', () => {
    const attrs = (n: number) => Array.from({ length: n }, (_, i) => ({ type: 'string', name: `col${i}`, keys: [] as string[] }));
    const a = nodeSize(node('T', { shape: 'entity', attributes: attrs(2) }));
    const b = nodeSize(node('T', { shape: 'entity', attributes: attrs(6) }));
    expect(b.h - a.h).toBe(4 * 22);
    expect(nodeSize(node('T', { shape: 'entity' })).h).toBeGreaterThan(30);
  });
  it('writes a column the way the file does', () => {
    expect(attributeText({ type: 'string', name: 'id', keys: ['PK', 'FK'], comment: 'the key' })).toBe('string id PK,FK "the key"');
    expect(attributeText({ type: 'int', name: 'n', keys: [] })).toBe('int n');
  });
});

describe('autoLayout', () => {
  const d = diagram([node('A'), node('B'), node('C')], [edge('A', 'B'), edge('B', 'C')]);

  it('stacks a top-to-bottom chain downward and keeps it apart', () => {
    const l = autoLayout(d, empty, true);
    expect(Object.keys(l.nodes).sort()).toEqual(['A', 'B', 'C']);
    expect(l.nodes.A.y).toBeLessThan(l.nodes.B.y);
    expect(l.nodes.B.y).toBeLessThan(l.nodes.C.y);
    expect(l.version).toBe(1);
  });

  it('runs left to right for LR, and bottom to top for BT', () => {
    const lr = autoLayout({ ...d, direction: 'LR' }, empty, true);
    expect(lr.nodes.A.x).toBeLessThan(lr.nodes.B.x);
    expect(lr.nodes.B.x).toBeLessThan(lr.nodes.C.x);
    const bt = autoLayout({ ...d, direction: 'BT' }, empty, true);
    expect(bt.nodes.A.y).toBeGreaterThan(bt.nodes.B.y);
    const rl = autoLayout({ ...d, direction: 'RL' }, empty, true);
    expect(rl.nodes.A.x).toBeGreaterThan(rl.nodes.B.x);
  });

  it('treats TD like TB', () => {
    const l = autoLayout({ ...d, direction: 'TD' }, empty, true);
    expect(l.nodes.A.y).toBeLessThan(l.nodes.B.y);
  });

  it('lays a database layout out left to right', () => {
    const er = diagram([node('A', { shape: 'entity' }), node('B', { shape: 'entity' })], [edge('A', 'B')], { kind: 'er', header: 'erDiagram', direction: undefined });
    const l = autoLayout(er, empty, true);
    expect(l.nodes.A.x).toBeLessThan(l.nodes.B.x);
  });

  it('all = false keeps placed boxes exactly and places only the missing ones', () => {
    const placed: Layout = { version: 1, nodes: { A: { x: 1000, y: 500 }, B: { x: 1000, y: 700 }, GONE: { x: 5, y: 5 } } };
    const l = autoLayout(d, placed, false);
    expect(l.nodes.A).toEqual({ x: 1000, y: 500 });
    expect(l.nodes.B).toEqual({ x: 1000, y: 700 });
    expect(l.nodes.GONE).toBeUndefined();
    // C lands next to its neighbours (below B), not back at the origin
    expect(l.nodes.C.y).toBeGreaterThan(700);
    expect(Math.abs(l.nodes.C.x - 1000)).toBeLessThan(200);
  });

  it('all = true ignores the saved places', () => {
    const placed: Layout = { version: 1, nodes: { A: { x: 1000, y: 500 } } };
    expect(autoLayout(d, placed, true).nodes.A).not.toEqual({ x: 1000, y: 500 });
  });

  it('all = false with nothing missing returns the same places without running dagre', () => {
    const placed: Layout = { version: 1, nodes: { A: { x: 1, y: 2 }, B: { x: 3, y: 4 }, C: { x: 5, y: 6 } } };
    expect(autoLayout(d, placed, false).nodes).toEqual(placed.nodes);
  });

  it('handles an empty diagram, loops, parallel arrows and arrows to missing boxes', () => {
    expect(autoLayout(diagram([], []), empty, true).nodes).toEqual({});
    const odd = diagram([node('A'), node('B')], [edge('A', 'A', { id: 'A->A#0' }), edge('A', 'B'), edge('A', 'B', { id: 'A->B#1', label: 'again' }), edge('A', 'ZZ')]);
    const l = autoLayout(odd, empty, true);
    expect(Object.keys(l.nodes).sort()).toEqual(['A', 'B']);
    for (const p of Object.values(l.nodes)) { expect(Number.isFinite(p.x)).toBe(true); expect(Number.isFinite(p.y)).toBe(true); }
  });

  it('lays out subgraphs, nested ones included', () => {
    const g = diagram(
      [node('A', { group: 'outer' }), node('B', { group: 'inner' }), node('C')],
      [edge('A', 'B'), edge('B', 'C')],
      { groups: [{ id: 'outer', label: 'Outer', members: ['A'] }, { id: 'inner', label: 'Inner', members: ['B'], parent: 'outer' }] },
    );
    const l = autoLayout(g, empty, true);
    expect(Object.keys(l.nodes).sort()).toEqual(['A', 'B', 'C']);
  });

  it('lays out a state diagram with its start and end markers', () => {
    const s = diagram([node('[*]start', { shape: 'start', label: '[*]' }), node('S', { shape: 'state' }), node('[*]end', { shape: 'end', label: '[*]' })], [edge('[*]start', 'S'), edge('S', '[*]end')], { kind: 'state', header: 'stateDiagram-v2' });
    const l = autoLayout(s, empty, true);
    expect(l.nodes['[*]start'].y).toBeLessThan(l.nodes.S.y);
    expect(l.nodes.S.y).toBeLessThan(l.nodes['[*]end'].y);
  });
});

describe('borderPoint', () => {
  it('leaves a rectangle through the side facing the target', () => {
    expect(borderPoint('rect', 0, 0, 100, 40, 300, 20)).toEqual({ x: 100, y: 20 });
    expect(borderPoint('rect', 0, 0, 100, 40, 50, -200)).toEqual({ x: 50, y: 0 });
  });
  it('leaves a diamond at its corner and a circle on its rim', () => {
    expect(borderPoint('diamond', 0, 0, 100, 60, 400, 30)).toEqual({ x: 100, y: 30 });
    const p = borderPoint('circle', 0, 0, 100, 100, 100 + 50, 50 + 50);
    expect(Math.hypot(p.x - 50, p.y - 50)).toBeCloseTo(50, 5);
  });
  it('gives the centre when the target is the centre', () => {
    expect(borderPoint('rect', 0, 0, 100, 40, 50, 20)).toEqual({ x: 50, y: 20 });
  });
});

describe('groupFrames', () => {
  const g = diagram(
    [node('A', { group: 'outer' }), node('B', { group: 'inner' }), node('C')],
    [],
    { groups: [{ id: 'outer', label: 'Outer', members: ['A'] }, { id: 'inner', label: 'Inner', members: ['B'], parent: 'outer' }, { id: 'empty', label: 'Empty', members: [] }] },
  );
  const pos = { A: { x: 0, y: 0 }, B: { x: 300, y: 200 }, C: { x: 900, y: 900 } };

  it('draws a padded frame around the members and inner frames, outer first', () => {
    const frames = groupFrames(g, pos);
    expect(frames.map((f) => f.id)).toEqual(['outer', 'inner']);
    const outer = frames[0], inner = frames[1];
    expect(outer.depth).toBe(0);
    expect(inner.depth).toBe(1);
    expect(inner.x).toBeLessThan(300);
    expect(outer.x).toBeLessThan(0);
    expect(outer.x + outer.w).toBeGreaterThan(inner.x + inner.w);
    expect(outer.y + outer.h).toBeGreaterThan(inner.y + inner.h);
    expect(outer.x + outer.w).toBeLessThan(900);
  });

  it('draws no frame for a group none of whose members is placed', () => {
    expect(groupFrames(g, {}).length).toBe(0);
  });

  it('survives groups that name each other as parents', () => {
    const loop = diagram([node('A', { group: 'x' })], [], { groups: [{ id: 'x', label: 'X', members: ['A'], parent: 'y' }, { id: 'y', label: 'Y', members: [], parent: 'x' }] });
    expect(() => groupFrames(loop, { A: { x: 0, y: 0 } })).not.toThrow();
  });
});
