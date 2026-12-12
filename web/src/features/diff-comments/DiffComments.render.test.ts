import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import type { SessionView } from '../../lib/types';
import type { FeatureInfo, MonacoDiffEditor } from '../types';
import { pickEntries } from '../Slot';
import { feature } from './index';
import { load, save } from './store';

// Line comments on the diff, drawn: a click on a line number opens the comment box, Add keeps it, Review and send shows the
// server's message first, and Up next or the message box takes it; sent comments go. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/diff-comments/DiffComments.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const box = vi.hoisted(() => ({ ok: true, calls: [] as Array<{ id: string; text: string }> }));
vi.mock('../../win/parts/messageBox', () => ({
  insertIntoMessageBox: async (id: string, text: string) => { box.calls.push({ id, text }); return box.ok; },
}));
import DiffComments from './DiffComments';
import DiffCommentsBanner from './Banner';

const PROJECT = '/srv/p/demo';
const T = Date.now();
const session = { id: 'S1', tmux: 'cw-demo-1', cwd: PROJECT } as unknown as SessionView;
let calls: Array<{ url: string; method: string; body: unknown }> = [];
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const BUILT = { text: 'I left a comment on the diff in the Changes window.\n\n1. rename it\n   | Line: let b = 2;', chars: 70, max: 20000, tooLong: false, masked: false, noteSecret: false };

/** A diff editor stand-in whose mouse-down handlers a test can fire. */
function editor() {
  const downs: Record<'old' | 'new', Array<(e: unknown) => void>> = { old: [], new: [] };
  const decos: Record<'old' | 'new', unknown[]> = { old: [], new: [] };
  const side = (name: 'old' | 'new', lines: string[]) => ({
    getModel: () => ({ getLineCount: () => lines.length, getLineContent: (n: number) => lines[n - 1] }),
    createDecorationsCollection: () => ({ set: (d: unknown[]) => { decos[name] = d; }, clear: () => { decos[name] = []; } }),
    onMouseMove: () => ({ dispose: () => undefined }),
    onMouseLeave: () => ({ dispose: () => undefined }),
    onMouseDown: (h: (e: unknown) => void) => { downs[name].push(h); return { dispose: () => { downs[name] = downs[name].filter((x) => x !== h); } }; },
    revealLineInCenter: () => undefined,
  });
  const o = side('old', ['let a = 1;', 'let b = 1;']), m = side('new', ['let a = 1;', 'let b = 2;', 'x'.repeat(1500)]);
  const ed = { getOriginalEditor: () => o, getModifiedEditor: () => m } as unknown as MonacoDiffEditor;
  const click = (s: 'old' | 'new', line: number, type = 3) => act(() => { for (const h of downs[s]) h({ target: { type, position: { lineNumber: line, column: 1 } } }); });
  return { ed, click, decos };
}
const diff = { path: 'src/a.ts', staged: false, original: 'let a = 1;\nlet b = 1;', modified: 'let a = 1;\nlet b = 2;' };

