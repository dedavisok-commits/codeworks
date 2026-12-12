import { describe, it, expect } from 'vitest';
import { runErrorForTests, DUMP_MS, LOAD_MS } from '../../src/services/databases.js';

// A database run that is stopped says the limit it really had: a query's 10 seconds, a copy's 5 minutes, a put-back's
// 10 minutes. Advice about rows and columns belongs to a query, never to a put-back.

const run = (o: { timedOut?: boolean; tooBig?: boolean }) => ({ code: null, stdout: '', stderr: '', timedOut: !!o.timedOut, tooBig: !!o.tooBig });

describe('a stopped run says its own limit', () => {
  it('a query stopped at its limit says 10 seconds, and too much output asks for fewer rows', () => {
    expect(runErrorForTests(run({ timedOut: true }), 'query').message).toBe('The query took over 10 seconds and was stopped.');
    expect(runErrorForTests(run({ tooBig: true }), 'query').message).toMatch(/Ask for fewer rows or columns\.$/);
  });

  it('a copy stopped at its limit says 5 minutes', () => {
    const e = runErrorForTests(run({ timedOut: true }), 'copy', { limitMs: DUMP_MS });
    expect(e.message).toBe('The copy took over 5 minutes and was stopped.');
    expect(e.statusCode).toBe(408);
  });

  it('a put-back stopped at its limit says 10 minutes, and too much output gives no advice about rows', () => {
    expect(runErrorForTests(run({ timedOut: true }), 'put-back', { limitMs: LOAD_MS }).message).toBe('The put-back took over 10 minutes and was stopped.');
    const big = runErrorForTests(run({ tooBig: true }), 'put-back', { limitMs: LOAD_MS, tooBigAdvice: '' });
    expect(big.statusCode).toBe(413);
    expect(big.message).toBe('The put-back gave over 8 MB of output, so it was stopped.');
  });
});
