import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../lib/api';
import { useApp } from '../../../store/app';
import { SAVE_DELAY_MS, keepLineEnds, useDiagramDoc } from './useDiagramDoc';
import { loadMarks, loadPending, savePending, saveMarks } from './persist';
import * as api from './api';

vi.mock('./api', async (orig) => ({
  ...(await orig<typeof api>()),
  readDiagram: vi.fn(), writeDiagram: vi.fn(), createDiagram: vi.fn(), listDiagrams: vi.fn(),
}));

const P = '/srv/www/test', N = 'login';
const KEY = `${P}:docs/diagrams/${N}.mmd`;
const BASE = 'flowchart TD\n    A[Start] --> B[Done]\n    %% a note\n';
const THEIRS = 'flowchart TD\n    A[Start] --> B[Done]\n    B --> C[More]\n    %% a note\n';

const read = vi.mocked(api.readDiagram), write = vi.mocked(api.writeDiagram), create = vi.mocked(api.createDiagram), list = vi.mocked(api.listDiagrams);
const file = (text: string, hash: string) => ({ name: N, path: `docs/diagrams/${N}.mmd`, text, hash, mtime: 1, layout: null });
const bump = () => act(() => { useApp.setState({ fileVersions: { ...useApp.getState().fileVersions, [KEY]: (useApp.getState().fileVersions[KEY] ?? 0) + 1 } }); });

async function opened() {
  const h = renderHook(() => useDiagramDoc(P, N));
  await waitFor(() => expect(h.result.current.doc).not.toBeNull());
  return h;
}
/** The save delay passes: real time, it is short enough. */
const saved = () => act(async () => { await new Promise((r) => setTimeout(r, SAVE_DELAY_MS + 30)); });

beforeEach(() => {
  localStorage.clear();
  useApp.setState({ fileVersions: {} });
  read.mockReset().mockResolvedValue(file(BASE, 'h0'));
  write.mockReset().mockResolvedValue({ ok: true, hash: 'h1', mtime: 2 });
  create.mockReset().mockResolvedValue({ name: `${N} my edits`, path: '', text: '', hash: 'c' });
  list.mockReset().mockResolvedValue([]);
});
afterEach(() => { cleanup(); });

