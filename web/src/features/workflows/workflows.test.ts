import { describe, expect, it } from 'vitest';
import { hasContent, isAnswer, runTitle, type WorkflowsAnswer } from './text';

// The answer's shape check and what is worth drawing.
const ok = (o: Partial<WorkflowsAnswer> = {}): WorkflowsAnswer => ({
  session: 's1', readable: true, asOf: 1, runs: [], goal: null, goalNote: null, compat: 'tested', saved: { project: [], personal: [], note: null }, ...o,
});

describe('the answer', () => {
  it('a well-shaped answer is accepted; anything else is not', () => {
    expect(isAnswer(ok())).toBe(true);
    expect(isAnswer(ok({ goal: { condition: 'x', setAt: null } }))).toBe(true);
    for (const bad of [null, 'x', 5, {}, { ...ok(), runs: 'no' }, { ...ok(), runs: [{ id: 1 }] }, { ...ok(), saved: null }, { ...ok(), saved: { project: [5], personal: [] } }, { ...ok(), goal: {} }]) {
      expect(isAnswer(bad), JSON.stringify(bad)).toBe(false);
    }
  });
  it('a section is drawn only when there is a run, a goal or a saved workflow, and the session can be read', () => {
    expect(hasContent(null)).toBe(false);
    expect(hasContent(ok())).toBe(false);
    expect(hasContent(ok({ readable: false, runs: [{ id: 'a', name: '', status: 'running', description: '', since: null }] }))).toBe(false);
    expect(hasContent(ok({ runs: [{ id: 'a', name: '', status: 'running', description: '', since: null }] }))).toBe(true);
    expect(hasContent(ok({ goal: { condition: 'x', setAt: null } }))).toBe(true);
    expect(hasContent(ok({ saved: { project: [], personal: [{ file: 'a.js', name: 'a', description: '' }], note: null } }))).toBe(true);
  });
  it('an unnamed run has a plain title', () => {
    expect(runTitle({ id: 'a', name: '', status: '', description: '', since: null })).toBe('(unnamed workflow)');
    expect(runTitle({ id: 'a', name: 'audit', status: '', description: '', since: null })).toBe('audit');
  });
});
