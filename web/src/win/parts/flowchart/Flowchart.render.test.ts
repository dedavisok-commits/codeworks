import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../../../lib/types';
import { useApp } from '../../../store/app';
import { useDiagramRequest } from '../../diagramRequests';
import * as api from './api';
import { loadWinState, saveWinState } from './persist';
import type { Diagram, EditOp } from './model/types';
import Flowchart from './Flowchart';

vi.mock('./api', async (orig) => ({
  ...(await orig<typeof api>()),
  listDiagrams: vi.fn(), readDiagram: vi.fn(), writeDiagram: vi.fn(), createDiagram: vi.fn(), renameDiagram: vi.fn(), deleteDiagram: vi.fn(), fetchTemplates: vi.fn(),
}));
// The canvas and the picture have their own tests; here they only show what they were handed.
vi.mock('./Canvas', async () => {
  const { createElement: h } = await import('react');
  return { default: (p: { diagram: Diagram; onEdit(op: EditOp): unknown }) => { if (throwInCanvas) throw new Error('boom'); return h('div', { 'data-testid': 'canvas' },
    p.diagram.nodes.map((n) => n.label).join(','),
    h('button', { onClick: () => p.onEdit({ op: 'setLabel', id: 'B', label: 'Edited' }) }, 'edit it')); } };
});
vi.mock('./MermaidPicture', async () => {
  const { createElement: h } = await import('react');
  return { default: (p: { text: string }) => h('pre', { 'data-testid': 'picture' }, p.text) };
});

const P = '/srv/www/test';
let throwInCanvas = false;
const session = { id: 'S1', tmux: 'cw-test-1', status: 'idle', cwd: P, project: 'test' } as unknown as SessionView;
const FLOW = 'flowchart TD\n    A[Start] --> B[Done]\n';
const SEQ = 'sequenceDiagram\n    A->>B: hi\n';
const ODD = 'flowchart TD\n    A@{ shape: cloud, label: "x" }\n';
const summaries = [{ name: 'login', path: 'docs/diagrams/login.mmd', kind: 'flowchart' as const, mtime: Date.now(), size: 10 }];
const file = (name: string, text: string) => ({ name, path: `docs/diagrams/${name}.mmd`, text, hash: 'h0', mtime: 1, layout: null });
const win = (winId = 'w1') => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Flowchart, { session, project: P, winId })));

