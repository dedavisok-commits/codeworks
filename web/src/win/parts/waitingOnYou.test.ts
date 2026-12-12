import { describe, it, expect, beforeEach } from 'vitest';
import type { CwEvent, SessionView } from '../../lib/types';
import {
  CLOSED_SHOWN_MS, badgeIsNews, badgeOf, checkDone, checkLines, closedByClaude, entryShowsText, heldBy, lastClaudeAnswer, needsYouAfterHandOver, labelOf, lastAnswerAt, lastWonEvent, readDrafts, readOpen, readSeen, reworkedAfterRefusal, safeUrl, saveDraft, saveDrafts, saveOpen, saveSeen, sentLine, sessionRunning, sortTasks, splitBlocks, splitLinks,
  wantEnded, wonUrl,
  type WonTask, type WonThreadEntry,
} from './waitingOnYou';

// Waiting On You: the pure parts of the window.

const T = (o: Partial<WonTask> = {}): WonTask => ({
  id: 'w1', title: 'Sign in to the Play Console', details: '', urls: [], steps: [], addedBy: { sessionId: 'S1', tmux: 'cw-webapp-1' },
  addedAt: 1000, updatedAt: 1000, status: 'open', thread: [], ...o,
});
const sess = (o: Partial<SessionView> = {}): SessionView => ({
  id: 'S1aaaaaaaaaa', tmux: 'cw-webapp-1', project: 'webapp', cwd: '/srv/www/webapp', status: 'idle', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks', ...o,
});

describe('links', () => {
  it('only http and https addresses are ever links', () => {
    expect(safeUrl('https://play.google.com/console')).toBe('https://play.google.com/console');
    expect(safeUrl(' http://localhost:5173/ ')).toBe('http://localhost:5173/');
    for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ftp://x.com', 'vbscript:x', '//evil.com', 'not a url', '', 42, null]) {
      expect(safeUrl(bad)).toBeNull();
    }
  });

  it('picks out the addresses in text, leaving sentence punctuation outside', () => {
    expect(splitLinks('Open https://play.google.com/console, then sign in.')).toEqual([
      { text: 'Open ' }, { url: 'https://play.google.com/console', text: 'https://play.google.com/console' }, { text: ', then sign in.' },
    ]);
    expect(splitLinks('(see https://example.com/a.)')).toEqual([{ text: '(see ' }, { url: 'https://example.com/a', text: 'https://example.com/a' }, { text: '.)' }]);
    // A ")" that closes a "(" inside the address stays in it.
    expect(splitLinks('https://en.wikipedia.org/wiki/Tab_(interface) here')[0]).toEqual({ url: 'https://en.wikipedia.org/wiki/Tab_(interface)', text: 'https://en.wikipedia.org/wiki/Tab_(interface)' });
    expect(splitLinks('no links, javascript:alert(1) and ftp://x.com stay text')).toEqual([{ text: 'no links, javascript:alert(1) and ftp://x.com stay text' }]);
    expect(splitLinks('')).toEqual([]);
  });

  it('splits fenced code blocks from the text, as the Conversation window does', () => {
    expect(splitBlocks('Run this:\n```bash\nnpm test\n```\nThen tell me.')).toEqual([{ text: 'Run this:' }, { code: 'npm test' }, { text: 'Then tell me.' }]);
    expect(splitBlocks('plain')).toEqual([{ text: 'plain' }]);
    expect(splitBlocks('\n\n')).toEqual([]);
  });
});

