import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  waitsForRead, normText, sameWords, foldPictures, PICTURE, matchSent, isQuestion, questionOf, trackedAs, doingNow, howLong, waitingLine,
  addSent, markRead, removeSent, setTracked, sentList, KEEP_MS, MAX_KEPT, CLOCK_SLACK_MS, type SentMsg,
  keptText, forgetSent, sweepSent, MAX_TEXT, MAX_SESSIONS,
} from './sentWaiting';
import type { AskClaudeQuestion } from './askClaude';

// Sent messages stay visible until Claude reads them: the rules on their own.

const at = (h: number, m: number) => new Date(2026, 9, 15, h, m).getTime();
const entry = (text: string, sentAt: number, from = 0, more: Partial<SentMsg> = {}): SentMsg => ({ id: `${text}@${sentAt}`, text, sentAt, from, ...more });
const user = (text: string, ts: number, n?: number) => ({ role: 'user', text, ts, n });
const said = (text: string, ts: number, n?: number) => ({ role: 'assistant', text, ts, n });

describe('what waits to be read', () => {
  it('plain messages do; commands, shell lines and empty ones don\'t', () => {
    expect(waitsForRead('Fix the bug')).toBe(true);
    expect(waitsForRead('@agent-Explore look around')).toBe(true);
    expect(waitsForRead('/compact')).toBe(false);
    expect(waitsForRead('  !ls')).toBe(false);
    expect(waitsForRead('   ')).toBe(false);
  });
});

describe('the same words', () => {
  it('folds spaces, line ends and empty lines', () => {
    expect(normText('  a   b \r\n\r\n c\t d  ')).toBe('a b\nc d');
    expect(sameWords('Fix it\nplease', 'Fix it\r\n\r\n  please ')).toBe('same');
  });
  it('different words are not the same', () => {
    expect(sameWords('yes', 'no')).toBeNull();
    expect(sameWords('yes', 'yes please')).toBeNull();
    expect(sameWords('', '')).toBeNull();
  });
  it('several waiting messages Claude took in as one: each is inside it, as whole lines', () => {
    expect(sameWords('first thing', 'first thing\nsecond thing')).toBe('inside');
    expect(sameWords('second thing', 'first thing\nsecond thing')).toBe('inside');
    expect(sameWords('thing', 'first thing\nsecond thing')).toBeNull();
  });
  it('a very long message the server cut short matches by its start', () => {
    const long = `${'word '.repeat(10)}\nand the end`;
    expect(sameWords(long, `${'word '.repeat(10).trim()}\n…[truncated]`)).toBe('same');
    expect(sameWords('something else', `${'word '.repeat(10).trim()}\n…[truncated]`)).toBeNull();
  });
});

describe('messages with pictures', () => {
  const shot = '/srv/www/webapp/.codeworks/uploads/phone-2026-10-15-140200.png';
  it('a picture\'s path and Claude Code\'s "[Image #n]" are compared as one placeholder', () => {
    expect(foldPictures(`look ${shot} here`)).toBe(`look ${PICTURE} here`);
    expect(foldPictures('look [Image #3] here')).toBe(`look ${PICTURE} here`);
    expect(foldPictures(`"/a b/Shot 1.JPG" and '/c/d.jpeg', /e/f\\ g.gif, /h/i.webp.`)).toBe(`${PICTURE} and ${PICTURE}, ${PICTURE}, ${PICTURE}.`);
    expect(foldPictures('/a/notes.md and /a/b.pngx and x/a.png')).toBe('/a/notes.md and /a/b.pngx and x/a.png');
  });
  it('a sent message with one picture clears when Claude Code shows it as [Image #1]', () => {
    expect(sameWords(`What is wrong here? ${shot}`, 'What is wrong here? [Image #1]')).toBe('same');
    expect(sameWords(`${shot}\nWhat is wrong here?`, '[Image #1]\nWhat is wrong here?')).toBe('same');
    const e = entry(`Fix this ${shot}`, at(14, 0), 0);
    expect(matchSent([e], [user('Fix this [Image #1]', at(14, 1), 0)]).get(e.id)).toBe(0);
  });
  it('and with two pictures', () => {
    const two = `Compare ${shot} with "/srv/www/webapp/.codeworks/uploads/My Screen.jpg" please`;
    expect(sameWords(two, 'Compare [Image #1] with [Image #2] please')).toBe('same');
    const e = entry(two, at(14, 0), 0);
    expect(matchSent([e], [user('Compare [Image #2] with [Image #3] please', at(14, 1), 0)]).get(e.id)).toBe(0);
    // The words around the pictures still have to match.
    expect(sameWords(two, 'Compare [Image #1] with [Image #2] later')).toBeNull();
    expect(sameWords(two, 'Compare [Image #1] please')).toBeNull();
  });
});

