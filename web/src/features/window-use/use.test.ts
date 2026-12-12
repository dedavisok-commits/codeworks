import { describe, expect, it } from 'vitest';
import { FRONT_EVERY_MS, makeRecorder } from './use';

const ev = (kind: string, how: 'hand' | 'group' | 'link' | 'front', project = '/p') => ({ kind: kind as never, how, project });
const rig = () => {
  const posted: string[] = [];
  let t = 1_000_000;
  const rec = makeRecorder((k, h) => posted.push(`${k}:${h}`), (k) => k !== 'unknown', () => t);
  return { posted, rec, at: (ms: number) => { t = ms; }, tick: (ms: number) => { t += ms; } };
};

describe('what the page posts', () => {
  it('every add is posted; only the kind and how are handed on', () => {
    const { posted, rec } = rig();
    rec(ev('files', 'hand')); rec(ev('files', 'hand')); rec(ev('plan', 'group')); rec(ev('errors', 'link'));
    expect(posted).toEqual(['files:hand', 'files:hand', 'plan:group', 'errors:link']);
  });

  it('a window brought to the front counts once an hour for each kind and project, then again', () => {
    const { posted, rec, tick } = rig();
    rec(ev('files', 'front')); rec(ev('files', 'front')); tick(FRONT_EVERY_MS - 1); rec(ev('files', 'front'));
    expect(posted).toEqual(['files:front']);
    tick(1); rec(ev('files', 'front'));
    expect(posted).toEqual(['files:front', 'files:front']);
    rec(ev('files', 'front', '/other')); rec(ev('plan', 'front'));
    expect(posted).toHaveLength(4); // another project, another kind: their own hour
  });

  it('adds are never limited, and do not use up the front hour', () => {
    const { posted, rec } = rig();
    rec(ev('files', 'hand')); rec(ev('files', 'front')); rec(ev('files', 'hand'));
    expect(posted).toEqual(['files:hand', 'files:front', 'files:hand']);
  });

  it('a kind the build does not know is not posted', () => {
    const { posted, rec } = rig();
    rec(ev('unknown', 'hand'));
    expect(posted).toEqual([]);
  });

  it('remembers a bounded number of kind and project pairs', () => {
    const { posted, rec } = rig();
    for (let i = 0; i < 2000; i++) rec(ev('files', 'front', `/p${i}`));
    expect(posted).toHaveLength(2000);
    rec(ev('files', 'front', '/p1999')); // the newest is still remembered
    expect(posted).toHaveLength(2000);
    rec(ev('files', 'front', '/p0')); // the oldest was forgotten: it counts again
    expect(posted).toHaveLength(2001);
  });
});
