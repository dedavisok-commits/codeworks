import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { CwEvent } from '../../lib/types';
import type { AskClaudeAnswer, AskClaudeQuestion } from './askClaude';

const calls: Array<{ path: string; body?: unknown }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return { question: {} }; }) };
});

const {
  askAdd, askAccept, askDeeper, askResubmit, lastAskEvent, short, fmtTime, splitAnswers, sortForWindow, statusLine, answerNotes, interleaveNotes,
} = await import('./askClaude');

/** Today at h:m (local time), so times print without a date. */
const at = (h: number, m: number, day = 0) => new Date(2026, 9, 12 + day, h, m).getTime();
const NOW = at(11, 0);
const q = (over: Partial<AskClaudeQuestion> = {}): AskClaudeQuestion => ({
  id: 'q1', text: 'What is 7 times 6?', askedAt: at(10, 42), status: 'open', round: 1, want: 'ask', roundAt: at(10, 42), answers: [], ...over,
});
const ans = (text: string, over: Partial<AskClaudeAnswer> = {}): AskClaudeAnswer => ({ text, at: at(10, 47), round: 1, question: 'What is 7 times 6?', helper: false, ...over });
const ev = (id: number, session_id: string, kind: string) => ({ id, ts: id, session_id, project: 'test', agent: 'main', kind, summary: '', payload: null }) as CwEvent;

beforeEach(() => { calls.length = 0; });

describe('Ask Claude calls', () => {
  it('asks, accepts, digs deeper and resubmits on the session\'s list, with the bodies the server reads', async () => {
    await askAdd('S1', 'Why?');
    await askAccept('S1', 'q3');
    await askDeeper('S1', 'q3');
    await askResubmit('S1', 'q3', 'Why, really?');
    expect(calls).toEqual([
      { path: '/api/sessions/S1/ask-claude', body: { text: 'Why?' } },
      { path: '/api/sessions/S1/ask-claude/q3/accept', body: {} },
      { path: '/api/sessions/S1/ask-claude/q3/deeper', body: {} },
      { path: '/api/sessions/S1/ask-claude/q3/resubmit', body: { text: 'Why, really?' } },
    ]);
  });

  it('the newest Ask AI event of this session (others and other kinds don\'t count)', () => {
    expect(lastAskEvent([], 'S1')).toBe(0);
    const evs = [ev(1, 'S1', 'ask_claude_added'), ev(2, 'S1', 'ask_claude_answered'), ev(3, 'S2', 'ask_claude_added'), ev(4, 'S1', 'post_tool_use')];
    expect(lastAskEvent(evs, 'S1')).toBe(2);
    expect(lastAskEvent(evs, 'S2')).toBe(3);
    expect(lastAskEvent(evs, 'S3')).toBe(0);
  });
});

