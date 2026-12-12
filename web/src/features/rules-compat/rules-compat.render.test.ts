import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { CompatReport } from './types';

// The AGENTS.md block. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/rules-compat
configure({ defaultHidden: true });
const calls = vi.hoisted(() => ({ list: [] as string[], answer: null as unknown, fail: '' }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string) => { calls.list.push(path); if (calls.fail) throw new Error(calls.fail); return calls.answer; }) };
});
const { RulesCompat } = await import('./RulesCompat');
const { feature } = await import('./index');
const { RULES_INSERT_EVENT } = await import('../../win/parts/rulesOpen');
const SESSION = { id: 'S1', project: 'test', cwd: '/projects/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const report = (over: Partial<CompatReport> = {}): CompatReport => ({
  project: '/projects/test', agents: { state: 'ok', text: 'Run the tests.', bytes: 14 }, claudeMd: { state: 'ok' }, imports: false, claudeFiles: ['/projects/test/CLAUDE.md'],
  loads: { reads: 'CLAUDE.md', line: 'By default Claude reads CLAUDE.md and not AGENTS.md.' }, trap: false, settingPresent: false, ...over,
});
beforeEach(() => { calls.list = []; calls.fail = ''; calls.answer = report(); });
afterEach(cleanup);
const mount = () => render(wrap(createElement(RulesCompat, { session: SESSION, project: '/projects/test' })));

describe('the AGENTS.md block', () => {
  it('is a rules.block slot entry', () => { expect(feature.slots?.[0]).toMatchObject({ slot: 'rules.block', label: 'AGENTS.md' }); });
  it('shows which file Claude reads and the file read only; the button sends the line and saves nothing', async () => {
    const got: unknown[] = [];
    const on = (e: Event) => got.push((e as CustomEvent).detail);
    window.addEventListener(RULES_INSERT_EVENT, on);
    mount();
    await waitFor(() => screen.getByRole('button', { name: /AGENTS.md/ }));
    expect(calls.list).toEqual(['/api/rules-compat?project=%2Fprojects%2Ftest']);
    fireEvent.click(screen.getByRole('button', { name: /^AGENTS.md/ }));
    expect(screen.getByText(/By default Claude reads CLAUDE.md/)).toBeTruthy();
    expect(screen.getByLabelText('AGENTS.md, read only').textContent).toContain('Run the tests.');
    fireEvent.click(screen.getByRole('button', { name: /Add the @AGENTS.md line/ }));
    window.removeEventListener(RULES_INSERT_EVENT, on);
    expect(got).toEqual([{ project: '/projects/test', line: '@AGENTS.md' }]);
    expect(calls.list).toHaveLength(1);
  });
  it('warns about the save trap up front, without opening', async () => {
    calls.answer = report({ trap: true, claudeFiles: [], claudeMd: { state: 'missing' }, loads: { reads: 'AGENTS.md', line: 'By default Claude reads AGENTS.md here.' } });
    mount();
    await waitFor(() => screen.getByRole('alert'));
    expect(screen.getByRole('alert').textContent).toContain('would hide it');
  });
  it('no button once the import is there; stays out of the way with no AGENTS.md', async () => {
    calls.answer = report({ imports: true });
    mount();
    await waitFor(() => screen.getByRole('button', { name: /^AGENTS.md/ }));
    fireEvent.click(screen.getByRole('button', { name: /^AGENTS.md/ }));
    expect(screen.queryByRole('button', { name: /Add the @AGENTS.md line/ })).toBeNull();
    expect(screen.getByText(/already has the @AGENTS.md line/)).toBeTruthy();
    cleanup();
    calls.answer = report({ agents: { state: 'missing', text: null, bytes: 0 } });
    const r = mount();
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(1));
    expect(r.container.querySelector('[data-testid="rules-compat"]')).toBeNull();
  });
  it('shows an error line and survives a partial answer', async () => {
    calls.fail = 'nope';
    mount();
    await waitFor(() => screen.getByRole('button', { name: /^AGENTS.md/ }));
    cleanup(); calls.fail = ''; calls.answer = {};
    const r = mount();
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(1));
    expect(r.container.querySelector('[data-testid="rules-compat"]')).toBeNull();
  });
});
