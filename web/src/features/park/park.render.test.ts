import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { askNote, fileText, stateText } from './text';
import { pausedText } from '../../win/parts/upNext';

// Park the fleet's Home card: the sheet says who is asked and who is left alone, what it spends, and only the press sends.
//   cd web && NODE_ENV=test npx vitest run src/features/park
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; body?: unknown }>, answer: null as unknown }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string, opts?: { body?: unknown }) => { calls.list.push({ path, body: opts?.body }); return opts?.body !== undefined ? { ok: true } : calls.answer; }) };
});
const { default: ParkCard } = await import('./ParkCard');
const { feature } = await import('./index');
const { clean } = await import('./usePark');
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const cand = (o: Record<string, unknown> = {}) => ({ id: 'A', label: 'alpha', project: 'shop', folder: '/p', status: 'working', repo: true, changed: 3, commit: true, commitWhy: null, mates: [], ...o });
const answer = (ask: unknown[], leave: unknown[] = [], state: unknown = null) => ({ picked: { ask, leave }, counts: { ask: ask.length, leave: leave.length }, state, gapSeconds: 10 });

beforeEach(() => { calls.list = []; calls.answer = answer([]); });
afterEach(cleanup);

describe('the Park card', () => {
  it('draws nothing when there is nothing to park and nothing parked', async () => {
    const { container } = render(wrap(createElement(ParkCard)));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    expect(container.textContent).toBe('');
  });

  it('the sheet lists who is asked (with git notes) and who is left alone and why, and says what it spends; only the press sends', async () => {
    calls.answer = answer([cand(), cand({ id: 'B', label: 'beta', repo: false, changed: null, commit: false, commitWhy: 'The folder is not a git repository, so only a handoff is asked for.' })], [{ id: 'C', label: 'gamma', project: 'shop', why: 'needs-you', text: 'It is waiting for your answer, so a request would never reach it.' }]);
    render(wrap(createElement(ParkCard)));
    fireEvent.click(await screen.findByTestId('park-open'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/park?sheet=1')).toBe(true)); // the list and its git facts come with the sheet, not with the poll
    const sheet = await screen.findByTestId('park-sheet');
    expect(sheet.textContent).toMatch(/spends a turn of usage in every session/);
    expect(sheet.textContent).toMatch(/3 files changed\. It will be asked to commit them on a branch of its own/);
    expect(sheet.textContent).toMatch(/not a git repository/);
    expect(screen.getByTestId('park-left').textContent).toMatch(/gamma: It is waiting for your answer/);
    expect(calls.list.some((c) => c.path === '/api/park/start')).toBe(false);
    fireEvent.click(screen.getByLabelText('Park beta'));
    fireEvent.click(screen.getByTestId('park-go'));
    await waitFor(() => expect(calls.list.find((c) => c.path === '/api/park/start')?.body).toEqual({ ids: ['A'], hidden: false }));
  });

  it('shows each session\'s state: the file as found, a straggler with Skip, and Bring back', async () => {
    const rows = {
      A: { id: 'A', label: 'alpha', project: 'shop', state: 'parked', file: '/f', commitBranch: 'park/a', found: { bytes: 4096, at: Date.now() }, addedAt: 1 },
      B: { id: 'B', label: 'beta', project: 'shop', state: 'waiting', file: '/g', commitBranch: null, addedAt: 1 },
      C: { id: 'C', label: 'gamma', project: 'shop', state: 'parked', file: '/h', commitBranch: null, found: null, addedAt: 1 },
    };
    calls.answer = answer([], [], { at: 1, rows, slow: ['B'], returning: false });
    render(wrap(createElement(ParkCard)));
    expect((await screen.findAllByTestId('park-row')).length).toBe(3);
    expect(screen.getAllByTestId('park-file')[0].textContent).toMatch(/handoff file 4 KB.*asked to commit on park\/a/);
    expect(screen.getAllByTestId('park-file')[1].textContent).toMatch(/no handoff file found/);
    expect(screen.getByTestId('park-slow').textContent).toMatch(/Wait, skip it/);
    fireEvent.click(screen.getByTestId('park-skip'));
    await waitFor(() => expect(calls.list.find((c) => c.path === '/api/park/skip')?.body).toEqual({ id: 'B' }));
    fireEvent.click(screen.getByTestId('park-back'));
    await waitFor(() => expect(calls.list.find((c) => c.path === '/api/park/back')?.body).toEqual({}));
    fireEvent.click(screen.getByTestId('park-clear'));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/park/clear')).toBe(true));
    expect((screen.getByTestId('park-stop') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a parked row that went back to parked for a reason (a restart during Bring back, Stop, a lost session) shows the reason', async () => {
    const rows = {
      A: { id: 'A', label: 'alpha', project: 'shop', state: 'parked', file: '/f', commitBranch: null, found: { bytes: 10, at: Date.now() }, addedAt: 1, why: 'CodeWorks restarted during Bring back.' },
      B: { id: 'B', label: 'beta', project: 'shop', state: 'parked', file: '/g', commitBranch: null, found: null, addedAt: 1, why: 'It was lost with its tmux session: resume it from the Recovery card, then press Bring back again.' },
    };
    calls.answer = answer([], [], { at: 1, rows, slow: [], returning: false });
    render(wrap(createElement(ParkCard)));
    const shown = await screen.findAllByTestId('park-row');
    expect(shown[0].textContent).toMatch(/CodeWorks restarted during Bring back\./);
    expect(shown[1].textContent).toMatch(/resume it from the Recovery card/);
  });

  it('the poll asks only for the state and counts; the sheet asks for the list', async () => {
    calls.answer = answer([cand()]);
    render(wrap(createElement(ParkCard)));
    await screen.findByTestId('park-open');
    expect(calls.list.every((c) => c.path === '/api/park')).toBe(true);
  });

  it('a partial or odd answer never throws', async () => {
    expect(clean(null).picked.ask).toEqual([]);
    expect(clean({ picked: { ask: [{ id: 'A' }] } }).picked.ask[0].mates).toEqual([]);
    expect(clean({ state: 5 }).state).toBeNull();
    calls.answer = {};
    const { container } = render(wrap(createElement(ParkCard)));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    expect(container.textContent).toBe('');
  });
});

describe('words and the declaration', () => {
  it('says things in plain words', () => {
    expect(stateText('gone')).toMatch(/ended before it answered/);
    expect(fileText(undefined)).toBe('');
    expect(fileText(null)).toMatch(/no handoff file found/);
    // A file from today shows its time; one from another day shows its day too (local days), so an old file never looks new.
    const today = new Date(); today.setHours(9, 30, 0, 0);
    expect(fileText({ bytes: 3000, at: today.getTime() })).not.toMatch(new RegExp(today.toLocaleDateString()));
    const earlier = new Date(today.getTime()); earlier.setDate(earlier.getDate() - 4);
    expect(fileText({ bytes: 3000, at: earlier.getTime() })).toContain(earlier.toLocaleDateString());
    expect(askNote({ repo: true, changed: 0, commit: true, commitWhy: null, mates: [] })).toBe('No files changed. Only a handoff is asked for.');
    expect(askNote({ repo: true, changed: 1, commit: false, commitWhy: 'Another session works in this folder.', mates: ['x'] })).toBe('1 file changed. Another session works in this folder.');
  });
  it('Up next says why a parked job is held', () => {
    expect(pausedText({ paused: true, pausedWhy: 'parked' })).toBe('Held by Park the fleet. Press Resume to let it go.');
    expect(pausedText({ paused: true, pausedWhy: 'ended' })).toMatch(/session ended/);
    expect(pausedText({ paused: false, pausedWhy: 'parked' })).toBe('');
  });
  it('plugs into Home', () => { expect(feature.slots?.map((s) => s.slot)).toEqual(['home.card']); });
});
