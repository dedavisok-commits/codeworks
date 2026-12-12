import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { GuardList, Guard } from './types';

// The Guards block. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/rule-guard
configure({ defaultHidden: true });
const calls = vi.hoisted(() => ({ list: [] as string[], posts: [] as Array<{ path: string; body: unknown }>, answer: null as unknown, fail: '' }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string, o?: { body?: unknown }) => {
    if (o?.body !== undefined) {
      calls.posts.push({ path, body: o.body });
      if (path.endsWith('/draft')) return { id: 'g1' };
      if (path.endsWith('/test')) return { ok: true, namesOnly: 'A guard reads the names in a call. It is a net against slips, not a wall.', results: [{ example: 'git push --force', expected: 'refuse', got: 'refuse', ok: true }, { example: 'git push', expected: 'pass', got: 'pass', ok: true }], around: [{ label: 'Wrapped in sh -c', gotThrough: true }, { label: 'Through a variable', gotThrough: false }] };
      return { ok: true };
    }
    calls.list.push(path);
    if (calls.fail) throw new Error(calls.fail);
    return calls.answer;
  }) };
});
const { RuleGuard, backticked, MARK_TEXT } = await import('./RuleGuard');
const { feature } = await import('./index');
const SESSION = { id: 'S1', project: 'test', cwd: '/projects/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const guard = (over: Partial<Guard> = {}): Guard => ({ id: 'g1', project: '/projects/test', ruleText: 'Never `git push --force`', kind: 'command-words', tools: ['Bash', 'Monitor'], patterns: ['git push --force'], examples: { block: ['git push --force'], pass: ['git push'] }, mode: 'dry', testedHash: 'x', createdAt: 1, changedAt: 1, tested: true, fired: 3, blocked: 0, lastFired: 5, problem: '', ...over });
const list = (over: Partial<GuardList> = {}): GuardList => ({
  project: '/projects/test', installed: true, current: true, entryPresent: true, offHere: false, namesOnly: 'A guard reads the names in a call. It is a net against slips, not a wall.', max: 100, orphans: [],
  rules: [
    { id: 'r1', text: 'Never `git push --force`', kind: 'bullet', line: 4, required: false, mark: 'dry', guard: guard() },
    { id: 'r2', text: 'Keep commits small', kind: 'bullet', line: 5, required: false, mark: 'advice', guard: null },
    { id: 'r3', text: 'Hard rule', kind: 'section', line: 2, required: true, mark: 'advice', guard: null },
  ], ...over,
});
beforeEach(() => { calls.list = []; calls.posts = []; calls.fail = ''; calls.answer = list(); });
afterEach(cleanup);
const openIt = async () => { render(wrap(createElement(RuleGuard, { session: SESSION, project: '/projects/test' }))); fireEvent.click(screen.getByRole('button', { name: /Guards/ })); await waitFor(() => screen.getByText('Keep commits small')); };

const openIt2 = async () => { render(wrap(createElement(RuleGuard, { session: SESSION, project: '/projects/test' }))); fireEvent.click(screen.getByRole('button', { name: /Guards/ })); await waitFor(() => screen.getByText(/Never `git push --force`/)); };

describe('the Guards block', () => {
  it('is a rules.block slot entry; reads nothing while closed', () => {
    expect(feature.slots?.[0]).toMatchObject({ slot: 'rules.block', label: 'Guards' });
    render(wrap(createElement(RuleGuard, { session: SESSION, project: '/projects/test' })));
    expect(calls.list).toEqual([]);
  });
  it('words from backticks are the first guess for the patterns', () => { expect(backticked('Never `git push --force` or `rm -rf`')).toEqual(['git push --force', 'rm -rf']); expect(backticked('plain')).toEqual([]); });
  it('says "names only" up front, marks each rule, puts the guarded ones first, and shows how often a guard fired', async () => {
    await openIt();
    expect(screen.getByText(/reads the names in a call\. It is a net against slips, not a wall/)).toBeTruthy();
    const rows = screen.getAllByRole('group').filter((g) => /^Rule: /.test(g.getAttribute('aria-label') ?? ''));
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['Rule: Never `git push --force`', 'Rule: Keep commits small', 'Rule: Hard rule']);
    expect(rows[0].textContent).toContain(MARK_TEXT.dry);
    expect(rows[0].textContent).toContain('Fired 3 times in 30 days (would have refused)');
    expect(rows[1].textContent).toContain('Advice');
    expect(rows[2].textContent).toContain('required in every folder');
    expect(screen.getByText(/1 of 3 rules have a guard/)).toBeTruthy();
  });
  it('a draft is saved, tested, and the ways round it that got through are listed; nothing is switched on by saving', async () => {
    await openIt();
    fireEvent.click(screen.getAllByRole('button', { name: 'Make this a guard' })[0]);
    expect((screen.getByLabelText('Patterns') as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Patterns'), { target: { value: 'git push --force\ngit push -f' } });
    fireEvent.change(screen.getByLabelText('Examples that must be refused'), { target: { value: 'git push --force origin main' } });
    fireEvent.change(screen.getByLabelText('Examples that must be let through'), { target: { value: 'git push origin main' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and run tests' }));
    await waitFor(() => screen.getByText('All examples did what you said.'));
    expect(calls.posts[0]).toEqual({ path: '/api/rule-guard/draft', body: { project: '/projects/test', rule: 'r2', scope: 'project', draft: { kind: 'command-words', tools: ['Bash', 'Monitor'], patterns: ['git push --force', 'git push -f'], examples: { block: ['git push --force origin main'], pass: ['git push origin main'] } } } });
    expect(calls.posts[1]).toEqual({ path: '/api/rule-guard/test', body: { project: '/projects/test', guard: 'g1' } });
    expect(calls.posts.some((p) => p.path.endsWith('/mode'))).toBe(false);
    expect(screen.getByText('Got through: Wrapped in sh -c')).toBeTruthy();
    expect(screen.getByText('Refused: Through a variable')).toBeTruthy();
  });
  it('an existing guard: Enforce only in dry run, Dry run only once tested; Switch off sends off', async () => {
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'Edit this guard' }));
    expect((screen.getByLabelText('Patterns') as HTMLTextAreaElement).value).toBe('git push --force');
    expect((screen.getByRole('button', { name: 'Dry run' }) as HTMLButtonElement).disabled).toBe(true); // already in dry run
    fireEvent.click(screen.getByRole('button', { name: 'Enforce' }));
    await waitFor(() => expect(calls.posts.at(-1)).toEqual({ path: '/api/rule-guard/mode', body: { project: '/projects/test', guard: 'g1', mode: 'enforce' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(calls.posts.at(-1)).toEqual({ path: '/api/rule-guard/mode', body: { project: '/projects/test', guard: 'g1', mode: 'off' } }));
  });
  it('an edited card that is not saved yet: Dry run and Enforce stay off and say to save first; undoing the edit brings them back', async () => {
    calls.answer = list({ rules: [{ id: 'r1', text: 'Never `git push --force`', kind: 'bullet', line: 4, required: false, mark: 'dry', guard: guard({ mode: 'off' }) }, { id: 'r2', text: 'Keep commits small', kind: 'bullet', line: 5, required: false, mark: 'advice', guard: null }] });
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'Edit this guard' }));
    const dry = () => screen.getByRole('button', { name: 'Dry run' }) as HTMLButtonElement;
    expect(dry().disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Patterns'), { target: { value: 'git push -f' } });
    expect(dry().disabled).toBe(true);
    expect(screen.getByText(/Save and run tests first/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Patterns'), { target: { value: 'git push --force' } });
    expect(dry().disabled).toBe(false);
    calls.answer = list();
    cleanup();
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'Edit this guard' }));
    fireEvent.change(screen.getByLabelText('Examples that must be let through'), { target: { value: 'git push\ngit status' } });
    expect((screen.getByRole('button', { name: 'Enforce' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('install and Remove all guards are buttons of their own; a server refusal shows as one line', async () => {
    calls.answer = list({ installed: false, current: false, entryPresent: false });
    await openIt();
    expect(screen.getByText(/not installed, so no guard runs/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Install the rule guard' }));
    await waitFor(() => expect(calls.posts.at(-1)).toEqual({ path: '/api/rule-guard/install', body: {} }));
    cleanup(); calls.answer = list();
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'Remove all guards' }));
    await waitFor(() => expect(calls.posts.at(-1)).toEqual({ path: '/api/rule-guard/uninstall', body: {} }));
    cleanup(); calls.fail = 'nope';
    render(wrap(createElement(RuleGuard, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Guards/ }));
    await waitFor(() => screen.getByText('nope'));
  });
  it('shows the breaker, a guard that covers every project, and where the guard is not running; "every project" says what it means', async () => {
    calls.answer = list({ missingOn: ['claude2'], everywhere: [guard({ id: 'g9', ruleText: 'No tabs ever', mode: 'enforce' })], rules: [{ id: 'r1', text: 'Never `git push --force`', kind: 'bullet', line: 4, required: false, mark: 'dry', guard: guard({ tripped: 2 }) }] });
    await openIt2();
    expect(screen.getByText(/Not running on claude2/)).toBeTruthy();
    expect(screen.getByText(/breaker held it to report-only 2 times/)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Guards that cover every project' }).textContent).toContain('No tabs ever');
    fireEvent.click(screen.getByRole('button', { name: 'Edit this guard' }));
    fireEvent.change(screen.getByLabelText('Which projects it covers'), { target: { value: 'all' } });
    expect(screen.getByText(/every Claude Code session of this account.*without you watching/)).toBeTruthy();
  });
  it('survives a partial answer', async () => {
    calls.answer = { rules: [] };
    render(wrap(createElement(RuleGuard, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Guards/ }));
    await waitFor(() => expect(calls.list.length).toBe(1));
    expect(screen.getByText(/0 of 0 rules/)).toBeTruthy();
  });
});
