import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { agoText, sizeText, tokensText, wasText, willDo } from './text';

// Whole-box recovery's Home card: nothing when nothing was lost, rows with facts, the cost line, what Resume will do
// before it does it, and a partial answer never throwing.   cd web && NODE_ENV=test npx vitest run src/features/recovery
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; body?: unknown }>, answer: null as unknown }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string, opts?: { body?: unknown }) => { calls.list.push({ path, body: opts?.body }); return opts?.body !== undefined ? { ok: true } : calls.answer; }) };
});
const { default: RecoveryCard } = await import('./RecoveryCard');
const { feature } = await import('./index');
const { clean } = await import('./useRecovery');
const { useApp } = await import('../../store/app');
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const row = (o: Record<string, unknown> = {}) => ({ id: 'A', label: 'alpha', project: 'shop', folder: '/p', lastActiveAt: Date.now() - 3_600_000, lostAt: 1, was: 'working', bytes: 2_000_000, tokens: 90_000, account: '1', helper: false, noConversation: false, folderBusy: [], ...o });
const answer = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ rows, bootAt: Date.now() - 600_000, cause: 'reboot', usage: [{ id: '1', name: 'Main', window: '5-hour', percent: 40 }, { id: '2', name: 'Work', window: 'weekly', percent: 12 }], totalTokens: 0, counted: 0, gapSeconds: 15, batch: null, ...extra });

beforeEach(() => { calls.list = []; calls.answer = answer([]); });
afterEach(cleanup);