beforeEach(() => {
  localStorage.clear();
  calls = []; box.ok = true; box.calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body });
    if (url === '/api/diff-comments/message') return json(BUILT);
    if (url.endsWith('/up-next')) return json({ job: { id: 'j7' } });
    return json({});
  }));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('slots', () => {
  it('are drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'diff-comments', title: 'Line comments on the diff', description: '', group: 'eng', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'changes.diff')).toHaveLength(1);
    expect(pickEntries([feature], [info(true)], 'changes.banner')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'changes.diff')).toHaveLength(0);
    expect(pickEntries([feature], [info(false)], 'changes.banner')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('line comments', () => {
  it('a click on a line number opens the box for that line; a click in the text does not; Add keeps it and marks the line', async () => {
    const e = editor();
    render(createElement(DiffComments, { cwd: PROJECT, session, diff, editor: e.ed }));
    e.click('new', 2, 6); // in the text
    expect(screen.queryByTestId('diff-comment-text')).toBeNull();
    e.click('new', 2);
    expect(screen.getByText('Comment on line 2 of the new version (right)')).toBeTruthy();
    expect(screen.getByText('let b = 2;')).toBeTruthy();
    fireEvent.click(screen.getByTestId('diff-comment-add'));
    expect(screen.getByRole('alert').textContent).toBe('Type the comment first.');
    fireEvent.change(screen.getByTestId('diff-comment-text'), { target: { value: '  rename it ' } });
    fireEvent.click(screen.getByTestId('diff-comment-add'));
    const saved = load(PROJECT);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ path: 'src/a.ts', side: 'new', line: 2, lineText: 'let b = 2;', note: 'rename it', view: 'u', ref: { kind: 'uncommitted', staged: false } });
    await waitFor(() => expect(e.decos.new).toHaveLength(1));
    expect(screen.getByTestId('diff-comments-toggle').textContent).toContain('Line comments (1)');
  });

  it('a very long line goes without its text; the old side and a typed line number work too', () => {
    const e = editor();
    render(createElement(DiffComments, { cwd: PROJECT, session, diff, editor: e.ed }));
    e.click('new', 3);
    expect(screen.getByText('(a very long line: sent without its text)')).toBeTruthy();
    fireEvent.change(screen.getByTestId('diff-comment-text'), { target: { value: 'too long' } });
    fireEvent.click(screen.getByTestId('diff-comment-add'));
    expect(load(PROJECT)[0]).toMatchObject({ line: 3, lineText: '', lineTooLong: true });
    fireEvent.change(screen.getByLabelText('Which side'), { target: { value: 'old' } });
    fireEvent.change(screen.getByLabelText('Line number to comment on'), { target: { value: '9' } });
    fireEvent.click(screen.getByTestId('diff-comment-byline'));
    expect(screen.getByRole('alert').textContent).toMatch(/There is no line 9 in the old version/);
    fireEvent.change(screen.getByLabelText('Line number to comment on'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('diff-comment-byline'));
    expect(screen.getByText('Comment on line 1 of the old version (left)')).toBeTruthy();
  });

  it('a comment on an older diff of the file is drawn as older and marks no line; looking writes nothing, even with two windows on different diffs', async () => {
    const e = editor(), e2 = editor();
    save(PROJECT, [{ id: 'c1', path: 'src/a.ts', side: 'new', line: 2, lineText: 'x', note: 'old one', view: 'u', diffHash: 'not-this-one', ref: { kind: 'uncommitted', staged: false, at: T }, at: T }]);
    const stored = localStorage.getItem(`cw-diff-comments:${PROJECT}`);
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    render(createElement(DiffComments, { cwd: PROJECT, session, diff, editor: e.ed }));
    render(createElement(DiffComments, { cwd: PROJECT, session, diff: { ...diff, modified: 'let a = 1;\nlet b = 3;' }, editor: e2.ed }));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(localStorage.getItem(`cw-diff-comments:${PROJECT}`)).toBe(stored);
    expect(e.decos.new).toHaveLength(0);
    fireEvent.click(screen.getAllByTestId('diff-comments-toggle')[0]);
    expect(screen.getAllByText('written on an older diff')).toHaveLength(1);
  });

  it('comments go only to a session in their project: Review and send is off with a reason, and the project is sent', async () => {
    save(PROJECT, [{ id: 'c1', path: 'a', side: 'old', line: 1, lineText: 'a', note: 'n', view: 'u', diffHash: 'h', ref: { kind: 'uncommitted', staged: false, at: T }, at: T }]);
    const { unmount } = render(createElement(DiffCommentsBanner, { cwd: PROJECT, session: { ...session, cwd: '/srv/p/other' } as SessionView }));
    expect((screen.getByTestId('diff-comments-review') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('diff-comments-other-project').textContent).toMatch(/doesn't work in/);
    unmount();
    render(createElement(DiffCommentsBanner, { cwd: PROJECT, session: { ...session, cwd: `${PROJECT}/sub` } as SessionView }));
    fireEvent.click(screen.getByTestId('diff-comments-review'));
    await waitFor(() => screen.getByTestId('diff-comments-preview'));
    expect(calls.find((c) => c.url === '/api/diff-comments/message')?.body).toMatchObject({ sessionId: 'S1', project: PROJECT });
  });

  it('the review box is modal: focus moves in, Esc closes it; a note that looks like a key gets a warning', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...BUILT, noteSecret: true })));
    save(PROJECT, [{ id: 'c1', path: 'a', side: 'old', line: 1, lineText: 'a', note: 'n', view: 'u', diffHash: 'h', ref: { kind: 'uncommitted', staged: false, at: T }, at: T }]);
    render(createElement(DiffCommentsBanner, { cwd: PROJECT, session }));
    fireEvent.click(screen.getByTestId('diff-comments-review'));
    const dlg = await waitFor(() => screen.getByTestId('diff-comments-dialog'));
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(dlg);
    expect(screen.getByTestId('diff-comments-note-secret').textContent).toMatch(/looks like it holds a key or password/);
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(screen.queryByTestId('diff-comments-dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('diff-comments-review'));
  });

  it('Review and send shows the message first; Add to Up next lines it up and takes the comments off', async () => {
    save(PROJECT, [{ id: 'c1', path: 'src/a.ts', side: 'new', line: 2, lineText: 'let b = 2;', note: 'rename it', view: 'u', diffHash: 'h', ref: { kind: 'uncommitted', staged: false, at: T }, at: T }]);
    render(createElement(DiffCommentsBanner, { cwd: PROJECT, session }));
    fireEvent.click(screen.getByTestId('diff-comments-review'));
    await waitFor(() => expect(screen.getByTestId('diff-comments-preview').textContent).toBe(BUILT.text));
    expect(calls.find((c) => c.url === '/api/diff-comments/message')?.body).toEqual({ sessionId: 'S1', project: PROJECT, notes: [{ path: 'src/a.ts', line: 2, side: 'new', note: 'rename it', lineText: 'let b = 2;', ref: { kind: 'uncommitted', staged: false, at: T } }] });
    expect(calls.some((c) => c.url.endsWith('/up-next'))).toBe(false); // nothing sent before the person picks
    fireEvent.click(screen.getByTestId('diff-comments-upnext'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Lined up in this session's Up next as j7\./));
    expect(calls.find((c) => c.url === '/api/sessions/S1/up-next')).toMatchObject({ method: 'POST', body: { text: BUILT.text } });
    expect(load(PROJECT)).toEqual([]);
  });

  it('Put in the message box puts it there unsent, or says there is no Conversation window and keeps the comments', async () => {
    save(PROJECT, [{ id: 'c1', path: 'a', side: 'old', line: 1, lineText: 'a', note: 'n', view: 'u', diffHash: 'h', ref: { kind: 'uncommitted', staged: false, at: T }, at: T }]);
    box.ok = false;
    render(createElement(DiffCommentsBanner, { cwd: PROJECT, session }));
    fireEvent.click(screen.getByTestId('diff-comments-review'));
    await waitFor(() => screen.getByTestId('diff-comments-box'));
    fireEvent.click(screen.getByTestId('diff-comments-box'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/No Conversation window shows this session/));
    expect(load(PROJECT)).toHaveLength(1);
    box.ok = true;
    fireEvent.click(screen.getByTestId('diff-comments-box'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/message box, not sent/));
    expect(box.calls.at(-1)).toEqual({ id: 'S1', text: BUILT.text });
    expect(load(PROJECT)).toEqual([]);
  });

  it('too long: says so and sends nothing; a session on another box gets no Send', async () => {
    save(PROJECT, [{ id: 'c1', path: 'a', side: 'old', line: 1, lineText: 'a', note: 'n', view: 'u', diffHash: 'h', ref: { kind: 'uncommitted', staged: false, at: T }, at: T }]);
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...BUILT, chars: 25000, tooLong: true })));
    const { unmount } = render(createElement(DiffCommentsBanner, { cwd: PROJECT, session }));
    fireEvent.click(screen.getByTestId('diff-comments-review'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/over the 20,000 one message can hold/));
    expect((screen.getByTestId('diff-comments-upnext') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('diff-comments-box') as HTMLButtonElement).disabled).toBe(true);
    unmount();
    render(createElement(DiffCommentsBanner, { cwd: PROJECT, session: { ...session, host: 'otherbox' } as SessionView }));
    expect(screen.queryByTestId('diff-comments-review')).toBeNull();
    expect(screen.getByText('Line comments work only for sessions on this server.')).toBeTruthy();
  });

  it('Clear asks, then deletes them all; nothing waiting draws nothing', () => {
    save(PROJECT, [{ id: 'c1', path: 'a', side: 'old', line: 1, lineText: 'a', note: 'n', view: 'u', diffHash: 'h', ref: { kind: 'uncommitted', staged: false, at: T }, at: T }]);
    const { container } = render(createElement(DiffCommentsBanner, { cwd: PROJECT, session }));
    fireEvent.click(screen.getByLabelText('Delete all line comments'));
    expect(window.confirm).toHaveBeenCalled();
    expect(load(PROJECT)).toEqual([]);
    expect(container.textContent).toBe('');
  });
});
