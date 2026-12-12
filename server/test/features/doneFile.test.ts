import { describe, it, expect } from 'vitest';
import { DONE_LIMITS, doneTemplate, formatSpec, parseDone, sameSpec } from '../../src/features/done-gate/doneFile.js';

describe('done.md', () => {
  it('reads commands, yes/no choices and numbers, ignoring headings, comments and a leading dash', () => {
    const r = parseDone('﻿<!-- note\nmore -->\r\n# Done means\r\n- test: npm test\r\nLint: `npm run lint`\nstyle: Yes\nrequirements: off\nwritable: no\ntries: 2\nminutes: 5\n');
    expect(r.warnings).toEqual([]);
    expect(r.spec).toEqual({ test: 'npm test', lint: 'npm run lint', style: true, requirements: false, writable: false, tries: 2, minutes: 5 });
    expect(r.empty).toBe(false);
  });

  it('a missing file, an empty one and the starting template name nothing to check', () => {
    expect(parseDone(null).empty).toBe(true);
    expect(parseDone('').empty).toBe(true);
    const t = parseDone(doneTemplate());
    expect(t.empty).toBe(true);
    expect(t.warnings).toEqual([]);
    expect(t.spec.tries).toBe(DONE_LIMITS.tries.def);
  });

  it('brings numbers into range and says so; leaves out what it cannot use; first one wins', () => {
    const r = parseDone('tries: 99\nminutes: 0\ntest: a\ntest: b\nstyle: maybe\nbanana: 1\njust words\nlint: ' + 'x'.repeat(1001) + '\n```\ntest: inside code\n```\n');
    expect(r.spec.tries).toBe(5);
    expect(r.spec.minutes).toBe(1);
    expect(r.spec.test).toBe('a');
    expect(r.spec.lint).toBeNull();
    expect(r.spec.style).toBe(false);
    const w = r.warnings.join('\n');
    expect(w).toMatch(/tries is kept between 1 and 5, so 99 counts as 5/);
    expect(w).toMatch(/"test" is given twice/);
    expect(w).toMatch(/"banana" isn't something/);
    expect(w).toMatch(/isn't "name: value"/);
    expect(w).toMatch(/lint command is longer/);
    expect(w).toMatch(/style is yes or no/);
  });

  it('refuses a command with a control character', () => {
    const r = parseDone('test: echo \u0007 hi');
    expect(r.spec.test).toBeNull();
    expect(r.warnings[0]).toMatch(/control character/);
  });

  it('compares two specs by what they say', () => {
    const a = parseDone('test: npm test\ntries: 3').spec;
    expect(sameSpec(a, parseDone('tries: 3\n- test: npm test').spec)).toBe(true);
    expect(sameSpec(a, parseDone('test: npm test -- --all').spec)).toBe(false);
    expect(formatSpec(a)).toContain('test: npm test');
  });
});
