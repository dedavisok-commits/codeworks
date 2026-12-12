import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { SaidReport } from './types';
import { notYetMessage } from '../../win/parts/beforeAfter';

// The "Said more than once" block. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/remember-this
configure({ defaultHidden: true });
const calls = vi.hoisted(() => ({ list: [] as string[], posts: [] as Array<{ path: string; body: unknown }>, answer: null as unknown, fail: '' }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string, o?: { body?: unknown }) => {
    if (o?.body) { calls.posts.push({ path, body: o.body }); return { ok: true }; }
    calls.list.push(path);
    if (calls.fail) throw new Error(calls.fail);
    return calls.answer;
  }) };
});
const { RememberThis, evidence, normalise } = await import('./RememberThis');
const { feature } = await import('./index');
const { RULES_INSERT_EVENT, RULES_MEMORY_EVENT } = await import('../../win/parts/rulesOpen');
const SESSION = { id: 'S1', project: 'test', cwd: '/projects/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const report = (over: Partial<SaidReport> = {}): SaidReport => ({
  project: '/projects/test', min: 2, moreHidden: 0, dismissedHidden: 0, coveredHidden: 0, claudeMdLines: 230, claudeMdState: 'ok', note: '',
  scanned: { sessions: 6, messages: 40 },
  suggestions: [{ line: 'Use tabs, not spaces', count: 4, sessions: 3, notYet: 1, tokens: ['space', 'tab', 'use'], quotes: [{ text: "Don't use spaces", at: 1_700_000_000_000, session: 'aaaa1111', notYet: false }, { text: 'tabs please', at: 1_700_000_100_000, session: 'bbbb2222', notYet: true }] }],
  ...over,
});
beforeEach(() => { calls.list = []; calls.posts = []; calls.fail = ''; calls.answer = report(); });
afterEach(cleanup);
const openIt = async () => { render(wrap(createElement(RememberThis, { session: SESSION, project: '/projects/test' }))); fireEvent.click(screen.getByRole('button', { name: /Said more than once/ })); await waitFor(() => screen.getByLabelText('Proposed rule, you can change it')); };

describe('the Said more than once block', () => {
  it('is a rules.block slot entry; reads nothing while closed', () => {
    expect(feature.slots?.[0]).toMatchObject({ slot: 'rules.block', label: 'Said more than once' });
    render(wrap(createElement(RememberThis, { session: SESSION, project: '/projects/test' })));
    expect(calls.list).toEqual([]);
  });
  it('the Not yet prefix the server looks for is the one the Before and after view sends', () => {
    const msg = notYetMessage({ before: { url: 'http://x/', title: '', w: 1, h: 1, png: '', at: 0 } as never, after: { url: 'http://x/', title: '', w: 1, h: 1, png: '', at: 0 } as never }, 'the header is still blue', [], 1);
    expect(msg.split('\n')[0]).toBe('Not yet: the header is still blue');
  });
  it('shows the proposal, its evidence and the owner\'s own quotes, with the file length and the sharing warning', async () => {
    await openIt();
    expect(calls.list).toEqual(['/api/remember-this?project=%2Fprojects%2Ftest&min=2']);
    expect((screen.getByLabelText('Proposed rule, you can change it') as HTMLInputElement).value).toBe('Use tabs, not spaces');
    expect(evidence(report().suggestions[0])).toBe('Said 4 times in 3 sessions. Not yet, 1 time.');
    expect(screen.getByText('Said 4 times in 3 sessions. Not yet, 1 time.')).toBeTruthy();
    expect(screen.getByText(/CLAUDE.md has 230 lines now/)).toBeTruthy();
    expect(screen.getByText(/may be committed and shared/)).toBeTruthy();
    expect(screen.getByText(/Don't use spaces/)).toBeTruthy();
  });
  it('Add to CLAUDE.md and Add to memory send the line as edited and write nothing; Not a rule is remembered', async () => {
    const got: Array<[string, unknown]> = [];
    const a = (e: Event) => got.push(['md', (e as CustomEvent).detail]); const b = (e: Event) => got.push(['mem', (e as CustomEvent).detail]);
    window.addEventListener(RULES_INSERT_EVENT, a); window.addEventListener(RULES_MEMORY_EVENT, b);
    await openIt();
    fireEvent.change(screen.getByLabelText('Proposed rule, you can change it'), { target: { value: '  Use tabs   for indents  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to CLAUDE.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to memory' }));
    window.removeEventListener(RULES_INSERT_EVENT, a); window.removeEventListener(RULES_MEMORY_EVENT, b);
    expect(got).toEqual([['md', { project: '/projects/test', line: 'Use tabs for indents' }], ['mem', { project: '/projects/test', name: 'Use tabs for indents', body: 'Use tabs for indents' }]]);
    expect(calls.posts).toEqual([]);
    expect(screen.queryByRole('status')).toBeNull(); // the Rules window's own message speaks, not this block
    fireEvent.click(screen.getByRole('button', { name: 'Not a rule' }));
    await waitFor(() => expect(calls.posts).toEqual([{ path: '/api/remember-this/dismiss', body: { project: '/projects/test', tokens: ['space', 'tab', 'use'] } }]));
  });
  it('says "nothing found" quietly, counts what is hidden, and survives an error or a partial answer', async () => {
    calls.answer = report({ suggestions: [], coveredHidden: 1, dismissedHidden: 2, moreHidden: 0 });
    render(wrap(createElement(RememberThis, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Said more than once/ }));
    await waitFor(() => screen.getByText(/Nothing found yet/));
    expect(screen.getByText(/1 proposal is hidden because CLAUDE.md or memory already says it/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bring them back' }));
    await waitFor(() => expect(calls.posts.at(-1)).toEqual({ path: '/api/remember-this/reset', body: { project: '/projects/test' } }));
    cleanup(); calls.fail = 'nope';
    render(wrap(createElement(RememberThis, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Said more than once/ }));
    await waitFor(() => screen.getByText('nope'));
    cleanup(); calls.fail = ''; calls.answer = { suggestions: [] };
    render(wrap(createElement(RememberThis, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Said more than once/ }));
    await waitFor(() => screen.getByText(/Nothing found yet/));
    expect(screen.getByText(/Found 0 lines that look like a correction in the last 0 sessions/)).toBeTruthy();
    expect(normalise({ suggestions: [{ line: 'x', quotes: [null, { text: 'y' }] }, 5] })!.suggestions).toEqual([{ line: 'x', count: 0, sessions: 0, notYet: 0, tokens: [], quotes: [{ text: 'y', at: 0, session: '', notYet: false }] }]);
    expect(normalise({})).toBeNull();
    cleanup(); calls.answer = {};
    render(wrap(createElement(RememberThis, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Said more than once/ }));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(2));
  });
});
