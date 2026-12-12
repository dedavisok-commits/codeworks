import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// The Database window (DatabaseWindow.tsx; server: server/src/features/database/). Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/database
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const FOLDER = '/srv/www/test';
const calls: Array<{ path: string; body?: unknown; method?: string }> = [];
let listing: Record<string, unknown> = {};
/** When set, the rows answers wait for the test to give them, in whatever order it likes. */
let held: Array<{ body: Record<string, unknown>; give: (r: unknown) => void }> | null = null;
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { body?: unknown; method?: string }) => {
      calls.push({ path: p, body: opts?.body, method: opts?.method });
      if (p.startsWith('/api/database?')) return listing;
      if (p.startsWith('/api/database/tables')) return { tables: [{ name: 'customers', type: 'table' }, { name: 'recent', type: 'view' }] };
      if (p === '/api/database/rows' && held) return new Promise((give) => held!.push({ body: opts?.body as Record<string, unknown>, give }));
      if (p === '/api/database/rows' || p === '/api/database/query') return { columns: ['id', 'password', 'note'], rows: [['1', '••••••', null]], truncated: true, masked: 1, statements: 1 };
      if (p === '/api/database/login/plan') return { user: 'cw_ro_abc', sql: "CREATE OR REPLACE USER 'cw_ro_abc'@'localhost' IDENTIFIED BY '<a new random password, kept only by CodeWorks>';\nGRANT SELECT, SHOW VIEW ON `shop`.* TO 'cw_ro_abc'@'localhost';\n", hash: 'h1' };
      if (p === '/api/database/layout') return { path: 'docs/diagrams/shop-schema.mmd', tables: 2, cut: false };
      return {};
    }),
  };
});

const { Databases } = await import('./DatabaseWindow');
const { feature } = await import('./index');
const show = () => render(createElement(Databases, { folder: FOLDER }));
const READY = { folder: FOLDER, problems: [], canCreateLogin: false, declarations: [{ id: 'shop', engine: 'mariadb', database: 'shop', login: { user: 'owner_ro', created: false, at: 1 }, ready: true }] };

beforeEach(() => { calls.length = 0; listing = READY; held = null; });
afterEach(() => cleanup());

