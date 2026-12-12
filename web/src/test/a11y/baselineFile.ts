import fs from 'node:fs';
import path from 'node:path';
import axe from 'axe-core';
import { IS_CLEAN } from '../../profile';
import { compare, first, inStep, parse, serialize, shrink, type Baseline, type Found } from './ratchet';

/** Where the saved list lives: e2e/a11y/baseline.json in the repo root. The web tests run with web/ as the working folder. */
export const BASELINE_FILE = path.resolve(process.cwd(), '../e2e/a11y/baseline.json');

/** The repo's folder, for the check that reads main's copy of the list. */
export const REPO_ROOT = path.resolve(process.cwd(), '..');

export function readBaseline(file = BASELINE_FILE): Baseline | null {
  return fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8')) : null;
}

/** Written whole to a temporary file and renamed in, so a run that stops half way never leaves half a list. */
export function writeBaseline(b: Baseline, file = BASELINE_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, serialize(b));
  fs.renameSync(tmp, file);
}

export interface SettleOptions { file?: string; mode?: string; axeVersion?: string; clean?: boolean }

const UPDATE = 'cd web && A11Y_BASELINE=update NODE_ENV=test npx vitest run src/test/a11y';

/**
 * What a check run does with its findings: returns the lines to fail with (none when all is in step).
 * - Normally: compares with the saved list (ratchet.ts says what fails).
 * - `A11Y_BASELINE=update`: shrinks the list to what still shows; refuses to add anything.
 * - `A11Y_BASELINE=init`: takes the very first list, and only when there is no file.
 * - `A11Y_BASELINE=retake`: takes the list again from nothing, and only when the axe-core version is not the one the list was
 *   taken with (a newer axe has new rules).
 * The three that write refuse in the clean edition, which draws fewer windows than the list holds.
 * `expected`: every key the run must have drawn.
 */
export function settle(found: Found, expected: readonly string[], opts: SettleOptions = {}): string[] {
  const file = opts.file ?? BASELINE_FILE;
  const mode = opts.mode ?? process.env.A11Y_BASELINE ?? '';
  const version = opts.axeVersion ?? axe.version;
  const clean = opts.clean ?? IS_CLEAN;
  const base = readBaseline(file);

  if (mode) {
    if (!['update', 'init', 'retake'].includes(mode)) return [`A11Y_BASELINE=${mode} is not one of update, init, retake`];
    if (clean) return [`A11Y_BASELINE=${mode} writes the list, which the clean edition never does: it draws fewer windows than the list holds.`];
    if (mode === 'init') {
      if (base) return ['There is a baseline already (e2e/a11y/baseline.json): shrink it with A11Y_BASELINE=update. Starting again from nothing would let the list grow.'];
      writeBaseline(first(found, expected, version), file);
      return [];
    }
    if (!base) return ['There is no baseline yet. Take the first one with A11Y_BASELINE=init.'];
    if (mode === 'retake') {
      if (base.axe === version) return [`The baseline was taken with axe-core ${version}, the version in use: use A11Y_BASELINE=update. A re-take is only for a new axe-core version.`];
      writeBaseline(first(found, expected, version), file);
      return [];
    }
    if (base.axe !== version) return [`The baseline was taken with axe-core ${base.axe} and this is ${version}: re-take it with A11Y_BASELINE=retake.`];
    try { writeBaseline(shrink(base, found, expected), file); } catch (e) { return [(e as Error).message]; }
    return [];
  }

  if (!base) return ['There is no baseline (e2e/a11y/baseline.json). Take the first one with A11Y_BASELINE=init.'];
  if (base.axe !== version) return [`The baseline was taken with axe-core ${base.axe} and this is ${version}: re-take it (cd web && A11Y_BASELINE=retake NODE_ENV=test npx vitest run src/test/a11y).`];
  const d = compare(base, found, expected);
  if (inStep(d)) return [];
  const out: string[] = [];
  if (d.added.length) out.push(`New accessibility problems (${d.added.length}). Fix them in the code. The saved list only shrinks; it is never added to.`, ...d.added.map((a) => `  ${a.key}: ${a.problem}`));
  if (d.unchecked.length) out.push('These could not be drawn in the test (every window has to be):', ...d.unchecked.map((u) => `  ${u.key}: ${u.why}`));
  if (d.missing.length) out.push('These were not drawn in this run (a filtered run, or a test that stopped early):', ...d.missing.map((k) => `  ${k}`));
  if (d.fixed.length) out.push(`Problems that are fixed but still in the saved list (${d.fixed.length}); shrink it (${UPDATE}):`, ...d.fixed.map((a) => `  ${a.key}: ${a.problem}`));
  return out;
}

export type { Found };