describe('the list', () => {
  it('open tasks in the order they were added, done ones newest first', () => {
    const r = sortTasks([
      T({ id: 'w3', addedAt: 30 }), T({ id: 'w1', addedAt: 10 }), T({ id: 'w2', status: 'done', doneAt: 50 }), T({ id: 'w4', status: 'done', doneAt: 90 }), T({ id: 'w5', addedAt: 10 }),
    ]);
    expect(r.open.map((t) => t.id)).toEqual(['w1', 'w5', 'w3']);
    expect(r.done.map((t) => t.id)).toEqual(['w4', 'w2']);
  });

  it('the badge: what is waiting for Claude, or that Claude answered since the row was last open', () => {
    expect(badgeOf({ kind: 'explain', sessionId: 'S1', at: 1 }, [], 0)).toBe('Asked for more · waiting for Claude');
    expect(badgeOf({ kind: 'ask', text: 'Which account?', sessionId: 'S1', at: 1 }, [], 0)).toBe('Question sent · waiting for Claude');
    const thread = [{ from: 'owner' as const, kind: 'explain' as const, text: '', at: 5 }, { from: 'claude' as const, kind: 'answer' as const, text: 'Like this.', at: 9 }];
    expect(lastAnswerAt(thread)).toBe(9);
    expect(badgeOf(undefined, thread, 0)).toBe('Claude answered');
    expect(badgeOf(undefined, thread, 9)).toBe('');
    expect(badgeOf(undefined, [], 0)).toBe('');
    // A plan row marked done: Claude is told to tick it.
    expect(badgeOf({ kind: 'done', sessionId: 'S1', at: 1 }, [], 0, true)).toBe('Marked done · Claude is told to tick it');
    expect(badgeOf({ kind: 'done', sessionId: 'S1', at: 1 }, [], 0)).toBe('');
  });

  it("who added it: the session's name as its tab shows it, else its tmux name, else its id", () => {
    expect(labelOf('S1', 'cw-webapp-1', [sess({ id: 'S1', name: 'Login fix' })])).toBe('Login fix');
    expect(labelOf('S1', undefined, [sess({ id: 'S1' })])).toBe('webapp-1');
    expect(labelOf('S9', 'cw-webapp-4', [])).toBe('webapp-4');
    expect(labelOf('abcdef0123456789', undefined, [])).toBe('session abcdef01');
  });

  it("the newest Waiting On You event is the one that reloads the window", () => {
    const ev = (id: number, kind: string) => ({ id, kind }) as CwEvent;
    expect(lastWonEvent([ev(1, 'waiting_on_you_added'), ev(2, 'ask_claude_answered'), ev(3, 'waiting_on_you_answered'), ev(4, 'prompt')])).toBe(3);
    expect(lastWonEvent([ev(1, 'waiting_done')])).toBe(0);
  });

  it('the list address names the project', () => {
    expect(wonUrl('/srv/www/a b')).toBe('/api/waiting-on-you?project=%2Fsrv%2Fwww%2Fa%20b');
    expect(wonUrl('/srv/www/x', true)).toBe('/api/waiting-on-you?project=%2Fsrv%2Fwww%2Fx&hashOnly=1');
  });
});

describe('the line after a button', () => {
  const s = sess();
  it("names the session it went to, or says it waits until that session runs", () => {
    expect(sentLine('ask', s, {})).toBe("Question sent. Sent to Claude in cw-webapp-1; it arrives at Claude's next step.");
    expect(sentLine('explain', s, null)).toBe("Asked for a fuller explanation. Sent to Claude in cw-webapp-1; it arrives at Claude's next step.");
    expect(sentLine('done', sess({ status: 'done' }), {})).toBe("Marked done. That session isn't running: it will get it when it runs again.");
    // Without the server's line: where the reply says it went (sentTo), not where the window is.
    expect(sentLine('done', s, { sentTo: { sessionId: 'S2', label: 'cw-webapp-2', state: 'ended' } })).toBe("Marked done. That session isn't running: it will get it when it runs again.");
    expect(sentLine('done', sess({ status: 'done' }), { sentTo: { sessionId: 'S2', label: 'cw-webapp-2', state: 'live' } })).toBe("Marked done. Sent to Claude in cw-webapp-2; it arrives at Claude's next step.");
  });
  it("the server's own words win; Reopen tells Claude nothing", () => {
    expect(sentLine('ask', s, { note: 'It waits until cw-webapp-1 runs again.' })).toBe('It waits until cw-webapp-1 runs again.');
    // As the server answers (services/waitingOnYou.ts act): its note is the whole line.
    const server = { sentTo: { sessionId: 'S1aaaaaaaaaa', label: 'cw-webapp-1', state: 'quiet' as const }, note: "Question sent. Saved for Claude in cw-webapp-1. CodeWorks hasn't heard from Claude there in the last minute, so it arrives once Claude checks in again." };
    expect(sentLine('ask', s, server)).toBe(server.note);
    expect(sentLine('reopen', s, { task: T(), note: 'Reopened. Nothing was sent to Claude.' })).toBe('Reopened. Nothing was sent to Claude.');
    // Only `note` is the server's words: a reply echoing the owner's own question back (`text`) never shows as a status.
    expect(sentLine('ask', s, { text: 'Which Google account?' } as never)).toBe("Question sent. Sent to Claude in cw-webapp-1; it arrives at Claude's next step.");
    expect(sentLine('reopen', s, {})).toBe("Reopened: it is back in your list. Claude isn't told; use Ask… if you want to tell it why.");
    // A question the Done carried still goes: never "isn't told".
    expect(sentLine('reopen', s, { sentTo: { sessionId: 'S1', label: 'cw-webapp-1', state: 'live' } })).toBe('Reopened: it is back in your list. Your earlier question still goes to Claude in cw-webapp-1.');
  });
});