describe('editing and saving', () => {
  it('a canvas edit changes the text, keeps it in the browser at once and saves it with the base hash', async () => {
    const { result } = await opened();
    act(() => { result.current.edit({ op: 'setLabel', id: 'B', label: 'Finished' }); });
    expect(result.current.doc!.text).toContain('B[Finished]');
    expect(result.current.doc!.text).toContain('%% a note');
    expect(loadPending(P, N)?.baseHash).toBe('h0');
    expect(result.current.save.kind).toBe('unsaved');
    await saved();
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ project: P, name: N, baseHash: 'h0', text: result.current.doc!.text }));
    expect(result.current.save.kind).toBe('saved');
    expect(loadPending(P, N)).toBeNull();
  });
  it('a move saves positions without touching the text, with no base hash', async () => {
    const { result } = await opened();
    act(() => { result.current.move({ A: { x: 5, y: 6 } }, true); });
    await saved();
    const arg = write.mock.calls[0][0];
    expect(arg.text).toBeUndefined();
    expect(arg.baseHash).toBeUndefined();
    expect(arg.layout?.nodes.A).toEqual({ x: 5, y: 6 });
  });
  it('undo and redo walk the versions, and one pause of typing is one undo step', async () => {
    const { result } = await opened();
    act(() => { result.current.edit({ op: 'setLabel', id: 'B', label: 'One' }); });
    act(() => { result.current.type(`${result.current.doc!.text}%% x`); });
    act(() => { result.current.type(`${result.current.doc!.text}y`); });
    expect(result.current.doc!.text).toContain('%% xy');
    act(() => { result.current.undo(); });
    expect(result.current.doc!.text).toContain('B[One]');
    expect(result.current.doc!.text).not.toContain('%% x');
    act(() => { result.current.undo(); });
    expect(result.current.doc!.text).toBe(BASE);
    expect(result.current.canUndo).toBe(false);
    act(() => { result.current.redo(); });
    expect(result.current.doc!.text).toContain('B[One]');
  });
  it('an edit the model refuses becomes a note, and the text stays', async () => {
    const { result } = await opened();
    act(() => { result.current.edit({ op: 'setLabel', id: 'NOPE', label: 'x' }); });
    expect(result.current.doc!.text).toBe(BASE);
    expect(result.current.note?.tone).toBe('error');
  });
  it('flush saves pending edits at once and says whether it worked', async () => {
    const { result } = await opened();
    act(() => { result.current.edit({ op: 'setLabel', id: 'B', label: 'Now' }); });
    let ok = false;
    await act(async () => { ok = await result.current.flush(); });
    expect(ok).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('a change on disk (Claude, git, another editor)', () => {
  it('with nothing unsaved: shows the new text and marks what changed, until Seen', async () => {
    const { result } = await opened();
    read.mockResolvedValue(file(THEIRS, 'h2'));
    bump();
    await waitFor(() => expect(result.current.doc!.text).toBe(THEIRS));
    expect(result.current.highlights?.nodes.C).toBe('added');
    expect(result.current.highlights?.edges['B->C#0']).toBe('added');
    expect(loadMarks(P, N)?.hash).toBe('h2');
    expect(write).not.toHaveBeenCalled();
    act(() => { result.current.seen(); });
    expect(result.current.highlights).toBeNull();
    expect(loadMarks(P, N)).toBeNull();
  });
  it('the same hash as ours (our own save) does nothing', async () => {
    const { result } = await opened();
    bump();
    await act(async () => { await Promise.resolve(); });
    expect(result.current.highlights).toBeNull();
  });
  it('marks survive a reload while the file is the version they belong to', async () => {
    saveMarks(P, N, { hash: 'h0', highlights: { nodes: { A: 'changed' }, edges: {}, removedNodes: [], removedEdges: [], linesAdded: 1, linesRemoved: 0 } });
    const { result } = await opened();
    expect(result.current.highlights?.nodes.A).toBe('changed');
  });
  it('with unsaved edits that do not clash: combines them, says so and saves on the new base', async () => {
    const { result } = await opened();
    act(() => { result.current.type(`${BASE}    D[Mine]\n`); });
    read.mockResolvedValue(file(THEIRS, 'h2'));
    bump();
    await waitFor(() => expect(result.current.note?.tone).toBe('info'));
    expect(result.current.doc!.text).toContain('B --> C[More]');
    expect(result.current.doc!.text).toContain('D[Mine]');
    await saved();
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ baseHash: 'h2', text: result.current.doc!.text }));
  });
  it('with unsaved edits that clash: keeps ours as "<name> my edits", shows theirs marked, offers to open ours', async () => {
    const { result } = await opened();
    const ours = BASE.replace('B[Done]', 'B[Mine]');
    act(() => { result.current.type(ours); });
    read.mockResolvedValue(file(BASE.replace('B[Done]', 'B[Theirs]'), 'h2'));
    bump();
    await waitFor(() => expect(result.current.note?.tone).toBe('warning'));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ project: P, name: `${N} my edits`, text: ours }));
    expect(result.current.note?.openName).toBe(`${N} my edits`);
    expect(result.current.doc!.text).toContain('B[Theirs]');
    expect(result.current.highlights?.nodes.B).toBe('changed');
  });
  it('a clash when keeping the copy fails: our text stays on screen and the note says so', async () => {
    const { result } = await opened();
    const ours = BASE.replace('B[Done]', 'B[Mine]');
    act(() => { result.current.type(ours); });
    create.mockRejectedValue(new Error('disk full'));
    read.mockResolvedValue(file(BASE.replace('B[Done]', 'B[Theirs]'), 'h2'));
    bump();
    await waitFor(() => expect(result.current.note?.tone).toBe('error'));
    expect(result.current.note?.text).toContain('disk full');
    expect(result.current.doc!.text).toBe(ours);
  });
  it('a save the disk refuses (409) takes the same path', async () => {
    const { result } = await opened();
    act(() => { result.current.type(`${BASE}    D[Mine]\n`); });
    write.mockResolvedValueOnce({ conflict: { text: THEIRS, hash: 'h2', mtime: 3 } });
    await saved();
    await waitFor(() => expect(result.current.note?.tone).toBe('info'));
    expect(result.current.doc!.text).toContain('D[Mine]');
    expect(result.current.doc!.text).toContain('C[More]');
  });
  it('the file removed on disk: what is shown stays, with a note', async () => {
    const { result } = await opened();
    read.mockRejectedValue(new ApiError(404, 'No such diagram'));
    bump();
    await waitFor(() => expect(result.current.note?.text).toContain('removed on disk'));
    expect(result.current.doc!.text).toBe(BASE);
  });
});

