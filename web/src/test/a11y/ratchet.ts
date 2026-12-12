import type { Problem } from './scan';

/**
 * The baseline as a ratchet: today's problems saved in a list that can only shrink. The file is
 * e2e/a11y/baseline.json and holds only problems: one entry per thing that has any (`window:<kind>`, `window:<kind>:data`,
 * `feature:<id>:<slot>:<label>`), so a thing with none has no entry and a thing that gets fixed loses its entry.
 *
 * A normal run fails on: a problem that is not in the list (a new thing starts with an empty list, so every problem it has is
 * new), a thing that could not be drawn, a thing that should have been drawn and wasn't, and a problem in the list that is
 * fixed (so a fix and a new problem never cancel each other out) until the list is shrunk. It passes, and a later lane edits
 * nothing, for a new thing with no problems and for a listed thing that is not there any more (a removed window).
 */
export interface Baseline {
  version: 2;
  /** The axe-core version the list was taken with: a newer axe has new rules, so a different version needs a re-take. */
  axe: string;
  entries: Record<string, Problem[]>;
}

/** What one thing drew and what axe found in it. `checked: false`: it could not be drawn (`why` says why). */
export interface Run { checked: boolean; why?: string; problems: Problem[] }
export type Found = Record<string, Run>;

export interface Diff {
  /** Problems that are not in the baseline: these fail. */
  added: Array<{ key: string; problem: Problem }>;
  /** Things that could not be drawn: these fail (a check must not quietly stop). */
  unchecked: Array<{ key: string; why: string }>;
  /** Keys that should have been drawn and weren't (a filtered run, a test that stopped early): these fail. */
  missing: string[];
  /** Problems in the baseline that no longer show: the list must shrink (`A11Y_BASELINE=update`). */
  fixed: Array<{ key: string; problem: Problem }>;
  /** Keys in the baseline that aren't drawn and aren't expected (a window taken out): harmless, dropped by an update. */
  gone: string[];
}

const UNRESOLVED = /\| \(unresolved\)( #\d+)?$/;

/** `expected`: every key this run must have drawn (the windows of this edition, in both states). */
export function compare(base: Baseline, found: Found, expected: readonly string[] = []): Diff {
  const d: Diff = { added: [], unchecked: [], missing: [], fixed: [], gone: [] };
  for (const key of Object.keys(found).sort()) {
    const now = found[key];
    if (!now.checked) { d.unchecked.push({ key, why: now.why ?? 'could not be drawn' }); continue; }
    const had = new Set(base.entries[key] ?? []);
    const has = new Set(now.problems);
    // A line for an element that could not be found again is never the list's to hold: it always fails.
    for (const p of now.problems) if (!had.has(p) || UNRESOLVED.test(p)) d.added.push({ key, problem: p });
    for (const p of had) if (!has.has(p)) d.fixed.push({ key, problem: p });
  }
  for (const key of [...expected].sort()) if (!(key in found)) d.missing.push(key);
  const want = new Set(expected);
  for (const key of Object.keys(base.entries).sort()) if (!(key in found) && !want.has(key)) d.gone.push(key);
  return d;
}

/** True when nothing fails except possibly a list that is out of date: no new problem, nothing undrawn. */
export const passes = (d: Diff): boolean => d.added.length === 0 && d.unchecked.length === 0 && d.missing.length === 0;

/** True when a normal run passes: `passes`, and no problem is fixed but still in the list. */
export const inStep = (d: Diff): boolean => passes(d) && d.fixed.length === 0;

const describe = (d: Diff): string => [
  ...d.added.map((a) => `  new problem in ${a.key}: ${a.problem}`),
  ...d.unchecked.map((u) => `  ${u.key} could not be drawn: ${u.why}`),
  ...d.missing.map((k) => `  ${k} was not drawn`),
].join('\n');

/** The entries for what was found: only things with problems. */
const problemsOf = (found: Found): Record<string, Problem[]> => Object.fromEntries(
  Object.keys(found).sort().filter((k) => found[k].problems.length).map((k) => [k, [...found[k].problems].sort()]));

/**
 * The baseline after `A11Y_BASELINE=update`: the old list, shrunk to what still shows. Throws when anything would be added,
 * could not be drawn or wasn't drawn: the list only shrinks, so a new problem is fixed in the code, never recorded.
 */
export function shrink(base: Baseline, found: Found, expected: readonly string[] = []): Baseline {
  const d = compare(base, found, expected);
  if (!passes(d)) throw new Error(`The baseline can only shrink; fix these first:\n${describe(d)}`);
  const entries: Record<string, Problem[]> = {};
  for (const key of Object.keys(base.entries).sort()) {
    const now = found[key];
    if (now?.problems.length) entries[key] = [...now.problems].sort();
  }
  return { version: 2, axe: base.axe, entries };
}

/** The very first baseline, from nothing (the caller has checked there is no file): every problem found is recorded. */
export function first(found: Found, expected: readonly string[], axe: string): Baseline {
  const d = compare({ version: 2, axe, entries: {} }, found, expected);
  if (d.unchecked.length || d.missing.length) throw new Error(`Everything has to be drawn to take a baseline:\n${describe({ ...d, added: [] })}`);
  return { version: 2, axe, entries: problemsOf(found) };
}

/**
 * The problem lines a branch's baseline has that main's doesn't: a branch may only shrink the list. With another axe version
 * (a re-take) nothing is compared, since a newer axe has new rules.
 */
export function grew(main: Baseline, branch: Baseline): Array<{ key: string; problem: Problem }> {
  if (main.axe !== branch.axe) return [];
  const out: Array<{ key: string; problem: Problem }> = [];
  for (const key of Object.keys(branch.entries).sort()) {
    const had = new Set(main.entries[key] ?? []);
    for (const p of branch.entries[key]) if (!had.has(p)) out.push({ key, problem: p });
  }
  return out;
}

/** The text that is saved: sorted, one problem per line, so a change shows plainly in a diff. */
export function serialize(b: Baseline): string {
  const lines = Object.keys(b.entries).sort().map((k) => `    ${JSON.stringify(k)}: [\n${b.entries[k].map((p) => `      ${JSON.stringify(p)}`).join(',\n')}\n    ]`);
  return `{\n  "version": 2,\n  "axe": ${JSON.stringify(b.axe)},\n  "entries": {${lines.length ? `\n${lines.join(',\n')}\n  ` : ''}}\n}\n`;
}

export function parse(text: string): Baseline {
  const j = JSON.parse(text) as Baseline;
  const ok = j?.version === 2 && typeof j.axe === 'string' && typeof j.entries === 'object' && j.entries !== null
    && Object.values(j.entries).every((v) => Array.isArray(v) && v.every((p) => typeof p === 'string'));
  if (!ok) throw new Error('e2e/a11y/baseline.json is not an accessibility baseline (version 2: axe, entries of problem lines)');
  return j;
}
