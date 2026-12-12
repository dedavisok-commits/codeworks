import { describe, it, expect, beforeEach } from 'vitest';
import { clearTyped, hasKeys, isTyping, noteTyped, onTyped, realSentAt, realTypedAt, typedAt } from '../src/services/typing.js';

// Which Terminal input counts as the owner typing. xterm answers the program's questions by itself; those answers are not keys.
describe('isTyping', () => {
  it('real keys, a click and pasted text count', () => {
    for (const k of ['a', '\r', '\x1b[A', '\x1b', '\x1b[<0;10;5M', 'hello world', '\x1b[200~pasted\x1b[201~']) expect(isTyping(k), JSON.stringify(k)).toBe(true);
  });

  it('focus in/out, mouse moves and the wheel do not count', () => {
    for (const k of ['\x1b[I', '\x1b[O\x1b[I', '\x1b[<35;10;5M', '\x1b[<64;10;5M\x1b[<65;10;6M']) expect(isTyping(k), JSON.stringify(k)).toBe(false);
    // Scrolling a full-screen program (Claude Code) with its keys, as the Terminal window's Page up, Page down and Bottom
    // buttons do on a tablet: reading, not typing. With anything else typed, it is typing.
    for (const k of ['\x1b[5~', '\x1b[6~', '\x1b[1;5F', '\x1b[5~\x1b[5~']) expect(isTyping(k), JSON.stringify(k)).toBe(false);
    for (const k of ['\x1b[5~a', 'x\x1b[1;5F', '\x1b[5;5~', '\x1b[F']) expect(isTyping(k), JSON.stringify(k)).toBe(true);
    // A scroll key with a click is the click (it holds Up next) but not keys typed.
    expect(isTyping('\x1b[5~\x1b[<0;10;5M')).toBe(true);
    expect(hasKeys('\x1b[5~\x1b[<0;10;5M')).toBe(false);
  });

  it("the terminal's answers to a program's queries do not count", () => {
    const answers = [
      '\x1b[?1;2c', '\x1b[?62;22c', '\x1b[>0;276;0c', // device attributes
      '\x1b[24;80R', '\x1b[1;1R', // cursor position
      '\x1b]11;rgb:0000/0000/0000\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\', // colour replies (BEL and ST endings)
      '\x1b[?2026;2$y', // mode report
      '\x1b[?1;2c\x1b[24;80R\x1b]11;rgb:1/2/3\x07\x1b[I', // several at once
    ];
    for (const a of answers) expect(isTyping(a), JSON.stringify(a)).toBe(false);
  });

  it('a real key arriving together with an answer still counts', () => {
    expect(isTyping('\x1b[24;80Rx')).toBe(true);
    expect(isTyping('\x1b[?1;2c\r')).toBe(true);
    expect(isTyping('\x1b]11;rgb:1/2/3\x07a')).toBe(true);
  });
});

// A click in the Terminal window (mouse reporting on) is the owner there, so Up next waits for it, but it isn't typing.
describe('hasKeys', () => {
  it('a mouse click alone holds no keys (SGR press/release, and the older X10 report)', () => {
    for (const k of ['\x1b[<0;10;5M', '\x1b[<0;10;5m', '\x1b[<0;10;5M\x1b[<0;10;5m', '\x1b[M #!', '\x1b[<2;1;1M\x1b[I']) {
      expect(hasKeys(k), JSON.stringify(k)).toBe(false);
      expect(isTyping(k), JSON.stringify(k)).toBe(true); // still holds Up next
    }
  });
  it('keys, with or without a click alongside, are keys', () => {
    for (const k of ['a', '\r', '\x1b[A', '\x1b[<0;10;5Mx', 'hello', '\x1b[200~pasted\x1b[201~']) expect(hasKeys(k), JSON.stringify(k)).toBe(true);
  });
  it("the terminal's own answers and focus reports are not keys", () => {
    for (const k of ['\x1b[I', '\x1b[24;80R', '\x1b[?1;2c', '\x1b]11;rgb:1/2/3\x07']) expect(hasKeys(k), JSON.stringify(k)).toBe(false);
  });
});

describe('noteTyped', () => {
  beforeEach(() => clearTyped());
  it('auto (a ready-made send, a draft ping, a click) holds Up next but is not real typing, nor heard', () => {
    const heard: unknown[] = [];
    const stop = onTyped((...a) => heard.push(a));
    noteTyped('cw-a-1', 1000, { auto: true, sent: true });
    expect(typedAt('cw-a-1')).toBe(1000);
    expect(realTypedAt('cw-a-1')).toBeUndefined();
    expect(realSentAt('cw-a-1')).toBeUndefined();
    expect(heard).toEqual([]);
    stop();
  });
  it('a key or an answer is real typing; a Send of his own is also a message sent, and listeners hear which', () => {
    const heard: unknown[] = [];
    const stop = onTyped((...a) => heard.push(a));
    noteTyped('cw-a-1', 1000);
    expect(realTypedAt('cw-a-1')).toBe(1000);
    expect(realSentAt('cw-a-1')).toBeUndefined();
    noteTyped('cw-a-1', 2000, { sent: true });
    expect(realSentAt('cw-a-1')).toBe(2000);
    expect(heard).toEqual([['cw-a-1', 1000, { sent: false }], ['cw-a-1', 2000, { sent: true }]]);
    stop();
  });
});
