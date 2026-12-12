import { describe, it, expect } from 'vitest';
import { NOTHING_TO_SEND, dialogOpen, inputArea, readyForInput, sendText, settled, submitInput, typeable, type Term, type Typist } from '../src/services/submit.js';

const RULE = '─'.repeat(40);
const box = (input: string, above = 'Claude: done.') => [above, '', RULE, `❯ ${input}`, RULE, '  ⏵⏵ auto mode on'].join('\n');
const QUESTION = ['Which colour?', '', '❯ 1. Red', '  2. Blue', '', 'Enter to select · Esc to cancel', RULE, '❯ [Image #1] look at this', RULE].join('\n');
const noWait = async () => undefined;

/** A fake pane: `frames` is what the screen shows; each Enter runs `onEnter`, which may change it. */
function term(start: string, onEnter: (n: number) => string | null) {
  let screen = start, enters = 0;
  const t: Term = {
    screen: async () => screen,
    sendKeys: async (_id, keys) => { for (const k of keys) if (k === 'Enter') { enters++; const next = onEnter(enters); if (next !== null) screen = next; } },
  };
  return { t, enters: () => enters };
}

describe('submitInput', () => {
  it('one Enter when the paste was taken (text-only messages, as before)', async () => {
    const f = term(box('hello'), () => box(''));
    expect(await submitInput(f.t, 'cw-x-1', { sleep: noWait })).toBe(true);
    expect(f.enters()).toBe(1);
  });

  it('presses Enter again when the first was swallowed while Claude Code read a pasted image', async () => {
    const f = term(box('[Image #1] the bottom is chopped off'), (n) => (n === 1 ? null : box('')));
    expect(await submitInput(f.t, 'cw-x-1', { sleep: noWait })).toBe(true);
    expect(f.enters()).toBe(2);
  });

  it('gives up after two more tries and says so', async () => {
    const f = term(box('stuck'), () => null);
    expect(await submitInput(f.t, 'cw-x-1', { sleep: noWait })).toBe(false);
    expect(f.enters()).toBe(3);
  });

  it('never presses Enter again while a question is on screen (it would pick an answer)', async () => {
    const f = term(box('[Image #1] look at this'), () => QUESTION);
    // After the first Enter a picker shows above a box that still holds text: no second Enter.
    await submitInput(f.t, 'cw-x-1', { sleep: noWait });
    expect(f.enters()).toBe(1);
  });

  it('counts a message queued while Claude works as sent (the box then shows only the queue hint)', async () => {
    // As captured from a real session: the queued message sits above the box, the box holds the hint.
    const queued = ['  120', '', '❯ Then say DONE.', '  ctrl+x ctrl+s to send now', '● CodeWorks: connected', `${RULE} queue debug ─`, '❯ Press up to edit queued messages', RULE, '  ⏸ manual mode on · esc to interrupt'].join('\n');
    const f = term(box('Then say DONE.'), () => queued);
    expect(await submitInput(f.t, 'cw-x-1', { sleep: noWait })).toBe(true);
    expect(f.enters()).toBe(1);
  });

  it('counts it as sent when the input line is gone (Claude is showing something else)', async () => {
    const f = term(box('go'), () => 'Claude is working…');
    expect(await submitInput(f.t, 'cw-x-1', { sleep: noWait })).toBe(true);
    expect(f.enters()).toBe(1);
  });
});

describe('settled', () => {
  it("doesn't wait for Claude's spinner: only the input box has to hold still", async () => {
    let n = 0;
    const t: Term = { screen: async () => box('hi', `✶ Working… (${n++}s)`), sendKeys: async () => undefined };
    let waited = 0;
    await settled(t, 'cw-x-1', { sleep: async (ms) => { waited += ms; } });
    expect(waited).toBeLessThan(400);
    expect(inputArea(box('hi', 'a'))).toBe(inputArea(box('hi', 'b')));
  });
});

