import type { AskQuestion } from '../../src/lib/prompt.js';
import type { TuiIO } from '../../src/routes/v2.js';

/**
 * A stand-in for Claude Code 2.1.311's AskUserQuestion picker that draws the screens the real one drew (the captures in
 * fixtures/ask-live) and reacts to keys the way the real one did in probe sessions:
 *  - a normal question: a number key PICKS the option (several may be picked: it ticks its box); Down/Up walk the options,
 *    the "Type something." row, the Submit row ("Next" when more questions follow) and "Chat about this"; typed text
 *    lands only when the highlight is on "Type something.";
 *  - a question with sketches (an option has a `preview`): a number key only MOVES the highlight, Enter picks it, `n`
 *    opens the notes box (text pasted there is kept with the pick when Enter is pressed, Esc only closes the box; but with
 *    notes Enter chooses only an option the highlight has MOVED onto: from the untouched first option the answer reads
 *    "(notes only)", and a number key for the option already highlighted does not count as a move), and
 *    Down past the last option lands on "Chat about this" while the ❯ stays drawn on the last option too;
 *  - the hint line wraps at the terminal's width, and the option list scrolls ("↑"/"↓" rows, later rows out of sight)
 *    when the terminal is too short;
 *  - after the last question, the review (it shows no notes) and "1" submits; a lone one-choice question submits at once.
 *    By default the review is drawn as Claude Code 2.1.330 draws it (fixtures/ask-live/v330-review-*): no "Ready to submit
 *    your answers?" line, a long question wrapped under its "│" gutter, and a several-choice item with a comma in double
 *    quotes. `review: '2.1.311'` draws the older one ("Ready to submit your answers?", items joined as they are).
 * resize() changes the size it draws for (what a tmux resize-window does).
 */
export class FakeAskPicker implements TuiIO {
  i = 0;
  cursor: number | 'submit' | 'chat' = 1;
  state: 'question' | 'review' | 'submitted' | 'cancelled' | 'chat' = 'question';
  answers: string[] = [];
  notes: string[] = [];
  sent: string[] = [];
  typed: string[];
  checked: boolean[][];
  otherOn: boolean[];
  notesOpen = false;
  notesText = '';
  /** The option the highlight last MOVED onto (null until it moves): Claude Code 2.1.311 only counts that one as chosen when notes are added. */
  movedTo: number | null = null;
  private stale = 0;
  private prev = '';

  constructor(public qs: AskQuestion[], public size: { cols: number; rows: number } = { cols: 165, rows: 60 }, public opts: { lag?: number; dropPaste?: boolean; ignoreNumbers?: boolean; swallowEnter?: boolean; review?: '2.1.311' | '2.1.330' } = {}) {
    this.typed = qs.map(() => ''); this.checked = qs.map((q) => q.options.map(() => false)); this.otherOn = qs.map(() => false);
  }
  resize(cols: number, rows: number) { this.size = { cols, rows }; }

  get q() { return this.qs[this.i]; }
  get preview() { return this.q.options.some((o) => !!o.preview); }
  get multi() { return !!this.q.multiSelect; }
  get otherN() { return this.q.options.length + 1; }
  get lone() { return this.qs.length === 1 && !this.qs[0].multiSelect; }
  private get last() { return this.i === this.qs.length - 1; }

  private wrap(text: string): string[] {
    const out: string[] = [];
    let line = '';
    for (const w of text.split(' ')) { if (line && line.length + 1 + w.length > this.size.cols) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w; }
    out.push(line);
    return out;
  }
  private get hint(): string {
    const parts = ['Enter to select', this.preview ? '↑/↓ to navigate' : this.lone ? '↑/↓ to navigate' : 'Tab/Arrow keys to navigate'];
    if (this.preview) parts.push('n to add notes');
    if (this.preview && !this.lone) parts.push('Tab to switch questions');
    if (this.notesOpen || (!this.preview && this.cursor === this.otherN)) parts.push('ctrl+g to edit in Vim');
    parts.push('Esc to cancel');
    return parts.join(' · ');
  }
  private get bar() {
    const tabs = this.qs.map((q, k) => `${k < this.i || this.state === 'review' || (k === this.i && this.multi && this.checked[k].some(Boolean)) ? '☒' : '☐'} ${q.header}`).join('  ');
    return this.lone ? ` ${tabs}` : `←  ${tabs}  ✔ Submit  →`;
  }
  private questionLines(q: string) {
    if (q.length <= 80) return [q];
    return this.wrap(q).map((l) => `│ ${l}`);
  }

