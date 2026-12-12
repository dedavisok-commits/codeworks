import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

// Resume from the History panel (the phone layout's Sessions panel) with another session running in the same folder:
// it asks first (the browser's confirm box there), as Home's Resume does. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/History/History.mates.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const ENTRY = { id: '11111111-2222-3333-4444-555555555555', cwd: '/srv/www/test', project: 'test', title: 'Fix the login', startedAt: 1, lastActivity: 2, messageCount: 3, sizeBytes: 10 };
const MATE = { id: 'M1', tmux: 'cw-test-3', project: 'test', cwd: '/srv/www/test', status: 'working', activity: '', lastEventAt: 1, outside: false, files: [], fileCount: 0 };
const calls: string[] = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string) => {
      calls.push(p);
      if (p.startsWith('/api/history?')) return { sessions: [ENTRY], total: 1, projects: ['test'] };
      if (p.startsWith('/api/history/')) return { session: ENTRY, messages: [], total: 0, model: '', contextTokens: 0, compactions: 0 };
      if (p.startsWith('/api/sessions-in-folder')) return { mates: [MATE] };
      if (p === '/api/sessions') return { tmux: 'cw-new-1' };
      return {};
    }),
  };
});
vi.mock('../../layout/dock', () => ({ openTerminal: vi.fn() }));

const { default: HistoryPanel } = await import('./index');

async function clickResume() {
  render(createElement(HistoryPanel));
  fireEvent.click(await screen.findByText('Fix the login'));
  fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
}

beforeEach(() => { calls.length = 0; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('History › Resume with another session in the folder', () => {
  it('asks first, and Cancel starts nothing', async () => {
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    await clickResume();
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(String((ask.mock.calls[0] as unknown[])[0])).toContain('cw-test-3 is running here');
    expect(calls).toContain(`/api/sessions-in-folder?folder=%2Fsrv%2Fwww%2Ftest&except=${ENTRY.id}`);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(false));
    expect(calls).not.toContain('/api/sessions');
  });

  it('OK resumes it', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    await clickResume();
    await waitFor(() => expect(calls).toContain('/api/sessions'));
  });
});
