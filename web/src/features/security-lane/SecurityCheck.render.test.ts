import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { useApp } from '../../store/app';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import SecurityCheck from './SecurityCheck';
import { cleanStatus, cleanWeekly, statusLines, weeklyWord } from './text';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { SOURCE_LABEL } from '../../win/parts/errorPrompt';
import { scan } from '../../test/a11y/scan';

// The Security check button in the Error inbox's button row. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/security-lane/SecurityCheck.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const ago = (t: number) => `ago(${t})`;

describe('the words', () => {
  it('reads the weekly reply field by field', () => {
    expect(cleanWeekly(null)).toBeNull();
    expect(cleanWeekly({ on: true })).toBeNull();
    expect(cleanWeekly({ on: 'x', preview: { approval: 'A', sends: 's', mode: 'plan', tokenCap: 7, next: [1, 'x'], warnings: [2, 'w'] } })).toMatchObject({ on: false, available: false, preview: { mode: 'plan', tokenCap: 7, next: [1], warnings: ['w'] } });
    expect(cleanWeekly({ preview: { approval: 'A', sends: 's', mode: 5, tokenCap: 'x' } })?.preview).toMatchObject({ mode: '', tokenCap: null });
    expect([weeklyWord({ on: true, paused: false }), weeklyWord({ on: false, paused: true }), weeklyWord({ on: false, paused: false })]).toEqual(['on', 'paused', 'off']);
  });
  it('reads the reply field by field', () => {
    expect(cleanStatus(null)).toBeNull();
    expect(cleanStatus({ name: 'x' })).toBeNull();
    expect(cleanStatus({ project: '/p', name: 5, git: 'yes', reviewAt: 'x', reviewCount: 3, patternAt: 7, open: 'q' })).toEqual({
      project: '/p', name: '', git: false, reviewAt: null, reviewCount: 3, patternAt: 7, patternHitAt: null, open: 0, cap: null,
    });
  });
  it('says plainly when checks are not running, so a quiet list is never taken for a clean project', () => {
    const base = { project: '/p', name: 'p', git: true, reviewAt: null, reviewCount: null, patternAt: null, patternHitAt: null, open: 0, cap: 100 };
    expect(statusLines(null, ago)).toEqual([]);
    expect(statusLines(base, ago)).toEqual(['Last security check: never.', "The pattern check hasn't looked at an edit in this project yet (it runs in sessions started after the feature was turned on)."]);
    expect(statusLines({ ...base, git: false, reviewAt: 5, reviewCount: 1, patternAt: 9 }, ago)).toEqual([
      "Not a git repository, so branch checks can't run.", 'Last security check: ago(5), 1 finding.', 'The pattern check last looked at an edit ago(9).',
    ]);
    expect(statusLines({ ...base, open: 100 }, ago)[0]).toBe('The Security list is full (100 open): more findings are not recorded until some are fixed or ignored.');
    expect(statusLines({ ...base, reviewAt: 5, reviewCount: 0 }, ago)[0]).toBe('Last security check: ago(5), 0 findings.');
  });
  it('is drawn only while the feature is on, and the inbox has a Security filter', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'security-lane', title: 'Security lane', description: '', group: 'safety', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'errors.button')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'errors.button')).toHaveLength(0);
    expect(SOURCE_LABEL.security).toBe('Security');
  });
});

