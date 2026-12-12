import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import SecurityScan from './SecurityScan';
import { changesWhy, cleanRead, cleanStatus, readLine, usageLine, type ScanRead, type ScanStatus } from './text';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { ProjectInfo } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The Security scan button and dialog. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/security-scan/SecurityScan.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const status = (over: Record<string, unknown> = {}) => ({
  project: '/srv/p/demo', name: 'demo', plugin: true, git: { repo: true, branch: 'work', base: 'main', ahead: 2, dirty: 0 },
  usage: { fiveHourPercent: 35, weekPercent: 10, fuel: null }, last: { at: null }, reports: ['CLAUDE-SECURITY-1'], sessions: [{ id: 'S1', name: 'alpha' }], ...over,
});

describe('the words', () => {
  it('reads the replies field by field', () => {
    expect(cleanStatus(null)).toBeNull();
    expect(cleanStatus({ name: 'x' })).toBeNull();
    expect(cleanStatus({ project: '/p', plugin: 'yes', git: 5, usage: { fiveHourPercent: 'x' }, reports: [1, 'a'], sessions: [{ id: 3 }, { id: 'S' }] })).toMatchObject({
      project: '/p', plugin: false, git: { repo: false, ahead: null, dirty: 0 }, usage: { fiveHourPercent: null, fuel: null }, reports: ['a'], sessions: [{ id: 'S', name: 'S' }],
    });
    expect(cleanRead({})).toBeNull();
    expect(cleanRead({ folder: 'F', findings: [{ id: 'F1', severity: 'weird', title: 5, pickable: true }, 'x', { id: 7, pickable: true }] })?.findings).toEqual([
      { id: 'F1', severity: 'unknown', title: '', file: null, line: null, pickable: true },
      { id: null, severity: 'unknown', title: '', file: null, line: null, pickable: false },
      { id: null, severity: 'unknown', title: '', file: null, line: null, pickable: false },
    ]);
  });
  it('says why the changes cannot be scanned, and what usage is', () => {
    const s = cleanStatus(status())!;
    expect(changesWhy(s)).toBe('');
    expect(changesWhy({ ...s, git: { ...s.git, ahead: 0 } } as ScanStatus)).toMatch(/Nothing to compare: this branch \(work\) has no commits that main lacks/);
    expect(changesWhy({ ...s, git: { ...s.git, repo: false } } as ScanStatus)).toMatch(/isn't a git repository/);
    // No base to compare with (no origin default branch, no main or master): said as that, not as "no commits".
    const noBase = changesWhy({ ...s, git: { ...s.git, branch: 'develop', base: null, ahead: null } } as ScanStatus);
    expect(noBase).toMatch(/no base branch to compare with/);
    expect(noBase).not.toMatch(/has no commits/);
    // A base, but no commit on this branch yet.
    expect(changesWhy({ ...s, git: { ...s.git, ahead: null } } as ScanStatus)).toMatch(/no commits yet/);
    expect(usageLine(s)).toBe('Your 5-hour usage is at 35%. This week: 10%.');
    expect(usageLine({ ...s, usage: { fiveHourPercent: null, weekPercent: null, fuel: null } })).toBe("Your 5-hour usage isn't known right now.");
  });
  it('says the findings are in the Error inbox only when some were filed, and counts the unfiled ones in words that fit', () => {
    const r = (findings: number, recorded: number, notRecorded: number) => ({ findings: Array.from({ length: findings }, () => ({})), more: false, recorded, notRecorded }) as unknown as ScanRead;
    expect(readLine(r(1, 0, 1))).toBe('1 finding read. It was not filed in the Error inbox: the Security list is full.');
    expect(readLine(r(0, 0, 0))).toBe('0 findings read.');
    expect(readLine(r(3, 3, 0))).toBe('3 findings read. They are in the Error inbox under Security (3 filed).');
    expect(readLine(r(3, 1, 2))).toBe('3 findings read. They are in the Error inbox under Security (1 filed). 2 were not filed: the Security list is full.');
    expect(readLine(r(2, 1, 1))).toBe('2 findings read. They are in the Error inbox under Security (1 filed). 1 was not filed: the Security list is full.');
  });
  it('is drawn on a project\'s row only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'security-scan', title: 'Security scan', description: '', group: 'safety', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'home.projectRow')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'home.projectRow')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('SecurityScan', () => {
  let calls: Array<{ url: string; method: string; body?: string }> = [];
  let st: Record<string, unknown> = {};
  let startRefusal = '';
  let startCode = '';
  let readReply: unknown = null;
  const json = (v: unknown, code = 200) => new Response(JSON.stringify(v), { status: code, headers: { 'content-type': 'application/json' } });
  const project = { name: 'demo', path: '/srv/p/demo', root: '/srv/p' } as ProjectInfo;
  beforeEach(() => {
    calls = []; startRefusal = ''; startCode = ''; readReply = null; st = status();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.startsWith('/api/security-scan/status')) return json(st);
      if (url === '/api/security-scan/start') return startRefusal && !(startCode && JSON.parse(String(init?.body)).anyway) ? json({ error: startRefusal, ...(startCode ? { code: startCode } : {}) }, 409) : json({ sessionId: 'N1', job: 'j1' });
      if (url === '/api/security-scan/read' && readReply) return json(readReply);
      if (url === '/api/security-scan/read') return json({ folder: 'CLAUDE-SECURITY-1', at: 1, older: true, findings: [{ id: 'F1', severity: 'high', title: '<img src=x onerror=alert(1)> SQL', file: 'a.php', line: 3, pickable: true }, { id: null, severity: 'low', title: 'No number', file: null, line: null, pickable: false }], more: false, unreadable: false, markdown: null, recorded: 2, notRecorded: 0 });
      if (url === '/api/security-scan/pick') return json({ jobs: ['j2'], already: 0 });
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const open = async () => { render(createElement(SecurityScan, { project })); fireEvent.click(screen.getByTestId('scan-open')); await waitFor(() => screen.getByTestId('scan-start')); };

  it('opens from the row, shows usage and the cost warning, and starts a scan of the changes at low effort', async () => {
    await open();
    expect(screen.getByTestId('scan-usage').textContent).toBe('Your 5-hour usage is at 35%. This week: 10%.');
    expect(document.body.textContent).toMatch(/can use a lot of your Claude allowance/);
    fireEvent.click(screen.getByTestId('scan-start'));
    await waitFor(() => screen.getByRole('status'));
    expect(screen.getByRole('status').textContent).toMatch(/new session is starting/);
    const post = calls.find((c) => c.url === '/api/security-scan/start')!;
    expect(JSON.parse(post.body!)).toEqual({ project: '/srv/p/demo', scope: 'changes', effort: 'low', mode: 'manual' });
    expect(await scan(document.body)).toEqual([]);
  });

  it('greys the start and points to the Mods window while the plugin is off; falls back to the whole repository when nothing is ahead', async () => {
    st = status({ plugin: false, git: { repo: true, branch: 'main', base: 'main', ahead: 0, dirty: 0 } });
    await open();
    expect((screen.getByTestId('scan-start') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('scan-noplugin').textContent).toMatch(/Mods window/);
    expect(screen.getByTestId('scan-why').textContent).toMatch(/Nothing to compare/);
  });

  it('shows the fuel stop\'s word and keeps the start greyed; shows a refusal', async () => {
    st = status({ usage: { fiveHourPercent: 95, weekPercent: null, fuel: 'The ceiling is 90%.' } });
    await open();
    expect((screen.getByTestId('scan-start') as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toMatch(/fuel stop is holding new work. The ceiling is 90%/);
  });

  it('reads the results as plain text, lists them, and sends the picked numbers to the chosen session', async () => {
    await open();
    fireEvent.click(screen.getByTestId('scan-read'));
    await waitFor(() => screen.getByTestId('scan-results'));
    const results = screen.getByTestId('scan-results');
    expect(results.textContent).toMatch(/older version|No findings does not mean/);
    expect(results.textContent).toContain('<img src=x onerror=alert(1)> SQL');
    expect(results.querySelector('img')).toBeNull();
    expect((screen.getByLabelText('Ask for a patch for this finding') as HTMLInputElement).disabled).toBe(true);
    const pick = screen.getByTestId('scan-pick') as HTMLButtonElement;
    expect(pick.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Ask for a patch for F1'));
    await waitFor(() => expect(pick.disabled).toBe(false));
    fireEvent.click(pick);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/security-scan/pick')).toBe(true));
    expect(JSON.parse(calls.find((c) => c.url === '/api/security-scan/pick')!.body!)).toEqual({ project: '/srv/p/demo', folder: 'CLAUDE-SECURITY-1', ids: ['F1'], sessionId: 'S1' });
    expect(await scan(document.body)).toEqual([]);
  });

  it('a clean report says it lists no findings and shows the Markdown, without calling the findings file unreadable', async () => {
    readReply = { folder: 'CLAUDE-SECURITY-1', at: 1, older: false, findings: [], more: false, unreadable: false, markdown: '# Report\nNo problems found.', recorded: 0, notRecorded: 0 };
    await open();
    fireEvent.click(screen.getByTestId('scan-read'));
    await waitFor(() => screen.getByTestId('scan-results'));
    const results = screen.getByTestId('scan-results');
    expect(results.textContent).toMatch(/The report lists no findings/);
    expect(results.textContent).not.toMatch(/could not be read/);
    expect(screen.getByTestId('scan-markdown').textContent).toContain('No problems found.');
  });

  it('starts in manual mode and warns in one line before auto is sent', async () => {
    await open();
    expect((screen.getByTestId('scan-mode') as HTMLSelectElement).value).toBe('manual');
    expect(screen.queryByTestId('scan-auto-warning')).toBeNull();
    fireEvent.change(screen.getByTestId('scan-mode'), { target: { value: 'auto' } });
    await waitFor(() => screen.getByTestId('scan-auto-warning'));
    expect(screen.getByTestId('scan-auto-warning').textContent).toMatch(/commands run without asking/);
    fireEvent.click(screen.getByTestId('scan-start'));
    await waitFor(() => screen.getByRole('status'));
    expect(JSON.parse(calls.find((c) => c.url === '/api/security-scan/start')!.body!).mode).toBe('auto');
  });

  it('offers Start another anyway when a scan is already lined up, and resends with anyway', async () => {
    startRefusal = 'A scan is already lined up in a session that is still running.'; startCode = 'scan-running';
    await open();
    fireEvent.click(screen.getByTestId('scan-start'));
    await waitFor(() => screen.getByTestId('scan-anyway'));
    fireEvent.click(screen.getByTestId('scan-anyway'));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/security-scan/start')).toHaveLength(2));
    expect(JSON.parse(calls.filter((c) => c.url === '/api/security-scan/start')[1].body!).anyway).toBe(true);
  });

  it('shows why a start was refused', async () => {
    startRefusal = "Claude Security isn't turned on for this project.";
    await open();
    fireEvent.click(screen.getByTestId('scan-start'));
    await waitFor(() => screen.getByRole('status'));
    expect(screen.getByRole('status').textContent).toMatch(/isn't turned on/);
  });
});
