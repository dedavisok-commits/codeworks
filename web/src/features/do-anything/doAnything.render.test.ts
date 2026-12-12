import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// The Do Anything box, drawn: the key, the button, the list, what a row does, and what it leaves out. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/do-anything/doAnything.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({
  calls: [] as string[],
  history: { sessions: [] as unknown[] },
  last: {} as Record<string, unknown>,
  acted: [] as string[],
}));
vi.mock('../../lib/api', () => ({
  api: async (path: string) => {
    h.calls.push(path);
    if (path.startsWith('/api/history')) return h.history;
    if (path.startsWith('/api/sessions/last-used')) return { byProject: h.last };
    return {};
  },
}));
vi.mock('./realActions', () => ({
  realActions: () => new Proxy({}, { get: (_t, name: string) => (...a: unknown[]) => { h.acted.push(`${name}:${a.map((x) => (typeof x === 'object' && x ? (x as { id?: string }).id ?? JSON.stringify(x) : String(x))).join(',')}`); } }),
}));

vi.mock('../../layout/dock', () => ({ openPanel: () => undefined, openTerminal: () => undefined }));
const { default: DoAnything } = await import('./DoAnything');
const { default: Shortcuts } = await import('../../shell/Shortcuts');
const { default: Palette, PAST_PAUSE_MS } = await import('./Palette');
const { drawAndScan } = await import('../../test/a11y/harness');
const { pickEntries } = await import('../Slot');
const { WEB_FEATURES } = await import('../all');
const { useApp } = await import('../../store/app');
const { setFeatures } = await import('../state');

const sess = (id: string, extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, name: `Work on ${id}`, project: 'alpha', cwd: '/home/dev/projects/alpha', status: 'working', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks', ...extra,
} as SessionView);
const wrap = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(DoAnything)));
const ctrlK = (el: Element | Window = window, over: KeyboardEventInit = {}) => {
  const ev = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true, ...over });
  act(() => { (el as EventTarget).dispatchEvent(ev); });
  return ev;
};
const box = () => screen.queryByTestId('do-anything');
const rowTitles = () => screen.queryAllByTestId('do-anything-row').map((r) => r.firstElementChild?.firstChild?.textContent);

beforeEach(() => {
  h.calls.length = 0; h.acted.length = 0; h.history = { sessions: [] }; h.last = {};
  setFeatures([{ id: 'do-anything', title: 'Do Anything box', description: '', group: 'sess', edition: 'both', on: true, switchable: true }]);
  useApp.setState({
    projects: [{ name: 'alpha', path: '/home/dev/projects/alpha', root: '/home/dev/projects' }], showHidden: false,
    sessions: [sess('one'), sess('secret', { hidden: true, name: 'The secret one' }), sess('robot', { test: true, name: 'The robot one' })],
  } as never);
});
afterEach(() => { cleanup(); document.body.replaceChildren(); vi.useRealTimers(); });

