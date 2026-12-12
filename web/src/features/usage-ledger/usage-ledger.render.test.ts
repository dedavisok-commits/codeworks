import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// The Usage ledger's web side (server/src/features/usage-ledger/): the Home card and the settings card. Invented stand-ins only.
//   cd web && NODE_ENV=test npx vitest run src/features/usage-ledger/usage-ledger.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method?: string }> = [];
let report: Record<string, unknown> = {};
let refuse = '';
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { method?: string }) => {
      calls.push({ path: p, method: opts?.method });
      if (opts?.method === 'DELETE') { if (refuse) throw new real.ApiError(403, refuse); return { deleted: 4 }; }
      return report;
    }),
  };
});

const { LedgerCard } = await import('./LedgerCard');
const { default: SettingsCard } = await import('./SettingsCard');
const { feature } = await import('./index');
const { acceptText, baseName, isReport, shareText, tokensText } = await import('./text');
const { useApp } = await import('../../store/app');

const full = () => ({ days: 7, sinceDay: '2026-11-03', firstDay: '2026-11-03', sessions: 2, newTokens: 1500, input: 1000, output: 300, cacheCreation: 200, cacheRead: 9000, cacheHit: 88.2,
  byProject: [{ name: '/srv/p/alpha', tokens: 1200, share: 80 }, { name: '/srv/p/beta', tokens: 300, share: 20 }],
  bySession: [{ name: 's1', sessionId: 's1', project: '/srv/p/alpha', tokens: 1200, share: 80 }, { name: 'gone', sessionId: 'gone', project: '/srv/p/beta', tokens: 300, share: 20 }],
  byModel: [{ name: 'model-a', tokens: 1500, share: 100 }], skills: [{ name: 'code-review', plugin: 'third-party', count: 1 }], edits: { accept: 3, reject: 1, byTool: [] } });

beforeEach(() => {
  calls.length = 0; refuse = ''; report = full();
  useApp.setState({ projects: [], showHidden: false, sessions: [{ id: 's1', project: 'alpha', cwd: '/srv/p/alpha', status: 'idle' }] } as never);
});
afterEach(() => cleanup());

describe('the words', () => {
  it('say tokens and shares plainly, and know a report when they see one', () => {
    expect([tokensText(1234), shareText(80), shareText(0.44), shareText(0)]).toEqual(['1,234 tokens', '80%', '0.4%', '0%']);
    expect(baseName('/srv/p/alpha')).toBe('alpha');
    expect(acceptText({ accept: 3, reject: 1, byTool: [] })).toBe('3 accepted, 1 rejected (75% accepted)');
    expect(acceptText({ accept: 0, reject: 0, byTool: [] })).toBe('');
    expect(isReport(full())).toBe(true);
    for (const x of [null, {}, 3, { newTokens: 1 }]) expect(isReport(x)).toBe(false);
  });
  it('plugs into Home and the settings card', () => { expect(feature.slots?.map((s) => s.slot)).toEqual(['home.card', 'settings.card']); });
});

