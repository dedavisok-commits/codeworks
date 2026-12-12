import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseAsk, askIsAbout, type AskQuestion } from '../src/lib/prompt.js';
import { driveAsk, submitReview, askReviewItems, askReviewShows } from '../src/routes/v2.js';
import { FakeAskPicker } from './helpers/fakeAskPicker.js';

// Claude Code 2.1.330 (2026-11-23) changed the review after the last question: no "Ready to submit your answers?" line,
// "⚠ Some questions are unanswered", and a several-choice item with a comma drawn in double quotes. The parser read
// "❯ 1. Submit answers 2. Cancel" into the last answer, so every card with two or more questions stopped with "Claude's
// review doesn't match what you picked, so it was NOT submitted" although the owner had only clicked options.
// Fixtures: real screens from a throwaway haiku session in a private tmux, 100 x 40 (and 72 columns), cut to the picker.
const live = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'ask-live', `${name}.txt`), 'utf8');
const opts = (...l: string[]) => l.map((label) => ({ label, description: label }));
const LONG: AskQuestion = { question: 'This is a deliberately long question for the review screen, written so that it wraps onto a second line when the terminal is one hundred columns wide?', header: 'Long', options: opts('Yes, wrap it (Recommended)', 'No') };
const SIDES: AskQuestion = { question: 'Which sides do you want?', header: 'Sides', multiSelect: true, options: opts('Fries', 'Salad, with dressing', 'Soup') };
const SIZE: AskQuestion = { question: 'Which size?', header: 'Size', options: opts('Small', 'Large') };
const TOPPINGS: AskQuestion = { question: 'Which toppings do you want?', header: 'Toppings', multiSelect: true, options: opts('Cheese and ham', 'Olives; black', 'Plain') };
const TYPED = 'Medium, please,  and "not too big" either; this typed answer is long enough that it wraps on the review screen as well';

