import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Decision log on the screen: "Keep as decision" on a question's "You answered" row (slot conversation.answer), the
// "This replaces" check, and nothing at all while the feature is off or the session is on another box.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/decision-log/decisionLog.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
let handler: (p: string, body?: Record<string, unknown>) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts.body); }) };
});
const hoisted = vi.hoisted(() => ({ on: true }));
vi.mock('../all', async () => {
  const { feature } = await import('./index');
  return { WEB_FEATURES: [feature], WEB_FEATURE_PROBLEMS: [] };
});
vi.mock('../state', () => ({
  useFeatures: () => [{ id: 'decision-log', title: 'Decision log', description: '', group: 'eng', edition: 'both', on: hoisted.on, switchable: true }],
  useFeatureOn: () => hoisted.on,
  featureOnNow: () => hoisted.on,
  refreshFeatures: async () => undefined,
}));

const { AskRows } = await import('../../win/parts/StepRows');

const session = { id: 'S1', tmux: 'cw-test-1', project: 'lab', cwd: '/work/lab', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
let n = 0; // what was kept is remembered per question in the tab, so each test asks its own
let ask = { question: 'SQLite or MariaDB?', header: 'Database', answer: 'MariaDB', options: [{ label: 'SQLite' }, { label: 'MariaDB' }] };
const rows = (s: SessionView | null = session, asks: object[] = [ask]) => createElement(FluentProvider, { theme: webLightTheme }, createElement(AskRows, { asks: asks as never, session: s ?? undefined }));

beforeEach(() => { ask = { ...ask, question: `SQLite or MariaDB? (${n++})` }; hoisted.on = true; calls.length = 0; handler = (p) => (p.endsWith('/find') ? { matches: [] } : { relPath: 'docs/decisions/2026-11-02-sqlite-or-mariadb.md' }); });
afterEach(() => cleanup());

describe.skipIf(!reactDevBuild)('Decision log › Keep as decision', () => {
  it('shows on an answered row only, sends the question, answer and options once, and says where it went', async () => {
    render(rows(session, [ask, { question: 'Still open?' }, { question: 'Skipped?', declined: true }]));
    expect(screen.getAllByRole('button', { name: 'Keep as decision' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Keep as decision' }));
    await waitFor(() => expect(screen.getByTestId('decision-kept').textContent).toMatch(/docs\/decisions\/2026-11-02-sqlite-or-mariadb\.md/));
    expect(calls.map((c) => c.path)).toEqual(['/api/decision-log/find', '/api/decision-log/keep']);
    expect(calls[1].body).toEqual({ sessionId: 'S1', question: ask.question, answer: 'MariaDB', header: 'Database', options: ask.options });
    expect(screen.queryByRole('button', { name: 'Keep as decision' })).toBeNull();
  });

  it('asks "This replaces" when an earlier decision answers the same question, and keeps only on a choice', async () => {
    handler = (p) => (p.endsWith('/find') ? { matches: [{ file: '2026-10-01-sqlite-or-mariadb.md', date: '2026-10-01', decision: 'SQLite' }] } : { relPath: 'docs/decisions/new.md' });
    render(rows());
    fireEvent.click(screen.getByRole('button', { name: 'Keep as decision' }));
    expect(await screen.findByText(/This replaces:/)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'This replaces an earlier decision' }).textContent).toMatch(/2026-10-01-sqlite-or-mariadb\.md/);
    expect(calls.map((c) => c.path)).toEqual(['/api/decision-log/find']); // nothing written yet
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Keep as decision' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep as decision' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Replace it' }));
    await waitFor(() => expect(screen.getByTestId('decision-kept')).toBeTruthy());
    expect(calls.at(-1)!.body).toMatchObject({ replaces: ['2026-10-01-sqlite-or-mariadb.md'] });
  });

  it('"Replace it" with several standing decisions names every one of them, as the prompt says', async () => {
    handler = (p) => (p.endsWith('/find') ? { matches: [{ file: '2026-10-02-sqlite-or-mariadb.md', date: '2026-10-02', decision: 'SQLite' }, { file: '2026-10-01-sqlite-or-mariadb.md', date: '2026-10-01', decision: 'MariaDB' }] } : { relPath: 'docs/decisions/new.md' });
    render(rows());
    fireEvent.click(screen.getByRole('button', { name: 'Keep as decision' }));
    expect((await screen.findByRole('group', { name: 'This replaces an earlier decision' })).textContent).toMatch(/and 1 more\. The old files are not changed/);
    fireEvent.click(screen.getByRole('button', { name: 'Replace it' }));
    await waitFor(() => expect(screen.getByTestId('decision-kept')).toBeTruthy());
    expect(calls.at(-1)!.body).toMatchObject({ replaces: ['2026-10-02-sqlite-or-mariadb.md', '2026-10-01-sqlite-or-mariadb.md'] });
  });
  it('more standing decisions than one may replace: says how many stand and that the newest 20 are replaced', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => ({ file: `2026-10-${String(i + 1).padStart(2, '0')}-sqlite-or-mariadb.md`, date: '2026-10-01', decision: 'SQLite' }));
    handler = (p) => (p.endsWith('/find') ? { matches: twenty, total: 23 } : { relPath: 'docs/decisions/new.md' });
    render(rows());
    fireEvent.click(screen.getByRole('button', { name: 'Keep as decision' }));
    const text = (await screen.findByRole('group', { name: 'This replaces an earlier decision' })).textContent;
    expect(text).toMatch(/and 22 more\. The old files are not changed\. Replace it replaces the newest 20; the other 3 stay standing\./);
    fireEvent.click(screen.getByRole('button', { name: 'Replace it' }));
    await waitFor(() => expect(screen.getByTestId('decision-kept')).toBeTruthy());
    expect((calls.at(-1)!.body as { replaces: string[] }).replaces).toHaveLength(20);
  });

  it('"Keep both" keeps without a replaces line; a refusal shows its reason and the button stays', async () => {
    handler = (p) => { if (p.endsWith('/find')) return { matches: [{ file: '2026-10-01-a.md', date: '2026-10-01', decision: 'x' }] }; throw new Error('The question or the answer holds something that looks like a key or password, so it was not saved.'); };
    render(rows());
    fireEvent.click(screen.getByRole('button', { name: 'Keep as decision' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep both' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/looks like a key/);
    expect(calls.at(-1)!.body).not.toHaveProperty('replaces');
    expect(screen.queryByTestId('decision-kept')).toBeNull();
  });

  it('is not drawn while the feature is off, for a session on another box, or when the rows have no session', () => {
    hoisted.on = false;
    render(rows());
    expect(screen.queryByTestId('decision-keep')).toBeNull();
    expect(screen.getByTestId('ask-answer').textContent).toBe('You answered: MariaDB'); // the row itself is as it was
    cleanup();
    hoisted.on = true;
    render(rows({ ...session, host: 'otherbox' } as SessionView));
    expect(screen.queryByTestId('decision-keep')).toBeNull();
    cleanup();
    render(rows(null));
    expect(screen.queryByTestId('decision-keep')).toBeNull();
    expect(calls).toEqual([]);
  });
});
