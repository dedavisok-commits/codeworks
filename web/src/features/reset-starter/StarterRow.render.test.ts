import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// Reset to starter's row in the Restore points tab (StarterRow.tsx; server: server/src/features/reset-starter/).
// Invented stand-ins only. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/reset-starter/StarterRow.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const FOLDER = '/srv/www/test';
const calls: Array<{ path: string; body?: unknown }> = [];
let info: Record<string, unknown> = {};
let changes: Array<Record<string, string>> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { body?: unknown }) => {
      calls.push({ path: p, body: opts?.body });
      if (p.startsWith('/api/reset-starter?')) return info;
      if (p.startsWith('/api/restore/changes')) return { changes };
      if (p === '/api/reset-starter/mark') return { id: '2', at: 2, replaced: false };
      if (p === '/api/reset-starter/remove') return { removed: '1' };
      if (p === '/api/reset-starter/reset') return { restored: [{ path: 'main.py', action: 'written back' }, { path: 'new.py', action: 'deleted' }], left: [], failed: [], same: [], undoId: '9', aside: '.codeworks/reset/2026-11-01_10-00-00' };
      return {};
    }),
  };
});

const { StarterRow } = await import('./StarterRow');
const { feature } = await import('./index');
const NOW = Date.now();
let reloads = 0;
const show = () => render(createElement(StarterRow, { folder: FOLDER, seq: 1, reload: () => { reloads++; } }));

beforeEach(() => {
  calls.length = 0;
  reloads = 0;
  info = { folder: FOLDER, enabled: true, starter: { id: '1', at: NOW - 60_000, text: 'The starter', changed: 2 }, allowed: true, aside: '.codeworks/reset', asideBytes: 0 };
  changes = [{ path: 'main.py', status: 'changed' }, { path: 'new.py', status: 'added-since' }, { path: 'secret.env', status: 'added-since', leftAlone: 'It was there at the point but wasn\'t recorded then, so it was left alone.' }];
});
afterEach(() => cleanup());

describe.skipIf(!reactDevBuild)('Reset to starter', () => {
  it('plugs into the Restore points tab', () => {
    expect(feature.slots?.map((s) => s.slot)).toEqual(['restore.section']);
  });

  it('with no starter: says what one is, and marks one without asking', async () => {
    info = { ...info, starter: null, enabled: false };
    show();
    await waitFor(() => expect(screen.getByText(/No starter yet/)).toBeTruthy());
    expect(screen.queryByTestId('reset-starter-reset')).toBeNull();
    fireEvent.click(screen.getByTestId('reset-starter-mark'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/reset-starter/mark')).toBe(true));
    expect(calls.find((c) => c.path === '/api/reset-starter/mark')!.body).toEqual({ folder: FOLDER, replace: false });
    await waitFor(() => expect(screen.getByText(/Restore points are on for this project now/)).toBeTruthy());
    expect(reloads).toBe(1);
  });

  it('a starter that came with a course can be reset to, never replaced or removed', async () => {
    info = { ...info, starterFixed: true };
    show();
    await waitFor(() => expect(screen.getByTestId('reset-starter-fixed').textContent).toMatch(/your teacher's starting point/));
    expect(screen.getByTestId('reset-starter-reset')).toBeTruthy();
    expect(screen.queryByTestId('reset-starter-mark')).toBeNull();
    expect(screen.queryByTestId('reset-starter-remove')).toBeNull();
  });

  it('marking again asks first, then replaces', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('reset-starter-count').textContent).toBe('2 files differ from the starter'));
    fireEvent.click(screen.getByTestId('reset-starter-mark'));
    expect(screen.getByTestId('reset-starter-replace')).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/reset-starter/mark')).toBe(false);
    fireEvent.click(screen.getByTestId('reset-starter-replace-go'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/reset-starter/mark')?.body).toEqual({ folder: FOLDER, replace: true }));
  });

  it('Reset to starter lists each file and what happens to it, then sends exactly those files', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('reset-starter-reset')).toBeTruthy());
    fireEvent.click(screen.getByTestId('reset-starter-reset'));
    await waitFor(() => expect(screen.getByTestId('reset-starter-confirm')).toBeTruthy());
    const box = screen.getByTestId('reset-starter-confirm').textContent ?? '';
    expect(box).toMatch(/main\.py: put back to the starter \(your version is kept in the side folder\)/);
    expect(box).toMatch(/new\.py: deleted \(it is new since the starter/);
    expect(box).toMatch(/secret\.env: left alone/);
    expect(box).toMatch(/Not a clean slate/);
    expect(box).toMatch(/your commits stay/);
    expect(screen.getByTestId('reset-starter-go').textContent).toBe('Reset 2 files');
    fireEvent.click(screen.getByTestId('reset-starter-go'));
    await waitFor(() => expect(screen.getByTestId('reset-starter-result')).toBeTruthy());
    expect(calls.find((c) => c.path === '/api/reset-starter/reset')!.body).toEqual({ folder: FOLDER, id: '1', paths: changes.map((c) => ({ path: c.path, status: c.status })) });
    expect(screen.getByTestId('reset-starter-result').textContent).toMatch(/Reset 2 files to the starter\. Your earlier versions are in \.codeworks\/reset\/2026-11-01_10-00-00\./);
    expect(reloads).toBe(1);
  });

  it('the assignment file turns it off: no Reset, Mark or Remove, and the row names the file', async () => {
    info = { ...info, allowed: false, allowedWhy: "This project's assignment file (.codeworks/assignment.json) turns resetting off." };
    show();
    await waitFor(() => expect(screen.getByTestId('reset-starter-off').textContent).toMatch(/assignment file \(\.codeworks\/assignment\.json\) turns resetting off/));
    expect(screen.queryByTestId('reset-starter-reset')).toBeNull();
    expect(screen.queryByTestId('reset-starter-mark')).toBeNull();
    expect(screen.queryByTestId('reset-starter-remove')).toBeNull();
  });

  it('Remove the starter asks first, then removes the one shown', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('reset-starter-remove')).toBeTruthy());
    fireEvent.click(screen.getByTestId('reset-starter-remove'));
    expect(screen.getByTestId('reset-starter-remove-confirm')).toBeTruthy();
    fireEvent.click(screen.getByTestId('reset-starter-remove-go'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/reset-starter/remove')?.body).toEqual({ folder: FOLDER, id: '1' }));
    await waitFor(() => expect(screen.getByText(/The starter is removed/)).toBeTruthy());
    expect(reloads).toBe(1);
  });

  it('shows how much the earlier attempts take', async () => {
    info = { ...info, asideBytes: 3 * 1048576 };
    show();
    await waitFor(() => expect(screen.getByText(/Earlier attempts are kept in \.codeworks\/reset \(3\.0 MB\)/)).toBeTruthy());
  });

  it('a refused folder draws nothing', async () => {
    info = { folder: FOLDER, enabled: false, refused: 'Locked.', starter: null, allowed: false };
    const { container } = show();
    await waitFor(() => expect(calls.length).toBe(1));
    expect(container.textContent).toBe('');
  });
});
