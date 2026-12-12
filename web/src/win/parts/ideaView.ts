import type { Idea } from './ideas';

/**
 * How a window shows the Future ideas list: a category filter and a sort, for the Future ideas window and
 * the Plan window's Idea column. Both only change what shows: they never touch the list or its file. Nothing here names a
 * category: every category comes from the titles in the list, so any project's list works, in the clean edition too.
 *
 * A category is read from the title, so ideas.md's format stays as it is and hand-added ideas, client servers and old
 * lists keep working. The one form that counts is `<name> · <number>. <title>`, like "Safety · 4. Hard fuel stop":
 * - the name starts with a letter, is at most 4 words and 32 characters, and has no colon and no "·";
 * - then " · " with a space or tab on both sides, then a whole number and a full stop, then the title itself.
 * Anything else has no category: "Home · sessions card", "Fix: Home · 1. Foo", "12. Foo" and "Version 1.2 · notes" are
 * ordinary titles. The number is what tells a category from an ordinary " · " in a title.
 */

export type IdeaSort = 'mine' | 'work';
/** `category`: 'all', 'none' (ideas with no category) or 'c:<name>'. `sort`: 'mine' is the file's order. */
export interface IdeaViewChoice { category: string; sort: IdeaSort }
export const DEFAULT_VIEW: IdeaViewChoice = { category: 'all', sort: 'mine' };
export const categoryValue = (name: string) => `c:${name}`;
/** The file's order with nothing left out: the only view where a move means what it says. */
export const isPlainView = (v: IdeaViewChoice) => v.category === 'all' && v.sort === 'mine';

const MAX_NAME = 32;
const MAX_WORDS = 4;
/** The name is held to MAX_NAME here, so the pattern's time follows the title's length. */
const PREFIX = new RegExp(`^(\\p{L}[^:·]{0,${MAX_NAME - 1}}?)[ \\t]+·[ \\t]+(\\d{1,6})\\.(?:[ \\t]+(.*))?$`, 'su');
const NUMBERED = /^(\d{1,6})\.[ \t]+(.*)$/s;
const fold = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** A title's parts when it has the category form, even with no title after the number yet (a form being filled in). */
export function titleParts(title: string): { category: string; number: number; rest: string } | null {
  const m = PREFIX.exec(title.trim());
  if (!m) return null;
  const category = m[1].replace(/\s+/g, ' ').trim();
  return category.split(' ').length > MAX_WORDS ? null : { category, number: Number(m[2]), rest: (m[3] ?? '').trim() };
}

/** The idea's category, or null when its title isn't in the category form. */
export function ideaCategory(title: string): string | null {
  const p = titleParts(title);
  return p && p.rest ? p.category : null;
}

/** Does a form's title say anything? "Safety · 4." alone is only a category and a number, waiting for its title. */
export const hasTitle = (title: string) => { const p = titleParts(title); return p ? !!p.rest : !!title.trim(); };

/** Can this be a category's name? The same rule as reading one from a title. */
export const isCategoryName = (name: string) => fold(ideaCategory(`${name.trim()} · 1. x`) ?? '') === fold(name) && !!name.trim();

/** Does an idea with this title show under this filter? */
export function inCategory(title: string, category: string): boolean {
  if (!category.startsWith('c:') && category !== 'none') return true;
  const c = ideaCategory(title);
  return category === 'none' ? c === null : c !== null && fold(c) === fold(category.slice(2));
}

/** Every category in the list with its count, in the order they first appear (spelt as first written), and how many ideas have none. */
export function countCategories(ideas: ReadonlyArray<{ title: string }>): { categories: Array<{ name: string; count: number }>; none: number } {
  const seen = new Map<string, { name: string; count: number }>();
  let none = 0;
  for (const { title } of ideas) {
    const name = ideaCategory(title);
    if (name === null) { none++; continue; }
    const k = fold(name);
    const c = seen.get(k);
    if (c) c.count++; else seen.set(k, { name, count: 1 });
  }
  return { categories: [...seen.values()], none };
}

/** The number a new idea with a category gets: one past the highest in the list, so it never repeats one. */
export function nextNumber(ideas: ReadonlyArray<{ title: string }>): number {
  let top = 0;
  for (const { title } of ideas) {
    const n = titleParts(title)?.number ?? Number(NUMBERED.exec(title)?.[1] ?? 0);
    if (n > top) top = n;
  }
  return top + 1;
}

/**
 * The title with this category ('': none). An idea's number stays through a change of category; one with no number gets
 * `next`. Taking the category off keeps the number too, unless it is the `next` this form just gave it.
 */
export function withCategory(title: string, name: string, next: number): string {
  const n = titleParts(title) ?? ((m) => (m ? { number: Number(m[1]), rest: m[2] } : null))(NUMBERED.exec(title.trim()));
  const number = n?.number ?? null;
  const rest = n ? n.rest : title.trim();
  const cat = name.replace(/\s+/g, ' ').trim();
  if (cat) return `${cat} · ${number ?? next}. ${rest}`;
  return number === null || number === next ? rest : `${number}. ${rest}`;
}

