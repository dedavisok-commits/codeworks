import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView, SubagentInfo } from '../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.status.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>();
  return { ...real, api: vi.fn(async () => ({})) };
});
vi.mock('../panels/Files/monaco', () => ({ monaco: {} }));
vi.mock('@monaco-editor/react', () => ({ default: () => null, DiffEditor: () => null }));
vi.mock('./parts/MicButton', () => ({ default: () => null }));

const { StatusView } = await import('./views');
const { useApp } = await import('../store/app');

const session = (subagents: SubagentInfo[]) => ({
  id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'working', since: Date.now() - 5_000, activity: 'Reading files',
  subagents, tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks',
}) as unknown as SessionView;
const show = (subagents: SubagentInfo[]) =>
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(StatusView, { session: session(subagents) })));

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Status window: Helpers running', () => {
  it('with no subagents it says "Helpers running (0)" and "None right now."', () => {
    show([]);
    expect(screen.getByText('Helpers running (0)')).toBeTruthy();
    expect(screen.getByText('None right now.')).toBeTruthy();
  });

  it('with subagents it counts them and lists one row each: its type, how long it has run, and what it is doing', () => {
    const now = Date.now();
    show([
      { id: 'agent-1', type: 'Explore', description: 'List files', startedAt: now - 125_000, activity: 'Listing the folder' },
      { id: 'agent-2', type: 'general-purpose', description: 'Read index', startedAt: now - 7_000, activity: 'Reading index.php' },
    ]);
    expect(screen.getByText('Helpers running (2)')).toBeTruthy();
    expect(screen.queryByText('None right now.')).toBeNull();

    const first = screen.getByText('Explore').parentElement as HTMLElement;
    expect(within(first).getByText('2m')).toBeTruthy();
    expect(first.textContent).toContain('Listing the folder');
    const second = screen.getByText('general-purpose').parentElement as HTMLElement;
    expect(second).not.toBe(first);
    expect(within(second).getByText(/^[78]s$/)).toBeTruthy();
    expect(second.textContent).toContain('Reading index.php');
    expect(second.textContent).not.toContain('Listing the folder');
  });

  it('under each helper, the task Claude gave it; "not seen" when CodeWorks never saw the request that started it', () => {
    const now = Date.now();
    show([
      { id: 'agent-1', type: 'Explore', description: 'List files', startedAt: now - 5_000, activity: 'Listing the folder' },
      { id: 'agent-2', type: 'general-purpose', description: '', startedAt: now - 5_000, activity: 'Reading index.php' },
    ]);
    const [first, second] = screen.getAllByTestId('helper-row');
    expect(within(first).getByTestId('helper-task').textContent).toBe('Task: List files');
    expect(within(second).getByTestId('helper-task').textContent).toBe("Task: not seen (CodeWorks didn't see the request that started it)");
    expect(second.textContent).toContain('Reading index.php');
  });
});

// The feature "One honest status line for every session": Status & helpers reads how full the context is the same way the
// Context meter does (against the point it auto-compacts at, in the meter's colours), and its Doing line is the status line.
describe.skipIf(!reactDevBuild)('Status window: context and the status line', () => {
  afterEach(() => useApp.setState({ contextLive: {} }));
  const live = { id: 'S1', tokens: 160_000, window: 200_000, threshold: 167_000, thresholdExact: true, autoCompact: true, percent: 95.8, zone: 'red' as const, at: 1, compactedAt: null };

  it('a 200k-token model at 160k: 96% and red, as the Context meter says (never 80% of the whole window)', async () => {
    const { ContextMeter } = await import('./parts/ContextGauge');
    useApp.setState({ contextLive: { S1: live } });
    const s = { ...session([]), usage: { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheCreate: 0, contextTokens: 160_000, contextWindow: 200_000, at: 1 } } as SessionView;
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(StatusView, { session: s }), createElement(ContextMeter, { session: s })));
    const text = screen.getByTestId('status-context').textContent ?? '';
    expect(text).toMatch(/ of .* before auto-compact · 96% · close to auto-compacting$/);
    expect(text).not.toContain('80%');
    expect(screen.getByTestId('context-meter').textContent).toContain('96%');
    const bar = screen.getByTestId('status-context-bar');
    expect(bar.getAttribute('data-zone')).toBe('red');
    expect((bar.firstChild as HTMLElement).style.width).toBe('95.8%');
    expect((bar.firstChild as HTMLElement).style.background).toBe('rgb(220, 38, 38)'); // the meter's red
  });

  it('before Claude has replied: "not measured yet", and no bar', () => {
    show([]);
    expect(screen.getByTestId('status-context').textContent).toBe('not measured yet (shows after Claude replies)');
    expect(screen.queryByTestId('status-context-bar')).toBeNull();
  });

  it('Doing is the status line: the tool call running now and how long it has run', () => {
    const s = { ...session([]), running: { summary: 'Running: npm test', at: Date.now() - 6 * 60_000 } } as SessionView;
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(StatusView, { session: s })));
    expect(screen.getByTestId('status-line').textContent).toBe('Running: npm test · 6 min');
  });
});
