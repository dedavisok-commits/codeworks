import { describe, expect, it } from 'vitest';
import { adapterPath, clearsStop, isReadOnlyRequest, RESUMING_REQUESTS, NotReadOnlyError, READ_ONLY_REQUESTS, readOnlyRequest, readStop, readTrackerMessage } from '../src/core/debug';

/** A pretend debug adapter that records every request and answers the read-only ones. */
function adapter(over: Partial<Record<string, unknown>> = {}) {
  const sent: Array<{ command: string; args: Record<string, unknown> }> = [];
  const answers: Record<string, unknown> = {
    stackTrace: { stackFrames: [
      { id: 7, name: 'inner', source: { path: '/w/proj/a.js' }, line: 12, column: 5 },
      { id: 8, name: 'outer', source: { path: '/w/proj/a.js' }, line: 30, column: 1 },
      { id: 9, name: 'native', line: 0 },
    ] },
    scopes: { scopes: [
      { name: 'Global', variablesReference: 99, expensive: true },
      { name: 'Local', variablesReference: 42, expensive: false },
      { name: 'Closure', variablesReference: 43 },
    ] },
    variables: { variables: [{ name: 'x', value: '1', type: 'number', variablesReference: 0 }, { name: 'obj', value: 'Object', variablesReference: 5 }] },
    ...over,
  };
  const send = async (command: string, args: Record<string, unknown>) => {
    sent.push({ command, args });
    if (answers[command] instanceof Error) throw answers[command];
    return answers[command];
  };
  return { sent, send };
}

describe('the read-only gate', () => {
  it('is exactly stackTrace, scopes and variables, and cannot be changed', () => {
    expect([...READ_ONLY_REQUESTS]).toEqual(['stackTrace', 'scopes', 'variables']);
    expect(Object.isFrozen(READ_ONLY_REQUESTS)).toBe(true);
    expect(() => { (READ_ONLY_REQUESTS as unknown as string[]).push('evaluate'); }).toThrow();
  });
  it('refuses every request that runs, steps or changes anything, before it reaches the adapter', async () => {
    const forbidden = ['evaluate', 'setVariable', 'setExpression', 'continue', 'next', 'stepIn', 'stepOut', 'stepBack', 'reverseContinue', 'pause',
      'restart', 'restartFrame', 'goto', 'terminate', 'disconnect', 'launch', 'attach', 'setBreakpoints', 'setFunctionBreakpoints',
      'setExceptionBreakpoints', 'setDataBreakpoints', 'setInstructionBreakpoints', 'runInTerminal', 'completions', 'threads', 'source',
      'StackTrace', 'stacktrace', ' stackTrace', 'stackTrace ', '', 'toString', '__proto__', 'constructor'];
    const { sent, send } = adapter();
    for (const c of forbidden) {
      expect(isReadOnlyRequest(c), c).toBe(false);
      await expect(readOnlyRequest(send, c, {}), c).rejects.toBeInstanceOf(NotReadOnlyError);
    }
    expect(sent).toEqual([]);
    expect(isReadOnlyRequest(undefined)).toBe(false);
    expect(isReadOnlyRequest(['stackTrace'])).toBe(false);
  });
  it('passes the three read-only requests through', async () => {
    const { sent, send } = adapter();
    for (const c of READ_ONLY_REQUESTS) await readOnlyRequest(send, c, {});
    expect(sent.map((s) => s.command)).toEqual(['stackTrace', 'scopes', 'variables']);
  });
});