/** Hours in a unit, by its first letters. */
const hoursOf = (unit: string) => {
  const u = unit.toLowerCase();
  return u.startsWith('mo') ? 160 : u[0] === 'w' ? 40 : u[0] === 'd' ? 8 : u[0] === 'h' ? 1 : 1 / 60;
};
const NUM = '\\d+(?:\\.\\d+)?';
const UNIT = '(hours?|hrs?|h|minutes?|mins?|days?|weeks?|wks?|months?)\\b';
const WORD_UNIT = '(hours?|minutes?|days?|weeks?|months?)\\b';
/** Not after a letter, digit, ".", ",", "/" or "-", so "v1.2 hours", "step1 day" and "3/4 hour" aren't read. Each part is tried left to right, and the first reading in the text counts. */
const SIZE = new RegExp(
  `(?<![\\p{L}\\d.,/-])(?:half[ -](?:an?[ -])?${WORD_UNIT}|an?[ ]${WORD_UNIT}|(${NUM})[ ]?(?:${UNIT})?[ ]?(?:-|to|or)[ ]?(${NUM})[ -]?${UNIT}|(${NUM})[ -]?${UNIT}(?:(?:[ ]and[ ]|[ ])(${NUM})[ ]?${UNIT})?)`,
  'iu',
);
const WORD_NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** Not the end of a number it can't read: "twenty five minutes" is no 5 minutes. */
const WORD_NUMBER = new RegExp(`(?<![\\p{L}\\d-])(?<!(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[ -])(${WORD_NUMBERS.join('|')})\\b`, 'giu');

/**
 * A size in the forms the pattern reads: numbers as digits, "1,000" as 1000, "1 and a half", "1 1/2" and "an hour and a
 * half" as 1.5, "2 and 3 hours" as a range, "1/2" and "half of a" as half.
 */
const plainSize = (size: string) => size.toLowerCase()
  .replace(/[\u2013\u2014\u2212]/g, '-').replace(/[ \t]+/g, ' ')
  .replace(WORD_NUMBER, (w) => String(WORD_NUMBERS.indexOf(w) + 1))
  .replace(/(?<![\d.,])(\d{1,3}),(\d{3})(?![\d,])/g, '$1$2')
  .replace(/(\d+) and (?:a |1 )?half\b/g, '$1.5').replace(/(\d+) (?:and )?1\/2(?![\d/])/g, '$1.5').replace(/(\d+) ?(?:and )?\u00bd/g, '$1.5')
  .replace(/\b(an?|\d+(?:\.\d+)?) (hours?|days?|weeks?|months?) and a half\b/g, (_, n: string, unit: string) => `${(n[0] === 'a' ? 1 : Number(n)) + 0.5} ${unit}`)
  .replace(/(\d) and (?=\d)/g, '$1 to ')
  .replace(/(?<![\d./])(?:1\/2|\u00bd)(?![\d/])/g, 'half').replace(/half of /g, 'half ');

/**
 * The hours a size says, or null when it says none. Sizes are free text: "about 6-10 hours (Claude)", "about 2 to 3
 * hours", "2-3 days", "about 30 minutes", "90 min", "half a day", "a day", "two days", "a 3-hour job". A range counts as
 * its middle, a working day as 8 hours, a week as 40, a month as 160, and the first reading in the text is the one used
 * (with a smaller amount right after it added on: "1 hour 30 minutes").
 * "small", "medium (step 1 small)", "a few hours" and the like give no number, so they are null: nothing here makes one up.
 */
export function ideaHours(size: string | null | undefined): number | null {
  if (!size) return null;
  const m = SIZE.exec(plainSize(size));
  if (!m) return null;
  if (m[1]) return hoursOf(m[1]) / 2;
  if (m[2]) return hoursOf(m[2]);
  if (m[3]) {
    const hi = Number(m[5]) * hoursOf(m[6]);
    const lo = Number(m[3]) * hoursOf(m[4] ?? m[6]);
    return (lo + hi) / 2;
  }
  const hours = Number(m[7]) * hoursOf(m[8]);
  // "1 hour 30 minutes", "1 day and 2 hours": a smaller amount after it adds to it.
  return m[9] && hoursOf(m[10]) < hoursOf(m[8]) ? hours + Number(m[9]) * hoursOf(m[10]) : hours;
}

/**
 * What shows of a list under a view: the items in its category; under Work required, smallest first, with the ones that
 * say no hours last, ties and those last in file order. A new array: `items` is left as it is, and each item keeps its
 * own place in the list, which is what a change is aimed at.
 */
export function arrange<T>(items: readonly T[], v: IdeaViewChoice, idea: (t: T) => Pick<Idea, 'title' | 'size'>): T[] {
  const kept = items.filter((t) => inCategory(idea(t).title, v.category));
  if (v.sort !== 'work') return kept;
  return kept.map((t) => ({ t, h: ideaHours(idea(t).size) }))
    .sort((a, b) => (a.h ?? Infinity) - (b.h ?? Infinity) || 0)
    .map((x) => x.t);
}

/** What a saved choice can be: anything else in storage is ignored. */
export function viewFrom(x: unknown): IdeaViewChoice {
  const v = x as Partial<IdeaViewChoice> | null;
  return {
    category: v && typeof v.category === 'string' && (v.category === 'all' || v.category === 'none' || v.category.startsWith('c:')) ? v.category : 'all',
    sort: v?.sort === 'work' ? 'work' : 'mine',
  };
}