describe('Ask Claude helpers', () => {
  it('times: the clock today, the date as well on another day', () => {
    expect(fmtTime(at(10, 42), NOW)).toBe('10:42 AM');
    expect(fmtTime(at(15, 5), NOW)).toBe('3:05 PM');
    expect(fmtTime(at(0, 7), NOW)).toBe('12:07 AM');
    expect(fmtTime(at(15, 5, -1), NOW)).toBe('Oct 11, 3:05 PM');
    expect(fmtTime(at(9, 0, 1), NOW)).toBe('Oct 13, 9:00 AM');
  });

  it('short folds whitespace and cuts with an ellipsis', () => {
    expect(short('  a\n\n b  c ', 10)).toBe('a b c');
    expect(short('abcdefghijk', 5)).toBe('abcd…');
    expect(short('abcde', 5)).toBe('abcde');
  });

  it('the current answer is the newest once answered or accepted; while open again they are all earlier answers', () => {
    const answers = [ans('42'), ans('Forty-two, because…', { round: 2 })];
    expect(splitAnswers(q({ status: 'answered', answers }))).toEqual({ current: answers[1], earlier: [answers[0]] });
    expect(splitAnswers(q({ status: 'accepted', answers }))).toEqual({ current: answers[1], earlier: [answers[0]] });
    expect(splitAnswers(q({ status: 'open', round: 3, answers }))).toEqual({ earlier: answers });
    expect(splitAnswers(q({ status: 'helper', answers: [answers[0]] }))).toEqual({ earlier: [answers[0]] });
    expect(splitAnswers(q())).toEqual({ earlier: [] });
  });

  it('sorts: questions in play newest asked first, accepted ones newest accepted first', () => {
    const list = [
      q({ id: 'q1', askedAt: at(9, 0), status: 'accepted', acceptedAt: at(10, 0) }),
      q({ id: 'q2', askedAt: at(9, 5), status: 'answered' }),
      q({ id: 'q3', askedAt: at(9, 10), status: 'accepted', acceptedAt: at(9, 30) }),
      q({ id: 'q4', askedAt: at(9, 20), status: 'open' }),
      q({ id: 'q5', askedAt: at(9, 20), status: 'helper' }),
    ];
    const { active, accepted } = sortForWindow(list);
    expect(active.map((x) => x.id)).toEqual(['q5', 'q4', 'q2']);
    expect(accepted.map((x) => x.id)).toEqual(['q1', 'q3']);
    expect(list.map((x) => x.id)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5']); // not sorted in place
  });

  it('status line: waiting, handed over, a helper on it, and what the owner did when it was asked again', () => {
    expect(statusLine(q(), NOW)).toBe("Waiting for Claude's next step");
    expect(statusLine(q({ handedAt: at(10, 43) }), NOW)).toBe('Handed to Claude at 10:43 AM');
    expect(statusLine(q({ status: 'helper', handedAt: at(10, 43), helperAt: at(10, 44) }), NOW)).toBe('Being looked into by a helper since 10:44 AM');
    expect(statusLine(q({ round: 2, want: 'deeper', roundAt: at(10, 50) }), NOW)).toBe("Waiting for Claude's next step · You asked for more detail at 10:50 AM");
    expect(statusLine(q({ round: 2, want: 'reworded', roundAt: at(10, 50), handedAt: at(10, 51) }), NOW)).toBe('Handed to Claude at 10:51 AM · You reworded it at 10:50 AM');
    expect(statusLine(q({ status: 'helper', round: 3, want: 'deeper', roundAt: at(10, 50), helperAt: at(10, 52) }), NOW)).toBe('Being looked into by a helper since 10:52 AM · You asked for more detail at 10:50 AM');
    expect(statusLine(q({ status: 'answered', handedAt: at(10, 43), answers: [ans('42')] }), NOW)).toBe('');
    expect(statusLine(q({ status: 'accepted', answers: [ans('42')] }), NOW)).toBe('');
  });

  it('one conversation note per answer, oldest first, naming the wording it answered and whether a helper found it', () => {
    expect(answerNotes(null)).toEqual([]);
    expect(answerNotes(undefined as never)).toEqual([]);
    const list = [
      q({ id: 'q1', status: 'answered', answers: [ans('42', { at: at(10, 47) }), ans('Fuller', { at: at(10, 55), round: 2 })] }),
      q({ id: 'q2', text: 'Which folder?', status: 'accepted', answers: [ans('/srv/www/test', { at: at(10, 50), question: 'Which dir?', helper: true })] }),
      q({ id: 'q3' }),
    ];
    expect(answerNotes(list)).toEqual([
      { key: 'q1:1', ts: at(10, 47), qid: 'q1', question: 'What is 7 times 6?', helper: false },
      { key: 'q2:1', ts: at(10, 50), qid: 'q2', question: 'Which dir?', helper: true },
      { key: 'q1:2', ts: at(10, 55), qid: 'q1', question: 'What is 7 times 6?', helper: false },
    ]);
  });

  it('notes go before the first later message, after the last one when none is later, and never before the conversation', () => {
    const m = (ts: number) => ({ ts, text: String(ts) });
    const n = (key: string, ts: number) => ({ key, ts, qid: 'q1', question: 'x', helper: false });
    const msgs = [m(10), m(20), m(30)];
    const rows = interleaveNotes(msgs, [n('late', 35), n('mid', 25), n('old', 5), n('tie', 20), n('first', 10)]);
    expect(rows.map((r) => (r.kind === 'note' ? r.note.key : `m${r.i}`))).toEqual(['m0', 'first', 'm1', 'tie', 'mid', 'm2', 'late']);
    // Each message keeps its own index (the Conversation window keys and reads them aloud by it).
    expect(rows.filter((r) => r.kind === 'msg').map((r) => (r.kind === 'msg' ? r.msg : null))).toEqual(msgs);
    expect(interleaveNotes([], [n('a', 5)])).toEqual([]);
    expect(interleaveNotes(msgs, []).map((r) => r.kind)).toEqual(['msg', 'msg', 'msg']);
    // Out-of-order message times: still the first message newer than the note.
    expect(interleaveNotes([m(10), m(40), m(20)], [n('a', 15)]).map((r) => (r.kind === 'note' ? r.note.key : `m${r.i}`))).toEqual(['m0', 'a', 'm1', 'm2']);
  });
});

describe('askHandover: CodeWorks handing questions to an idle session is no message of the owner\'s', () => {
  it('names the hand-over and the reminder, and leaves everything else alone', async () => {
    const { askHandover } = await import('./askClaude');
    expect(askHandover('[Ask AI] Sam asked a question in their Ask AI window:\n\nq3 ...')).toBe('Ask AI handed your question to Claude.');
    expect(askHandover('[Ask AI] Reminder: Sam is still waiting for an answer in their Ask AI window:')).toBe('Ask AI reminded Claude of your question.');
    expect(askHandover('Please look at [Ask AI] later')).toBeNull();
    // Transcripts from before the window was called Ask AI keep its old marker.
    expect(askHandover('[Ask Claude] Sam asked a question in their Ask Claude window:\n\nq3 ...')).toBe('Ask AI handed your question to Claude.');
    expect(askHandover('[Ask Claude] Reminder: Sam is still waiting for an answer in their Ask Claude window:')).toBe('Ask AI reminded Claude of your question.');
    expect(askHandover('hello')).toBeNull();
  });
});
