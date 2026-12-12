import crypto from 'node:crypto';
import type { Ctx } from '../../ctx.js';
import type { Ecosystem } from '../package-check/names.js';
import type { Step } from './semver.js';

/**
 * What the checks found, kept in CodeWorks' own database (kv), never in a project: a file a session can write could hand it
 * a row, and a row leads to a job typed in the owner's name. Each value is rebuilt field by field when read.
 */
export const KEY = 'dep-updates:state';
export const MAX_PROJECTS = 100;
/** An update that was lined up counts as under way this long, then it no longer stops the next one. */
export const APPLYING_MS = 6 * 3600_000;

export type RowState = 'new' | 'planned' | 'applying';
export interface Row {
  ecosystem: Ecosystem; name: string; current: string; latest: string; step: Step; dev: boolean; from: 'lock' | 'range';
  /** Advisory ids the registry knows for the newest version (OSV.dev; npm and PyPI only). */
  advisories: string[];
  state: RowState;
  /** When the plan job or the update job was lined up, and in which session. */
  at?: number; sessionId?: string;
}
export interface Unchecked { ecosystem: Ecosystem; name: string; why: string }
export interface ProjectState { watched: boolean; checkedAt: number | null; rows: Row[]; unchecked: Unchecked[]; notes: string[] }
export interface State { projects: Record<string, ProjectState> }

export const rowKey = (r: Pick<Row, 'ecosystem' | 'name'>): string => `${r.ecosystem}:${r.name}`;
/** What the person was shown for a row; a plan or an update must carry it back unchanged. */
export const tokenOf = (project: string, r: Pick<Row, 'ecosystem' | 'name' | 'current' | 'latest' | 'step'>): string =>
  crypto.createHash('sha256').update(JSON.stringify([project, r.ecosystem, r.name, r.current, r.latest, r.step])).digest('hex');

const str = (x: unknown, max: number): string | null => (typeof x === 'string' && x.length <= max ? x : null);
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const ECO: readonly string[] = ['npm', 'pypi', 'packagist'];

function rowOf(x: unknown): Row | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const name = str(r.name, 214), current = str(r.current, 40), latest = str(r.latest, 40);
  if (!name || !current || !latest || !ECO.includes(r.ecosystem as string) || !['patch', 'minor', 'major'].includes(r.step as string)) return null;
  const at = num(r.at), sessionId = str(r.sessionId, 64);
  return {
    ecosystem: r.ecosystem as Ecosystem, name, current, latest, step: r.step as Step, dev: r.dev === true, from: r.from === 'range' ? 'range' : 'lock',
    advisories: (Array.isArray(r.advisories) ? r.advisories : []).filter((a): a is string => typeof a === 'string' && a.length <= 60).slice(0, 10),
    state: r.state === 'planned' || r.state === 'applying' ? r.state : 'new',
    ...(at !== null ? { at } : {}), ...(sessionId ? { sessionId } : {}),
  };
}
function projectOf(x: unknown): ProjectState | null {
  if (!x || typeof x !== 'object') return null;
  const p = x as Record<string, unknown>;
  return {
    watched: p.watched === true, checkedAt: num(p.checkedAt),
    rows: (Array.isArray(p.rows) ? p.rows : []).map(rowOf).filter((r): r is Row => !!r).slice(0, 200),
    unchecked: (Array.isArray(p.unchecked) ? p.unchecked : []).flatMap((u) => {
      const o = (u && typeof u === 'object' ? u : {}) as Record<string, unknown>;
      const name = str(o.name, 214), why = str(o.why, 300);
      return name && why && ECO.includes(o.ecosystem as string) ? [{ ecosystem: o.ecosystem as Ecosystem, name, why }] : [];
    }).slice(0, 60),
    notes: (Array.isArray(p.notes) ? p.notes : []).filter((n): n is string => typeof n === 'string' && n.length <= 300).slice(0, 10),
  };
}

export function loadState(ctx: Ctx): State {
  const raw = ctx.kv.get<unknown>(KEY, null);
  const src = (raw && typeof raw === 'object' ? (raw as Record<string, unknown>).projects : null) as Record<string, unknown> | null;
  const projects: Record<string, ProjectState> = {};
  if (src && typeof src === 'object') for (const [k, v] of Object.entries(src).slice(0, MAX_PROJECTS)) { const p = projectOf(v); if (p) projects[k] = p; }
  return { projects };
}
export function saveState(ctx: Ctx, s: State): void { ctx.kv.set(KEY, s); }

/** Change one project's part and save; the list is read again first, so a change made meanwhile is kept. */
export function updateProject(ctx: Ctx, project: string, fn: (p: ProjectState) => void): ProjectState {
  const s = loadState(ctx);
  const p = s.projects[project] ?? { watched: false, checkedAt: null, rows: [], unchecked: [], notes: [] };
  fn(p);
  s.projects[project] = p;
  const keys = Object.keys(s.projects);
  // Past the cap: unwatched projects go first, the least recently checked of them first; a watched one only when nothing else is left.
  if (keys.length > MAX_PROJECTS) {
    const order = keys.filter((k) => k !== project).sort((a, b) => Number(s.projects[a].watched) - Number(s.projects[b].watched) || (s.projects[a].checkedAt ?? 0) - (s.projects[b].checkedAt ?? 0));
    for (const k of order.slice(0, keys.length - MAX_PROJECTS)) delete s.projects[k];
  }
  saveState(ctx, s);
  return p;
}
/**
 * Delete project (Data and retention) counts here: a check that started before it writes nothing back when it ends, so the
 * erased package list is not brought back and the project is not watched again. Kept in memory, like the running checks.
 */
const erasures = new Map<string, number>();
let erasedCount = 0;
export const erasedMark = (project: string): number => erasures.get(project) ?? 0;
export function eraseProjectState(ctx: Ctx, project: string): void {
  erasures.set(project, ++erasedCount);
  const s = loadState(ctx);
  delete s.projects[project];
  saveState(ctx, s);
}
export const projectState = (ctx: Ctx, project: string): ProjectState => loadState(ctx).projects[project] ?? { watched: false, checkedAt: null, rows: [], unchecked: [], notes: [] };
