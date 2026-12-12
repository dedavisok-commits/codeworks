/**
 * One way to say "when does this run again": a cron line or a few plain words, and the next time it falls due.
 * Shared by every feature that repeats something (repeating jobs, backups, a dependency check, grading runs), so none of
 * them writes its own timing. Times are the server's local clock (this box runs on one time zone), and a change of
 * clocks never makes a run vanish or double:
 *  - a time that does not exist (the hour skipped in spring) runs once, at the moved time;
 *  - a time that happens twice (the hour repeated in autumn) runs once, at its first turn.
 *
 * What it reads (parseSchedule):
 *  - a cron line of five fields: minute hour day-of-month month day-of-week. Each field is `*`, a number, a list
 *    `1,15`, a range `1-5`, a step (every 10: star slash 10, or 0-30 slash 10); month and weekday also take names (jan, mon). Sunday is 0 or 7.
 *    When both day-of-month and day-of-week are given, a day matching either one counts (as cron does).
 *  - `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`.
 *  - plain words: `hourly`, `every hour`, `daily at 6am`, `every day at 18:30`, `weekdays at 6:15`, `every weekday at 6am`,
 *    `weekly on friday at 5pm`, `every monday at 9`, `monthly on the 1st at 3am`. Without "at", the time is 00:00
 *    (and `hourly` is at minute 0).
 */

export interface ScheduleField {
  /** The values that match, sorted. */
  values: number[];
  /** The field starts with a star (a lone star, or a star with a step): cron's rule for the two day fields counts it as a star. */
  any: boolean;
}

export interface GoodSchedule {
  ok: true;
  /** What was typed, trimmed. */
  text: string;
  /** The same schedule as a cron line, whatever way it was typed. */
  cron: string;
  minute: ScheduleField;
  hour: ScheduleField;
  dayOfMonth: ScheduleField;
  month: ScheduleField;
  dayOfWeek: ScheduleField;
}

export interface BadSchedule {
  ok: false;
  text: string;
  /** Plain words for the person who typed it. */
  error: string;
}

export type Schedule = GoodSchedule | BadSchedule;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const NICKNAMES: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
};

const bad = (text: string, error: string): BadSchedule => ({ ok: false, text, error });

class FieldError extends Error {}

/** One cron field to its values. `names` are the full names the field allows, each also by its first three letters (the first is worth `base`). */
function parseField(raw: string, label: string, min: number, max: number, names?: string[], base = 0): ScheduleField {
  const word = (w: string): number => {
    if (/^\d+$/.test(w)) return Number(w);
    const lower = w.toLowerCase();
    const i = names ? names.findIndex((n) => n === lower || n.slice(0, 3) === lower) : -1;
    if (i < 0) throw new FieldError(`"${w}" is not a ${label}.`);
    return i + base;
  };
  const pieces = raw.split(',');
  const values = new Set<number>();
  for (const part of pieces) {
    if (!part) throw new FieldError(`The ${label} field has an empty piece.`);
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined) throw new FieldError(`The ${label} field has two steps in one piece.`);
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1) throw new FieldError(`"${stepText}" is not a step for the ${label} field.`);
      step = Number(stepText);
    }
    let lo: number;
    let hi: number;
    if (range === '*') {
      lo = min;
      hi = max;
    } else if (range.includes('-')) {
      const [a, b, c] = range.split('-');
      if (c !== undefined) throw new FieldError(`"${range}" is not a range.`);
      lo = word(a);
      hi = word(b);
    } else {
      lo = word(range);
      hi = stepText === undefined ? lo : max;
    }
    if (lo < min || hi > max || lo > hi) throw new FieldError(`The ${label} field takes ${min} to ${max}; "${part}" is outside that.`);
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return { values: [...values].sort((x, y) => x - y), any: raw.startsWith('*') };
}

/** `6am`, `6:15pm`, `18:30`, `9`, `noon`, `midnight` to [hour, minute], or null. */
function clock(t: string): [number, number] | null {
  const s = t.trim().toLowerCase();
  if (s === 'noon') return [12, 0];
  if (s === 'midnight') return [0, 0];
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
  } else if (h > 23) return null;
  return [h, min];
}