describe.skipIf(!reactDevBuild)('SecurityCheck', () => {
  let calls: Array<{ url: string; method: string; body?: string }> = [];
  let status: Record<string, unknown> = {};
  let refuse = '';
  let checkReply: Record<string, unknown> = { already: false, job: 'j1' };
  let weeklyOn = false;
  let weekly: Record<string, unknown> = {};
  const json = (v: unknown, code = 200) => new Response(JSON.stringify(v), { status: code, headers: { 'content-type': 'application/json' } });
  beforeEach(() => {
    calls = [];
    refuse = '';
    checkReply = { already: false, job: 'j1' };
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    weeklyOn = false;
    weekly = { available: true, git: true, on: false, paused: false, pausedWhy: null, nextAt: null, last: null, preview: { schedule: 'weekly on sunday at 3am', model: 'sonnet', mode: 'plan', tokenCap: 5_000_000, sends: 'This is a scheduled run.\n\nRun the review.', approval: 'A1', next: [4_000_000_000_000], warnings: ['The Hard fuel stop is off, so it will not pause a run.'] } };
    status = { project: '/srv/p/demo', name: 'demo', git: true, reviewAt: null, reviewCount: null, patternAt: null, patternHitAt: null, open: 0 };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.startsWith('/api/security-lane/status')) return json(status);
      if (url.startsWith('/api/security-lane/weekly') && (init?.method ?? 'GET') === 'GET') return json(weekly);
      if (url === '/api/security-lane/weekly') { weeklyOn = JSON.parse(String(init?.body)).on; weekly = { ...weekly, on: weeklyOn }; return json({ on: weeklyOn }); }
      if (url === '/api/security-lane/check') return refuse ? json({ error: refuse }, 409) : json(checkReply);
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const running = { id: 'S1', tmux: 'cw-demo-1', status: 'idle', cwd: '/srv/p/demo' } as unknown as SessionView;
  const show = (session = running, project: string | null = '/srv/p/demo') => render(createElement(SecurityCheck, { session, project }));

  it('shows what is and is not running, and sends the press with the project and this session', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('security-status').textContent).toMatch(/^Last security check: never\./));
    expect(calls.some((c) => c.url === '/api/security-lane/status?project=%2Fsrv%2Fp%2Fdemo')).toBe(true);
    fireEvent.click(screen.getByTestId('security-check'));
    await waitFor(() => screen.getByRole('status'));
    expect(screen.getByRole('status').textContent).toMatch(/^Lined up in this session's Up next\./);
    const post = calls.find((c) => c.url === '/api/security-lane/check')!;
    expect(post.method).toBe('POST');
    expect(JSON.parse(post.body!)).toEqual({ project: '/srv/p/demo', sessionId: 'S1' });
    expect(await scan(document.body)).toEqual([]);
  });

  it('a check already in Up next that did not send is named as such, with Try again, not "already lined up"', async () => {
    checkReply = { already: true, failed: true, job: 'j1' };
    show();
    await waitFor(() => expect((screen.getByTestId('security-check') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('security-check'));
    await waitFor(() => screen.getByRole('status'));
    expect(screen.getByRole('status').textContent).toMatch(/did not send.*press Try again/);
  });

  it('says why it cannot run: no project, a session that is not running; and shows a refusal', async () => {
    show(running, null);
    expect((screen.getByTestId('security-check') as HTMLButtonElement).disabled).toBe(true);
    expect(calls).toEqual([]);
    cleanup();
    show({ ...running, status: 'done' } as SessionView);
    expect((screen.getByTestId('security-check') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    refuse = "This project isn't a git repository, so there are no branch changes for /security-review to look at.";
    show();
    await waitFor(() => expect((screen.getByTestId('security-check') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('security-check'));
    await waitFor(() => screen.getByRole('status'));
    expect(screen.getByRole('status').textContent).toMatch(/isn't a git repository/);
  });

  it('the weekly pass is off until turned on: the dialog shows the exact text first, and turning on sends the approval it showed', async () => {
    show();
    await waitFor(() => screen.getByTestId('weekly-open'));
    expect(screen.getByTestId('weekly-open').textContent).toBe('Weekly pass: off');
    fireEvent.click(screen.getByTestId('weekly-open'));
    await waitFor(() => screen.getByTestId('weekly-sends'));
    expect(screen.getByTestId('weekly-sends').textContent).toContain('Run the review.');
    expect(document.body.textContent).toMatch(/weekly on sunday at 3am.*sonnet model/);
    expect(screen.getByTestId('weekly-limits').textContent).toBe('Runs in plan mode: it cannot edit files. Each run stops at about 5,000,000 tokens (an estimate).');
    expect(await scan(document.body)).toEqual([]);
    fireEvent.click(screen.getByTestId('weekly-on'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/security-lane/weekly' && c.method === 'POST')).toBe(true));
    expect(JSON.parse(calls.find((c) => c.url === '/api/security-lane/weekly' && c.method === 'POST')!.body!)).toEqual({ project: '/srv/p/demo', on: true, approval: 'A1' });
  });

  it('the weekly pass is read again when its dialog opens and when the inbox changes, so a job paused meanwhile is not shown as on', async () => {
    weekly = { ...weekly, on: true, last: { at: 1, status: 'ok', why: null } };
    show();
    await waitFor(() => expect(screen.getByTestId('weekly-open').textContent).toBe('Weekly pass: on'));
    // The job paused itself (a stuck run) after the inbox was opened.
    weekly = { ...weekly, on: false, paused: true, pausedWhy: 'a run got stuck', last: { at: 2, status: 'stuck', why: 'no answer' } };
    fireEvent.click(screen.getByTestId('weekly-open'));
    await waitFor(() => screen.getByTestId('weekly-on'));
    expect(screen.getByTestId('weekly-on').textContent).toBe('Resume weekly pass');
    expect(document.body.textContent).toMatch(/Last run: stuck \(no answer\)/);
    expect(screen.queryByTestId('weekly-off')).toBeNull();
    fireEvent.click(screen.getByText('Close'));
    // Turned on again elsewhere: the next change in the inbox brings the button up to date without opening the dialog.
    weekly = { ...weekly, on: true, paused: false, pausedWhy: null };
    act(() => { useApp.setState({ errorsVersion: useApp.getState().errorsVersion + 1 }); });
    await waitFor(() => expect(screen.getByTestId('weekly-open').textContent).toBe('Weekly pass: on'));
  });

  it('the weekly pass cannot be turned on without Repeating jobs or git, and is hidden without a project', async () => {
    weekly = { ...weekly, available: false, git: false };
    show();
    await waitFor(() => screen.getByTestId('weekly-open'));
    fireEvent.click(screen.getByTestId('weekly-open'));
    await waitFor(() => screen.getByTestId('weekly-on'));
    expect((screen.getByTestId('weekly-on') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    show(running, null);
    expect(screen.queryByTestId('weekly-open')).toBeNull();
  });
});
