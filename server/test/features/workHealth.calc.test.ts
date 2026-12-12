import { describe, it, expect } from 'vitest';
import {
  KEEP_WEEKS, addWeeks, MAX_WAIT_MS, MIN_ITEMS, countRows, lastWeeks, percentile, spread, testsRows, timeRows, trend, weekName, weekStart, type Sample,
} from '../../src/features/work-health/calc.js';
import { parseLog } from '../../src/features/work-health/git.js';

// Work health: weeks, the middle half, and the rules for "not enough data".
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const s = (kind: Sample['kind'], when: number, value = 1, ref = String(Math.random())): Sample => ({ kind, at: when, value, ref });

describe('weeks', () => {
  it('start on Monday 00:00 in this server\'s time, and are named by that date', () => {
    expect(weekName(weekStart(at(2026, 10, 28)))).toBe('2026-10-26'); // a Wednesday
    expect(weekName(weekStart(at(2026, 10, 26, 0)))).toBe('2026-10-26'); // Monday morning
    expect(weekName(weekStart(at(2026, 11, 1, 23)))).toBe('2026-10-26'); // Sunday night is the same week
    expect(weekName(weekStart(at(2026, 11, 2, 0)))).toBe('2026-11-02');
  });
  it('lastWeeks lists n weeks up to this one, oldest first', () => {
    const w = lastWeeks(at(2026, 11, 2), 4);
    expect(w).toEqual(['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02']);
  });
});

describe('weeks across a clock change', () => {
  it('are counted by calendar date: every week starts on a Monday at 00:00 whatever the clocks did in between', () => {
    const names = lastWeeks(at(2026, 11, 20), KEEP_WEEKS);
    expect(names).toHaveLength(KEEP_WEEKS);
    for (const n of names) { const [y, m, d] = n.split('-').map(Number); const dt = new Date(y, m - 1, d); expect(dt.getDay()).toBe(1); expect(dt.getHours()).toBe(0); }
    expect(new Set(names).size).toBe(KEEP_WEEKS);
    // two ways round: n weeks before a Monday, and n weeks after that, are the same Monday
    const mon = weekStart(at(2026, 11, 20));
    expect(addWeeks(addWeeks(mon, -KEEP_WEEKS), KEEP_WEEKS)).toBe(mon);
    expect(new Date(addWeeks(mon, -(KEEP_WEEKS - 1))).getHours()).toBe(0);
  });
});

describe('the middle half, never an average', () => {
  it('percentiles step between neighbours', () => {
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(percentile([10, 20], 0.5)).toBe(15);
    expect(percentile([7], 0.9)).toBe(7);
  });
  it('shows nothing under MIN_ITEMS items', () => {
    expect(MIN_ITEMS).toBe(5);
    expect(spread([1, 2, 3, 4])).toBeNull();
    expect(spread([1, 2, 3, 4, 100])).toEqual({ n: 5, median: 3, low: 2, high: 4 }); // the 100 does not drag it
  });
});

describe('rows by week', () => {
  const weeks = lastWeeks(at(2026, 11, 2), 3);
  it('time rows: a week with enough items has median and middle half, others say how many there were and no number', () => {
    const base = at(2026, 10, 28);
    const samples = [10, 20, 30, 40, 50].map((m) => s('done', base, m * 60_000)).concat([s('done', at(2026, 10, 21), 5 * 60_000), s('wait', base, 999)]);
    const rows = timeRows(samples, 'done', weeks);
    expect(rows[1]).toEqual({ week: '2026-10-26', n: 5, median: 30, low: 20, high: 40 });
    expect(rows[0]).toEqual({ week: '2026-10-19', n: 1, median: null, low: null, high: null });
    expect(rows[2].n).toBe(0);
  });
  it('tests: of the turns that ran tests; turns with none are counted apart; under MIN_ITEMS no share', () => {
    const d = at(2026, 10, 28);
    const few = [s('tests-pass', d), s('tests-pass', d), s('tests-fail', d), s('tests-none', d), s('tests-none', d)];
    expect(testsRows(few, weeks)[1]).toEqual({ week: '2026-10-26', withTests: 3, passed: 2, noTests: 2, share: null });
    const enough = [...few, s('tests-pass', d), s('tests-fail', d)];
    expect(testsRows(enough, weeks)[1]).toMatchObject({ withTests: 5, passed: 3, share: 0.6 });
  });
  it('counts per week', () => {
    expect(countRows([{ at: at(2026, 10, 28) }, { at: at(2026, 10, 29) }, { at: at(2026, 10, 14) }], weeks).map((r) => r.n)).toEqual([0, 2, 0]);
  });
});

describe('a trend is said only with enough weeks, and in plain words (no good or bad)', () => {
  it('needs three weeks with a value, the latest in the last two weeks shown', () => {
    expect(trend([null, null, 10, 12])).toBeNull();
    expect(trend([10, 11, 12, null, null])).toBeNull(); // the latest figure is old
    expect(trend([10, null, 11, 12])).toBe('flat');
  });
  it('compares the latest week with the median of the earlier ones, with a 20 % band', () => {
    expect(trend([10, 10, 10, 14])).toBe('up');
    expect(trend([10, 10, 10, 7])).toBe('down');
    expect(trend([10, 10, 10, 11])).toBe('flat');
    expect(trend([0, 0, 0, 0])).toBe('flat');
    expect(trend([0, 0, 0, 3])).toBe('up');
  });
  it('a long wait is not a wait at all after a day', () => { expect(MAX_WAIT_MS).toBe(86_400_000); });
});

describe('the git readings', () => {
  const log = (rows: Array<[string, number, string, string[]]>) => rows.map(([sha, ct, subj, files]) => `\x1e${sha}\x1f${ct}\x1f${subj}\n${files.join('\n')}\n`).join('');
  const H = (n: number) => String(n).padStart(40, 'a');
  it('finds a commit whose message starts "Revert", and a file changed again within a day of the commit that last changed it', () => {
    const t = 1_800_000_000;
    const parsed = parseLog(log([
      [H(4), t + 100_000, 'Revert "Add login"', ['login.ts']], // newest first, as git prints
      [H(3), t + 40_000, 'tweak', ['a.ts']],
      [H(2), t + 10_000, 'more', ['a.ts', 'b.ts']],
      [H(1), t, 'first', ['a.ts']],
    ]));
    expect(parsed.reverts).toEqual([{ at: (t + 100_000) * 1000, sha: 'aaaaaaa' }]);
    // a.ts: commit 2 is 10 000 s after commit 1 (re-edit), commit 3 is 30 000 s after commit 2 (re-edit); login.ts once: not
    expect(parsed.reedits.map((r) => `${r.sha}:${r.file}`)).toEqual(['aaaaaaa:a.ts', 'aaaaaaa:a.ts']);
    expect(parsed.commits).toBe(4);
  });
  it('a file left alone for over a day is not re-edited; a message that only mentions revert is not a revert', () => {
    const t = 1_800_000_000;
    const parsed = parseLog(log([[H(2), t + 90_000, 'Do not revert this', ['a.ts']], [H(1), t, 'first', ['a.ts']]]));
    expect(parsed.reedits).toEqual([]);
    expect(parsed.reverts).toEqual([]);
  });
  it('ignores a block that is not a commit', () => {
    expect(parseLog('\x1eXYZ\x1f1\x1fsubject\n\x1e\n').commits).toBe(0);
  });
});
