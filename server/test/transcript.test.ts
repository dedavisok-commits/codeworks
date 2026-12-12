import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { parseTranscript, parseUsage, usageSummary, isMetaPrompt, TranscriptAccumulator } from '../src/lib/transcript.js';
import { SAMPLE_SESSION, SAMPLE_ID, userLine, asstLine, line } from './testctx.js';
import { SAMPLES_HERE } from './fixtures.js';

// The captured samples stay out of the clean source (fixtures.ts SAMPLES_HERE): these read them only where they are.
describe.skipIf(!SAMPLES_HERE)('parseTranscript on the real session sample', () => {
  const p = SAMPLES_HERE ? parseTranscript(fs.readFileSync(SAMPLE_SESSION, 'utf8')) : parseTranscript('');
  it('extracts ids, cwd, title, model', () => {
    expect(p.sessionId).toBe(SAMPLE_ID);
    expect(p.cwd).toContain('scratchproj');
    expect(p.title).toBe('Notes.txt and PLAN.md subagent run'); // ai-title wins over the first prompt
    expect(p.model).toBe('claude-sonnet-5-5');
  });
  it('produces user and assistant messages with tool summaries and no tool_result noise', () => {
    expect(p.messages[0].role).toBe('user');
    expect(p.messages[0].text).toMatch(/^Read notes\.txt/);
    const bash = p.messages.flatMap((m) => m.tools).find((t) => t.name === 'Bash');
    expect(bash?.summary).toBe('Running: Take session snapshot');
    expect(p.messages.every((m) => m.text || m.tools.length)).toBe(true);
    expect(p.messages.at(-1)?.role).toBe('assistant');
    expect(p.messages.some((m) => m.role === 'assistant' && m.text.includes('Snapshot'))).toBe(true);
    expect(p.messageCount).toBe(p.messages.length);
  });
  it('reads usage and context tokens from the latest assistant message', () => {
    expect(p.usage).not.toBeNull();
    const u = p.usage!;
    expect(u.contextTokens).toBe(u.inputTokens + u.cacheRead + u.cacheCreate);
    expect(u.contextTokens).toBeGreaterThan(20000);
  });
  it('reads the last cost-state', () => {
    expect(p.cost?.totalCostUSD).toBeGreaterThan(0.4);
  });
  it('tracks timestamps', () => {
    expect(p.firstTs).toBeGreaterThan(0);
    expect(p.lastTs).toBeGreaterThanOrEqual(p.firstTs);
  });
});

