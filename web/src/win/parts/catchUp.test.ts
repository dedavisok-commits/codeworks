import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  AWAY_MS, IDLE_MS, INPUT_KEY, MAX_KEPT, MOVE_MS, awayText, countsLine, countsOf, dismissCard, errorText, helperText, homeItems, isEmpty, lastInputAt, laterText, lookingAt,
  nextCatchUp, noteInput, onInputStorage, onWindowBlur, parseStored,
  type CatchState, type CatchUp,
} from './catchUp';

// The catch-up card's pure parts: when the owner last looked at each tab, and when coming back gets a card. Invented
// stand-ins only.

const MIN = 60_000;
const live = (id: string) => ({ id, status: 'working' as const });
const ended = (id: string) => ({ id, status: 'done' as const });
const st = (looked: Record<string, number>, cards: CatchState['cards'] = {}): CatchState => ({ looked, cards });

describe('lookingAt: the session the owner is looking at', () => {
  it('the tab in front, while CodeWorks shows and he used it within 15 minutes', () => {
    expect(lookingAt('a', true, 1000, 1000 + IDLE_MS - 1)).toBe('a');
    expect(lookingAt('a', true, 1000, 1000 + IDLE_MS)).toBeNull(); // gone quiet
    expect(lookingAt('a', false, 1000, 1000)).toBeNull(); // CodeWorks hidden
    expect(lookingAt(null, true, 1000, 1000)).toBeNull(); // not on the Sessions page
  });
});

describe('nextCatchUp', () => {
  it('a session met for the first time is taken as looked at now', () => {
    expect(nextCatchUp(st({}), [live('a')], null, null, 500)).toEqual(st({ a: 500 }));
    expect(nextCatchUp(st({ a: 500 }), [live('a')], null, null, 900)).toBeNull(); // nothing changed
  });

  it('coming back to a tab after 15 minutes or more gives it a card from its last look to now', () => {
    const now = 100 * MIN;
    const next = nextCatchUp(st({ a: now - AWAY_MS }), [live('a')], null, 'a', now)!;
    expect(next.cards.a).toEqual({ from: now - AWAY_MS, back: now });
    expect(next.looked.a).toBe(now);
  });

  it('coming back sooner gives no card, and neither does staying on the tab', () => {
    const now = 100 * MIN;
    expect(nextCatchUp(st({ a: now - AWAY_MS + 1 }), [live('a')], 'b', 'a', now)!.cards).toEqual({});
    expect(nextCatchUp(st({ a: now - 60 * MIN }), [live('a')], 'a', 'a', now)!.cards).toEqual({}); // was already looking
  });

  it('the tab he leaves keeps the moment he stopped: his last input when he went quiet', () => {
    const now = 100 * MIN;
    expect(nextCatchUp(st({ a: now - 30_000 }), [live('a')], 'a', null, now, now - 16 * MIN)!.looked.a).toBe(now - 16 * MIN);
    // never later than now
    expect(nextCatchUp(st({ a: now - MIN }), [live('a')], 'a', 'b', now, now + 5 * MIN)!.looked.a).toBe(now);
  });

  it('the tab he stays on is moved on at most every few seconds, so a busy session does not write on every change', () => {
    expect(nextCatchUp(st({ a: 1000 }), [live('a')], 'a', 'a', 1000 + MOVE_MS - 1)).toBeNull();
    expect(nextCatchUp(st({ a: 1000 }), [live('a')], 'a', 'a', 1000 + MOVE_MS)!.looked.a).toBe(1000 + MOVE_MS);
    expect(nextCatchUp(st({ a: 1000 }), [live('a')], null, 'a', 1001)!.looked.a).toBe(1001); // just came to it
  });

  it('a card never folded with Got it is kept and stretched to the new return', () => {
    const now = 200 * MIN;
    const next = nextCatchUp(st({ a: now - 20 * MIN }, { a: { from: 50 * MIN, back: 80 * MIN } }), [live('a')], null, 'a', now)!;
    expect(next.cards.a).toEqual({ from: 50 * MIN, back: now });
  });

  it('an ended session is forgotten with its card; one missing from the list is kept', () => {
    expect(nextCatchUp(st({ a: 1, b: 2 }, { a: { from: 0, back: 1 } }), [ended('a')], null, null, 9)).toEqual(st({ b: 2 }));
    expect(nextCatchUp(st({ a: 1 }), [], null, null, 9)).toBeNull();
  });

  it('an ended session whose tab is still open is kept, and coming back to it gives its card', () => {
    const now = 100 * MIN;
    const tabs = new Set(['a']);
    expect(nextCatchUp(st({ a: now - 40 * MIN }), [ended('a')], null, null, now, now, tabs)).toBeNull(); // kept as it was
    const next = nextCatchUp(st({ a: now - 40 * MIN }), [ended('a')], null, 'a', now, now, tabs)!;
    expect(next.cards.a).toEqual({ from: now - 40 * MIN, back: now });
    // Its tab closed: forgotten.
    expect(nextCatchUp(next, [ended('a')], 'a', null, now + 1, now + 1, new Set())).toEqual(st({}));
  });

  it(`keeps at most ${MAX_KEPT} sessions, forgetting those looked at longest ago`, () => {
    const looked = Object.fromEntries(Array.from({ length: MAX_KEPT + 2 }, (_, i) => [`s${i}`, i]));
    const next = nextCatchUp(st(looked, { s0: { from: 0, back: 0 } }), [], null, null, 1e6)!;
    expect(Object.keys(next.looked)).toHaveLength(MAX_KEPT);
    expect(next.looked.s0).toBeUndefined();
    expect(next.cards.s0).toBeUndefined();
  });
});