describe('the Recovery card', () => {
  it('draws nothing once the list is empty, even after a recovery has finished', async () => {
    calls.answer = answer([], { batch: { startedAt: 1, running: false, gapMs: 1000, rows: [{ id: 'A', state: 'started' }] } });
    const { container } = render(wrap(createElement(RecoveryCard)));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    expect(container.textContent).toBe('');
  });

  it('draws nothing while nothing was lost', async () => {
    const { container } = render(wrap(createElement(RecoveryCard)));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    expect(container.textContent).toBe('');
  });

  it('lists what was lost with the facts, the cost and the cause', async () => {
    calls.answer = answer([row(), row({ id: 'B', label: 'beta', was: 'needs_input', folderBusy: ['gamma'], helper: true }), row({ id: 'C', label: 'gone', noConversation: true, tokens: null, bytes: null })]);
    render(wrap(createElement(RecoveryCard)));
    expect((await screen.findAllByTestId('recovery-row')).length).toBe(3);
    expect(screen.getByTestId('recovery-cause').textContent).toMatch(/server restarted/);
    expect(screen.getByTestId('recovery-busy').textContent).toMatch(/gamma already running/);
    expect(screen.getByText(/no saved conversation/)).toBeTruthy();
    expect(screen.getByTestId('recovery-cost').textContent).toMatch(/Resume all: about 90k tokens to re-read/);
    expect(screen.getByTestId('recovery-cost').textContent).toMatch(/Main 40% \(5-hour\), Work 12% \(weekly\)/); // names as the owner set them // the helper and the lost file are not in Resume all
  });

  it('a known size with unknown tokens reads "tokens unknown", never "about unknown tokens"', async () => {
    calls.answer = answer([row({ bytes: 1_843_200, tokens: null }), row({ id: 'B', label: 'beta', bytes: null, tokens: 5000 })]);
    render(wrap(createElement(RecoveryCard)));
    const rows = await screen.findAllByTestId('recovery-row');
    expect(rows[0].textContent).toMatch(/1\.8 MB, tokens unknown/);
    expect(rows[1].textContent).toMatch(/size unknown, about 5k tokens/);
    expect(rows.map((r) => r.textContent).join(' ')).not.toMatch(/about unknown tokens/);
  });

  it('Resume all leaves out helpers and sessions with no conversation; the window says what will happen; only Resume sends', async () => {
    calls.answer = answer([row(), row({ id: 'B', label: 'beta', helper: true }), row({ id: 'C', label: 'gone', noConversation: true })]);
    render(wrap(createElement(RecoveryCard)));
    fireEvent.click(await screen.findByTestId('recovery-all'));
    expect((await screen.findByTestId('recovery-confirm')).textContent).toMatch(/1 session will start/);
    expect(calls.list.some((c) => c.path === '/api/recovery/resume')).toBe(false);
    fireEvent.click(screen.getByTestId('recovery-confirm-yes'));
    await waitFor(() => expect(calls.list.find((c) => c.path === '/api/recovery/resume')?.body).toEqual({ ids: ['A'] }));
  });

  it('Resume all with more than 50 sends the first 50 and says so; the rest stay for the next press', async () => {
    calls.answer = answer(Array.from({ length: 60 }, (_, i) => row({ id: `S${i}`, label: `s${i}` })));
    render(wrap(createElement(RecoveryCard)));
    const all = await screen.findByTestId('recovery-all');
    expect(all.textContent).toMatch(/first 50 of 60/);
    fireEvent.click(all);
    const box = await screen.findByTestId('recovery-confirm');
    expect(box.textContent).toMatch(/50 sessions will start/);
    expect(box.textContent).toMatch(/10 more/);
    fireEvent.click(screen.getByTestId('recovery-confirm-yes'));
    await waitFor(() => expect((calls.list.find((c) => c.path === '/api/recovery/resume')?.body as { ids: string[] }).ids).toHaveLength(50));
  });

  it('a picked session can be resumed or dismissed; Stop shows only while a recovery runs', async () => {
    calls.answer = answer([row(), row({ id: 'B', label: 'beta' })]);
    render(wrap(createElement(RecoveryCard)));
    const boxes = await screen.findAllByRole('checkbox');
    fireEvent.click(boxes[1]);
    expect((screen.getByTestId('recovery-selected') as HTMLButtonElement).textContent).toMatch(/\(1\)/);
    expect((screen.getByTestId('recovery-stop') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('recovery-dismiss'));
    await waitFor(() => expect(calls.list.find((c) => c.path === '/api/recovery/dismiss')?.body).toEqual({ ids: ['B'] }));
  });

  it('"Not now" clears exactly the sessions the card shows, never ones it did not list', async () => {
    calls.answer = answer([row(), row({ id: 'B', label: 'beta' })]);
    render(wrap(createElement(RecoveryCard)));
    await screen.findAllByTestId('recovery-row');
    fireEvent.click(screen.getByTestId('recovery-dismiss'));
    await waitFor(() => expect(calls.list.find((c) => c.path === '/api/recovery/dismiss')?.body).toEqual({ ids: ['A', 'B'] }));
  });

  it('shows each session\'s progress while a recovery runs', async () => {
    calls.answer = answer([row()], { batch: { startedAt: 1, running: true, gapMs: 1000, rows: [{ id: 'A', state: 'failed', why: 'folder gone' }] } });
    render(wrap(createElement(RecoveryCard)));
    expect((await screen.findByTestId('recovery-state')).textContent).toMatch(/failed: folder gone/);
    expect((screen.getByTestId('recovery-stop') as HTMLButtonElement).disabled).toBe(false);
  });

  it('asks for hidden sessions too only while Show hidden is on', async () => {
    useApp.setState({ showHidden: true });
    try {
      render(wrap(createElement(RecoveryCard)));
      await waitFor(() => expect(calls.list.some((c) => c.path === '/api/recovery?hidden=1')).toBe(true));
    } finally { useApp.setState({ showHidden: false }); }
  });

  it('a partial or odd answer never throws', async () => {
    expect(clean(null).rows).toEqual([]);
    expect(clean({ rows: [{ id: 'A' }] }).rows[0].folderBusy).toEqual([]);
    expect(clean({ batch: 5 }).batch).toBeNull();
    calls.answer = {};
    const { container } = render(wrap(createElement(RecoveryCard)));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(0));
    expect(container.textContent).toBe('');
  });
});

describe('words and the declaration', () => {
  it('says things in plain words', () => {
    expect(wasText('needs_input')).toMatch(/waiting for your answer/);
    expect(wasText('')).toMatch(/unknown/);
    expect(sizeText(null)).toBe('unknown');
    expect(sizeText(3 * 1024 * 1024)).toBe('3.0 MB');
    expect(tokensText(90_000)).toBe('90k');
    expect(agoText(Date.now() - 2 * 3_600_000)).toBe('2 h ago');
    expect(willDo(['a', 'b'], 15)).toMatch(/2 sessions will start, one after another, about 15 seconds apart/);
  });
  it('plugs into Home', () => { expect(feature.slots?.map((s) => s.slot)).toEqual(['home.card']); });
});
