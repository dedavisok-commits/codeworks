import { describe, it, expect } from 'vitest';
import type { SessionView } from '../../lib/types';
import { cleanItems, cleanState, clearEntries, sessionCleared, sinceHow, targetOf, waitedText, whereText, type WaitingItem } from './waiting';

// Home's Needs you, widened (the feature "One list of everything waiting on you"): the pure parts of each row.

const today = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
const NOW = today(15, 0);
const MIN = 60_000;
const item = (o: Partial<WaitingItem> = {}): WaitingItem => ({ key: 'k', kind: 'plan', text: 'Check the tablet keyboard', project: 'webapp', since: NOW - 130 * MIN, basis: 'file', firstSeenAt: NOW - 10 * MIN, file: '/srv/www/webapp/docs/PLAN.md', projectPath: '/srv/www/webapp', ...o });
const sess = (id: string, o: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, project: 'webapp', cwd: '/srv/www/webapp', status: 'idle', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks', ...o,
});

describe('a row', () => {
  it('how long it has waited: a file\'s item says "at least", since only the file\'s time is known', () => {
    expect(waitedText(item(), NOW)).toBe('waiting at least 2 h 10 min');
    expect(waitedText(item({ basis: 'answered', since: NOW - 6 * MIN }), NOW)).toBe('waiting 6 min');
    expect(waitedText(item({ basis: 'came-back', since: NOW - 40_000 }), NOW)).toBe('waiting 40 s');
  });

  it('how that was worked out, in plain words', () => {
    expect(sinceHow(item(), NOW)).toBe('CodeWorks first saw it in PLAN.md at 2:50 PM. PLAN.md had last changed at 12:50 PM, so it has waited at least since then.');
    expect(sinceHow(item({ basis: 'answered', since: today(14, 54) }), NOW)).toBe("Claude answered at 2:54 PM, and you haven't opened its Ask AI window since.");
    expect(sinceHow(item({ basis: 'came-back', since: today(14, 20) }), NOW)).toBe('You marked it fixed; it happened again at 2:20 PM.');
  });

  it('where: the session and its project, or the project', () => {
    expect(whereText(item(), null)).toBe('webapp');
    expect(whereText(item({ kind: 'step' }), 'Login fix')).toBe('Login fix · webapp');
    expect(whereText(item({ kind: 'step', project: '' }), 'Login fix')).toBe('Login fix');
  });

  it('a bad reply shows nothing; items of an unknown kind or shape are dropped', () => {
    expect(cleanItems({})).toEqual([]);
    expect(cleanItems(null)).toEqual([]);
    expect(cleanItems({ items: 'x' })).toEqual([]);
    expect(cleanItems({ items: [item(), { ...item(), kind: 'other' }, { key: 1 }, null] })).toEqual([item()]);
  });
});

describe('an over-budget row (the Hard fuel stop)', () => {
  const row = item({ key: 'fuel:s1', kind: 'fuel', basis: 'paused', text: 'Paused: over budget. Your 5-hour limit is at 91%; your ceiling is 90%.', since: today(14, 40), sessionId: 's1' });
  it('is kept in a good reply, says when it was paused, and opens the Up next window of its running session', () => {
    expect(cleanItems({ items: [row] })).toEqual([row]);
    expect(sinceHow(row, NOW)).toBe('The Hard fuel stop paused it at 2:40 PM; it stays until you raise the ceiling or the 5-hour window resets.');
    expect(targetOf(row, [sess('s1')])).toEqual({ open: 'upnext', session: sess('s1') });
    expect(targetOf(row, [sess('s1', { status: 'done' })])).toMatchObject({ open: null, why: expect.stringMatching(/no longer running.*top bar/) });
  });
});

