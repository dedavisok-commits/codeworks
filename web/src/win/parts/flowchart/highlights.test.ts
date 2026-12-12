import { describe, expect, it } from 'vitest';
import { combineHighlights, isEmpty, pruneLayout, sameLayout, summary } from './highlights';
import type { Diagram, DNode, Highlights } from './model/types';

const node = (id: string): DNode => ({ id, label: id, shape: 'rect' });
const diagram = (ids: string[], edges: string[] = []): Diagram => ({
  kind: 'flowchart', header: 'flowchart TD', nodes: ids.map(node), groups: [], editable: true, unknownLines: [],
  edges: edges.map((id) => { const [from, rest] = id.split('->'); return { id, from, to: rest.split('#')[0], label: '', arrow: 'arrow', rawArrow: '-->' }; }),
});
const h = (p: Partial<Highlights>): Highlights => ({ nodes: {}, edges: {}, removedNodes: [], removedEdges: [], linesAdded: 0, linesRemoved: 0, ...p });

describe('combineHighlights: unseen marks pile up until Seen', () => {
  it('returns the new marks when there were none', () => {
    const next = h({ nodes: { A: 'added' } });
    expect(combineHighlights(null, next, diagram(['A']))).toBe(next);
  });
  it('keeps "added" when a box added earlier is changed now, and adds the line counts', () => {
    const out = combineHighlights(h({ nodes: { A: 'added' }, linesAdded: 1 }), h({ nodes: { A: 'changed', B: 'changed' }, linesAdded: 2, linesRemoved: 1 }), diagram(['A', 'B']));
    expect(out.nodes).toEqual({ A: 'added', B: 'changed' });
    expect([out.linesAdded, out.linesRemoved]).toEqual([3, 1]);
  });
  it('drops marks of boxes and arrows the new version no longer has', () => {
    const out = combineHighlights(h({ nodes: { A: 'changed' }, edges: { 'A->B#0': 'added' } }), h({}), diagram(['B']));
    expect(out.nodes).toEqual({});
    expect(out.edges).toEqual({});
  });
  it('a box removed now after being added earlier (before Seen) leaves no ghost; one there before does', () => {
    const out = combineHighlights(h({ nodes: { N: 'added' } }), h({ removedNodes: [node('N'), node('OLD')] }), diagram(['A']));
    expect(out.removedNodes.map((n) => n.id)).toEqual(['OLD']);
  });
  it('a ghost that came back is no ghost any more, and ghosts are not doubled', () => {
    const out = combineHighlights(h({ removedNodes: [node('X'), node('Y')] }), h({ nodes: { X: 'added' }, removedNodes: [node('Y')] }), diagram(['X']));
    expect(out.removedNodes.map((n) => n.id)).toEqual(['Y']);
    expect(out.nodes).toEqual({ X: 'added' });
  });
});

describe('the banner and the layout', () => {
  it('says what changed in boxes and arrows, else in lines', () => {
    expect(summary(h({ nodes: { A: 'added', B: 'changed' }, edges: { e: 'added' }, removedNodes: [node('C')] }))).toBe('2 added, 1 changed, 1 removed');
    expect(summary(h({ linesAdded: 1, linesRemoved: 3 }))).toBe('1 line added, 3 lines removed');
    expect(summary(h({}))).toBe('only spacing or comments changed');
  });
  it('is empty only with no marks, ghosts or lines', () => {
    expect(isEmpty(null)).toBe(true);
    expect(isEmpty(h({}))).toBe(true);
    expect(isEmpty(h({ linesAdded: 1 }))).toBe(false);
  });
  it('prunes positions of boxes that are gone, keeping ghosts', () => {
    const layout = { version: 1 as const, nodes: { A: { x: 1, y: 2 }, GONE: { x: 0, y: 0 }, GHOST: { x: 5, y: 5 } } };
    expect(pruneLayout(layout, diagram(['A']), h({ removedNodes: [node('GHOST')] })).nodes).toEqual({ A: { x: 1, y: 2 }, GHOST: { x: 5, y: 5 } });
    expect(sameLayout(layout, { version: 1, nodes: { ...layout.nodes } })).toBe(true);
    expect(sameLayout(layout, { version: 1, nodes: { A: { x: 1, y: 2 } } })).toBe(false);
  });
});
