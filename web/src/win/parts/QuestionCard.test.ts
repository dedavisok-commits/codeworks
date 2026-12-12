import { describe, it, expect } from 'vitest';
import { pendingAskEvent, askQuestionsOf, askComplete, askAnswersMessage, isSketchQuestion } from './QuestionCard';
import type { CwEvent } from '../../lib/types';

const QS = [
  { question: 'Which color do you prefer?', header: 'Color', options: [{ label: 'Red', description: 'Red' }, { label: 'Green', description: 'Green' }], multiSelect: false },
  { question: 'Which sides do you want?', header: 'Sides', options: [{ label: 'Fries' }, { label: 'Soup' }], multiSelect: true },
];
let id = 0;
const ev = (kind: string, payload: Record<string, unknown> = {}, extra: Partial<CwEvent> = {}): CwEvent =>
  ({ id: ++id, ts: id, session_id: 'S', project: 'test', agent: 'main', kind, summary: '', payload, ...extra });
const ask = ev('pre_tool_use', { tool_name: 'AskUserQuestion', tool_input: { questions: QS }, tool_use_id: 'toolu_1' });

describe('pendingAskEvent', () => {
  it('finds an open AskUserQuestion (the permission request and notification after it don\'t close it)', () => {
    const list = [ev('prompt'), ask, ev('permission_request', { tool_name: 'AskUserQuestion' }), ev('notification'), ev('usage')];
    expect(pendingAskEvent(list, 'S')).toBe(ask);
    expect(askQuestionsOf(pendingAskEvent(list, 'S'))).toHaveLength(2);
  });
  it('is closed by its result, the next tool, a new prompt or the end of the turn', () => {
    for (const k of ['post_tool_use', 'tool_failure', 'prompt', 'stop']) expect(pendingAskEvent([ask, ev(k)], 'S')).toBeNull();
    expect(pendingAskEvent([ask, ev('pre_tool_use', { tool_name: 'Bash' })], 'S')).toBeNull();
  });
  it('ignores other sessions and subagents', () => {
    expect(pendingAskEvent([ask, ev('stop', {}, { session_id: 'T' }), ev('post_tool_use', {}, { agent: 'Explore:abc' })], 'S')).toBe(ask);
    expect(pendingAskEvent([ask], 'T')).toBeNull();
  });
  it('drops malformed questions entirely (they would label key-pressing buttons)', () => {
    const bad = ev('pre_tool_use', { tool_name: 'AskUserQuestion', tool_input: { questions: [QS[0], { question: 'x', options: [{ nope: 1 }] }] } });
    expect(askQuestionsOf(bad)).toEqual([]);
    expect(askQuestionsOf(null)).toEqual([]);
  });
});

describe('askComplete', () => {
  it('one choice needs exactly one pick or typed text; several need at least one', () => {
    expect(askComplete(QS, [{ picks: [1], other: '' }, { picks: [0, 1], other: '' }])).toBe(true);
    expect(askComplete(QS, [{ picks: [], other: 'teal' }, { picks: [], other: 'bread' }])).toBe(true);
    expect(askComplete(QS, [{ picks: [1], other: 'teal' }, { picks: [0], other: '' }])).toBe(false);
    expect(askComplete(QS, [{ picks: [1], other: '' }, { picks: [], other: '  ' }])).toBe(false);
  });
});

describe('isSketchQuestion', () => {
  it('a question is a sketch question when any option carries a preview (the hook sends them with the questions)', () => {
    expect(isSketchQuestion(QS[0])).toBe(false);
    expect(isSketchQuestion({ question: 'x', options: [{ label: 'a' }, { label: 'b', preview: '+--+' }] })).toBe(true);
    expect(isSketchQuestion({ question: 'x', options: [{ label: 'a', preview: '  ' }] })).toBe(false);
  });
});

describe('askAnswersMessage with notes', () => {
  it('keeps the notes next to the pick', () => {
    expect(askAnswersMessage([QS[0]], [{ picks: [1], other: '', notes: ' bar blue ' }])).toBe('My answers to your questions:\n- Which color do you prefer? → Green (notes: bar blue)');
  });
});

describe('askAnswersMessage', () => {
  it('turns the card into a plain message (kept when delivery to the terminal fails)', () => {
    expect(askAnswersMessage(QS, [{ picks: [1], other: '' }, { picks: [0], other: ' garlic bread ' }])).toBe(
      'My answers to your questions:\n- Which color do you prefer? → Green\n- Which sides do you want? → Fries, garlic bread');
    expect(askAnswersMessage(QS, [{ picks: [], other: 'i already said 6 months' }, { picks: [], other: '' }])).toBe(
      'My answers to your questions:\n- Which color do you prefer? → i already said 6 months\n- Which sides do you want? → (no answer)');
  });
});