describe("a thread entry's text", () => {
  it("shows only the owner's own question and Claude's answers and changes, never a button's entry as his words", () => {
    expect([['owner', 'ask'], ['owner', 'explain'], ['owner', 'done'], ['owner', 'reopen'], ['claude', 'answer'], ['claude', 'update'], ['claude', 'done']]
      .map(([from, kind]) => entryShowsText({ from, kind } as never))).toEqual([true, false, false, false, true, true, false]);
  });
});

describe('Explain more and Ask… wait while a request is on its way', () => {
  it("one request per task on the server: while Claude hasn't been handed the last one, a second would replace it", () => {
    expect(heldBy(undefined)).toEqual({ explain: '', ask: '', handle: '', line: '' });
    const ask = heldBy({ kind: 'ask', text: 'Which account?', sessionId: 'S1', at: 1 });
    expect(ask.explain).toBe('Waiting for Claude to pick up your question first');
    expect(ask.ask).toBe('Waiting for Claude to pick up your question first');
    const explain = heldBy({ kind: 'explain', sessionId: 'S1', at: 1 });
    expect(explain.explain).toBeTruthy();
    expect(explain.ask).toBe('Waiting for Claude to pick up your request for more first');
    // A plan row marked done: Claude must still be told to tick it, so the others wait too.
    expect(heldBy({ kind: 'done', sessionId: 'S1', at: 1 }).ask).toBeTruthy();
    // Handed: Claude has it, so a new question can go; only a second Explain more stays greyed out.
    expect(heldBy({ kind: 'ask', sessionId: 'S1', at: 1, handedAt: 2 })).toEqual({ explain: '', ask: '', handle: '', line: '' });
    expect(heldBy({ kind: 'explain', sessionId: 'S1', at: 1, handedAt: 2 })).toEqual({ explain: 'You already asked for more: waiting for Claude to answer', ask: '', handle: '', line: 'Already asked for more: waiting for Claude.' });
  });

  it("nothing waits for a session that isn't running: it would wait for good, and the server moves the request on", () => {
    const line = "Your last request waits for a session that isn't running. Explain more, Ask… or Handle it for me sends it on to a session of this project that runs.";
    expect(heldBy({ kind: 'ask', text: 'Which account?', sessionId: 'S0', at: 1 }, true)).toEqual({ explain: '', ask: '', handle: '', line });
    expect(heldBy({ kind: 'explain', sessionId: 'S0', at: 1 }, true)).toEqual({ explain: '', ask: '', handle: '', line });
    expect(heldBy({ kind: 'explain', sessionId: 'S0', at: 1, handedAt: 2 }, true)).toEqual({ explain: '', ask: '', handle: '', line });
    expect(heldBy({ kind: 'done', sessionId: 'S0', at: 1 }, true)).toEqual({ explain: '', ask: '', handle: '', line: '' });
    // Which session that is: one the store doesn't know, or one that ended; a turn that failed still runs.
    const sessions = [sess({ id: 'S1' }), sess({ id: 'S2', status: 'done' }), sess({ id: 'S3', status: 'failed' }), sess({ id: 'S4', tmux: undefined })];
    expect(['S1', 'S2', 'S3', 'S4', 'S9'].map((id) => wantEnded({ sessionId: id }, sessions))).toEqual([false, true, false, true, true]);
    expect(wantEnded(undefined, sessions)).toBe(false);
    expect(sessionRunning(sess({ status: 'failed' }))).toBe(true);
  });
});

