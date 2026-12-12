import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { BudgetReport } from './types';

// The Budget block: closed it reads nothing; open it shows files, totals, the estimate wording, findings with Open it, the
// memory cut-off. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/rule-budget
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as string[], answer: null as unknown, fail: '', boxed: [] as string[] }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string) => { calls.list.push(path); if (calls.fail) throw new Error(calls.fail); return typeof calls.answer === 'function' ? (calls.answer as (p: string) => unknown)(path) : calls.answer; }) };
});
vi.mock('../../win/parts/messageBox', () => ({ putInMessageBox: async (_s: unknown, t: string) => { calls.boxed.push(t); return 'conversation'; } }));

const { RuleBudget } = await import('./RuleBudget');
const { feature } = await import('./index');
const { RULES_OPEN_EVENT } = await import('../../win/parts/rulesOpen');

const SESSION = { id: 'S1', project: 'test', cwd: '/projects/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const report = (): BudgetReport => ({
  project: '/projects/test', memoryDir: '/home/x/.claude/projects/p/memory',
  files: [
    { label: 'CLAUDE.md', kind: 'project', load: 'always', lines: 230, bytes: 21423, tokens: 5354, editor: 'claude-md' },
    { label: 'memory/MEMORY.md', kind: 'memory-index', load: 'always', lines: 230, bytes: 30000, tokens: 6000, note: 'only its first 200 lines load' },
    { label: '.claude/rules/ui.md', kind: 'rule', load: 'on demand', lines: 3, bytes: 100, tokens: 25 },
  ],
  total: { files: 2, lines: 460, bytes: 51423, tokens: 11354 }, onDemand: { files: 1, bytes: 100, tokens: 25 },
  memoryIndex: { lines: 230, bytes: 30000, loadedLines: 200, loadedBytes: 25000, cut: true, pastCut: 30 },
  findings: [
    { kind: 'duplicate', file: 'CLAUDE.md', line: 4, text: 'Run the tests first.', why: 'The same line is in 2 places.', also: [{ file: '/projects/CLAUDE.md', line: 9 }], open: { where: 'claude-md', line: 4 } },
    { kind: 'past-cut', file: 'memory/MEMORY.md', line: 201, text: '- [E](e.md)', why: 'Past the point.', open: { where: 'memory', file: 'e.md' } },
  ],
  limits: { memoryIndexLines: 200, memoryIndexBytes: 25600, importHops: 4 }, formula: 'about = characters ÷ 4 (the exact count is in /context)', notes: [], partial: false,
});

beforeEach(() => { calls.list = []; calls.fail = ''; calls.answer = report(); calls.boxed = []; });
afterEach(cleanup);

describe('the Budget block', () => {
  it('is a rules.block slot entry', () => {
    expect(feature.id).toBe('rule-budget');
    expect(feature.slots?.[0]).toMatchObject({ slot: 'rules.block', label: 'Rule budget' });
  });
  it("a late answer for the project it showed before never replaces the current project's report", async () => {
    const waits: Record<string, (r: BudgetReport) => void> = {};
    calls.answer = (p: string) => new Promise<BudgetReport>((res) => { waits[p] = res; });
    const r = render(wrap(createElement(RuleBudget, { session: SESSION, project: '/projects/a' })));
    fireEvent.click(screen.getByRole('button', { name: /Budget/ }));
    await waitFor(() => expect(Object.keys(waits)).toHaveLength(1));
    r.rerender(wrap(createElement(RuleBudget, { session: SESSION, project: '/projects/b' })));
    await waitFor(() => expect(Object.keys(waits)).toHaveLength(2));
    waits['/api/rule-budget?project=%2Fprojects%2Fb']({ ...report(), project: '/projects/b', total: { files: 2, lines: 460, bytes: 51423, tokens: 2222 } });
    await waitFor(() => expect(screen.getAllByText(/about 2,222/).length).toBeGreaterThan(0));
    waits['/api/rule-budget?project=%2Fprojects%2Fa']({ ...report(), project: '/projects/a', total: { files: 2, lines: 460, bytes: 51423, tokens: 1111 } });
    await new Promise((res) => setTimeout(res, 20));
    expect(screen.queryAllByText(/about 1,111/)).toHaveLength(0);
    expect(screen.getAllByText(/about 2,222/).length).toBeGreaterThan(0);
  });
  it('reads nothing while closed; open it shows the totals, the estimate wording and the cut-off', async () => {
    render(wrap(createElement(RuleBudget, { session: SESSION, project: '/projects/test' })));
    expect(calls.list).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Budget/ }));
    await waitFor(() => expect(screen.getByText(/Total per request/)).toBeTruthy());
    expect(calls.list).toEqual(['/api/rule-budget?project=%2Fprojects%2Ftest']);
    expect(screen.getAllByText(/about 11,354/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Token figures are estimates/).textContent).toContain('/context');
    expect(screen.getByText(/Claude reads only the first 200/)).toBeTruthy();
    expect(screen.getByText(/Read only when needed/).textContent).toContain('.claude/rules/ui.md');
    expect(screen.queryByText(/repeated lines are in sections marked as required/)).toBeNull();
    expect(screen.queryByText(/score|grade/i)).toBeNull();
  });
  it('Open it tells the Rules window where to go, and changes nothing', async () => {
    const got: unknown[] = [];
    const on = (e: Event) => got.push((e as CustomEvent).detail);
    window.addEventListener(RULES_OPEN_EVENT, on);
    render(wrap(createElement(RuleBudget, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Budget/ }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Open it' }).length).toBe(2));
    const [a, b] = screen.getAllByRole('button', { name: 'Open it' });
    fireEvent.click(a); fireEvent.click(b);
    window.removeEventListener(RULES_OPEN_EVENT, on);
    expect(got).toEqual([{ project: '/projects/test', line: 4 }, { project: '/projects/test', memoryFile: 'e.md' }]);
    expect(calls.list).toHaveLength(1);
  });
  it('the audit button only puts the command in the message box', async () => {
    render(wrap(createElement(RuleBudget, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Budget/ }));
    await waitFor(() => screen.getByRole('button', { name: /prompt-audit/ }));
    fireEvent.click(screen.getByRole('button', { name: /prompt-audit/ }));
    await waitFor(() => expect(calls.boxed).toEqual(['/doctor prompt-audit']));
  });
  it('shows the server\'s reason when it cannot read', async () => {
    calls.fail = 'CodeWorks doesn\'t read that folder: locked.';
    render(wrap(createElement(RuleBudget, { session: SESSION, project: '/projects/test' })));
    fireEvent.click(screen.getByRole('button', { name: /Budget/ }));
    await waitFor(() => expect(screen.getByText(/doesn't read that folder/)).toBeTruthy());
  });
});