  /** One option row as drawn: the ❯ or two spaces, the number, a checkbox when several may be picked, the label. */
  private row(mark: string, n: number, label: string, on: boolean | null) {
    return `${mark}${n}. ${on === null ? '' : `[${on ? '✔' : ' '}] `}${label}`;
  }

  render(): string {
    const R = '─'.repeat(this.size.cols);
    if (this.state === 'review') {
      if (this.opts.review === '2.1.311') {
        return ['● reply', R, this.bar, '', 'Review your answers', '', ...this.qs.flatMap((q, k) => [` ${q.question.length > 80 ? '│ ' : ''}● ${q.question}`, `   → ${this.answers[k]}`]), '',
          'Ready to submit your answers?', '', '❯ 1. Submit answers', '  2. Cancel', R].join('\n');
      }
      // 2.1.330: a long question wraps under its gutter ("│ ● …" then "│   …"), an answer wraps three spaces in.
      const ask = (q: string) => {
        if (q.length <= 80) return [` ● ${q}`];
        const out: string[] = [];
        let line = '';
        for (const w of q.split(' ')) { if (line && line.length + 1 + w.length > this.size.cols - 5) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w; }
        out.push(line);
        return out.map((l, j) => ` │ ${j ? '  ' : '● '}${l}`);
      };
      return ['● reply', R, this.bar, '', 'Review your answers', '', ...this.qs.flatMap((q, k) => [...ask(q.question), `   → ${this.answers[k]}`]), '',
        '❯ 1. Submit answers', '  2. Cancel', '', '', R].join('\n');
    }
    if (this.state !== 'question') return ['● done', R, '❯ ', R, '  ⏸ manual mode on'].join('\n');
    const m = this.multi, pv = this.preview;
    const onOpt = (n: number) => this.cursor === n || (pv && this.cursor === 'chat' && n === this.q.options.length);
    const desc = m ? '         ' : '     ';
    // The list as entries (an option is a row over its description), then scrolled to fit the terminal's height.
    type Entry = { n: number; lines: (mark: string) => string[] };
    const entries: Entry[] = this.q.options.map((o, k) => ({
      n: k + 1,
      lines: (mark) => [this.row(mark, k + 1, o.label, m ? this.checked[this.i][k] : null), ...(pv ? [] : [desc + (o.description ?? '')])],
    }));
    if (!pv) entries.push({ n: this.otherN, lines: (mark) => [this.row(mark, this.otherN, this.typed[this.i] || (m ? 'Type something' : 'Type something.'), m ? this.otherOn[this.i] : null)] });
    const submitRow = m && !pv ? `${this.cursor === 'submit' ? '❯ ' : '  '}   ${this.last ? 'Submit' : 'Next'}` : null;
    const question = this.questionLines(this.q.question);
    const hint = this.wrap(this.hint);
    const fixed = 1 + 1 + question.length + 1 + (submitRow ? 1 : 0) + 1 + 1 + 1 + hint.length; // bar, blank, question, blank, submit, rule, chat, blank, hint
    const cap = Math.max(2, this.size.rows - fixed);
    const height = (e: Entry) => e.lines('  ').length;
    const at = Math.max(0, entries.findIndex((e) => e.n === this.cursor));
    let start = 0;
    const fits = (from: number, to: number) => entries.slice(from, to).reduce((a, e) => a + height(e), 0) <= cap;
    let end = entries.length;
    if (!fits(0, entries.length)) {
      // Keep the cursor's entry in view: start at 0 unless that hides it, then slide down until it is the last one shown.
      end = 0; while (end < entries.length && fits(0, end + 1)) end++;
      if (at >= end) { end = at + 1; start = end; while (start > 0 && fits(start - 1, end)) start--; }
    }
    const body: string[] = [];
    entries.slice(start, end).forEach((e, k, shown) => {
      const here = onOpt(e.n);
      let mark = here ? '❯ ' : '  ';
      if (!here && k === 0 && start > 0) mark = '↑ ';
      if (!here && k === shown.length - 1 && end < entries.length) mark = '↓ ';
      body.push(...e.lines(mark));
    });
    const sketch = pv ? this.q.options[Math.min(typeof this.cursor === 'number' ? this.cursor : this.q.options.length, this.q.options.length) - 1]?.preview ?? '' : '';
    if (pv) {
      const box = ['┌' + '─'.repeat(30) + '┐', ...sketch.split('\n').map((l) => `│ ${l.padEnd(28)} │`), '└' + '─'.repeat(30) + '┘'];
      for (let k = 0; k < Math.max(body.length, box.length); k++) body[k] = (body[k] ?? '').padEnd(34) + (box[k] ?? '');
      body.push('', ' '.repeat(34) + `Notes: ${this.notesOpen ? this.notesText || 'Add notes on this design…' : 'press n to add notes'}`);
    }
    const chat = pv ? `${this.cursor === 'chat' ? '❯ ' : '  '}Chat about this` : `${this.cursor === 'chat' ? '❯ ' : '  '}${this.otherN + 1}. Chat about this`;
    return ['● reply', R, this.bar, '', ...question, '', ...body, ...(submitRow ? [submitRow] : []), R, chat, '', ...hint, '', R].join('\n');
  }