describe('what one click opens', () => {
  it("an answer: its session's Ask AI window; a step: its To-do & plan window, while the session runs in CodeWorks", () => {
    const s = sess('A');
    expect(targetOf(item({ kind: 'answer', sessionId: 'A' }), [s])).toEqual({ open: 'askclaude', session: s });
    expect(targetOf(item({ kind: 'step', sessionId: 'A' }), [s])).toEqual({ open: 'todo', session: s });
    expect(targetOf(item({ kind: 'step', sessionId: 'A' }), [sess('A', { status: 'done' })])).toEqual({ open: null, why: 'Its session is no longer running in CodeWorks.' });
    expect(targetOf(item({ kind: 'answer', sessionId: 'B' }), [s])).toMatchObject({ open: null });
  });

  it("a plan item: the To-do & plan window of the newest session running in its project (not a test, box or outside one), else why not", () => {
    const old = sess('old', { lastEventAt: 5 });
    const newer = sess('newer', { lastEventAt: 9, cwd: '/srv/www/webapp/server' });
    const others = [sess('other', { cwd: '/srv/www/webapp-two', lastEventAt: 99 }), sess('box', { host: 'lamp2', lastEventAt: 99 }), sess('test', { test: true, lastEventAt: 99 }), sess('outside', { tmux: undefined, lastEventAt: 99 })];
    expect(targetOf(item(), [old, newer, ...others])).toEqual({ open: 'todo', session: newer });
    expect(targetOf(item(), others)).toEqual({ open: null, why: 'No session is running in webapp: start one there to see this in its To-do & plan window.' });
  });

  it("a Waiting On You task: that project's Waiting On You window, in the session that added it while it runs, else the newest one there", () => {
    const adder = sess('A', { lastEventAt: 1 });
    const newer = sess('B', { lastEventAt: 9 });
    const task = item({ kind: 'task', sessionId: 'A', taskId: 'w3', basis: 'added', file: undefined });
    expect(targetOf(task, [adder, newer])).toEqual({ open: 'waitingonyou', session: adder });
    expect(targetOf(task, [sess('A', { status: 'done' }), newer])).toEqual({ open: 'waitingonyou', session: newer });
    // The adder moved to another project: the window opens in a session of the task's project.
    expect(targetOf(task, [sess('A', { cwd: '/srv/www/other', lastEventAt: 99 }), newer])).toEqual({ open: 'waitingonyou', session: newer });
    expect(targetOf(task, [sess('other', { cwd: '/srv/www/webapp-two' })])).toEqual({ open: null, why: 'No session is running in webapp: start one there to see this in its Waiting On You window.' });
    expect(sinceHow(task, NOW)).toBe('Claude added it to the Waiting On You window at 12:50 PM.');
    expect(waitedText(task, NOW)).toBe('waiting 2 h 10 min');
    expect(cleanItems({ items: [task] })).toEqual([task]);
  });

  it("a task never opens in a session working in a project nested inside the task's (its window shows the nested list)", () => {
    const projects = [{ path: '/srv/www/webapp' }, { path: '/srv/www/webapp/apps/phone' }];
    const nested = sess('A', { cwd: '/srv/www/webapp/apps/phone/src', lastEventAt: 99 });
    const sub = sess('B', { cwd: '/srv/www/webapp/web', lastEventAt: 5 });
    const task = item({ kind: 'task', sessionId: 'A', taskId: 'w3', basis: 'added', file: undefined });
    expect(targetOf(task, [nested, sub], true, projects)).toEqual({ open: 'waitingonyou', session: sub });
    expect(targetOf(task, [nested], true, projects)).toEqual({ open: null, why: 'No session is running in webapp: start one there to see this in its Waiting On You window.' });
    // The nested project's own task opens there.
    expect(targetOf({ ...task, project: 'phone', projectPath: '/srv/www/webapp/apps/phone' }, [nested, sub], true, projects)).toEqual({ open: 'waitingonyou', session: nested });
    // The project list not loaded yet: the task's own project still counts, so a subfolder session opens it.
    expect(targetOf(task, [sub])).toEqual({ open: 'waitingonyou', session: sub });
  });

  it("a task opens in the session that added it after it cd'd into a nested project: the project it was started in counts", () => {
    const projects = [{ path: '/srv/www/webapp' }, { path: '/srv/www/webapp/apps/phone' }];
    const adder = sess('A', { cwd: '/srv/www/webapp/apps/phone/src', taskFile: '/srv/www/webapp/.codeworks/task-Aaaaaaaa.md', lastEventAt: 1 });
    const newer = sess('B', { lastEventAt: 9 });
    const task = item({ kind: 'task', sessionId: 'A', taskId: 'w3', basis: 'added', file: undefined });
    expect(targetOf(task, [adder, newer], true, projects)).toEqual({ open: 'waitingonyou', session: adder });
    expect(targetOf(task, [adder], true, projects)).toEqual({ open: 'waitingonyou', session: adder });
    // And a session started in the nested project never opens the outer project's task, wherever it has cd'd.
    const inner = sess('C', { cwd: '/srv/www/webapp/web', taskFile: '/srv/www/webapp/apps/phone/.codeworks/task-Caaaaaaa.md' });
    expect(targetOf({ ...task, sessionId: 'C' }, [inner], true, projects)).toEqual({ open: null, why: 'No session is running in webapp: start one there to see this in its Waiting On You window.' });
  });

  it('an error that came back: the Error inbox, in a session of its project when one runs', () => {
    const s = sess('A');
    expect(targetOf(item({ kind: 'error', projectPath: undefined }), [s])).toEqual({ open: 'errors', session: s });
    expect(targetOf(item({ kind: 'error', projectPath: undefined, project: 'shop' }), [s])).toEqual({ open: 'errors' });
    // No worksheet open to show the Error inbox in: nothing, with why (as a plan item with no session).
    expect(targetOf(item({ kind: 'error', projectPath: undefined, project: 'shop' }), [s], false)).toEqual({ open: null, why: 'No session is open in CodeWorks: open one from Home, and its Error inbox window shows this.' });
    expect(targetOf(item({ kind: 'error', projectPath: undefined }), [s], false)).toEqual({ open: 'errors', session: s });
  });
});