describe('Claude Code 2.1.330 review screens', () => {
  it('reads every answer without the Submit answers / Cancel rows (100 and 72 columns)', () => {
    for (const name of ['v330-review-full', 'v330-review-w72']) {
      const s = parseAsk(live(name))!;
      expect(s, name).toMatchObject({ kind: 'review', unanswered: false });
      expect(s.review, name).toEqual([
        { question: LONG.question, answer: 'Yes, wrap it (Recommended)' },
        { question: SIDES.question, answer: 'Fries, "Salad, with dressing"' },
        { question: SIZE.question, answer: TYPED }, // its wrapped line joined with one space; the double space typed stays
      ]);
      expect(askIsAbout(s, [LONG, SIDES, SIZE]), name).toBe(true);
    }
  });

  it('"⚠ Some questions are unanswered" is the warning, and only the answered questions are listed', () => {
    const s = parseAsk(live('v330-review-unanswered'))!;
    expect(s).toMatchObject({ kind: 'review', unanswered: true });
    expect(s.review).toEqual([
      { question: LONG.question, answer: 'Yes, wrap it (Recommended)' },
      { question: SIDES.question, answer: 'Fries, "Salad, with dressing"' },
    ]);
  });

  it('a blank line inside a later question (a second paragraph) does not end the list; only one under an answer does', () => {
    const text = ['Review your answers', '', ' ● First?', '   → Yes', ' │ ● Para one.', ' │', ' │   Para two?', '   → No', '', '❯ 1. Submit answers', '  2. Cancel'].join('\n');
    expect(parseAsk(text)!.review).toEqual([{ question: 'First?', answer: 'Yes' }, { question: 'Para one. Para two?', answer: 'No' }]);
  });

  it('a lone several-choice question: only an item with a comma is quoted', () => {
    expect(parseAsk(live('v330-review-multi-quoted'))!.review).toEqual([{ question: TOPPINGS.question, answer: 'Cheese and ham, Olives; black, Plain, "extra, crispy"' }]);
  });

  it('each live review matches the answers that were given', () => {
    const full = parseAsk(live('v330-review-full'))!.review;
    expect(askReviewShows(full[0].answer, LONG, { picks: [0] })).toBe(true);
    expect(askReviewShows(full[1].answer, SIDES, { picks: [0, 1] })).toBe(true);
    expect(askReviewShows(full[2].answer, SIZE, { picks: [], other: TYPED })).toBe(true);
    const multi = parseAsk(live('v330-review-multi-quoted'))!.review;
    expect(askReviewShows(multi[0].answer, TOPPINGS, { picks: [0, 1, 2], other: 'extra, crispy' })).toBe(true);
    // ...and not other answers.
    expect(askReviewShows(full[0].answer, LONG, { picks: [1] })).toBe(false);
    expect(askReviewShows(full[1].answer, SIDES, { picks: [0] })).toBe(false);
    expect(askReviewShows(full[1].answer, SIDES, { picks: [0, 2] })).toBe(false);
    expect(askReviewShows(multi[0].answer, TOPPINGS, { picks: [0, 1, 2], other: 'extra crispy' })).toBe(false);
  });

  it('2.1.330 quotes are not read loosely: items that only add up to the same words are no match', () => {
    const RGB: AskQuestion = { question: 'Colors?', multiSelect: true, options: opts('Red', 'Blue', 'Green') };
    // Red and Blue ticked with "Green" typed is drawn `Red, Blue, Green`; Red with "Blue, Green" typed would be `Red, "Blue, Green"`.
    expect(askReviewShows('Red, Blue, Green', RGB, { picks: [0], other: 'Blue, Green' })).toBe(false);
    expect(askReviewShows('Red, "Blue, Green"', RGB, { picks: [0], other: 'Blue, Green' })).toBe(true);
    const XY: AskQuestion = { question: 'Which?', multiSelect: true, options: opts('X, Y', 'X', 'Y') };
    expect(askReviewShows('X, Y', XY, { picks: [0] })).toBe(false);
    expect(askReviewShows('"X, Y"', XY, { picks: [0] })).toBe(true);
    expect(askReviewShows('X, Y', XY, { picks: [1, 2] })).toBe(true);
    // The 2.1.311 review quotes nothing, so there the words are all there is to go on (as before).
    expect(askReviewShows('Red, Blue, Green', RGB, { picks: [0, 1], other: 'Green' }, true)).toBe(true);
  });

  it('a one-choice answer is drawn whole, commas and all (quoted only when it starts or ends with a quote)', () => {
    const N: AskQuestion = { question: 'How many?', options: opts('Not sure: plan for 5,000 (Recommended)', 'Under 2,000') };
    expect(askReviewShows('Not sure: plan for 5,000 (Recommended)', N, { picks: [0] })).toBe(true);
    expect(askReviewShows('Under 2,000', N, { picks: [0] })).toBe(false);
    expect(askReviewShows('"quoted" words', N, { picks: [], other: '"quoted" words' })).toBe(true);
    // Never quoted: a quoted one-choice answer on screen is that text, quotes and all.
    expect(askReviewShows('"X"', { question: 'Q?', options: opts('X', '"X"') }, { picks: [0] })).toBe(false);
    expect(askReviewShows('"X"', { question: 'Q?', options: opts('X', '"X"') }, { picks: [1] })).toBe(true);
  });

  it('live: a several-choice item that starts with a quote is quoted, one ending in "…" is not; one-choice answers never are', () => {
    const ONE: AskQuestion = { question: 'Which one?', options: opts('"Quoted" start', 'Wait…') };
    const MANY: AskQuestion = { question: 'Which many?', multiSelect: true, options: opts('"Quoted" start', 'Wait…', 'Plain') };
    const TYPEDQ: AskQuestion = { question: 'Which typed?', options: opts('Small', 'Large') };
    const r = parseAsk(live('v330-review-quotes'))!.review;
    expect(r.map((x) => x.answer)).toEqual(['"Quoted" start', '"\\"Quoted\\" start", Wait…, "say \\"hi\\", c:\\\\x"', '"quoted" words']);
    expect(askReviewShows(r[0].answer, ONE, { picks: [0] })).toBe(true);
    expect(askReviewShows(r[1].answer, MANY, { picks: [0, 1], other: 'say "hi", c:\\x' })).toBe(true);
    expect(askReviewShows(r[2].answer, TYPEDQ, { picks: [], other: '"quoted" words' })).toBe(true);
    expect(askReviewShows(r[1].answer, MANY, { picks: [0, 1], other: 'say "hi", c:x' })).toBe(false);
    expect(askReviewShows(r[1].answer, MANY, { picks: [0, 2], other: 'say "hi", c:\\x' })).toBe(false);
    // An item quoted where the rule puts no quote is no match: `"X", Y` is not the picks X and Y.
    const XY: AskQuestion = { question: 'Q?', multiSelect: true, options: opts('X', 'Y', '"X"') };
    expect(askReviewShows('"X", Y', XY, { picks: [0, 1] })).toBe(false);
    expect(askReviewShows('X, Y', XY, { picks: [0, 1] })).toBe(true);
  });
});

