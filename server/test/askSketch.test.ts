import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseAsk, askMatches, type AskQuestion } from '../src/lib/prompt.js';
import { driveAsk, cancelAsk, validateAsk, askAnswerText, type TuiIO } from '../src/routes/v2.js';
import { FakeAskPicker } from './helpers/fakeAskPicker.js';

// a question whose options had sketches (AskUserQuestion "preview") hung in the Conversation
// window. Claude Code draws that picker differently: each sketch beside the option list (so option rows carry a slice
// of it), no "Type something." row, and "n to add notes" in the hint. Captured from a real haiku session.
//
// Claude Code 2.1.311 (probe sessions, 2026-10-26): on such a question a number key only MOVES the ❯ highlight and Enter
// picks. An earlier version of this file assumed a number key picks, which is why the card failed on every sketch
// question for the owner. FakeAskPicker (helpers/) now follows the real rule; the screens below are real captures.
const SCREEN = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'ask-preview-screen.txt'), 'utf8');
const live = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'ask-live', `${name}.txt`), 'utf8');
const Q: AskQuestion = { question: 'Which layout?', header: 'Layout', options: [{ label: 'Left', description: 'x' }, { label: 'Right', description: 'y' }] };

const sk = (label: string, preview: string) => ({ label, description: label, preview });
const LAYOUT: AskQuestion = { question: 'Which layout?', header: 'Layout', options: [sk('Left', '+--+--+\n|a |b |\n+--+--+'), sk('Right', '+--+--+\n|b |a |\n+--+--+'), sk('Top', '+-----+\n| bar |\n+-----+')] };
const THEME: AskQuestion = { question: 'Which theme?', header: 'Theme', options: [sk('Dark', '[###]'), sk('Light', '[   ]')] };
const opts = (...l: string[]) => l.map((label) => ({ label, description: label }));
const COLOR: AskQuestion = { question: 'Which color do you prefer?', header: 'Color', options: opts('Red', 'Green', 'Blue') };
const SIDES: AskQuestion = { question: 'Which sides do you want?', header: 'Sides', options: opts('Fries', 'Salad', 'Soup'), multiSelect: true };

describe('a question with sketches: how the screen reads', () => {
  it('reads as its options only: labels without the sketch, no own-words row', () => {
    const a = parseAsk(SCREEN)!;
    expect(a).toMatchObject({ kind: 'question', question: 'Which layout?', other: null, multi: false, cursor: 1, preview: true, scrolled: false });
    expect(a.options.map((o) => o.label)).toEqual(['Left', 'Right']);
    expect(askMatches(a, Q)).toBe(true);
  });

  it('real 2.1.311 captures: the highlight, "Chat about this" (the ❯ stays on the last option too) and the notes box', () => {
    expect(parseAsk(live('preview-165'))).toMatchObject({ cursor: 1, preview: true, notes: { editing: false, text: '' } });
    expect(parseAsk(live('preview-after-3'))!.cursor).toBe(3); // a number key moved the highlight, nothing else
    const chat = parseAsk(live('preview-on-chat'))!;
    expect(chat.cursor).toBe('chat'); // the screen draws ❯ on option 3 as well; reading it as 3 would let Enter choose Chat
    expect(parseAsk(live('preview-notes-open'))!.notes).toEqual({ editing: true, text: '' });
    expect(parseAsk(live('preview-notes-typed'))!.notes).toEqual({ editing: true, text: 'make the bar blue please' });
  });
});

