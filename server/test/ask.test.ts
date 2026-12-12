import { describe, it, expect } from 'vitest';
import { parseEffortPicker, lastEffort, inputBoxEmpty, validateAsk, askAnswerText, driveAsk, phoneNote, parseInitAgents, type AskAnswer, type TuiIO } from '../src/routes/v2.js';
import type { AskQuestion } from '../src/lib/prompt.js';

// The /effort picker as Claude Code 2.1.296 draws it; the ▲ sat at these offsets for each level in a probe session.
const PAD = ' '.repeat(69);
const picker = (at: number, labels = 'low     medium     high     xhigh      max') => [
  '▔▔▔▔', '   Effort', '', `${PAD}Faster                             Smarter`,
  `${PAD}${'─'.repeat(at)}▲${'─'.repeat(41 - at)}      Ultracode  on`, `${PAD}${labels}      Tab to toggle`,
  `${PAD}Ultracode: dynamic workflows on every task`, '', '   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel',
].join('\n');

describe('effort', () => {
  it('reads where the slider points', () => {
    expect([1, 10, 20, 30, 40].map((at) => parseEffortPicker(picker(at))?.current)).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(parseEffortPicker(picker(10))?.levels).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(parseEffortPicker(picker(10, 'low     medium     high'))?.levels).toEqual(['low', 'medium', 'high']);
  });
  it('is null without the picker', () => {
    expect(parseEffortPicker('low medium high\n❯ ')).toBeNull();
  });
  it('finds the newest level the terminal mentions', () => {
    expect(lastEffort('▝▜██████▘    Haiku 5.5 with medium effort · Claude Pro\n')).toBe('medium');
    expect(lastEffort('Haiku 5.5 with medium effort\n❯ /effort high\n  ⎿  Set effort level to high (saved as your default for new sessions): …\n'
      + '❯ /effort\n  ⎿  Set effort level to xhigh (this session only): …')).toBe('xhigh');
    expect(lastEffort('nothing here')).toBeNull();
  });
});

describe('inputBoxEmpty', () => {
  const R = '─'.repeat(60);
  const box = (inside: string[]) => ['● reply', `${'─'.repeat(50)} probe ask ─`, ...inside, R, '  ⏸ manual mode on · ? for shortcuts'].join('\n');
  it('empty box, or Claude\'s "Try" hint, is empty', () => {
    expect(inputBoxEmpty(box(['❯ ']))).toBe(true);
    expect(inputBoxEmpty(box(['❯ Try "fix typecheck errors"']))).toBe(true);
  });
  it('typed text is not', () => {
    expect(inputBoxEmpty(box(['❯ half a message']))).toBe(false);
    expect(inputBoxEmpty(box(['❯ first line', '  second line']))).toBe(false);
  });
  it('no box is null', () => {
    expect(inputBoxEmpty('just text')).toBeNull();
  });
});

describe('parseInitAgents', () => {
  it('reads the agents list from the init line', () => {
    expect(parseInitAgents(JSON.stringify({ type: 'system', subtype: 'init', agents: ['claude', 'Explore', 'hookify:conversation-analyzer', 'bad name;'] })))
      .toEqual(['claude', 'Explore', 'hookify:conversation-analyzer']);
    expect(parseInitAgents('{"type":"assistant"}')).toBeNull();
    expect(parseInitAgents('not json')).toBeNull();
  });
});

const opts = (...l: string[]) => l.map((label) => ({ label, description: label }));
const COLOR: AskQuestion = { question: 'Which color do you prefer?', header: 'Color', options: opts('Red', 'Green', 'Blue') };
const SIDES: AskQuestion = { question: 'Which sides do you want?', header: 'Sides', options: opts('Fries', 'Salad', 'Soup'), multiSelect: true };

