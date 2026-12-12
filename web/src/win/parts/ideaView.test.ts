import { describe, it, expect } from 'vitest';
import {
  DEFAULT_VIEW, arrange, countCategories, hasTitle, ideaCategory, ideaHours, inCategory, isCategoryName, isPlainView, nextNumber, titleParts, viewFrom, withCategory,
} from './ideaView';

describe('a category read from a title', () => {
  it('reads <name> · <number>. <title>, whatever the name is: categories come from the data', () => {
    expect(ideaCategory('Safety · 4. Hard fuel stop')).toBe('Safety');
    expect(ideaCategory('Sessions and cost · 12. Own-copy sessions')).toBe('Sessions and cost');
    expect(ideaCategory('Add-ons · 7. Mods window')).toBe('Add-ons');
    expect(ideaCategory('R&D · 1. Anything')).toBe('R&D');
    expect(ideaCategory('Bücher · 2. Lesen')).toBe('Bücher');
    expect(ideaCategory('Phase 2 · 3. Billing')).toBe('Phase 2');
    expect(titleParts('Safety  ·\t4.   Hard fuel stop · with a dot')).toEqual({ category: 'Safety', number: 4, rest: 'Hard fuel stop · with a dot' });
  });

  it('an ordinary title stays without a category, so no nonsense categories appear', () => {
    for (const t of [
      '', 'Hard fuel stop', '4. Hard fuel stop', '12. Claude Code compatibility gate', // the numbered titles a list had before
      'Home · sessions card', 'Terminal · 4 ways to paste', 'A · B · C', // an ordinary " · " with no number after it
      'Fix: Home · 1. Foo', 'Plan: Safety · 2. Bar', // a colon before it
      '2026 · 1. Year plan', '4. Safety · 1. Foo', '· 1. Foo', // a name must start with a letter
      'Version 1.2 · notes', 'Safety ·4. Foo', 'Safety· 4. Foo', 'Safety · 4.Foo', 'Safety · 4 Foo', 'Safety · x. Foo', 'Safety · 4.', 'Safety · 4.   ', // not the form
      'One two three four five · 1. Too many words', `${'x'.repeat(33)} · 1. Too long a name`, // not a short name
    ]) expect([t, ideaCategory(t)]).toEqual([t, null]);
  });

  it('copes with a very long title in step with its length', () => {
    const long = `${'word '.repeat(40_000)}· 1. x`;
    const t0 = performance.now();
    expect(ideaCategory(long)).toBeNull();
    expect(ideaCategory(`S${' '.repeat(200_000)}x`)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(2000); // a busy machine's time; about 70 ms when quiet
  });

  it('counts each category once, spelt as first written, in the order they first appear, and the ideas with none', () => {
    const list = ['Safety · 4. A', 'Plain idea', 'Education · 9. B', 'safety · 5. C', 'SAFETY  · 6. D', 'Home · not a category'].map((title) => ({ title }));
    expect(countCategories(list)).toEqual({ categories: [{ name: 'Safety', count: 3 }, { name: 'Education', count: 1 }], none: 2 });
    expect(countCategories([])).toEqual({ categories: [], none: 0 });
  });

  it('filters by category, No category, and All; case and spaces in the name do not matter', () => {
    expect(inCategory('Safety · 4. A', 'c:Safety')).toBe(true);
    expect(inCategory('safety · 4. A', 'c:SAFETY')).toBe(true);
    expect(inCategory('Safety · 4. A', 'c:Education')).toBe(false);
    expect(inCategory('Safety · 4. A', 'none')).toBe(false);
    expect(inCategory('Plain', 'none')).toBe(true);
    expect(inCategory('Plain', 'c:Safety')).toBe(false);
    expect(inCategory('Plain', 'all')).toBe(true);
  });

  it('a name can be used only if a title with it would read back as a category', () => {
    for (const n of ['Safety', 'Sessions and cost', 'Add-ons']) expect(isCategoryName(n)).toBe(true);
    for (const n of ['', '  ', '4 things', 'a: b', 'a · b', 'one two three four five', 'x'.repeat(33)]) expect(isCategoryName(n)).toBe(false);
  });
});

describe('a category written into a title', () => {
  it('a new one gets the next number; a change of category keeps the number; so does a numbered title', () => {
    expect(withCategory('Hard fuel stop', 'Safety', 118)).toBe('Safety · 118. Hard fuel stop');
    expect(withCategory('Safety · 4. Hard fuel stop', 'Education', 118)).toBe('Education · 4. Hard fuel stop');
    expect(withCategory('4. Hard fuel stop', 'Safety', 118)).toBe('Safety · 4. Hard fuel stop');
    expect(ideaCategory(withCategory('Hard fuel stop', 'Sessions and cost', 1))).toBe('Sessions and cost');
  });
  it('taking it off keeps the idea\'s number, but not one this form only just gave it', () => {
    expect(withCategory('Safety · 4. Hard fuel stop', '', 118)).toBe('4. Hard fuel stop');
    expect(withCategory('Safety · 118. Hard fuel stop', '', 118)).toBe('Hard fuel stop');
    expect(withCategory('Plain', '', 118)).toBe('Plain');
  });
  it('an empty title waits for its words', () => {
    const t = withCategory('', 'Safety', 5);
    expect(t).toBe('Safety · 5. ');
    expect(titleParts(t)).toEqual({ category: 'Safety', number: 5, rest: '' });
    expect(ideaCategory(t)).toBeNull();
    expect(hasTitle(t)).toBe(false);
    expect(hasTitle(`${t}Fuel`)).toBe(true);
    expect(hasTitle('  ')).toBe(false);
    expect(hasTitle('Plain')).toBe(true);
    expect(withCategory(t, 'Education', 5)).toBe('Education · 5. ');
  });
  it('the next number is one past the highest in the list, in either numbered form', () => {
    expect(nextNumber([])).toBe(1);
    expect(nextNumber(['Plain', 'Safety · 9. A', '117. B', 'Home · 500 things'].map((title) => ({ title })))).toBe(118);
  });
});

describe('hours read from a size', () => {
  it.each([
    ['about 6-10 hours (Claude)', 8], ['about 2 hours', 2], ['about 2 to 3 hours', 2.5], ['about 1 hour', 1], ['1.5 hours', 1.5],
    ['about 6–10 hours (Claude)', 8], ['6 - 10 hours', 8], ['2 or 3 hours', 2.5], ['2h', 2], ['2 hrs', 2], ['6-10h', 8], ['ABOUT 2 HOURS', 2],
    ['about 30 minutes', 0.5], ['90 min', 1.5], ['30 mins', 0.5], ['45 minutes to 1 hour', 0.875],
    ['a day', 8], ['one day', 8], ['half a day', 4], ['half-day', 4], ['half an hour', 0.5], ['an hour', 1], ['2 days', 16], ['2-3 days', 20], ['1.5 days', 12],
    ['a week', 40], ['2 weeks', 80], ['a month', 160], ['2 hours to 1 day', 5], ['about 3 hours, then 10 minutes', 3],
    ['1/2 day', 4], ['1/2 hour', 0.5], ['\u00bd day', 4], ['half of a day', 4], ['one and a half days', 12], ['1 and a half hours', 1.5], ['1\u00bd hours', 1.5],
    ['1,000 hours', 1000], ['between 2 and 3 hours', 2.5], ['2-day job', 16], ['a 3-hour job', 3], ['30-minute fix', 0.5], ['two days', 16], ['ten minutes', 10 / 60],
    ['one or two days', 12], ['One day', 8], ['three to five hours', 4],
    ['2 hours and 30 minutes', 2.5], ['1 hour 30 minutes', 1.5], ['1 h 30 min', 1.5], ['1 day and 2 hours', 10], ['2 days and 3 hours', 19], ['2 weeks and 3 days', 104], ['2 hours and 1 day', 2],
    ['1 1/2 hours', 1.5], ['2 1/2 days', 20], ['1 and 1/2 hours', 1.5], ['1 and \u00bd days', 12], ['one and one half hours', 1.5], ['an hour and a half', 1.5], ['2 days and a half', 20],
    ['2 or 3-hour job', 2.5], ['2 to 3-hour job', 2.5], ['one person, 3 hours', 3], ['a 2-3 day job', 20],
  ])('%s is %d hours', (size, hours) => expect(ideaHours(size)).toBeCloseTo(hours));

  it.each([
    [null], [undefined], [''], ['small'], ['medium'], ['large'], ['top of medium'], ['small to medium'], ['medium (step 1 small)'], ['small for steps 1 and 2, medium in all'],
    ['large (Standard alone medium)'], ['medium, leaning large'], ['a few hours'], ['a weekend'], ['3 or 4'], ['x'], ['v1.2 hours'], ['step1 day'], ['3/4 hour'], ['1,5 hours'], ['someone'], ['one small step'], ['twenty five minutes'], ['twenty-two hours'], ['half a dozen hours'], ['6-10'],
  ])('%s says no hours', (size) => expect(ideaHours(size)).toBeNull());
});

describe('what a view shows', () => {
  const idea = (title: string, size: string | null = null) => ({ title, size });
  const list = [idea('Safety · 1. Big', 'about 20 hours'), idea('Plain', 'small'), idea('Safety · 2. Tiny', 'about 1 hour'), idea('Education · 3. Mid', 'about 6-10 hours'), idea('Safety · 3. Unsized'), idea('Same', 'about 1 hour')];
  const titles = (v = DEFAULT_VIEW) => arrange(list, v, (i) => i).map((i) => i.title);

  it('My order is the file\'s order, and the list given is never changed', () => {
    const before = JSON.stringify(list);
    expect(titles()).toEqual(list.map((i) => i.title));
    titles({ category: 'c:Safety', sort: 'work' });
    expect(JSON.stringify(list)).toBe(before);
    expect(arrange(list, DEFAULT_VIEW, (i) => i)).not.toBe(list);
  });
  it('a category leaves the others out, in the file\'s order', () => {
    expect(titles({ category: 'c:Safety', sort: 'mine' })).toEqual(['Safety · 1. Big', 'Safety · 2. Tiny', 'Safety · 3. Unsized']);
    expect(titles({ category: 'none', sort: 'mine' })).toEqual(['Plain', 'Same']);
    expect(titles({ category: 'c:Gone', sort: 'mine' })).toEqual([]);
  });
  it('Work required: smallest first, ties in the file\'s order, no hours last in the file\'s order', () => {
    expect(titles({ category: 'all', sort: 'work' })).toEqual(['Safety · 2. Tiny', 'Same', 'Education · 3. Mid', 'Safety · 1. Big', 'Plain', 'Safety · 3. Unsized']);
    expect(titles({ category: 'c:Safety', sort: 'work' })).toEqual(['Safety · 2. Tiny', 'Safety · 1. Big', 'Safety · 3. Unsized']);
  });
  it('sorts 117 long entries at once, however many times the window asks', () => {
    const many = Array.from({ length: 117 }, (_, i) => idea(`Cat${i % 7} · ${i}. Title of the idea number ${i}`, i % 5 ? `about ${117 - i} hours (Claude)` : 'medium'));
    const t0 = performance.now();
    for (let n = 0; n < 200; n++) arrange(many, { category: 'c:Cat3', sort: 'work' }, (i) => i);
    expect(performance.now() - t0).toBeLessThan(2000); // 200 redraws, on a busy machine
  });
  it('only My order with All categories is the plain view', () => {
    expect(isPlainView(DEFAULT_VIEW)).toBe(true);
    expect(isPlainView({ category: 'none', sort: 'mine' })).toBe(false);
    expect(isPlainView({ category: 'c:Safety', sort: 'mine' })).toBe(false);
    expect(isPlainView({ category: 'all', sort: 'work' })).toBe(false);
  });
  it('a saved view is read carefully: anything unexpected is the default', () => {
    expect(viewFrom({ category: 'c:Safety', sort: 'work' })).toEqual({ category: 'c:Safety', sort: 'work' });
    expect(viewFrom({ category: 'none', sort: 'mine' })).toEqual({ category: 'none', sort: 'mine' });
    for (const x of [null, undefined, 3, 'x', {}, { category: 7, sort: 'nope' }, { category: 'rubbish' }]) expect(viewFrom(x)).toEqual(DEFAULT_VIEW);
  });
});
