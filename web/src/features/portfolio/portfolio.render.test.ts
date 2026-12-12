import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// The Portfolio board's web side (server/src/features/portfolio/): the sorting and words, the Home card and the settings card.
//   cd web && NODE_ENV=test npx vitest run src/features/portfolio/portfolio.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
let data: Record<string, unknown> = {};
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return data; }) };
});
const cont = vi.fn(async () => undefined);
let last: unknown = null;
vi.mock('../../win/parts/actions', async (orig) => {
  const real = await orig<typeof import('../../win/parts/actions')>();
  return { ...real, lastUsedSession: vi.fn(async () => last), openOrContinue: (...a: unknown[]) => cont(...(a as [])) };
});

const { PortfolioCard } = await import('./PortfolioCard');
const { default: SettingsCard } = await import('./SettingsCard');
const { feature } = await import('./index');
const { agoText, isPortfolio, openText, sortRows, tokensText } = await import('./text');

const NOW = Date.UTC(2026, 10, 9, 15, 0);
const D = 86_400_000;
const row = (o: Record<string, unknown>) => ({ name: 'p', path: '/srv/p', phase: null, openSteps: null, planned: null, building: null, boardNote: 'none', lastCommit: null, lastActivity: null, weekTokens: 0, sessions: 0, quiet: false, ...o });
const make = () => ({
  rows: [
    row({ name: 'alpha', path: '/srv/alpha', phase: 'Build', openSteps: 5, planned: 2, building: 1, boardNote: null, lastCommit: NOW - 2 * D, lastActivity: NOW - D, weekTokens: 12_345, sessions: 1 }),
    row({ name: 'beta', path: '/srv/beta', openSteps: 0, lastActivity: NOW - 40 * D, weekTokens: 0, quiet: true }),
    row({ name: 'gamma', path: '/srv/gamma', boardNote: 'unreadable', lastActivity: null, weekTokens: 2_500_000 }),
  ],
  leftOut: 2, quietDays: 14, at: NOW, note: 'Read from each project\'s own files.',
});

beforeEach(() => { calls.length = 0; data = make(); last = { id: 's1', cwd: '/srv/alpha' }; cont.mockClear(); });
afterEach(() => cleanup());

describe('the words and the sorting', () => {
  it('say what each column holds, plainly', () => {
    const [a, b, c] = make().rows as never[];
    expect([openText(a), openText(b), openText(c)]).toEqual(['5 steps; 2 planned, 1 building', '0 steps', 'board unreadable']);
    expect(openText(row({}) as never)).toBe('no plan');
    expect([agoText(NOW - 3 * D, NOW), agoText(NOW - D, NOW), agoText(NOW, NOW), agoText(null, NOW)]).toEqual(['3 days ago', 'yesterday', 'today', 'none']);
    expect([tokensText(0), tokensText(840), tokensText(12_345), tokensText(2_500_000)]).toEqual(['0', '840', '12k', '2.5M']);
    expect(isPortfolio(make())).toBe(true);
    for (const x of [null, {}, { rows: [] }]) expect(isPortfolio(x)).toBe(false);
  });
  it('sorts by any column either way, rows with nothing in the column last, ties by name', () => {
    const rows = make().rows as never[];
    const names = (k: Parameters<typeof sortRows>[1], d: boolean) => sortRows(rows, k, d).map((r) => (r as { name: string }).name);
    expect(names('name', false)).toEqual(['alpha', 'beta', 'gamma']);
    expect(names('tokens', true)).toEqual(['gamma', 'alpha', 'beta']);
    expect(names('activity', true)).toEqual(['alpha', 'beta', 'gamma']); // gamma has none: last
    expect(names('activity', false)).toEqual(['beta', 'alpha', 'gamma']);
    expect(names('open', true)).toEqual(['alpha', 'beta', 'gamma']);
    expect(names('phase', false)).toEqual(['alpha', 'beta', 'gamma']);
  });
  it('plugs into Home and the settings card', () => { expect(feature.slots?.map((s) => s.slot)).toEqual(['home.card', 'settings.card']); });
});

