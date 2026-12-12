import { describe, expect, it } from 'vitest';
import type { CwEvent } from '../../lib/types';
import { bashOutput, buildDiff, durationMs, editDiffs, filterRows, iconFor, NO_FILTER, pairEvents } from './logic';

let id = 0;
const ev = (kind: string, payload: Record<string, unknown> = {}, extra: Partial<CwEvent> = {}): CwEvent => ({
  id: ++id, ts: 1000 + id * 10, session_id: 's1', project: 'p', agent: 'main', kind, summary: kind, payload, ...extra,
});

describe('pairEvents', () => {
  it('folds post_tool_use into its pre_tool_use by tool_use_id', () => {
    const pre = ev('pre_tool_use', { tool_name: 'Bash', tool_use_id: 'a' });
    const other = ev('prompt');
    const post = ev('post_tool_use', { tool_name: 'Bash', tool_use_id: 'a', duration_ms: 42 });
    const rows = pairEvents([pre, other, post]);
    expect(rows).toHaveLength(2);
    expect(rows[0].post).toBe(post);
    expect(durationMs(rows[0])).toBe(42);
  });
  it('folds auto mode\'s refusal into the tool call it refused; a refusal that arrives alone stays its own row', () => {
    const pre = ev('pre_tool_use', { tool_name: 'Bash', tool_use_id: 'r' });
    const denied = ev('permission_denied', { tool_name: 'Bash', tool_use_id: 'r', reason: '[Irreversible Local Destruction]' });
    const alone = ev('permission_denied', { tool_name: 'Bash', tool_use_id: 'zzz' });
    const rows = pairEvents([pre, denied, alone]);
    expect(rows).toHaveLength(2);
    expect(rows[0].post).toBe(denied);
    expect(rows[1].e).toBe(alone);
  });
  it('pairs failures and keeps unmatched posts as rows', () => {
    const pre = ev('pre_tool_use', { tool_name: 'Read', tool_use_id: 'b' });
    const fail = ev('tool_failure', { tool_name: 'Read', tool_use_id: 'b' });
    const orphan = ev('post_tool_use', { tool_name: 'Read', tool_use_id: 'zzz' });
    const rows = pairEvents([pre, fail, orphan]);
    expect(rows).toHaveLength(2);
    expect(rows[0].post).toBe(fail);
    expect(rows[1].e).toBe(orphan);
  });
  it('does not mix up interleaved tool calls', () => {
    const a = ev('pre_tool_use', { tool_use_id: 'a' }), b = ev('pre_tool_use', { tool_use_id: 'b' });
    const pb = ev('post_tool_use', { tool_use_id: 'b' }), pa = ev('post_tool_use', { tool_use_id: 'a' });
    const rows = pairEvents([a, b, pb, pa]);
    expect(rows.map((r) => r.post)).toEqual([pa, pb]);
  });
  it('folds the session guard\'s refusal into the tool call it refused; one that arrives alone stays its own row', () => {
    const pre = ev('pre_tool_use', { tool_name: 'Bash', tool_use_id: 'g' });
    const refused = ev('guard_refused', { tool_name: 'Bash', tool_use_id: 'g', reason: 'no' });
    const alone = ev('guard_refused', { tool_name: 'Bash', tool_use_id: 'other' });
    const rows = pairEvents([pre, refused, alone]);
    expect(rows).toHaveLength(2);
    expect(rows[0].post).toBe(refused);
    expect(rows[1].e).toBe(alone);
    expect(iconFor(alone)).toEqual({ icon: '⛔', label: 'Refused by the session guard', tone: 'err' });
  });
  it('folds in a refusal that arrived before its tool call (the guard and the reporting hook run side by side)', () => {
    const refused = ev('guard_refused', { tool_name: 'Bash', tool_use_id: 'h', reason: 'no' });
    const prompt = ev('prompt');
    const pre = ev('pre_tool_use', { tool_name: 'Bash', tool_use_id: 'h' });
    const alone = ev('guard_refused', { tool_name: 'Bash', tool_use_id: 'never' });
    const rows = pairEvents([refused, prompt, pre, alone]);
    expect(rows.map((r) => r.e)).toEqual([prompt, pre, alone]);
    expect(rows[1].post).toBe(refused);
    expect(rows[2].post).toBeUndefined();
  });
  it('pairs a refusal either way round, among other calls, and never twice', () => {
    const preA = ev('pre_tool_use', { tool_use_id: 'a' }), refA = ev('guard_refused', { tool_use_id: 'a' });
    const refB = ev('guard_refused', { tool_use_id: 'b' }), preB = ev('pre_tool_use', { tool_use_id: 'b' });
    const preC = ev('pre_tool_use', { tool_use_id: 'c' }), postC = ev('post_tool_use', { tool_use_id: 'c' });
    const rows = pairEvents([preA, refB, preC, refA, preB, postC]);
    expect(rows.map((r) => [r.e, r.post])).toEqual([[preA, refA], [preC, postC], [preB, refB]]);
  });
});

