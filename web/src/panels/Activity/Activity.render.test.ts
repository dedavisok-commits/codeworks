import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import type { CwEvent } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Activity/Activity.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async () => ({})) };
});

const { default: ActivityPanel } = await import('./index');
const { useApp } = await import('../../store/app');

let nextId = 1;
const ev = (kind: string, summary: string, payload: unknown, ts: number, agent = 'main'): CwEvent =>
  ({ id: nextId++, ts, session_id: 'S1', project: '/srv/www/test', agent, kind, summary, payload });

/** A Bash call with output, a Bash call without output, an Edit (no result yet), and a subagent's Read. */
function feed(): CwEvent[] {
  nextId = 1;
  const t0 = Date.UTC(2026, 9, 14, 15, 0, 0);
  return [
    ev('pre_tool_use', 'Running: List build output', { tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'ls build', description: 'List build output' } }, t0),
    ev('post_tool_use', 'Ran: List build output', { tool_name: 'Bash', tool_use_id: 'b1', tool_response: { stdout: 'bundle.js\nindex.html', stderr: 'warning: old file', interrupted: false }, duration_ms: 437 }, t0 + 500),
    ev('pre_tool_use', 'Running: Touch the stamp', { tool_name: 'Bash', tool_use_id: 'b2', tool_input: { command: 'touch stamp', description: 'Touch the stamp' } }, t0 + 1000),
    ev('post_tool_use', 'Ran: Touch the stamp', { tool_name: 'Bash', tool_use_id: 'b2', tool_response: { stdout: '', stderr: '', interrupted: false } }, t0 + 1250),
    ev('pre_tool_use', 'Editing app.js', { tool_name: 'Edit', tool_use_id: 'e1', tool_input: { file_path: '/srv/www/test/app.js', old_string: 'const a = 1;\nconsole.log(a);', new_string: 'const a = 2;\nconsole.log(a);' } }, t0 + 2000),
    ev('pre_tool_use', 'Reading index.php', { tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: '/srv/www/test/index.php' } }, t0 + 3000, 'Explore:agent-1'),
  ];
}

const rowOf = (summary: string) => {
  const line = screen.getAllByRole('button').find((b) => b.getAttribute('aria-expanded') !== null && b.textContent?.includes(summary));
  if (!line) throw new Error(`no row ${summary}`);
  return { line, row: line.closest('.frow') as HTMLElement };
};
const rowCount = () => screen.queryAllByRole('button').filter((b) => b.getAttribute('aria-expanded') !== null).length;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ events: feed(), sessions: [] });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Activity: clicking a row opens its details', () => {
  it('a Bash row starts closed, and a click opens its command, its stdout and stderr, and shows how long it took', () => {
    render(createElement(ActivityPanel));
    const { line, row } = rowOf('Running: List build output');
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(row.querySelector('.detail')).toBeNull();
    expect(within(row).getByText('437ms')).toBeTruthy(); // the paired result's duration_ms, on the row itself

    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const detail = row.querySelector('.detail') as HTMLElement;
    expect(detail).not.toBeNull();
    expect(within(detail).getByText('Command')).toBeTruthy();
    expect(within(detail).getByText('ls build')).toBeTruthy();
    expect(within(detail).getByText('Output (stdout)')).toBeTruthy();
    expect(detail.textContent).toContain('bundle.js\nindex.html');
    expect(within(detail).getByText('Errors (stderr)')).toBeTruthy();
    expect(within(detail).getByText('warning: old file')).toBeTruthy();
    expect(detail.textContent).not.toContain('No output.');

    fireEvent.click(line); // a second click closes it again
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(row.querySelector('.detail')).toBeNull();
  });

  it('a Bash call that printed nothing says "No output." and its duration comes from the result time when none is reported', () => {
    render(createElement(ActivityPanel));
    const { line, row } = rowOf('Running: Touch the stamp');
    expect(within(row).getByText('250ms')).toBeTruthy();
    fireEvent.click(line);
    const detail = row.querySelector('.detail') as HTMLElement;
    expect(within(detail).getByText('No output.')).toBeTruthy();
    expect(within(detail).queryByText('Output (stdout)')).toBeNull();
  });

  it('an Edit row opens a "Change: <file>" block with the removed and added lines', () => {
    render(createElement(ActivityPanel));
    const { line, row } = rowOf('Editing app.js');
    fireEvent.keyDown(line, { key: 'Enter' }); // the keyboard opens it too
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const detail = row.querySelector('.detail') as HTMLElement;
    expect(within(detail).getByText('Change: /srv/www/test/app.js')).toBeTruthy();
    const del = detail.querySelector('.diff .del');
    const add = detail.querySelector('.diff .add');
    expect(del?.textContent).toBe('- const a = 1;');
    expect(add?.textContent).toBe('+ const a = 2;');
    expect(detail.textContent).toContain('Still running, or no result was reported.');
  });
});