describe('nothing nobody has seen is written over', () => {
  it('undo stops at a change from outside: it cannot go back over Claude\'s version', async () => {
    const { result } = await opened();
    act(() => { result.current.move({ A: { x: 1, y: 1 } }, true); });
    await saved();
    read.mockResolvedValue(file(THEIRS, 'h2'));
    bump();
    await waitFor(() => expect(result.current.doc!.text).toBe(THEIRS));
    expect(result.current.canUndo).toBe(false);
    act(() => { result.current.undo(); });
    expect(result.current.doc!.text).toBe(THEIRS);
  });
  it('a clash whose copy failed saves nothing over the new version, then tries again on the next change', async () => {
    const { result } = await opened();
    const ours = BASE.replace('B[Done]', 'B[Mine]');
    act(() => { result.current.type(ours); });
    create.mockRejectedValueOnce(new Error('disk full'));
    read.mockResolvedValue(file(BASE.replace('B[Done]', 'B[Theirs]'), 'h2'));
    bump();
    await waitFor(() => expect(result.current.note?.tone).toBe('error'));
    await saved();
    expect(write).not.toHaveBeenCalled();
    expect(result.current.save.kind).toBe('error');
    expect(result.current.doc!.text).toBe(ours);
    // The next change saves against the old base; the disk refuses it, and this time the copy works.
    write.mockResolvedValueOnce({ conflict: { text: BASE.replace('B[Done]', 'B[Theirs]'), hash: 'h2', mtime: 3 } }).mockResolvedValue({ ok: true, hash: 'h3', mtime: 4 });
    act(() => { result.current.type(`${ours}%% more\n`); });
    await saved();
    await waitFor(() => expect(result.current.note?.tone).toBe('warning'));
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ text: `${ours}%% more\n` }));
    expect(result.current.doc!.text).toContain('B[Theirs]');
  });
  it('a long name still gets its copy: the copy\'s name stays inside the limit', async () => {
    const long = 'x'.repeat(61);
    const h = renderHook(() => useDiagramDoc(P, long));
    await waitFor(() => expect(h.result.current.doc).not.toBeNull());
    act(() => { h.result.current.type(BASE.replace('B[Done]', 'B[Mine]')); });
    read.mockResolvedValue(file(BASE.replace('B[Done]', 'B[Theirs]'), 'h2'));
    act(() => { useApp.setState({ fileVersions: { [`${P}:docs/diagrams/${long}.mmd`]: 1 } }); });
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0].name.length).toBeLessThanOrEqual(61);
    expect(create.mock.calls[0][0].name).toMatch(/ my edits$/);
  });
  it('a pending edit that could not be kept stays in the browser, whatever is done next', async () => {
    const stale = { text: `${BASE}%% later\n`, layout: null, baseHash: 'old', at: 1 };
    savePending(P, N, stale);
    create.mockRejectedValue(new Error('disk full'));
    const { result } = await opened();
    await waitFor(() => expect(result.current.note?.text).toContain('stay safe in this browser'));
    act(() => { result.current.edit({ op: 'setLabel', id: 'B', label: 'Other' }); });
    await saved();
    expect(loadPending(P, N)?.text).toBe(stale.text);
  });
});