describe('driveAsk on a question with sketches (Enter picks; a number key only moves the highlight)', () => {
  it('moves the highlight with the number key, then Enter', async () => {
    const t = new FakeAskPicker([LAYOUT]);
    expect(await driveAsk(t, [LAYOUT], [{ picks: [1] }])).toEqual({ ok: true });
    expect(t.sent).toEqual(['2', 'Enter']);
    expect(t.answers).toEqual(['Right']);
    expect(t.state).toBe('submitted');
  });

  it('the first option is already highlighted: just Enter', async () => {
    const t = new FakeAskPicker([LAYOUT]);
    expect(await driveAsk(t, [LAYOUT], [{ picks: [0] }])).toEqual({ ok: true });
    expect(t.sent).toEqual(['Enter']);
  });

  it('notes: the option, n, the notes pasted, Enter (which keeps them with the pick)', async () => {
    const t = new FakeAskPicker([LAYOUT]);
    expect(await driveAsk(t, [LAYOUT], [{ picks: [2], notes: 'make the bar blue please' }])).toEqual({ ok: true });
    expect(t.sent).toEqual(['3', 'n', 'paste:make the bar blue please', 'Enter']);
    expect(t.answers).toEqual(['Top']);
    expect(t.notes).toEqual(['make the bar blue please']);
  });

  it('notes on the option that is already highlighted: step off it and back on first (Claude Code keeps notes only with an option the highlight moved onto)', async () => {
    const first = new FakeAskPicker([LAYOUT]);
    expect(await driveAsk(first, [LAYOUT], [{ picks: [0], notes: 'x' }])).toEqual({ ok: true });
    expect(first.sent).toEqual(['Down', 'Up', 'n', 'paste:x', 'Enter']);
    expect(first.answers).toEqual(['Left']); // not "(notes only)", which is what Enter gives from the untouched first option
    const last = new FakeAskPicker([LAYOUT]);
    last.cursor = 3;
    expect(await driveAsk(last, [LAYOUT], [{ picks: [2], notes: 'y' }])).toEqual({ ok: true });
    expect(last.sent).toEqual(['Up', 'Down', 'n', 'paste:y', 'Enter']);
    expect(last.answers).toEqual(['Top']);
    // Without notes the highlight alone is enough: Enter picks it.
    const plain = new FakeAskPicker([LAYOUT]);
    await driveAsk(plain, [LAYOUT], [{ picks: [0] }]);
    expect(plain.answers).toEqual(['Left']);
  });

  it('several questions: sketches, a normal pick and a several-choice one (Next row), then the review (no notes in it)', async () => {
    const qs = [LAYOUT, COLOR, SIDES, THEME];
    const t = new FakeAskPicker(qs);
    const r = await driveAsk(t, qs, [{ picks: [1], notes: 'bar should be blue' }, { picks: [2] }, { picks: [0, 2] }, { picks: [1] }]);
    expect(r).toEqual({ ok: true });
    expect(t.state).toBe('submitted');
    expect(t.answers).toEqual(['Right', 'Blue', 'Fries, Soup', 'Light']);
    expect(t.notes[0]).toBe('bar should be blue');
    expect(t.sent).toEqual(['2', 'n', 'paste:bar should be blue', 'Enter', '3', '1', '3', 'Down', 'Down', 'Down', 'Down', 'Enter', '2', 'Enter', '1']);
  });

  it('never presses Enter while the highlight is not verifiably on the wanted option', async () => {
    // A terminal that ignores the number key (as 2.1.296 did not): the highlight never reaches option 2.
    const t = new FakeAskPicker([LAYOUT], undefined, { ignoreNumbers: true });
    const r = await driveAsk(t, [LAYOUT], [{ picks: [1] }]);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain("couldn't move the highlight to option 2 (Right)");
    expect(t.sent).toEqual(['2']);
    expect(t.state).toBe('question');
    // Highlight resting on "Chat about this" (the screen still draws ❯ on the last option): not read as that option.
    const c = new FakeAskPicker([LAYOUT]);
    c.cursor = 'chat';
    const r2 = await driveAsk(c, [LAYOUT], [{ picks: [2] }]);
    expect(r2.ok).toBe(true); // the number key moves it off Chat, onto option 3, and only then Enter
    expect(c.sent).toEqual(['3', 'Enter']);
    const d = new FakeAskPicker([LAYOUT], undefined, { ignoreNumbers: true });
    d.cursor = 'chat';
    expect((await driveAsk(d, [LAYOUT], [{ picks: [2] }])).ok).toBe(false);
    expect(d.sent).not.toContain('Enter');
    expect(d.state).toBe('question');
  });

  it('stops before Enter when the notes did not land', async () => {
    const t = new FakeAskPicker([LAYOUT], undefined, { dropPaste: true });
    const r = await driveAsk(t, [LAYOUT], [{ picks: [1], notes: 'blue' }]);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain("the notes didn't land in the notes box for option 2 (Right)");
    expect(t.sent).not.toContain('Enter');
  });

  it('typed words are refused with a plain reason (they are notes there), nothing pressed', async () => {
    const t = new FakeAskPicker([LAYOUT]);
    const r = await driveAsk(t, [LAYOUT], [{ picks: [], other: 'both' }]);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain('takes your own words only as notes');
    expect(t.sent).toEqual([]);
  });

  it('notes on a question without sketches are refused, nothing pressed for it', async () => {
    const t = new FakeAskPicker([COLOR]);
    const r = await driveAsk(t, [COLOR], [{ picks: [1], notes: 'x' }]);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain('no notes box');
    expect(t.sent).toEqual([]);
  });
});