describe.skipIf(!reactDevBuild)('the card', () => {
  it('reads nothing until opened, then leads with new tokens and shares by project, session, model, skill and edits', async () => {
    render(createElement(LedgerCard));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Usage ledger/ }));
    expect((await screen.findByTestId('ledger-total')).textContent).toContain('1,500 tokens of new tokens');
    expect(calls[0].path).toBe('/api/usage-ledger?days=7');
    expect(screen.getByTestId('ledger-total').textContent).toContain('88% of what was read');
    expect(screen.getAllByTestId('ledger-row').map((r) => r.textContent).join('|')).toContain('alpha80% · 1,200 tokens');
    expect(screen.getByTestId('ledger-skill').textContent).toBe('code-review (third-party): 1 time');
    expect(screen.getByTestId('ledger-edits').textContent).toContain('75% accepted');
    expect(screen.getByTestId('usage-ledger').textContent).toContain('(ended)'); // a session CodeWorks no longer lists
    expect(screen.getByTestId('usage-ledger').textContent).not.toMatch(/\$|dollar|cost/i);
  });
  it('a period button asks for that period; an empty ledger says why', async () => {
    report = { ...full(), newTokens: 0, byProject: [], bySession: [], byModel: [], skills: [], edits: { accept: 0, reject: 0, byTool: [] }, sessions: 0 };
    render(createElement(LedgerCard));
    fireEvent.click(screen.getByRole('button', { name: /Usage ledger/ }));
    expect((await screen.findByTestId('ledger-empty')).textContent).toMatch(/started after the switch/);
    fireEvent.click(screen.getByRole('button', { name: 'Last 30 days' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/usage-ledger?days=30')).toBe(true));
  });
  it('says when recording started only when nothing was removed; after the keep setting removed days, it says so', async () => {
    render(createElement(LedgerCard));
    fireEvent.click(screen.getByRole('button', { name: /Usage ledger/ }));
    await screen.findByTestId('ledger-total');
    expect(screen.getByTestId('ledger-kept').textContent).toContain('Recording started 2026-11-03');
    cleanup();
    report = { ...full(), days: 90, sinceDay: '2026-08-15', firstDay: '2026-11-06', removedBefore: '2026-11-06' };
    render(createElement(LedgerCard));
    fireEvent.click(screen.getByRole('button', { name: /Usage ledger/ }));
    await screen.findByTestId('ledger-total');
    const t = screen.getByTestId('ledger-kept').textContent ?? '';
    expect(t).not.toMatch(/Recording started/);
    expect(t).toMatch(/Oldest day kept: 2026-11-06/);
    expect(t).toMatch(/removed by the Keep daily totals setting/);
    expect(t).toMatch(/this period's totals leave them out/);
  });

  it('Delete asks first, then deletes and says how many; the server\'s refusal shows as it is', async () => {
    render(createElement(LedgerCard));
    fireEvent.click(screen.getByRole('button', { name: /Usage ledger/ }));
    await screen.findByTestId('ledger-total');
    fireEvent.click(screen.getByRole('button', { name: 'Delete the ledger' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Delete the ledger' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    expect((await screen.findByTestId('ledger-said')).textContent).toBe('Deleted 4 saved totals.');
    refuse = 'Only you can delete the ledger';
    fireEvent.click(screen.getByRole('button', { name: 'Delete the ledger' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(screen.getByTestId('ledger-said').textContent).toMatch(/Only you can delete/));
  });
  it('shows the server\'s error, and never throws on a partial answer', async () => {
    report = { nope: true };
    render(createElement(LedgerCard));
    fireEvent.click(screen.getByRole('button', { name: /Usage ledger/ }));
    expect(await screen.findByText(/something this screen does not understand/)).toBeTruthy();
  });
  it('the settings card saves a changed number of days and shows the server\'s words', async () => {
    const saved: unknown[] = [];
    render(createElement(SettingsCard, { value: { keepDays: 90 }, save: async (v: unknown) => { saved.push(v); return (v as { keepDays: number }).keepDays < 7 ? 'Keep totals for must be a whole number of days from 7 to 730' : null; } }));
    const input = screen.getByTestId('ledger-keep-days') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.blur(input);
    expect(await screen.findByText(/from 7 to 730/)).toBeTruthy();
    fireEvent.change(input, { target: { value: '30' } });
    fireEvent.blur(input);
    await waitFor(() => expect(saved).toEqual([{ keepDays: 3 }, { keepDays: 30 }]));
  });
  it('typing the saved number back in clears the error under the field (the server\'s or its own), with nothing saved', async () => {
    const saved: unknown[] = [];
    render(createElement(SettingsCard, { value: { keepDays: 90 }, save: async (v: unknown) => { saved.push(v); return 'Keep totals for must be a whole number of days from 7 to 730'; } }));
    const input = screen.getByTestId('ledger-keep-days') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);
    expect(await screen.findByText(/from 7 to 730/)).toBeTruthy();
    fireEvent.change(input, { target: { value: '90' } });
    fireEvent.blur(input);
    await waitFor(() => expect(screen.queryByText(/from 7 to 730/)).toBeNull());
    fireEvent.change(input, { target: { value: '9.5' } });
    fireEvent.blur(input);
    expect(await screen.findByText(/A whole number of days/)).toBeTruthy();
    fireEvent.change(input, { target: { value: '90' } });
    fireEvent.blur(input);
    await waitFor(() => expect(screen.queryByText(/A whole number of days/)).toBeNull());
    expect(saved).toEqual([{ keepDays: 5 }]);
  });
});
