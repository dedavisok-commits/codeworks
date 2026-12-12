import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { SessionView } from '../../lib/types';
import type { FeatureInfo } from '../types';
import { pickEntries } from '../Slot';
import { feature } from './index';
import CopyRow from './CopyRow';
import CopyTab, { settleText, type CopyState } from './CopyTab';
import { CopyHomeMark, CopyTabMark } from './Badges';

// Own-copy sessions, drawn: New session's row (on, off with the reason, never for a coordinator), the branch marks, and the
// Changes window's Own copy tab (compare, Merge with a clash and the settle job, Remove showing what goes first).
//   cd web && NODE_ENV=test npx vitest run src/features/own-copies
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
vi.mock('./CopyDiff', () => ({ default: ({ path }: { path: string }) => createElement('div', { 'data-testid': 'own-copy-diff' }, path) }));

const P = '/srv/p/demo';
const COPY = '/srv/codeworks-copies/0123456789abcdef/copy-1';
const own = { name: 'copy-1', path: COPY, project: P, branch: 'cw/copy-1', base: 'a'.repeat(40) };
const session = { id: 'S1', tmux: 'cw-demo-2', cwd: COPY, ownCopy: own } as unknown as SessionView;
const state = (over: Partial<CopyState> = {}): CopyState => ({ ...own, from: 'main', at: 1, exists: true, commits: 2, toMerge: 2, uncommitted: 0, sessions: ['cw-demo-2'], projectSessions: ['cw-demo-1'], ...over });
let calls: Array<{ url: string; method: string; body: unknown }> = [];
let answers: Record<string, unknown> = {};
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  answers = {
    '/api/own-copies/check': { ok: true, project: P },
    '/api/own-copies': { project: P, copies: [state()] },
    '/api/own-copies/compare': { copy: state(), files: [{ path: 'app.js', status: 'M' }, { path: 'new.js', status: '?' }] },
    '/api/own-copies/diff': { original: 'a', modified: 'b', binary: false, tooLarge: false },
    '/api/own-copies/merge': { merged: false, into: 'main', conflict: ['app.js'] },
    '/api/own-copies/removal': { folder: COPY, uncommitted: ['?? wip.js'], branch: 'cw/copy-1', keepBranch: true, into: 'main', ignored: ['node_modules/'], ignoredCount: 1, sessions: [], token: 'tok' },
    '/api/own-copies/remove': { removed: true, keptBranch: 'cw-kept/copy-1', savedCommit: 'c'.repeat(40) },
    '/api/sessions/S1/up-next': { job: { id: 'j4' } },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const a = answers[url.split('?')[0]];
    return a instanceof Response ? a : json(a ?? {});
  }));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('slots', () => {
  it('are drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'own-copies', title: 'Own-copy sessions', description: '', group: 'eng', edition: 'both', on, switchable: true });
    for (const slot of ['newSession.row', 'changes.tab', 'home.sessionRow', 'worksheet.tab'] as const) {
      expect(pickEntries([feature], [info(true)], slot)).toHaveLength(1);
      expect(pickEntries([feature], [info(false)], slot)).toHaveLength(0);
    }
  });
  it('the settle job says what clashed and what to do', () => {
    expect(settleText(own, 'main', ['app.js'])).toMatch(/^Merging your own copy \(cw\/copy-1\) into main clashed in app\.js, so the merge was undone.*git merge main/);
  });
});

