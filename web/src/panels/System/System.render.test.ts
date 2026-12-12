import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, within } from '@testing-library/react';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/System/System.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// What GET /api/system answers (the shape the server sends), with two disks: / and /data.
const info = {
  at: Date.now(), host: 'testbox',
  cpu: { percent: 37.5, cores: 8 },
  load: [0.5, 0.75, 1.25],
  uptimeSec: 90061,
  mem: { totalKb: 16 * 1024 * 1024, usedKb: 4 * 1024 * 1024, percent: 25, swapTotalKb: 0, swapUsedKb: 0 },
  disks: [
    { path: '/', label: 'System', totalBytes: 100 * 2 ** 30, usedBytes: 40 * 2 ** 30, percent: 40 },
    { path: '/data', label: 'Data', totalBytes: 500 * 2 ** 30, usedBytes: 475 * 2 ** 30, percent: 95 },
  ],
  processes: [
    { pid: 4242, user: 'owner', command: 'node server.js', cpu: 12.34, mem: 3.21, elapsed: '01:02:03' },
    { pid: 77, user: 'root', command: 'mariadbd', cpu: 1.5, mem: 9.9, elapsed: '5-00:00:00' },
  ],
  docker: { installed: false },
  services: { apache2: 'active', mariadb: 'failed' },
  codeworks: { uptimeSec: 3600, events: 1234, dbBytes: 2 * 2 ** 20, hookEvents: 9876, lastHookAt: 0, wsClients: 2, termClients: 1, lastError: null },
};

const asked: string[] = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { asked.push(p); return info; }) };
});

const { default: SystemPanel } = await import('./index');

beforeEach(() => {
  asked.length = 0;
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const gauge = (id: string) => document.querySelector(`[data-gauge="${id}"]`) as HTMLElement | null;

describe.skipIf(!reactDevBuild)('System pane', () => {
  it('shows the CPU and RAM gauges and one disk gauge for each disk the server reports (/ and /data)', async () => {
    render(createElement(SystemPanel));
    await screen.findByText('testbox');
    expect(asked).toContain('/api/system');

    expect(gauge('cpu')?.textContent).toContain('CPU');
    expect(gauge('cpu')?.textContent).toContain('38%');
    expect(gauge('cpu')?.textContent).toContain('load 0.50 0.75 1.25');
    expect(gauge('ram')?.textContent).toContain('25%');
    expect(gauge('ram')?.textContent).toContain('4.0 GB of 16.0 GB');

    expect(gauge('disk:/')?.textContent).toContain('System (/)');
    expect(gauge('disk:/')?.textContent).toContain('40%');
    expect(gauge('disk:/data')?.textContent).toContain('Data (/data)');
    expect(gauge('disk:/data')?.textContent).toContain('95%');
    // A nearly full disk is marked critical.
    expect(gauge('disk:/data')?.className).toContain('crit');
    expect(document.querySelectorAll('[data-card="disks"] [data-gauge^="disk:"]')).toHaveLength(2);
  });

  it('shows the CodeWorks health card with the number of hook events received', async () => {
    render(createElement(SystemPanel));
    await screen.findByText('testbox');
    const card = document.querySelector('[data-card="codeworks"]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('CodeWorks health');
    const label = within(card).getByText('Hook events received');
    expect(label.nextElementSibling?.textContent).toBe('9876');
    expect(within(card).getByText('Last hook').nextElementSibling?.textContent).toBe('none yet');
  });

  it('shows the top processes by CPU in a table, one row per process', async () => {
    render(createElement(SystemPanel));
    await screen.findByText('Top processes by CPU');
    const table = document.querySelector('[data-table="procs"]') as HTMLTableElement;
    expect(table).toBeTruthy();
    const rows = table.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect([...rows[0]!.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['4242', 'owner', 'node server.js', '12.3', '3.2', '01:02:03']);
    expect(rows[1]!.textContent).toContain('mariadbd');
  });
});
