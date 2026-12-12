import { describe, expect, it } from 'vitest';
import { MIN_PASSWORD, passwordProblem } from './index';

describe('Settings › Change password', () => {
  it('takes 12 characters or more, in the server\'s own words', () => {
    expect(MIN_PASSWORD).toBe(12);
    expect(passwordProblem('elevenchars', '')).toBe('New password must be at least 12 characters');
    expect(passwordProblem('twelve-chars', '')).toBe('');
    expect(passwordProblem('twelve-chars', 'twelve-charz')).toBe('Passwords do not match');
    expect(passwordProblem('twelve-chars', 'twelve-chars')).toBe('');
    expect(passwordProblem('', '')).toBe('');
  });
});