describe('askReviewItems', () => {
  it('splits on ", " outside double quotes and reads each quoted item as a JSON string', () => {
    expect(askReviewItems('Fries, "Salad, with dressing"')).toEqual(['Fries', 'Salad, with dressing']);
    expect(askReviewItems('"a \\"b\\", c", d')).toEqual(['a "b", c', 'd']);
    expect(askReviewItems('Green')).toEqual(['Green']);
    expect(askReviewItems('')).toEqual(['']);
  });
  it('an unclosed quote or text right after a closing quote is no split at all', () => {
    expect(askReviewItems('"Salad, with')).toBeNull();
    expect(askReviewItems('"a"b, c')).toBeNull();
  });
});

describe('the question card drives Claude Code 2.1.330 through to Submit answers', () => {
  it('two long one-choice questions (the shape of the cards that failed): submitted, nothing left on the review', async () => {
    const A: AskQuestion = { question: 'About how many cars a day pass one site on these roads? It sets the monthly cost and the daily spending cap for the whole thing.', header: 'Traffic', options: opts('Not sure: plan for 5,000 (Recommended)', 'Under 2,000', '2,000 to 5,000') };
    const B: AskQuestion = { question: 'How long should the app keep pictures and records?', header: 'Keep for', options: opts('Records forever, pictures 1 year (Recommended)', 'Everything forever') };
    const p = new FakeAskPicker([A, B], { cols: 100, rows: 40 });
    const r = await driveAsk(p, [A, B], [{ picks: [0] }, { picks: [1] }]);
    expect(r).toEqual({ ok: true });
    expect(p.state).toBe('submitted');
    expect(p.sent.at(-1)).toBe('1');
  });

  it('a several-choice answer with a comma in a label and typed words with commas', async () => {
    const p = new FakeAskPicker([LONG, SIDES, SIZE], { cols: 100, rows: 40 });
    const r = await driveAsk(p, [LONG, SIDES, SIZE], [{ picks: [0] }, { picks: [0, 1], other: 'garlic, bread' }, { picks: [], other: 'Medium, please' }]);
    expect(r).toEqual({ ok: true });
    expect(p.state).toBe('submitted');
    expect(p.answers[1]).toBe('Fries, "Salad, with dressing", "garlic, bread"');
  });

  it('a real mismatch is still refused: the review shows something else than was picked', async () => {
    const p = new FakeAskPicker([SIZE, SIDES], { cols: 100, rows: 40 });
    const keys = p.keys.bind(p);
    p.keys = async (k) => { await keys(k); if (p.state === 'review') p.answers[1] = 'Soup'; };
    const r = await driveAsk(p, [SIZE, SIDES], [{ picks: [1] }, { picks: [0] }]);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("doesn't match what you picked") });
    expect(p.state).toBe('review');
  });

  it("the card's own Submit answers on a 2.1.330 review", async () => {
    const p = new FakeAskPicker([SIZE, SIDES], { cols: 100, rows: 40 });
    await driveAsk(p, [SIZE, SIDES], [{ picks: [0] }, { picks: [2] }], { step: true });
    await driveAsk(p, [SIDES], [{ picks: [2] }], { step: true });
    const shown = parseAsk(await p.screen())!;
    expect(shown.review).toEqual([{ question: SIZE.question, answer: 'Small' }, { question: SIDES.question, answer: 'Soup' }]);
    expect(await submitReview(p, shown.review)).toEqual({ ok: true });
    expect(p.state).toBe('submitted');
  });

  it('the older review (2.1.311, "Ready to submit your answers?") still goes through', async () => {
    const p = new FakeAskPicker([SIZE, SIDES], { cols: 100, rows: 40 }, { review: '2.1.311' });
    expect(await driveAsk(p, [SIZE, SIDES], [{ picks: [1] }, { picks: [0, 1] }])).toEqual({ ok: true });
    expect(p.state).toBe('submitted');
  });
});
