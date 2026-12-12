import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  allTokens, compareReports, diffPercent, findWorkflow, fmtDuration, fmtInt, fmtPct, formatCompare, formatMeter, formatReport, newestSession,
  parseSince, parseTranscript, projectKey, sessionReport, shortModel, table, workflowReport,
} from '../src/lib/helperUsage.js';

// The helper usage tracker (lib/helperUsage.ts) over small fixture logs in a temp dir, shaped like Claude Code's own:
// <project>/<session>.jsonl, <session>/subagents/agent-<id>.jsonl (+ .meta.json), subagents/workflows/<wf>/ (+ journal.jsonl).
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhelperusage-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const T0 = Date.parse('2026-10-16T10:00:00.000Z');
const iso = (secs: number) => new Date(T0 + secs * 1000).toISOString();
function reply(id: string, model: string, secs: number, u: { i?: number; o?: number; r?: number; w?: number }): string {
  return JSON.stringify({
    type: 'assistant', timestamp: iso(secs), uuid: `u-${id}-${secs}`,
    message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'SECRET MESSAGE TEXT' }],
      usage: { input_tokens: u.i ?? 0, output_tokens: u.o ?? 0, cache_read_input_tokens: u.r ?? 0, cache_creation_input_tokens: u.w ?? 0 } },
  });
}
const other = (type: string) => JSON.stringify({ type, timestamp: iso(0), content: 'x' });
const write = (file: string, lines: string[]) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.join('\n') + '\n'); };

describe('shortModel', () => {
  it('shortens the model names', () => {
    expect(shortModel('claude-opus-5-5')).toBe('opus-5.5');
    expect(shortModel('claude-haiku-4-5-20251001')).toBe('haiku-4.5');
    expect(shortModel('claude-sonnet-5-5')).toBe('sonnet-5.5');
    expect(shortModel('claude-3-5-sonnet-20241022')).toBe('sonnet-3.5');
    expect(shortModel('claude-sonnet-4')).toBe('sonnet-4');
    expect(shortModel('claude-opus-5-5[1m]')).toBe('opus-5.5');
    expect(shortModel('something-else')).toBe('something-else');
  });
});

describe('parseTranscript', () => {
  it('counts a reply written as several lines once, keeping the finished line', () => {
    const text = [reply('m1', 'claude-opus-5-5', 1, { i: 2, o: 8, r: 100, w: 50 }), reply('m1', 'claude-opus-5-5', 3, { i: 2, o: 405, r: 100, w: 50 }), reply('m2', 'claude-opus-5-5', 5, { i: 1, o: 10 })].join('\n');
    const { replies, malformed } = parseTranscript(text);
    expect(malformed).toBe(0);
    expect(replies).toHaveLength(2);
    const m1 = replies.find((r) => r.id === 'm1')!;
    expect(m1).toMatchObject({ model: 'opus-5.5', input: 2, output: 405, cacheRead: 100, cacheWrite: 50 });
    expect(m1.at).toBe(T0 + 1000); // the time the reply started
    expect(m1.end).toBe(T0 + 3000); // and the time its last line was written
  });
  it('reports when the transcript started: its first timestamped line, the prompt of a helper', () => {
    const text = [JSON.stringify({ type: 'permission-mode' }), JSON.stringify({ type: 'user', timestamp: iso(-7), message: 'x' }), reply('m1', 'claude-opus-5-5', 0, { o: 1 })].join('\n');
    expect(parseTranscript(text).startedAt).toBe(T0 - 7000);
    expect(parseTranscript(reply('m1', 'claude-opus-5-5', 4, { o: 1 })).startedAt).toBe(T0 + 4000); // no prompt line: the first reply
    expect(Number.isNaN(parseTranscript('').startedAt)).toBe(true);
  });
  it('skips lines that are not replies, synthetic ones and counts half-written lines', () => {
    const text = [other('attachment'), other('user'), reply('s', '<synthetic>', 1, { o: 5 }), reply('ok', 'claude-haiku-4-5-20251001', 2, { o: 7 }),
      '{"type":"assistant","message":{"usage":', '', 'not json "usage"'].join('\n');
    const { replies, malformed } = parseTranscript(text);
    expect(replies.map((r) => r.id)).toEqual(['ok']);
    expect(malformed).toBe(2);
  });
  it('tolerates missing fields', () => {
    const line = JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { output_tokens: 3 } } });
    const { replies } = parseTranscript(line + '\n' + line);
    expect(replies).toHaveLength(2); // no message id: each line is its own reply
    expect(replies[0]).toMatchObject({ input: 0, output: 3, cacheRead: 0, cacheWrite: 0 });
    expect(Number.isNaN(replies[0].at)).toBe(true);
  });
});