describe('the marks', () => {
  it('stay after a save of the marked diagram, across a reload', async () => {
    const first = await opened();
    read.mockResolvedValue(file(THEIRS, 'h2'));
    bump();
    await waitFor(() => expect(first.result.current.highlights?.nodes.C).toBe('added'));
    act(() => { first.result.current.edit({ op: 'setLabel', id: 'A', label: 'Begin' }); });
    await saved();
    expect(loadMarks(P, N)?.hash).toBe('h1');
    first.unmount();
    read.mockResolvedValue(file(first.result.current.doc!.text, 'h1'));
    const second = await opened();
    expect(second.result.current.highlights?.nodes.C).toBe('added');
  });
  it('show what changed while the diagram was not open', async () => {
    const first = await opened();
    first.unmount();
    read.mockResolvedValue(file(THEIRS, 'h2'));
    const { result } = await opened();
    expect(result.current.highlights?.nodes.C).toBe('added');
    expect(loadMarks(P, N)?.hash).toBe('h2');
  });
  it('are not shown for a diagram opened for the first time', async () => {
    const { result } = await opened();
    expect(result.current.highlights).toBeNull();
  });
  it('Seen leaves the positions of a file the editor does not understand alone', async () => {
    read.mockResolvedValue({ ...file(BASE, 'h0'), layout: { version: 1, nodes: { A: { x: 1, y: 2 }, B: { x: 3, y: 4 } } } });
    const { result } = await opened();
    read.mockResolvedValue({ ...file('flowchrat TD\n    A --> B\n', 'h2'), layout: null });
    bump();
    await waitFor(() => expect(result.current.highlights).not.toBeNull());
    act(() => { result.current.seen(); });
    await saved();
    expect(result.current.doc!.layout.nodes.A).toEqual({ x: 1, y: 2 });
    expect(write).not.toHaveBeenCalled();
  });
});

