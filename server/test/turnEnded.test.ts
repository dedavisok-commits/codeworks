import { describe, expect, it } from 'vitest';
import { LIST_QUIET_MS, applyAgentState, applyEvent, newSession } from '../src/lib/state.js';

// Marking tabs that finished while the owner was on another one (web/src/win/parts/unseen.ts) reads two times the session
// state keeps: when Claude last finished a turn, and when Ask Claude last recorded an answer. Invented stand-ins only.

const ev = (id: number, kind: string, extra: { agent?: string; payload?: unknown } = {}) =>
  ({ id, ts: id * 1000, session_id: 'x', project: 'test', agent: extra.agent ?? 'main', kind, summary: kind, payload: extra.payload ?? {} });

describe('when a session finished its turn and got an Ask AI answer', () => {
  it("a turn's end (Stop) is recorded; starting up, the idle reminder and a manual /compact are not turn ends", () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, ev(1, 'session_start'));
    applyEvent(s, ev(2, 'notification', { payload: { notification_type: 'idle_prompt' } }));
    applyEvent(s, ev(3, 'post_compact', { payload: { trigger: 'manual' } }));
    expect(s.status).toBe('idle');
    expect(s.turnEndedAt).toBeUndefined();
    applyEvent(s, ev(4, 'prompt'));
    applyEvent(s, ev(5, 'stop'));
    expect(s.turnEndedAt).toBe(5000);
    // The next turn starting leaves it as it was; its own end moves it on.
    applyEvent(s, ev(6, 'prompt'));
    expect(s.turnEndedAt).toBe(5000);
    applyEvent(s, ev(7, 'stop'));
    expect(s.turnEndedAt).toBe(7000);
  });

  it("an Ask AI answer is recorded, also mid-turn; the other Ask AI events aren't answers", () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, ev(1, 'prompt'));
    applyEvent(s, ev(2, 'ask_claude_added'));
    applyEvent(s, ev(3, 'ask_claude_handed'));
    applyEvent(s, ev(4, 'ask_claude_helper'));
    expect(s.answeredAt).toBeUndefined();
    applyEvent(s, ev(5, 'ask_claude_answered'));
    expect(s.answeredAt).toBe(5000);
    expect(s.status).toBe('working'); // an answer doesn't end the turn
    expect(s.turnEndedAt).toBeUndefined();
  });

  it("a box session's list saying busy then idle is a turn end; idle while already idle is not", () => {
    const s = newSession('x', { host: 'lamp2' }, 0);
    applyAgentState(s, 'idle', 1);
    expect(s.turnEndedAt).toBeUndefined();
    applyAgentState(s, 'busy', 2);
    applyAgentState(s, 'idle', 3);
    expect(s.turnEndedAt).toBe(3);
    applyAgentState(s, 'idle', 4);
    expect(s.turnEndedAt).toBe(3);
  });

  it("a background session's list saying working then idle is a turn end, once nothing else has been heard from it for a while", () => {
    const s = newSession('x', {}, 0);
    applyAgentState(s, 'working', 1);
    applyAgentState(s, 'idle', LIST_QUIET_MS);
    expect(s.turnEndedAt).toBe(LIST_QUIET_MS);
  });

  it("this box's list read a poll behind (idle, applied just after the next prompt) is no turn end", () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, ev(1, 'prompt'));
    applyEvent(s, ev(2, 'stop'));
    applyEvent(s, ev(60, 'prompt')); // an Up next job's turn starts at 60 s
    applyAgentState(s, 'idle', 60_100); // the poll read "idle" just before that prompt
    expect(s.turnEndedAt).toBe(2000); // still the last real end: the tab isn't marked Finished, Up next isn't told the turn ended
  });
});
