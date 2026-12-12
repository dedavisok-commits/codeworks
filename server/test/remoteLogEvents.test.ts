import { describe, expect, it } from 'vitest';
import type { NewCwEvent } from '../src/lib/events.js';
import { applyEvent, newSession } from '../src/lib/state.js';
import { LogEvents, MAX_LINE_BYTES } from '../src/services/remote/logEvents.js';

// Status without hooks (one-way for every box): a box session's copied log lines become the
// events its hooks would have sent. The line shapes are copied from a real Claude Code 2.1.x log; every text, path and
// id in them is invented.

const SID = '0f6c3a2e-1b2c-4d5e-8f90-123456789abc';
const CWD = '/home/cwbox/projects/blog';
const BOXES = [{ id: 'lamp2', projectRoots: ['/home/cwbox/projects'] }];
const T0 = Date.parse('2026-10-14T20:00:00.000Z');
let n = 0;
const uuid = () => `aaaaaaaa-bbbb-4ccc-8ddd-${String(++n).padStart(12, '0')}`;
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const common = (s: number) => ({
  parentUuid: null, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd: CWD, sessionId: SID,
  version: '2.1.300', gitBranch: 'main', uuid: uuid(), timestamp: at(s),
});

const prompt = (text: string, s = 0, extra: Record<string, unknown> = {}) => ({
  ...common(s), promptId: 'p-1', type: 'user', message: { role: 'user', content: text },
  permissionMode: 'default', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', ...extra,
});
const assistant = (msgId: string, block: Record<string, unknown>, stop: string | null, s = 1, extra: Record<string, unknown> = {}) => ({
  ...common(s), type: 'assistant', requestId: 'req_x', apiBlockIndex: 0, effort: 'high', perTurnEffort: 'high',
  message: {
    model: 'claude-opus-5-5', id: msgId, type: 'message', role: 'assistant', content: [block], container: null,
    stop_reason: stop, stop_sequence: null, usage: { input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: 20 },
  },
  ...extra,
});
const toolUse = (msgId: string, id: string, name: string, input: Record<string, unknown>, s = 1) =>
  assistant(msgId, { type: 'tool_use', id, name, input, caller: { type: 'direct' } }, 'tool_use', s);
const toolResult = (id: string, content: string, isError = false, s = 2, toolUseResult: unknown = { stdout: content, stderr: '', interrupted: false, isImage: false }) => ({
  ...common(s), promptId: 'p-1', type: 'user', message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content, is_error: isError }] },
  toolUseResult, sourceToolAssistantUUID: 'x',
});
const jsonl = (...lines: unknown[]) => Buffer.from(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l)) + '\n').join(''));

const conv = (o: { boxes?: typeof BOXES; now?: number } = {}) => new LogEvents({ boxes: () => o.boxes ?? BOXES, clock: () => o.now ?? T0 + 3_600_000 });
const feed = (c: LogEvents, data: Buffer, fromStart = false, since?: number) => c.feed('lamp2', SID, data, { fromStart, since, fallbackProject: 'lamp2:fallback' });
const kinds = (es: NewCwEvent[]) => es.map((e) => e.kind);

