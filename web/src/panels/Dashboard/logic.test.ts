import { describe, expect, it } from 'vitest';
import type { AgentRecord, CwEvent, SessionView } from '../../lib/types';
import { countAgents, filterTimeline, fmtTokens, groupBySection, mergeTimeline, splitSessions } from './logic';

const ev = (id: number, kind: string, summary = kind): CwEvent => ({ id, ts: id, session_id: 's', project: 'p', agent: 'main', kind, summary, payload: {} });
const sess = (id: string, status: SessionView['status'], extra: Partial<SessionView> = {}): SessionView => ({
  id, project: 'p', cwd: '/x', status, since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'external', ...extra,
});

describe('timeline', () => {
  const events = [ev(1, 'prompt', 'Prompt: build login'), ev(2, 'pre_tool_use'), ev(3, 'commit', 'abc fix login'), ev(4, 'tool_failure', 'Bash failed')];
  it('keeps only timeline kinds, newest first', () => {
    expect(filterTimeline(events, new Set(), '').map((e) => e.id)).toEqual([4, 3, 1]);
  });
  it('filters by chip and by search', () => {
    expect(filterTimeline(events, new Set(['commit']), '').map((e) => e.id)).toEqual([3]);
    expect(filterTimeline(events, new Set(), 'LOGIN').map((e) => e.id)).toEqual([3, 1]);
  });
  it('merges server hits without duplicates', () => {
    const merged = mergeTimeline(events.slice(0, 1), [ev(1, 'prompt'), ev(9, 'note')], new Set());
    expect(merged.map((e) => e.id)).toEqual([9, 1]);
  });
});

describe('sessions and agents', () => {
  it('orders needs-you first and moves done sessions to finished', () => {
    const { live, finished } = splitSessions([sess('a', 'working'), sess('b', 'needs_input'), sess('c', 'done'), sess('d', 'idle', { lastEventAt: 0 })]);
    expect(live.map((s) => s.id)).toEqual(['b', 'a']);
    expect(finished.map((s) => s.id).sort()).toEqual(['c', 'd']);
  });
  it('counts subagents and running background sessions', () => {
    const sub = { id: 'x', type: 'Explore', description: '', startedAt: 1, activity: '' };
    const agents: AgentRecord[] = [{ kind: 'background', state: 'working' }, { kind: 'background', state: 'done' }, { kind: 'interactive', status: 'idle' }];
    expect(countAgents([sess('a', 'working', { subagents: [sub, { ...sub, id: 'y' }] })], agents)).toEqual({ subagents: 2, background: 1 });
  });
  it('groups plan items by section and formats tokens', () => {
    const g = groupBySection([{ text: 'a', done: true, section: 'M1' }, { text: 'b', done: false, section: 'M2' }, { text: 'c', done: false, section: 'M1' }]);
    expect(g.map((x) => [x.section, x.items.length])).toEqual([['M1', 2], ['M2', 1]]);
    expect(fmtTokens(1234)).toBe('1.2k');
    expect(fmtTokens(12)).toBe('12');
  });
});