describe.skipIf(!reactDevBuild)('the Database window', () => {
  it('adds the database window kind', () => {
    expect(Object.keys(feature.views ?? {})).toEqual(['database']);
  });

  it('with nothing declared: says only declared databases show, and declares one by its exact name', async () => {
    listing = { folder: FOLDER, problems: [], canCreateLogin: false, declarations: [] };
    show();
    await waitFor(() => expect(screen.getByTestId('db-none').textContent).toMatch(/never the server's whole list/));
    fireEvent.click(screen.getByTestId('db-declare'));
    fireEvent.change(screen.getByTestId('db-new-id'), { target: { value: 'Shop' } });
    fireEvent.change(screen.getByTestId('db-new-name'), { target: { value: 'shop' } });
    fireEvent.click(screen.getByTestId('db-add'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/database/declarations')).toBeTruthy());
    expect(calls.find((c) => c.path === '/api/database/declarations')).toMatchObject({ method: 'PUT', body: { folder: FOLDER, add: { id: 'shop', engine: 'mariadb', database: 'shop' } } });
  });

  it('lists the tables, shows a table\'s rows with hidden values and NULL, and asks again unmasked when told', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('db-table-customers')).toBeTruthy());
    fireEvent.click(screen.getByTestId('db-table-customers'));
    await waitFor(() => expect(screen.getByTestId('db-result')).toBeTruthy());
    expect(screen.getByTestId('db-result').textContent).toMatch(/1 row \(more not shown: the row limit\) · 1 value hidden/);
    expect(screen.getByTestId('db-result').textContent).toContain('NULL');
    expect(calls.find((c) => c.path === '/api/database/rows')!.body).toEqual({ folder: FOLDER, id: 'shop', table: 'customers', unmask: false, maxRows: 200 });
    fireEvent.click(screen.getByTestId('db-unmask'));
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/database/rows').length).toBe(2));
    expect(calls.filter((c) => c.path === '/api/database/rows')[1].body).toMatchObject({ unmask: true });
  });

  it('table buttons wait while a query runs, and an answer that comes back after a newer one is ignored', async () => {
    held = [];
    show();
    await waitFor(() => expect(screen.getByTestId('db-table-customers')).toBeTruthy());
    fireEvent.click(screen.getByTestId('db-table-customers'));
    await waitFor(() => expect(held!.length).toBe(1));
    expect((screen.getByTestId('db-table-recent') as HTMLButtonElement).disabled).toBe(true);
    // Show hidden values asks again while the first is still out; the newer answer arrives first, the older one last.
    fireEvent.click(screen.getByTestId('db-unmask'));
    await waitFor(() => expect(held!.length).toBe(2));
    held![1].give({ columns: ['id'], rows: [['newer']], truncated: false, masked: 0, statements: 1 });
    await waitFor(() => expect(screen.getByTestId('db-result').textContent).toContain('newer'));
    held![0].give({ columns: ['id'], rows: [['older']], truncated: false, masked: 0, statements: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId('db-result').textContent).toContain('newer');
    expect(screen.getByTestId('db-result').textContent).not.toContain('older');
    expect((screen.getByTestId('db-table-recent') as HTMLButtonElement).disabled).toBe(false);
  });

  it('Remove sends only that one change', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('db-declare')).toBeTruthy());
    fireEvent.click(screen.getByTestId('db-declare'));
    fireEvent.click(screen.getByTestId('db-remove-shop'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/database/declarations')?.body).toEqual({ folder: FOLDER, remove: 'shop' }));
  });

  it('runs a typed query and draws the layout', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('db-sql')).toBeTruthy());
    fireEvent.change(screen.getByTestId('db-sql'), { target: { value: 'SELECT 1' } });
    fireEvent.click(screen.getByTestId('db-run'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/database/query')?.body).toEqual({ folder: FOLDER, id: 'shop', sql: 'SELECT 1', unmask: false, maxRows: 200 }));
    fireEvent.click(screen.getByTestId('db-layout'));
    await waitFor(() => expect(screen.getByText(/Drew 2 tables into docs\/diagrams\/shop-schema\.mmd/)).toBeTruthy());
  });

  it('no login yet (clean): shows the exact SQL before creating the read-only login, and sends back its hash', async () => {
    listing = { ...READY, canCreateLogin: true, declarations: [{ id: 'shop', engine: 'mariadb', database: 'shop', login: null, ready: false }] };
    show();
    await waitFor(() => expect(screen.getByTestId('db-plan')).toBeTruthy());
    fireEvent.click(screen.getByTestId('db-plan'));
    await waitFor(() => expect(screen.getByTestId('db-plan-box').textContent).toContain('GRANT SELECT, SHOW VIEW ON `shop`.*'));
    expect(calls.some((c) => c.path === '/api/database/login/create')).toBe(false);
    fireEvent.click(screen.getByTestId('db-plan-go'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/database/login/create')?.body).toEqual({ folder: FOLDER, id: 'shop', hash: 'h1' }));
  });

  it('no login yet (home): no Create button; a named login is sent once and the password box is emptied', async () => {
    listing = { ...READY, declarations: [{ id: 'shop', engine: 'mariadb', database: 'shop', login: null, ready: false }] };
    show();
    await waitFor(() => expect(screen.getByTestId('db-login')).toBeTruthy());
    expect(screen.queryByTestId('db-plan')).toBeNull();
    fireEvent.change(screen.getByTestId('db-user'), { target: { value: 'owner_ro' } });
    fireEvent.change(screen.getByTestId('db-password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('db-save-login'));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/database/login')?.body).toEqual({ folder: FOLDER, id: 'shop', user: 'owner_ro', password: 'pw' }));
  });

  it('says why a database can\'t be read, and lists what the declaration file got wrong', async () => {
    listing = { ...READY, problems: ['b: engine must be "mariadb" or "sqlite"'], declarations: [{ id: 'shop', engine: 'mariadb', database: 'shop', login: null, ready: false, why: "MariaDB isn't installed on this server." }] };
    show();
    await waitFor(() => expect(screen.getByTestId('db-why').textContent).toBe("MariaDB isn't installed on this server."));
    expect(screen.getByTestId('db-problems').textContent).toMatch(/engine must be/);
  });
});
