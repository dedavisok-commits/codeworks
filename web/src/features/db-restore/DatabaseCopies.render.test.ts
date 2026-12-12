import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// Database restore points' parts of the Restore points tab (DatabaseCopies.tsx; server: server/src/features/db-restore/).
// Invented stand-ins only. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/db-restore
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const FOLDER = '/srv/projects/test';
const PT = { id: '1793600000000', at: 1793600000000, reason: 'manual', text: 'Taken by hand' };
const calls: Array<{ path: string; body?: unknown }> = [];
let state: Record<string, unknown> = {};
let putBackFiles: unknown = null;
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { body?: unknown }) => {
      calls.push({ path: p, body: opts?.body });
      if (p.startsWith('/api/db-restore?')) return state;
      if (p.startsWith('/api/db-restore/compare')) return { database: 'shop', then: { customers: 2, orders: 3 }, now: { customers: 2, orders: 0, extra: 5 }, added: ['extra'], gone: [], notInnodb: [] };
      if (p === '/api/db-restore/restore') return { database: 'shop', undoId: '1793600009999', undoAt: 1793600009999, tables: { customers: 2, orders: 3 }, dropped: ['extra'], files: putBackFiles };
      return {};
    }),
  };
});

const { DatabaseCopies, PointDatabase } = await import('./DatabaseCopies');
let reloads = 0;
const COPY = { point: PT.id, db: 'shop', database: 'shop', at: PT.at, bytes: 4096, tables: { customers: 2, orders: 3 } };

beforeEach(() => {
  calls.length = 0; reloads = 0; putBackFiles = null;
  state = { folder: FOLDER, enabled: true, own: false, databases: [{ id: 'shop', database: 'shop', login: null }], copies: { [PT.id]: [COPY] }, busy: null };
});
afterEach(() => cleanup());

describe.skipIf(!reactDevBuild)('database copies', () => {
  it('says which databases are copied, and (home) takes a restore login', async () => {
    render(createElement(DatabaseCopies, { folder: FOLDER, seq: 1, reload: () => undefined }));
    await waitFor(() => expect(screen.getByTestId('db-copies').textContent).toMatch(/no restore login yet/));
    expect(screen.getByTestId('db-copies').textContent).toMatch(/48-hour safety copies, not backups/);
    cleanup();
    // The keeping time set in Data and retention, not a fixed 48 hours.
    state = { ...state, keepHours: 6 };
    render(createElement(DatabaseCopies, { folder: FOLDER, seq: 2, reload: () => undefined }));
    await waitFor(() => expect(screen.getByTestId('db-copies').textContent).toMatch(/6-hour safety copies, not backups/));
    fireEvent.click(screen.getByTestId('dbr-login-shop'));
    fireEvent.change(screen.getByTestId('dbr-user'), { target: { value: 'shop_rw' } });
    fireEvent.change(screen.getByTestId('dbr-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('dbr-save'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/db-restore/login')?.body).toEqual({ folder: FOLDER, id: 'shop', user: 'shop_rw', password: 'pw' }));
  });

  it('home: the scratch login, until it is set no put-back; saved with only its user and password sent', async () => {
    render(createElement(DatabaseCopies, { folder: FOLDER, seq: 1, reload: () => undefined }));
    await waitFor(() => expect(screen.getByTestId('dbr-scratch').textContent).toMatch(/not set yet: no put-back/));
    fireEvent.click(screen.getByTestId('dbr-scratch-set'));
    fireEvent.change(screen.getByTestId('dbr-scratch-user'), { target: { value: 'scr_only' } });
    fireEvent.change(screen.getByTestId('dbr-scratch-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('dbr-scratch-save'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/db-restore/scratch-login')?.body).toEqual({ folder: FOLDER, user: 'scr_only', password: 'pw' }));
  });

  it('a point: row counts then and now before anything, new tables kept unless ticked, then the put-back', async () => {
    render(createElement(PointDatabase, { folder: FOLDER, point: PT, seq: 1, reload: () => { reloads++; } }));
    await waitFor(() => expect(screen.getByTestId('dbr-ask-shop')).toBeTruthy());
    fireEvent.click(screen.getByTestId('dbr-ask-shop'));
    await waitFor(() => expect(screen.getByTestId('dbr-confirm').textContent).toMatch(/orders30/));
    const box = screen.getByTestId('dbr-confirm').textContent ?? '';
    expect(box).toMatch(/Anything added or changed in those tables since is lost/);
    expect(box).toMatch(/extranot there5/);
    expect(calls.some((c) => c.path === '/api/db-restore/restore')).toBe(false);
    fireEvent.click(screen.getByTestId('dbr-drop-extra'));
    fireEvent.click(screen.getByTestId('dbr-go'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/db-restore/restore')?.body).toEqual({ folder: FOLDER, point: PT.id, id: 'shop', dropNew: ['extra'], files: false }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Put back the database shop from this point, and removed extra\. To undo it, pick the point "Before a restore" of .* \(1793600009999\)/));
    expect(reloads).toBe(1);
  });

  it('the database and the files: files that could not be put back or were left alone are named, with their own undo', async () => {
    putBackFiles = { restored: [{ path: 'src/a.php', action: 'written back' }], failed: [{ path: 'storage/app.log', why: 'permission denied' }], left: [{ path: '.env', why: 'not recorded now' }], same: [], undoId: '1793600008888' };
    render(createElement(PointDatabase, { folder: FOLDER, point: PT, seq: 1, reload: () => undefined }));
    await waitFor(() => expect(screen.getByTestId('dbr-ask-shop')).toBeTruthy());
    fireEvent.click(screen.getByTestId('dbr-ask-shop'));
    await waitFor(() => expect(screen.getByTestId('dbr-go').hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByTestId('dbr-files'));
    fireEvent.click(screen.getByTestId('dbr-go'));
    const banner = await waitFor(() => screen.getByRole('status'));
    expect(banner.textContent).toMatch(/1 file could not be put back: storage\/app\.log \(permission denied\)/);
    expect(banner.textContent).toMatch(/Left alone: \.env \(not recorded now\)/);
    expect(banner.textContent).toMatch(/1793600008888/);
    expect(banner.className).toMatch(/warn/);
  });

  it('a point with no copy draws nothing; a skipped copy says why; a busy project can\'t put back', async () => {
    state = { ...state, copies: {} };
    const { container, unmount } = render(createElement(PointDatabase, { folder: FOLDER, point: PT, seq: 1, reload: () => undefined }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(container.textContent).toBe('');
    unmount();
    state = { ...state, busy: 'Claude is working in this project (alpha).', copies: { [PT.id]: [COPY, { point: PT.id, db: 'logs', database: 'logs', at: PT.at, skipped: 'No restore login is set up for this database.' }] } };
    render(createElement(PointDatabase, { folder: FOLDER, point: PT, seq: 2, reload: () => undefined }));
    await waitFor(() => expect(screen.getByTestId('db-point').textContent).toMatch(/No restore login is set up/));
    expect((screen.getByTestId('dbr-ask-shop') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('dbr-ask-logs')).toBeNull();
  });

  it('a point whose database was unchanged still offers Put back (it uses the copy that holds it)', async () => {
    state = { ...state, copies: { [PT.id]: [{ ...COPY, sameAs: '1793599990000' }] } };
    render(createElement(PointDatabase, { folder: FOLDER, point: PT, seq: 3, reload: () => undefined }));
    await waitFor(() => expect(screen.getByTestId('db-point').textContent).toMatch(/unchanged since an earlier copy: the same files/));
    expect(screen.getByTestId('dbr-ask-shop')).toBeTruthy();
  });
});