describe('validateAsk', () => {
  it('one answer for a one-choice question, at least one for several', () => {
    expect(validateAsk([COLOR], [{ picks: [0, 1] }])).toHaveProperty('error');
    expect(validateAsk([COLOR], [{ picks: [0], other: 'x' }])).toHaveProperty('error');
    expect(validateAsk([COLOR], [{ picks: [] }])).toHaveProperty('error');
    expect(validateAsk([SIDES], [{ picks: [] }])).toHaveProperty('error');
    expect(validateAsk([COLOR], [{ picks: [3] }])).toHaveProperty('error');
    expect(validateAsk([COLOR, SIDES], [{ picks: [1] }])).toHaveProperty('error');
    expect(validateAsk([COLOR], [{ picks: [1] }])).toEqual({ questions: [{ question: COLOR.question, header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] }], answers: [{ picks: [1] }] });
  });
  it('typed text loses line breaks and control characters (they would be keystrokes)', () => {
    const v = validateAsk([COLOR], [{ picks: [], other: ' teal\nthen\r\x1b[2J\x03 enter ' }]);
    expect(v).toHaveProperty('answers');
    expect((v as { answers: AskAnswer[] }).answers[0].other).toBe('teal then [2J enter');
  });
  it('typed text loses DEL and C1 control characters too (some terminals read \\u009b as ESC [)', () => {
    const v = validateAsk([COLOR], [{ picks: [], other: 'te\u007fal\u009b2J\u0080\u0085\u009f é' }]);
    expect((v as { answers: AskAnswer[] }).answers[0].other).toBe('teal2J é');
    // An answer that was nothing but control characters is no answer.
    expect(validateAsk([COLOR], [{ picks: [], other: '\u009b\u0090' }])).toHaveProperty('error');
  });
  it("the phone's note keeps tabs and line ends and loses every other control character, C1 included", () => {
    expect(phoneNote(' look\tat\nthis\r\x1b[201~\u007f\u009b\u0085\u00a0é ')).toBe('look\tat\nthis[201~\u00a0é');
    expect(phoneNote('\u009b\u0080')).toBe('');
    expect(phoneNote('x'.repeat(5000))).toHaveLength(4000);
  });
  it('review text: picks in option order, then the typed text', () => {
    expect(askAnswerText(SIDES, { picks: [0, 2], other: 'garlic bread' })).toBe('Fries, Soup, garlic bread');
  });
});

/**
 * A stand-in for Claude Code's AskUserQuestion picker that draws the same screens the real one does (see the captures
 * in web/src/win/parts/options.ask.test.ts) and reacts to keys the way the real one did in probe sessions.
 */
