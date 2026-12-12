import { describe, it, expect } from 'vitest';
import { newNoteName, textCounts, NOTE_NAME_RE } from './Notepad';

describe('Notepad helpers', () => {
  it('names a new note after the day, without taking a name in use', () => {
    const day = new Date(2026, 9, 10, 14, 5);
    expect(newNoteName([], day)).toBe('note 2026-10-10');
    expect(newNoteName(['Note 2026-10-10', 'note 2026-10-10 2'], day)).toBe('note 2026-10-10 3');
    expect(NOTE_NAME_RE.test(newNoteName([], day))).toBe(true);
  });
  it('counts lines, words and characters', () => {
    expect(textCounts('')).toEqual({ lines: 0, words: 0, chars: 0 });
    expect(textCounts('Rules tab first\n\nthen  nudges\n')).toEqual({ lines: 4, words: 5, chars: 30 });
  });
});
