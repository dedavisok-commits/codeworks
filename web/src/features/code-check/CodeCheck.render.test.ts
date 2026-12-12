import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import CodeCheck from './CodeCheck';
import { cleanStatus, cleanSummary, notReady, summaryLine, type Summary } from './text';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The Code check button in the Error inbox's button row. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/code-check/CodeCheck.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
const ago = (t: number) => `ago(${t})`;
const sum = (x: Partial<Summary> = {}): Summary => ({ state: 'complete', at: 5, rules: 12, files: 40, findings: 0, more: 0, fixed: 0, reason: '', ...x });

describe('the words', () => {
  it('reads replies field by field', () => {
    expect(cleanStatus(null)).toBeNull();
    expect(cleanStatus({ installed: true })).toBeNull();
    expect(cleanStatus({ project: '/p', installed: 'yes', sandbox: true, rules: 12, running: false, busyWith: 5, last: { state: 'bad' } })).toEqual({ project: '/p', installed: false, sandbox: true, rules: 12, running: false, busyWith: null, last: null });
    expect(cleanSummary({ state: 'partial', at: 3, reason: 7 })).toMatchObject({ state: 'partial', at: 3, reason: '' });
  });
  it('never lets a scan that did not run, or did not read everything, read as a pass', () => {
    expect(summaryLine(sum({ state: 'not-checked', files: 0, reason: 'Opengrep is not installed on this server, so nothing was checked.' }), ago)).toBe('Last code check ago(5): Opengrep is not installed on this server, so nothing was checked.');
    expect(summaryLine(sum({ state: 'partial', reason: 'Opengrep listed 1 error.' }), ago)).toBe('Last code check ago(5): 12 rules ran on 40 files; none matched. Not everything was checked: Opengrep listed 1 error.');
    expect(summaryLine(sum(), ago)).toBe('Last code check ago(5): 12 rules ran on 40 files; none matched. That means none of these rules matched, not that the code is secure.');
    expect(summaryLine(sum({ findings: 1, more: 3, rules: 1, files: 1 }), ago)).toBe('Last code check ago(5): 1 rule ran on 1 file; 1 finding, 3 more not recorded.');
    // A complete scan that found something never says that nothing matched.
    expect(summaryLine(sum({ findings: 2 }), ago)).toBe('Last code check ago(5): 12 rules ran on 40 files; 2 findings.');
    expect(summaryLine(sum({ findings: 0, more: 4 }), ago)).toBe('Last code check ago(5): 12 rules ran on 40 files; 0 findings, 4 more not recorded.');
  });
  it('says when it cannot run yet', () => {
    const base = { project: '/p', installed: true, sandbox: true, rules: 12, running: false, busyWith: null, last: null };
    expect(notReady(null)).toBe('');
    expect(notReady(base)).toBe('');
    expect(notReady({ ...base, installed: false })).toMatch(/^Opengrep is not installed/);
    expect(notReady({ ...base, sandbox: false })).toMatch(/sandbox/);
  });
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'code-check', title: 'Free-licence code check', description: '', group: 'safety', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'errors.button')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'errors.button')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('CodeCheck', () => {
  let calls: Array<{ url: string; method: string; body?: string }> = [];
  let status: Record<string, unknown> = {};
  let ran = false;
  const json = (v: unknown, code = 200) => new Response(JSON.stringify(v), { status: code, headers: { 'content-type': 'application/json' } });
  beforeEach(() => {
    calls = [];
    ran = false;
    status = { project: '/srv/p/demo', installed: true, sandbox: true, rules: 12, running: false, busyWith: null, last: null };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.startsWith('/api/code-check/status')) return json(status);
      if (url === '/api/code-check/run') { ran = true; status = { ...status, running: true }; return json({ started: true, joined: false }); }
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
  const session = { id: 'S1', tmux: 'cw-demo-1', status: 'idle', cwd: '/srv/p/demo' } as unknown as SessionView;
  const show = (project: string | null = '/srv/p/demo') => render(createElement(CodeCheck, { session, project }));

  it('starts the check, shows that it is going, then what it came to', async () => {
    show();
    await waitFor(() => expect((screen.getByTestId('code-check-run') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('code-check-run'));
    await waitFor(() => expect(screen.getByTestId('code-check-status').textContent).toMatch(/^Checking/));
    const post = calls.find((c) => c.url === '/api/code-check/run')!;
    expect(post.method).toBe('POST');
    expect(JSON.parse(post.body!)).toEqual({ project: '/srv/p/demo' });
    expect(ran).toBe(true);
    // The scan ends: the next poll shows no scan going and a result newer than the press.
    status = { ...status, running: false, last: sum({ findings: 2, at: Date.now() + 1000 }) };
    await waitFor(() => screen.getByRole('status'), { timeout: 5000 });
    expect(screen.getByRole('status').textContent).toMatch(/^Last code check .+: 12 rules ran on 40 files; 2 findings\.$/);
    expect(await scan(document.body)).toEqual([]);
  });

  it('shows the result even when the server\'s clock is behind this browser\'s (the press is never compared with the server\'s time)', async () => {
    status = { ...status, last: sum({ at: Date.now() - 120_000 }) };
    show();
    await waitFor(() => expect((screen.getByTestId('code-check-run') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('code-check-run'));
    await waitFor(() => expect(screen.getByTestId('code-check-status').textContent).toMatch(/^Checking/));
    // The server stamps its result a minute earlier than the browser's clock says the press was.
    status = { ...status, running: false, last: sum({ findings: 1, at: Date.now() - 60_000 }) };
    await waitFor(() => screen.getByRole('status'), { timeout: 5000 });
    expect(screen.getByRole('status').textContent).toMatch(/1 finding/);
    expect((screen.getByTestId('code-check-run') as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not show a partial result as a success, and a note does not follow a change of project', async () => {
    status = { ...status, last: sum({ state: 'partial', reason: 'Opengrep listed 1 error.', at: 1 }) };
    const r = show();
    await waitFor(() => expect(screen.getByTestId('code-check-status').textContent).toMatch(/Not everything was checked/));
    fireEvent.click(screen.getByTestId('code-check-run'));
    await waitFor(() => expect(screen.getByTestId('code-check-status').textContent).toMatch(/^Checking/));
    status = { ...status, running: false, last: sum({ state: 'partial', reason: 'Opengrep listed 1 error.', at: Date.now() + 1000 }) };
    await waitFor(() => screen.getByRole('status'), { timeout: 5000 });
    expect(screen.getByRole('status').getAttribute('style')).toMatch(/red|Red|danger|color/);
    r.rerender(createElement(CodeCheck, { session, project: '/srv/p/other' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('says why it cannot run: no project, Opengrep missing, another scan going', async () => {
    show(null);
    expect((screen.getByTestId('code-check-run') as HTMLButtonElement).disabled).toBe(true);
    expect(calls).toEqual([]);
    cleanup();
    status = { ...status, installed: false };
    show();
    await waitFor(() => expect(screen.getByTestId('code-check-status').textContent).toMatch(/^Opengrep is not installed/));
    expect((screen.getByTestId('code-check-run') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    status = { ...status, installed: true, busyWith: 'other-project' };
    show();
    await waitFor(() => expect(screen.getByTestId('code-check-status').textContent).toMatch(/^A scan of other-project is going/));
  });
});