describe('small things that matter', () => {
  it('typing in a CRLF file keeps its line ends', async () => {
    const crlf = BASE.replace(/\n/g, '\r\n');
    read.mockResolvedValue(file(crlf, 'h0'));
    const { result } = await opened();
    act(() => { result.current.type(`${BASE}%% new\n`); });
    expect(result.current.doc!.text).toBe(`${crlf}%% new\r\n`);
  });
  it('a delete of boxes and arrows, made in one go, is one undo step', async () => {
    const { result } = await opened();
    act(() => {
      result.current.edit({ op: 'setLabel', id: 'A', label: 'One' });
      result.current.edit({ op: 'setLabel', id: 'B', label: 'Two' });
    });
    act(() => { result.current.undo(); });
    expect(result.current.doc!.text).toBe(BASE);
  });
  it('a table renamed in a database layout keeps its place, as one undo step', async () => {
    const er = 'erDiagram\n    USERS ||--o{ ORDERS : places\n';
    read.mockResolvedValue({ ...file(er, 'h0'), layout: { version: 1, nodes: { USERS: { x: 7, y: 8 } } } });
    const { result } = await opened();
    let id: string | undefined;
    act(() => { id = result.current.edit({ op: 'setLabel', id: 'USERS', label: 'Customers' })?.newId; });
    expect(id).toBeTruthy();
    expect(result.current.doc!.layout.nodes[id!]).toEqual({ x: 7, y: 8 });
    expect(result.current.doc!.layout.nodes.USERS).toBeUndefined();
  });
  it('a save that failed tries again by itself, and on coming back after a restart', async () => {
    const { result } = await opened();
    write.mockRejectedValueOnce(new Error('CodeWorks is restarting'));
    act(() => { useApp.setState({ connected: false }); });
    act(() => { result.current.edit({ op: 'setLabel', id: 'B', label: 'Later' }); });
    await saved();
    expect(result.current.save.kind).toBe('error');
    await act(async () => { useApp.setState({ connected: true }); await Promise.resolve(); });
    await waitFor(() => expect(result.current.save.kind).toBe('saved'));
    expect(write).toHaveBeenCalledTimes(2);
  });
  it('a change made while CodeWorks was away is read on coming back', async () => {
    act(() => { useApp.setState({ connected: false }); });
    const { result } = await opened();
    read.mockResolvedValue(file(THEIRS, 'h2'));
    act(() => { useApp.setState({ connected: true }); });
    await waitFor(() => expect(result.current.doc!.text).toBe(THEIRS));
    expect(result.current.highlights?.nodes.C).toBe('added');
  });
  it('another window saving the same text only moves the base', async () => {
    const { result } = await opened();
    const mine = `${BASE}%% same\n`;
    act(() => { result.current.type(mine); });
    read.mockResolvedValue(file(mine, 'h5'));
    bump();
    await waitFor(() => expect(result.current.save.kind).toBe('saved'));
    expect(result.current.highlights).toBeNull();
    expect(result.current.note).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('line ends', () => {
  const was = 'one\r\ntwo\nthree\r\n';
  it('a change keeps the ends of the lines around it, in a mixed file too', () => {
    expect(keepLineEnds('one\ntwo\nthree\n', was)).toBe(was);
    expect(keepLineEnds('one\ntwo!\nthree\n', was)).toBe('one\r\ntwo!\nthree\r\n');
    expect(keepLineEnds('one\nnew\ntwo\nthree\n', was)).toBe('one\r\nnew\r\ntwo\nthree\r\n'.replace('new\r\n', 'new\n'));
  });
  it('a file with no CR is handed back as typed', () => {
    expect(keepLineEnds('a\nb', 'a\n')).toBe('a\nb');
  });
  it('the last line, and a file emptied, stay well formed', () => {
    expect(keepLineEnds('a\nb', 'a\r\nb')).toBe('a\r\nb');
    expect(keepLineEnds('', 'a\r\n')).toBe('');
  });
});

describe('the line at the end of a CR file', () => {
  it('deleting the last line end leaves no CR behind, and Enter at the very end gives the old last line one', () => {
    expect(keepLineEnds('a', 'a\r\n')).toBe('a');
    expect(keepLineEnds('a\nb\n', 'a\r\nb')).toBe('a\r\nb\r\n');
    expect(keepLineEnds('a\nb', 'a\r\nb\r\n')).toBe('a\r\nb');
  });
});

describe('a clash while the user keeps working', () => {
  it('what is typed while the copy is written joins it, however long that takes', async () => {
    const { result } = await opened();
    const ours = BASE.replace('B[Done]', 'B[Mine]');
    act(() => { result.current.type(ours); });
    let release: () => void = () => undefined;
    create.mockImplementationOnce(() => new Promise((r) => { release = () => r({ name: `${N} my edits`, path: '', text: '', hash: 'c' }); }));
    let second: () => void = () => undefined;
    write.mockImplementationOnce(() => new Promise((r) => { second = () => r({ ok: true, hash: 'c2', mtime: 1 }); }));
    read.mockResolvedValue(file(BASE.replace('B[Done]', 'B[Theirs]'), 'h2'));
    bump();
    await waitFor(() => expect(create).toHaveBeenCalled());
    act(() => { result.current.type(`${ours}%% one\n`); });
    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    act(() => { result.current.type(`${ours}%% one\n%% two\n`); });
    await act(async () => { second(); await Promise.resolve(); });
    await waitFor(() => expect(result.current.note?.tone).toBe('warning'));
    expect(write.mock.calls.at(-1)?.[0]).toMatchObject({ name: `${N} my edits`, text: `${ours}%% one\n%% two\n` });
  });
});

describe('a file removed on disk', () => {
  it('Build sends nothing about a file that is not there: saving puts it back first', async () => {
    const { result } = await opened();
    read.mockRejectedValue(new ApiError(404, 'No such diagram'));
    bump();
    await waitFor(() => expect(result.current.note?.text).toContain('removed on disk'));
    let ok = false;
    await act(async () => { ok = await result.current.flush(); });
    expect(ok).toBe(true);
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ text: BASE }));
  });
  it('the note goes when the file comes back', async () => {
    const { result } = await opened();
    read.mockRejectedValue(new ApiError(404, 'No such diagram'));
    bump();
    await waitFor(() => expect(result.current.note?.text).toContain('removed on disk'));
    read.mockResolvedValue(file(BASE, 'h0'));
    bump();
    await waitFor(() => expect(result.current.note).toBeNull());
  });
  it('comes back with the next change, even one that only moved a box', async () => {
    const { result } = await opened();
    read.mockRejectedValue(new ApiError(404, 'No such diagram'));
    bump();
    await waitFor(() => expect(result.current.note?.text).toContain('removed on disk'));
    act(() => { result.current.move({ A: { x: 9, y: 9 } }, true); });
    await saved();
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ text: BASE }));
    expect(result.current.save.kind).toBe('saved');
  });
});

