import { describe, it, expect, beforeEach } from 'vitest';
import { useBrowserRequest, useBrowserPicks, NO_PICKS, pickMarks, pickWaitState, type PickWait } from './browserRequests';
import type { CwEvent } from '../lib/types';

beforeEach(() => { useBrowserRequest.setState({ req: null, handled: 0 }); useBrowserPicks.setState({ wins: {} }); });

const MSG = 'I picked an element on http://localhost:5173/ (page title: Orders) in the Browser window. Please make this change.\n\n1. make it green\n   Screenshot: /srv/www/x/.codeworks/uploads/pick-2026-10-11-10-00-00-1.png';
let id = 100;
const ev = (kind: string, extra: Partial<CwEvent> = {}): CwEvent => ({ id: ++id, ts: 0, session_id: 'S1', project: 'x', agent: 'main', kind, summary: '', payload: null, ...extra });
const prompt = (text: string) => ev('prompt', { summary: `Prompt: ${text.replace(/\s+/g, ' ').slice(0, 139)}`, payload: { prompt: text } });

describe('Preview → Browser window requests', () => {
  it('only the first window to take a request gets it; an older request is never taken again', () => {
    const s = useBrowserRequest.getState();
    s.open({ sessionId: 'S1', url: 'http://localhost:5173/', pick: true });
    const seq = useBrowserRequest.getState().req!.seq;
    expect(useBrowserRequest.getState().take(seq)).toBe(true);
    expect(useBrowserRequest.getState().take(seq)).toBe(false);
    s.open({ sessionId: 'S1', url: 'http://localhost:5173/b', pick: true });
    const seq2 = useBrowserRequest.getState().req!.seq;
    expect(seq2).toBeGreaterThan(seq);
    expect(useBrowserRequest.getState().take(seq2)).toBe(true);
    expect(useBrowserRequest.getState().take(seq)).toBe(false);
  });
});

describe('per-window pick state', () => {
  it('is kept per session and window, and patches merge', () => {
    const { patch } = useBrowserPicks.getState();
    patch('S1:W1', { notes: { p1: 'green' } });
    patch('S1:W1', (c) => ({ notes: { ...c.notes, p2: 'bigger' } }));
    patch('S1:W2', { unsent: { text: 'x', count: 1, why: 'busy', copied: false } });
    const w = useBrowserPicks.getState().wins;
    expect(w['S1:W1']).toEqual({ ...NO_PICKS, notes: { p1: 'green', p2: 'bigger' } });
    expect(w['S1:W2'].unsent?.why).toBe('busy');
    expect(w['S1:W2'].notes).toEqual({});
  });
});

describe('reload after Claude has worked on the picks', () => {
  const wait: PickWait = { after: 100, marks: pickMarks(MSG), at: 0 };

  it('marks are the screenshot names, else the first line', () => {
    expect(pickMarks(MSG)).toEqual(['pick-2026-10-11-10-00-00-1.png']);
    expect(pickMarks('I picked 2 elements on http://localhost:5173/a in the Browser window.\n\n1. x')).toEqual(['I picked 2 elements on http://localhost:5173/a']);
    expect(pickMarks('nothing like it')).toEqual([]);
  });

  it('reloads only after the prompt that carried the picks, on the stop that follows it', () => {
    id = 100;
    const unrelated = [prompt('fix the tests'), ev('stop')];
    expect(pickWaitState(unrelated, 'S1', wait)).toBe('waiting');
    const sent = [...unrelated, prompt(`Look at these.\n${MSG}`)];
    expect(pickWaitState(sent, 'S1', wait)).toBe('armed');
    expect(pickWaitState([...sent, ev('stop')], 'S1', wait)).toBe('reload');
  });

  it('a stop that left work running in the background (the change handed to a background agent) waits for a later stop', () => {
    id = 100;
    const handed = [prompt(MSG), ev('stop', { payload: { background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', description: 'Edit the page' }] } })];
    expect(pickWaitState(handed, 'S1', wait)).toBe('armed');
    id = 100;
    const done = [prompt(MSG), ev('stop', { payload: { background_tasks: [{ id: 'a1', type: 'subagent', status: 'running' }] } }), ev('stop', { payload: { background_tasks: [{ id: 'a1', type: 'subagent', status: 'completed' }] } })];
    expect(pickWaitState(done, 'S1', wait)).toBe('reload');
    id = 100;
    expect(pickWaitState([prompt(MSG), ev('stop', { payload: { background_tasks: [] } })], 'S1', wait)).toBe('reload');
  });

  it('a failed turn ends the wait; other sessions and older events do not count', () => {
    id = 100;
    expect(pickWaitState([prompt(MSG), ev('stop_failure'), ev('stop')], 'S1', wait)).toBe('cancel');
    id = 100;
    expect(pickWaitState([prompt(MSG), ev('stop')], 'S2', wait)).toBe('waiting');
    id = 50;
    expect(pickWaitState([prompt(MSG), ev('stop')], 'S1', wait)).toBe('waiting');
  });

  it('a prompt whose stored text was cut short still matches through its summary or preview', () => {
    id = 100;
    const cut = ev('prompt', { summary: 'Prompt: I picked an element…', payload: { truncated: true, preview: `{"prompt":"${MSG.replace(/\n/g, '\\n')}` } });
    expect(pickWaitState([cut, ev('stop')], 'S1', wait)).toBe('reload');
  });

  it('Snap before: the next prompt of the session counts, whatever it says; a stop before any prompt does not', () => {
    id = 100;
    const snap: PickWait = { after: 100, marks: [], at: 0, any: true, compare: true };
    expect(pickWaitState([ev('stop')], 'S1', snap)).toBe('waiting');
    expect(pickWaitState([ev('stop'), prompt('make the header blue')], 'S1', snap)).toBe('armed');
    id = 100;
    expect(pickWaitState([prompt('make the header blue'), ev('stop')], 'S1', snap)).toBe('reload');
    id = 100;
    expect(pickWaitState([prompt('make the header blue'), ev('stop')], 'S2', snap)).toBe('waiting');
    id = 100;
    expect(pickWaitState([prompt('make the header blue'), ev('stop')], 'S1', { ...snap, any: false })).toBe('waiting'); // without it: no marks, no reload
  });
});
