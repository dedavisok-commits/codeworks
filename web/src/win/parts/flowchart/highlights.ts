import { STATE_END, STATE_START, type Diagram, type Highlights, type Layout } from './model/types';

/**
 * Unseen highlights pile up until Seen: a second outside change adds its marks
 * to the first one's. A box added earlier and changed now stays "added"; one that came back after being removed is no
 * ghost any more; one added and then removed again before Seen leaves no trace (it was never there for the reader).
 */
export function combineHighlights(old: Highlights | null, next: Highlights, now: Diagram): Highlights {
  if (!old) return next;
  const nodeIds = new Set(now.nodes.map((n) => n.id));
  const edgeIds = new Set(now.edges.map((e) => e.id));
  const nodes: Highlights['nodes'] = {};
  for (const [id, m] of Object.entries(old.nodes)) if (nodeIds.has(id)) nodes[id] = m;
  for (const [id, m] of Object.entries(next.nodes)) nodes[id] = nodes[id] === 'added' ? 'added' : m;
  const edges: Highlights['edges'] = {};
  for (const [id, m] of Object.entries(old.edges)) if (edgeIds.has(id)) edges[id] = m;
  for (const [id, m] of Object.entries(next.edges)) edges[id] = edges[id] === 'added' ? 'added' : m;
  const addedBefore = new Set(Object.entries(old.nodes).filter(([, m]) => m === 'added').map(([id]) => id));
  const addedEdgesBefore = new Set(Object.entries(old.edges).filter(([, m]) => m === 'added').map(([id]) => id));
  const removedNodes = [...old.removedNodes, ...next.removedNodes.filter((n) => !addedBefore.has(n.id))]
    .filter((n, i, all) => !nodeIds.has(n.id) && all.findIndex((x) => x.id === n.id) === i);
  const removedEdges = [...old.removedEdges, ...next.removedEdges.filter((e) => !addedEdgesBefore.has(e.id))]
    .filter((e, i, all) => !edgeIds.has(e.id) && all.findIndex((x) => x.id === e.id) === i);
  return { nodes, edges, removedNodes, removedEdges, linesAdded: old.linesAdded + next.linesAdded, linesRemoved: old.linesRemoved + next.linesRemoved };
}

/** Nothing to show: no marks and no ghosts (a change that only moved text the picture doesn't show still counts its lines). */
export function isEmpty(h: Highlights | null): boolean {
  return !h || (!Object.keys(h.nodes).length && !Object.keys(h.edges).length && !h.removedNodes.length && !h.removedEdges.length && !h.linesAdded && !h.linesRemoved);
}

/** The banner's words: "2 added, 1 changed, 1 removed" (boxes and arrows together), or the line counts for a text-only kind. */
export function summary(h: Highlights): string {
  const marks = [...Object.values(h.nodes), ...Object.values(h.edges)];
  const added = marks.filter((m) => m === 'added').length;
  const changed = marks.filter((m) => m === 'changed').length;
  const removed = h.removedNodes.length + h.removedEdges.length;
  const parts = [added && `${added} added`, changed && `${changed} changed`, removed && `${removed} removed`].filter(Boolean) as string[];
  if (parts.length) return parts.join(', ');
  const lines = [h.linesAdded && `${h.linesAdded} ${h.linesAdded === 1 ? 'line' : 'lines'} added`, h.linesRemoved && `${h.linesRemoved} ${h.linesRemoved === 1 ? 'line' : 'lines'} removed`].filter(Boolean) as string[];
  return lines.length ? lines.join(', ') : 'only spacing or comments changed';
}

/** Positions of boxes the file no longer has are dropped, except ghosts still shown (they need their last place). */
export function pruneLayout(layout: Layout, d: Diagram, h: Highlights | null): Layout {
  // What the editor can't read is no list of what exists: a typo in the header must not cost every box its place.
  if (!d.editable) return layout;
  // A state diagram's dots stay on the canvas whether the file names them yet or not (layout.ts withStateDots).
  const dots = d.kind === 'state' ? [STATE_START, STATE_END] : [];
  const keep = new Set([...d.nodes.map((n) => n.id), ...dots, ...(h?.removedNodes.map((n) => n.id) ?? [])]);
  const nodes: Layout['nodes'] = {};
  for (const [id, p] of Object.entries(layout.nodes)) if (keep.has(id)) nodes[id] = p;
  return { version: 1, nodes };
}

export const EMPTY_LAYOUT: Layout = { version: 1, nodes: {} };

export function sameLayout(a: Layout, b: Layout): boolean {
  const ka = Object.keys(a.nodes), kb = Object.keys(b.nodes);
  return ka.length === kb.length && ka.every((k) => b.nodes[k] && b.nodes[k].x === a.nodes[k].x && b.nodes[k].y === a.nodes[k].y);
}
