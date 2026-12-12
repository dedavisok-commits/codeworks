import { describe, it, expect } from 'vitest';
import { redactThenCut } from '../src/lib/redactCut.js';
import { maskText } from '../src/features/work-journal/record.js';
import { cleanInput } from '../src/features/decision-log/store.js';

// lib/redactCut.ts: text is masked first and cut after, so a secret straddling the cut leaves no piece of itself. Both
// features that cut text (the work journal, the decision log) use it.
// cd server && NODE_ENV=test npx vitest run test/redactCut.test.ts

const KEY = ['sk', 'ant', 'api03', 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz'].join('-');
const FILLER = 'the plain words that come before it '; // 36 characters

describe('redactThenCut', () => {
  it('a key straddling the cut, at every offset, leaves no piece of itself (one line and several)', () => {
    for (const mode of ['drop', 'ellipsis'] as const) {
      for (let pad = 0; pad < 40; pad += 3) {
        const text = `${'a'.repeat(pad)} ${FILLER.repeat(3)}${KEY} and the words after it`;
        for (const max of [100, 110, 120, 130, 140]) {
          const r = redactThenCut(text, max, { lineCut: mode });
          expect(r.text, `${mode} pad ${pad} max ${max}`).not.toMatch(/sk-|api03|Ab3dEf/);
          expect(r.stillSecret).toBe(false);
        }
      }
    }
    const lines = ['intro line', ...Array.from({ length: 8 }, () => FILLER), `use ${KEY} here`, 'last'].join('\n');
    for (const max of [120, 200, 300, 380, 400]) expect(redactThenCut(lines, max).text, `max ${max}`).not.toMatch(/sk-|api03/);
  });

  it('cuts on a line boundary and says so; an oversize single line is dropped or cut inside, as asked', () => {
    const t = 'one\ntwo\nthree\nfour';
    expect(redactThenCut(t, 9, { mark: '[more]' })).toMatchObject({ text: 'one\ntwo\n[more]', cut: true });
    expect(redactThenCut(t, 100)).toMatchObject({ text: t, cut: false });
    const long = 'word '.repeat(100).trim();
    expect(redactThenCut(long, 50, { mark: '[more]' }).text).toBe('[more]');
    const e = redactThenCut(long, 50, { lineCut: 'ellipsis' }).text;
    expect(e.length).toBeLessThanOrEqual(50);
    expect(e.endsWith('…')).toBe(true);
  });

  it('runs `pre` first, bounds a very long text at a whole line, and reports a hidden line', () => {
    const r = redactThenCut('see https://x.org/p?token=abc\nnext', 100, { pre: (s) => s.replace(/\?\S*/, '') });
    expect(r.text).toBe('see https://x.org/p\nnext');
    const huge = Array.from({ length: 400 }, (_, i) => `line number ${i} of the text`).join('\n');
    const b = redactThenCut(huge, 100);
    expect(b.cut).toBe(true);
    expect(b.text.length).toBeLessThan(140);
    expect(redactThenCut('a plain line\nHunter2!xq9', 100).hiddenLine).toBe(true);
    expect(redactThenCut('password: bcrypt or argon2?', 100)).toMatchObject({ text: 'password: •••• or argon2?', hiddenLine: false, stillSecret: false });
  });
});

describe('the two features that cut text', () => {
  it('the work journal masks before it cuts: a key straddling its cut, or its bound, never shows', () => {
    for (const max of [60, 80, 100, 120]) {
      const t = maskText(`${FILLER.repeat(2)}${KEY}\nlater line`, max);
      expect(t, `max ${max}`).not.toMatch(/sk-|api03|Ab3dEf/);
    }
    // The key's line starts just inside the bound (four times the cap) and runs across it.
    const before = Array.from({ length: 10 }, (_, i) => `a line of plain text number ${i}`).join('\n');
    const t = maskText(`${before}\n${'y '.repeat(20)}${KEY}\nafter`, 50);
    expect(t).not.toMatch(/sk-|api03|Ab3dEf/);
    expect(t).toMatch(/left out of the journal\]$/);
  });
  it('the decision log masks before it cuts: a key straddling the cut of a question, an answer or an option never shows', () => {
    for (const pad of [3, 6, 9, 12, 15]) {
      const q = `${FILLER.repeat(pad)}${KEY} afterwards`;
      const c = cleanInput({ question: q, answer: `${FILLER.repeat(pad + 5)}${KEY} afterwards`, options: [{ label: `${FILLER.repeat(pad)}${KEY}`, description: q }] });
      expect(JSON.stringify(c), `pad ${pad}`).not.toMatch(/sk-|api03|Ab3dEf/);
    }
  });
});