describe.skipIf(!reactDevBuild)('Activity: Clear filters', () => {
  it('is hidden with no filter, shows once a filter is set, and clicking it brings every row back', () => {
    render(createElement(ActivityPanel));
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    expect(rowCount()).toBe(4);

    fireEvent.change(screen.getByLabelText('Filter by tool'), { target: { value: 'Bash' } });
    expect(rowCount()).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect((screen.getByLabelText('Filter by tool') as HTMLSelectElement).value).toBe('');
    expect(rowCount()).toBe(4);
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Search activity'), { target: { value: 'stamp' } });
    expect(rowCount()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect((screen.getByLabelText('Search activity') as HTMLInputElement).value).toBe('');
    expect(rowCount()).toBe(4);
  });

  it('clears an agent filter set from outside (a subagent clicked on the dashboard)', () => {
    render(createElement(ActivityPanel));
    act(() => { window.dispatchEvent(new CustomEvent('cw-activity-filter', { detail: { agent: 'Explore:agent-1' } })); });
    const agent = screen.getByLabelText('Filter by agent') as HTMLSelectElement;
    expect(agent.value).toBe('Explore:agent-1');
    expect(rowCount()).toBe(1);
    expect(rowOf('Reading index.php').row).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(agent.value).toBe('');
    expect(rowCount()).toBe(4);
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Activity: commands the session guard refused', () => {
  const t0 = Date.UTC(2026, 9, 14, 16, 0, 0);
  const reason = "'tmux kill-server' ends a whole tmux server and every session in it.";

  it('the refused command\'s row turns red, says "refused", and its details give the guard\'s reason (no "No output.")', () => {
    nextId = 1;
    useApp.setState({ events: [
      ev('pre_tool_use', 'Running: tmux kill-server', { tool_name: 'Bash', tool_use_id: 'k1', tool_input: { command: 'tmux kill-server' } }, t0),
      ev('guard_refused', 'Session guard refused: tmux kill-server', { tool_name: 'Bash', tool_use_id: 'k1', tool_input: { command: 'tmux kill-server' }, rule: 'tmux-kill-server', reason }, t0 + 80),
    ], sessions: [] });
    render(createElement(ActivityPanel));
    expect(rowCount()).toBe(1);
    const { line, row } = rowOf('Running: tmux kill-server');
    expect(row.className).toContain('err');
    expect(within(row).getByText('refused')).toBeTruthy();
    fireEvent.click(line);
    const detail = row.querySelector('.detail') as HTMLElement;
    expect(within(detail).getByText('Refused by the session guard (it did not run)')).toBeTruthy();
    expect(within(detail).getByText(reason)).toBeTruthy();
    expect(within(detail).queryByText('No output.')).toBeNull();
  });

  it('a refusal with no tool call to join is a red row of its own, with the command and the reason', () => {
    nextId = 1;
    useApp.setState({ events: [
      ev('guard_refused', 'Session guard refused: pkill -f claude', { tool_name: 'Bash', tool_use_id: 'k2', tool_input: { command: 'pkill -f claude' }, rule: 'pkill', reason: 'It would stop Claude.' }, t0),
    ], sessions: [] });
    render(createElement(ActivityPanel));
    const { line, row } = rowOf('Session guard refused: pkill -f claude');
    expect(row.className).toContain('err');
    expect(within(row).getByTitle('Refused by the session guard').textContent).toBe('⛔');
    fireEvent.click(line);
    const detail = row.querySelector('.detail') as HTMLElement;
    expect(within(detail).getByText('pkill -f claude')).toBeTruthy();
    expect(within(detail).getByText('It would stop Claude.')).toBeTruthy();
    expect(within(detail).queryByText('Still running, or no result was reported.')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Activity: commands auto mode refused', () => {
  const t0 = Date.UTC(2026, 9, 14, 17, 0, 0);

  it('the refused call\'s row turns red, says "refused", and its details give auto mode\'s reason (no "No output.", no "Still running")', () => {
    nextId = 1;
    useApp.setState({ events: [
      ev('pre_tool_use', 'Running: Clean build directory', { tool_name: 'Bash', tool_use_id: 'd1', tool_input: { command: 'rm -rf /tmp/build', description: 'Clean build directory' } }, t0),
      ev('permission_denied', 'Auto mode refused: Running: Clean build directory — [Irreversible Local Destruction]', { tool_name: 'Bash', tool_use_id: 'd1', tool_input: { command: 'rm -rf /tmp/build' }, reason: '[Irreversible Local Destruction]' }, t0 + 80),
    ], sessions: [] });
    render(createElement(ActivityPanel));
    expect(rowCount()).toBe(1);
    const { line, row } = rowOf('Running: Clean build directory');
    expect(row.className).toContain('err');
    expect(within(row).getByText('refused')).toBeTruthy();
    fireEvent.click(line);
    const detail = row.querySelector('.detail') as HTMLElement;
    expect(within(detail).getByText('Refused by auto mode (it did not run)')).toBeTruthy();
    expect(within(detail).getByText('[Irreversible Local Destruction]')).toBeTruthy();
    expect(within(detail).queryByText('No output.')).toBeNull();
    expect(detail.textContent).not.toContain('Still running');
  });
});
