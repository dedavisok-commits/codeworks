import type { Ctx } from '../../ctx.js';
import { errorInbox } from '../../services/errorInbox.js';
import type { FeatureStore } from '../types.js';

/** What is kept (in CodeWorks' key-value table; no files in any project): the projects the person turned the strip on for, and the Error inbox rows it made. */
const PROJECTS = 'pull-requests:projects';
const CI_ROWS = 'pull-requests:ci';
export const MAX_PROJECTS = 50;
export const MAX_ROWS = 300;

export interface CiRow { id: number; link: string }

export const enabledProjects = (ctx: Ctx): string[] => {
  const v = ctx.kv.get<unknown>(PROJECTS, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_PROJECTS) : [];
};
export function setEnabled(ctx: Ctx, project: string, on: boolean): string[] {
  const list = enabledProjects(ctx).filter((p) => p !== project);
  if (on) list.push(project);
  if (list.length > MAX_PROJECTS) throw Object.assign(new Error(`The strip can watch at most ${MAX_PROJECTS} projects.`), { statusCode: 409 });
  ctx.kv.set(PROJECTS, list);
  return list;
}

export const ciRows = (ctx: Ctx): Record<string, CiRow> => {
  const v = ctx.kv.get<unknown>(CI_ROWS, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, CiRow>) : {};
};
export const saveCiRows = (ctx: Ctx, rows: Record<string, CiRow>): void => {
  const keys = Object.keys(rows);
  if (keys.length > MAX_ROWS) for (const k of keys.slice(0, keys.length - MAX_ROWS)) delete rows[k];
  ctx.kv.set(CI_ROWS, rows);
};
/** A row belongs to a project, a pull request and a check: another pull request on the same project never settles it. */
export const rowKey = (project: string, pr: number, check: string): string => `${project}\n${pr}\n${check}`;
export const prPrefix = (project: string, pr: number): string => `${project}\n${pr}\n`;

/** The feature's declared stores. */
export const stores: FeatureStore[] = [{
  name: 'Pull request strip: which projects it watches, and which Error inbox rows it made',
  where: 'kv',
  perProject: true,
  eraseProject: (ctx, project) => {
    setEnabled(ctx, project, false);
    const rows = ciRows(ctx);
    // Its Error inbox rows are marked fixed first, as turning the strip off does: when another project has the same folder name
    // the erase keeps the inbox rows, and nothing would settle them once their ids are gone.
    const inbox = errorInbox(ctx);
    for (const [k, row] of Object.entries(rows)) if (k.startsWith(`${project}\n`)) { inbox.setStatus(row.id, 'fixed'); delete rows[k]; }
    saveCiRows(ctx, rows);
  },
  exportProject: (ctx, project) => (enabledProjects(ctx).includes(project) ? [{ path: 'pull-requests.json', data: JSON.stringify({ watched: true }, null, 2) }] : []),
}];