beforeEach(() => {
  localStorage.clear();
  useApp.setState({ fileVersions: {}, sessions: [session] } as never);
  useDiagramRequest.setState({ req: null, handled: 0 });
  vi.mocked(api.listDiagrams).mockReset().mockResolvedValue(summaries);
  vi.mocked(api.readDiagram).mockReset().mockImplementation(async (_p, name) => file(name, name === 'seq' ? SEQ : name === 'odd' ? ODD : FLOW));
  vi.mocked(api.writeDiagram).mockReset().mockResolvedValue({ ok: true, hash: 'h1', mtime: 2 });
  vi.mocked(api.deleteDiagram).mockReset().mockResolvedValue({ keptAt: 'x' });
  vi.mocked(api.renameDiagram).mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => undefined) } });
  vi.stubGlobal('ResizeObserver', class { observe() { /* jsdom */ } unobserve() { /* jsdom */ } disconnect() { /* jsdom */ } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const openLogin = async () => { win(); fireEvent.click(await screen.findByText('login')); return screen.findByTestId('canvas'); };

describe.skipIf(process.env.NODE_ENV === 'production')('the Flowchart window', () => {
  it('lists the diagrams and opens one on the canvas, with the picture and a saved state', async () => {
    const canvas = await openLogin();
    expect(canvas.textContent).toContain('Start,Done');
    expect(screen.getByTestId('picture').textContent).toBe(FLOW);
    await waitFor(() => expect(screen.getByTestId('flowchart-status').textContent).toBe('Saved'));
    expect(loadWinState('w1')).toEqual({ project: P, open: 'login', pane: 'picture' });
  });
  it('reopens the diagram and pane it had, under its window id', async () => {
    saveWinState('w9', { project: P, open: 'login', pane: 'text' });
    win('w9');
    await screen.findByTestId('canvas');
    expect((screen.getByTestId('flowchart-text') as HTMLTextAreaElement).value).toBe(FLOW);
  });
  it('ignores state kept for another project', async () => {
    saveWinState('w8', { project: '/other', open: 'login', pane: 'text' });
    win('w8');
    await screen.findByText('login');
    expect(screen.queryByTestId('canvas')).toBeNull();
  });
  it('the text pane edits the file, and the toolbar and Ctrl+Z undo', async () => {
    await openLogin();
    fireEvent.click(screen.getByText('edit it'));
    await waitFor(() => expect(screen.getByTestId('picture').textContent).toContain('B[Edited]'));
    fireEvent.click(screen.getByTestId('flowchart-undo'));
    expect(screen.getByTestId('picture').textContent).toBe(FLOW);
    fireEvent.click(screen.getByTestId('flowchart-redo'));
    expect(screen.getByTestId('picture').textContent).toContain('B[Edited]');
    fireEvent.keyDown(screen.getByTestId('canvas'), { key: 'z', ctrlKey: true });
    expect(screen.getByTestId('picture').textContent).toBe(FLOW);
    fireEvent.keyDown(screen.getByTestId('canvas'), { key: 'y', ctrlKey: true });
    expect(screen.getByTestId('picture').textContent).toContain('B[Edited]');
  });
  it('a sequence diagram opens as text and picture, saying so, with no canvas', async () => {
    vi.mocked(api.listDiagrams).mockResolvedValue([{ ...summaries[0], name: 'seq', kind: 'sequence' }]);
    win();
    fireEvent.click(await screen.findByText('seq'));
    const note = await screen.findByTestId('flowchart-readonly');
    expect(note.textContent).toContain('Edited as text');
    expect(screen.queryByTestId('canvas')).toBeNull();
    expect(screen.getByTestId('picture').textContent).toBe(SEQ);
    expect((screen.getByTestId('flowchart-text') as HTMLTextAreaElement).value).toBe(SEQ);
  });
  it('a file the canvas does not understand opens read-only with the reason, and the text still edits', async () => {
    vi.mocked(api.listDiagrams).mockResolvedValue([{ ...summaries[0], name: 'odd' }]);
    win();
    fireEvent.click(await screen.findByText('odd'));
    const note = await screen.findByTestId('flowchart-readonly');
    expect(note.textContent).toContain("can't be edited by drag and drop");
    expect(note.textContent).toMatch(/Line 2/);
    expect(screen.queryByTestId('canvas')).toBeNull();
    fireEvent.change(screen.getByTestId('flowchart-text'), { target: { value: FLOW } });
    await screen.findByTestId('canvas');
  });
  it('a change on disk shows the banner with what changed, until Seen', async () => {
    await openLogin();
    await waitFor(() => expect(screen.getByTestId('flowchart-status').textContent).toBe('Saved'));
    vi.mocked(api.readDiagram).mockResolvedValue({ ...file('login', `${FLOW}    B --> C[More]\n`), hash: 'h2' });
    act(() => { useApp.setState({ fileVersions: { [`${P}:docs/diagrams/login.mmd`]: 1 } }); });
    const banner = await screen.findByTestId('flowchart-changed');
    expect(banner.textContent).toContain('2 added');
    fireEvent.click(screen.getByTestId('flowchart-seen'));
    expect(screen.queryByTestId('flowchart-changed')).toBeNull();
  });
  it('a line broken while typing leaves the canvas as it was; it gives way only if the line stays broken', async () => {
    saveWinState('w7', { project: P, open: 'login', pane: 'text' });
    win('w7');
    await screen.findByTestId('canvas');
    fireEvent.change(screen.getByTestId('flowchart-text'), { target: { value: `${FLOW}    half typed line[\n` } });
    expect(screen.getByTestId('canvas')).toBeTruthy();
    expect(screen.queryByTestId('flowchart-readonly')).toBeNull();
    fireEvent.change(screen.getByTestId('flowchart-text'), { target: { value: `${FLOW}    C[Whole]\n` } });
    expect(screen.getByTestId('canvas').textContent).toContain('Whole');
    fireEvent.change(screen.getByTestId('flowchart-text'), { target: { value: `${FLOW}    half typed line[\n` } });
    await screen.findByTestId('flowchart-readonly', {}, { timeout: 3000 });
    expect(screen.queryByTestId('canvas')).toBeNull();
  });
  it('a diagram that crashes the window costs that diagram, not the tab, and All diagrams still works', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    throwInCanvas = true;
    win();
    fireEvent.click(await screen.findByText('login'));
    const crash = await screen.findByTestId('flowchart-crashed');
    expect(crash.textContent).toContain('safe on disk');
    throwInCanvas = false;
    fireEvent.click(screen.getByText('All diagrams'));
    await screen.findByText('login');
  });
  it('the New diagram dialog closes before the new diagram opens (no dialog taken away while open)', async () => {
    vi.mocked(api.fetchTemplates).mockResolvedValue([{ id: 'blank', kind: 'flowchart', name: 'Blank flowchart', description: 'x', text: FLOW }]);
    vi.mocked(api.createDiagram).mockResolvedValue({ name: 'made', path: 'docs/diagrams/made.mmd', text: FLOW, hash: 'h' });
    win();
    await screen.findByText('login');
    fireEvent.click(screen.getByRole('button', { name: 'New diagram' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create', hidden: true }));
    await screen.findByTestId('canvas');
    await waitFor(() => expect(document.body.querySelector('[role="dialog"]')).toBeNull());
    expect(document.querySelector('[aria-hidden="true"] [data-testid="canvas"]')).toBeNull();
  });
  it('another window opens a diagram by its project-relative path', async () => {
    win();
    await screen.findByText('login');
    act(() => { useDiagramRequest.getState().open({ project: P, path: 'docs/diagrams/login.mmd' }); });
    await screen.findByTestId('canvas');
  });
  it('a request for another project leaves it alone', async () => {
    win();
    await screen.findByText('login');
    act(() => { useDiagramRequest.getState().open({ project: '/other', path: 'docs/diagrams/login.mmd' }); });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('canvas')).toBeNull();
  });
  it('All diagrams goes back to the list and reloads it', async () => {
    await openLogin();
    const before = vi.mocked(api.listDiagrams).mock.calls.length;
    fireEvent.click(screen.getByText('All diagrams'));
    await screen.findByText('login');
    expect(screen.queryByTestId('canvas')).toBeNull();
    await waitFor(() => expect(vi.mocked(api.listDiagrams).mock.calls.length).toBeGreaterThan(before));
  });
  it('Copy reference copies the project-relative path', async () => {
    await openLogin();
    fireEvent.click(screen.getByText('Copy reference'));
    await waitFor(() => expect(window.navigator.clipboard.writeText).toHaveBeenCalledWith('docs/diagrams/login.mmd'));
  });
});
