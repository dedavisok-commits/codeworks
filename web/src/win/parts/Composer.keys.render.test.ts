import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// The message box's keys, its typed "/" list, the History menu and the Commands popover (once checked by the 1.x
// e2e spec panels2.spec.ts). Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/win/parts/Composer.keys.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// Every request is recorded; `reply` answers it.
const calls: Array<{ path: string; body?: unknown }> = [];
let reply: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return reply(p); }) };
});
vi.mock('./MicButton', () => ({ default: () => null }));

const { default: Composer } = await import('./Composer');
const { useApp } = await import('../../store/app');

const COMMANDS = [
  // (The list matches descriptions too, so these descriptions avoid the prefixes the tests type.)
  { name: '/clear', description: 'Wipe the chat', source: 'builtin' },
  { name: '/compact', description: 'Shrink the chat', source: 'builtin' },
  { name: '/cost', description: 'Token usage', source: 'builtin' },
  { name: '/help', description: 'Show help', source: 'builtin' },
];

const session = { id: 'S1', tmux: 'cw-p-1', project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session })));
const box = () => screen.getByPlaceholderText(/Message Claude/) as HTMLTextAreaElement;
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
const inputs = () => calls.filter((c) => c.path === '/api/sessions/cw-p-1/input');
const options = () => screen.getAllByRole('option').map((o) => o.textContent ?? '');
const highlighted = () => screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')?.textContent ?? '';

beforeEach(() => {
  calls.length = 0;
  reply = (p) => (p.startsWith('/api/commands') ? { commands: COMMANDS } : p.endsWith('/input') ? { sent: true } : {});
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [], sessions: [], activeTmux: null, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); cleanup(); });

describe.skipIf(!reactDevBuild)('Enter and Shift+Enter in the message box', () => {
  it('Enter sends the message to the session and empties the box', async () => {
    show();
    type('hello Claude');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(inputs()).toHaveLength(1));
    expect(inputs()[0].body).toEqual({ text: 'hello Claude', submit: true });
    await waitFor(() => expect(box().value).toBe(''));
  });

  it('Shift+Enter does not send (the new line stays in the box)', async () => {
    show();
    type('first line');
    const ev = fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    expect(ev).toBe(true); // not prevented: the browser adds the new line
    await act(async () => { await Promise.resolve(); });
    expect(inputs()).toHaveLength(0);
    expect(box().value).toBe('first line');
  });
});

describe.skipIf(!reactDevBuild)('the "/" list typed in the message box', () => {
  it('typing "/" and a prefix shows a Commands list with only the matching commands', async () => {
    show();
    type('/c');
    const list = await screen.findByRole('listbox', { name: 'Commands' });
    expect(list).toBeTruthy();
    expect(options()).toHaveLength(3);
    expect(options()[0]).toContain('/clear');
    expect(options()[1]).toContain('/compact');
    expect(options()[2]).toContain('/cost');
    type('/co');
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(options()[0]).toContain('/compact');
    expect(options()[1]).toContain('/cost');
    expect(options().some((o) => o.includes('/help') || o.includes('/clear'))).toBe(false);
  });

  it('a prefix that matches no command shows no list, and emptying the box closes the list', async () => {
    show();
    type('/c');
    await screen.findByRole('listbox', { name: 'Commands' });
    type('/zzzz');
    expect(screen.queryByRole('listbox', { name: 'Commands' })).toBeNull();
    type('/c');
    await screen.findByRole('listbox', { name: 'Commands' });
    type('');
    expect(screen.queryByRole('listbox', { name: 'Commands' })).toBeNull();
  });

  it('ArrowDown and ArrowUp move the highlight through the list', async () => {
    show();
    type('/c');
    await screen.findByRole('listbox', { name: 'Commands' });
    expect(highlighted()).toContain('/clear');
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(highlighted()).toContain('/compact');
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(highlighted()).toContain('/cost');
    fireEvent.keyDown(box(), { key: 'ArrowDown' }); // stops at the last one
    expect(highlighted()).toContain('/cost');
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(highlighted()).toContain('/compact');
    expect(box().value).toBe('/c');
  });

  it('Tab puts the highlighted command into the box without sending it', async () => {
    show();
    type('/c');
    await screen.findByRole('listbox', { name: 'Commands' });
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'Tab' });
    expect(box().value).toBe('/compact ');
    await act(async () => { await Promise.resolve(); });
    expect(inputs()).toHaveLength(0);
  });

  it('Enter puts the highlighted command into the box without sending it', async () => {
    show();
    type('/c');
    await screen.findByRole('listbox', { name: 'Commands' });
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe('/cost ');
    await act(async () => { await Promise.resolve(); });
    expect(inputs()).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('the History menu', () => {
  it('a sent message is saved in the prompt history, and picking it from History puts it back in the box', async () => {
    show();
    type('remember this one');
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(box().value).toBe(''));
    expect(JSON.parse(localStorage.getItem('cw-prompt-history') ?? '[]')).toEqual(['remember this one']);

    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    const item = await screen.findByRole('menuitem', { name: 'remember this one' });
    fireEvent.click(item);
    await waitFor(() => expect(box().value).toBe('remember this one'));
    expect(inputs()).toHaveLength(1); // put back, not sent again
  });
});

describe.skipIf(!reactDevBuild)('the Commands popover in the toolbar', () => {
  it('opens with its filter box and closes on Escape', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: /^Commands/ }));
    const filter = await screen.findByPlaceholderText('Filter commands and skills…');
    await screen.findByText('/compact');
    fireEvent.keyDown(filter, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByPlaceholderText('Filter commands and skills…')).toBeNull());
  });
});
