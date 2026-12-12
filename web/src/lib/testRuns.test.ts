import { describe, it, expect, afterEach } from 'vitest';
import { forYou, isTestBrowser } from './testRuns';

// What is meant for the owner leaves out the sessions the server marks test (CodeWorks' own automatic tests started them);
// the test browser (localStorage cw-e2e = 1) gets every session, as before.
const mine = { id: 'm', test: undefined };
const e2e = { id: 'e', test: true };

afterEach(() => localStorage.clear());

describe('forYou', () => {
  it('leaves out the test sessions and keeps the order of the rest', () => {
    const a: { id: string; test?: boolean } = { id: 'a' }, b: { id: string; test?: boolean } = { id: 'b' };
    expect(forYou([a, e2e, b, mine])).toEqual([a, b, mine]);
  });
  it('hands back the same list when there is no test session in it', () => {
    const list = [mine, { id: 'x', test: false }];
    expect(forYou(list)).toBe(list);
  });
  it('the test browser gets the list unchanged', () => {
    localStorage.setItem('cw-e2e', '1');
    expect(isTestBrowser()).toBe(true);
    const list = [mine, e2e];
    expect(forYou(list)).toBe(list);
  });
  it('only cw-e2e = 1 makes a test browser', () => {
    expect(isTestBrowser()).toBe(false);
    localStorage.setItem('cw-e2e', '0');
    expect(isTestBrowser()).toBe(false);
    expect(forYou([mine, e2e])).toEqual([mine]);
  });
});