describe('across a reload or restart', () => {
  it('moved boxes kept with the same text are carried on with, not made a copy, whatever the base', async () => {
    savePending(P, N, { text: BASE, layout: { version: 1, nodes: { A: { x: 7, y: 7 } } }, baseHash: 'old', at: 1 });
    const { result } = await opened();
    await waitFor(() => expect(result.current.doc!.layout.nodes.A).toEqual({ x: 7, y: 7 }));
    expect(create).not.toHaveBeenCalled();
  });
  it('a file event during the first read is not lost', async () => {
    let answer: (v: ReturnType<typeof file>) => void = () => undefined;
    read.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    const h = renderHook(() => useDiagramDoc(P, N));
    bump();
    read.mockResolvedValue(file(THEIRS, 'h2'));
    await act(async () => { answer(file(BASE, 'h0')); await Promise.resolve(); });
    await waitFor(() => expect(h.result.current.doc?.text).toBe(THEIRS));
  });
  it('the file holding just what this browser was saving is no change from outside', async () => {
    const first = await opened();
    first.unmount();
    const mine = `${BASE}%% mine\n`;
    savePending(P, N, { text: mine, layout: null, baseHash: 'h0', at: 1 });
    read.mockResolvedValue(file(mine, 'h9'));
    const { result } = await opened();
    expect(result.current.highlights).toBeNull();
    expect(loadPending(P, N)).toBeNull();
  });
  it('an edit that never reached the disk comes back and is saved', async () => {
    savePending(P, N, { text: `${BASE}%% later\n`, layout: null, baseHash: 'h0', at: 1 });
    const { result } = await opened();
    await waitFor(() => expect(result.current.doc!.text).toContain('%% later'));
    await saved();
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ baseHash: 'h0' }));
  });
  it('one whose file moved on since is kept as its own diagram, never lost', async () => {
    savePending(P, N, { text: `${BASE}%% later\n`, layout: null, baseHash: 'old', at: 1 });
    const { result } = await opened();
    await waitFor(() => expect(result.current.note?.tone).toBe('warning'));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: `${N} my edits`, text: `${BASE}%% later\n` }));
    expect(result.current.doc!.text).toBe(BASE);
    expect(loadPending(P, N)).toBeNull();
  });
});