describe('what this browser remembers', () => {
  beforeEach(() => localStorage.clear());
  it('open rows and seen answers, per project; bad stored values read as nothing', () => {
    saveOpen('/p', new Set(['w1', 'plan:abc']));
    expect([...readOpen('/p')]).toEqual(['w1', 'plan:abc']);
    expect(readOpen('/other').size).toBe(0);
    saveSeen('/p', { w1: 9 });
    expect(readSeen('/p')).toEqual({ w1: 9 });
    localStorage.setItem('cw-won-open:/p', '{not json');
    localStorage.setItem('cw-won-seen:/p', '[1,2]');
    expect(readOpen('/p').size).toBe(0);
    expect(readSeen('/p')).toEqual({});
  });
});

describe('Check the list and Handle it for me', () => {
  const entry = (from: string, kind: WonThreadEntry['kind'], at: number, text = 'x'): WonThreadEntry => ({ from, kind, text, at });

  it('the badges: being checked, handed over, and an answer after a hand-over that leaves it open says it needs him', () => {
    expect(badgeOf({ kind: 'check', sessionId: 'S1', at: 1 }, [], 0)).toBe('Being checked by Claude');
    expect(badgeOf({ kind: 'handle', sessionId: 'S1', at: 1 }, [], 0)).toBe('Handed to Claude · waiting for what it did');
    const needs = [entry('owner', 'handle', 1), entry('claude', 'answer', 2)];
    expect(needsYouAfterHandOver(needs)).toBe(true);
    expect(badgeOf(undefined, needs, 0)).toBe('Claude says this needs you');
    expect(badgeOf(undefined, needs, 2)).toBe('');
    expect(needsYouAfterHandOver([...needs, entry('claude', 'done', 3)])).toBe(false);
    expect(needsYouAfterHandOver([entry('claude', 'answer', 2)])).toBe(false);
    expect(badgeOf(undefined, [entry('claude', 'answer', 2)], 0)).toBe('Claude answered');
    expect(badgeIsNews('Claude says this needs you')).toBe(true);
    expect(badgeIsNews('Being checked by Claude')).toBe(false);
  });

  it('a hand-over holds a second one and Explain more, never Ask…; a check holds nothing', () => {
    expect(heldBy({ kind: 'check', sessionId: 'S1', at: 1 })).toEqual({ explain: '', ask: '', handle: '', line: '' });
    const h = heldBy({ kind: 'handle', sessionId: 'S1', at: 1, handedAt: 2 });
    expect(h).toEqual({ explain: 'Already handed to Claude: waiting for what it did', ask: '', handle: 'Already handed to Claude: waiting for what it did', line: 'Handed to Claude: what it did, or why it needs you, shows here when it comes. Ask… adds to it.' });
    // Its session ended: nothing waits, so Handle it for me sends it on.
    expect(heldBy({ kind: 'handle', sessionId: 'S0', at: 1 }, true).handle).toBe('');
    // A question on its way doesn't hold it: the server carries the question along with the hand-over.
    expect(heldBy({ kind: 'ask', text: 'Which?', sessionId: 'S1', at: 1 }).handle).toBe('');
  });

  it("the check's lines: each session's items and how far it got, then what was left out or not sent", () => {
    const clock = (at: number) => `@${at}`;
    expect(checkLines({
      at: 1, none: ['w9', 'w8'], skipped: ['w3'],
      to: [
        { sessionId: 'A', ids: ['w1'], label: 'cw-a-1', state: 'live', left: 0, reportedAt: 5 },
        { sessionId: 'B', ids: ['w2', 'w4'], label: 'cw-b-1', state: 'quiet', left: 2 },
        { sessionId: 'C', ids: ['w5'], label: 'cw-c-1', state: 'ended', left: 1 },
      ],
    }, clock).map((l) => [l.tone, l.text])).toEqual([
      ['ok', 'cw-a-1: 1 item · reported back @5'],
      ['wait', 'cw-b-1: 2 items · going through them, once Claude there checks in again (2 left)'],
      ['warn', "cw-c-1: 1 item · 1 item left, and that session isn't running: start a session in this project, then press Check the list again"],
      ['wait', "1 item left out: it already waits for Claude's answer to your earlier request"],
      ['warn', '2 items not sent: no session of this project was running to take them. Start a session in this project, then press Check the list again'],
    ]);
    expect(checkDone({ at: 1, none: [], skipped: [], to: [{ sessionId: 'A', ids: ['w1'], label: 'a', state: 'live', left: 0, reportedAt: 2 }] })).toBe(true);
  });

  it('what Claude closed after a check or hand-over in the last day is kept apart from the Done group, with its answer', () => {
    const now = 10 * 24 * 3600_000;
    const t = (o: Partial<WonTask>): WonTask => ({ id: 'w1', title: 't', details: '', urls: [], steps: [], addedBy: { sessionId: 'S1' }, addedAt: 0, updatedAt: 0, status: 'done', thread: [], ...o });
    const handled = t({ id: 'w1', doneBy: 'claude', doneAt: now - 1000, thread: [entry('owner', 'handle', now - 5000), entry('claude', 'answer', now - 1000, 'Did it.\nMore.')] });
    const checked = t({ id: 'w2', doneBy: 'claude', doneAt: now - 1000, thread: [entry('owner', 'check', now - 5000)] });
    const byHim = t({ id: 'w3', doneBy: 'owner', doneAt: now - 1000, thread: [entry('owner', 'check', now - 5000)] });
    const old = t({ id: 'w4', doneBy: 'claude', doneAt: now - CLOSED_SHOWN_MS - 1, thread: [entry('owner', 'handle', 0)] });
    const plain = t({ id: 'w5', doneBy: 'claude', doneAt: now - 1000 });
    const r = closedByClaude([handled, checked, byHim, old, plain], now);
    expect(r.closed.map((c) => [c.task.id, c.after])).toEqual([['w1', 'handle'], ['w2', 'check']]);
    expect(r.rest.map((x) => x.id)).toEqual(['w3', 'w4', 'w5']);
    expect(lastClaudeAnswer(handled.thread)).toBe('Did it.');
    expect(lastClaudeAnswer(checked.thread)).toBe('');
  });

  it('the line after Handle it for me, when the server gives none', () => {
    const s = sess({ id: 'S1' });
    expect(sentLine('handle', s, { sentTo: { sessionId: 'S2', label: 'cw-x-2', state: 'live' } })).toBe('Handed to Claude in cw-x-2. It does it itself if it can and marks it done, or says here why it needs you.');
    expect(sentLine('handle', s, { note: 'From the server.' })).toBe('From the server.');
  });
});