/** Plain words to a cron line, or null when the words are not one of the shapes above. */
function wordsToCron(text: string): string | null {
  const s = text.toLowerCase().replace(/\s+/g, ' ').trim();
  let m: RegExpExecArray | null;
  if (/^(hourly|every hour|each hour)$/.test(s)) return '0 * * * *';
  if ((m = /^(?:every hour|hourly) at :?(\d{1,2})$/.exec(s))) return Number(m[1]) < 60 ? `${Number(m[1])} * * * *` : null;
  const at = (rest: string | undefined): [number, number] | null => (rest === undefined || rest === '' ? [0, 0] : clock(rest));
  const timeOf = (c: [number, number] | null) => (c ? `${c[1]} ${c[0]}` : null);
  if ((m = /^(?:daily|every day|each day|everyday)(?: at (.+))?$/.exec(s))) {
    const t = timeOf(at(m[1]));
    return t && `${t} * * *`;
  }
  if ((m = /^(?:weekdays|every weekday|each weekday)(?: at (.+))?$/.exec(s))) {
    const t = timeOf(at(m[1]));
    return t && `${t} * * 1-5`;
  }
  if ((m = /^(?:weekends|every weekend)(?: at (.+))?$/.exec(s))) {
    const t = timeOf(at(m[1]));
    return t && `${t} * * 0,6`;
  }
  const day = (name: string) => WEEKDAYS.findIndex((d) => d === name || d.slice(0, 3) === name);
  // "every <day>" only when the word is a day; "every week" and "every month" fall through to the rules below.
  if ((m = /^(?:weekly on|every week on|weekly|every) ([a-z]+?)s?(?: at (.+))?$/.exec(s)) && day(m[1]) >= 0) {
    const t = timeOf(at(m[2]));
    return t && `${t} * * ${day(m[1])}`;
  }
  if ((m = /^(?:weekly|every week)(?: at (.+))?$/.exec(s))) {
    const t = timeOf(at(m[1]));
    return t && `${t} * * 0`;
  }
  if ((m = /^(?:monthly|every month)(?: on (?:the )?(\d{1,2})(?:st|nd|rd|th)?)?(?: at (.+))?$/.exec(s))) {
    const t = timeOf(at(m[2]));
    const d = m[1] === undefined ? 1 : Number(m[1]);
    return t && d >= 1 && d <= 31 ? `${t} ${d} * *` : null;
  }
  return null;
}

/** Read a schedule. Never throws: a bad one comes back with `ok: false` and a sentence saying what is wrong. */
export function parseSchedule(input: string): Schedule {
  const text = String(input ?? '').trim();
  if (!text) return bad(text, 'The schedule is empty.');
  if (text.length > 200) return bad(text, 'The schedule is too long.');
  let cron: string | undefined = NICKNAMES[text.toLowerCase()];
  if (!cron && /^@/.test(text)) return bad(text, `"${text}" is not a schedule word CodeWorks knows (@hourly, @daily, @weekly, @monthly, @yearly).`);
  if (!cron) cron = wordsToCron(text) ?? undefined;
  if (!cron) {
    const f = text.split(/\s+/);
    if (f.length !== 5 || !f.every((x) => /^[\w*,/-]+$/.test(x))) {
      return bad(text, `"${text}" is not a schedule CodeWorks reads. Try a cron line (0 6 * * 1-5) or words like "weekdays at 6am".`);
    }
    cron = f.join(' ');
  }
  const f = cron.split(' ');
  try {
    const minute = parseField(f[0], 'minute', 0, 59);
    const hour = parseField(f[1], 'hour', 0, 23);
    const dayOfMonth = parseField(f[2], 'day-of-month', 1, 31);
    const month = parseField(f[3], 'month', 1, 12, MONTHS, 1);
    const dayOfWeek = parseField(f[4], 'weekday', 0, 7, WEEKDAYS, 0);
    // The weekday field takes 0 to 7 (0 and 7 are Sunday); keep the values within 0 to 6.
    dayOfWeek.values = [...new Set(dayOfWeek.values.map((v) => v % 7))].sort((a, b) => a - b);
    return { ok: true, text, cron, minute, hour, dayOfMonth, month, dayOfWeek };
  } catch (e) {
    if (e instanceof FieldError) return bad(text, e.message);
    throw e;
  }
}

const MINUTE = 60_000;
/** The furthest ahead nextRun looks: enough for a 29 February schedule. */
const LOOK_DAYS = 366 * 8;

function dayMatches(s: GoodSchedule, y: number, mo: number, d: number): boolean {
  if (!s.month.values.includes(mo + 1)) return false;
  const dow = new Date(y, mo, d).getDay();
  const byMonthDay = s.dayOfMonth.values.includes(d);
  const byWeekday = s.dayOfWeek.values.includes(dow);
  // As cron does: when either day field starts with a star both must match; when neither does, either one is enough.
  if (s.dayOfMonth.any || s.dayOfWeek.any) return byMonthDay && byWeekday;
  return byMonthDay || byWeekday;
}

/**
 * The first time after `after` (exclusive, to the minute) that the schedule falls due, in the server's local time, or
 * null when it never does (a bad schedule, or one like 31 February). Does not read the clock.
 */
export function nextRun(s: Schedule, after: Date): Date | null {
  if (!s.ok) return null;
  const from = after.getTime();
  if (!Number.isFinite(from)) return null;
  const start = new Date(Math.floor(from / MINUTE) * MINUTE + MINUTE);
  for (let i = 0; i < LOOK_DAYS; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const y = day.getFullYear();
    const mo = day.getMonth();
    const d = day.getDate();
    if (!dayMatches(s, y, mo, d)) continue;
    const due: number[] = [];
    for (const h of s.hour.values) for (const m of s.minute.values) due.push(new Date(y, mo, d, h, m).getTime());
    due.sort((a, b) => a - b);
    const hit = due.find((t) => t >= start.getTime());
    if (hit !== undefined) return new Date(hit);
  }
  return null;
}

/** The next `n` times (at most 100), each after the one before. For showing "next runs" in a window. */
export function nextRuns(s: Schedule, after: Date, n: number): Date[] {
  const out: Date[] = [];
  let at = after;
  for (let i = 0; i < Math.min(100, Math.max(0, n)); i++) {
    const next = nextRun(s, at);
    if (!next) break;
    out.push(next);
    at = next;
  }
  return out;
}
