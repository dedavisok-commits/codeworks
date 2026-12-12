import { describe, expect, it } from 'vitest';
import { merge3 } from './merge';

const base = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';

describe('merge3', () => {
  it('nothing changed on either side', () => {
    expect(merge3(base, base, base)).toEqual({ text: base, clean: true });
  });

  it('only one side changed', () => {
    const changed = base.replace('two', 'TWO');
    expect(merge3(base, changed, base)).toEqual({ text: changed, clean: true });
    expect(merge3(base, base, changed)).toEqual({ text: changed, clean: true });
  });

  it('the same change on both sides is clean', () => {
    const changed = base.replace('two', 'TWO') + 'eight\n';
    expect(merge3(base, changed, changed)).toEqual({ text: changed, clean: true });
  });

  it('the same change on both sides beside different ones is clean', () => {
    const ours = base.replace('two', 'TWO').replace('four', 'FOUR');
    const theirs = base.replace('four', 'FOUR').replace('six', 'SIX');
    expect(merge3(base, ours, theirs)).toEqual({ text: base.replace('two', 'TWO').replace('four', 'FOUR').replace('six', 'SIX'), clean: true });
  });

  it('combines changes to different lines', () => {
    const ours = base.replace('two', 'TWO');
    const theirs = base.replace('six', 'SIX');
    expect(merge3(base, ours, theirs)).toEqual({ text: base.replace('two', 'TWO').replace('six', 'SIX'), clean: true });
  });

  it('combines an addition with a removal elsewhere', () => {
    const ours = base.replace('two\n', '');
    const theirs = base + 'eight\n';
    expect(merge3(base, ours, theirs)).toEqual({ text: 'one\nthree\nfour\nfive\nsix\nseven\neight\n', clean: true });
  });

  it('a clash gives theirs, not clean', () => {
    const ours = base.replace('three', 'mine');
    const theirs = base.replace('three', 'yours');
    expect(merge3(base, ours, theirs)).toEqual({ text: theirs, clean: false });
  });

  it('one side changes a line the other removed', () => {
    const ours = base.replace('three', 'mine');
    const theirs = base.replace('three\n', '');
    expect(merge3(base, ours, theirs)).toEqual({ text: theirs, clean: false });
  });

  it('both add different lines at the same spot', () => {
    const ours = base.replace('three\n', 'three\nmine\n');
    const theirs = base.replace('three\n', 'three\nyours\n');
    expect(merge3(base, ours, theirs)).toEqual({ text: theirs, clean: false });
  });

  it('both add at the very end, differently, is a clash; the same is clean', () => {
    expect(merge3('a\n', 'a\nb\n', 'a\nc\n')).toEqual({ text: 'a\nc\n', clean: false });
    expect(merge3('a\n', 'a\nb\n', 'a\nb\n')).toEqual({ text: 'a\nb\n', clean: true });
  });

  it('an insertion right next to a change on the other side counts as the same spot', () => {
    const ours = base.replace('three\n', 'new\nthree\n');
    const theirs = base.replace('three', 'THREE');
    expect(merge3(base, ours, theirs).clean).toBe(false);
  });

  it('adjacent but separate line changes merge when a line stands between them', () => {
    const ours = base.replace('two', 'TWO');
    const theirs = base.replace('four', 'FOUR');
    expect(merge3(base, ours, theirs)).toEqual({ text: base.replace('two', 'TWO').replace('four', 'FOUR'), clean: true });
  });

  it('a clash anywhere means nothing is half merged', () => {
    const ours = base.replace('one', 'ONE').replace('five', 'mine');
    const theirs = base.replace('seven', 'SEVEN').replace('five', 'yours');
    expect(merge3(base, ours, theirs)).toEqual({ text: theirs, clean: false });
  });

  it('keeps every byte: Windows line breaks and a missing final break', () => {
    const b = 'a\r\nb\r\nc\r\nd\r\ne';
    expect(merge3(b, b.replace('b', 'B'), b.replace('e', 'E'))).toEqual({ text: 'a\r\nB\r\nc\r\nd\r\nE', clean: true });
    expect(merge3('a\nb\nc', 'A\nb\nc', 'a\nb\nc\n').text).toBe('A\nb\nc\n');
  });

  it('works from an empty base and to an empty text', () => {
    expect(merge3('', 'a\n', 'a\n')).toEqual({ text: 'a\n', clean: true });
    expect(merge3('', 'a\n', 'b\n')).toEqual({ text: 'b\n', clean: false });
    expect(merge3('a\n', '', 'a\n')).toEqual({ text: '', clean: true });
  });

  it('merges two real diagram edits', () => {
    const b = 'flowchart LR\n  A --> B\n  B --> C\n  C --> D\n  D --> E\n';
    const ours = b.replace('A --> B', 'A -->|go| B');
    const theirs = b.replace('D --> E', 'D --> E\n  E --> F');
    expect(merge3(b, ours, theirs)).toEqual({ text: 'flowchart LR\n  A -->|go| B\n  B --> C\n  C --> D\n  D --> E\n  E --> F\n', clean: true });
  });
});
