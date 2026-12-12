import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Ctx } from '../../ctx.js';
import { STATE_DIR } from '../../config.js';
import type { RunResult } from './runner.js';

/**
 * Where Replay's results live: CodeWorks' own store (kv), never the project, so a session can't edit its own pass. Per project and
 * flow, the last run (without its picture) and, for a failure, the picture as one file in CodeWorks' state folder (mode 600),
 * replaced by the next run and removed by a pass.
 */

const KEY = 'flows:results';
/** `sha`: the flow file the run replayed, so a run of a file since replaced is never shown under the new one. */
export type Summary = Omit<RunResult, 'screenshot'> & { shot: boolean; sha?: string };
type All = Record<string, Record<string, Summary>>;

const dir = () => path.join(STATE_DIR, 'flows');
const shotFile = (project: string, name: string) => path.join(dir(), `${createHash('sha256').update(`${project}\0${name}`).digest('hex').slice(0, 32)}.png`);
const readAll = (ctx: Ctx): All => ctx.kv.get<All>(KEY, {});
const unlinkShot = (project: string, name: string) => { try { fs.unlinkSync(shotFile(project, name)); } catch { /* none */ } };

export function saveResult(ctx: Ctx, project: string, r: RunResult, sha?: string): Summary {
  const { screenshot, ...rest } = r;
  const file = shotFile(project, r.name);
  let shot = false;
  if (screenshot) {
    try { fs.mkdirSync(dir(), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, Buffer.from(screenshot, 'base64'), { mode: 0o600 }); shot = true; } catch { shot = false; }
  } else { try { fs.unlinkSync(file); } catch { /* none */ } }
  const sum: Summary = { ...rest, checks: rest.checks.slice(0, 20).map((c) => c.slice(0, 200)), warnings: rest.warnings.slice(0, 10).map((w) => w.slice(0, 300)), finalUrl: rest.finalUrl.slice(0, 300), ...(rest.failed ? { failed: { index: rest.failed.index, step: rest.failed.step.slice(0, 200), message: rest.failed.message.slice(0, 400) } } : {}), shot, ...(sha ? { sha } : {}) };
  const all = readAll(ctx);
  (all[project] ??= {})[r.name] = sum;
  // Keep the store small: 200 projects, 100 flows each. A dropped result takes its picture with it.
  const keys = Object.keys(all);
  if (keys.length > 200) { for (const n of Object.keys(all[keys[0]])) unlinkShot(keys[0], n); delete all[keys[0]]; }
  const names = Object.keys(all[project]);
  if (names.length > 100) { unlinkShot(project, names[0]); delete all[project][names[0]]; }
  ctx.kv.set(KEY, all);
  return sum;
}
export const resultsOf = (ctx: Ctx, project: string): Record<string, Summary> => readAll(ctx)[project] ?? {};
export function shotOf(project: string, name: string): Buffer | null { try { return fs.readFileSync(shotFile(project, name)); } catch { return null; } }
export function eraseProject(ctx: Ctx, project: string): void {
  const all = readAll(ctx);
  for (const n of Object.keys(all[project] ?? {})) unlinkShot(project, n);
  if (all[project]) { delete all[project]; ctx.kv.set(KEY, all); }
}
/** Drops one flow's last result and its picture: a replaced flow file is a new flow that has not been replayed. */
export function forgetResult(ctx: Ctx, project: string, name: string): void {
  unlinkShot(project, name);
  const all = readAll(ctx);
  if (all[project]?.[name]) { delete all[project][name]; ctx.kv.set(KEY, all); }
}
