// src/extension.ts against a hand-made stand-in for the editor API (vitest.config.ts aliases 'vscode' to it).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import * as vscode from './vscodeStub';
import { activate, deactivate } from '../src/extension';
import { READ_ONLY_REQUESTS } from '../src/core/debug';

const { stub } = vscode;
type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
let calls: Call[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: { ok: true } };
const context = { subscriptions: [] as Array<{ dispose(): void }> };

function editor(path: string | null, text: string, sel: [number, number, number, number]) {
  const uri = path ? vscode.Uri.file(path) : new vscode.Uri('untitled', 'Untitled-1');
  const selection = new vscode.Selection(new vscode.Position(sel[0], sel[1]), new vscode.Position(sel[2], sel[3]));
  const lines = text.split('\n');
  return {
    document: { uri, languageId: 'javascript', isDirty: false, lineCount: 50, getText: () => text, lineAt: (n: number) => ({ text: lines[n] ?? '' }) },
    selection,
    selections: [selection],
    visibleRanges: [new vscode.Range(new vscode.Position(9, 0), new vscode.Position(39, 0))],
  };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const reports = () => calls.filter((c) => c.url.endsWith('/api/editor/report'));
let dataDir = '';

beforeEach(() => {
  vi.useFakeTimers();
  stub.reset();
  calls = [];
  reply = { status: 200, body: { ok: true } };
  context.subscriptions = [];
  // The key comes only from the key file in CodeWorks' data folder, never from an environment variable.
  dataDir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'cw-ext-data-'));
  fs.writeFileSync(nodePath.join(dataDir, 'editor-token'), 'test-key-123\n');
  vi.stubEnv('CODEWORKS_DATA_DIR', dataDir);
  vi.stubEnv('CODEWORKS_EDITOR_TOKEN', 'env-key-never-used');
  vi.stubEnv('CODEWORKS_URL', 'http://127.0.0.1:7851');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { status: reply.status, text: async () => JSON.stringify(reply.body) };
  }));
  vscode.workspace.workspaceFolders = [{ uri: vscode.Uri.file('/w/proj') }];
});