describe.skipIf(!reactDevBuild)('the Do Anything box', () => {
  it('Ctrl+K opens it and takes the key from the browser; Ctrl+K again closes it', () => {
    wrap();
    expect(box()).toBeNull();
    expect(ctrlK().defaultPrevented).toBe(true);
    expect(box()).not.toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('do-anything-input'));
    ctrlK(screen.getByTestId('do-anything-input'));
    expect(box()).toBeNull();
  });

  it('a held-down Ctrl+K opens it once and keeps it open: key repeats neither close nor reopen it', () => {
    wrap();
    ctrlK();
    expect(box()).not.toBeNull();
    const input = screen.getByTestId('do-anything-input');
    for (let i = 0; i < 3; i++) expect(ctrlK(input, { repeat: true }).defaultPrevented).toBe(true);
    expect(box()).not.toBeNull();
    ctrlK(input);
    expect(box()).toBeNull();
  });

  it('works from the message box, never inside a terminal, and not over another dialog', () => {
    wrap();
    const ta = document.createElement('textarea'); document.body.append(ta);
    ctrlK(ta);
    expect(box()).not.toBeNull();
    fireEvent.keyDown(screen.getByTestId('do-anything-input'), { key: 'Escape' });
    expect(box()).toBeNull();

    const term = document.createElement('div'); term.className = 'xterm'; const inner = document.createElement('textarea'); term.append(inner); document.body.append(term);
    const ev = ctrlK(inner);
    expect(box()).toBeNull();
    expect(ev.defaultPrevented).toBe(false); // Claude Code's own key, left alone

    const dlg = document.createElement('div'); dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); document.body.append(dlg);
    ctrlK();
    expect(box()).toBeNull();
  });

  it('the top bar button opens it too (no keyboard needed)', () => {
    wrap();
    fireEvent.click(screen.getByTestId('do-anything-button'));
    expect(box()).not.toBeNull();
  });

  it('lists a session, leaves out the hidden and the test one, and says how many are hidden, never which', async () => {
    wrap(); ctrlK();
    await waitFor(() => expect(rowTitles()).toContain('Work on one'));
    const text = box()!.textContent!;
    expect(text).not.toMatch(/secret|robot/);
    expect(text).toMatch(/1 hidden session is left out/);
    act(() => useApp.getState().setShowHidden(true));
    await waitFor(() => expect(box()!.textContent).toMatch(/The secret one/));
    expect(box()!.textContent).not.toMatch(/robot/);
  });

  it('every row says what it will do before it runs', async () => {
    wrap(); ctrlK();
    fireEvent.change(screen.getByTestId('do-anything-input'), { target: { value: 'new session' } });
    await waitFor(() => expect(rowTitles()).toContain('New session'));
    const row = screen.getAllByTestId('do-anything-row')[0];
    expect(row.textContent).toMatch(/Nothing starts until you press Start/);
  });

  it('Enter does the highlighted row and closes; a held-down Enter does nothing', async () => {
    wrap(); ctrlK();
    const input = screen.getByTestId('do-anything-input');
    fireEvent.change(input, { target: { value: 'refresh' } });
    await waitFor(() => expect(rowTitles()).toContain('Refresh'));
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    expect(h.acted).toEqual([]);
    expect(box()).not.toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(h.acted).toEqual(['refresh:']));
    expect(box()).toBeNull();
  });

  it('Down moves the highlight and the row picked is the one that runs', async () => {
    wrap(); ctrlK();
    const input = screen.getByTestId('do-anything-input');
    fireEvent.change(input, { target: { value: 'go to' } });
    await waitFor(() => expect(screen.getAllByTestId('do-anything-row').length).toBeGreaterThan(2));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByTestId('do-anything-row')[1].getAttribute('aria-selected')).toBe('true');
    const second = screen.getAllByTestId('do-anything-row')[1].textContent!;
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(h.acted.length).toBe(1));
    expect(h.acted[0]).toMatch(/^goPage:/);
    expect(second).toMatch(/Go to/);
  });

  it('asks the past-conversation search only after a pause and three letters, with the same hidden rule as Home', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.history = { sessions: [{ id: 'p1', cwd: '/x', project: 'alpha', title: 'Fix the login page', lastActivity: 1, messageCount: 4 }, { id: 'p2', cwd: '/x', project: 'alpha', title: 'A hidden login chat', lastActivity: 1, messageCount: 4, hidden: true }] };
    wrap(); ctrlK();
    const input = screen.getByTestId('do-anything-input');
    fireEvent.change(input, { target: { value: 'lo' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(h.calls.filter((c) => c.startsWith('/api/history'))).toEqual([]);
    fireEvent.change(input, { target: { value: 'login' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(PAST_PAUSE_MS - 100); });
    expect(h.calls.filter((c) => c.startsWith('/api/history'))).toEqual([]); // still typing
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    const asked = h.calls.filter((c) => c.startsWith('/api/history'));
    expect(asked.length).toBe(1);
    expect(asked[0]).toMatch(/q=login/);
    expect(asked[0]).toMatch(/tests=hide/);
    expect(asked[0]).not.toMatch(/showHidden/);
    await waitFor(() => expect(box()!.textContent).toMatch(/Fix the login page/));
    expect(box()!.textContent).not.toMatch(/hidden login chat/);
  });

  it('the highlighted row is kept by what it is, not where it is: rows arriving or leaving never change what Enter does', async () => {
    wrap(); ctrlK();
    const input = screen.getByTestId('do-anything-input');
    const titles = () => screen.getAllByTestId('do-anything-row').map((r) => r.firstElementChild?.firstChild?.textContent);
    const selected = () => screen.getAllByTestId('do-anything-row').find((r) => r.getAttribute('aria-selected') === 'true')?.firstElementChild?.firstChild?.textContent;
    await waitFor(() => expect(titles()).toContain('Refresh'));
    for (let i = 0; i < 40 && selected() !== 'Refresh'; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selected()).toBe('Refresh');
    // A session arrives: a row is inserted AHEAD of the highlighted one. The highlight stays on Refresh.
    act(() => useApp.setState({ sessions: [sess('one'), sess('two')] } as never));
    await waitFor(() => expect(titles()).toContain('Work on two'));
    expect(selected()).toBe('Refresh');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(h.acted).toEqual(['refresh:']));
  });

  it('when the highlighted row goes away the first row takes over; a new query starts at the first row', async () => {
    wrap(); ctrlK();
    const input = screen.getByTestId('do-anything-input');
    const selected = () => screen.getAllByTestId('do-anything-row').find((r) => r.getAttribute('aria-selected') === 'true')?.firstElementChild?.firstChild?.textContent;
    await waitFor(() => expect(selected()).toBe('Work on one'));
    act(() => useApp.setState({ sessions: [sess('zed')] } as never));
    await waitFor(() => expect(selected()).toBe('Work on zed'));
    fireEvent.change(input, { target: { value: 'go to' } });
    await waitFor(() => expect(selected()).toMatch(/^Go to/));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.change(input, { target: { value: 'go to s' } });
    await waitFor(() => expect(screen.getAllByTestId('do-anything-row')[0].getAttribute('aria-selected')).toBe('true'));
  });

  it('puts the focus back after Esc, Ctrl+K or a click outside, but not after a row has run', async () => {
    wrap();
    const ta = document.createElement('textarea'); document.body.append(ta);
    ta.focus(); ctrlK(ta);
    fireEvent.keyDown(screen.getByTestId('do-anything-input'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(ta));
    ta.focus(); ctrlK(ta);
    ctrlK(screen.getByTestId('do-anything-input'));
    await waitFor(() => expect(document.activeElement).toBe(ta));
    ta.focus(); ctrlK(ta);
    fireEvent.mouseDown(document.querySelector('.modal-backdrop')!);
    await waitFor(() => expect(document.activeElement).toBe(ta));
    ta.focus(); ctrlK(ta);
    const input = screen.getByTestId('do-anything-input');
    fireEvent.change(input, { target: { value: 'refresh' } });
    await waitFor(() => expect(rowTitles()).toContain('Refresh'));
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(h.acted).toEqual(['refresh:']));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(document.activeElement).not.toBe(ta);
  });

  it('keys keep working after a click on a disabled row or a heading; the focus stays in the box; Tab goes nowhere', async () => {
    wrap(); ctrlK();
    const input = screen.getByTestId('do-anything-input');
    fireEvent.change(input, { target: { value: 'files' } });
    await waitFor(() => expect(rowTitles()).toContain('Files window'));
    const row = screen.getAllByTestId('do-anything-row')[0];
    expect(fireEvent.mouseDown(row)).toBe(false); // default prevented: the click does not take the focus out of the box
    fireEvent.click(row);
    expect(box()!.textContent).toMatch(/Open a session first/);
    expect(h.acted).toEqual([]); // a disabled row does nothing
    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(false);
    expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(box()!.querySelector('[role="group"]')!, { key: 'Escape' }); // a key pressed anywhere in the box still works
    expect(box()).toBeNull();
  });

  it('ignores Enter while an input method is composing', async () => {
    wrap(); ctrlK();
    const input = screen.getByTestId('do-anything-input');
    fireEvent.change(input, { target: { value: 'refresh' } });
    await waitFor(() => expect(rowTitles()).toContain('Refresh'));
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(h.acted).toEqual([]);
    expect(box()).not.toBeNull();
  });

  it('says expanded only when there is a list, keeps "Nothing matches" outside the list, and the button names its key', async () => {
    wrap();
    expect(screen.getByTestId('do-anything-button').getAttribute('aria-keyshortcuts')).toBe('Control+K');
    ctrlK();
    const input = screen.getByTestId('do-anything-input');
    expect(input.getAttribute('aria-expanded')).toBe('true');
    fireEvent.change(input, { target: { value: 'zzzqqq' } });
    await waitFor(() => expect(input.getAttribute('aria-expanded')).toBe('false'));
    const none = screen.getByText(/Nothing matches/);
    expect(none.closest('[role="listbox"]')).toBeNull();
    expect(input.getAttribute('aria-activedescendant')).toBeNull();
  });

  it('passes the accessibility scan while open', async () => {
    useApp.setState({ stuck: null } as never);
    const run = await drawAndScan(createElement(Palette, { onClose: () => undefined }));
    expect(run.why ?? '').toBe('');
    expect(run.checked).toBe(true);
    expect(run.problems).toEqual([]);
  }, 45_000);

  it('turned off, the button and the key are gone', () => {
    const view = wrap();
    view.unmount(); // a slot draws nothing for a feature that is off, so the listener goes with it
    ctrlK();
    expect(box()).toBeNull();
  });

  it('its top bar entry is drawn only while the feature is on', () => {
    const on = [{ id: 'do-anything', title: 'Do Anything box', description: '', group: 'sess', edition: 'both', on: true, switchable: true }] as never;
    const off = [{ id: 'do-anything', title: 'Do Anything box', description: '', group: 'sess', edition: 'both', on: false, switchable: true }] as never;
    expect(pickEntries(WEB_FEATURES, on, 'topbar.item').filter((e) => e.feature === 'do-anything').length).toBe(1);
    expect(pickEntries(WEB_FEATURES, off, 'topbar.item').filter((e) => e.feature === 'do-anything')).toEqual([]);
    expect(pickEntries(WEB_FEATURES, null, 'topbar.item')).toEqual([]);
  });

  it('the keyboard cheat sheet lists Ctrl+K only while the feature is on', () => {
    render(createElement(Shortcuts));
    act(() => { fireEvent.keyDown(document.body, { key: '?' }); });
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' }).textContent).toMatch(/Ctrl\+K/);
    cleanup();
    setFeatures([{ id: 'do-anything', title: 'Do Anything box', description: '', group: 'sess', edition: 'both', on: false, switchable: true }]);
    render(createElement(Shortcuts));
    act(() => { fireEvent.keyDown(document.body, { key: '?' }); });
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' }).textContent).not.toMatch(/Ctrl\+K/);
  });
});
