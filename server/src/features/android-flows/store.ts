import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import type { RunResult } from './runner.js';
import { FLOW_NAME_RE } from './format.js';

/**
 * The last result of each flow and its screenshots, in CodeWorks' own state folder (never in the project): one folder per
 * project (a hash of its real path), `<flow>.json` for the result and `<flow>.shots/<name>.png`. Only the last run of a
 * flow is kept; a new run's screenshots replace the ones before only when its result is saved (a run that never finishes
 * leaves the previous result and its pictures as they were).
 */

export const root = () => path.join(STATE_DIR, 'android-flows');
export const projectKey = (project: string) => crypto.createHash('sha256').update(project).digest('hex').slice(0, 16);
const dirOf = (project: string) => path.join(root(), projectKey(project));
export const SHOT_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export interface Saved extends RunResult { running?: false }

export function readResult(project: string, flow: string): RunResult | null {
  if (!FLOW_NAME_RE.test(flow)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dirOf(project), `${flow}.json`), 'utf8')) as RunResult;
    return j && typeof j === 'object' && Array.isArray(j.steps) ? j : null;
  } catch { return null; }
}

/** One run's screenshots: written to a folder of their own and moved over the flow's pictures only with its result. */
export interface ShotRun { save: (name: string, png: Buffer) => void; dir: string }

export function startShots(project: string, flow: string): ShotRun {
  const base = dirOf(project);
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  // A folder an earlier CodeWorks left behind (it stopped mid-run): never moved into place, so it goes. So does a result
  // file it stopped before renaming (`.<flow>.<pid>.tmp`): results are saved in one synchronous step, so none is in use.
  const mine = `.${flow}.shots.${process.pid}.`;
  for (const f of fs.readdirSync(base)) {
    const stale = (f.startsWith(`.${flow}.shots.`) && f.endsWith('.tmp') && !f.startsWith(mine)) || (f.startsWith(`.${flow}.`) && /^\d+\.tmp$/.test(f.slice(flow.length + 2)));
    if (stale) fs.rmSync(path.join(base, f), { recursive: true, force: true });
  }
  const dir = path.join(base, `${mine}${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.mkdirSync(dir, { mode: 0o700 });
  return { dir, save: (name, png) => { if (SHOT_RE.test(name)) fs.writeFileSync(path.join(dir, `${name}.png`), png, { mode: 0o600 }); } };
}

/** A run that ends without a result: its pictures go, and the previous result keeps its own. */
export function dropShots(run: ShotRun): void { fs.rmSync(run.dir, { recursive: true, force: true }); }

/**
 * Saves a run's result; with `shots`, its pictures replace the previous run's at the same moment. A run whose pictures
 * folder is gone (Delete project erased the project's records mid-run) saves nothing and answers false: the folder is
 * not made again.
 */
export function writeResult(project: string, flow: string, r: RunResult, shots?: ShotRun): boolean {
  const dir = dirOf(project);
  if (shots && !fs.existsSync(shots.dir)) return false;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${flow}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(r), { mode: 0o600 });
    if (shots) {
      const final = path.join(dir, `${flow}.shots`);
      fs.rmSync(final, { recursive: true, force: true });
      fs.renameSync(shots.dir, final);
    }
    fs.renameSync(tmp, path.join(dir, `${flow}.json`));
    return true;
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; } // a result that cannot be saved leaves no half-written file
}

export function readShot(project: string, flow: string, name: string): Buffer | null {
  if (!FLOW_NAME_RE.test(flow) || !SHOT_RE.test(name)) return null;
  try { return fs.readFileSync(path.join(dirOf(project), `${flow}.shots`, `${name}.png`)); } catch { return null; }
}

export function eraseProject(project: string): void { fs.rmSync(dirOf(project), { recursive: true, force: true }); }

export function exportProject(project: string): Array<{ path: string; data: string | Uint8Array }> {
  const dir = dirOf(project);
  let names: string[];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && FLOW_NAME_RE.test(f.slice(0, -5))); } catch { return []; }
  const out: Array<{ path: string; data: string | Uint8Array }> = [];
  for (const f of names) {
    out.push({ path: `results/${f}`, data: fs.readFileSync(path.join(dir, f), 'utf8') });
    // Its screenshots too (the `failure` picture is the evidence of a failed run).
    const shots = path.join(dir, `${f.slice(0, -5)}.shots`);
    let pics: string[] = [];
    try { pics = fs.readdirSync(shots).filter((p) => p.endsWith('.png') && SHOT_RE.test(p.slice(0, -4))).sort(); } catch { /* no screenshots */ }
    for (const p of pics) {
      try { out.push({ path: `results/${f.slice(0, -5)}.shots/${p}`, data: fs.readFileSync(path.join(shots, p)) }); } catch { /* gone since listed */ }
    }
  }
  return out;
}