describe('readyForInput (real captures from a haiku session)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', n), 'utf8');
  const PICKER = fx('ask-picker-screen.txt'), IDLE = fx('idle-screen.txt');

  it('types straight in when the input line is showing', async () => {
    const keys: string[] = [];
    const t: Term = { screen: async () => IDLE, sendKeys: async (_i, k) => { keys.push(...k); } };
    expect(await readyForInput(t, 'cw-x-1', true, { sleep: noWait })).toEqual({ ok: true, dismissed: false });
    expect(keys).toEqual([]);
  });

  it("Send while Claude's question is open: Esc closes it first, never Enter (which picked an answer)", async () => {
    let screen = PICKER; const keys: string[] = [];
    const t: Term = { screen: async () => screen, sendKeys: async (_i, k) => { keys.push(...k); if (k.includes('Escape')) screen = IDLE; } };
    expect(await readyForInput(t, 'cw-x-1', true, { sleep: noWait })).toEqual({ ok: true, dismissed: true });
    expect(keys).toEqual(['Escape']);
  });

  it('text that is only put in the box (not sent) is refused while a question is open, and no key is pressed', async () => {
    const keys: string[] = [];
    const t: Term = { screen: async () => PICKER, sendKeys: async (_i, k) => { keys.push(...k); } };
    const r = await readyForInput(t, 'cw-x-1', false, { sleep: noWait });
    expect(r.ok).toBe(false);
    expect(keys).toEqual([]);
  });

  it('gives up (types nothing) when the question will not close', async () => {
    const keys: string[] = [];
    const t: Term = { screen: async () => PICKER, sendKeys: async (_i, k) => { keys.push(...k); } };
    const r = await readyForInput(t, 'cw-x-1', true, { sleep: noWait });
    expect(r.ok).toBe(false);
    expect(keys).toEqual(['Escape', 'Escape']);
  });

  it('looks again when the first capture caught Claude Code mid-redraw (no input line for a moment)', async () => {
    let n = 0; const keys: string[] = [];
    const t: Term = { screen: async () => (n++ === 0 ? IDLE.split('\n').slice(0, 10).join('\n') : IDLE), sendKeys: async (_i, k) => { keys.push(...k); } };
    expect(await readyForInput(t, 'cw-x-1', true, { sleep: noWait })).toEqual({ ok: true, dismissed: false });
    expect(keys).toEqual([]);
  });

  it('types nothing when the screen shows neither an input line nor a known question', async () => {
    const keys: string[] = [];
    const t: Term = { screen: async () => 'Loading…', sendKeys: async (_i, k) => { keys.push(...k); } };
    expect((await readyForInput(t, 'cw-x-1', true, { sleep: noWait })).ok).toBe(false);
    expect(keys).toEqual([]);
  });
});

describe('review fixes (send path)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const IDLE = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'idle-screen.txt'), 'utf8');
  const PERMISSION = IDLE.replace(/\n─+[^\n]*\n❯[^\n]*\n─+\n[^\n]*\n?$/, '\n' + [
    '────────────────────────────────────────', ' Bash command', '   rm -rf build', ' Do you want to proceed?',
    ' ❯ 1. Yes', '   2. Yes, and don\'t ask again', '   3. No', '', ' Esc to cancel · Tab to amend'].join('\n'));

  it('never presses Enter when a permission prompt came up between the paste and the Enter', async () => {
    let screen = IDLE.replace('❯\n', '❯ please also update the README\n'); const keys: string[] = [];
    const t: Term = { screen: async () => screen, sendKeys: async (_i, k) => { keys.push(...k); } };
    expect((await readyForInput(t, 'cw-x-1', true, { sleep: noWait })).ok).toBe(true);
    screen = PERMISSION; // Claude, still working, asks for permission while the paste settles
    expect(dialogOpen(PERMISSION)).toBe(true);
    expect(await submitInput(t, 'cw-x-1', { sleep: noWait })).toBe(false);
    expect(keys).toEqual([]);
  });

  it("an earlier message of the owner's that began with a numbered list is not an open question", async () => {
    const echoed = IDLE.replace(/(● You picked Red\.)/, '❯ 1. Make the header sticky\n  2. Fix the footer colour\n$1');
    expect(dialogOpen(echoed)).toBe(false);
    // Even when the input line can't be recognised, no Escape is pressed at a screen without a real prompt.
    const noBox = echoed.replace(/─{20,}[^\n]*\n❯\n─+/, 'x');
    const keys: string[] = [];
    const t: Term = { screen: async () => noBox, sendKeys: async (_i, k) => { keys.push(...k); } };
    expect((await readyForInput(t, 'cw-x-1', true, { sleep: noWait })).ok).toBe(false);
    expect(keys).toEqual([]);
  });
});

