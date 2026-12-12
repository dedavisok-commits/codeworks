/**
 * What Park the fleet keeps, in CodeWorks' own database (kv `park:state`), never in a project folder: a deploy or a reboot is the
 * very thing it prepares for, so the list must survive a CodeWorks restart.
 */
export const KEY = 'park:state';

export type RowState = 'waiting' | 'parked' | 'skipped' | 'gone' | 'failed' | 'returning' | 'back';
export interface ParkRow {
  id: string;
  label: string;
  project: string;
  folder: string;
  /** The Up next job that asks for the safe stop. */
  jobId: string;
  /** The handoff file it was asked to write (absolute path), and its name. */
  file: string;
  /** The branch it was asked to commit on, or null: no commit was asked for. */
  commitBranch: string | null;
  state: RowState;
  addedAt: number;
  parkedAt?: number;
  why?: string;
  /** When parked: the handoff file as found (size, time), or null when none was found. */
  found?: { bytes: number; at: number } | null;
}
export interface ParkState { v: 1; at: number; rows: Record<string, ParkRow> }

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const STATES = new Set<RowState>(['waiting', 'parked', 'skipped', 'gone', 'failed', 'returning', 'back']);

/** The saved value read defensively: anything wrong is left out, never thrown. */
export function parse(x: unknown): ParkState | null {
  if (!isObj(x) || !isObj(x.rows)) return null;
  const rows: Record<string, ParkRow> = {};
  for (const [id, r] of Object.entries(x.rows)) {
    if (!isObj(r) || typeof r.jobId !== 'string' || typeof r.file !== 'string' || typeof r.state !== 'string' || !STATES.has(r.state as RowState)) continue;
    rows[id] = {
      id, label: String(r.label ?? id.slice(0, 8)).slice(0, 80), project: String(r.project ?? ''), folder: String(r.folder ?? ''), jobId: r.jobId.slice(0, 20), file: r.file,
      commitBranch: typeof r.commitBranch === 'string' ? r.commitBranch : null, state: r.state as RowState, addedAt: Number(r.addedAt) || 0,
      ...(typeof r.parkedAt === 'number' ? { parkedAt: r.parkedAt } : {}), ...(typeof r.why === 'string' ? { why: r.why.slice(0, 300) } : {}),
      ...(isObj(r.found) ? { found: { bytes: Number(r.found.bytes) || 0, at: Number(r.found.at) || 0 } } : r.found === null ? { found: null } : {}),
    };
  }
  return { v: 1, at: Number(x.at) || 0, rows };
}