describe('finding sent messages in the transcript', () => {
  it('a message of the owner\'s with the same words, from its place in the transcript on', () => {
    const e = entry('Run the tests', at(14, 2), 2);
    expect(matchSent([e], [user('Run the tests', at(13, 0), 0), said('ok', at(13, 1), 1)]).size).toBe(0); // the same words, sent before
    expect(matchSent([e], [user('Run the tests', at(13, 0), 0), said('ok', at(13, 1), 1), said('Run the tests', at(14, 3), 2)]).size).toBe(0); // Claude's
    expect(matchSent([e], [user('Run the tests', at(13, 0), 0), said('ok', at(13, 1), 1), user('Run the tests', at(14, 3), 2)]).get(e.id)).toBe(2);
  });
  it('without a known place, an older message with the same words doesn\'t count', () => {
    const e = entry('go', at(14, 0), -1);
    expect(matchSent([e], [user('go', at(14, 0) - CLOCK_SLACK_MS - 1000, 0)]).size).toBe(0);
    expect(matchSent([e], [user('go', at(14, 0) - 30_000, 0)]).get(e.id)).toBe(0); // the box's clock a little behind
  });
  it('the same words sent twice need two messages; the second waits until the second turns up', () => {
    const a = entry('yes', at(14, 0), 0), b = entry('yes', at(14, 1), 0);
    const one = matchSent([a, b], [user('yes', at(14, 0), 0)]);
    expect(one.get(a.id)).toBe(0);
    expect(one.has(b.id)).toBe(false);
    // Once the first is marked read, its message isn't taken again.
    expect(matchSent([{ ...a, n: 0 }, b], [user('yes', at(14, 0), 0)]).size).toBe(0);
    expect(matchSent([{ ...a, n: 0 }, b], [user('yes', at(14, 0), 0), user('yes', at(14, 2), 1)]).get(b.id)).toBe(1);
  });
  it('two waiting messages taken in as one are both read', () => {
    const a = entry('first', at(14, 0), 0), b = entry('second', at(14, 1), 0);
    const found = matchSent([a, b], [user('first\nsecond', at(14, 2), 0)]);
    expect(found.get(a.id)).toBe(0);
    expect(found.get(b.id)).toBe(0);
  });
  it('no transcript yet: nothing found', () => {
    expect(matchSent([entry('x', 1)], null).size).toBe(0);
  });
});

describe('questions', () => {
  it('a "?" ending a word or sentence; not one in a link or a code block', () => {
    expect(isQuestion('Did the tests pass?')).toBe(true);
    expect(isQuestion('Why? Tell me')).toBe(true);
    expect(isQuestion('is it "done?" then')).toBe(true);
    expect(isQuestion('Open https://x/page?a=1 now')).toBe(false);
    expect(isQuestion('Run this:\n```\nls -d ?\n```')).toBe(false);
    expect(isQuestion('Do it.')).toBe(false);
  });
  it('goes on the list as the owner\'s words, without the helper it was sent to', () => {
    expect(questionOf('@agent-Explore where is it?')).toBe('where is it?');
    expect(questionOf(' where is it? ')).toBe('where is it?');
  });
  it('already on the list: the question it was put there as, or the same words asked since it was sent', () => {
    const e = entry('Is it done?', at(14, 0));
    const q = (id: string, text: string, askedAt: number) => ({ id, text, askedAt } as AskClaudeQuestion);
    expect(trackedAs({ ...e, qid: 'q7' }, null)).toBe('q7');
    expect(trackedAs(e, [q('q1', 'Is it done?', at(13, 0))])).toBeNull(); // asked an hour before
    expect(trackedAs(e, [q('q1', 'Is it done?', at(13, 0)), q('q2', ' Is it  done? ', at(14, 1))])).toBe('q2');
    expect(trackedAs(e, undefined)).toBeNull();
  });
});

