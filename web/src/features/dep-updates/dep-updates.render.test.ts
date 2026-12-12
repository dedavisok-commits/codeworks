import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react';

// Dependency updates, web side (server/src/features/dep-updates/). Invented stand-ins only.
//   cd web && NODE_ENV=test npx vitest run src/features/dep-updates/dep-updates.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let rows: unknown[] = [];
let applying: string | null = null;
let refuse = '';
let listFail: { status: number; message: string } | null = null;
let unchecked: unknown[] = [];
const row = (o: Record<string, unknown> = {}) => ({ key: 'npm:a', token: 'tok-a', ecosystem: 'npm', name: 'a', current: '1.0.0', latest: '2.0.0', step: 'major', dev: false, from: 'lock', advisories: [], state: 'new', ...o });
const listing = () => ({ project: '/srv/p', watched: true, checkedAt: 1_700_000_000_000, notes: [], unchecked, rows, applying, sessions: [{ id: 'sess-1', name: 'alpha' }] });
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { body?: unknown }) => {
      calls.push({ path: p, body: opts?.body });
      if (refuse && opts?.body !== undefined) throw new real.ApiError(409, refuse);
      if (listFail && opts?.body === undefined && (listFail.status !== 404 || p.includes(encodeURIComponent('/srv/other')))) throw new real.ApiError(listFail.status, listFail.message);
      return p.startsWith('/api/dep-updates') ? listing() : {};
    }),
  };
});

const { default: DepSection, isGo } = await import('./DepSection');
const { feature } = await import('./index');
const SESSION = { id: 'sess-1', project: 'demo', cwd: '/srv/p' } as never;
const draw = () => render(createElement(DepSection, { session: SESSION, project: '/srv/p' }));
beforeEach(() => { calls.length = 0; rows = [row()]; applying = null; refuse = ''; listFail = null; unchecked = [{ ecosystem: 'npm', name: 'zed', why: 'could not check: down' }]; });
afterEach(() => cleanup());

describe('the words', () => {
  it('go is the word go in any case, nothing else', () => {
    expect(isGo('go')).toBe(true);
    expect(isGo(' GO ')).toBe(true);
    for (const x of ['', 'gone', 'go ahead', 'yes', 'g o']) expect(isGo(x)).toBe(false);
  });
  it('plugs into the Up next window and nothing else', () => { expect((feature.slots ?? []).map((s) => s.slot)).toEqual(['upnext.section']); });
});

describe.skipIf(!reactDevBuild)('the section', () => {
  it('shows a row with its versions and step, the could-not-check list, and plans in this session', async () => {
    draw();
    await waitFor(() => expect(screen.getByTestId('dep-row')).toBeTruthy());
    expect(screen.getByTestId('dep-row').textContent).toMatch(/a.*1\.0\.0 to 2\.0\.0.*major step/);
    expect(screen.getByText(/1 could not be checked/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('dep-plan'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/dep-updates/plan' && (c.body as { sessionId: string }).sessionId === 'sess-1' && (c.body as { token: string }).token === 'tok-a')).toBe(true));
  });
  it('a planning session is its own button', async () => {
    draw();
    await waitFor(() => expect(screen.getByTestId('dep-plan-session')).toBeTruthy());
    fireEvent.click(screen.getByTestId('dep-plan-session'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/dep-updates/plan-session')).toBe(true));
  });
  it('the update button stays off until go is typed, and sends the word and the shown token', async () => {
    rows = [row({ state: 'planned' })];
    draw();
    await waitFor(() => expect(screen.getByTestId('dep-apply')).toBeTruthy());
    const apply = screen.getByTestId('dep-apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    const box = screen.getByTestId('dep-go') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'gone' } });
    expect(apply.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'go' } });
    await waitFor(() => expect(apply.disabled).toBe(false));
    fireEvent.click(apply);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/dep-updates/apply' && (c.body as { go: string }).go === 'go' && (c.body as { token: string }).token === 'tok-a')).toBe(true));
  });
  it('one at a time: the box is off while another package is being updated', async () => {
    rows = [row({ state: 'planned' }), row({ key: 'npm:b', name: 'b', state: 'applying' })];
    applying = 'npm:b';
    draw();
    await waitFor(() => expect(screen.getByTestId('dep-apply')).toBeTruthy());
    fireEvent.change(screen.getByTestId('dep-go'), { target: { value: 'go' } });
    expect((screen.getByTestId('dep-apply') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/b is still being updated/)).toBeTruthy();
    expect(screen.getByTestId('dep-finish')).toBeTruthy();
  });
  it('"nothing behind" only when every package could be checked', async () => {
    rows = [];
    const first = draw();
    await waitFor(() => expect(screen.getByTestId('dep-section')).toBeTruthy());
    expect(screen.queryByText('Nothing in the lists is behind.')).toBeNull();
    expect(screen.getByText(/Nothing that could be checked is behind/)).toBeTruthy();
    first.unmount();
    unchecked = [];
    draw();
    await waitFor(() => expect(screen.getByText('Nothing in the lists is behind.')).toBeTruthy());
  });
  it('a load that fails after the first one is shown, and a refused folder does not keep the rows', async () => {
    // the section reloads every minute; a 500 on a reload keeps the rows but says the list could not be refreshed
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const v2 = draw();
      await waitFor(() => expect(screen.getByTestId('dep-row')).toBeTruthy());
      listFail = { status: 500, message: 'The server broke.' };
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      await waitFor(() => expect(screen.getByTestId('dep-load-error').textContent).toMatch(/server broke/));
      // a project the server refuses: the previous project's rows go
      listFail = { status: 404, message: 'nope' };
      v2.rerender(createElement(DepSection, { session: SESSION, project: '/srv/other' }));
      await waitFor(() => expect(screen.getByText(/not available for this folder/)).toBeTruthy());
      expect(screen.queryByTestId('dep-row')).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it('says why when the server refuses', async () => {
    refuse = 'The package files have changes that are not committed.';
    draw();
    await waitFor(() => expect(screen.getByTestId('dep-plan')).toBeTruthy());
    fireEvent.click(screen.getByTestId('dep-plan'));
    await waitFor(() => expect(screen.getByTestId('dep-error').textContent).toMatch(/not committed/));
  });
});