afterEach(async () => {
  await deactivate();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('extension wiring', () => {
  it('sends a debounced report with the key, and shows it is connected', async () => {
    vscode.window.activeTextEditor = editor('/w/proj/a.js', 'const a = 1;', [4, 0, 4, 12]);
    stub.diagnostics = [[vscode.Uri.file('/w/proj/a.js'), [{ range: new vscode.Range(new vscode.Position(2, 3), new vscode.Position(2, 4)), message: 'bad', severity: vscode.DiagnosticSeverity.Error, source: 'ts', code: { value: 2322 } }]]];
    vscode.debug.breakpoints = [new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file('/w/proj/a.js'), new vscode.Range(new vscode.Position(6, 0), new vscode.Position(6, 0))), true, 'x > 1'), new vscode.FunctionBreakpoint('main', false)];
    activate(context as never);
    expect(stub.item.shown).toBe(true);
    stub.emitters.selection.fire({});
    stub.emitters.diagnostics.fire({});
    await vi.advanceTimersByTimeAsync(499);
    expect(reports()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(reports()).toHaveLength(1);
    const c = reports()[0];
    expect(c.url).toBe('http://127.0.0.1:7851/api/editor/report');
    expect(c.headers.Authorization).toBe('Bearer test-key-123');
    expect(c.body).toMatchObject({
      v: 1, folders: ['/w/proj'], focused: true,
      file: { path: '/w/proj/a.js', language: 'javascript', dirty: false, lines: 50, visible: { from: 10, to: 40 } },
      selection: { path: '/w/proj/a.js', from: { line: 5, col: 1 }, to: { line: 5, col: 13 }, text: 'const a = 1;', cut: false },
      diagnostics: { errors: 1, warnings: 0, items: [{ path: '/w/proj/a.js', line: 3, col: 4, severity: 'error', message: 'bad', source: 'ts', code: '2322' }] },
      breakpoints: [{ path: '/w/proj/a.js', line: 7, enabled: true, condition: 'x > 1' }, { fn: 'main', enabled: false }],
    });
    expect(String(c.body.window)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(c.body.seq).toBe(1);
    expect(typeof c.body.changedAt).toBe('number');
    expect(stub.item.text).toBe('$(eye) CodeWorks');
  });

  it('numbers its reports, and the heartbeat keeps the time of the last real change', async () => {
    activate(context as never);
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    const first = reports()[0].body;
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    const beat = reports()[1].body;
    expect(beat.seq).toBe(2);
    expect(beat.changedAt).toBe(first.changedAt);
    stub.emitters.selection.fire({});
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(reports()[2].body.seq).toBe(3);
    expect(Number(reports()[2].body.changedAt)).toBeGreaterThan(Number(first.changedAt));
  });

  it('reports a whole-line selection as ending on its last line, and the visible lines to the last range', async () => {
    const ed = editor('/w/proj/a.js', 'function add(a, b) {\n  const sum = a + b;\n  return sum;', [0, 0, 2, 0]);
    ed.visibleRanges = [new vscode.Range(new vscode.Position(0, 0), new vscode.Position(4, 0)), new vscode.Range(new vscode.Position(20, 0), new vscode.Position(29, 3))];
    vscode.window.activeTextEditor = ed;
    activate(context as never);
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(reports()[0].body).toMatchObject({ file: { visible: { from: 1, to: 30 } }, selection: { from: { line: 1, col: 1 }, to: { line: 2, col: 21 } } });
  });

  it("ignores a folder's own settings for the address and sharing", async () => {
    stub.workspaceConfig = { url: 'http://127.0.0.1:9999', share: true };
    stub.config.share = false;
    activate(context as never);
    await vi.advanceTimersByTimeAsync(61_000);
    await flush();
    expect(calls).toHaveLength(0);
    stub.config.share = true;
    stub.emitters.selection.fire({});
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(reports()[0].url).toBe('http://127.0.0.1:7851/api/editor/report');
  });

  it('shows "not connected" with the reason when CodeWorks is down, and never throws', async () => {
    (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => { throw new TypeError('fetch failed'); });
    activate(context as never);
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(stub.item.text).toBe('$(eye) CodeWorks: not connected');
    expect(String(stub.item.tooltip)).toMatch(/not connected: CodeWorks is not running/);
  });

  it('refuses an address off this server with one warning, and sends nothing', async () => {
    stub.config.url = 'http://example.com:7600';
    activate(context as never);
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(calls).toHaveLength(0);
    expect(stub.warnings.filter((w) => w.includes('codeworks.url'))).toHaveLength(1);
    expect(stub.item.text).toBe('$(eye) CodeWorks: not connected');
  });

  it('sends a heartbeat every 60 seconds and a closed report on deactivate', async () => {
    activate(context as never);
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(reports()).toHaveLength(2);
    await deactivate();
    expect(reports()).toHaveLength(3);
    expect(reports()[2].body).toMatchObject({ closed: true });
  });

  it('reads a debugger stop only through stackTrace, scopes and variables', async () => {
    activate(context as never);
    const sent: string[] = [];
    const session: vscode.FakeDebugSession = {
      id: 's1', name: 'Run a.js', type: 'pwa-node',
      customRequest: async (command) => {
        sent.push(command);
        if (command === 'stackTrace') return { stackFrames: [{ id: 1, name: 'main', source: { path: '/w/proj/a.js' }, line: 3, column: 1 }] };
        if (command === 'scopes') return { scopes: [{ name: 'Local', variablesReference: 5, expensive: false }] };
        if (command === 'variables') return { variables: [{ name: 'n', value: '41', type: 'number' }] };
        return undefined;
      },
    };
    vscode.debug.activeDebugSession = session;
    expect(stub.trackerFactories.map((f) => f.type)).toEqual(['*']);
    const tracker = stub.trackerFactories[0].factory.createDebugAdapterTracker(session);
    // Everything an adapter may send, including requests other tools made: none of it may make the extension send more.
    for (const m of [{ type: 'event', event: 'output', body: { output: 'x' } }, { type: 'response', command: 'evaluate' }, { type: 'event', event: 'stopped', body: { reason: 'breakpoint', threadId: 1 } }]) tracker.onDidSendMessage!(m);
    await flush();
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(sent).toEqual(['stackTrace', 'scopes', 'variables']);
    expect(sent.every((c) => (READ_ONLY_REQUESTS as readonly string[]).includes(c))).toBe(true);
    const last = reports().at(-1)!;
    expect(last.body.debug).toEqual({ name: 'Run a.js', type: 'pwa-node', stopped: { reason: 'breakpoint', thread: 1, at: { path: '/w/proj/a.js', line: 3, col: 1 }, stack: [{ name: 'main', path: '/w/proj/a.js', line: 3 }], locals: [{ name: 'n', value: '41', type: 'number' }] } });
    tracker.onDidSendMessage!({ type: 'event', event: 'continued', body: { threadId: 1 } });
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(reports().at(-1)!.body.debug).toEqual({ name: 'Run a.js', type: 'pwa-node' });
    expect(sent).toHaveLength(3);
  });

  it('forgets a stop when the editor tells the program to move on, watching only', async () => {
    activate(context as never);
    const sent: string[] = [];
    const session: vscode.FakeDebugSession = {
      id: 's3', name: 'Run', type: 'node',
      customRequest: async (command) => { sent.push(command); return command === 'stackTrace' ? { stackFrames: [{ id: 1, name: 'f', source: { path: '/w/proj/a.js' }, line: 2, column: 1 }] } : {}; },
    };
    vscode.debug.activeDebugSession = session;
    const tracker = stub.trackerFactories[0].factory.createDebugAdapterTracker(session);
    for (const command of ['next', 'continue', 'stepIn', 'stepOut', 'stepBack', 'reverseContinue', 'goto', 'restartFrame', 'restart']) {
      tracker.onDidSendMessage!({ type: 'event', event: 'stopped', body: { reason: 'step', threadId: 1 } });
      await flush();
      await vi.advanceTimersByTimeAsync(500);
      await flush();
      expect(reports().at(-1)!.body.debug, command).toMatchObject({ stopped: { reason: 'step' } });
      // Other requests (the editor reading variables, say) leave the stop as it is.
      tracker.onWillReceiveMessage!({ type: 'request', command: 'variables', arguments: {} });
      tracker.onWillReceiveMessage!({ type: 'request', command, arguments: { threadId: 1 } });
      await vi.advanceTimersByTimeAsync(500);
      await flush();
      expect(reports().at(-1)!.body.debug, command).toEqual({ name: 'Run', type: 'node' });
    }
    // Only the read-only reads were ever sent.
    expect(sent.every((c) => (READ_ONLY_REQUESTS as readonly string[]).includes(c))).toBe(true);
  });

  it('reads nothing from the debugger while sharing is off', async () => {
    stub.config.share = false;
    activate(context as never);
    const session: vscode.FakeDebugSession = { id: 's2', name: 'x', type: 'node', customRequest: vi.fn(async () => ({})) };
    stub.trackerFactories[0].factory.createDebugAdapterTracker(session).onDidSendMessage!({ type: 'event', event: 'stopped', body: { reason: 'step', threadId: 1 } });
    await vi.advanceTimersByTimeAsync(61_000);
    await flush();
    expect(session.customRequest).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(stub.item.text).toBe('$(eye-closed) CodeWorks');
  });

  it('the status bar toggle asks first, then turns sharing off and tells CodeWorks to forget the window', async () => {
    activate(context as never);
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(stub.item.command).toBe('codeworks.toggleShare');
    stub.modalAnswer = undefined;
    await stub.commands.get('codeworks.toggleShare')!();
    expect(stub.config.share).toBe(true);
    stub.modalAnswer = 'Turn sharing off';
    await stub.commands.get('codeworks.toggleShare')!();
    await flush();
    expect(stub.config.share).toBe(false);
    expect(reports().at(-1)!.body).toMatchObject({ closed: true });
    expect(stub.item.tooltip).toMatch(/sharing is off/);
    const n = calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    await flush();
    expect(calls).toHaveLength(n);
  });

  it('Ask Claude about this: asks the question, posts the selection, shows the reply', async () => {
    vscode.window.activeTextEditor = editor('/w/proj/a.js', 'function f() {}', [0, 0, 0, 15]);
    activate(context as never);
    reply = { status: 200, body: { ok: true, message: 'Sent to Claude in proj-1. The answer shows in its Ask AI window.' } };
    stub.inputAnswer = 'Why is this empty?';
    await stub.commands.get('codeworks.askClaude')!();
    const ask = calls.find((c) => c.url.endsWith('/api/editor/ask'))!;
    expect(ask.headers.Authorization).toBe('Bearer test-key-123');
    expect(ask.body).toMatchObject({ v: 1, folders: ['/w/proj'], question: 'Why is this empty?', selection: { path: '/w/proj/a.js', from: { line: 1, col: 1 }, to: { line: 1, col: 16 }, text: 'function f() {}', cut: false } });
    expect(stub.infos.at(-1)).toMatch(/^Sent to Claude in proj-1/);
    // A fresh report went right before it, so CodeWorks knows the window.
    const i = calls.indexOf(ask);
    expect(calls[i - 1].url).toMatch(/\/api\/editor\/report$/);
    expect(calls[i - 1].body).toMatchObject({ window: ask.body.window, selection: { text: 'function f() {}' } });
  });

  it('Ask Claude about this with sharing off: the report before it says only which folders the window has', async () => {
    stub.config.share = false;
    vscode.window.activeTextEditor = editor('/w/proj/a.js', 'function f() {}', [0, 0, 0, 15]);
    activate(context as never);
    stub.inputAnswer = 'q';
    await stub.commands.get('codeworks.askClaude')!();
    expect(calls.map((c) => c.url.replace(/^.*\/api/, ''))).toEqual(['/editor/report', '/editor/ask']);
    expect(calls[0].body).toEqual({ v: 1, window: calls[1].body.window, seq: 1, changedAt: calls[0].body.changedAt, folders: ['/w/proj'], focused: true, shared: false, diagnostics: { errors: 0, warnings: 0, items: [] }, breakpoints: [] });
  });

  it('Ask Claude about this: shows CodeWorks\' refusal, and sends nothing when cancelled or from a secret file', async () => {
    vscode.window.activeTextEditor = editor('/w/proj/a.js', 'x', [0, 0, 0, 1]);
    activate(context as never);
    reply = { status: 409, body: { error: 'No Claude session is running for proj in CodeWorks. Start one, then ask again.' } };
    stub.inputAnswer = '';
    await stub.commands.get('codeworks.askClaude')!();
    expect(stub.warnings.at(-1)).toMatch(/^No Claude session is running/);
    const asks = () => calls.filter((c) => c.url.endsWith('/api/editor/ask')).length;
    expect(asks()).toBe(1);
    stub.inputAnswer = undefined;
    await stub.commands.get('codeworks.askClaude')!();
    expect(asks()).toBe(1);
    vscode.window.activeTextEditor = editor('/w/proj/.env', 'TOKEN=abc', [0, 0, 0, 9]);
    stub.inputAnswer = 'what';
    await stub.commands.get('codeworks.askClaude')!();
    expect(asks()).toBe(1);
    expect(stub.warnings.at(-1)).toMatch(/keys or passwords/);
    vscode.window.activeTextEditor = editor('/w/proj/a.js', '', [0, 0, 0, 0]);
    await stub.commands.get('codeworks.askClaude')!();
    expect(asks()).toBe(1);
  });

  it('never sends the text of a secret file in a report', async () => {
    vscode.window.activeTextEditor = editor('/w/proj/.env', 'TOKEN=abc', [0, 0, 0, 9]);
    activate(context as never);
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(reports()[0].body.selection).toMatchObject({ path: '/w/proj/.env', text: '', hidden: true });
    expect(JSON.stringify(reports()[0].body)).not.toContain('TOKEN=abc');
  });
});