describe('the waiting line', () => {
  const sent = { sentAt: at(14, 2) };
  it('says when it was sent and what Claude is busy with, and for how long', () => {
    expect(waitingLine(sent, { status: 'working', activity: 'Running: npm test' }, at(14, 1), at(14, 4)))
      .toBe("Sent 2:02 PM · waiting for Claude to read it; it's busy with Running: npm test, 3 min");
    expect(waitingLine(sent, { status: 'working', activity: 'Reading a.ts' }, at(14, 4), at(14, 4) + 20_000))
      .toBe("Sent 2:02 PM · waiting for Claude to read it; it's busy with Reading a.ts, under a minute");
    expect(waitingLine(sent, { status: 'working', activity: 'Waiting for your next prompt' }, 0, at(14, 4))).toBe("Sent 2:02 PM · waiting for Claude to read it; it's busy");
  });
  it('idle, waiting on the owner, or not running', () => {
    expect(waitingLine(sent, { status: 'idle', activity: '' }, 0, at(14, 4))).toBe('Sent 2:02 PM · waiting for Claude to read it');
    expect(waitingLine(sent, { status: 'needs_input', activity: '' }, 0, at(14, 4))).toBe('Sent 2:02 PM · waiting for Claude to read it; Claude is waiting on you first (a question or a permission prompt)');
    expect(waitingLine(sent, { status: 'done', activity: '' }, 0, at(14, 4))).toBe("Sent 2:02 PM · waiting for Claude to read it; this session isn't running");
  });
  it('how long, in plain words', () => {
    expect(howLong(59_000)).toBe('under a minute');
    expect(howLong(-5)).toBe('under a minute');
    expect(howLong(3 * 60_000)).toBe('3 min');
    expect(howLong(60 * 60_000)).toBe('1 hr');
    expect(howLong(65 * 60_000)).toBe('1 hr 5 min');
    expect(doingNow('Finished responding')).toBe('');
  });
});

describe('the list kept in this browser', () => {
  let k = 0;
  let sid = '';
  // The entries are stamped on 2026-10-15 and the list drops what is over a day old by the clock: pin the clock to that
  // day, or every run after 2026-10-16 14:00 throws the entries away mid-test.
  beforeEach(() => { localStorage.clear(); sid = `T${++k}`; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(14, 30)); });
  afterEach(() => { vi.useRealTimers(); });

  it('adds, marks read, tracks and removes; it is saved per session', () => {
    const a = addSent(sid, 'one?', 3, at(14, 0));
    const b = addSent(sid, 'two', 4, at(14, 1));
    expect(sentList(sid).map((e) => e.text)).toEqual(['one?', 'two']);
    expect(JSON.parse(localStorage.getItem(`cw-sent:${sid}`)!)).toHaveLength(2);
    markRead(sid, new Map([[a.id, 5]]), at(14, 2));
    expect(sentList(sid).find((e) => e.id === a.id)).toMatchObject({ n: 5, readAt: at(14, 2) });
    setTracked(sid, a.id, 'q3');
    expect(sentList(sid).find((e) => e.id === a.id)?.qid).toBe('q3');
    removeSent(sid, b.id);
    expect(sentList(sid).map((e) => e.id)).toEqual([a.id]);
    removeSent(sid, a.id);
    expect(localStorage.getItem(`cw-sent:${sid}`)).toBeNull();
  });

  it('a message is kept as the server typed it, without control characters, so it turns up in the transcript (review 2026-10-16)', () => {
    const e = addSent(sid, 'look\x1b[201~ at\u009b this\r\nnow', 0, at(14, 0));
    expect(e.text).toBe('look[201~ at this\nnow');
    expect(sentList(sid)[0].text).toBe('look[201~ at this\nnow');
    // Claude's transcript holds what was typed: the bubble matches it and stops waiting.
    expect(matchSent(sentList(sid), [{ role: 'user', text: 'look[201~ at this\nnow', ts: at(14, 0), n: 1 }])).toEqual(new Map([[e.id, 1]]));
  });

  it('a read message is never marked again (its place stays)', () => {
    const a = addSent(sid, 'x', 0, at(14, 0));
    markRead(sid, new Map([[a.id, 2]]), at(14, 1));
    markRead(sid, new Map([[a.id, 9]]), at(14, 2));
    expect(sentList(sid)[0]).toMatchObject({ n: 2, readAt: at(14, 1) });
  });

  it('another tab or window of this browser changing the list is seen here', () => {
    addSent(sid, 'here', 0, Date.now());
    expect(sentList(sid).map((e) => e.text)).toEqual(['here']);
    const there = [entry('here', Date.now()), entry('from there', Date.now())];
    localStorage.setItem(`cw-sent:${sid}`, JSON.stringify(there));
    window.dispatchEvent(new StorageEvent('storage', { key: `cw-sent:${sid}` }));
    expect(sentList(sid).map((e) => e.text)).toEqual(['here', 'from there']);
  });

  it('keeps a day and the newest ones only', () => {
    const now = Date.now();
    for (let i = 0; i < MAX_KEPT + 5; i++) addSent(sid, `m${i}`, 0, now);
    expect(sentList(sid)).toHaveLength(MAX_KEPT);
    expect(sentList(sid)[0].text).toBe('m5');
    const old = `T${++k}`;
    localStorage.setItem(`cw-sent:${old}`, JSON.stringify([entry('old', now - KEEP_MS - 1), entry('new', now - 1000), { junk: true }]));
    expect(sentList(old).map((e) => e.text)).toEqual(['new']);
  });
});

