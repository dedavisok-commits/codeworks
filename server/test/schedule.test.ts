import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { nextRun, nextRuns, parseSchedule } from '../src/lib/schedule.js';

// Local times are the server's; the tests pin the zone so the clock changes below are the real ones of a US zone (Los Angeles: 2026-03-08 and 2026-11-01, at 2:00).
let oldTz: string | undefined;
beforeAll(() => { oldTz = process.env.TZ; process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { if (oldTz === undefined) delete process.env.TZ; else process.env.TZ = oldTz; });

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const next = (text: string, after: Date) => nextRun(parseSchedule(text), after);
const hm = (d: Date | null) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : null);

describe('parseSchedule', () => {
  it('reads cron lines and gives their pieces', () => {
    const s = parseSchedule('*/15 9-17 * jan-mar mon,fri');
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(s.minute.values).toEqual([0, 15, 30, 45]);
    expect(s.hour.values).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(s.month.values).toEqual([1, 2, 3]);
    expect(s.dayOfWeek.values).toEqual([1, 5]);
    expect(s.dayOfMonth.any).toBe(true);
    expect(s.dayOfWeek.any).toBe(false);
  });
  it('takes only whole or three-letter day and month names', () => {
    const w = (t: string) => { const s = parseSchedule(t); return s.ok ? s.dayOfWeek.values : 'BAD'; };
    expect(w('0 0 * * Mon')).toEqual([1]);
    expect(w('0 0 * * monday')).toEqual([1]);
    expect(w('0 0 * * mondayish')).toBe('BAD');
    expect(w('0 0 * * mo')).toBe('BAD');
    const m = parseSchedule('0 0 1 sept *');
    expect(m.ok).toBe(false);
    const sep = parseSchedule('0 0 1 sep,december *');
    expect(sep.ok && sep.month.values).toEqual([9, 12]);
  });
  it('folds Sunday 7 into 0', () => {
    const s = parseSchedule('0 0 * * 7');
    expect(s.ok && s.dayOfWeek.values).toEqual([0]);
    const r = parseSchedule('0 0 * * 5-7');
    expect(r.ok && r.dayOfWeek.values).toEqual([0, 5, 6]);
  });
  it('reads plain words into the cron line they mean', () => {
    const cron = (t: string) => { const s = parseSchedule(t); return s.ok ? s.cron : `BAD ${s.error}`; };
    expect(cron('hourly')).toBe('0 * * * *');
    expect(cron('every hour')).toBe('0 * * * *');
    expect(cron('daily')).toBe('0 0 * * *');
    expect(cron('daily at 6am')).toBe('0 6 * * *');
    expect(cron('Every day at 6:30 PM')).toBe('30 18 * * *');
    expect(cron('weekdays at 18:30')).toBe('30 18 * * 1-5');
    expect(cron('every weekday at 6am')).toBe('0 6 * * 1-5');
    expect(cron('weekly on friday at 5pm')).toBe('0 17 * * 5');
    expect(cron('every monday at 9')).toBe('0 9 * * 1');
    expect(cron('weekly')).toBe('0 0 * * 0');
    expect(cron('monthly on the 15th at 3am')).toBe('0 3 15 * *');
    expect(cron('monthly')).toBe('0 0 1 * *');
    expect(cron('every week')).toBe('0 0 * * 0');
    expect(cron('every week at 5pm')).toBe('0 17 * * 0');
    expect(cron('every month')).toBe('0 0 1 * *');
    expect(cron('every month at 3am')).toBe('0 3 1 * *');
    expect(cron('every week on tuesday at 7')).toBe('0 7 * * 2');
    expect(cron('every wed at 9am')).toBe('0 9 * * 3');
    expect(cron('every mondayish')).toMatch(/^BAD/);
    expect(cron('every moo')).toMatch(/^BAD/);
    expect(cron('noon')).toMatch(/^BAD/);
    expect(cron('daily at noon')).toBe('0 12 * * *');
    expect(cron('@weekly')).toBe('0 0 * * 0');
  });
  it('says plainly what is wrong and never throws', () => {
    for (const t of ['', '   ', 'whenever', '61 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '*/0 * * * *', '1-2-3 * * * *', '@sometimes', 'daily at 25:00', 'daily at 13pm', 'x'.repeat(300), '1,,2 * * * *', '* * * foo *']) {
      const s = parseSchedule(t);
      expect(s.ok, t).toBe(false);
      if (!s.ok) expect(s.error.length).toBeGreaterThan(5);
      expect(nextRun(s, new Date())).toBeNull();
    }
    expect(parseSchedule(undefined as unknown as string).ok).toBe(false);
  });
});

describe('nextRun', () => {
  it('is strictly after the moment given, to the minute', () => {
    expect(hm(next('30 6 * * *', at(2026, 11, 2, 6, 29)))).toBe('2026-11-02 06:30');
    expect(hm(next('30 6 * * *', at(2026, 11, 2, 6, 30)))).toBe('2026-11-03 06:30');
    expect(hm(next('30 6 * * *', new Date(at(2026, 11, 2, 6, 29).getTime() + 59_000)))).toBe('2026-11-02 06:30');
    expect(hm(next('* * * * *', at(2026, 11, 2, 6, 30)))).toBe('2026-11-02 06:31');
  });
  it('steps, lists and weekdays', () => {
    expect(hm(next('*/20 * * * *', at(2026, 11, 2, 6, 41)))).toBe('2026-11-02 07:00');
    expect(hm(next('weekdays at 6am', at(2026, 11, 6, 7, 0)))).toBe('2026-11-09 06:00'); // Friday evening -> Monday
    expect(hm(next('0 0 * * 0', at(2026, 11, 2, 0, 0)))).toBe('2026-11-08 00:00');
  });
  it('counts a day matching either day field when both are given', () => {
    // the 13th or any Friday
    const runs = nextRuns(parseSchedule('0 12 13 * 5'), at(2026, 11, 1), 3).map(hm);
    expect(runs).toEqual(['2026-11-06 12:00', '2026-11-13 12:00', '2026-11-20 12:00']);
  });
  it('treats a day field that starts with a star as a star, as cron does', () => {
    // every second day of the month AND a Monday (not "or")
    const runs = nextRuns(parseSchedule('0 0 */2 * 1'), at(2026, 11, 1), 3).map(hm);
    expect(runs.every((r) => Number(r.slice(8, 10)) % 2 === 1)).toBe(true);
    expect(runs).toEqual(['2026-11-09 00:00', '2026-11-23 00:00', '2026-12-07 00:00']);
  });
  it('finds 29 February, and gives null for a day that never comes', () => {
    expect(hm(next('0 0 29 2 *', at(2026, 3, 1)))).toBe('2028-02-29 00:00');
    expect(next('0 0 31 2 *', at(2026, 1, 1))).toBeNull();
  });
  it('month names and month limits', () => {
    expect(hm(next('0 8 1 jun *', at(2026, 11, 2)))).toBe('2027-06-01 08:00');
  });
  it('runs a time the spring clock change skips once, at the moved time (2026-03-08, 2:00 -> 3:00)', () => {
    expect(hm(next('30 2 * * *', at(2026, 3, 7, 3, 0)))).toBe('2026-03-08 03:30');
    expect(hm(next('30 2 * * *', at(2026, 3, 8, 3, 30)))).toBe('2026-03-09 02:30');
    // every 15 minutes: no doubled runs, no gap on the skipped hour
    const runs = nextRuns(parseSchedule('*/15 * * * *'), at(2026, 3, 8, 1, 30), 4).map(hm);
    expect(runs).toEqual(['2026-03-08 01:45', '2026-03-08 03:00', '2026-03-08 03:15', '2026-03-08 03:30']);
  });
  it('runs a time the autumn clock change repeats once (2026-11-01, 2:00 -> 1:00)', () => {
    const a = next('30 1 * * *', at(2026, 10, 31, 12, 0))!;
    expect(hm(a)).toBe('2026-11-01 01:30');
    const b = next('30 1 * * *', a)!;
    expect(hm(b)).toBe('2026-11-02 01:30'); // not the second 1:30 of the same night
    const hourly = nextRuns(parseSchedule('hourly'), at(2026, 11, 1, 0, 30), 4).map(hm);
    expect(hourly[0]).toBe('2026-11-01 01:00');
    expect(new Set(hourly).size).toBe(hourly.length);
  });
  it('gives null for a bad schedule or a bad moment', () => {
    expect(nextRun(parseSchedule('nope'), new Date())).toBeNull();
    expect(next('daily', new Date(Number.NaN))).toBeNull();
  });
  it('nextRuns stops at what was asked and never runs forever', () => {
    expect(nextRuns(parseSchedule('hourly'), at(2026, 11, 2), 3)).toHaveLength(3);
    expect(nextRuns(parseSchedule('hourly'), at(2026, 11, 2), 0)).toEqual([]);
    expect(nextRuns(parseSchedule('hourly'), at(2026, 11, 2), 5000)).toHaveLength(100);
  });
});