  async screen() {
    if (this.stale > 0) { this.stale--; return this.prev; }
    return this.render();
  }
  private before() { if (this.opts.lag) { this.prev = this.render(); this.stale = this.opts.lag; } }

  private pick(label: string, notes = '') {
    this.answers[this.i] = label; this.notes[this.i] = notes;
    this.i++; this.cursor = 1; this.notesOpen = false; this.notesText = ''; this.movedTo = null;
    if (this.i < this.qs.length) return;
    this.state = this.lone ? 'submitted' : 'review';
  }

  async keys(keys: string[]) {
    for (const k of keys) {
      this.sent.push(k);
      this.before();
      if (this.state === 'review') { if (k === '1') this.state = 'submitted'; else if (k === '2' || k === 'Escape') this.state = 'cancelled'; continue; }
      if (this.state !== 'question') continue;
      const N = this.q.options.length;
      if (this.preview) {
        if (this.notesOpen) {
          if (k === 'Enter') this.pick(this.movedTo !== null ? this.q.options[this.movedTo - 1].label : '(notes only)', this.notesText);
          else if (k === 'Escape') this.notesOpen = false;
          continue;
        }
        const before = this.cursor;
        if (/^\d$/.test(k)) { if (!this.opts.ignoreNumbers && Number(k) >= 1 && Number(k) <= N) this.cursor = Number(k); }
        else if (k === 'Down') this.cursor = this.cursor === 'chat' ? 'chat' : this.cursor >= N ? 'chat' : this.cursor + 1;
        else if (k === 'Up') this.cursor = this.cursor === 'chat' ? N : Math.max(1, this.cursor - 1);
        if (this.cursor !== before && typeof this.cursor === 'number') this.movedTo = this.cursor;
        if (k === 'n') { if (typeof this.cursor === 'number') this.notesOpen = true; }
        else if (k === 'Enter') { if (typeof this.cursor === 'number') { if (!this.opts.swallowEnter) this.pick(this.q.options[this.cursor - 1].label); } else this.state = 'chat'; }
        else if (k === 'Escape') this.state = 'cancelled';
        continue;
      }
      const order: Array<number | 'submit' | 'chat'> = [...this.q.options.map((_, j) => j + 1), this.otherN, ...(this.multi ? ['submit' as const] : []), 'chat'];
      if (/^\d$/.test(k)) {
        const n = Number(k);
        if (n <= N) { if (this.multi) this.checked[this.i][n - 1] = !this.checked[this.i][n - 1]; else this.pick(this.q.options[n - 1].label); }
        else if (n === this.otherN) { if (this.multi) this.otherOn[this.i] = !this.otherOn[this.i]; else this.cursor = n; }
      } else if (k === 'Down' || k === 'Up') {
        const at = order.indexOf(this.cursor);
        this.cursor = order[Math.max(0, Math.min(order.length - 1, at + (k === 'Down' ? 1 : -1)))];
      } else if (k === 'Enter') {
        if (this.opts.swallowEnter) continue;
        if (this.cursor === 'chat') this.state = 'chat';
        else if (this.multi && this.cursor === 'submit') {
          const items = [...this.q.options.filter((_, j) => this.checked[this.i][j]).map((o) => o.label), ...(this.otherOn[this.i] && this.typed[this.i] ? [this.typed[this.i]] : [])];
          this.pick(items.map((t) => (this.opts.review !== '2.1.311' && (t.includes(',') || /^"|"$/.test(t)) ? JSON.stringify(t) : t)).join(', '));
        } else if (!this.multi && this.cursor === this.otherN && this.typed[this.i]) this.pick(this.typed[this.i]);
        else if (!this.multi && typeof this.cursor === 'number' && this.cursor <= N) this.pick(this.q.options[this.cursor - 1].label);
      } else if (k === 'Escape') this.state = 'cancelled';
    }
  }
  async paste(text: string) {
    this.sent.push(`paste:${text}`);
    this.before();
    if (this.opts.dropPaste || this.state !== 'question') return;
    if (this.preview) { if (this.notesOpen) this.notesText += text; return; }
    if (this.cursor !== this.otherN) return;
    this.typed[this.i] += text;
    if (this.multi) this.otherOn[this.i] = true;
  }
  async sleep() { /* instant */ }
}