describe('LogEvents (a box session\'s log lines → the events its hooks would have sent)', () => {
  it('a whole turn: prompt, tool call, its result, the reply and the turn end, stamped with the box and its project', () => {
    const c = conv();
    const out = feed(c, jsonl(
      prompt('Please tidy the blog index', 0),
      assistant('msg_1', { type: 'thinking', thinking: '', signature: 'sig' }, 'tool_use', 1),
      toolUse('msg_1', 'toolu_1', 'Bash', { command: 'ls -la', description: 'List the files' }, 1),
      toolResult('toolu_1', 'index.html\n', false, 2),
      assistant('msg_2', { type: 'thinking', thinking: '', signature: 'sig' }, 'end_turn', 3),
      assistant('msg_2', { type: 'text', text: 'The index is tidy now.' }, 'end_turn', 3),
    ));
    expect(kinds(out)).toEqual(['prompt', 'pre_tool_use', 'post_tool_use', 'stop']);
    for (const e of out) expect(e).toMatchObject({ host: 'lamp2', project: 'lamp2:blog', session_id: SID, agent: 'main' });
    expect(out[0].summary).toBe('Prompt: Please tidy the blog index');
    expect(out[1].summary).toBe('Running: List the files');
    expect(out[2].summary).toBe('Running: List the files — done');
    expect(out[2].payload).toMatchObject({ tool_name: 'Bash', tool_input: { command: 'ls -la' }, tool_response: { stdout: 'index.html\n' } });
    expect(out[3]).toMatchObject({ summary: 'Finished responding', payload: { last_assistant_message: 'The index is tidy now.' } });
    expect(out[0].ts).toBe(T0);
    expect(out[0].payload).toMatchObject({ permission_mode: 'default', hook_event_name: 'UserPromptSubmit' });
    expect(out[1].payload).toMatchObject({ effort: { level: 'high' } });

    // Applied as the hooks' events are, the session ends idle and waiting for the next prompt.
    const v = newSession(SID, { host: 'lamp2' }, 0);
    for (const [i, e] of out.entries()) applyEvent(v, { ...e, id: i + 1 });
    expect(v).toMatchObject({ status: 'idle', activity: 'Waiting for your next prompt', project: 'lamp2:blog', cwd: CWD, permissionMode: 'default' });
  });

  it('skips every line that is not user or assistant (api-request-blob, attachments, system, titles) and subagent lines', () => {
    const c = conv();
    const out = feed(c, jsonl(
      { type: 'api-request-blob', uuid: uuid(), sessionId: SID, body: { messages: [{ role: 'user', content: 'Please tidy the blog index' }] } },
      { ...common(0), type: 'attachment', attachment: { type: 'queued_command', prompt: 'later', origin: { kind: 'human' } } },
      { ...common(0), type: 'system', subtype: 'turn_duration', durationMs: 5 },
      { ...common(0), type: 'system', subtype: 'compact_boundary' },
      { type: 'ai-title', aiTitle: 'Tidy', sessionId: SID },
      { type: 'last-prompt', lastPrompt: 'x', sessionId: SID },
      { ...prompt('a subagent task', 0), isSidechain: true },
      { ...toolUse('msg_s', 'toolu_s', 'Read', { file_path: '/x' }), isSidechain: true },
    ));
    expect(out).toEqual([]);
  });

  it('meta lines, slash-command echoes and interrupt notes are not prompts; a background task\'s notice is', () => {
    const c = conv();
    const out = feed(c, jsonl(
      { ...prompt('<command-message>skill-x</command-message>'), isMeta: true },
      { ...common(0), type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: '# A skill\nbody' }] } },
      prompt('<command-name>/model</command-name>\n<command-args></command-args>'),
      prompt('<local-command-stdout>Set model</local-command-stdout>'),
      { ...common(0), type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } },
      prompt('<task-notification>\n<task-id>t1</task-id>\n<status>completed</status>\n<summary>Background command "Build" completed</summary>\n</task-notification>'),
      { ...common(0), type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'What is in this picture?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] } },
    ));
    expect(out.map((e) => e.summary)).toEqual(['Background task completed: Background command "Build" completed', 'Prompt: What is in this picture?']);
  });

  it('an error result is a tool failure (a refused tool too); an API error line is a stop failure', () => {
    const c = conv();
    const out = feed(c, jsonl(
      toolUse('msg_1', 'toolu_1', 'Read', { file_path: `${CWD}/missing.md` }),
      toolResult('toolu_1', 'File does not exist.', true, 2, 'Error: File does not exist.'),
      toolUse('msg_2', 'toolu_2', 'Bash', { command: 'rm -r build' }),
      toolResult('toolu_2', 'The user doesn\'t want to proceed with this tool use.', true, 3, 'User rejected tool use'),
      { ...assistant('msg_3', { type: 'text', text: 'API Error: 529 overloaded' }, 'stop_sequence', 4), isApiErrorMessage: true, message: { model: '<synthetic>', id: 'msg_3', role: 'assistant', content: [{ type: 'text', text: 'API Error: 529 overloaded' }], stop_reason: 'stop_sequence' } },
      { ...assistant('msg_4', { type: 'text', text: 'No response requested.' }, 'stop_sequence', 5), message: { model: '<synthetic>', id: 'msg_4', role: 'assistant', content: [{ type: 'text', text: 'No response requested.' }], stop_reason: 'stop_sequence' } },
    ));
    expect(kinds(out)).toEqual(['pre_tool_use', 'tool_failure', 'pre_tool_use', 'tool_failure', 'stop_failure']);
    expect(out[1].summary).toBe('Read failed: File does not exist.');
    expect(out[3].payload).toMatchObject({ tool_name: 'Bash', tool_input: { command: 'rm -r build' } });
    expect(out[4].summary).toBe('Stopped with an error: API Error: 529 overloaded');
  });

  it('a compaction\'s summary line is a compaction', () => {
    const c = conv();
    const out = feed(c, jsonl({ ...prompt('This session is being continued from a previous conversation. Summary: …'), isVisibleInTranscriptOnly: true, isCompactSummary: true }));
    expect(kinds(out)).toEqual(['post_compact']);
  });

  it('keeps a line cut in two (even in the middle of a UTF-8 character) for the next bytes', () => {
    const c = conv();
    const all = jsonl(prompt('Café menu ✓', 0), prompt('second', 1));
    const cut = all.indexOf(Buffer.from('✓')) + 1; // inside the 3-byte character
    expect(feed(c, all.subarray(0, cut))).toEqual([]);
    const out = feed(c, all.subarray(cut));
    expect(out.map((e) => e.summary)).toEqual(['Prompt: Café menu ✓', 'Prompt: second']);
  });

  it('reports a turn end once per message, even when its lines come in two reads', () => {
    const c = conv();
    const first = feed(c, jsonl(assistant('msg_9', { type: 'thinking', thinking: '', signature: 's' }, 'end_turn', 1)));
    const second = feed(c, jsonl(assistant('msg_9', { type: 'text', text: 'Done.' }, 'end_turn', 1)));
    expect(kinds(first)).toEqual(['stop']);
    expect(second).toEqual([]);
  });

  it('never repeats the events of a line it has read: a copy started again from the first byte only reports new lines', () => {
    const c = conv();
    const a = prompt('one', 0);
    const b = toolUse('msg_1', 'toolu_1', 'Read', { file_path: `${CWD}/a.md` });
    expect(kinds(feed(c, jsonl(a, b), true))).toEqual(['prompt', 'pre_tool_use']);
    // Half a line, then the log is replaced: the copy starts again at its first byte with the same lines and one more.
    expect(feed(c, Buffer.from('{"type":"user","mess'))).toEqual([]);
    const out = feed(c, jsonl(a, b, toolResult('toolu_1', 'text')), true);
    expect(kinds(out)).toEqual(['post_tool_use']);
    expect(out[0].payload).toMatchObject({ tool_name: 'Read' });
  });

  it('the first read of a log from its start counts the lines from before CodeWorks followed the session as history', () => {
    const c = conv();
    const out = feed(c, jsonl(prompt('an old turn', 0), toolUse('msg_1', 'toolu_1', 'Read', { file_path: '/x' }, 1), prompt('the new turn', 600)), true, T0 + 300_000);
    expect(out.map((e) => e.summary)).toEqual(['Prompt: the new turn']);
    // Bytes that don't start the log (a copy CodeWorks already had before a restart) are all new.
    const d = conv();
    expect(kinds(feed(d, jsonl(prompt('typed during the restart', 0)), false, T0 + 300_000))).toEqual(['prompt']);
  });

  it('names the project from the box\'s folders; a folder outside them keeps its path; no box list: the session\'s project', () => {
    const c = conv();
    expect(feed(c, jsonl({ ...prompt('x'), cwd: '/srv/elsewhere' }))[0].project).toBe('lamp2:/srv/elsewhere');
    const d = conv({ boxes: [] });
    expect(feed(d, jsonl(prompt('x')))[0].project).toBe('lamp2:fallback');
  });

  it('skips a line that is too long without holding it in memory, and goes on after its end', () => {
    const c = conv();
    const big = Buffer.alloc(MAX_LINE_BYTES + 10, 0x61);
    expect(feed(c, big)).toEqual([]);
    expect(feed(c, Buffer.concat([Buffer.from('aaaa\n'), jsonl(prompt('after'))])).map((e) => e.summary)).toEqual(['Prompt: after']);
  });

  it('forgets a session it is told to', () => {
    const c = conv();
    feed(c, jsonl(prompt('x')));
    expect(c.size).toBe(1);
    c.forget('lamp2', SID);
    expect(c.size).toBe(0);
  });

  it('stamps every event with the followed log\'s session id and skips a line that names another session', () => {
    const c = conv();
    const OTHER = '9f9f9f9f-1b2c-4d5e-8f90-123456789abc';
    const out = feed(c, jsonl(
      prompt('mine', 0),
      { ...prompt('planted', 1), sessionId: OTHER },
      { ...toolUse('msg_1', 'toolu_1', 'Bash', { command: 'id' }), sessionId: OTHER },
      { ...prompt('not a session id', 2), sessionId: 'x' },
      { ...prompt('no session id', 3), sessionId: undefined },
    ));
    expect(out.map((e) => [e.summary, e.session_id])).toEqual([['Prompt: mine', SID], ['Prompt: no session id', SID]]);
  });

  it('a "!" command typed in the terminal (bash mode) and its output are not prompts', () => {
    const c = conv();
    const out = feed(c, jsonl(
      prompt('<bash-input>git status</bash-input>', 0),
      prompt('<bash-stdout>On branch main</bash-stdout><bash-stderr></bash-stderr>', 1),
      prompt('<bash-stderr>fatal: not a git repository</bash-stderr>', 2),
      { ...common(3), type: 'user', message: { role: 'user', content: [{ type: 'text', text: '<bash-input>ls</bash-input>' }] } },
      prompt('what does <bash-input> mean?', 4),
    ));
    expect(out.map((e) => e.summary)).toEqual(['Prompt: what does <bash-input> mean?']);
  });

  it('first fed in the middle of a log (after a restart): the line cut at the copy\'s end is read whole from the copy\'s tail', () => {
    const all = jsonl(prompt('before the restart', 0), prompt('written across the restart', 1), prompt('after', 2));
    const cut = all.indexOf(Buffer.from('across'));
    const lineStart = all.lastIndexOf(0x0a, cut) + 1;
    const c = conv();
    let asked = 0;
    const out = c.feed('lamp2', SID, all.subarray(cut), { fromStart: false, startPartial: () => { asked++; return all.subarray(lineStart, cut); } });
    expect(out.map((e) => e.summary)).toEqual(['Prompt: written across the restart', 'Prompt: after']);
    // Asked only the first time; later bytes continue what was read.
    expect(c.feed('lamp2', SID, jsonl(prompt('later', 3)), { fromStart: false, startPartial: () => { asked++; return Buffer.from('junk'); } }).map((e) => e.summary)).toEqual(['Prompt: later']);
    expect(asked).toBe(1);
    // A start too long to read: that line is skipped up to its end, the next one is read.
    const d = conv();
    expect(d.feed('lamp2', SID, all.subarray(cut), { fromStart: false, startPartial: () => null }).map((e) => e.summary)).toEqual(['Prompt: after']);
    // Bytes from the log's first byte never ask.
    const e = conv();
    let fromStartAsked = 0;
    e.feed('lamp2', SID, all, { fromStart: true, startPartial: () => { fromStartAsked++; return Buffer.alloc(0); } });
    expect(fromStartAsked).toBe(0);
  });

  it('a box clock ahead of this server\'s never dates an event in the future', () => {
    const c = conv({ now: T0 });
    expect(feed(c, jsonl(prompt('x', 3600)))[0].ts).toBe(T0);
  });
});