describe('control characters never reach the terminal (review 2026-10-16)', () => {
  // tmux pastes inside ESC[200~ … ESC[201~ without looking inside: an ESC[201~ in the text ends the paste early, and
  // what follows (two Shift+Tabs and an Enter here) would arrive as typed keys.
  const EVIL = 'foo\x1b[201~\x1b[Z\x1b[Z\r';
  function typist() {
    const pasted: string[] = [];
    const t: Typist = { screen: async () => box(''), sendKeys: async () => undefined, paste: async (_id, text) => { pasted.push(text); } };
    return { t, pasted };
  }

  it('keeps line ends and tabs, takes out every other C0 and C1 control character', () => {
    expect(typeable('a\tb\nc\r\nd\re')).toBe('a\tb\nc\nd\ne');
    expect(typeable(EVIL)).toBe('foo[201~[Z[Z\n');
    expect(typeable('x\u0000\u0007\u0008\u000b\u000c\u001f\u007f\u0080\u009b\u009fy')).toBe('xy');
    expect(typeable('é ü — “quotes” 你好 \u00a0')).toBe('é ü — “quotes” 你好 \u00a0');
  });

  it('sendText pastes only the cleaned text, for every caller: put in the line, raw Terminal pastes and Send', async () => {
    for (const o of [{ submit: false, dismiss: false }, { submit: false, dismiss: false, raw: true }]) {
      const { t, pasted } = typist();
      expect(await sendText(t, 'cw-x-1', EVIL, { ...o, sleep: noWait })).toMatchObject({ ok: true });
      expect(pasted).toEqual(['foo[201~[Z[Z\n']);
      expect(pasted.join('')).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    }
  });

  it('text that is nothing but control characters pastes nothing', async () => {
    const { t, pasted } = typist();
    await sendText(t, 'cw-x-1', '\x1b\x1b\u009b', { submit: false, dismiss: false, sleep: noWait });
    expect(pasted).toEqual([]);
  });

  it('text that is nothing but control characters presses no key at all, Enter included, and says there was nothing to send', async () => {
    // \u000b and \u000c are ones trim() takes out as white space: they must be refused all the same (review 2026-10-16, round 3).
    for (const text of ['\x1b', '\x1b\x1b\u009b', ' \x1b\x7f \r\n', '\u0085\t', '\u000b', '\u000c', '\u000b\u000c\n']) {
      for (const o of [{ submit: true, dismiss: true }, { submit: false, dismiss: false }, { submit: false, dismiss: false, raw: true }]) {
        const keys: string[][] = [], pasted: string[] = [];
        // A question is open and the input line already holds the owner's half-written words: Esc or Enter would act on them.
        const t: Typist = { screen: async () => QUESTION, sendKeys: async (_id, k) => { keys.push(k); }, paste: async (_id, x) => { pasted.push(x); } };
        const r = await sendText(t, 'cw-x-1', text, { ...o, sleep: noWait });
        expect(r).toEqual({ ok: false, error: NOTHING_TO_SEND });
        expect(keys).toEqual([]);
        expect(pasted).toEqual([]);
      }
    }
    // Empty text and plain spaces are what they were (a caller's own business); words with control characters in them go.
    for (const text of ['', '  ', '\r\n', '\r', ' \n\t']) {
      expect(await sendText(typist().t, 'cw-x-1', text, { submit: true, dismiss: true, sleep: noWait })).toMatchObject({ ok: true });
    }
    const { t, pasted } = typist();
    expect(await sendText(t, 'cw-x-1', 'ok\x1b', { submit: true, dismiss: true, sleep: noWait })).toMatchObject({ ok: true });
    expect(pasted).toEqual(['ok']);
  });
});
