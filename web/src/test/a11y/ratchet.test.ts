import { describe, it, expect } from 'vitest';
import { compare, first, grew, inStep, parse, passes, serialize, shrink, type Baseline, type Found, type Run } from './ratchet';

// The baseline as a ratchet: a new problem fails, a fixed one must leave the list, and the list never grows.
const base = (entries: Baseline['entries'], axe = '4.0.0'): Baseline => ({ version: 2, axe, entries });
const ok = (...problems: string[]): Run => ({ checked: true, problems });
const notDrawn = (why: string): Run => ({ checked: false, why, problems: [] });

describe('compare', () => {
  const was = base({ 'window:a': ['p1', 'p2'], 'window:old': ['q'] });
  const same: Found = { 'window:a': ok('p2', 'p1'), 'window:b': ok() };

  it('is in step when the same problems show, and a thing with none needs no line', () => {
    expect(inStep(compare(was, same, ['window:a', 'window:b']))).toBe(true);
  });

  it('a new thing with no problems passes without anyone editing the list', () => {
    const d = compare(was, { ...same, 'window:new': ok() }, ['window:a', 'window:b', 'window:new']);
    expect(inStep(d)).toBe(true);
  });

  it('fails on a problem that is not in the list, a new thing\'s problems included', () => {
    const d = compare(was, { ...same, 'window:a': ok('p1', 'p2', 'p3'), 'window:n': ok('x') });
    expect(d.added).toEqual([{ key: 'window:a', problem: 'p3' }, { key: 'window:n', problem: 'x' }]);
    expect(passes(d)).toBe(false);
  });

  it('a fixed problem does not fail by itself but the list is out of step until it shrinks', () => {
    const d = compare(was, { ...same, 'window:a': ok('p1') });
    expect(d.fixed).toEqual([{ key: 'window:a', problem: 'p2' }]);
    expect(passes(d)).toBe(true);
    expect(inStep(d)).toBe(false);
  });

  it('a fix and a new problem do not cancel out', () => {
    const d = compare(was, { ...same, 'window:a': ok('p1', 'p9') });
    expect(d.added).toHaveLength(1);
    expect(d.fixed).toHaveLength(1);
  });

  it('a thing that could not be drawn fails, whether or not it was listed', () => {
    expect(passes(compare(was, { ...same, 'window:a': notDrawn('threw') }))).toBe(false);
    const d = compare(was, { ...same, 'window:new': notDrawn('drew nothing') });
    expect(d.unchecked).toEqual([{ key: 'window:new', why: 'drew nothing' }]);
    expect(passes(d)).toBe(false);
  });

  it('a key that should have been drawn and was not fails (a filtered run)', () => {
    const d = compare(was, same, ['window:a', 'window:b', 'window:c']);
    expect(d.missing).toEqual(['window:c']);
    expect(passes(d)).toBe(false);
  });

  it('a listed key that is not drawn and not expected (a window taken out) passes, and is only dropped by an update', () => {
    const d = compare(was, same, ['window:a', 'window:b']);
    expect(d.gone).toEqual(['window:old']);
    expect(inStep(d)).toBe(true);
    expect(compare(was, same, ['window:a', 'window:b', 'window:old']).missing).toEqual(['window:old']);
  });

  it('a line for an element that could not be found again always fails, even if it was somehow listed', () => {
    const listed = base({ 'window:a': ['rule | (unresolved)'] });
    expect(compare(listed, { 'window:a': ok('rule | (unresolved)') }).added).toHaveLength(1);
    expect(compare(listed, { 'window:a': ok('rule | (unresolved) #2') }).added).toHaveLength(1);
  });
});

describe('shrink', () => {
  const was = base({ 'window:a': ['p1', 'p2'], 'window:b': ['x'], 'window:old': ['q'] });

  it('drops the fixed problems, a fully fixed thing and a thing taken out; keeps the rest', () => {
    const next = shrink(was, { 'window:a': ok('p1'), 'window:b': ok() }, ['window:a', 'window:b']);
    expect(next.entries).toEqual({ 'window:a': ['p1'] });
    expect(next.axe).toBe('4.0.0');
  });

  it('refuses to add a problem: the list only shrinks', () => {
    expect(() => shrink(was, { 'window:a': ok('p1', 'p2', 'p3'), 'window:b': ok('x') })).toThrow(/can only shrink/);
    expect(() => shrink(was, { 'window:a': ok('p1', 'p2'), 'window:b': ok('x'), 'window:n': ok('q') })).toThrow(/new problem in window:n/);
  });

  it('refuses when a thing could not be drawn or was not drawn', () => {
    expect(() => shrink(was, { 'window:a': notDrawn('threw'), 'window:b': ok('x') })).toThrow(/could not be drawn/);
    expect(() => shrink(was, { 'window:a': ok('p1', 'p2'), 'window:b': ok('x') }, ['window:a', 'window:b', 'window:c'])).toThrow(/window:c was not drawn/);
  });

  it('never records a new thing, with or without problems', () => {
    expect(shrink(was, { 'window:a': ok('p1', 'p2'), 'window:b': ok('x'), 'window:n': ok() }).entries).toEqual({ 'window:a': ['p1', 'p2'], 'window:b': ['x'] });
  });
});

describe('first', () => {
  it('takes the problems of everything drawn, with the axe version, and only things that have any', () => {
    const b = first({ 'window:a': ok('p1'), 'window:b': ok() }, ['window:a', 'window:b'], '4.1.0');
    expect(b).toEqual({ version: 2, axe: '4.1.0', entries: { 'window:a': ['p1'] } });
  });
  it('needs everything drawn', () => {
    expect(() => first({ 'window:a': notDrawn('threw') }, ['window:a'], '4.1.0')).toThrow(/Everything has to be drawn/);
    expect(() => first({ 'window:a': ok() }, ['window:a', 'window:b'], '4.1.0')).toThrow(/Everything has to be drawn/);
  });
});

describe('grew (a branch against main)', () => {
  const main = base({ 'window:a': ['p1', 'p2'] });

  it('finds a problem line the branch has and main does not, a new thing\'s included', () => {
    expect(grew(main, base({ 'window:a': ['p1', 'p3'], 'window:n': ['z'] }))).toEqual([{ key: 'window:a', problem: 'p3' }, { key: 'window:n', problem: 'z' }]);
  });
  it('allows a branch that only shrinks, or is the same', () => {
    expect(grew(main, base({ 'window:a': ['p1'] }))).toEqual([]);
    expect(grew(main, main)).toEqual([]);
    expect(grew(main, base({}))).toEqual([]);
  });
  it('compares nothing across another axe version (a re-take)', () => {
    expect(grew(main, base({ 'window:a': ['brand new'] }, '5.0.0'))).toEqual([]);
  });
});

describe('the saved text', () => {
  it('reads back the same, sorted, one problem per line', () => {
    const b = base({ 'window:z': ['b | button', 'a | img'], 'window:a': ['c "x"'] });
    const text = serialize(b);
    expect(text.indexOf('window:a')).toBeLessThan(text.indexOf('window:z'));
    expect(parse(text).entries['window:a']).toEqual(['c "x"']);
    expect(serialize(parse(text))).toBe(text);
  });
  it('an empty list is valid', () => {
    expect(parse(serialize(base({}))).entries).toEqual({});
  });
  it('refuses a file that is not a baseline', () => {
    expect(() => parse('{"version":1,"entries":{}}')).toThrow(/not an accessibility baseline/);
    expect(() => parse('{"version":2,"axe":"1","entries":{"a":"b"}}')).toThrow(/not an accessibility baseline/);
  });
});
