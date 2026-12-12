import { describe, it, expect } from 'vitest';
import { ctrlVOf, termKeyAction } from './keys';

// The Terminal window's copy, paste and search keys (Ctrl+V pastes, like Windows Terminal,
// unless Settings sends it to the program).
const key = (k: string, m: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } = {}, type = 'keydown') =>
  ({ type, key: k, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt, metaKey: !!m.meta });

describe('termKeyAction', () => {
  it('Ctrl+V pastes by default and with the setting on Paste', () => {
    expect(termKeyAction(key('v', { ctrl: true }))).toBe('paste');
    expect(termKeyAction(key('V', { ctrl: true }), 'paste')).toBe('paste'); // Caps Lock on
  });

  it('Ctrl+V goes to the program with the setting on Send to the program; Ctrl+Shift+V still pastes', () => {
    expect(termKeyAction(key('v', { ctrl: true }), 'key')).toBeNull();
    expect(termKeyAction(key('V', { ctrl: true, shift: true }), 'key')).toBe('paste-read');
    expect(termKeyAction(key('V', { ctrl: true, shift: true }), 'paste')).toBe('paste-read');
  });

  it('Ctrl+Shift+V reads the clipboard itself (the browser\'s Ctrl+Shift+V is plain text and drops pictures); Ctrl+V is the browser\'s paste', () => {
    expect(termKeyAction(key('V', { ctrl: true, shift: true }))).toBe('paste-read');
    expect(termKeyAction(key('v', { ctrl: true }))).toBe('paste');
  });

  it('Ctrl+Shift+C copies and Ctrl+Shift+F searches; Ctrl+C and Ctrl+F stay the program\'s keys', () => {
    expect(termKeyAction(key('C', { ctrl: true, shift: true }))).toBe('copy');
    expect(termKeyAction(key('F', { ctrl: true, shift: true }))).toBe('search');
    expect(termKeyAction(key('c', { ctrl: true }))).toBeNull();
    expect(termKeyAction(key('f', { ctrl: true }))).toBeNull();
  });

  it('never takes a plain v, AltGr (Ctrl+Alt), the Mac\'s Cmd, or a key going up', () => {
    expect(termKeyAction(key('v'))).toBeNull();
    expect(termKeyAction(key('v', { shift: true }))).toBeNull();
    expect(termKeyAction(key('v', { ctrl: true, alt: true }))).toBeNull();
    expect(termKeyAction(key('v', { ctrl: true, meta: true }))).toBeNull();
    expect(termKeyAction(key('v', { meta: true }))).toBeNull();
    expect(termKeyAction(key('v', { ctrl: true }, 'keyup'))).toBeNull();
    expect(termKeyAction(key('v', { ctrl: true }, 'keypress'))).toBeNull();
  });

  it('reads the setting safely: only "key" sends it to the program', () => {
    expect(ctrlVOf('key')).toBe('key');
    for (const v of ['paste', undefined, null, '', 'KEY', 1]) expect(ctrlVOf(v)).toBe('paste');
  });
});
