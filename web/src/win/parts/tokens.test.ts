import { describe, it, expect } from 'vitest';
import { fmtTokens, fmtUntil, fmtResetAt } from './tokens';

describe('token and reset formatting', () => {
  it('formats token counts', () => {
    expect(fmtTokens(0)).toBe('0');
    expect(fmtTokens(950)).toBe('950');
    expect(fmtTokens(1_234)).toBe('1.2K');
    expect(fmtTokens(45_600)).toBe('46K');
    expect(fmtTokens(5_400_000)).toBe('5.4M');
    expect(fmtTokens(580_012_345)).toBe('580M');
    expect(fmtTokens(2_128_300_000)).toBe('2.13B');
  });
  it('formats countdowns', () => {
    expect(fmtUntil(10_000)).toBe('now');
    expect(fmtUntil(47 * 60_000)).toBe('in 47m');
    expect(fmtUntil((5 * 60 + 12) * 60_000)).toBe('in 5h 12m');
    expect(fmtUntil(3 * 3_600_000)).toBe('in 3h');
    expect(fmtUntil((5 * 24 + 7) * 3_600_000)).toBe('in 5d 7h');
  });
  it('formats reset moments relative to today', () => {
    const now = new Date(2026, 9, 10, 12, 20);
    expect(fmtResetAt(new Date(2026, 9, 10, 13, 10), now)).toMatch(/^1:10\s?PM$/);
    expect(fmtResetAt(new Date(2026, 9, 11, 9, 0), now)).toMatch(/^Tomorrow 9:00\s?AM$/);
    expect(fmtResetAt(new Date(2026, 9, 15, 21, 0), now)).toMatch(/Oct 15, 9:00\s?PM$/);
  });
});
