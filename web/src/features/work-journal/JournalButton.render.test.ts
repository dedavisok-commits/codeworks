import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import JournalButton, { dayMs, packetUrl } from './JournalButton';
import SettingsCard from './SettingsCard';
import { stateOf, useJournalStates } from './states';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import { scan } from '../../test/a11y/scan';

// The Work journal dialog on Home's project rows, its button's state and its Settings card. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/work-journal/JournalButton.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const SUMMARY = {
  project: '/srv/p/demo', name: 'demo', entries: 3, sessions: 1, first: Date.UTC(2026, 10, 1), last: Date.UTC(2026, 10, 1, 1),
  counts: { prompt: 1, step: 2 }, kinds: ['prompt', 'step', 'note'], labels: { prompt: 'Your prompts', step: "Claude's steps", note: 'Notes' },
  head: 'ab'.repeat(32), state: 'recording', started: Date.UTC(2026, 10, 1), noticed: true, stepsPerMonth: 20000, keepDays: 180,
};
const project = { name: 'demo', path: '/srv/p/demo', root: '/srv/p' };
let calls: Array<{ url: string; method: string; body?: string }> = [];
let summary: Record<string, unknown> = SUMMARY;
let checkTrimmed = false;
let projects: unknown = { recordNew: false, projects: { '/srv/p/demo': { state: 'recording', noticed: true } } };

const json = (v: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) => new Response(JSON.stringify(v), { status: 200, headers });
beforeEach(() => {
  calls = [];
  checkTrimmed = false;
  summary = SUMMARY;
  projects = { recordNew: false, projects: { '/srv/p/demo': { state: 'recording', noticed: true } } };
  useJournalStates.setState({ answer: null, at: 0, asking: null });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url === '/api/work-journal/projects') return json(projects);
    if (url.startsWith('/api/work-journal/packet') && url.includes('preview=1')) return json({ text: '# Work journal: demo', shown: 3, total: 3 });
    if (url.startsWith('/api/work-journal/check')) return json({ ok: true, checked: 3, head: SUMMARY.head, ...(checkTrimmed ? { trimmed: true } : {}) });
    if (url.startsWith('/api/work-journal/recording')) { summary = { ...summary, state: 'paused' }; return json(summary); }
    if (url.startsWith('/api/work-journal/noticed')) { summary = { ...summary, noticed: true }; return json(summary); }
    return json(summary);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));
const show = () => wrap(createElement(JournalButton, { project }));

describe('helpers', () => {
  it('turns date boxes into the start and end of the day', () => {
    expect(dayMs('')).toBeUndefined();
    expect(dayMs('2026-11-01')).toBe(new Date(2026, 10, 1).getTime());
    expect(dayMs('2026-11-01', true)).toBe(new Date(2026, 10, 1, 23, 59, 59, 999).getTime());
  });
  it('builds the packet address from the choices', () => {
    expect(packetUrl('/a b', ['prompt', 'step'], '', '', '&format=md')).toBe('/api/work-journal/packet?project=%2Fa%20b&kinds=prompt%2Cstep&format=md');
  });
  it("a project's state: its row, else recording only with Record new projects on", () => {
    expect(stateOf(null, '/x')).toBeNull();
    expect(stateOf({ recordNew: false, projects: {} }, '/x')).toEqual({ state: 'off', noticed: true });
    expect(stateOf({ recordNew: true, projects: {} }, '/x')).toEqual({ state: 'recording', noticed: true });
    expect(stateOf({ recordNew: true, projects: { '/x': { state: 'paused', noticed: true } } }, '/x')?.state).toBe('paused');
  });
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'work-journal', title: 'Work journal', description: '', group: 'edu', edition: 'both', on, switchable: false });
    expect(pickEntries([feature], [info(true)], 'home.projectRow')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'home.projectRow')).toHaveLength(0);
    expect(pickEntries([feature], [info(true)], 'settings.card')).toHaveLength(1);
  });
});

