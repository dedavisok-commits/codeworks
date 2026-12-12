import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// A session's programs, drawn: nothing is read until a session is picked; the tree is indented under the terminal; badges and a
// tool-like note show; Stop asks, Force stop appears only after a Stop, and a tool-like program needs one more yes. Needs React's
// dev build:   cd web && NODE_ENV=test npx vitest run src/features/session-programs
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body?: unknown }>, answer: null as unknown, stopError: null as null | { status: number; message: string; code?: string } }));
vi.mock('../../lib/api', async () => {
  class ApiError extends Error { constructor(public status: number, message: string, public code?: string) { super(message); } }
  return {
    ApiError,
    api: async (path: string, o?: { method?: string; body?: unknown }) => {
      h.calls.push({ path, method: o?.method, body: o?.body });
      if (o?.method === 'POST') { if (h.stopError && !(o.body as { confirmTool?: boolean }).confirmTool) throw new ApiError(h.stopError.status, h.stopError.message, h.stopError.code); return { stopped: true }; }
      return h.answer;
    },
  };
});

const { default: ProgramsCard } = await import('./ProgramsCard');
const { isPrograms, lines, memory, runFor } = await import('./types');
const { useApp } = await import('../../store/app');
const { drawAndScan } = await import('../../test/a11y/harness');
const wrap = (el: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, el as never));

const prog = (o: Record<string, unknown>) => ({ pid: 1, ppid: 0, start: '1', comm: 'x', cmd: 'x', state: 'S', rssKb: 2048, cpu: 0, elapsedSec: 90, kind: 'program', stoppable: true, ...o });
const answer = () => ({
  at: 1, handsOff: false, root: 100,
  programs: [
    prog({ pid: 100, ppid: 1, comm: 'claude', kind: 'terminal', stoppable: false, start: '10' }),
    prog({ pid: 200, ppid: 100, comm: 'node', cmd: 'node build.js', cpu: 98, start: '20', elapsedSec: 720, badge: { kind: 'spinning', text: 'Has used about a full core for its 12 minutes of running' } }),
    prog({ pid: 210, ppid: 200, comm: 'cc1', start: '21' }),
    prog({ pid: 300, ppid: 100, comm: 'npx', cmd: 'npx @modelcontextprotocol/server-x', kind: 'tool', start: '30' }),
  ],
});
const session = { id: 'S1', tmux: 'cw-demo-1', project: 'demo', cwd: '/home/dev/demo', status: 'working' };