describe('parseTranscript details', () => {
  it('a SendUserFile call shows on its message as files (caption, names; relative paths are skipped)', () => {
    const p = parseTranscript(
      userLine('sketch it') +
      asstLine('m1', [{ type: 'text', text: 'Here it is.' }]) +
      asstLine('m1', [{ type: 'tool_use', id: 'toolu_1', name: 'SendUserFile', input: { files: ['/tmp/x/sketch.png', 'relative.png', '/tmp/x/notes.pdf'], caption: 'Sketch: Rules tab', display: 'render' } }]));
    const m = p.messages.at(-1)!;
    expect(m.text).toBe('Here it is.');
    expect(m.files).toEqual([
      { tool: 'toolu_1', index: 0, name: 'sketch.png', path: '/tmp/x/sketch.png', caption: 'Sketch: Rules tab' },
      { tool: 'toolu_1', index: 2, name: 'notes.pdf', path: '/tmp/x/notes.pdf', caption: 'Sketch: Rules tab' },
    ]);
    expect(m.tools[0].summary).toBe('Sent you 3 files');
    expect(parseTranscript(userLine('x') + asstLine('m2', [{ type: 'text', text: 'no files' }])).messages.at(-1)!.files).toBeUndefined();
  });

  it('merges the per-block lines of one assistant message', () => {
    const t = userLine('hi there') +
      asstLine('m1', [{ type: 'thinking', thinking: '' }]) +
      asstLine('m1', [{ type: 'text', text: 'Looking.' }]) +
      asstLine('m1', [{ type: 'tool_use', name: 'Read', input: { file_path: '/srv/www/demo/a.ts' } }], { input_tokens: 2, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 10 }) +
      asstLine('m2', [{ type: 'text', text: 'Done.' }]);
    const p = parseTranscript(t);
    expect(p.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(p.messages[1].text).toBe('Looking.');
    expect(p.messages[1].tools).toEqual([{ name: 'Read', summary: 'Reading a.ts' }]);
    expect(p.messageCount).toBe(3);
    expect(p.usage?.contextTokens).toBe(1012);
  });
  it('skips meta prompts for title and messages', () => {
    const t = userLine('<task-notification>\n<status>completed</status></task-notification>') +
      userLine('<command-name>/clear</command-name>') +
      userLine('Fix the login bug please') +
      userLine('ignored', { isMeta: true });
    const p = parseTranscript(t);
    expect(p.title).toBe('Fix the login bug please');
    // the slash command shows as what was typed; meta lines stay hidden
    expect(p.messages.map((m) => m.text)).toEqual(['/clear', 'Fix the login bug please']);
    expect(isMetaPrompt('<local-command-stdout>x')).toBe(true);
    expect(isMetaPrompt('Fix <command-x> thing')).toBe(false);
  });
  it('counts compact boundaries and compact summaries', () => {
    const t = userLine('go') +
      line({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-10-10T02:00:00.000Z' }) +
      userLine('This session is being continued from a previous conversation...', { isCompactSummary: true });
    const p = parseTranscript(t);
    expect(p.compactions).toHaveLength(2);
    expect(p.messages).toHaveLength(1);
  });
  it('ignores synthetic models, sidechains, blank and corrupt lines', () => {
    const t = asstLine('s1', [{ type: 'text', text: 'x' }], { input_tokens: 9, output_tokens: 9 }, undefined, '<synthetic>') +
      '\n{not json\n' +
      line({ type: 'assistant', isSidechain: true, message: { id: 'z', model: 'claude-x', content: [{ type: 'text', text: 'sub' }], usage: { input_tokens: 5 } } });
    const p = parseTranscript(t);
    expect(p.model).toBe('');
    expect(p.usage).toBeNull();
    expect(p.messages.some((m) => m.text === 'sub')).toBe(false);
  });
  it('title falls back to the first prompt, truncated', () => {
    const p = parseTranscript(userLine('x'.repeat(300)));
    expect(p.title.length).toBeLessThanOrEqual(100);
    expect(p.title.endsWith('…')).toBe(true);
  });
  it.skipIf(!SAMPLES_HERE)('parses subagent transcript lines too (sidechain skipped for top-level counts)', () => {
    const sub = fs.readFileSync(SAMPLE_SESSION.replace('session-sample', 'subagent-sample'), 'utf8');
    expect(() => parseTranscript(sub)).not.toThrow();
  });
  it('incremental accumulator without messages keeps counts and usage', () => {
    const acc = new TranscriptAccumulator();
    acc.feedAll(userLine('a') + asstLine('m', [{ type: 'text', text: 'b' }], { input_tokens: 1, output_tokens: 2 }));
    expect(acc.messages).toHaveLength(0);
    expect(acc.messageCount).toBe(2);
    expect(acc.usage?.outputTokens).toBe(2);
  });
});

describe('usage helpers', () => {
  it('parseUsage sums context', () => {
    expect(parseUsage({ input_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4, output_tokens: 7 })).toEqual({ inputTokens: 2, outputTokens: 7, cacheRead: 3, cacheCreate: 4, contextTokens: 9 });
    expect(parseUsage(undefined)).toBeNull();
  });
  it('usageSummary format', () => {
    expect(usageSummary({ inputTokens: 1, outputTokens: 4500, cacheRead: 100000, cacheCreate: 23000, contextTokens: 123001 })).toBe('Context 123k tokens · out 4.5k');
  });
});

describe('queued prompts (sent while Claude was working)', () => {
  it('shows human queued_command attachments as user messages, not task notifications', () => {
    const t = userLine('first') +
      line({ type: 'attachment', timestamp: '2026-10-10T01:00:10.000Z', attachment: { type: 'queued_command', prompt: 'sent mid-turn', commandMode: 'prompt', origin: { kind: 'human' } } }) +
      line({ type: 'attachment', timestamp: '2026-10-10T01:00:11.000Z', attachment: { type: 'queued_command', prompt: '<task-notification>x</task-notification>', commandMode: 'task-notification', origin: { kind: 'task-notification' } } }) +
      line({ type: 'attachment', timestamp: '2026-10-10T01:00:12.000Z', attachment: { type: 'hook_success', content: 'x' } });
    expect(parseTranscript(t).messages.map((m) => m.text)).toEqual(['first', 'sent mid-turn']);
  });
});

describe('who sent a message shown as the user\'s (notOwner: green in the Conversation window)', () => {
  const conv = (log: string) => new TranscriptAccumulator({ keepMessages: true, notices: true }).feedAll(log).messages;
  /** Each message shown as the user's, and whether it is green. */
  const marks = (log: string) => conv(log).filter((m) => m.role === 'user').map((m) => [m.text, m.notOwner === true]);
  const queued = (prompt: string, extra: Record<string, unknown> = {}) => line({ type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', ...extra } });
  const blocks = (texts: string[], extra: Record<string, unknown> = {}) => line({ type: 'user', ...extra, message: { role: 'user', content: texts.map((text) => ({ type: 'text', text })) } });
  const HUMAN = { origin: { kind: 'human' }, promptSource: 'typed' };
  const AGENT = '<agent-message from="tester">\nThe made-up tests pass.\n</agent-message>';
  const CROSS = '<cross-session-message from="other" from-session="s1">\nMade-up news.\n</cross-session-message>';
  const DELIVERY = '[Cross-session delivery notice] The made-up message was delivered.';
  const PLUGIN = (text: string, name = 'codeworks-bridge') => userLine(text, { origin: { kind: 'plugin', name, asUser: true }, promptSource: 'system' });
  const PRESSED = '[Waiting On You] Owner pressed a button in his Waiting On You window:\n\nw1';
  const REMINDER = '[Waiting On You] Reminder: Owner is still waiting for your answer in his Waiting On You window:\n\nw1';
  const DECIDED = 'Owner approved console job k3 (A made-up key) on Example. Do it now.';

  it('green: a helper\'s, another session\'s and a delivery notice that came in while Claude was working', () => {
    expect(marks(
      queued(AGENT, { isMeta: true, origin: { kind: 'peer', from: 'tester', name: 'tester', body: 'x' } })
      + queued(CROSS, { isMeta: true, origin: { kind: 'peer', from: 'other', msg_id: 'm1', body: 'x' } })
      + queued(DELIVERY, { isMeta: true }),
    )).toEqual([[AGENT, true], [CROSS, true], [DELIVERY, true]]);
  });

  it('green: every sender Claude Code says is never the user; blue: the owner, a channel and an unknown sender', () => {
    for (const kind of ['peer', 'task-notification', 'coordinator', 'auto-continuation', 'unclassified']) {
      expect(marks(userLine('Made-up words.', { origin: { kind } }) + queued('More.', { origin: { kind } })), kind).toEqual([['Made-up words.', true], ['More.', true]]);
    }
    for (const kind of ['human', 'channel', 'something-new']) {
      expect(marks(userLine('Made-up words.', { origin: { kind } }) + queued('More.', { origin: { kind }, isMeta: true })), kind).toEqual([['Made-up words.', false], ['More.', false]]);
    }
  });

  it('green: only the bridge\'s own reminder; what one of his buttons sent stays blue, also joined to a reminder', () => {
    expect(marks(PLUGIN(REMINDER) + queued(REMINDER, { origin: { kind: 'plugin', name: 'codeworks-bridge', asUser: true } }))).toEqual([[REMINDER, true], [REMINDER, true]]);
    const blue = [PRESSED, DECIDED, `${REMINDER}\n\n${DECIDED}`, `${REMINDER}\n\n${DECIDED.replace('approved', 'declined')}`];
    for (const t of blue) expect(marks(PLUGIN(t)), t).toEqual([[t, false]]);
    const quoting = `${REMINDER} asks about it, in his own words: «Is this made up?»`;
    expect(marks(PLUGIN(quoting))).toEqual([[quoting, false]]); // it repeats his words
    expect(marks(PLUGIN(REMINDER, 'another-mod'))).toEqual([[REMINDER, false]]);
    expect(marks(userLine(REMINDER, HUMAN))).toEqual([[REMINDER, false]]); // he pasted it
  });

  it('blue: the owner\'s own messages, typed, queued, with a picture or a pasted tag, whatever the text says', () => {
    // A sign that he sent it wins over isMeta.
    expect(marks(queued('Mine', { isMeta: true, humanTurn: true }) + queued('Mine too', { isMeta: true, promptSource: 'typed' }))).toEqual([['Mine', false], ['Mine too', false]]);
    const texts = ['Fix it', AGENT, CROSS, DELIVERY, `${AGENT}\nWhat does this mean?`, '[Request interrupted by user]', '<pasted_text>made up</pasted_text>', '<bash-stdout>x</bash-stdout>'];
    for (const t of texts) {
      expect(marks(userLine(t, HUMAN)), t).toEqual([[t, false]]);
      expect(marks(userLine(t, { promptSource: 'queued' })), t).toEqual([[t, false]]); // the source alone says it
      expect(marks(queued(t, { origin: { kind: 'human' }, humanTurn: true })), t).toEqual([[t, false]]);
      expect(marks(blocks([t], HUMAN)), t).toEqual([[t, false]]);
    }
  });

  it('blue: a turn that holds his words and added text', () => {
    const REMIND = '<system-reminder>Made-up reminder.</system-reminder>';
    expect(marks(blocks(['Please go on.', REMIND], HUMAN))).toEqual([[`Please go on.\n${REMIND}`, false]]);
    expect(marks(blocks(['[Request interrupted by user]', 'Do the other one.']))).toEqual([['[Request interrupted by user]\nDo the other one.', false]]);
    expect(marks(blocks([AGENT, 'What does this mean?']))).toEqual([[`${AGENT}\nWhat does this mean?`, false]]);
  });

  it('an older entry with no sender fields: only a whole message in Claude Code\'s own wrapping is green', () => {
    const green = [AGENT, CROSS, '<bash-stdout>On branch main</bash-stdout><bash-stderr></bash-stderr>', '<bash-stderr>not found</bash-stderr>'];
    for (const t of green) expect(marks(userLine(t)), t).toEqual([[t, true]]);
    for (const t of ['[Request interrupted by user]', '[Request interrupted by user for tool use]']) {
      expect(marks(blocks([t])), t).toEqual([[t, true]]);
      expect(marks(userLine(t)), t).toEqual([[t, false]]); // typed words are a plain string
    }
    const blue = [
      'A plain older message', `Look: ${AGENT}`, `${AGENT}\nWhat does this mean?`, `${AGENT}\nAnd this?\n${AGENT}`, '<agent-message>no sender</agent-message>',
      '<agent-message from="tester"> is what it starts with', `${CROSS} and then?`, DELIVERY, REMINDER, '<bash-input>git status</bash-input>',
      '<bash-stdout>x</bash-stdout> what is this?',
      '<bash-stdout>a</bash-stdout>\nWhy does this differ from:\n<bash-stdout>b</bash-stdout>',
      '<bash-stderr>a</bash-stderr>\nand this one?\n<bash-stderr>b</bash-stderr>',
      '<bash-stdout>a</bash-stdout> why? <bash-stdout>b</bash-stdout><bash-stderr>c</bash-stderr>', 'Why "[Request interrupted by user]"?',
    ];
    for (const t of blue) {
      expect(marks(userLine(t)), t).toEqual([[t, false]]);
      expect(marks(queued(t)), t).toEqual([[t, false]]);
    }
  });

  it('very large output never stops the conversation from being read', () => {
    const big = `<bash-stdout>${'x'.repeat(17_000_000)}</bash-stdout>`;
    const wrapped = `<agent-message from="tester">${'x'.repeat(17_000_000)}</agent-message>`;
    const found = conv(userLine('before') + userLine(big) + userLine(`${big} why?`) + userLine(wrapped) + userLine('after'));
    expect(found.map((m) => m.notOwner === true)).toEqual([false, true, false, true, false]);
    expect(found.at(-1)!.text).toBe('after');
    const many = `<agent-message${' a="b"'.repeat(3_000_000)}>x</agent-message>`;
    expect(conv(userLine('before') + userLine(many) + userLine('after')).map((m) => m.notOwner === true)).toEqual([false, false, false]);
  });

  it('hidden messages stay hidden, and every other reader gets exactly what it got', () => {
    const log = userLine('Fix it', HUMAN)
      + userLine(AGENT, { isMeta: true, origin: { kind: 'peer' }, promptSource: 'system' })
      + userLine(DELIVERY, { isMeta: true, promptSource: 'system' })
      + userLine('<task-notification><summary>Made-up helper finished</summary></task-notification>', { origin: { kind: 'task-notification' } })
      + queued(AGENT, { isMeta: true, origin: { kind: 'peer' } });
    expect(marks(log)).toEqual([['Fix it', false], [AGENT, true]]);
    expect(conv(log).filter((m) => m.role === 'notice')).toHaveLength(1);
    const plain = parseTranscript(log);
    expect(plain.messages.map((m) => [m.role, m.text])).toEqual([['user', 'Fix it'], ['user', AGENT]]);
    expect(plain.messages.some((m) => 'notOwner' in m)).toBe(false);
    expect([plain.messageCount, plain.title]).toEqual([2, 'Fix it']);
  });
});