describe('input elsewhere in CodeWorks counts', () => {
  afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

  it("another CodeWorks window's input, as it shares it, counts here", () => {
    const now = Date.now();
    noteInput(now - 20 * MIN, false);
    onInputStorage({ key: INPUT_KEY, newValue: String(now - 1000) });
    expect(lastInputAt()).toBe(now - 1000);
    onInputStorage({ key: INPUT_KEY, newValue: String(now - 5 * MIN) }); // older than what is known: no change
    onInputStorage({ key: 'other', newValue: String(now) });
    onInputStorage({ key: INPUT_KEY, newValue: 'junk' });
    expect(lastInputAt()).toBe(now - 1000);
    expect(lastInputAt()).toBeLessThanOrEqual(Date.now()); // a time ahead of this clock is taken as now at most
  });

  it('this window shares its own input, at most every few seconds', () => {
    const now = Date.now() + 60 * MIN; // later than anything shared before in this file
    noteInput(now);
    expect(localStorage.getItem(INPUT_KEY)).toBe(String(now));
    noteInput(now + 1000);
    expect(localStorage.getItem(INPUT_KEY)).toBe(String(now)); // not again so soon
  });

  it('clicking into a page shown in a frame (the Preview window) counts as input', () => {
    noteInput(Date.now() - 20 * MIN, false);
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(frame);
    onWindowBlur();
    expect(Date.now() - lastInputAt()).toBeLessThan(1000);
    frame.remove();
  });

  it('leaving the browser itself does not', () => {
    const was = Date.now() - 20 * MIN;
    noteInput(was, false);
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
    onWindowBlur();
    expect(lastInputAt()).toBe(was);
  });
});

describe('Got it and the stored copy', () => {
  it('Got it takes the card away and keeps the rest', () => {
    expect(dismissCard(st({ a: 1 }, { a: { from: 0, back: 1 } }), 'a')).toEqual(st({ a: 1 }));
    expect(dismissCard(st({ a: 1 }), 'a')).toBeNull();
  });

  it('reads only well-formed values back', () => {
    expect(parseStored(null)).toEqual(st({}));
    expect(parseStored('not json')).toEqual(st({}));
    expect(parseStored('[1]')).toEqual(st({}));
    expect(parseStored(JSON.stringify({ looked: { a: 5, b: 'x' }, cards: { a: { from: 1, back: 2 }, b: { from: 3, back: 1 }, c: null } }))).toEqual(st({ a: 5 }, { a: { from: 1, back: 2 } }));
  });
});

