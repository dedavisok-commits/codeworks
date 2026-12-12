import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import { asleepTitle, idleProblem, memoryProblem } from './text';

// Sleep's web parts: the Home row's Sleep (says what it will do first) and Wake, the pin, the tab mark, the Conversation strip
// and the Settings card.   cd web && NODE_ENV=test npx vitest run src/features/sleep
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; body?: unknown }>, status: null as unknown, fail: '' }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string, opts?: { body?: unknown }) => {
      calls.list.push({ path, body: opts?.body });
      if (calls.fail && opts?.body) throw new Error(calls.fail);
      if (path.startsWith('/api/sleep/pin')) return { ok: true, pinned: [(opts?.body as { id: string }).id] };
      if (path.startsWith('/api/sleep/wake')) return { ok: true, tmux: 'cw-x-2' };
      if (path.startsWith('/api/sleep/now')) return { ok: true };
      return calls.status;
    }),
  };
});

const { default: HomeRow } = await import('./HomeRow');
const { default: TabBadge } = await import('./TabBadge');
const { default: Strip } = await import('./Strip');
const { default: SettingsCard } = await import('./SettingsCard');
const { feature } = await import('./index');

const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const RUNNING = { id: 'S1', tmux: 'cw-x-1', project: 'x', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const ASLEEP = { ...RUNNING, tmux: undefined, status: 'done', asleep: { at: 1_700_000_000_000 } } as unknown as SessionView;
const STATUS = (session?: unknown) => ({ settings: { auto: false, idleMinutes: 30, memoryUnderPercent: null }, asleep: [], pinned: [], waitingToWake: [], wakeCost: 'x', ...(session ? { session } : {}) });

beforeEach(() => { calls.list = []; calls.status = STATUS(); calls.fail = ''; });
afterEach(cleanup);

describe('Home row', () => {
  it('a running session: Sleep asks the server what will happen and shows it before anything closes', async () => {
    calls.status = STATUS({ id: 'S1', label: 'x', canSleep: true, text: 'Sleep x? This closes Claude Code in it' });
    render(wrap(createElement(HomeRow, { session: RUNNING })));
    fireEvent.click(await screen.findByTestId('sleep-now'));
    expect(await screen.findByText(/closes Claude Code in it/)).toBeTruthy();
    expect(calls.list.some((c) => c.path === '/api/sleep/now')).toBe(false);
    fireEvent.click(screen.getByTestId('sleep-confirm-yes'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/sleep/now' && (c.body as { id: string }).id === 'S1')).toBe(true));
  });

  it('a session that has to stay awake shows why, with no Sleep now button', async () => {
    calls.status = STATUS({ id: 'S1', label: 'x', canSleep: false, why: 'pinned', text: 'Not now: it is pinned awake.' });
    render(wrap(createElement(HomeRow, { session: RUNNING })));
    fireEvent.click(await screen.findByTestId('sleep-now'));
    expect(await screen.findByText('Not now: it is pinned awake.')).toBeTruthy();
    expect(screen.queryByTestId('sleep-confirm-yes')).toBeNull();
  });

  it('the pin toggles through the server', async () => {
    render(wrap(createElement(HomeRow, { session: RUNNING })));
    fireEvent.click(await screen.findByTestId('sleep-pin'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/sleep/pin' && (c.body as { pinned: boolean }).pinned === true)).toBe(true));
  });

  it('a sleeping session shows Asleep and a Wake button; an error is shown in words', async () => {
    render(wrap(createElement(HomeRow, { session: ASLEEP })));
    expect(screen.getByTestId('sleep-badge').textContent).toBe('Asleep');
    calls.fail = 'tmux said no';
    fireEvent.click(screen.getByTestId('sleep-wake'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    calls.fail = '';
    fireEvent.click(screen.getByTestId('sleep-wake'));
    await waitFor(() => expect(calls.list.filter((c) => c.path === '/api/sleep/wake').length).toBe(2));
  });

  it('a session on another box, or an ended one, gets nothing', () => {
    const { container, rerender } = render(wrap(createElement(HomeRow, { session: { ...RUNNING, host: 'box1' } as SessionView })));
    expect(container.textContent).toBe('');
    rerender(wrap(createElement(HomeRow, { session: { ...RUNNING, tmux: undefined, status: 'done' } as unknown as SessionView })));
    expect(container.textContent).toBe('');
  });
});

describe('the tab mark and the Conversation strip', () => {
  it('the tab says Asleep only for a sleeping session', () => {
    const a = render(wrap(createElement(TabBadge, { session: ASLEEP })));
    expect(a.getByTestId('sleep-tab').textContent).toMatch(/Asleep/);
    cleanup();
    const b = render(wrap(createElement(TabBadge, { session: RUNNING })));
    expect(b.container.textContent).toBe('');
  });

  it('the strip wakes it, or wakes and sends a message, and says what a wake costs', async () => {
    render(wrap(createElement(Strip, { session: ASLEEP })));
    expect(screen.getByText(/re-reads the whole conversation once/)).toBeTruthy();
    expect((screen.getByTestId('sleep-strip-send') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('sleep-strip-wake'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/sleep/wake' && (c.body as { text?: string }).text === undefined)).toBe(true));
    fireEvent.change(screen.getByTestId('sleep-message'), { target: { value: 'carry on' } });
    fireEvent.click(screen.getByTestId('sleep-strip-send'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/sleep/wake' && (c.body as { text?: string }).text === 'carry on')).toBe(true));
  });

  it('says a due job is waiting for the person when the server says so', async () => {
    calls.status = { ...STATUS(), waitingToWake: ['S1'] };
    render(wrap(createElement(Strip, { session: ASLEEP })));
    expect(await screen.findByTestId('sleep-strip-waiting')).toBeTruthy();
    cleanup();
    render(wrap(createElement(HomeRow, { session: ASLEEP })));
    expect(await screen.findByTestId('sleep-waiting')).toBeTruthy();
  });

  it('a partial or empty /api/sleep answer never makes a part throw', async () => {
    calls.status = {};
    const asleepOne = render(wrap(createElement(HomeRow, { session: ASLEEP })));
    expect(asleepOne.getByTestId('sleep-badge')).toBeTruthy();
    cleanup();
    render(wrap(createElement(Strip, { session: ASLEEP })));
    expect(screen.getByTestId('sleep-strip')).toBeTruthy();
    cleanup();
    calls.status = null;
    render(wrap(createElement(HomeRow, { session: RUNNING })));
    expect(await screen.findByTestId('sleep-pin')).toBeTruthy();
  });

  it('shows nothing for a session that runs', () => {
    const { container } = render(wrap(createElement(Strip, { session: RUNNING })));
    expect(container.textContent).toBe('');
  });
});

describe('Settings card', () => {
  it('the timer starts off; saving sends the whole value, and bad numbers cannot be saved', async () => {
    const saved: unknown[] = [];
    const save = async (v: unknown) => { saved.push(v); return null; };
    render(wrap(createElement(SettingsCard, { value: { auto: false, idleMinutes: 30, memoryUnderPercent: null }, save })));
    expect((screen.getByTestId('sleep-auto') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId('sleep-auto'));
    fireEvent.change(screen.getByTestId('sleep-idle'), { target: { value: '45' } });
    fireEvent.change(screen.getByTestId('sleep-memory'), { target: { value: '15' } });
    fireEvent.click(screen.getByTestId('sleep-save'));
    await waitFor(() => expect(saved).toEqual([{ auto: true, idleMinutes: 45, memoryUnderPercent: 15 }]));
    fireEvent.change(screen.getByTestId('sleep-idle'), { target: { value: '2' } });
    expect((screen.getByTestId('sleep-save') as HTMLButtonElement).disabled).toBe(true);
  });
  it('shows the server\'s plain error', async () => {
    render(wrap(createElement(SettingsCard, { value: undefined, save: async () => 'The idle time is wrong.' })));
    fireEvent.click(screen.getByTestId('sleep-save'));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('words and the feature declaration', () => {
  it('validates the numbers in plain words', () => {
    expect(idleProblem('30')).toBeNull();
    expect(idleProblem('4')).toMatch(/5 to 1440/);
    expect(idleProblem('')).toMatch(/5 to 1440/);
    expect(memoryProblem('')).toBeNull();
    expect(memoryProblem('91')).toMatch(/1 to 90/);
    expect(asleepTitle(1, true)).toMatch(/timer put it to sleep/);
  });
  it('plugs into the four slots', () => {
    expect(feature.id).toBe('sleep');
    expect(feature.slots?.map((s) => s.slot).sort()).toEqual(['conversation.strip', 'home.sessionRow', 'settings.card', 'worksheet.tab']);
  });
});