describe('readStop', () => {
  it('sends only stackTrace (20 levels), scopes (top frame) and variables (first non-expensive scope, 30)', async () => {
    const { sent, send } = adapter();
    const info = await readStop(send, { reason: 'breakpoint', threadId: 3, text: 'Paused' });
    expect(sent).toEqual([
      { command: 'stackTrace', args: { threadId: 3, startFrame: 0, levels: 20 } },
      { command: 'scopes', args: { frameId: 7 } },
      { command: 'variables', args: { variablesReference: 42, start: 0, count: 30 } },
    ]);
    expect(info).toEqual({
      reason: 'breakpoint', text: 'Paused', thread: 3,
      at: { path: '/w/proj/a.js', line: 12, col: 5 },
      stack: [{ name: 'inner', path: '/w/proj/a.js', line: 12 }, { name: 'outer', path: '/w/proj/a.js', line: 30 }, { name: 'native', line: 0 }],
      locals: [{ name: 'x', value: '1', type: 'number' }, { name: 'obj', value: 'Object' }],
    });
  });
  it('never asks for nested variables, even when the adapter offers them', async () => {
    const { sent, send } = adapter();
    await readStop(send, { reason: 'step', threadId: 1 });
    expect(sent.filter((s) => s.command === 'variables')).toHaveLength(1);
  });
  it('caps what the adapter returns', async () => {
    const { send } = adapter({
      stackTrace: { stackFrames: Array.from({ length: 50 }, (_, i) => ({ id: i + 1, name: `f${i}`, line: i })) },
      variables: { variables: Array.from({ length: 80 }, (_, i) => ({ name: `v${i}`, value: String(i) })) },
    });
    const info = await readStop(send, { reason: 'pause', threadId: 1 });
    expect(info.stack).toHaveLength(20);
    expect(info.locals).toHaveLength(30);
  });
  it('sends nothing without a thread, and stops quietly when a request fails', async () => {
    const a = adapter();
    expect(await readStop(a.send, { reason: 'entry' })).toEqual({ reason: 'entry', thread: 0, stack: [], locals: [] });
    expect(a.sent).toEqual([]);
    const b = adapter({ scopes: new Error('no') });
    const info = await readStop(b.send, { reason: 'x', threadId: 2 });
    expect(info.stack).toHaveLength(3);
    expect(info.locals).toEqual([]);
    expect(b.sent.map((s) => s.command)).toEqual(['stackTrace', 'scopes']);
    const c = adapter({ scopes: { scopes: [{ name: 'Global', variablesReference: 9, expensive: true }] } });
    await readStop(c.send, { reason: 'x', threadId: 2 });
    expect(c.sent.map((s) => s.command)).toEqual(['stackTrace', 'scopes']);
  });
});

describe('readTrackerMessage', () => {
  it('reads stopped, continued, terminated and exited events only', () => {
    expect(readTrackerMessage({ type: 'event', event: 'stopped', body: { reason: 'breakpoint', threadId: 4, description: 'Paused on breakpoint' } }))
      .toEqual({ kind: 'stopped', reason: 'breakpoint', threadId: 4, text: 'Paused on breakpoint' });
    expect(readTrackerMessage({ type: 'event', event: 'continued', body: { threadId: 4 } })).toEqual({ kind: 'continued' });
    expect(readTrackerMessage({ type: 'event', event: 'terminated' })).toEqual({ kind: 'terminated' });
    expect(readTrackerMessage({ type: 'event', event: 'exited', body: { exitCode: 0 } })).toEqual({ kind: 'terminated' });
    expect(readTrackerMessage({ type: 'event', event: 'output', body: { output: 'hi' } })).toBeNull();
    expect(readTrackerMessage({ type: 'response', command: 'stackTrace' })).toBeNull();
    expect(readTrackerMessage(null)).toBeNull();
    expect(readTrackerMessage('stopped')).toBeNull();
  });
});

describe('adapterPath', () => {
  it('turns the editor addresses a real code-server reports into plain paths, and keeps the rest', () => {
    expect(adapterPath('vscode-remote://127.0.0.1:18432/w/proj/a%20b.js')).toBe('/w/proj/a b.js');
    expect(adapterPath('file:///w/proj/a.js')).toBe('/w/proj/a.js');
    expect(adapterPath('/w/proj/a.js')).toBe('/w/proj/a.js');
    expect(adapterPath('node:internal/modules/cjs/loader')).toBe('node:internal/modules/cjs/loader');
    expect(adapterPath('')).toBe('');
  });
});

describe('clearsStop', () => {
  it('is true for the editor\'s requests that make the program move on, and nothing else', () => {
    for (const command of ['continue', 'next', 'stepIn', 'stepOut', 'stepBack', 'reverseContinue', 'goto', 'restartFrame', 'restart']) {
      expect(clearsStop({ type: 'request', command }), command).toBe(true);
      // None of them can ever go through the read-only gate.
      expect(isReadOnlyRequest(command), command).toBe(false);
    }
    expect(RESUMING_REQUESTS).toHaveLength(9);
    for (const m of [{ type: 'request', command: 'variables' }, { type: 'request', command: 'stackTrace' }, { type: 'response', command: 'continue' }, { type: 'event', event: 'continued' }, null, 'continue', {}]) {
      expect(clearsStop(m), JSON.stringify(m)).toBe(false);
    }
  });
});
