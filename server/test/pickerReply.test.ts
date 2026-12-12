import { describe, it, expect } from 'vitest';
import { PICKER_NOTES, mayAnswer, pickerHintShown, sendPastPicker } from '../src/services/pickerReply.js';
import type { Typist } from '../src/services/submit.js';

/**
 * A stand-in for a Claude Code session with an AskUserQuestion picker over its input line, drawn the way 2.1.311 draws it
 * (the real captures are in test/fixtures/side-panel and test/fixtures/ask-live), with the diff panel beside it on the
 * same rows when `panel` is set. Keys: Down/Up move the highlight, Enter picks (the free row once typed into, an option,
 * "Chat about this"), Esc cancels; a paste lands in the free row while it is highlighted, else in the input line once the
 * picker is gone, where Enter sends it.
 */
interface Q { question: string; options: string[]; multi?: boolean }
class FakeSession implements Typist {
  state: 'picker' | 'review' | 'idle' = 'picker';
  cursor = 0; // index into rows()
  typed = '';
  input = '';
  sent: string[] = [];
  keysSent: string[] = [];
  outcome = '';
  /** after "Chat about this": Claude asks this new question at once instead of the input line coming back. */
  constructor(public qs: Q[], public o: { panel?: boolean; sketches?: boolean; garbled?: boolean; stuckEsc?: boolean; scrolled?: boolean; swallowEnter?: boolean; nextQ?: Q } = {}) {}
  get q() { return this.qs[0]; }
  /** The highlight's stops, top to bottom. */
  rows(): Array<number | 'other' | 'submit' | 'chat'> {
    return [...this.q.options.map((_, i) => i), ...(this.o.sketches ? [] : ['other' as const]), ...(this.q.multi ? ['submit' as const] : []), 'chat'];
  }
  /** The panel covers the rows above Claude's input box (all of them while a picker hides the box). */
  private withPanel(lines: string[], above = lines.length) {
    if (!this.o.panel) return lines.join('\n');
    const side = ['8 files changed +3                                                ✕', '', 'f1.txt', 'g4.txt', '─'.repeat(60), 'f1.txt', '─'.repeat(60), ' 1  line 1', ' 2 +changed', '',
      '─'.repeat(60), 'g4.txt (untracked)', '─'.repeat(60), 'New file not yet staged.', 'Run `git add :/g4.txt` to see line counts.'];
    return lines.map((l, i) => { const p = side[i % side.length]; return p && i < above ? `${l.padEnd(140)} ${p}` : l; }).join('\n');
  }
  async screen() {
    const R = '─'.repeat(140);
    if (this.state === 'idle') return this.withPanel(['● ok', '', `${'─'.repeat(200)} test ─`, `❯ ${this.input}`, '─'.repeat(220), '  ⏵⏵ auto mode on (shift+tab to cycle)'], 2);
    if (this.state === 'review') return this.withPanel(['● reply', R, '←  ☒ Color  ✔ Submit  →', '', 'Review your answers', '', ' ● Which color?', '   → Red', '', 'Ready to submit your answers?', '', '❯ 1. Submit answers', '  2. Cancel', '', 'Enter to select · Esc to cancel']);
    const tabs = this.qs.length > 1 ? `←  ${this.qs.map((_, i) => `☐ Q${i + 1}`).join('  ')}  ✔ Submit  →` : ' ☐ Pick';
    const stops = this.rows();
    const mark = (s: number | 'other' | 'submit' | 'chat') => (stops[this.cursor] === s ? '❯ ' : '  ');
    const box = this.q.multi ? (on: boolean) => `[${on ? '✔' : ' '}] ` : () => '';
    const lines = ['● reply', R, ...(this.o.garbled ? [] : [tabs]), '', this.q.question, ''];
    this.q.options.forEach((label, i) => {
      if (this.o.scrolled && i === this.q.options.length - 1) return;
      lines.push(`${this.o.scrolled && i === this.q.options.length - 2 ? '↓ ' : mark(i)}${i + 1}. ${box(false)}${label}${this.o.sketches ? '          │ sketch │' : ''}`, `     ${label} explained`);
    });
    if (!this.o.sketches && !this.o.scrolled) lines.push(`${mark('other')}${this.q.options.length + 1}. ${box(!!this.typed)}${this.typed || (this.q.multi ? 'Type something' : 'Type something.')}`);
    if (this.q.multi) lines.push(`${mark('submit')}   Submit`);
    lines.push(R, `${mark('chat')}${this.o.sketches ? '' : `${this.q.options.length + 2}. `}Chat about this`, '',
      `Enter to select · ↑/↓ to navigate${this.o.sketches ? ' · n to add notes' : ''} · Esc to cancel`);
    return this.withPanel(lines);
  }
  async sendKeys(_id: string, keys: string[]) {
    for (const k of keys) {
      this.keysSent.push(k);
      if (this.state === 'idle') { if (k === 'Enter' && this.input) { this.sent.push(this.input); this.input = ''; } continue; }
      if (this.state === 'review') { if (k === 'Escape') { this.state = 'idle'; this.outcome = 'declined'; } continue; }
      const stops = this.rows();
      if (k === 'Down') this.cursor = Math.min(stops.length - 1, this.cursor + 1);
      else if (k === 'Up') this.cursor = Math.max(0, this.cursor - 1);
      else if (k === 'Escape') { if (!this.o.stuckEsc) { this.state = 'idle'; this.outcome = 'declined'; } }
      else if (k === 'Enter') {
        const at = stops[this.cursor];
        if (at === 'chat') { this.outcome = 'chat'; if (this.o.nextQ) { this.qs = [this.o.nextQ]; this.cursor = 0; this.o = { ...this.o, nextQ: undefined }; } else this.state = 'idle'; }
        else if (at === 'other' && this.typed && !this.q.multi) { if (!this.o.swallowEnter) { this.state = 'idle'; this.outcome = `answered: ${this.typed}`; } }
        else if (at === 'submit') { this.state = 'review'; }
        else if (typeof at === 'number') { this.state = 'idle'; this.outcome = `picked: ${this.q.options[at]}`; }
      }
    }
  }
  async paste(_id: string, text: string) {
    this.keysSent.push(`paste:${text}`);
    if (this.state === 'idle') this.input += text;
    else if (this.state === 'picker' && this.rows()[this.cursor] === 'other') this.typed += text;
  }
}
const sleep = async () => undefined;
const ONE: Q = { question: 'Keep the Thai audio as it is?', options: ['Leave it (Recommended)', 'Record the clip again'] };
const MSG = 'could the new clip be a little slower? try one first and let me hear it';