describe('parseSince', () => {
  it('reads HH:MM as today, local time, and ISO times', () => {
    // A fixed zone that is not UTC (the tests' own zone), so a reading that slipped to UTC would fail.
    const tz = process.env.TZ;
    process.env.TZ = 'Asia/Tokyo';
    try {
      const now = new Date(2026, 9, 16, 15, 30);
      expect(parseSince('09:05', now)).toBe(Date.UTC(2026, 9, 16, 0, 5));
      expect(parseSince('2026-10-16T10:00:00Z')).toBe(T0);
      expect(parseSince('25:00', now)).toBeNull();
      expect(parseSince('soon', now)).toBeNull();
    } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
  });
});

describe('formatting', () => {
  it('formats numbers, durations and percents', () => {
    expect(fmtInt(1234567)).toBe('1,234,567');
    expect(fmtDuration(0)).toBe('0s');
    expect(fmtDuration(59_000)).toBe('59s');
    expect(fmtDuration(125_000)).toBe('2m05s');
    expect(fmtDuration(3_723_000)).toBe('1h02m');
    expect(fmtPct(12.34)).toBe('+12.3%');
    expect(fmtPct(-5)).toBe('-5.0%');
    expect(fmtPct(null)).toBe('n/a');
    expect(diffPercent(100, 150)).toBe(50);
    expect(diffPercent(0, 5)).toBeNull();
    expect(diffPercent(null, 5)).toBeNull();
  });
  it('aligns a table: text left, numbers right', () => {
    const t = table(['name', 'n'], [['a', '1'], ['longer', '1,000']], ['l', 'r']).split('\n');
    expect(t[0]).toBe('name        n');
    expect(t[1]).toBe('------  -----');
    expect(t[3]).toBe('longer  1,000');
    expect(t[2]).toBe('a           1');
  });
});

// A project with a main session, one direct helper, and two workflow runs (one with a journal, one without).
const proj = path.join(tmp, 'projects', '-srv-www-demo');
const SID = 'sess-1';
const sub = path.join(proj, SID, 'subagents');
write(path.join(proj, `${SID}.jsonl`), [other('user'), reply('a1', 'claude-opus-5-5', 0, { i: 10, o: 100, r: 1000, w: 500 }), reply('a2', 'claude-opus-5-5', 600, { i: 5, o: 50, r: 2000, w: 0 })]);
write(path.join(sub, 'agent-d1.jsonl'), [reply('d1', 'claude-haiku-4-5-20251001', 100, { i: 3, o: 30, r: 300, w: 30 }), reply('d2', 'claude-haiku-4-5-20251001', 160, { i: 3, o: 20, r: 400, w: 0 })]);
fs.writeFileSync(path.join(sub, 'agent-d1.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Search the code' }));
const wfA = path.join(sub, 'workflows', 'wf_aaa');
write(path.join(wfA, 'agent-x1.jsonl'), [reply('x1', 'claude-sonnet-5-5', 200, { i: 4, o: 40, r: 400, w: 40 }), reply('x1', 'claude-sonnet-5-5', 205, { i: 4, o: 90, r: 400, w: 40 })]);
write(path.join(wfA, 'agent-x2.jsonl'), [reply('x2', 'claude-opus-5-5', 210, { i: 6, o: 60, r: 600, w: 60 }), reply('x3', 'claude-haiku-4-5-20251001', 400, { i: 1, o: 10, r: 10, w: 1 })]);
fs.writeFileSync(path.join(wfA, 'agent-x1.meta.json'), JSON.stringify({ description: 'meta-name', workflowPhase: 'MetaPhase' }));
fs.writeFileSync(path.join(wfA, 'agent-x2.meta.json'), '{ broken');
write(path.join(wfA, 'journal.jsonl'), [JSON.stringify({ type: 'launched' }), JSON.stringify({ type: 'started', agentId: 'x1', label: 'build', phase: 'Build' }), '{"type":"started","agentId":"x2","label":"rev', JSON.stringify({ type: 'result', agentId: 'x1', result: 'PRIVATE RESULT' })]);
const wfB = path.join(sub, 'workflows', 'wf_bbb');
write(path.join(wfB, 'agent-y1.jsonl'), [reply('y1', 'claude-opus-5-5', 1000, { i: 2, o: 20, r: 200, w: 20 })]);
fs.writeFileSync(path.join(wfB, 'agent-y1.meta.json'), JSON.stringify({ description: 'only meta', workflowPhase: 'Fix' }));

