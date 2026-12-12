import type { Highlights, Layout } from './model/types';

/**
 * What the Flowchart window keeps in the browser so a restart or reload loses nothing: the window's own state, an edit not yet saved, and the "changed outside" marks the owner hasn't seen.
 * Every read and write is in try/catch (private windows and blocked storage throw); bad JSON reads as nothing.
 */

export type Pane = 'picture' | 'text';
export interface WinState { project: string; open: string | null; pane: Pane }
export interface Pending { text: string; layout: Layout | null; baseHash: string; at: number }
export interface Marks { highlights: Highlights; hash: string }

const winKey = (winId: string) => `cw-flowchart:${winId}`;
const pendingKey = (project: string, name: string) => `cw-flowchart-pending:${project}:${name}`;
const marksKey = (project: string, name: string) => `cw-flowchart-marks:${project}:${name}`;
const seenKey = (project: string, name: string) => `cw-flowchart-seen:${project}:${name}`;

/** The biggest text kept as "what was last seen": past this, a change made while the diagram was closed just isn't marked. */
const MAX_SEEN_CHARS = 200_000;

function read(key: string): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}
function write(key: string, value: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; /* storage full or blocked: the window works without it */ }
}
function remove(key: string): void {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export function loadWinState(winId: string): WinState | null {
  const v = read(winKey(winId));
  if (!v || typeof v.project !== 'string') return null;
  return { project: v.project, open: typeof v.open === 'string' && v.open ? v.open : null, pane: v.pane === 'text' ? 'text' : 'picture' };
}
export function saveWinState(winId: string, s: WinState): void { write(winKey(winId), s); }

export function loadPending(project: string, name: string): Pending | null {
  const v = read(pendingKey(project, name));
  if (!v || typeof v.text !== 'string' || typeof v.baseHash !== 'string') return null;
  const layout = v.layout && typeof v.layout === 'object' && (v.layout as { version?: unknown }).version === 1 ? (v.layout as Layout) : null;
  return { text: v.text, layout, baseHash: v.baseHash, at: typeof v.at === 'number' ? v.at : 0 };
}
export function savePending(project: string, name: string, p: Pending): void { write(pendingKey(project, name), p); }
export function clearPending(project: string, name: string): void { remove(pendingKey(project, name)); }

export function loadMarks(project: string, name: string): Marks | null {
  const v = read(marksKey(project, name));
  const h = v?.highlights;
  if (!v || typeof v.hash !== 'string' || !h || typeof h !== 'object') return null;
  const x = h as Record<string, unknown>;
  if (!x.nodes || typeof x.nodes !== 'object' || !x.edges || typeof x.edges !== 'object') return null;
  const highlights: Highlights = {
    nodes: x.nodes as Highlights['nodes'],
    edges: x.edges as Highlights['edges'],
    removedNodes: Array.isArray(x.removedNodes) ? (x.removedNodes as Highlights['removedNodes']) : [],
    removedEdges: Array.isArray(x.removedEdges) ? (x.removedEdges as Highlights['removedEdges']) : [],
    linesAdded: typeof x.linesAdded === 'number' ? x.linesAdded : 0,
    linesRemoved: typeof x.linesRemoved === 'number' ? x.linesRemoved : 0,
  };
  return { highlights, hash: v.hash };
}
export function saveMarks(project: string, name: string, m: Marks): void { write(marksKey(project, name), m); }
export function clearMarks(project: string, name: string): void { remove(marksKey(project, name)); }

/** The version of a diagram this browser last showed, to mark what changed while it wasn't open. Too big, or storage full: forgotten, never left stale (a stale one would mark changes that aren't new). */
export interface Seen { text: string; hash: string }
export function loadSeen(project: string, name: string): Seen | null {
  const v = read(seenKey(project, name));
  return v && typeof v.text === 'string' && typeof v.hash === 'string' ? { text: v.text, hash: v.hash } : null;
}
export function saveSeen(project: string, name: string, s: Seen): void {
  if (s.text.length > MAX_SEEN_CHARS || !write(seenKey(project, name), s)) remove(seenKey(project, name));
}

/** A diagram was renamed: what the browser keeps for it goes with it. */
export function moveDiagramState(project: string, from: string, to: string): void {
  for (const key of [pendingKey, marksKey, seenKey]) {
    try {
      const raw = localStorage.getItem(key(project, from));
      if (raw !== null) { localStorage.setItem(key(project, to), raw); localStorage.removeItem(key(project, from)); }
    } catch { /* ignore */ }
  }
}
/** A diagram was deleted: what the browser keeps for it goes too, so a new file of that name starts clean. */
export function forgetDiagramState(project: string, name: string): void {
  for (const key of [pendingKey, marksKey, seenKey]) remove(key(project, name));
}