describe.skipIf(!reactDevBuild)('JournalButton', () => {
  it('says on Home whether the project records, and marks a journal that just started', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('wj-open').textContent).toBe('Work journal: recording'));
    cleanup();
    useJournalStates.setState({ answer: null, at: 0, asking: null });
    projects = { recordNew: false, projects: {} };
    show();
    await waitFor(() => expect(screen.getByTestId('wj-open').textContent).toBe('Work journal: off'));
    cleanup();
    useJournalStates.setState({ answer: null, at: 0, asking: null });
    projects = { recordNew: true, projects: { '/srv/p/demo': { state: 'recording', noticed: false } } };
    show();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Work journal of demo: recording, just started' }).textContent).toBe('Work journal: recording (new)'));
  });

  it('opens the dialog with what the journal holds and a preview', async () => {
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => expect(screen.getByTestId('wj-facts').textContent).toMatch(/^3 lines in 1 session, from /));
    expect((screen.getByTestId('wj-kind-prompt') as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(screen.getByTestId('wj-preview').textContent).toBe('# Work journal: demo'));
    expect(screen.getByText(/all 3 lines/)).toBeTruthy();
    expect(screen.getByTestId('wj-head').textContent).toContain(SUMMARY.head);
    expect(screen.queryByTestId('wj-notice')).toBeNull();
  });

  it('shows the one-time notice when "Record new projects" started the journal, until Got it', async () => {
    summary = { ...SUMMARY, noticed: false };
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => screen.getByTestId('wj-notice'));
    fireEvent.click(screen.getByTestId('wj-notice-ok'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/work-journal/noticed' && c.method === 'PUT')).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('wj-notice')).toBeNull());
  });

  it('leaves an unticked kind out of the preview and the download', async () => {
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => screen.getByTestId('wj-kind-step'));
    fireEvent.click(screen.getByTestId('wj-kind-step'));
    await waitFor(() => expect(calls.some((c) => c.url.includes('preview=1') && c.url.includes('kinds=prompt%2Cnote'))).toBe(true));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
    fetchReturnsFile();
    await act(async () => { fireEvent.click(screen.getByTestId('wj-download-html')); });
    await waitFor(() => expect(calls.some((c) => c.url.includes('format=html') && c.url.includes('kinds=prompt%2Cnote') && !c.url.includes('preview'))).toBe(true));
  });

  it('with every kind unticked, asks for no preview and says nothing is ticked (never the whole packet)', async () => {
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => expect(screen.getByTestId('wj-preview').textContent).toBe('# Work journal: demo'));
    const before = calls.filter((c) => c.url.includes('preview=1')).length;
    for (const k of ['prompt', 'step', 'note']) fireEvent.click(screen.getByTestId(`wj-kind-${k}`));
    await new Promise((r) => setTimeout(r, 600));
    expect(calls.filter((c) => c.url.includes('preview=1'))).toHaveLength(before);
    expect(screen.getByTestId('wj-preview').textContent).toMatch(/Nothing is ticked/);
    expect(screen.queryByText(/all 3 lines/)).toBeNull();
  });

  it('asks for one preview after a burst of changes', async () => {
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => expect(calls.filter((c) => c.url.includes('preview=1'))).toHaveLength(1));
    fireEvent.click(screen.getByTestId('wj-kind-step'));
    fireEvent.click(screen.getByTestId('wj-kind-note'));
    fireEvent.click(screen.getByTestId('wj-kind-step'));
    await waitFor(() => expect(calls.filter((c) => c.url.includes('preview=1'))).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 500));
    expect(calls.filter((c) => c.url.includes('preview=1'))).toHaveLength(2);
  });

  it('checks the fingerprints and pauses the journal', async () => {
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => screen.getByTestId('wj-check'));
    fireEvent.click(screen.getByTestId('wj-check'));
    await waitFor(() => expect(screen.getByTestId('wj-check-result').textContent).toMatch(/All 3 lines match/));
    fireEvent.click(screen.getByTestId('wj-recording'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/work-journal/recording' && c.method === 'PUT' && c.body === JSON.stringify({ project: '/srv/p/demo', on: false }))).toBe(true));
    await waitFor(() => expect(screen.getByText('Paused: nothing is kept for this project')).toBeTruthy());
  });

  it('a check that starts after lines that are gone says so, without blaming the keeping rule alone', async () => {
    checkTrimmed = true;
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => screen.getByTestId('wj-check'));
    fireEvent.click(screen.getByTestId('wj-check'));
    await waitFor(() => expect(screen.getByTestId('wj-check-result').textContent).toMatch(/All 3 lines match/));
    const text = screen.getByTestId('wj-check-result').textContent ?? '';
    expect(text).toContain('lines deleted from the start another way look the same');
    expect(text).not.toMatch(/removed by the keeping rule/);
  });

  it('has no accessibility problems the checker finds, open', async () => {
    summary = { ...SUMMARY, noticed: false };
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => expect(screen.getByTestId('wj-preview').textContent).toBe('# Work journal: demo'));
    expect(await scan(document.body)).toEqual([]);
  });

  it('asks before deleting, then deletes', async () => {
    show();
    fireEvent.click(screen.getByTestId('wj-open'));
    await waitFor(() => screen.getByTestId('wj-delete'));
    fireEvent.click(screen.getByTestId('wj-delete'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByTestId('wj-delete-yes'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/work-journal?project=%2Fsrv%2Fp%2Fdemo')).toBe(true));
  });
});

describe.skipIf(!reactDevBuild)('SettingsCard', () => {
  it('saves Record new projects and the days, and shows the server\'s refusal', async () => {
    const saved: unknown[] = [];
    const save = vi.fn(async (v: unknown) => { saved.push(v); return (v as { keepDays: number }).keepDays === 3 ? 'Keep lines for must be 0 (until deleted) or a whole number of days from 7 to 3650' : null; });
    const { container } = wrap(createElement(SettingsCard, { value: { recordNewProjects: false, keepDays: 180 }, save }));
    fireEvent.click(screen.getByTestId('wj-record-new'));
    await waitFor(() => expect(saved[0]).toEqual({ recordNewProjects: true, keepDays: 180 }));
    fireEvent.change(screen.getByTestId('wj-keep-days'), { target: { value: '3' } });
    fireEvent.blur(screen.getByTestId('wj-keep-days'));
    await waitFor(() => expect(screen.getByText(/whole number of days from 7 to 3650/)).toBeTruthy());
    expect(await scan(container)).toEqual([]);
  });

  it('saves nothing for an emptied days box (never 0, keep forever) and asks for a number', async () => {
    const save = vi.fn(async () => null);
    wrap(createElement(SettingsCard, { value: { recordNewProjects: false, keepDays: 180 }, save }));
    for (const blank of ['', '  ']) {
      fireEvent.change(screen.getByTestId('wj-keep-days'), { target: { value: blank } });
      fireEvent.blur(screen.getByTestId('wj-keep-days'));
    }
    await waitFor(() => expect(screen.getByText('A whole number of days, please')).toBeTruthy());
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('wj-keep-days'), { target: { value: '0' } });
    fireEvent.blur(screen.getByTestId('wj-keep-days'));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ recordNewProjects: false, keepDays: 0 }));
  });
});

/** The next downloads answer a file, as the server does. */
function fetchReturnsFile() {
  const prev = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('format=') && !url.includes('preview=1')) {
      calls.push({ url, method: init?.method ?? 'GET' });
      return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html', 'content-disposition': 'attachment; filename="demo.html"' } });
    }
    return prev(url, init);
  }));
}
