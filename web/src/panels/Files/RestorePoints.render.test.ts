import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import type { ProjectInfo } from '../../lib/types';

// The Changes window's Restore points tab (RestorePoints.tsx; server: services/restorePoints.ts). Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Files/RestorePoints.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const NOW = Date.now();
let CHANGES: Array<Record<string, string>> = [];
const BASE_CHANGES = [{ path: 'index.php', status: 'changed' }, { path: 'old.txt', status: 'removed-since' }, { path: 'extra.js', status: 'added-since' }];
const calls: Array<{ path: string; opts?: { method?: string; body?: unknown } }> = [];
let listing: Record<string, unknown> = {};
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { method?: string; body?: unknown }) => {
      calls.push({ path: p, opts });
      if (p.startsWith('/api/restore?')) return listing;
      if (p.startsWith('/api/restore/changes')) return { changes: CHANGES };
      if (p.startsWith('/api/restore/file')) return { path: 'index.php', then: 'a', now: 'b', language: 'php', status: 'changed' };
      if (p === '/api/restore') return { restored: [{ path: 'index.php', action: 'written back' }, { path: 'old.txt', action: 're-created' }, { path: 'extra.js', action: 'deleted' }], failed: [], same: [], undoId: '999' };
      if (p === '/api/restore/enabled' || p === '/api/restore/point') return { ok: true };
      if (p.startsWith('/api/files/tree')) return { entries: [] };
      if (p.startsWith('/api/git/branches')) return { current: null, branches: [] };
      return {};
    }),
  };
});
vi.mock('@monaco-editor/react', () => ({ default: () => null, DiffEditor: () => null }));
vi.mock('./monaco', () => ({ monaco: {} }));
vi.mock('./files.css', () => ({}));

const { default: RestorePoints } = await import('./RestorePoints');
const { default: FilesPanel } = await import('./index');
const { useApp } = await import('../../store/app');