describe('notes in validateAsk and the review', () => {
  it('notes lose line breaks and control characters, need a pick, and never reach the review text', () => {
    const v = validateAsk([LAYOUT], [{ picks: [1], notes: ' blue\nbar\x1b[2J\u009b ' }]);
    expect((v as { answers: Array<{ notes?: string }> }).answers[0].notes).toBe('blue bar[2J');
    expect(validateAsk([LAYOUT], [{ picks: [], other: 'x', notes: 'y' }])).toHaveProperty('error');
    expect(askAnswerText(LAYOUT, { picks: [1], notes: 'blue' })).toBe('Right');
    // Real review after a pick with notes (2.1.311): the answer is the label alone.
    expect(parseAsk(live('review-4'))!.review[0]).toEqual({ question: 'Which layout?', answer: 'Right' });
  });
});

describe('driveAsk in a narrow or short terminal', () => {
  it('a typed answer at 72 and 80 columns (the hint wraps): the earlier failure of the card', async () => {
    for (const cols of [72, 80, 55]) {
      const qs = [COLOR, SIDES];
      const t = new FakeAskPicker(qs, { cols, rows: 40 });
      expect(parseAsk(await t.screen())!.question).toBe('Which color do you prefer?');
      expect(await driveAsk(t, qs, [{ picks: [], other: 'teal green' }, { picks: [0], other: 'garlic bread' }]), `at ${cols} columns`).toEqual({ ok: true });
      expect(t.answers).toEqual(['teal green', 'Fries, garlic bread']);
    }
  });

  it('sketches with a wrapped hint at 72 columns, notes and all', async () => {
    const t = new FakeAskPicker([LAYOUT, COLOR], { cols: 72, rows: 40 });
    expect(await driveAsk(t, [LAYOUT, COLOR], [{ picks: [1], notes: 'x' }, { picks: [0] }])).toEqual({ ok: true });
    expect(t.answers).toEqual(['Right', 'Red']);
  });

  it('a list scrolled by a short terminal is not read as complete: nothing pressed, and the error says why', async () => {
    const DOMAIN: AskQuestion = { question: 'Which web address should the shop buy?', header: 'Domain', options: opts('one.org', 'two.org', 'three.org', 'four.org') };
    const t = new FakeAskPicker([DOMAIN], { cols: 120, rows: 16 });
    const s = parseAsk(await t.screen())!;
    expect(s.scrolled).toBe(true);
    expect(askMatches(s, DOMAIN)).toBe(false);
    const r = await driveAsk(t, [DOMAIN], [{ picks: [2] }]);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain('read every option');
    expect(t.sent).toEqual([]);
    // Tall enough: the same question drives.
    t.resize(120, 40);
    expect(await driveAsk(t, [DOMAIN], [{ picks: [2] }])).toEqual({ ok: true });
  });
});

