import { create } from 'zustand';

/**
 * "Open this diagram" requests: how another window (the Plan window, a Pick, a link in a message) opens a diagram in the
 * worksheet's Flowchart window. A diagram is named by its project-relative path `docs/diagrams/<name>.mmd`:
 *
 *   useDiagramRequest.getState().open({ project: '/abs/project', path: 'docs/diagrams/login.mmd' });
 *
 * The Flowchart window picks the request up once (it calls `done(seq)` when it has), like boardRequests.ts.
 */
export interface DiagramRequest { project: string; path: string; seq: number }
export const useDiagramRequest = create<{ req: DiagramRequest | null; handled: number; open(r: Omit<DiagramRequest, 'seq'>): void; done(seq: number): void }>((set, get) => ({
  req: null,
  handled: 0,
  open: (r) => set({ req: { ...r, seq: Date.now() } }),
  done: (seq) => { if (seq > get().handled) set({ handled: seq }); },
}));

/** `docs/diagrams/login.mmd` -> `login`; null for any other path (a nested folder, another extension). */
export function nameOfDiagramPath(path: string): string | null {
  const m = /^(?:\.\/)?docs\/diagrams\/([^/\\]+)\.mmd$/.exec(path.trim());
  return m ? m[1] : null;
}