describe('Refuse', () => {
  const refused: WonThreadEntry = { from: 'owner', kind: 'refuse', text: 'Wrong account.', at: 10 };
  it('the badge says it is refused and being reworked; once Claude rewrites it, that it reworked it (news, until opened)', () => {
    expect(badgeOf({ kind: 'refuse', text: 'Wrong account.', sessionId: 'S1', at: 1 }, [refused], 0)).toBe('Refused · Claude is reworking it');
    const after: WonThreadEntry[] = [refused, { from: 'claude', kind: 'answer', text: 'Rewrote it.', at: 20, sessionId: 'S1' }, { from: 'claude', kind: 'update', text: 'Claude changed the details.', at: 20, sessionId: 'S1' }];
    expect(reworkedAfterRefusal(after)).toBe(true);
    expect(reworkedAfterRefusal([refused, { from: 'claude', kind: 'answer', text: 'On it.', at: 20 }])).toBe(false);
    expect(reworkedAfterRefusal([{ from: 'claude', kind: 'update', text: 'x', at: 5 }, refused])).toBe(false);
    expect(badgeOf(undefined, after, 0)).toBe('Claude reworked it');
    expect(badgeIsNews('Claude reworked it')).toBe(true);
    expect(badgeIsNews('Refused · Claude is reworking it')).toBe(false);
    expect(badgeOf(undefined, after, 20)).toBe('');
  });

  it('while refused, Explain more and Handle it for me wait; Ask… stays free (it adds to what he said)', () => {
    const h = heldBy({ kind: 'refuse', text: 'No.', sessionId: 'S1', at: 1, handedAt: 2 });
    expect(h).toEqual({ explain: 'You refused it: Claude is reworking it', ask: '', handle: 'You refused it: Claude is reworking it', line: 'Refused: Claude is rewriting it the way you asked, or closing it with why. Ask… or Refuse… adds to what you said.' });
    expect(heldBy({ kind: 'refuse', text: 'No.', sessionId: 'S1', at: 1 }).line).toBe('Refused: waiting for Claude to pick it up. Ask… or Refuse… adds to what you said.');
    expect(heldBy({ kind: 'refuse', text: 'No.', sessionId: 'S1', at: 1 }, true).explain).toBe('');
  });

  it('his words show in the thread; the line after it; what Claude closed after a refusal shows at the top', () => {
    expect(entryShowsText({ from: 'owner', kind: 'refuse' })).toBe(true);
    expect(sentLine('refuse', sess(), { sentTo: { sessionId: 'S1', label: 'cw-webapp-1', state: 'live' } })).toBe('Refusal sent to Claude in cw-webapp-1. It rewrites it the way you asked, or closes it with why.');
    const closed = T({ status: 'done', doneBy: 'claude', doneAt: 30, thread: [refused, { from: 'claude', kind: 'done', text: 'Claude marked it done.', at: 30 }] });
    expect(closedByClaude([closed], 40).closed).toEqual([{ task: closed, after: 'refuse' }]);
  });

  it('what is typed in the boxes is kept in this browser until sent or emptied', () => {
    localStorage.clear();
    expect(readDrafts('/p')).toEqual({});
    saveDrafts('/p', { 'refuse:w1': 'Wrong account.', 'ask:w2': '' });
    expect(readDrafts('/p')).toEqual({ 'refuse:w1': 'Wrong account.' });
    expect(readDrafts('/q')).toEqual({});
    saveDrafts('/p', {});
    expect(localStorage.getItem('cw-won-drafts:/p')).toBeNull();
    localStorage.setItem('cw-won-drafts:/p', '[1,2]');
    expect(readDrafts('/p')).toEqual({});
  });

  it('review: the badge follows his latest hand-over or refusal, and an answer to a later question is just an answer', () => {
    const handed: WonThreadEntry = { from: 'owner', kind: 'handle', text: 'x', at: 5 };
    const rewrote: WonThreadEntry = { from: 'claude', kind: 'update', text: 'Claude changed the details.', at: 20 };
    const answered: WonThreadEntry = { from: 'claude', kind: 'answer', text: 'Rewrote it.', at: 20 };
    expect(badgeOf(undefined, [handed, refused, answered, rewrote], 0)).toBe('Claude reworked it');
    expect(needsYouAfterHandOver([handed, refused, answered])).toBe(false);
    const asked: WonThreadEntry = { from: 'owner', kind: 'ask', text: 'And the link?', at: 30 };
    expect(badgeOf(undefined, [refused, rewrote, asked, { from: 'claude', kind: 'answer', text: 'Here.', at: 40 }], 25)).toBe('Claude answered');
    expect(heldBy({ kind: 'refuse', text: 'No.', sessionId: 'S1', at: 1 }, true).line).toBe("Your refusal waits for a session that isn't running. Refuse… or Ask… sends it on to a session of this project that runs.");
  });

  it('review: one box saved at a time, so two windows of a project keep each other\'s drafts', () => {
    localStorage.clear();
    saveDraft('/p', 'refuse:w1', 'From window A.');
    saveDraft('/p', 'ask:w2', 'From window B.');
    expect(readDrafts('/p')).toEqual({ 'refuse:w1': 'From window A.', 'ask:w2': 'From window B.' });
    saveDraft('/p', 'refuse:w1', '');
    expect(readDrafts('/p')).toEqual({ 'ask:w2': 'From window B.' });
  });
});