class FakePicker implements TuiIO {
  i = 0; cursor: number | 'submit' = 1; typed: string[]; checked: boolean[][]; otherOn: boolean[]; answers: string[] = [];
  state: 'question' | 'review' | 'submitted' | 'cancelled' = 'question';
  sent: string[] = [];
  /** lag: screen reads that still show the frame from before each key (Claude redraws a moment later). */
  constructor(public qs: AskQuestion[], public opts: { dropPaste?: boolean; startAt?: number; lag?: number } = {}) {
    this.typed = qs.map(() => ''); this.checked = qs.map((q) => q.options.map(() => false)); this.otherOn = qs.map(() => false);
    if (opts.startAt) this.i = opts.startAt;
  }
  get q() { return this.qs[this.i]; }
  get multi() { return !!this.q.multiSelect; }
  get otherN() { return this.q.options.length + 1; }
  get bar() {
    const one = this.qs.length === 1 && !this.qs[0].multiSelect;
    const tabs = this.qs.map((q, k) => `${k < this.i || this.state === 'review' ? '☒' : '☐'} ${q.header}`).join('  ');
    return one ? ` ${tabs}` : `←  ${tabs}  ✔ Submit  →`;
  }
  stale = 0; prev = '';
  /** Called before every key: the next `lag` reads still show the old frame. */
  private before() { if (this.opts.lag) { this.prev = this.render(); this.stale = this.opts.lag; } }
  async screen() {
    if (this.stale > 0) { this.stale--; return this.prev; }
    return this.render();
  }
  /** A question over 80 characters gets a dim "│ " gutter on every line, wrapped at 100 columns (as the real one does). */
  private questionLines(q: string) {
    if (q.length <= 80) return [q];
    const out: string[] = [];
    let line = '';
    for (const w of q.split(' ')) { if (line && line.length + 1 + w.length > 98) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w; }
    out.push(line);
    return out.map((l) => `│ ${l}`);
  }
  render() {
    const R = '─'.repeat(40);
    if (this.state === 'review') {
      return ['● reply', R, this.bar, '', 'Review your answers', '', ...this.qs.flatMap((q, k) => [` ${q.question.length > 80 ? '│ ' : ''}● ${q.question}`, `   → ${this.answers[k]}`]), '',
        'Ready to submit your answers?', '', '❯ 1. Submit answers', '  2. Cancel', R].join('\n');
    }
    if (this.state !== 'question') return ['● done', R, '❯ ', R, '  ⏸ manual mode on'].join('\n');
    const m = this.multi, pad = m ? '         ' : '     ';
    const row = (n: number, label: string, on: boolean) => `${this.cursor === n ? '❯ ' : '  '}${n}. ${m ? `[${on ? '✔' : ' '}] ` : ''}${label}`;
    return ['● reply', R, this.bar, '', ...this.questionLines(this.q.question), '',
      ...this.q.options.flatMap((o, k) => [row(k + 1, o.label, this.checked[this.i][k]), pad + (o.description ?? '')]),
      row(this.otherN, this.typed[this.i] || (m ? 'Type something' : 'Type something.'), this.otherOn[this.i]),
      ...(m ? [`${this.cursor === 'submit' ? '❯ ' : '  '}   Submit`] : []),
      R, `  ${this.otherN + 1}. Chat about this`, '', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel', '', R].join('\n');
  }
  private advance(answer: string) {
    this.answers[this.i] = answer;
    this.i++; this.cursor = 1;
    if (this.i < this.qs.length) return;
    this.state = this.qs.length === 1 && !this.qs[0].multiSelect ? 'submitted' : 'review';
  }
  async keys(keys: string[]) {
    for (const k of keys) {
      this.sent.push(k);
      this.before();
      if (this.state === 'review') { if (k === '1') this.state = 'submitted'; else if (k === '2' || k === 'Escape') this.state = 'cancelled'; continue; }
      if (this.state !== 'question') continue;
      const order: Array<number | 'submit'> = [...this.q.options.map((_, j) => j + 1), this.otherN, ...(this.multi ? ['submit' as const] : [])];
      if (/^\d$/.test(k)) {
        const n = Number(k);
        if (n <= this.q.options.length) { if (this.multi) this.checked[this.i][n - 1] = !this.checked[this.i][n - 1]; else this.advance(this.q.options[n - 1].label); }
        else if (n === this.otherN) { if (this.multi) this.otherOn[this.i] = !this.otherOn[this.i]; else this.cursor = n; }
      } else if (k === 'Down' || k === 'Up') {
        const at = order.indexOf(this.cursor);
        this.cursor = order[Math.max(0, Math.min(order.length - 1, at + (k === 'Down' ? 1 : -1)))];
      } else if (k === 'Enter') {
        if (this.multi && this.cursor === 'submit') {
          this.advance([...this.q.options.filter((_, j) => this.checked[this.i][j]).map((o) => o.label), ...(this.otherOn[this.i] && this.typed[this.i] ? [this.typed[this.i]] : [])].join(', '));
        } else if (!this.multi && this.cursor === this.otherN && this.typed[this.i]) this.advance(this.typed[this.i]);
        else if (!this.multi && typeof this.cursor === 'number' && this.cursor <= this.q.options.length) this.advance(this.q.options[this.cursor - 1].label);
      } else if (k === 'Escape') this.state = 'cancelled';
    }
  }
  async paste(text: string) {
    this.sent.push(`paste:${text}`);
    this.before();
    if (this.opts.dropPaste || this.state !== 'question' || this.cursor !== this.otherN) return;
    this.typed[this.i] += text;
    if (this.multi) this.otherOn[this.i] = true;
  }
  async sleep() { /* instant */ }
}

describe('driveAsk', () => {
  it('two questions: a pick, then ticks plus typed text, then the review and Submit answers', async () => {
    const t = new FakePicker([COLOR, SIDES]);
    const r = await driveAsk(t, [COLOR, SIDES], [{ picks: [1] }, { picks: [0, 2], other: 'garlic bread' }]);
    expect(r).toEqual({ ok: true });
    expect(t.state).toBe('submitted');
    expect(t.answers).toEqual(['Green', 'Fries, Soup, garlic bread']);
    // The exact sequence verified against the real picker.
    expect(t.sent).toEqual(['2', '1', '3', 'Down', 'Down', 'Down', 'paste:garlic bread', 'Down', 'Enter', '1']);
  });
  it('one one-choice question: its number key answers and submits (no review)', async () => {
    const t = new FakePicker([COLOR]);
    expect(await driveAsk(t, [COLOR], [{ picks: [2] }])).toEqual({ ok: true });
    expect(t.sent).toEqual(['3']);
    expect(t.state).toBe('submitted');
  });
  it('one one-choice question answered by typing: Down to the free-text row, paste, Enter', async () => {
    const t = new FakePicker([COLOR]);
    expect(await driveAsk(t, [COLOR], [{ picks: [], other: 'teal' }])).toEqual({ ok: true });
    expect(t.sent).toEqual(['Down', 'Down', 'Down', 'paste:teal', 'Enter']);
    expect(t.answers).toEqual(['teal']);
  });
  it('one one-choice question: done when Claude asks its next question at once (the screen moves on to a different one, no review)', async () => {
    const t = new FakePicker([COLOR]);
    const draw = t.render.bind(t);
    t.render = () => (t.state === 'submitted' ? new FakePicker([SIDES]).render() : draw());
    expect(await driveAsk(t, [COLOR], [{ picks: [], other: 'teal' }])).toEqual({ ok: true });
    expect(t.sent).toEqual(['Down', 'Down', 'Down', 'paste:teal', 'Enter']);
  });
  it('one several-choice question goes through the review', async () => {
    const t = new FakePicker([SIDES]);
    expect(await driveAsk(t, [SIDES], [{ picks: [1] }])).toEqual({ ok: true });
    expect(t.sent).toEqual(['2', 'Down', 'Down', 'Down', 'Down', 'Enter', '1']);
    expect(t.answers).toEqual(['Salad']);
  });
  it('presses nothing when the screen shows a different question', async () => {
    const t = new FakePicker([COLOR]);
    const r = await driveAsk(t, [{ ...COLOR, question: 'Which colour do you hate?' }], [{ picks: [0] }]);
    expect(r.ok).toBe(false);
    expect(t.sent).toEqual([]);
  });
  it('presses nothing when part of it was already answered in the terminal', async () => {
    const t = new FakePicker([COLOR, SIDES], { startAt: 1 });
    const r = await driveAsk(t, [COLOR, SIDES], [{ picks: [0] }, { picks: [0] }]);
    expect(r.ok).toBe(false);
    expect(t.sent).toEqual([]);
  });
  it('stops before Enter when the typed text did not land, and never submits a review that differs', async () => {
    const t = new FakePicker([COLOR], { dropPaste: true });
    expect((await driveAsk(t, [COLOR], [{ picks: [], other: 'teal' }])).ok).toBe(false);
    expect(t.sent).not.toContain('Enter');
    const u = new FakePicker([COLOR, SIDES]);
    // The owner's card says Fries, but something ticks Salad too between the ticks and the review: no "1".
    const keys = u.keys.bind(u);
    u.keys = async (k) => { await keys(k); if (k[0] === 'Enter' && u.state === 'review') u.answers[1] = 'Fries, Salad'; };
    const r = await driveAsk(u, [COLOR, SIDES], [{ picks: [0] }, { picks: [0] }]);
    expect(r.ok).toBe(false);
    expect(u.state).toBe('review');
    expect(u.sent.at(-1)).toBe('Enter');
  });
  it('nothing on screen: nothing pressed', async () => {
    const t = new FakePicker([COLOR]);
    t.state = 'submitted';
    expect((await driveAsk(t, [COLOR], [{ picks: [0] }])).ok).toBe(false);
    expect(t.sent).toEqual([]);
  });
});

// Four made-up questions about an orders app: the last one is over 80 characters, so Claude draws it with a "│" gutter.
const FOUR: AskQuestion[] = [
  { question: 'Should a finished order clear itself from the board once it has been picked up?', header: 'Auto-clear', options: opts('Yes, auto-clear (Recommended)', 'No') },
  { question: 'How long should order photos stay on the server?', header: 'Thumbnails', options: opts('Delete photos after 90 days (Recommended)', 'Keep forever', 'Delete photos after 30 days') },
  { question: 'Alert you when a cook changes the shared menu files?', header: 'Menu alerts', options: opts('Yes, alert me (Recommended)', 'No') },
  { question: 'Build a local offline copy of the menu database (works if the cloud host is down)?', header: 'Offline sync', options: opts('No, skip it (Recommended)', 'Yes, build it') },
];
const LONG = 'Yes but only for edits to MENU.md and PRICES.md, not for the daily specials notes, and send it as one email per day with the diff attached so I can read it later';
const FOUR_ANSWERS: AskAnswer[] = [{ picks: [0] }, { picks: [], other: 'keep them for 6 months, as I said before' }, { picks: [], other: LONG }, { picks: [0] }];

describe('driveAsk: long questions and slow redraws', () => {
  it("four questions: picks, two typed answers, a gutter question last, then Submit answers", async () => {
    const t = new FakePicker(FOUR);
    expect(await driveAsk(t, FOUR, FOUR_ANSWERS)).toEqual({ ok: true });
    expect(t.state).toBe('submitted');
    expect(t.answers).toEqual(['Yes, auto-clear (Recommended)', 'keep them for 6 months, as I said before', LONG, 'No, skip it (Recommended)']);
    expect(t.sent.at(-1)).toBe('1');
  });
  it('a long question that wraps over several gutter lines, first and alone', async () => {
    const q: AskQuestion = { question: `${'Should the box keep a very long question like this one, '.repeat(4)}or not?`, header: 'Wrap', options: opts('Yes', 'No') };
    const t = new FakePicker([q, COLOR]);
    expect((await t.screen()).split('\n').filter((l) => l.startsWith('│ ')).length).toBeGreaterThan(1);
    expect(await driveAsk(t, [q, COLOR], [{ picks: [], other: 'only on Sundays' }, { picks: [2] }])).toEqual({ ok: true });
    expect(t.answers).toEqual(['only on Sundays', 'Blue']);
  });
  it('waits for Claude to redraw after each key instead of reading the old frame as a mismatch', async () => {
    const t = new FakePicker(FOUR, { lag: 3 });
    expect(await driveAsk(t, FOUR, FOUR_ANSWERS)).toEqual({ ok: true });
    expect(t.state).toBe('submitted');
    // No extra key presses from stale frames: exactly the keys needed.
    expect(t.sent).toEqual(['1', 'Down', 'Down', 'Down', 'paste:keep them for 6 months, as I said before', 'Enter', 'Down', 'Down', `paste:${LONG}`, 'Enter', '1', '1']);
    const u = new FakePicker([COLOR, SIDES], { lag: 2 });
    expect(await driveAsk(u, [COLOR, SIDES], [{ picks: [1] }, { picks: [0, 2], other: 'garlic bread' }])).toEqual({ ok: true });
    expect(u.sent).toEqual(['2', '1', '3', 'Down', 'Down', 'Down', 'paste:garlic bread', 'Down', 'Enter', '1']);
  });
  it('still gives up (pressing nothing more) when the next question never appears', async () => {
    const t = new FakePicker(FOUR);
    const keys = t.keys.bind(t);
    // The terminal swallows the answer to question 3: it stays on screen.
    t.keys = async (k) => { if (t.i === 2 && k[0] === 'Enter') { t.sent.push('Enter'); return; } await keys(k); };
    const r = await driveAsk(t, FOUR, FOUR_ANSWERS);
    expect(r.ok).toBe(false);
    // The error names the question it stopped on (the third: its answer was swallowed) and what the screen showed.
    expect((r as { error: string }).error).toContain('Question 3 of 4 ("Alert you when a cook changes the shared menu files?")');
    expect((r as { error: string }).error).toContain('did not move on');
    expect(t.sent.at(-1)).toBe('Enter');
    expect(t.state).toBe('question');
  });
});
