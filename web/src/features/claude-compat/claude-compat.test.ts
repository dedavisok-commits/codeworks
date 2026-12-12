import { describe, expect, it } from 'vitest';
import { isCompat, warningsFor, type Compat } from './text';

// The words of the compatibility warning. It says what was tested and what is installed; never that a newer one is broken.
const base: Compat = { installed: '2.1.316', tested: '2.1.316', testedOn: '2026-11-01', expires: '2026-12-15', channel: 'stable', state: 'tested', expired: false, source: 'shipped' };

describe('the warning', () => {
  it('nothing to say when the installed version is the tested one, an older one or unknown', () => {
    expect(warningsFor(null)).toEqual([]);
    expect(warningsFor(base)).toEqual([]);
    expect(warningsFor({ ...base, installed: '2.1.200', state: 'older' })).toEqual([]);
    expect(warningsFor({ ...base, installed: null, state: 'unknown' })).toEqual([]);
  });

  it('a newer one is "not tested yet", with both versions and the day, and no claim that it is broken', () => {
    const [w] = warningsFor({ ...base, installed: '2.1.320', state: 'newer' });
    expect(w.text).toBe("Claude Code 2.1.320 isn't tested yet");
    expect(w.key).toBe('claude-compat:newer:2.1.320');
    expect(w.detail).toContain('tested with Claude Code 2.1.316');
    expect(w.detail).toContain('2026-11-01');
    expect(w.detail).toContain('has 2.1.320');
    expect(w.detail).not.toMatch(/broken|will fail|incompatible/i);
  });

  it('a date that has passed has its own warning, and both can show; a new version has its own key (it shows again)', () => {
    const both = warningsFor({ ...base, installed: '2.1.320', state: 'newer', expired: true });
    expect(both.map((w) => w.text)).toEqual(["Claude Code 2.1.320 isn't tested yet", 'The tested Claude Code version is out of date']);
    expect(warningsFor({ ...base, expired: true })[0].key).toBe('claude-compat:expired:2026-12-15');
    expect(warningsFor({ ...base, installed: '2.1.321', state: 'newer' })[0].key).not.toBe(both[0].key);
  });

  it('a tested-version file that was ignored has its own warning, with the reason', () => {
    const problem = 'The tested version you passed was ignored, so nothing will be installed from it: it is damaged.';
    const [w] = warningsFor({ ...base, problem });
    expect(w.text).toBe('The tested version you passed was ignored');
    expect(w.detail).toBe(problem);
  });

  it('only an answer shaped like one is used', () => {
    expect(isCompat(base)).toBe(true);
    for (const bad of [null, 'x', {}, { ...base, state: 'weird' }, { ...base, tested: 5 }, { ...base, expired: 'no' }]) expect(isCompat(bad)).toBe(false);
  });
});
