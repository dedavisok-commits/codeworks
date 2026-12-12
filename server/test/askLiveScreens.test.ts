import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseAsk, askMatches, askIsAbout, type AskQuestion } from '../src/lib/prompt.js';

// Real screens captured from Claude Code 2.1.311 on 2026-10-26 (a throwaway haiku session in a private tmux, at the
// widths and heights named in each file). The same fixtures are read by web/src/win/parts/options.ask.test.ts, which
// also checks that the web copy of the parser reads every one the same way.
const dir = path.join(import.meta.dirname, 'fixtures', 'ask-live');
const live = (name: string) => fs.readFileSync(path.join(dir, `${name}.txt`), 'utf8');
const opts = (...l: string[]) => l.map((label) => ({ label, description: label }));
const COLOR: AskQuestion = { question: 'Which color do you prefer?', header: 'Color', options: opts('Red', 'Green', 'Blue') };
const SIDES: AskQuestion = { question: 'Which sides do you want?', header: 'Sides', options: opts('Fries', 'Salad', 'Soup'), multiSelect: true };
const LAYOUT: AskQuestion = { question: 'Which layout?', header: 'Layout', options: opts('Left', 'Right', 'Top') };
const CHART: AskQuestion = { question: 'Which chart should the weather page open with? (each one works on phones)', header: 'Chart', options: opts('hourly-temperature', 'rain-chance-bars', 'wind-direction-rose', 'uv-index') };

describe('the hint line wraps in a narrow terminal', () => {
  it('"Type something." selected at 72 and 80 columns: read in full (the card failed here)', () => {
    for (const name of ['w72-type-wrapped', 'w80-type-wrapped']) {
      const a = parseAsk(live(name))!;
      expect(a, name).not.toBeNull();
      expect(a, name).toMatchObject({ kind: 'question', question: 'Which color do you prefer?', cursor: 4, scrolled: false, preview: false });
      expect(a.other, name).toEqual({ n: 4, label: '', checked: null });
      expect(askMatches(a, COLOR), name).toBe(true);
    }
    // The typed text shows on the free-text row.
    expect(parseAsk(live('w72-typed-text'))!.other).toEqual({ n: 4, label: 'teal green', checked: null });
  });

  it('a multi-question hint wraps below ~61 columns (55 here); a sketches hint below ~91 (72 and 80 here)', () => {
    expect(askMatches(parseAsk(live('w55-multi-wrapped')), COLOR)).toBe(true);
    for (const name of ['w72-preview-wrapped', 'w80-preview-wrapped', 'w72-preview-notes-open']) {
      const a = parseAsk(live(name))!;
      expect(a, name).toMatchObject({ preview: true, other: null });
      expect(askMatches(a, LAYOUT), name).toBe(true);
    }
  });

  it('a several-choice question that is not the last has a "Next" row, not "Submit"', () => {
    for (const name of ['multi-next-row', 'w72-multi-next']) {
      const a = parseAsk(live(name))!;
      expect(a, name).toMatchObject({ multi: true, cursor: 'submit' });
      expect(a.other, name).toEqual({ n: 4, label: '', checked: false });
      expect(askMatches(a, SIDES), name).toBe(true);
    }
  });

  it('"Chat about this" with the highlight on it', () => {
    expect(parseAsk(live('w72-on-chat'))!.cursor).toBe('chat');
  });
});

describe('Claude Code scrolls the option list in a short terminal (16 rows)', () => {
  it('"↓ 4." with later rows out of sight is a scrolled list: it can\'t be read as complete', () => {
    const a = parseAsk(live('r16-scrolled-top'))!;
    expect(a).toMatchObject({ kind: 'question', scrolled: true, other: null, cursor: 1 });
    expect(a.options.map((o) => o.label)).toEqual(['hourly-temperature', 'rain-chance-bars', 'wind-direction-rose', 'uv-index']);
    expect(askMatches(a, CHART)).toBe(false); // not ready...
    expect(a.tabs.some((t) => t.answered)).toBe(false); // ...and not part-answered
  });

  it('the highlight on the last visible option hides the ↓ marker: the gap before "6. Chat about this" gives it away', () => {
    const a = parseAsk(live('r16-last-option'))!;
    expect(a).toMatchObject({ scrolled: true, cursor: 4 });
    expect(askMatches(a, CHART)).toBe(false);
  });

  it('scrolled down ("↑ 2.") the list starts past option 1', () => {
    for (const name of ['r16-scrolled-type', 'r16-scrolled-chat']) {
      const a = parseAsk(live(name))!;
      expect(a, name).toMatchObject({ scrolled: true, other: null });
      expect(a.options[0].n, name).toBe(2);
      expect(askMatches(a, CHART), name).toBe(false);
    }
    expect(parseAsk(live('r16-scrolled-chat'))!.cursor).toBe('chat');
  });
});

describe('the review', () => {
  it('after sketches with notes it shows the labels alone (no notes)', () => {
    const r = parseAsk(live('review-4'))!;
    expect(r.kind).toBe('review');
    expect(r.unanswered).toBe(false);
    expect(r.review).toEqual([
      { question: 'Which layout?', answer: 'Right' }, { question: 'Which color do you prefer?', answer: 'Red' },
      { question: 'Which sides do you want?', answer: 'Fries' }, { question: 'Which theme?', answer: 'Dark' },
    ]);
  });

  it('"⚠ You have not answered all questions" is read as a warning, not an answer', () => {
    const r = parseAsk(live('w72-review-unanswered'))!;
    expect(r.unanswered).toBe(true);
    expect(r.review.map((x) => x.question)).toEqual(['Which layout?', 'Which color do you prefer?', 'Which theme?']);
  });
});

describe('askIsAbout: Esc is safe on Claude\'s picker for these questions however far it got', () => {
  it('a part-answered, scrolled, wrapped or typed-in picker is about its question; another question or nothing is not', () => {
    const qs = [LAYOUT, COLOR, SIDES, CHART];
    for (const name of ['w72-typed-text', 'r16-scrolled-top', 'r16-scrolled-chat', 'w72-preview-notes-open', 'w55-multi-wrapped']) {
      expect(askIsAbout(parseAsk(live(name)), qs), name).toBe(true);
    }
    expect(askIsAbout(parseAsk(live('review-4')), [LAYOUT, COLOR, SIDES, { question: 'Which theme?', options: opts('Dark', 'Light') }])).toBe(true);
    expect(askIsAbout(parseAsk(live('review-4')), [LAYOUT])).toBe(false);
    expect(askIsAbout(parseAsk(live('w72-typed-text')), [LAYOUT])).toBe(false);
    expect(askIsAbout(null, qs)).toBe(false);
  });
});