describe('driveAsk errors name the step', () => {
  it('a swallowed answer to question 2 of 3 names question 2 and what the screen showed', async () => {
    const qs = [COLOR, THEME, SIDES];
    const t = new FakeAskPicker(qs);
    // The terminal swallows Enter on the sketches question: its highlight stays where it is.
    const keys = t.keys.bind(t);
    t.keys = async (k) => { if (t.i === 1 && k[0] === 'Enter') { t.sent.push('Enter'); return; } await keys(k); };
    const r = await driveAsk(t, qs, [{ picks: [0] }, { picks: [1] }, { picks: [0] }]);
    expect(r.ok).toBe(false);
    const e = r as { error: string; pressed: boolean };
    expect(e.pressed).toBe(true);
    expect(e.error).toContain('Question 2 of 3 ("Which theme?")');
    expect(e.error).toContain('did not move on');
    expect(e.error).toContain('the highlight on option 2');
    expect(e.error).not.toContain('no longer shows');
  });

  it('failing before anything is pressed says so (pressed: false)', async () => {
    const t = new FakeAskPicker([COLOR]);
    t.state = 'submitted';
    const r = await driveAsk(t, [COLOR], [{ picks: [0] }]);
    expect(r).toMatchObject({ ok: false, pressed: false });
  });

  it('a stale screen is waited out, not read as a different question', async () => {
    const t = new FakeAskPicker([LAYOUT], undefined, { lag: 3 });
    expect(await driveAsk(t, [LAYOUT], [{ picks: [2], notes: 'x' }])).toEqual({ ok: true });
    expect(t.sent).toEqual(['3', 'n', 'paste:x', 'Enter']);
  });
});

describe('cancelAsk (the card\'s Cancel the question button)', () => {
  it('works on a part-answered picker, a scrolled one and a wrapped one', async () => {
    const qs = [COLOR, SIDES];
    const part = new FakeAskPicker(qs, { cols: 72, rows: 40 });
    await part.keys(['2']); // question 1 answered in the terminal; now on question 2 at 72 columns (wrapped hint)
    expect(await cancelAsk(part, qs)).toEqual({ ok: true });
    expect(part.state).toBe('cancelled');
    expect(part.sent).toEqual(['2', 'Escape']);
    const DOMAIN: AskQuestion = { question: 'Which web address should the shop buy?', header: 'Domain', options: opts('one.org', 'two.org', 'three.org', 'four.org') };
    const scrolled = new FakeAskPicker([DOMAIN], { cols: 120, rows: 16 });
    expect(parseAsk(await scrolled.screen())!.scrolled).toBe(true);
    expect(await cancelAsk(scrolled, [DOMAIN])).toEqual({ ok: true });
    expect(scrolled.state).toBe('cancelled');
  });

  it('presses Esc again while the notes box swallowed the first, and not once the picker is gone', async () => {
    const t = new FakeAskPicker([LAYOUT]);
    await t.keys(['n']);
    t.sent.length = 0;
    expect(await cancelAsk(t, [LAYOUT])).toEqual({ ok: true });
    expect(t.sent).toEqual(['Escape', 'Escape']);
    expect(t.state).toBe('cancelled');
  });

  it('refuses another question\'s picker, and a screen with no picker, pressing nothing', async () => {
    const t = new FakeAskPicker([COLOR]);
    const r = await cancelAsk(t, [LAYOUT]);
    expect(r.ok).toBe(false);
    expect(t.sent).toEqual([]);
    t.state = 'submitted';
    expect((await cancelAsk(t, [COLOR])).ok).toBe(false);
    expect(t.sent).toEqual([]);
  });
});

describe('TuiIO shape', () => {
  it('the fake is a TuiIO', () => {
    const io: TuiIO = new FakeAskPicker([COLOR]);
    expect(typeof io.keys).toBe('function');
  });
});