describe('workflowReport', () => {
  const r = workflowReport(wfA);
  it('gives a row per helper, with labels from the journal or the meta file', () => {
    expect(r.groups[0].helpers.map((h) => [h.id, h.label, h.phase])).toEqual([['x1', 'build', 'Build'], ['x2', 'x2', '']]); // x2: a half-written journal line and a broken meta file
    expect(workflowReport(wfB).groups[0].helpers[0]).toMatchObject({ label: 'only meta', phase: 'Fix' });
  });
  it('adds up replies once, per model and in all', () => {
    const x1 = r.groups[0].helpers[0];
    expect(x1.total).toEqual({ replies: 1, input: 4, output: 90, cacheRead: 400, cacheWrite: 40 });
    expect(x1.durationMs).toBe(5_000); // its one reply streamed from 200s to 205s
    expect(Object.keys(r.byModel).sort()).toEqual(['haiku-4.5', 'opus-5.5', 'sonnet-5.5']);
    expect(r.total.replies).toBe(3);
    expect(r.total.output).toBe(90 + 60 + 10);
    expect(allTokens(r.total)).toBe(4 + 90 + 400 + 40 + 6 + 60 + 600 + 60 + 1 + 10 + 10 + 1);
  });
  it('measures the helper and wall-clock durations', () => {
    expect(r.groups[0].helpers[1].durationMs).toBe(190_000);
    expect(r.spanMs).toBe(200_000); // 200s to 400s
  });
  it('counts the wait for the first reply and the streaming of the last one', () => {
    const f = path.join(tmp, 'timing', 'agent-t1.jsonl');
    write(f, [JSON.stringify({ type: 'user', timestamp: iso(1000), message: 'the prompt' }), reply('t1', 'claude-haiku-4-5-20251001', 1007, { o: 5 }),
      reply('t2', 'claude-haiku-4-5-20251001', 1010, { o: 5 }), reply('t3', 'claude-haiku-4-5-20251001', 1016, { o: 5 }), reply('t3', 'claude-haiku-4-5-20251001', 1046, { o: 50 })]);
    const t = workflowReport(path.join(tmp, 'timing'));
    const h = t.groups[0].helpers[0];
    expect(h.first).toBe(T0 + 1_000_000); // the prompt, not the first reply (7s later)
    expect(h.last).toBe(T0 + 1_046_000); // the end of the last reply, which streamed for 30s
    expect(h.durationMs).toBe(46_000);
    expect(t.spanMs).toBe(46_000);
    // --since keeps the reply start as the filter and does not reach back to the prompt
    const late = workflowReport(path.join(tmp, 'timing'), T0 + 1_005_000).groups[0].helpers[0];
    expect(late.total.replies).toBe(3);
    expect(late.durationMs).toBe(39_000); // prompt is before --since: from the first reply (1007s) to 1046s
  });
  it('limits to replies after --since and drops helpers with none', () => {
    const late = workflowReport(wfA, T0 + 300_000);
    expect(late.groups[0].helpers.map((h) => h.id)).toEqual(['x2']);
    expect(late.total.replies).toBe(1);
  });
  it('survives a missing folder', () => {
    const none = workflowReport(path.join(tmp, 'nope', 'wf_zzz'));
    expect(none.total.replies).toBe(0);
    expect(none.warnings[0]).toMatch(/no folder/);
    expect(formatReport(none)).toContain('no replies');
  });
});

describe('sessionReport', () => {
  const r = sessionReport(proj, SID);
  it('groups the main session, direct helpers, then each workflow run', () => {
    expect(r.main?.total).toEqual({ replies: 2, input: 15, output: 150, cacheRead: 3000, cacheWrite: 500 });
    expect(r.groups.map((g) => g.title)).toEqual(['Direct helpers', 'Workflow wf_aaa', 'Workflow wf_bbb']);
    expect(r.groups[0].helpers[0]).toMatchObject({ label: 'Search the code', phase: '' });
    expect(r.groups[0].total.replies).toBe(2);
  });
  it('totals per model across everything', () => {
    expect(r.byModel['opus-5.5'].replies).toBe(2 + 1 + 1);
    expect(r.byModel['haiku-4.5'].replies).toBe(2 + 1);
    expect(r.byModel['sonnet-5.5'].replies).toBe(1);
    expect(r.total.replies).toBe(2 + 2 + 3 + 1);
  });
  it('prints a table with thousands separators, short models and no message text', () => {
    const text = formatReport(r);
    expect(text).toContain('opus-5.5');
    expect(text).toContain('Main session');
    expect(text).toContain('Workflow wf_aaa');
    expect(text).toMatch(/real cost against the limits is what the account meters show/);
    expect(text).toMatch(/\b3,000\b/);
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('PRIVATE');
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });
  it('reports a missing session', () => {
    const none = sessionReport(proj, 'ghost');
    expect(none.total.replies).toBe(0);
    expect(none.warnings.join()).toMatch(/no transcript ghost/);
  });
});