describe('filterRows', () => {
  const rows = pairEvents([
    ev('pre_tool_use', { tool_name: 'Bash' }, { summary: 'Running: ls', session_id: 's1' }),
    ev('pre_tool_use', { tool_name: 'Read' }, { summary: 'Reading a.ts', session_id: 's2', agent: 'Explore:x' }),
    ev('prompt', {}, { summary: 'Prompt: hello' }),
  ]);
  it('filters by session, agent, tool, text', () => {
    expect(filterRows(rows, { ...NO_FILTER, session: 's2' })).toHaveLength(1);
    expect(filterRows(rows, { ...NO_FILTER, agent: 'Explore:x' })).toHaveLength(1);
    expect(filterRows(rows, { ...NO_FILTER, tool: 'Bash' })).toHaveLength(1);
    expect(filterRows(rows, { ...NO_FILTER, tool: 'prompt' })).toHaveLength(1);
    expect(filterRows(rows, { ...NO_FILTER, text: 'READING' })).toHaveLength(1);
    expect(filterRows(rows, NO_FILTER)).toHaveLength(3);
  });
});

describe('buildDiff', () => {
  it('marks removed and added lines and keeps context', () => {
    const d = buildDiff('a\nb\nc', 'a\nB\nc');
    expect(d).toEqual([{ t: ' ', text: 'a' }, { t: '-', text: 'b' }, { t: '+', text: 'B' }, { t: ' ', text: 'c' }]);
  });
  it('handles pure insert and delete', () => {
    expect(buildDiff('', 'x')).toEqual([{ t: '+', text: 'x' }]);
    expect(buildDiff('x', '')).toEqual([{ t: '-', text: 'x' }]);
  });
  it('handles interior changes with LCS', () => {
    const d = buildDiff('1\n2\n3\n4', '1\n3\n4\n5');
    expect(d.filter((l) => l.t === '-').map((l) => l.text)).toEqual(['2']);
    expect(d.filter((l) => l.t === '+').map((l) => l.text)).toEqual(['5']);
  });
  it('editDiffs covers Edit and MultiEdit only', () => {
    expect(editDiffs('Edit', { file_path: '/f', old_string: 'a', new_string: 'b' })[0].lines).toHaveLength(2);
    expect(editDiffs('MultiEdit', { file_path: '/f', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] })).toHaveLength(2);
    expect(editDiffs('Bash', {})).toEqual([]);
  });
});

describe('misc', () => {
  it('bashOutput reads stdout/stderr or a string', () => {
    expect(bashOutput({ stdout: 'o', stderr: 'e' })).toEqual({ stdout: 'o', stderr: 'e' });
    expect(bashOutput('plain').stdout).toBe('plain');
  });
  it('iconFor distinguishes tools and kinds', () => {
    expect(iconFor(ev('pre_tool_use', { tool_name: 'mcp__x__y' })).label).toBe('MCP');
    expect(iconFor(ev('pre_tool_use', { tool_name: 'Edit' })).label).toBe('Edit');
    expect(iconFor(ev('stop_failure')).tone).toBe('err');
    expect(iconFor(ev('subagent_start')).label).toBe('Subagent start');
  });
  it('iconFor draws the newer hook events as themselves (a refusal names a tool but is not that tool)', () => {
    expect(iconFor(ev('permission_denied', { tool_name: 'Bash' }))).toEqual({ icon: '⛔', label: 'Auto mode refused', tone: 'err' });
    expect(iconFor(ev('elicitation', { mcp_server_name: 'x' })).label).toBe('MCP question');
    expect(iconFor(ev('instructions_loaded', { file_path: '/a/CLAUDE.md' })).label).toBe('Rules loaded');
    expect(iconFor(ev('config_change', { source: 'user_settings' })).label).toBe('Settings changed');
    expect(iconFor(ev('file_changed', { file_path: '/a/CLAUDE.md' })).label).toBe('Watched file');
  });
});