const FOLDER = '/srv/www/test';
const POINTS = [
  { id: String(NOW - 60_000), at: NOW - 60_000, reason: 'prompt', text: 'make the header blue', changed: 3 },
  { id: String(NOW - 120_000), at: NOW - 120_000, reason: 'step', text: 'Build the page', changed: 0 },
  { id: `skip-${NOW - 180_000}`, at: NOW - 180_000, reason: 'prompt', text: 'add videos', changed: null, skipped: 'Skipped: it would have stored 300 MB of new or changed files (the limit is 200 MB).' },
];
const show = () => render(createElement(RestorePoints, { folder: FOLDER, tabs: null, theme: 'vs-dark', fontSize: 13, refreshSeq: 0 }));

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  listing = { folder: FOLDER, enabled: true, points: POINTS };
  CHANGES = BASE_CHANGES;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('the Restore points tab', () => {
  it('shows the switch, Take a point now, and the points newest first with what each was and how many files differ', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId(`point-${POINTS[0].id}`)).toBeTruthy());
    expect((screen.getByTestId('restore-switch') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Restore points for this project:/).textContent).toContain('On');
    const first = screen.getByTestId(`point-${POINTS[0].id}`).textContent ?? '';
    expect(first).toContain('Prompt');
    expect(first).toContain('make the header blue');
    expect(first).toContain('3 files differ from now');
    expect(screen.getByTestId(`point-${POINTS[1].id}`).textContent).toContain('Same as now');
    expect(screen.getByTestId(`point-${POINTS[2].id}`).textContent).toContain('limit is 200 MB');
    fireEvent.click(screen.getByTestId('restore-take'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/restore/point')).toBe(true));
    fireEvent.click(screen.getByTestId('restore-switch'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/restore/enabled')?.opts).toMatchObject({ method: 'PUT', body: { folder: FOLDER, on: false } }));
  });

  it('says why a project can never have them, with no switch', async () => {
    listing = { folder: FOLDER, enabled: false, refused: "The helper's project (notes) can't have restore points.", points: [] };
    show();
    await waitFor(() => expect(screen.getByTestId('restore-refused').textContent).toContain('helper'));
    expect(screen.queryByTestId('restore-switch')).toBeNull();
    expect(screen.queryByTestId('restore-take')).toBeNull();
  });

  it('lists the files of a point; Put back everything confirms every file and what happens to it, then offers Undo', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId(`point-${POINTS[0].id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`point-${POINTS[0].id}`));
    await waitFor(() => expect(screen.getByTestId('restore-file-index.php')).toBeTruthy());
    expect(screen.getByTestId('restore-file-old.txt').textContent).toContain('deleted since');
    expect(screen.getByTestId('restore-file-extra.js').textContent).toContain('new since');
    fireEvent.click(screen.getByTestId('restore-file-index.php'));
    await waitFor(() => expect(screen.getByTestId('restore-one')).toBeTruthy());
    fireEvent.click(screen.getByTestId('restore-all'));
    const dialog = await screen.findByTestId('restore-confirm');
    const text = dialog.textContent ?? '';
    expect(text).toContain('index.php: written back to how it was');
    expect(text).toContain('old.txt: re-created');
    expect(text).toContain('extra.js: deleted (it is new since then)');
    expect(text).toContain('first takes a fresh restore point');
    fireEvent.click(screen.getByTestId('restore-confirm-go'));
    await waitFor(() => expect(screen.getByTestId('restore-result').textContent).toContain('Put back 3 files'));
    // Exactly the files the dialog listed, with what it said about each.
    expect(calls.find((c) => c.path === '/api/restore')?.opts?.body).toEqual({ folder: FOLDER, id: POINTS[0].id, paths: BASE_CHANGES });
    // Undo puts back only the files this restore touched, never everything else that changed since.
    CHANGES = [...BASE_CHANGES, { path: 'unrelated.txt', status: 'changed' }];
    fireEvent.click(screen.getByTestId('restore-undo'));
    await waitFor(() => expect(screen.getByTestId('restore-confirm').textContent).toContain('Undo the restore?'));
    expect(calls.some((c) => c.path.includes('/api/restore/changes') && c.path.includes('id=999'))).toBe(true);
    expect(screen.getByTestId('restore-confirm').textContent).not.toContain('unrelated.txt');
    calls.length = 0;
    fireEvent.click(screen.getByTestId('restore-confirm-go'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/restore')?.opts?.body).toEqual({ folder: FOLDER, id: '999', paths: BASE_CHANGES }));
  });

  it('Put back this file sends only that file', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId(`point-${POINTS[0].id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`point-${POINTS[0].id}`));
    fireEvent.click(await screen.findByTestId('restore-file-index.php'));
    fireEvent.click(await screen.findByTestId('restore-one'));
    expect((await screen.findByTestId('restore-confirm')).textContent).toContain('Put back this file?');
    fireEvent.click(screen.getByTestId('restore-confirm-go'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/restore')?.opts?.body).toEqual({ folder: FOLDER, id: POINTS[0].id, paths: [{ path: 'index.php', status: 'changed' }] }));
  });

  it('says which files are left alone and why, and never counts them as put back', async () => {
    CHANGES = [{ path: 'index.php', status: 'changed' }, { path: '.env', status: 'removed-since', leftAlone: "It's there now but isn't recorded (ignored, over 5 MB or inside another git repository), so it was left alone." }];
    show();
    fireEvent.click(await screen.findByTestId(`point-${POINTS[0].id}`));
    expect((await screen.findByTestId('restore-file-.env')).textContent).toContain('left alone');
    fireEvent.click(screen.getByTestId('restore-all'));
    const text = (await screen.findByTestId('restore-confirm')).textContent ?? '';
    expect(text).toContain(".env: left alone. It's there now but isn't recorded");
    expect(text).toContain('files over 5 MB');
    expect(screen.getByTestId('restore-confirm-go').textContent).toBe('Put back 1 file');
  });

  it('marks a point taken late after its prompt', async () => {
    listing = { folder: FOLDER, enabled: true, points: [{ ...POINTS[0], lateMs: 7000 }] };
    show();
    expect((await screen.findByTestId(`point-${POINTS[0].id}`)).textContent).toContain('Taken 7 s after the prompt');
  });

  it('is a tab of the Files/Changes window', async () => {
    useApp.setState({ projects: [{ name: 'test', path: FOLDER, root: '/srv/www' }] as ProjectInfo[], sessions: [], activeTmux: null, events: [], fileVersions: {}, settings: null, loadProjects: async () => undefined });
    render(createElement(FilesPanel, { params: { tab: 'restore' } }));
    await waitFor(() => expect(screen.getByTestId('restore-points')).toBeTruthy());
    expect(screen.getByRole('tab', { name: 'Restore points' }).getAttribute('aria-selected')).toBe('true');
  });
});
