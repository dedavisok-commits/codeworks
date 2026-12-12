import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { UpNextJob, UpNextList } from './upNext';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/UpNext.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
let handler: (path: string, opts: { method?: string; body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { method?: string; body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { CopyButton: ({ text, title }: { text: string; title?: string }) => h('button', { 'data-copy': text, title }, 'Copy') };
});

const { ApiError } = await import('../../lib/api');
const { default: UpNextView } = await import('./UpNext');
const { useApp } = await import('../../store/app');

const LIST = '/api/sessions/S1/up-next';
const SESSION = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'working', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const today = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
const J = (o: Partial<UpNextJob> = {}): UpNextJob => ({ id: 'j1', text: 'Run the tests', addedAt: today(9, 0), status: 'waiting', paused: false, ...o });

let data: UpNextList;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const view = (over: Partial<SessionView> = {}) => render(wrap(createElement(UpNextView, { session: { ...SESSION, ...over } })));
const box = () => screen.getAllByRole('textbox', { name: 'The job' })[0] as HTMLTextAreaElement;
const card = (jid: string) => screen.getAllByTestId('up-next-job').find((c) => c.dataset.jid === jid)!;
const writes = () => calls.filter((c) => c.body !== undefined || c.method === 'DELETE');

beforeEach(() => {
  calls.length = 0;
  data = { list: [], hold: null, fiveHourReset: null };
  handler = (p, o) => (p === LIST && !o.body && !o.method ? data : { job: {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ events: [] });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Up next window', () => {
  it("a session CodeWorks didn't start says so, and nothing can be added", async () => {
    data = { list: null, reason: 'not-codeworks', hold: null, fiveHourReset: null };
    view();
    expect((await screen.findByTestId('up-next-unavailable')).textContent).toContain('Up next works in sessions CodeWorks started.');
    expect(box().disabled).toBe(true);
  });

  it('a session on another box says Up next is not there yet', async () => {
    data = { list: null, reason: 'other-box', hold: null, fiveHourReset: null };
    view();
    expect((await screen.findByTestId('up-next-other-box')).textContent).toContain("Up next isn't available for sessions on");
  });

  it('adds a job with Enter, as soon as the session is free', async () => {
    view();
    await screen.findByText('No jobs lined up.');
    fireEvent.change(box(), { target: { value: '  Then update the README  ' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(writes()).toEqual([{ path: LIST, body: { text: 'Then update the README', wait: null } }]));
    await waitFor(() => expect(box().value).toBe(''));
  });

  it('adds a job that waits for a set time, or for the 5-hour reset once it is known', async () => {
    data = { list: [], hold: null, fiveHourReset: today(15, 30) };
    view();
    await screen.findByText('No jobs lined up.');
    const when = screen.getByRole('combobox', { name: 'When it goes' }) as HTMLSelectElement;
    expect(within(when).getByRole('option', { name: 'after the 5-hour limit resets (3:30 PM)' })).toBeTruthy();
    fireEvent.change(when, { target: { value: 'reset' } });
    fireEvent.change(box(), { target: { value: 'after the reset' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(writes().at(-1)).toEqual({ path: LIST, body: { text: 'after the reset', wait: { kind: 'reset' } } }));
    fireEvent.change(when, { target: { value: 'time' } });
    const field = screen.getByLabelText('Time it goes') as HTMLInputElement;
    fireEvent.change(field, { target: { value: '2030-01-02T18:00' } });
    fireEvent.change(box(), { target: { value: 'at six' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(writes().at(-1)).toEqual({ path: LIST, body: { text: 'at six', wait: { kind: 'time', at: new Date('2030-01-02T18:00').getTime() } } }));
  });

  it('with no 5-hour limit on the plan the reset choice says so, and it is back when a 5-hour reset is read', async () => {
    data = { list: [], hold: null, fiveHourReset: null, noFiveHour: true };
    view();
    await screen.findByText('No jobs lined up.');
    const opt = screen.getByRole('option', { name: 'after the 5-hour limit resets (your plan has no 5-hour limit)' }) as HTMLOptionElement;
    expect(opt.disabled).toBe(true);
  });

  it("the reset choice is greyed out while CodeWorks doesn't know when it is", async () => {
    view();
    await screen.findByText('No jobs lined up.');
    const opt = screen.getByRole('option', { name: 'after the 5-hour limit resets (not known yet)' }) as HTMLOptionElement;
    expect(opt.disabled).toBe(true);
  });

  it('lists the jobs in order with why the next one waits, and moves, pauses, edits and deletes them', async () => {
    data = { list: [J({ id: 'j1' }), J({ id: 'j2', text: 'Second', paused: true }), J({ id: 'j3', text: 'Third', wait: { kind: 'time', at: today(18, 0) } })], hold: { code: 'working', job: 'j1' }, fiveHourReset: null };
    view();
    expect((await screen.findByTestId('up-next-hold')).textContent).toBe("Waiting for Claude's turn to end.");
    expect(screen.getAllByTestId('up-next-job').map((c) => c.dataset.jid)).toEqual(['j1', 'j2', 'j3']);
    expect(within(card('j2')).getByText('Paused')).toBeTruthy();
    expect(within(card('j3')).getByTestId('up-next-wait').textContent).toBe('Waits until 6:00 PM');
    expect((within(card('j1')).getByRole('button', { name: 'Move up' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(card('j3')).getByRole('button', { name: 'Move down' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(card('j3')).getByRole('button', { name: 'Move up' }));
    await waitFor(() => expect(writes().at(-1)).toEqual({ path: `${LIST}/j3/move`, body: { to: 1 } }));
    fireEvent.click(within(card('j2')).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(writes().at(-1)).toEqual({ path: `${LIST}/j2/pause`, body: { paused: false } }));
    fireEvent.click(within(card('j1')).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(writes().at(-1)).toEqual({ path: `${LIST}/j1/pause`, body: { paused: true } }));
    fireEvent.click(within(card('j1')).getByRole('button', { name: 'Edit' }));
    const edit = within(card('j1')).getByRole('textbox', { name: 'The job' }) as HTMLTextAreaElement;
    expect(edit.value).toBe('Run the tests');
    fireEvent.change(edit, { target: { value: 'Run all the tests' } });
    fireEvent.click(within(card('j1')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes().at(-1)).toEqual({ path: `${LIST}/j1`, method: 'PUT', body: { text: 'Run all the tests', wait: null } }));
    fireEvent.click(within(card('j3')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(writes().at(-1)).toMatchObject({ path: `${LIST}/j3`, method: 'DELETE' }));
  });

  it("a job that didn't send says why and offers Try again; sent ones fold away with their time", async () => {
    data = { list: [J({ id: 'j1', status: 'sent', sentAt: today(14, 5) }), J({ id: 'j2', status: 'failed', error: "It's in Claude's input line but didn't send." })], hold: { code: 'failed', job: 'j2' }, fiveHourReset: null };
    view();
    expect((await screen.findByTestId('up-next-hold')).textContent).toBe("j2 didn't send. Try it again or delete it; nothing else goes until then.");
    expect(within(card('j2')).getByTestId('up-next-failed').textContent).toContain("didn't send");
    expect(within(card('j2')).queryByRole('button', { name: 'Edit' })).toBeNull();
    fireEvent.click(within(card('j2')).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(writes().at(-1)).toEqual({ path: `${LIST}/j2/retry`, body: {} }));
    expect(screen.queryByTestId('up-next-sent')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show sent (1)' }));
    expect(within(screen.getByTestId('up-next-sent')).getByText('Sent 2:05 PM')).toBeTruthy();
  });

  it('jobs paused because the session ended say so, and Resume lets one go', async () => {
    data = { list: [J({ id: 'j1', paused: true, pausedWhy: 'ended' }), J({ id: 'j2', text: 'Mine', paused: true })], hold: { code: 'ended' }, fiveHourReset: null };
    view();
    expect((await screen.findByTestId('up-next-hold')).textContent).toMatch(/^The session ended, so its jobs were paused/);
    expect(within(card('j1')).getByTestId('up-next-paused-why').textContent).toBe('Paused: the session ended. Press Resume to send it once the session runs.');
    expect(within(card('j2')).queryByTestId('up-next-paused-why')).toBeNull(); // paused by the owner himself
    fireEvent.click(within(card('j1')).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(writes().at(-1)).toEqual({ path: `${LIST}/j1/pause`, body: { paused: false } }));
  });

  it('names the checklist step that waits on the owner, and says when CodeWorks cannot hear the session', async () => {
    data = { list: [J()], hold: { code: 'checklist-owner', count: 2, text: 'Test the build on the phone', job: 'j1' }, fiveHourReset: null };
    const v = view();
    expect((await screen.findByTestId('up-next-hold')).textContent).toContain('the checklist step "Test the build on the phone" is yours (Who: the owner)');
    v.unmount();
    data = { list: [J()], hold: { code: 'not-heard', text: 'No hooks for 4 min while the bridge keeps calling.', job: 'j1' }, fiveHourReset: null };
    view();
    expect((await screen.findByTestId('up-next-hold')).textContent).toContain("CodeWorks can't hear this session properly (No hooks for 4 min while the bridge keeps calling)");
  });

  it("says Ready when nothing is in the way, and shows the server's refusal", async () => {
    data = { list: [J()], hold: null, fiveHourReset: null };
    handler = (p, o) => {
      if (p === LIST && !o.body && !o.method) return data;
      throw new ApiError(409, '50 jobs are already waiting. Let some go first.');
    };
    view();
    expect((await screen.findByTestId('up-next-hold')).textContent).toBe('Ready: the next job goes within a few seconds.');
    fireEvent.change(box(), { target: { value: 'one more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect((await screen.findByTestId('up-next-error')).textContent).toBe('50 jobs are already waiting. Let some go first.');
  });
});
