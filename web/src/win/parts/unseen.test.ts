import { describe, it, expect } from 'vitest';
import type { SessionView } from '../../lib/types';
import { MAX_SEEN, frontSession, nextSeen, seenStamp, unseen, unseenText } from './unseen';

// Marking tabs that finished while the owner was on another one: the pure parts. Invented stand-ins only.
const v = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, project: 'test', cwd: '/srv/www/test', status: 'idle', since: 100, activity: 'Waiting for your next prompt', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 100, source: 'codeworks', ...extra,
}) as SessionView;

describe('unseen: what happened since the tab was last in front', () => {
  it('a turn that ended after the tab was last in front, while it waits for the next prompt', () => {
    expect(unseen(v('a', { turnEndedAt: 200 }), 150)).toEqual({ kind: 'finished', at: 200 });
    expect(unseen(v('a', { turnEndedAt: 200 }), 200)).toBeNull(); // seen at that very moment
    expect(unseen(v('a', { turnEndedAt: 100 }), 150)).toBeNull(); // ended before it was last in front
  });

  it('a finished turn is no longer marked once the session works again or needs the owner', () => {
    expect(unseen(v('a', { turnEndedAt: 200, status: 'working' }), 150)).toBeNull();
    expect(unseen(v('a', { turnEndedAt: 200, status: 'needs_input' }), 150)).toBeNull();
  });

  it('an Ask AI answer is marked while the session still works', () => {
    expect(unseen(v('a', { status: 'working', answeredAt: 300 }), 150)).toEqual({ kind: 'answered', at: 300 });
    expect(unseen(v('a', { status: 'working', answeredAt: 140 }), 150)).toBeNull();
  });

  it('with both, the newer one is said', () => {
    expect(unseen(v('a', { turnEndedAt: 400, answeredAt: 300 }), 150)).toEqual({ kind: 'finished', at: 400 });
    expect(unseen(v('a', { turnEndedAt: 300, answeredAt: 400 }), 150)).toEqual({ kind: 'answered', at: 400 });
  });

  it('nothing for a session this device has never seen, or no session', () => {
    expect(unseen(v('a', { turnEndedAt: 200 }), undefined)).toBeNull();
    expect(unseen(undefined, 0)).toBeNull();
  });

  it('never marks a session with no tmux (started outside CodeWorks): it has no tab whose opening would clear it', () => {
    expect(unseen(v('a', { tmux: undefined, turnEndedAt: 200 }), 150)).toBeNull();
    expect(unseen(v('a', { tmux: undefined, status: 'working', answeredAt: 300 }), 150)).toBeNull();
  });

  it('says it in plain words, with the time', () => {
    const at = new Date(2026, 9, 14, 14, 5).getTime();
    expect(unseenText({ kind: 'finished', at }, at)).toBe('Finished at 2:05 PM, not looked at yet');
    expect(unseenText({ kind: 'answered', at }, at)).toBe('Answered your Ask AI question at 2:05 PM, not looked at yet');
  });
});

describe('nextSeen: what this device remembers after a look at the sessions', () => {
  it('the tab in front is seen up to its newest moment; the others keep theirs', () => {
    const s = [v('a', { lastEventAt: 500, turnEndedAt: 480 }), v('b', { lastEventAt: 600, turnEndedAt: 590 })];
    expect(nextSeen({ a: 10, b: 20 }, s, 'a')).toEqual({ a: 500, b: 20 });
    expect(nextSeen({ a: 500, b: 20 }, s, 'a')).toBeNull(); // nothing new
  });

  it("the newest moment counts the turn's end and the answer too", () => {
    expect(seenStamp(v('a', { since: 1, lastEventAt: 2, turnEndedAt: 3, answeredAt: 9 }))).toBe(9);
    expect(seenStamp(v('a', { since: 7, lastEventAt: 2 }))).toBe(7);
  });

  it('a session met for the first time is taken as seen as it is (no mark for what came before)', () => {
    expect(nextSeen({}, [v('new', { lastEventAt: 700, turnEndedAt: 650 })], null)).toEqual({ new: 700 });
  });

  it('nothing in front (another page): nothing moves on', () => {
    expect(nextSeen({ a: 10 }, [v('a', { lastEventAt: 500 })], null)).toBeNull();
  });

  it("forgets an ended session, and keeps one that's missing from the list (it is empty while CodeWorks connects)", () => {
    expect(nextSeen({ a: 10, gone: 5 }, [v('a', { status: 'done' })], null)).toEqual({ gone: 5 });
    expect(nextSeen({ a: 10 }, [], null)).toBeNull();
  });

  it(`remembers at most ${MAX_SEEN} sessions, dropping the ones seen longest ago`, () => {
    const many: Record<string, number> = {};
    for (let i = 0; i < MAX_SEEN + 5; i++) many[`s${i}`] = i;
    const out = nextSeen(many, [], null)!;
    expect(Object.keys(out)).toHaveLength(MAX_SEEN);
    expect(out.s0).toBeUndefined();
    expect(out[`s${MAX_SEEN + 4}`]).toBe(MAX_SEEN + 4);
  });
});

describe('frontSession: the tab in front', () => {
  const sheets = [{ sessionId: 'a' }, { sessionId: 'b' }];
  it('is the active tab, only on the Sessions page', () => {
    expect(frontSession('sessions', sheets, 'b')).toBe('b');
    expect(frontSession('home', sheets, 'b')).toBeNull();
  });
  it('is the first tab when the active one is gone, as the Sessions page shows it', () => {
    expect(frontSession('sessions', sheets, 'zzz')).toBe('a');
    expect(frontSession('sessions', [], null)).toBeNull();
  });
});