describe('the lists never fill this browser\'s storage (review 2026-10-16)', () => {
  const stored = () => Object.keys(localStorage).filter((k) => k.startsWith('cw-sent:')).sort();
  beforeEach(() => { localStorage.clear(); });

  it('a very long message is kept as its start, cut at a space, and still matches the transcript', () => {
    const long = `${'word '.repeat(2000)}the end`;
    const kept = keptText(long);
    expect(kept.length).toBeLessThanOrEqual(MAX_TEXT + 20);
    expect(kept.endsWith('word\n…[truncated]')).toBe(true);
    expect(keptText(kept)).toBe(kept); // never cut twice
    expect(keptText('short')).toBe('short');
    // The transcript has it whole, cut by the server at another place, or as part of a longer message.
    expect(sameWords(kept, long)).toBe('same');
    expect(sameWords(kept, `${'word '.repeat(3000).trim()}\n…[truncated]`)).toBe('same');
    expect(sameWords(kept, `first thing\n${long}`)).toBe('inside');
    expect(sameWords(kept, 'word word')).toBeNull();
    expect(sameWords(`${' '.repeat(MAX_TEXT + 100)}x`, 'anything')).toBeNull();
    const e = addSent('L', long, 0, Date.now());
    expect(e.text).toBe(kept);
    expect(JSON.parse(localStorage.getItem('cw-sent:L')!)[0].text).toBe(kept);
  });

  it('the sweep drops lists with nothing from the last day (and unreadable ones), and cuts long old texts', () => {
    const now = Date.now();
    localStorage.setItem('cw-sent:old', JSON.stringify([entry('old', now - KEEP_MS - 1)]));
    localStorage.setItem('cw-sent:junk', 'not json');
    localStorage.setItem('cw-sent:mixed', JSON.stringify([entry('gone', now - KEEP_MS - 1), entry('x'.repeat(MAX_TEXT * 3), now - 1000)]));
    localStorage.setItem('cw-draft:old', 'a draft is not touched');
    sweepSent(now);
    expect(stored()).toEqual(['cw-sent:mixed']);
    const left = JSON.parse(localStorage.getItem('cw-sent:mixed')!);
    expect(left).toHaveLength(1);
    expect(left[0].text.length).toBeLessThanOrEqual(MAX_TEXT + 20);
    expect(localStorage.getItem('cw-draft:old')).toBe('a draft is not touched');
  });

  it('only the sessions sent to most recently keep a list: a new session\'s first message tidies the others', () => {
    const now = Date.now();
    for (let i = 0; i < MAX_SESSIONS + 5; i++) localStorage.setItem(`cw-sent:s${String(i).padStart(2, '0')}`, JSON.stringify([entry(`m${i}`, now - 60_000 + i)]));
    addSent('newest', 'hello', 0, now);
    const left = stored();
    expect(left).toHaveLength(MAX_SESSIONS);
    expect(left).toContain('cw-sent:newest');
    expect(left).not.toContain('cw-sent:s00');
    expect(left).toContain(`cw-sent:s${MAX_SESSIONS + 4}`);
  });

  it('a session that ended: its list goes, from storage and from the screen', () => {
    addSent('ended', 'are you there?', 0, Date.now());
    expect(sentList('ended')).toHaveLength(1);
    forgetSent('ended');
    expect(localStorage.getItem('cw-sent:ended')).toBeNull();
    expect(sentList('ended')).toHaveLength(0);
  });
});
