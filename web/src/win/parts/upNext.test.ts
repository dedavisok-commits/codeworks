import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PROFILE } from '../../profile';
import type { CwEvent } from '../../lib/types';

const calls: string[] = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return {}; }) };
});
const { fromLocalInput, holdText, lastUpNextEvent, noteTyping, pausedText, splitJobs, toLocalInput, waitText, TYPING_EVERY_MS } = await import('./upNext');
type Job = import('./upNext').UpNextJob;

const today = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
const J = (o: Partial<Job> = {}): Job => ({ id: 'j1', text: 'x', addedAt: 0, status: 'waiting', paused: false, ...o });

beforeEach(() => { calls.length = 0; });

describe('Up next helpers', () => {
  it('splits the jobs still to go (in their order) from the sent ones (newest first)', () => {
    const r = splitJobs([J({ id: 'j1', status: 'sent', sentAt: 1 }), J({ id: 'j2' }), J({ id: 'j3', status: 'sent', sentAt: 5 }), J({ id: 'j4', status: 'failed' })]);
    expect(r.toGo.map((j) => j.id)).toEqual(['j2', 'j4']);
    expect(r.sent.map((j) => j.id)).toEqual(['j3', 'j1']);
  });

  it('says what a job waits for', () => {
    expect(waitText(undefined)).toBe('');
    expect(waitText({ kind: 'time', at: today(18, 0) })).toBe('Waits until 6:00 PM');
    expect(waitText({ kind: 'reset', at: today(15, 30) })).toBe('Waits for the 5-hour limit to reset (3:30 PM)');
  });

  it('says in plain words why the next job is waiting', () => {
    expect(holdText(null)).toBeNull();
    expect(holdText({ code: 'working' })).toBe("Waiting for Claude's turn to end.");
    expect(holdText({ code: 'question' })).toMatch(/Claude is asking you something/);
    expect(holdText({ code: 'fuel', job: 'j2', text: 'Your 5-hour limit is at 91%; your ceiling is 90%.', until: today(15, 30) })).toBe('j2 waits: over budget. Your 5-hour limit is at 91%; your ceiling is 90%. It goes after 3:30 PM, when the window resets, or sooner if you raise the ceiling.');
    expect(holdText({ code: 'fuel', text: 'Over.' })).toBe('The next job waits: over budget. Over. It goes when you raise the ceiling.');
    expect(holdText({ code: 'typed', until: today(14, 6) })).toBe('Waiting: you typed in this session in the last minute (goes after 2:06 PM at the earliest).');
    expect(holdText({ code: 'checklist', count: 1 })).toBe('Waiting: the step checklist has 1 unticked step.');
    expect(holdText({ code: 'checklist', count: 3 })).toBe('Waiting: the step checklist has 3 unticked steps.');
    expect(holdText({ code: 'time', until: today(18, 0), job: 'j2' })).toBe('j2 waits until 6:00 PM.');
    expect(holdText({ code: 'reset', until: today(15, 31), job: 'j2' })).toBe('j2 waits for your 5-hour limit to reset (goes after 3:31 PM).');
    expect(holdText({ code: 'failed', job: 'j1' })).toBe("j1 didn't send. Try it again or delete it; nothing else goes until then.");
    for (const code of ['not-running', 'paused', 'ended', 'not-heard', 'checklist-owner', 'just-sent', 'unsent-text', 'no-input', 'busy', 'handed-off', 'new-session', 'turn-open'] as const) expect(holdText({ code })).toBeTruthy();
    const clears = "A turn ends with the bridge's end-of-turn report, or a minute after Claude stops with nothing more from the session";
    const stuck = 'If it looks stuck, send Claude a message yourself (the end of that turn counts), or restart or resume the session.';
    expect(holdText({ code: 'turn-open', since: today(14, 2) })).toBe(`Waiting for Claude's turn to end: CodeWorks hasn't seen the end of the turn that began at 2:02 PM. ${clears}. ${stuck}`);
    expect(holdText({ code: 'turn-open', since: today(14, 2), until: today(14, 5) })).toBe(`Waiting for Claude's turn to end: CodeWorks hasn't seen the end of the turn that began at 2:02 PM. ${clears} (Claude has stopped: that minute is up at 2:05 PM). ${stuck}`);
    // A turn left open from another day says which day.
    const yesterday = new Date(today(10, 0)); yesterday.setDate(yesterday.getDate() - 1);
    const day = yesterday.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    expect(holdText({ code: 'turn-open', since: yesterday.getTime() })).toBe(`Waiting for Claude's turn to end: CodeWorks hasn't seen the end of the turn that began on ${day} at 10:00 AM. ${clears}. ${stuck}`);
    expect(holdText({ code: 'new-session', text: 'its bridge' })).toBe("Waiting to hear from this new session: CodeWorks hasn't heard its bridge since it started, so it can't yet tell when a turn ends.");
    expect(holdText({ code: 'handed-off', text: 'written' })).toMatch(/^Handed off: start the new session first\. This session has written its handoff/);
    expect(holdText({ code: 'handed-off', text: 'asked' })).toMatch(/was asked for its handoff/);
    expect(holdText({ code: 'handed-off', text: 'continued' })).toMatch(/carries on in the new session/);
    expect(holdText({ code: 'ended' })).toMatch(/session ended, so its jobs were paused.*Press Resume/);
    expect(holdText({ code: 'not-heard', text: 'No hooks for 4 min while the bridge keeps calling.' })).toBe("Waiting: CodeWorks can't hear this session properly (No hooks for 4 min while the bridge keeps calling), so it can't tell when its turn ends. Jobs go once it hears it again (see Settings › Claude Code hooks).");
    expect(holdText({ code: 'checklist-owner', count: 1, text: 'Test it on the phone' })).toMatch(/^Waiting on you: the checklist step "Test it on the phone" is yours \(Who: the owner\)/);
    // the old code an older server still sends for the same hold (profile legacyOwnerFields; the clean edition has none)
    const legacy = PROFILE.legacyOwnerFields;
    if (legacy) expect(holdText({ code: legacy.holdCode as 'checklist-owner', count: 1, text: 'Test it on the phone' })).toMatch(/^Waiting on you: the checklist step "Test it on the phone" is yours/);
    expect(holdText({ code: 'just-sent', until: today(14, 10) })).toBe("Waiting for the job just sent to finish (at most until 2:10 PM, then only once Claude isn't working).");
  });

  it('says why CodeWorks paused a job itself, and nothing for one the owner paused', () => {
    expect(pausedText(J({ paused: true, pausedWhy: 'ended' }))).toBe('Paused: the session ended. Press Resume to send it once the session runs.');
    expect(pausedText(J({ paused: true }))).toBe('');
    expect(pausedText(J({ paused: false, pausedWhy: 'ended' }))).toBe('');
  });

  it('reads and writes the time field in the browser time zone', () => {
    const at = today(9, 5);
    expect(fromLocalInput(toLocalInput(at))).toBe(at);
    expect(Number.isNaN(fromLocalInput(''))).toBe(true);
  });

  it("finds the session's newest Up next event", () => {
    const ev = (id: number, s: string, kind: string) => ({ id, session_id: s, kind }) as CwEvent;
    expect(lastUpNextEvent([ev(1, 'S1', 'upnext_added'), ev(2, 'S2', 'upnext_sent'), ev(3, 'S1', 'prompt')], 'S1')).toBe(1);
    expect(lastUpNextEvent([], 'S1')).toBe(0);
  });

  it('tells the server about typing at most every 15 seconds per session', () => {
    const t0 = 1_000_000;
    expect(noteTyping('S9', t0)).toBe(true);
    expect(noteTyping('S9', t0 + 1000)).toBe(false);
    expect(noteTyping('S8', t0 + 1000)).toBe(true);
    expect(noteTyping('S9', t0 + TYPING_EVERY_MS)).toBe(true);
    expect(calls).toEqual(['/api/sessions/S9/typing', '/api/sessions/S8/typing', '/api/sessions/S9/typing']);
  });
});
