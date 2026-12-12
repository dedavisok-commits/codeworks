import type { Ctx } from '../../ctx.js';
import { maskSecrets } from '../../services/control/box.js';
import {
  KEEP_WEEKS, MIN_ITEMS, MIN_TREND_WEEKS, WEEKS_SHOWN, addWeeks, countRows, lastWeeks, testsRows, timeRows, trend, weekName, weekStart,
  type CountRow, type Sample, type SampleKind, type TestsRow, type TimeRow,
} from './calc.js';
import { gitSignals, type GitItem } from './git.js';
import { samplesIn, samplesOf } from './store.js';

/**
 * What the Work health section shows for a project: per week, four readings, each with the number of items behind it.
 * Trends only. The definitions are sent along so the window can say, in plain words, what each one counted (they are readings
 * and can be wrong); the items behind a week can be listed (`itemsOf`), so the owner can disagree.
 */

export type Measure = 'done' | 'wait' | 'tests' | 'restores' | 'not-yet' | 'reverts' | 'reedits';
export const MEASURES: readonly Measure[] = ['done', 'wait', 'tests', 'restores', 'not-yet', 'reverts', 'reedits'];
export const MAX_ITEMS = 200;

export interface WorkHealthReport {
  project: string;
  now: number;
  weeks: string[];
  minItems: number;
  minTrendWeeks: number;
  timeToDone: { unit: 'min'; rows: TimeRow[]; trend: 'up' | 'down' | 'flat' | null };
  waiting: { unit: 'min'; rows: TimeRow[]; trend: 'up' | 'down' | 'flat' | null };
  tests: { rows: TestsRow[]; trend: 'up' | 'down' | 'flat' | null };
  rework: { restores: CountRow[]; notYet: CountRow[]; reverts: CountRow[] | null; reedits: CountRow[] | null; gitCapped: boolean };
  /** What each reading counts, in plain words. */
  definitions: Record<'timeToDone' | 'waiting' | 'tests' | 'restores' | 'notYet' | 'reverts' | 'reedits', string>;
  notes: string[];
}

export const DEFINITIONS: WorkHealthReport['definitions'] = {
  timeToDone: "From your prompt to Claude finishing the turn, counting only the time Claude was working (the time it waited for your answer, and nights nobody worked, are left out). The middle half of the turns each week, with the median.",
  waiting: "From Claude finishing a turn to your next prompt: time waiting on you. It includes reading and thinking, but also lunch; gaps over a day are left out. It is not review wait in the pull request sense.",
  tests: "Of the turns that ran a test command, how many ended with the last one passing. Turns that ran no test command are counted apart. A passing test is not a measure of quality.",
  restores: "Times you put files back from a restore point. Undoing a restore is a restore too, so it counts as another.",
  notYet: "Prompts that start \"Not yet:\", which the Before and after comparison writes when something was not right yet.",
  reverts: "Commits in the project's git whose message starts \"Revert\". Only that word is read; nothing from the message is kept.",
  reedits: "Files changed again in a commit within a day of the commit that last changed them. A reading, not proof that something went wrong.",
};

const NOTES = [
  'Trends only: there are no targets, goals, scores or rankings here, and nothing is compared between projects or people.',
  `A number needs ${MIN_ITEMS} items in its week; a trend needs ${MIN_TREND_WEEKS} weeks that each have enough. Otherwise it says "not enough data".`,
];

export async function buildReport(ctx: Ctx, project: string, now = Date.now()): Promise<WorkHealthReport> {
  const weeks = lastWeeks(now, WEEKS_SHOWN);
  const samples = samplesOf(ctx, project, addWeeks(weekStart(now), -(WEEKS_SHOWN - 1)));
  const done = timeRows(samples, 'done', weeks);
  const wait = timeRows(samples, 'wait', weeks);
  const tests = testsRows(samples, weeks);
  const git = await gitSignals(project, now);
  const only = (k: SampleKind) => samples.filter((s) => s.kind === k);
  const notes = [...NOTES];
  if (!git) notes.push("This project's git history could not be read, so reverts and re-edits are not shown.");
  else if (git.capped) notes.push(`Only the newest ${git.commits} commits were read, so older weeks may show fewer reverts and re-edits than there were.`);
  return {
    project, now, weeks, minItems: MIN_ITEMS, minTrendWeeks: MIN_TREND_WEEKS,
    timeToDone: { unit: 'min', rows: done, trend: trend(done.map((r) => r.median)) },
    waiting: { unit: 'min', rows: wait, trend: trend(wait.map((r) => r.median)) },
    tests: { rows: tests, trend: trend(tests.map((r) => r.share)) },
    rework: {
      restores: countRows(only('restore'), weeks), notYet: countRows(only('not-yet'), weeks),
      reverts: git ? countRows(git.reverts, weeks) : null, reedits: git ? countRows(git.reedits, weeks) : null, gitCapped: !!git?.capped,
    },
    definitions: DEFINITIONS, notes,
  };
}

export interface CountedItem { at: number; text: string }

const when = (at: number) => new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const mins = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** The newest MAX_ITEMS of a week's items, kept oldest first, with how many there were in all (a busy week says it was cut). */
const newest = <T extends { at: number }>(list: T[]): { list: T[]; total: number } => ({ list: list.slice(-MAX_ITEMS), total: list.length });

/** The items behind one reading in one week (named by its Monday): the newest MAX_ITEMS, oldest first, and how many there were. */
export async function itemsOf(ctx: Ctx, project: string, measure: Measure, week: string, now = Date.now()): Promise<{ items: CountedItem[]; total: number } | null> {
  const from = (() => { const [y, m, d] = week.split('-').map(Number); return new Date(y, m - 1, d).getTime(); })();
  if (!lastWeeks(now, KEEP_WEEKS).includes(week) || weekName(from) !== week) return null;
  const to = new Date(new Date(from).getFullYear(), new Date(from).getMonth(), new Date(from).getDate() + 7).getTime();
  const fromSamples = (kinds: SampleKind[], text: (s: Sample) => string) => {
    const { list, total } = newest(samplesIn(ctx, project, kinds, from, to));
    return { items: list.map((s) => ({ at: s.at, text: text(s) })), total };
  };
  switch (measure) {
    case 'done': return fromSamples(['done'], (s) => `Turn finished ${when(s.at)}: ${mins(s.value)} of work`);
    case 'wait': return fromSamples(['wait'], (s) => `Next prompt ${when(s.at)}, ${mins(s.value)} after Claude stopped`);
    case 'tests': return fromSamples(['tests-pass', 'tests-fail', 'tests-none'], (s) => `Turn finished ${when(s.at)}: ${s.kind === 'tests-pass' ? 'tests passed' : s.kind === 'tests-fail' ? 'tests failed' : 'no tests run'}`);
    case 'restores': return fromSamples(['restore'], (s) => `Files put back ${when(s.at)}`);
    case 'not-yet': return fromSamples(['not-yet'], (s) => `A "Not yet:" prompt ${when(s.at)}`);
    case 'reverts':
    case 'reedits': {
      const git = await gitSignals(project, now);
      if (!git) return { items: [], total: 0 };
      const all: GitItem[] = measure === 'reverts' ? git.reverts : git.reedits;
      const { list, total } = newest(all.filter((i) => i.at >= from && i.at < to).sort((a, b) => a.at - b.at));
      return { items: list.map((i) => ({ at: i.at, text: maskSecrets(i.file ? `Commit ${i.sha} ${when(i.at)} changed ${i.file} again within a day of the commit before it` : `Commit ${i.sha} ${when(i.at)} is a revert`) })), total };
    }
  }
}