describe('Send while a question picker covers the input line (services/pickerReply.ts)', () => {
  it('one question with a box for own words, the diff panel beside it: the message is typed in as the answer', async () => {
    const t = new FakeSession([ONE], { panel: true });
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toEqual({ ok: true, how: 'answered', sent: true, note: PICKER_NOTES.answered });
    expect(t.outcome).toBe(`answered: ${MSG}`);
    expect(t.keysSent).toEqual(['Down', 'Down', `paste:${MSG}`, 'Enter']);
    expect(t.sent).toEqual([]); // not sent a second time as a message
  });

  it('holds the terminal at the least size while it answers, and gives it back', async () => {
    const t = new FakeSession([ONE]);
    const calls: string[] = [];
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep, hold: async () => { calls.push('hold'); return { resized: false, release: async () => { calls.push('release'); } }; } });
    expect(r).toMatchObject({ ok: true, how: 'answered' });
    expect(calls).toEqual(['hold', 'release']);
  });

  it('several questions: "Chat about this", then the message goes as a normal one', async () => {
    const t = new FakeSession([ONE, { question: 'And the name?', options: ['Keep', 'Change'] }], { panel: true });
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toEqual({ ok: true, how: 'chat', sent: true, note: PICKER_NOTES.chat });
    expect(t.outcome).toBe('chat');
    expect(t.keysSent.slice(0, 4)).toEqual(['Down', 'Down', 'Down', 'Enter']);
    expect(t.sent).toEqual([MSG]);
  });

  it('options with sketches (no box for own words): "Chat about this", then the message', async () => {
    const t = new FakeSession([ONE], { sketches: true, panel: true });
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toMatchObject({ ok: true, how: 'chat', sent: true });
    expect(t.sent).toEqual([MSG]);
  });

  it('a several-choice question: typed into its box, ticked, Submit, then the review is submitted', async () => {
    const t = new FakeSession([{ ...ONE, multi: true }]);
    const keys = t.sendKeys.bind(t);
    // The review: Submit answers ("1") ends it with the typed answer.
    t.sendKeys = async (id, k) => { if (t.state === 'review' && k[0] === '1') { t.keysSent.push('1'); t.state = 'idle'; t.outcome = `answered: ${t.typed}`; return; } await keys(id, k); };
    t.screen = (async function (this: FakeSession) {
      if (this.state !== 'review') return FakeSession.prototype.screen.call(this);
      const R = '─'.repeat(40);
      return ['● reply', R, '←  ☒ Pick  ✔ Submit  →', '', 'Review your answers', '', ` ● ${ONE.question}`, `   → ${this.typed}`, '', 'Ready to submit your answers?', '', '❯ 1. Submit answers', '  2. Cancel'].join('\n');
    }).bind(t);
    const r = await sendPastPicker(t, 'cw-x-1', 'teal green', { sleep });
    expect(r).toMatchObject({ ok: true, how: 'answered' });
    expect(t.outcome).toBe('answered: teal green');
  });

  it("a picker that can't be read (only its hint can): Esc once, then the message goes", async () => {
    const t = new FakeSession([ONE], { garbled: true, panel: true });
    expect(pickerHintShown(await t.screen())).toBe(true);
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toEqual({ ok: true, how: 'esc', sent: true, note: PICKER_NOTES.esc });
    expect(t.keysSent.filter((k) => k === 'Escape')).toEqual(['Escape']);
    expect(t.sent).toEqual([MSG]);
  });

  it("Esc that doesn't close it: pressed once, nothing typed, and he is told", async () => {
    const t = new FakeSession([ONE], { garbled: true, stuckEsc: true });
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toMatch(/pressed Esc once/);
    expect(t.keysSent).toEqual(['Escape']);
    expect(t.sent).toEqual([]);
  });

  it('a slash command or a message to an agent is never typed in as an answer: "Chat about this", then it goes', async () => {
    for (const text of ['/compact', '@agent-Explore look at it']) {
      const t = new FakeSession([ONE]);
      const r = await sendPastPicker(t, 'cw-x-1', text, { sleep, answer: false });
      expect(r, text).toMatchObject({ ok: true, how: 'chat' });
      expect(t.sent, text).toEqual([text]);
    }
  });

  it('words already typed in its box: not added to, the question is closed with "Chat about this" instead', async () => {
    const t = new FakeSession([ONE]);
    t.cursor = 2; t.typed = 'half an answer';
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toMatchObject({ ok: true, how: 'chat' });
    expect(t.typed).toBe('half an answer');
    expect(t.sent).toEqual([MSG]);
  });

  it('a scrolled list (not all of it on screen): never typed into; closed and the message sent', async () => {
    const t = new FakeSession([{ question: 'Which one?', options: ['A', 'B', 'C', 'D'] }], { scrolled: true });
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toEqual({ ok: true, how: 'esc', sent: true, note: PICKER_NOTES.noChat }); // its Chat row can't be reached past the hidden option
    expect(t.typed).toBe('');
    expect(t.sent).toEqual([MSG]);
  });

  it('the review ("Ready to submit your answers?"): Esc, then the message', async () => {
    const t = new FakeSession([ONE]);
    t.state = 'review';
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toEqual({ ok: true, how: 'esc', sent: true, note: PICKER_NOTES.review });
    expect(t.sent).toEqual([MSG]);
  });

  it("no picker in the way (the input line is there): null, nothing pressed; the usual Send goes on", async () => {
    const t = new FakeSession([ONE], { panel: true });
    t.state = 'idle';
    expect(await sendPastPicker(t, 'cw-x-1', MSG, { sleep })).toBeNull();
    expect(t.keysSent).toEqual([]);
  });

  it('a message of nothing typeable: null (sendText says why), nothing pressed', async () => {
    const t = new FakeSession([ONE]);
    expect(await sendPastPicker(t, 'cw-x-1', '\u0007\u0001', { sleep })).toBeNull();
    expect(t.keysSent).toEqual([]);
  });

  it("the hint in Claude's output while Claude works (indented, or not at the bottom): nothing is pressed", async () => {
    const t = new FakeSession([ONE]);
    t.state = 'idle';
    t.screen = async () => ['● Bash(cat capture.txt)', '  ⎿  Enter to select · ↑/↓ to navigate · Esc to cancel', '     more output', '',
      '✶ Working… (3s · esc to interrupt)', '', '─'.repeat(100), '! git status', '─'.repeat(100), '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt'].join('\n');
    expect(await sendPastPicker(t, 'cw-x-1', MSG, { sleep })).toBeNull();
    expect(t.keysSent).toEqual([]);
    // From the first column but with Claude working: still nothing.
    t.screen = async () => ['Enter to select · ↑/↓ to navigate · Esc to cancel', '', '✶ Working… (3s · esc to interrupt)', '─'.repeat(100), '! ls', '─'.repeat(100), '  ⏵⏵ auto mode on · esc to interrupt'].join('\n');
    expect(await sendPastPicker(t, 'cw-x-1', MSG, { sleep })).toBeNull();
    expect(t.keysSent).toEqual([]);
  });

  it('typed in but its Enter not taken: this question (still showing, with his words) is closed with Esc and the message goes', async () => {
    const t = new FakeSession([ONE], { swallowEnter: true });
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toEqual({ ok: true, how: 'esc', sent: true, note: PICKER_NOTES.halfway });
    expect(t.keysSent.filter((k) => k === 'Escape')).toEqual(['Escape']);
    expect(t.sent).toEqual([MSG]);
  });

  it('a new question right after "Chat about this": never declined with Esc; nothing typed, and he is told', async () => {
    const t = new FakeSession([ONE, { question: 'And the name?', options: ['Keep', 'Change'] }], { nextQ: { question: 'Something new?', options: ['Yes', 'No'] } });
    const r = await sendPastPicker(t, 'cw-x-1', MSG, { sleep });
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toMatch(/asked another question/);
    expect(t.keysSent).not.toContain('Escape');
    expect(t.state).toBe('picker');
    expect(t.sent).toEqual([]);
  });

  it('which words may be typed in as an answer', () => {
    expect(mayAnswer('figure it out')).toBe(true);
    expect(mayAnswer('/compact')).toBe(false);
    expect(mayAnswer('  !ls')).toBe(false);
    expect(mayAnswer('@agent-Explore look')).toBe(false);
    expect(mayAnswer('the handoff prompt', { auto: true })).toBe(false);
    expect(mayAnswer("I'm changing my answer", { answer: false })).toBe(false);
  });
});