const card = (extra: Partial<CatchUp> = {}): CatchUp => ({ since: 0, until: 1, steps: [], files: [], fileCount: 0, commits: [], helpers: [], answers: [], errors: [], ...extra });

describe('the words', () => {
  it("Home's line, with only what happened", () => {
    const c = countsOf(card({
      steps: [{ n: 2, text: 'x', at: 1 }], fileCount: 5, commits: [{ hash: 'a', branch: 'main', message: 'm', at: 1 }],
      helpers: [{ type: 't', description: '', startedAt: 0, stoppedAt: 1 }, { type: 't', description: '', startedAt: 0, stoppedAt: null }],
      answers: [{ id: 'q1', question: 'Why?', at: 1 }],
      errors: [{ kind: 'test', message: 'm', count: 2, at: 1, passedLater: true }, { kind: 'claude', message: 'n', count: 1, at: 1, passedLater: false }],
    }));
    expect(countsLine(c)).toBe('1 step ticked · 5 files changed · 1 commit · 2 helpers ran · 1 Ask AI answer · 3 errors (1 not passed since)');
    expect(countsLine(countsOf(card({ errors: [{ kind: 'test', message: 'm', count: 1, at: 1, passedLater: true }] })))).toBe('1 error, all passed later');
    expect(countsLine(countsOf(card({ fileCount: 1 })))).toBe('1 file changed');
    expect(isEmpty(countsOf(card()))).toBe(true);
    expect(isEmpty(countsOf(card({ fileCount: 1 })))).toBe(false);
  });

  it("what follows an error: passed later, or only another run passed", () => {
    expect(laterText({ kind: 'test', passedLater: true, otherPassedLater: false })).toBe('passed later');
    expect(laterText({ kind: 'test', passedLater: false, otherPassedLater: true })).toBe('a later test run passed');
    expect(laterText({ kind: 'build', passedLater: false, otherPassedLater: true })).toBe('a later build or check passed');
    expect(laterText({ kind: 'test', passedLater: false })).toBe('');
  });

  it('the heading, a helper and an error', () => {
    const at = (h: number, m: number) => new Date(2026, 9, 14, h, m).getTime();
    const now = at(17, 0);
    expect(awayText(at(14, 10), at(16, 35), now)).toBe('While you were away · 2:10 PM to 4:35 PM (2 h 25 min)');
    expect(helperText({ type: 'general-purpose', description: 'Write the tests', startedAt: at(15, 10), stoppedAt: at(15, 18) }, now)).toBe('general-purpose: Write the tests · 3:10 PM to 3:18 PM');
    expect(helperText({ type: 'Explore', description: '', startedAt: at(15, 10), stoppedAt: null }, now)).toBe('Explore · started 3:10 PM, still running');
    expect(errorText({ kind: 'test', message: 'FAIL a.test.ts', count: 2, at: at(15, 30), passedLater: false }, now)).toBe('Test failed: FAIL a.test.ts (2 times, last 3:30 PM)');
    expect(errorText({ kind: 'build', message: 'error TS2304', count: 1, at: at(15, 30), passedLater: false }, now)).toBe('Build or check failed: error TS2304 (3:30 PM)');
    expect(errorText({ kind: 'claude', message: 'Claude exited unexpectedly', count: 1, at: at(15, 30), passedLater: false }, now)).toBe('Claude: Claude exited unexpectedly (3:30 PM)');
  });
});

describe("homeItems: Home's lines after an ask", () => {
  const line = (files: number) => ({ since: 1, steps: 0, files, commits: 0, helpers: 0, answers: 0, errors: 0, errorsOpen: 0 });
  it("keeps the line shown before for a session the server had no time left for (it comes on the next ask)", () => {
    expect(homeItems({ a: line(1), b: line(2), c: line(3) }, { items: { a: line(5) }, later: ['b'] })).toEqual({ a: line(5), b: line(2) });
  });
  it('a bad reply shows nothing; a reply with no later list is taken as it is', () => {
    expect(homeItems({ a: line(1) }, null)).toEqual({});
    expect(homeItems({ a: line(1) }, { items: { b: line(2) } })).toEqual({ b: line(2) });
    expect(homeItems({ a: line(1) }, { items: {}, later: 'a' })).toEqual({});
  });
});
