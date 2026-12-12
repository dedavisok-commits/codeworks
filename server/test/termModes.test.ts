import { describe, it, expect } from 'vitest';
import { modeSequences } from '../src/services/termBridge.js';

describe('terminal mode replay on attach', () => {
  const base = { alt: false, mouseAny: false, mouseButton: false, mouseStandard: false, mouseSgr: false, mouseUtf8: false, keypad: false, keypadCursor: false, cursor: true, command: 'bash' };
  it('Claude Code: alternate screen, SGR any-motion mouse, bracketed paste', () => {
    const m = modeSequences({ ...base, alt: true, mouseAny: true, mouseSgr: true, command: 'claude' });
    expect(m.before).toBe('\x1b[?1049h\x1b[H\x1b[2J');
    expect(m.after).toContain('\x1b[?1003h');
    expect(m.after).toContain('\x1b[?1006h');
    expect(m.after).toContain('\x1b[?2004h');
  });
  it('a plain shell gets none of that', () => {
    const m = modeSequences(base);
    expect(m.before).toBe('');
    expect(m.after).toBe('\x1b[?25h');
  });
  it('hidden cursor stays hidden', () => {
    expect(modeSequences({ ...base, cursor: false }).after).toContain('\x1b[?25l');
  });
});