describe('helpers', () => {
  it('orders the tree under the terminal, busiest first, and survives a loop or a missing parent', () => {
    const a = answer();
    const l = lines(a.programs as never, 100);
    expect(l.map((x) => [x.p.pid, x.depth])).toEqual([[100, 0], [200, 1], [210, 2], [300, 1]]);
    const loop = [prog({ pid: 5, ppid: 6 }), prog({ pid: 6, ppid: 5 })];
    expect(lines(loop as never, 100).length).toBeLessThanOrEqual(2);
    expect(lines([prog({ pid: 7, ppid: 999 })] as never, 100).map((x) => x.p.pid)).toEqual([7]);
  });
  it('says memory and time in words, and checks the answer', () => {
    expect([null, 512, 2048, 3 * 1024 * 1024].map(memory)).toEqual(['', '512 KB', '2 MB', '3.0 GB']);
    expect([5, 90, 3700, 200_000].map(runFor)).toEqual(['5s', '1m', '1h 1m', '2d']);
    expect(isPrograms(answer())).toBe(true);
    expect(isPrograms({ root: 1, programs: [{}] })).toBe(false);
    expect(isPrograms(null)).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('the card', () => {
  beforeEach(() => { h.calls.length = 0; h.answer = answer(); h.stopError = null; useApp.setState({ sessions: [session] as never, projects: [] }); });
  afterEach(() => { cleanup(); useApp.setState({ sessions: [], projects: [] }); });
  const pick = async () => {
    wrap(createElement(ProgramsCard));
    expect(h.calls).toEqual([]); // nothing is read until a session is picked
    fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'S1' } });
    await waitFor(() => expect(document.querySelector('[data-table="session-programs"]')).toBeTruthy());
  };
  it('shows the tree, the badge, the tool-like note, and what it does not list', async () => {
    await pick();
    expect(h.calls[0].path).toBe('/api/session-programs?session=S1');
    expect(document.querySelector('[data-pid="100"]')?.textContent).toMatch(/claude \(the session's terminal\)/);
    expect(document.querySelector('[data-pid="100"] button')).toBeNull(); // the terminal has no Stop
    expect(document.querySelector('[data-badge="spinning"]')?.textContent).toMatch(/full core for its 12 minutes/);
    expect(document.querySelector('[data-pid="300"]')?.textContent).toMatch(/one of Claude's own tools/);
    expect(document.body.textContent).toMatch(/nohup or as a service has left it/);
  });
  it("an always-on desk session (the server's handsOff: true) says why its programs have no Stop; any other session does not", async () => {
    h.answer = { ...answer(), handsOff: true, programs: answer().programs.map((p) => ({ ...p, stoppable: false })) };
    await pick();
    expect(document.body.textContent).toMatch(/an always-on session: its programs are listed, never stopped from here/);
    cleanup();
    h.calls.length = 0;
    h.answer = { ...answer(), handsOff: false };
    await pick();
    expect(document.body.textContent).not.toMatch(/always-on sessions/);
  });
  it('Stop asks the program to quit, then Force stop shows beside it, and only then', async () => {
    await pick();
    expect(screen.queryByRole('button', { name: /Force stop/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop node 200' }));
    await waitFor(() => expect(h.calls.find((c) => c.method === 'POST')).toEqual({ path: '/api/session-programs/stop', method: 'POST', body: { session: 'S1', pid: 200, start: '20', comm: 'node', force: false, confirmTool: false } }));
    await waitFor(() => screen.getByRole('button', { name: 'Force stop node 200' }));
    expect(screen.getByRole('status').textContent).toMatch(/Asked node \(200\) to quit/);
    fireEvent.click(screen.getByRole('button', { name: 'Force stop node 200' }));
    await waitFor(() => expect(h.calls.filter((c) => c.method === 'POST')[1].body).toMatchObject({ pid: 200, force: true }));
  });
  it('Force stop goes from the card once the server has forgotten the Stop (refused, or past its 10 minutes)', async () => {
    await pick();
    fireEvent.click(screen.getByRole('button', { name: 'Stop node 200' }));
    await waitFor(() => screen.getByRole('button', { name: 'Force stop node 200' }));
    // The server refuses (CodeWorks restarted since the Stop): the button goes, so Stop is the one offered.
    h.stopError = { status: 409, message: 'Press Stop first.' };
    fireEvent.click(screen.getByRole('button', { name: 'Force stop node 200' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Press Stop first/));
    expect(screen.queryByRole('button', { name: 'Force stop node 200' })).toBeNull();
    // Past the server's window, the button goes too.
    h.stopError = null;
    fireEvent.click(screen.getByRole('button', { name: 'Stop cc1 210' }));
    await waitFor(() => screen.getByRole('button', { name: 'Force stop cc1 210' }));
    const later = Date.now() + 11 * 60_000;
    const spy = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Stop node 200' }));
      await waitFor(() => screen.getByRole('button', { name: 'Force stop node 200' }));
      spy.mockReturnValue(later + 11 * 60_000);
      fireEvent.click(screen.getByRole('button', { name: 'Stop npx 300' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Force stop node 200' })).toBeNull());
      expect(screen.queryByRole('button', { name: 'Force stop cc1 210' })).toBeNull();
    } finally { spy.mockRestore(); }
  });
  it('a tool-like program asks once more before it is stopped', async () => {
    h.stopError = { status: 409, message: "That looks like one of Claude's own tools.", code: 'confirm-tool' };
    await pick();
    fireEvent.click(screen.getByRole('button', { name: 'Stop npx 300' }));
    await waitFor(() => screen.getByRole('button', { name: 'Stop npx 300 anyway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop npx 300 anyway' }));
    await waitFor(() => expect(h.calls.filter((c) => c.method === 'POST')[1].body).toMatchObject({ pid: 300, confirmTool: true }));
  });
  it('a refusal is shown in the card, and a partial answer never throws', async () => {
    h.stopError = { status: 403, message: 'That program is not yours to stop.' };
    await pick();
    fireEvent.click(screen.getByRole('button', { name: 'Stop node 200' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/not yours to stop/));
    cleanup();
    h.answer = { odd: true };
    wrap(createElement(ProgramsCard));
    fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'S1' } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/shape this page does not know/));
  });
  it('passes the accessibility scan', async () => {
    const run = await drawAndScan(createElement(ProgramsCard));
    expect(run.why ?? '').toBe('');
    expect(run.checked).toBe(true);
    expect(run.problems).toEqual([]);
  }, 45_000);
});