describe.skipIf(!reactDevBuild)('own copies', () => {
  it('New session\'s row: ticked asks for a copy; off with the reason when the folder can\'t have one, or for a coordinator', async () => {
    let value: unknown;
    const setValue = vi.fn((v: unknown) => { value = v; });
    const { rerender } = render(createElement(CopyRow, { project: P, folder: P, value, setValue }));
    await waitFor(() => expect((screen.getByTestId('own-copy-check') as HTMLInputElement).disabled).toBe(false));
    expect(screen.getByTestId('own-copy-note').textContent).toMatch(/separates files only/);
    fireEvent.click(screen.getByTestId('own-copy-check'));
    expect(value).toEqual({ copy: true });
    rerender(createElement(CopyRow, { project: P, folder: P, value, setValue, coordinator: true }));
    expect((screen.getByTestId('own-copy-check') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('own-copy-note').textContent).toMatch(/coordinator session works in the project itself/);
    await waitFor(() => expect(value).toBeUndefined());
    cleanup();
    answers['/api/own-copies/check'] = { ok: false, why: 'An own copy needs the project to be a git repository.' };
    render(createElement(CopyRow, { project: P, folder: `${P}/x`, value: undefined, setValue }));
    await waitFor(() => expect(screen.getByTestId('own-copy-note').textContent).toBe('An own copy needs the project to be a git repository.'));
    expect(calls.at(-1)?.url).toBe(`/api/own-copies/check?folder=${encodeURIComponent(`${P}/x`)}`);
  });

  it('the marks name the branch, and draw nothing for a session in the project itself', () => {
    render(createElement(CopyTabMark, { session }));
    expect(screen.getByTestId('own-copy-tab').textContent).toBe('· cw/copy-1');
    render(createElement(CopyHomeMark, { session }));
    expect(screen.getByTestId('own-copy-home').textContent).toBe('own copy · cw/copy-1');
    cleanup();
    const { container } = render(createElement(CopyTabMark, { session: { ...session, ownCopy: undefined } }));
    expect(container.textContent).toBe('');
  });

  it('Merge counts only the commits not yet in the project, and is off when none is left', async () => {
    const { useApp } = await import('../../store/app');
    useApp.setState({ sessions: [] } as never);
    // 3 commits since it was made, of which 2 came in from the project (a settle merge): 1 is left to merge.
    answers['/api/own-copies'] = { project: P, copies: [state({ commits: 3, toMerge: 1 })] };
    answers['/api/own-copies/compare'] = { copy: state({ commits: 3, toMerge: 1 }), files: [] };
    render(createElement(CopyTab, { cwd: COPY, session }));
    await waitFor(() => expect(screen.getByTestId('own-copy-state').textContent).toMatch(/3 commits since it was made \(1 not in the project yet\)/));
    fireEvent.click(screen.getByTestId('own-copy-merge'));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/^Merge the 1 commit on cw\/copy-1 into/));
    cleanup();
    // Already merged: nothing to merge, so the button is off.
    answers['/api/own-copies'] = { project: P, copies: [state({ commits: 3, toMerge: 0 })] };
    answers['/api/own-copies/compare'] = { copy: state({ commits: 3, toMerge: 0 }), files: [] };
    render(createElement(CopyTab, { cwd: COPY, session }));
    await waitFor(() => expect(screen.getByTestId('own-copy-state').textContent).toMatch(/3 commits since it was made \(all in the project\)/));
    const btn = screen.getByTestId('own-copy-merge') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toMatch(/already in the project/);
  });

  it('the tab: the copy\'s files, a file side by side, Merge that clashes and the settle job shown first', async () => {
    const sessions = [{ id: 'S1', tmux: 'cw-demo-2', status: 'idle' }];
    const { useApp } = await import('../../store/app');
    useApp.setState({ sessions } as never);
    render(createElement(CopyTab, { cwd: COPY, session }));
    await waitFor(() => expect(screen.getByTestId('own-copy-state').textContent).toMatch(/branch cw\/copy-1 · 2 commits since it was made · running here: cw-demo-2/));
    expect(calls[0].url).toBe(`/api/own-copies?project=${encodeURIComponent(P)}`);
    await waitFor(() => screen.getByText('app.js'));
    fireEvent.click(screen.getByText('app.js'));
    await waitFor(() => expect(screen.getByTestId('own-copy-diff').textContent).toBe(`${COPY}/app.js`));
    fireEvent.click(screen.getByTestId('own-copy-merge'));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/^Merge the 2 commits on cw\/copy-1 into the branch the project folder has checked out \(it was main[\s\S]*Sessions running in the project itself now: cw-demo-1/));
    await waitFor(() => expect(screen.getByTestId('own-copy-clash').textContent).toMatch(/clashed in app\.js, so it was undone/));
    expect(calls.find((c) => c.url === '/api/own-copies/merge')?.body).toEqual({ copy: COPY });
    fireEvent.click(screen.getByTestId('own-copy-settle'));
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining(settleText(own, 'main', ['app.js'])));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Lined up in cw-demo-2's Up next as j4/));
    expect(calls.find((c) => c.url === '/api/sessions/S1/up-next')?.body).toEqual({ text: settleText(own, 'main', ['app.js']) });
  });

  it('Remove shows exactly what goes, then sends back what it showed', async () => {
    render(createElement(CopyTab, { cwd: COPY, session }));
    await waitFor(() => screen.getByTestId('own-copy-remove'));
    fireEvent.click(screen.getByTestId('own-copy-remove'));
    const dlg = await waitFor(() => screen.getByTestId('own-copy-remove-dialog'));
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(dlg.textContent).toMatch(/The folder \/srv\/codeworks-copies\/0123456789abcdef\/copy-1 is removed \(through git\)/);
    expect(dlg.textContent).toMatch(/1 file not committed there is first saved as a commit on cw\/copy-1: wip\.js/);
    expect(dlg.textContent).toMatch(/step checklist.*goes with the folder/);
    expect(dlg.textContent).toMatch(/renamed cw-kept\/copy-1/);
    expect(dlg.textContent).toMatch(/node_modules\//);
    expect(calls.some((c) => c.url === '/api/own-copies/remove')).toBe(false);
    fireEvent.click(screen.getByTestId('own-copy-remove-go'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Removed the copy's folder\. Its uncommitted work was saved as a commit first\. Its work is kept on branch cw-kept\/copy-1\./));
    expect(calls.find((c) => c.url === '/api/own-copies/remove')?.body).toEqual({ copy: COPY, token: 'tok' });
  });

  it('no copies: says how to make one', async () => {
    answers['/api/own-copies'] = { project: P, copies: [] };
    render(createElement(CopyTab, { cwd: P, session: { ...session, ownCopy: undefined, cwd: P } as SessionView }));
    await waitFor(() => expect(screen.getByTestId('own-copies-none').textContent).toMatch(/Work in its own copy/));
  });
});