describe('clearing', () => {
  it("the state keeps what the server sent, each part checked; an old server's reply (no hidden list) shows nothing cleared", () => {
    expect(cleanState({ now: 1, items: [item()], hidden: [item({ key: 'h' })], sessionsCleared: { A: 5, B: 'x', C: Infinity } }))
      .toEqual({ items: [item()], hidden: [item({ key: 'h' })], sessionsCleared: { A: 5 } });
    expect(cleanState({ now: 1, items: [item()] })).toEqual({ items: [item()], hidden: [], sessionsCleared: {} });
    expect(cleanState(null)).toEqual({ items: [], hidden: [], sessionsCleared: {} });
    expect(cleanState({ items: 'no', hidden: 7, sessionsCleared: [] })).toEqual({ items: [], hidden: [], sessionsCleared: {} });
  });

  it('a stopped session stays cleared until its stop moves on', () => {
    const v = sess('A', { since: 1000 });
    expect(sessionCleared(v, {})).toBe(false);
    expect(sessionCleared(v, { A: 1000 })).toBe(true);
    expect(sessionCleared(v, { A: 2000 })).toBe(true);
    expect(sessionCleared(v, { A: 999 })).toBe(false);
    expect(sessionCleared(v, { B: 5000 })).toBe(false);
  });

  it('what Clear sends: each row by key up to the moment it shows from, each stopped session under session:<id>', () => {
    expect(clearEntries([item({ key: 'plan:1', since: 50 })], [sess('A', { since: 70 })])).toEqual([{ key: 'plan:1', upTo: 50 }, { key: 'session:A', upTo: 70 }]);
    expect(clearEntries([])).toEqual([]);
  });
});