describe.skipIf(!reactDevBuild)('the card', () => {
  it('reads nothing until opened, then shows a row per project with its quiet flag, the note and the left-out count', async () => {
    render(createElement(PortfolioCard));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Portfolio board/ }));
    await screen.findAllByTestId('portfolio-row');
    expect(calls[0]).toBe('/api/portfolio');
    const rows = screen.getAllByTestId('portfolio-row');
    expect(rows.map((r) => r.querySelector('b')?.textContent)).toEqual(['alpha', 'beta', 'gamma']);
    expect(rows[0].textContent).toContain('5 steps; 2 planned, 1 building');
    expect(rows[0].textContent).toContain('1 running');
    expect(screen.getAllByTestId('quiet-flag')).toHaveLength(1);
    const text = screen.getByTestId('portfolio').textContent ?? '';
    expect(text).toContain('2 projects are left out.');
    expect(text).not.toMatch(/\$|dollar|price/i);
  });
  it('a column header sorts and says so; Gone quiet only filters', async () => {
    render(createElement(PortfolioCard));
    fireEvent.click(screen.getByRole('button', { name: /Portfolio board/ }));
    await screen.findAllByTestId('portfolio-row');
    fireEvent.click(screen.getByTestId('sort-name'));
    expect(screen.getByTestId('sort-name').closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    expect(screen.getAllByTestId('portfolio-row').map((r) => r.querySelector('b')?.textContent)).toEqual(['alpha', 'beta', 'gamma']);
    fireEvent.click(screen.getByTestId('sort-tokens'));
    expect(screen.getAllByTestId('portfolio-row')[0].querySelector('b')?.textContent).toBe('gamma');
    fireEvent.click(screen.getByRole('checkbox', { name: /Gone quiet only/ }));
    expect(screen.getAllByTestId('portfolio-row')).toHaveLength(1);
    expect(screen.getByTestId('portfolio-row').textContent).toContain('beta');
  });
  it('Continue last opens the last session; a project with none says so', async () => {
    render(createElement(PortfolioCard));
    fireEvent.click(screen.getByRole('button', { name: /Portfolio board/ }));
    await screen.findAllByTestId('portfolio-row');
    fireEvent.click(screen.getByRole('button', { name: 'Continue last session in alpha' }));
    await waitFor(() => expect(cont).toHaveBeenCalled());
    last = null;
    fireEvent.click(screen.getByRole('button', { name: 'Continue last session in beta' }));
    expect((await screen.findByTestId('portfolio-said')).textContent).toBe('beta has no earlier session to continue.');
  });
  it('says so with no rows, and never throws on a partial answer', async () => {
    data = { rows: [], leftOut: 0, quietDays: 14, at: NOW, note: 'n' };
    render(createElement(PortfolioCard));
    fireEvent.click(screen.getByRole('button', { name: /Portfolio board/ }));
    expect((await screen.findByTestId('portfolio-empty')).textContent).toBe('No projects to show.');
    cleanup();
    data = { nope: 1 };
    render(createElement(PortfolioCard));
    fireEvent.click(screen.getByRole('button', { name: /Portfolio board/ }));
    expect(await screen.findByText(/something this screen does not understand/)).toBeTruthy();
  });
  it('the settings card saves a changed number of days and shows the server\'s words', async () => {
    const saved: unknown[] = [];
    render(createElement(SettingsCard, { value: { quietDays: 14 }, save: async (v: unknown) => { saved.push(v); return (v as { quietDays: number }).quietDays > 365 ? 'Gone quiet after must be a whole number of days from 1 to 365' : null; } }));
    const input = screen.getByTestId('portfolio-quiet-days') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '400' } });
    fireEvent.blur(input);
    expect(await screen.findByText(/from 1 to 365/)).toBeTruthy();
    fireEvent.change(input, { target: { value: '30' } });
    fireEvent.blur(input);
    await waitFor(() => expect(saved).toEqual([{ quietDays: 400 }, { quietDays: 30 }]));
  });
});