describe('finding things', () => {
  it('makes the project key like Claude Code does', () => {
    expect(projectKey('/srv/www/webapp')).toBe('-srv-www-webapp');
    expect(projectKey('/tmp/a.b_c')).toBe('-tmp-a-b-c');
  });
  it('finds the newest session and a workflow run by id or folder', () => {
    write(path.join(proj, 'sess-0.jsonl'), [other('user')]);
    fs.utimesSync(path.join(proj, 'sess-0.jsonl'), new Date(T0 - 100_000), new Date(T0 - 100_000));
    expect(newestSession(proj)).toBe(SID);
    expect(newestSession(path.join(tmp, 'no-such'))).toBeNull();
    const projects = path.join(tmp, 'projects');
    expect(findWorkflow('wf_aaa', projects, '-srv-www-demo')).toBe(wfA);
    expect(findWorkflow('wf_bbb', projects, '-other-key')).toBe(wfB); // not in the preferred project, found in another
    expect(findWorkflow(wfA, projects)).toBe(wfA);
    expect(findWorkflow('wf_missing', projects)).toBeNull();
  });
});

describe('compare', () => {
  const a = workflowReport(wfA);
  const b = workflowReport(wfB);
  it('lines up per-model totals and the difference in percent', () => {
    const rows = compareReports(a, b);
    const get = (m: string) => rows.find((r) => r.metric === m)!;
    expect(get('opus-5.5 output tokens')).toMatchObject({ a: 60, b: 20 });
    expect(get('opus-5.5 output tokens').diffPct).toBeCloseTo(-66.67, 1);
    expect(get('haiku-4.5 replies')).toMatchObject({ a: 1, b: 0, diffPct: -100 });
    expect(get('sonnet-5.5 output tokens').b).toBe(0);
    expect(get('TOTAL output tokens')).toMatchObject({ a: 160, b: 20, diffPct: -87.5 });
    expect(get('wall clock')).toMatchObject({ a: 200_000, b: 0, kind: 'time' });
  });
  it('prints the comparison with a B vs A column', () => {
    const text = formatCompare('wf_aaa', 'wf_bbb', compareReports(a, b));
    expect(text).toContain('B vs A');
    expect(text).toContain('-87.5%');
    expect(text).toContain('3m20s');
  });
});

describe('formatMeter', () => {
  it('lists the windows, or says there are none', () => {
    expect(formatMeter([{ label: 'Current session', percent: 12, resets: '3pm' }])).toContain('Current session: 12% used, resets 3pm');
    expect(formatMeter(null)).toMatch(/not available/);
    expect(formatMeter([])).toMatch(/not available/);
  });
});

describe('the command line', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const run = (...a: string[]) => spawnSync(path.join(root, 'node_modules', '.bin', 'tsx'), [path.join(root, 'scripts', 'helper-usage.ts'), '--projects-dir', path.join(tmp, 'projects'), ...a], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  it('reports a session that exists, found in any project', () => {
    const r = run('--session', SID);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Main session');
    expect(r.stdout).toContain('Workflow wf_aaa');
  });
  it('fails with a clear message for an unknown session or run instead of printing an empty report', () => {
    for (const a of [['--session', 'nope-123'], ['--workflow', 'wf_nope'], ['--compare', SID, 'nope-123']]) {
      const r = run(...a);
      expect(r.status, a.join(' ')).toBe(2);
      expect(r.stderr).toMatch(/no (session|workflow run)/);
      expect(r.stdout).toBe('');
    }
  });
  it('fails with a usage message when a flag has no value', () => {
    for (const a of [['--workflow'], ['--session'], ['--since'], ['--workflow', '--json'], ['--session', '--meter'], ['--since', '--json']]) {
      const r = run(...a);
      expect(r.status, a.join(' ')).toBe(2);
      expect(r.stderr).toContain(`${a[0]} needs a value`);
    }
  });
});
