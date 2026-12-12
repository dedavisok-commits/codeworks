import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, cleanup, act, fireEvent, waitFor } from '@testing-library/react';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/Shell.accounts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

type Acct = { id: '1' | '2'; name: string; loggedIn: boolean };
const h = vi.hoisted(() => ({
  accounts: [] as Array<{ id: '1' | '2'; name: string; loggedIn: boolean }>,
  asked: [] as string[],
  credits: {} as Record<string, unknown>,
}));

// Stand-ins for everything around the title bar (as Shell.tokens.render.test.ts does).
vi.mock('../lib/lazyPage', async () => {
  const { createElement: el } = await import('react');
  return { lazyPage: () => () => el('span', { 'data-testid': 'page' }) };
});
vi.mock('./parts/actions', () => ({ CONTINUE_LAST_TITLE: '', confirmOutsideRunning: vi.fn(), lastUsedSession: async () => null, openSheet: vi.fn(), openOrContinue: vi.fn(), recent: async () => [] }));
vi.mock('./screens', () => ({ startScreens: () => () => undefined, reloadAll: vi.fn(), templateFromScreens: vi.fn(), applyTemplateEverywhere: vi.fn() }));
vi.mock('./screens/ScreensGroup', () => ({ default: () => null, recountScreens: vi.fn() }));
vi.mock('./parts/NewSessionDialog', () => ({ default: () => null }));
vi.mock('./parts/ErrorAlerts', () => ({ default: () => null }));
vi.mock('./parts/AndroidBadge', () => ({ default: () => null }));
vi.mock('./parts/ContextGauge', () => ({ ContextAlerts: () => null }));
vi.mock('./parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => null }));
vi.mock('./parts/LayoutPicker', () => ({ default: () => null }));
vi.mock('./parts/tokens', () => ({ fmtResetAt: () => '6:20 PM', fmtTokens: (n: number) => String(n), fmtUntil: () => 'in 2h 5m', useProjectTokens: () => null }));
vi.mock('./parts/AccountTag', () => ({ useAccounts: () => h.accounts, accountName: (id?: string) => (id === '2' ? 'claude2' : 'Main'), AccountTag: () => null }));
const report = (label: string, percent: number, extra: Record<string, unknown> = {}) => ({ text: '', windows: [{ label, percent, resets: 'Oct 18, 7:39pm' }], contributors: [], fetchedAt: 1_000, ...extra });
vi.mock('../lib/api', () => ({
  api: vi.fn(async (url: string) => {
    h.asked.push(url);
    if (url.startsWith('/api/usage/credits')) return { credits: h.credits[url] ?? null };
    if (url.startsWith('/api/usage/report?account=1')) return { report: report('Current session (Main)', 40, { last24h: { requests: 12, sessions: 3 }, contributors: ['Subagents 60%'] }) };
    if (url.startsWith('/api/usage/report?account=2')) return { report: report('Current session (claude2)', 7, { last24h: { requests: 12, sessions: 3 }, contributors: ['Subagents 60%'] }) };
    if (url.startsWith('/api/usage/report')) return { report: report('Current session', 40) };
    return {};
  }),
}));

if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

const { default: Shell } = await import('./Shell');
const { useApp } = await import('../store/app');
const { go } = await import('./nav');

const soon = () => new Date(Date.now() + 2 * 3_600_000).toISOString();
const past = () => new Date(Date.now() - 3_600_000).toISOString();
const reading = (five: number | null, week: number | null, resetsAt = soon()) => ({ at: Date.now(), fiveHour: five == null ? null : { percent: five, resetsAt }, week: week == null ? null : { percent: week, resetsAt } });
const MAIN: Acct = { id: '1', name: 'Main', loggedIn: true };
const CLAUDE2: Acct = { id: '2', name: 'claude2', loggedIn: true };
// textContent has no spaces between the pieces (the layout puts them there), so compare without any.
const text = (el: HTMLElement | null) => (el?.textContent ?? '').replace(/\s+/g, '');
const barColor = (el: HTMLElement | null) => (el?.querySelector('div > div') as HTMLElement | null)?.style.background ?? '';

beforeEach(() => {
  h.accounts = [];
  h.asked.length = 0;
  h.credits = {};
  go({ page: 'activity' });
});
afterEach(() => { cleanup(); useApp.setState({ sessions: [], limits: null, limitsByAccount: {} }); });

describe('the store keeps each account\'s usage reading', () => {
  it('hello carries limitsByAccount, accountLimits updates one account, and the old limits message still sets Main', () => {
    const m = reading(12, 30), c2 = reading(55, 8);
    useApp.getState().onMessage({ t: 'hello', sessions: [], limits: m, limitsByAccount: { '1': m, '2': c2 } } as never);
    expect(useApp.getState().limits).toEqual(m);
    expect(useApp.getState().limitsByAccount['2']).toEqual(c2);
    const c2b = reading(60, 9);
    useApp.getState().onMessage({ t: 'accountLimits', account: '2', limits: c2b } as never);
    expect(useApp.getState().limitsByAccount['2']).toEqual(c2b);
    expect(useApp.getState().limitsByAccount['1']).toEqual(m);
    expect(useApp.getState().limits).toEqual(m); // Main's own `limits` only moves on {t:'limits'}
    const m2 = reading(13, 31);
    useApp.getState().onMessage({ t: 'limits', limits: m2 } as never);
    expect(useApp.getState().limits).toEqual(m2);
  });

  it('an old server\'s hello (no limitsByAccount) keeps what was there, and an unknown account is ignored', () => {
    useApp.setState({ limitsByAccount: { '2': reading(1, 1) } });
    useApp.getState().onMessage({ t: 'hello', sessions: [], limits: null } as never);
    expect(useApp.getState().limitsByAccount['2']).toBeTruthy();
    useApp.getState().onMessage({ t: 'accountLimits', account: '9', limits: reading(1, 1) } as never);
    expect(Object.keys(useApp.getState().limitsByAccount)).toEqual(['2']);
  });
});

describe.skipIf(!reactDevBuild)('the top bar\'s fuel gauge', () => {
  it('one account: exactly the two meters as before, no account rows', () => {
    h.accounts = [MAIN];
    useApp.setState({ limits: reading(42, 17) });
    const { getByTestId, queryByTestId } = render(createElement(Shell));
    expect(text(getByTestId('meter-5h'))).toContain('5-hourlimit42%');
    expect(text(getByTestId('meter-week'))).toContain('Weeklylimit17%');
    expect(queryByTestId('usage-row-1')).toBeNull();
    expect(queryByTestId('meter-5h-2')).toBeNull();
  });

  it('one account with no 5-hour window: only the weekly meter, and the 5-hour one returns with a later reading', () => {
    h.accounts = [MAIN];
    useApp.setState({ limits: reading(null, 17) });
    const { getByTestId, queryByTestId, container } = render(createElement(Shell));
    expect(queryByTestId('meter-5h')).toBeNull();
    expect(text(getByTestId('meter-week'))).toContain('Weeklylimit17%');
    expect(container.textContent).not.toContain('Usage: waiting for a session');
    act(() => { useApp.setState({ limits: reading(42, 17) }); });
    expect(text(getByTestId('meter-5h'))).toContain('5-hourlimit42%');
  });

  it('two accounts: one without a 5-hour window shows only Week, the other keeps both; 5h comes back by itself', () => {
    h.accounts = [MAIN, CLAUDE2];
    useApp.setState({ limits: reading(null, 17), limitsByAccount: { '1': reading(null, 17), '2': reading(75, 93) } });
    const { getByTestId, queryByTestId } = render(createElement(Shell));
    expect(text(getByTestId('usage-row-1'))).toBe('MainWeek17%');
    expect(queryByTestId('meter-5h')).toBeNull();
    expect(text(getByTestId('usage-row-2'))).toBe('claude25h75%Week93%');
    act(() => { useApp.setState({ limitsByAccount: { '1': reading(20, 17), '2': reading(null, 93) } }); });
    expect(text(getByTestId('usage-row-1'))).toBe('Main5h20%Week17%');
    expect(text(getByTestId('usage-row-2'))).toBe('claude2Week93%');
  });

  it('one account and no reading yet: "Usage: waiting for a session" as before', () => {
    h.accounts = [MAIN];
    const { container } = render(createElement(Shell));
    expect(container.textContent).toContain('Usage: waiting for a session');
  });

  it('two accounts: a row each, Main first, with percents and the three colours', () => {
    h.accounts = [MAIN, CLAUDE2];
    useApp.setState({ limits: reading(42, 17), limitsByAccount: { '1': reading(42, 17), '2': reading(75, 93) } });
    const { getByTestId } = render(createElement(Shell));
    const block = getByTestId('usage-meters');
    const rows = block.querySelectorAll('[data-testid^="usage-row-"]');
    expect(Array.from(rows).map((r) => r.getAttribute('data-testid'))).toEqual(['usage-row-1', 'usage-row-2']);
    expect(text(getByTestId('usage-row-1'))).toBe('Main5h42%Week17%');
    expect(text(getByTestId('usage-row-2'))).toBe('claude25h75%Week93%');
    expect(text(getByTestId('meter-5h'))).toBe('5h42%');
    expect(text(getByTestId('meter-week-2'))).toBe('Week93%');
    expect(barColor(getByTestId('meter-5h'))).toContain('rgb(34, 197, 94)'); // green
    expect(barColor(getByTestId('meter-5h-2'))).toContain('rgb(245, 158, 11)'); // amber from 70
    expect(barColor(getByTestId('meter-week-2'))).toContain('rgb(239, 68, 68)'); // red from 90
  });

  it('two accounts: Main shows its `limits` when limitsByAccount has no entry for it (old server)', () => {
    h.accounts = [MAIN, CLAUDE2];
    useApp.setState({ limits: reading(20, 5), limitsByAccount: { '2': reading(1, 2) } });
    const { getByTestId } = render(createElement(Shell));
    expect(text(getByTestId('meter-5h'))).toBe('5h20%');
  });

  it('two accounts: a window whose reset has passed is grey and says reset', () => {
    h.accounts = [MAIN, CLAUDE2];
    useApp.setState({ limits: reading(42, 17), limitsByAccount: { '1': reading(42, 17), '2': reading(99, 17, past()) } });
    const { getByTestId } = render(createElement(Shell));
    expect(text(getByTestId('meter-5h-2'))).toBe('5hreset');
    expect(barColor(getByTestId('meter-5h-2'))).toContain('rgb(148, 163, 184)'); // grey ...
    expect((getByTestId('meter-5h-2').querySelector('div > div') as HTMLElement).style.width).toBe('0%'); // ... and empty
  });

  it('two accounts: a signed-out account says so, one with no reading says it is waiting', () => {
    h.accounts = [MAIN, { ...CLAUDE2, loggedIn: false }];
    useApp.setState({ limits: reading(42, 17) });
    const a = render(createElement(Shell));
    expect(text(a.getByTestId('usage-row-2'))).toBe('claude2notsignedin');
    expect(a.queryByTestId('meter-5h-2')).toBeNull();
    cleanup();
    h.accounts = [MAIN, CLAUDE2];
    const b = render(createElement(Shell));
    expect(text(b.getByTestId('usage-row-2'))).toBe('claude2waitingforareading');
    act(() => useApp.getState().onMessage({ t: 'accountLimits', account: '2', limits: reading(3, 4) } as never));
    expect(text(b.getByTestId('usage-row-2'))).toBe('claude25h3%Week4%');
  });

  it('two accounts: a reading that arrives over the socket moves the row', () => {
    h.accounts = [MAIN, CLAUDE2];
    useApp.setState({ limits: reading(42, 17), limitsByAccount: { '2': reading(10, 10) } });
    const { getByTestId } = render(createElement(Shell));
    act(() => useApp.getState().onMessage({ t: 'accountLimits', account: '2', limits: reading(88, 10) } as never));
    expect(text(getByTestId('meter-5h-2'))).toBe('5h88%');
    expect(text(getByTestId('meter-5h'))).toBe('5h42%');
  });

  it('two accounts: the tooltip carries the reset time', async () => {
    h.accounts = [MAIN, CLAUDE2];
    useApp.setState({ limits: reading(42, 17), limitsByAccount: { '2': reading(10, 10) } });
    const { getByTestId } = render(createElement(Shell));
    fireEvent.mouseEnter(getByTestId('meter-5h-2'));
    await waitFor(() => expect(document.body.textContent).toContain('claude2 5-hour limit: 10% used · resets 6:20 PM · in 2h 5m'));
  });

  it('the popover: a /usage column per account, machine-wide extras once; one account asks the old address', async () => {
    h.accounts = [MAIN, CLAUDE2];
    useApp.setState({ limits: reading(42, 17), limitsByAccount: { '2': reading(10, 10) } });
    const { getByTestId } = render(createElement(Shell));
    fireEvent.click(getByTestId('usage-meters'));
    await waitFor(() => expect(getByTestId('usage-report-2').textContent).toContain('Current session (claude2)'));
    expect(getByTestId('usage-report-1').textContent).toContain('Current session (Main)');
    expect(h.asked).toEqual(expect.arrayContaining(['/api/usage/report?account=1', '/api/usage/report?account=2']));
    expect(getByTestId('usage-report').textContent?.match(/Last 24 h on this machine/g)).toHaveLength(1);
    expect(getByTestId('usage-report').textContent?.match(/What drives your usage/g)).toHaveLength(1);
    h.asked.length = 0;
    fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Refresh')!);
    await waitFor(() => expect(h.asked).toEqual(expect.arrayContaining(['/api/usage/report?account=1&refresh=1', '/api/usage/report?account=2&refresh=1'])));
  });

  it('the popover with one account asks /api/usage/report as before', async () => {
    h.accounts = [MAIN];
    useApp.setState({ limits: reading(42, 17) });
    const { getByTestId } = render(createElement(Shell));
    fireEvent.click(getByTestId('usage-meters'));
    await waitFor(() => expect(getByTestId('usage-report').textContent).toContain('Current session'));
    expect(h.asked).toContain('/api/usage/report');
    expect(h.asked.some((u) => u.includes('account='))).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('the usage-credits pill', () => {
  const credits = { since: Date.now() - 600_000, windows: ['fiveHour'], until: Date.now() + 3_600_000, tokensSince: 5 };
  it('one account: the old pill with its token count', async () => {
    h.accounts = [MAIN];
    h.credits = { '/api/usage/credits': credits };
    const { findByTestId } = render(createElement(Shell));
    expect(text(await findByTestId('credits-warning'))).toBe('⚠Usingusagecredits·5tokens·planbackin2h5m');
  });

  it('two accounts: a pill per account that is on credits, named, with no token count', async () => {
    h.accounts = [MAIN, CLAUDE2];
    h.credits = { '/api/usage/credits?account=1': credits, '/api/usage/credits?account=2': { ...credits, windows: ['week'] } };
    const { findByTestId } = render(createElement(Shell));
    expect(text(await findByTestId('credits-warning'))).toBe('⚠Mainonusagecredits·backin2h5m');
    expect(text(await findByTestId('credits-warning-2'))).toBe('⚠claude2onusagecredits·backin2h5m');
  });

  it('two accounts: only the one on credits shows a pill', async () => {
    h.accounts = [MAIN, CLAUDE2];
    h.credits = { '/api/usage/credits?account=2': credits };
    const { findByTestId, queryByTestId } = render(createElement(Shell));
    await findByTestId('credits-warning-2');
    expect(queryByTestId('credits-warning')).toBeNull();
  });
});
