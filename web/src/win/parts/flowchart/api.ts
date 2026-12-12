import { api, ApiError } from '../../../lib/api';
import type { DiagramKind, Layout } from './model/types';

/**
 * The Flowchart window's client for the diagram routes. Every answer is
 * cleaned before it is used: the server is trusted for shape, but a malformed row is dropped rather than crashing the window.
 */

export interface DiagramSummary { name: string; path: string; kind: DiagramKind; mtime: number; size: number }
export interface DiagramTemplate { id: string; kind: DiagramKind; name: string; description: string; text: string }
export interface DiagramFile { name: string; path: string; text: string; hash: string; mtime: number; layout: Layout | null }
export interface DiagramDisk { text: string; hash: string; mtime: number }
export type WriteResult = { ok: true; hash: string; mtime: number } | { conflict: DiagramDisk };

/** The kinds in words a first-time user knows. */
export const KIND_LABEL: Record<DiagramKind, string> = {
  flowchart: 'Flowchart',
  screenflow: 'Screen flow',
  er: 'Database layout',
  sequence: 'Sequence diagram',
  state: 'State diagram',
  other: 'Other Mermaid diagram',
};

/** One plain line each: what the kind is for. */
export const KIND_HELP: Record<DiagramKind, string> = {
  flowchart: 'Boxes and arrows showing the steps of something, like how an order is handled.',
  screenflow: 'Each box is a screen of an app or site; each arrow is what the user does to get to the next one.',
  er: 'The tables in a database, their columns, and how the tables relate to each other.',
  sequence: 'Who talks to whom, in order, for example a browser, a server and a database during sign-in.',
  state: 'The conditions something can be in (like "waiting" or "paid") and what moves it from one to the next.',
  other: 'A kind of Mermaid diagram the editor does not draw on its own; you can still edit it as text.',
};

/** The same rule the server applies to a diagram's name (server/src/routes/diagrams.ts). */
export const DIAGRAM_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;
export const DIAGRAM_NAME_MAX = 61;

/** `base` if free, else `base 2`, `base 3` ... (compared without regard to case). */
export function freeName(existing: readonly string[], base: string): string {
  const taken = new Set(existing.map((n) => n.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const n = `${base} ${i}`;
    if (!taken.has(n.toLowerCase())) return n;
  }
}

/** The project-relative path a diagram is saved at. */
export const diagramPath = (name: string): string => `docs/diagrams/${name}.mmd`;

const KINDS: readonly DiagramKind[] = ['flowchart', 'screenflow', 'state', 'er', 'sequence', 'other'];
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const kindOf = (v: unknown): DiagramKind => (KINDS.includes(v as DiagramKind) ? (v as DiagramKind) : 'other');

function cleanLayout(v: unknown): Layout | null {
  const r = obj(v);
  if (r.version !== 1 || !r.nodes || typeof r.nodes !== 'object') return null;
  const nodes: Layout['nodes'] = {};
  for (const [id, p] of Object.entries(r.nodes as Record<string, unknown>)) {
    const q = obj(p);
    if (typeof q.x === 'number' && typeof q.y === 'number' && Number.isFinite(q.x) && Number.isFinite(q.y)) nodes[id] = { x: q.x, y: q.y };
  }
  return { version: 1, nodes };
}

const query = (project: string, name?: string) => `project=${encodeURIComponent(project)}${name !== undefined ? `&name=${encodeURIComponent(name)}` : ''}`;

/** The project's diagrams, newest first. */
export async function listDiagrams(project: string): Promise<DiagramSummary[]> {
  const r = obj(await api(`/api/diagrams?${query(project)}`));
  const out: DiagramSummary[] = [];
  for (const raw of Array.isArray(r.diagrams) ? r.diagrams : []) {
    const d = obj(raw);
    const name = str(d.name);
    if (!name) continue;
    out.push({ name, path: str(d.path) || diagramPath(name), kind: kindOf(d.kind), mtime: num(d.mtime), size: num(d.size) });
  }
  return out;
}

let templateCache: Promise<DiagramTemplate[]> | null = null;
/** The starter files. Asked once per page; a failed ask is forgotten so the next open tries again. */
export function fetchTemplates(): Promise<DiagramTemplate[]> {
  if (!templateCache) {
    templateCache = (async () => {
      const r = obj(await api('/api/diagrams/templates'));
      const out: DiagramTemplate[] = [];
      for (const raw of Array.isArray(r.templates) ? r.templates : []) {
        const t = obj(raw);
        if (!str(t.id) || !str(t.name)) continue;
        out.push({ id: str(t.id), kind: kindOf(t.kind), name: str(t.name), description: str(t.description), text: str(t.text) });
      }
      return out;
    })();
    templateCache.catch(() => { templateCache = null; });
  }
  return templateCache;
}
/** Forget the cached starters (tests). */
export function resetTemplateCache(): void { templateCache = null; }

/** One diagram's text, its hash (for the next save) and its saved positions. */
export async function readDiagram(project: string, name: string): Promise<DiagramFile> {
  const r = obj(await api(`/api/diagrams/read?${query(project, name)}`));
  return { name: str(r.name) || name, path: str(r.path) || diagramPath(name), text: str(r.text), hash: str(r.hash), mtime: num(r.mtime), layout: cleanLayout(r.layout) };
}

/**
 * Save text and/or positions. With `baseHash` and a different file on disk the server answers 409 and writes nothing.
 * api() throws an ApiError that carries only the message, not the 409's JSON body, so on a 409 this reads the diagram
 * again and returns what is on disk now as `{ conflict }`. (That is the freshest text anyway, and it needs no change to api().)
 */
export async function writeDiagram(args: { project: string; name: string; text?: string; baseHash?: string; layout?: Layout }): Promise<WriteResult> {
  try {
    const r = obj(await api('/api/diagrams/write', { method: 'PUT', body: args }));
    return { ok: true, hash: str(r.hash), mtime: num(r.mtime) };
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      const disk = await readDiagram(args.project, args.name);
      return { conflict: { text: disk.text, hash: disk.hash, mtime: disk.mtime } };
    }
    throw e;
  }
}

/** Make a diagram from a starter or from text. Throws ApiError with status 409 when the name is taken. */
export async function createDiagram(args: { project: string; name: string; template?: string; text?: string }): Promise<{ name: string; path: string; text: string; hash: string }> {
  const r = obj(await api('/api/diagrams/create', { method: 'POST', body: args }));
  const name = str(r.name) || args.name;
  return { name, path: str(r.path) || diagramPath(name), text: str(r.text), hash: str(r.hash) };
}

export async function renameDiagram(args: { project: string; name: string; to: string }): Promise<void> {
  await api('/api/diagrams/rename', { method: 'POST', body: args });
}

/** Moves the files to .codeworks/diagram-trash; returns where they are kept. */
export async function deleteDiagram(project: string, name: string): Promise<{ keptAt: string }> {
  const r = obj(await api(`/api/diagrams?${query(project, name)}`, { method: 'DELETE' }));
  return { keptAt: str(r.keptAt) };
}
