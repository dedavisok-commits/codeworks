import { describe, it, expect } from 'vitest';
import { speakable, speechChunks, spliceWords } from './speech';

describe('spliceWords (dictation into the message box)', () => {
  it('appends to an empty box', () => {
    expect(spliceWords('', 0, 0, 'add a notes column')).toEqual({ text: 'add a notes column', caret: 18 });
  });
  it('adds spaces either side where the words meet other text', () => {
    expect(spliceWords('Please then commit', 6, 6, 'test it')).toEqual({ text: 'Please test it then commit', caret: 14 });
    expect(spliceWords('Fix it.', 7, 7, 'Then deploy')).toEqual({ text: 'Fix it. Then deploy', caret: 19 });
  });
  it('replaces a selection', () => {
    expect(spliceWords('make it red now', 8, 11, 'green').text).toBe('make it green now');
  });
  it('keeps an existing space and newline', () => {
    expect(spliceWords('one \ntwo', 4, 4, 'more').text).toBe('one more\ntwo');
  });
});

describe('speakable (Read aloud text)', () => {
  it('skips code blocks and drops markdown symbols', () => {
    const md = '## Done\n\nI updated **inventory.php** and `db.php`:\n\n```php\n$x = 1;\n```\n\n- Added a [notes column](https://x/y)\n- Tests pass';
    expect(speakable(md)).toBe('Done. I updated inventory.php and db.php: Code block. Added a notes column. Tests pass.');
  });
  it('reads tables as rows and links as "link"', () => {
    expect(speakable('| File | Change |\n|---|---|\n| a.ts | new |\nSee https://example.com/x')).toBe('File, Change. a.ts, new. See link.');
  });
  it('says arrows as "to"', () => {
    expect(speakable('old -> new')).toBe('old to new.');
  });
  it('handles an unclosed code block', () => {
    expect(speakable('Here:\n```\nnever ends')).toBe('Here: Code block.');
  });
});

describe('speechChunks', () => {
  it('keeps sentences whole and starts with a short piece', () => {
    const text = Array.from({ length: 20 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const parts = speechChunks(text, 120, 40);
    expect(parts[0].length).toBeLessThanOrEqual(40);
    for (const p of parts) { expect(p.length).toBeLessThanOrEqual(120); expect(p.endsWith('.')).toBe(true); }
    expect(parts.join(' ')).toBe(text);
  });
  it('breaks one very long sentence at a space', () => {
    const long = 'word '.repeat(200).trim();
    const parts = speechChunks(long, 100, 100);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(100);
    expect(parts.join(' ')).toBe(long);
  });
  it('returns nothing for empty text', () => {
    expect(speechChunks('')).toEqual([]);
  });
});
