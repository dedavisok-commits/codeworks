// The last review of feat/preview-browser-sites-r4-fix: the record of the last page the owner opened must never be left naming
// an older window and page (a failed write clears it), and a window's own page counts as the last one only on the same
// port and path.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';

const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return handler(p); }) };
});
vi.mock('../../win/pages/Workbook', () => ({ ensureWindow: () => undefined }));

const { default: PreviewPanel } = await import('./index');
const { useApp } = await import('../../store/app');

const RECOGNISED = 'recognised from its command line, nothing is sent to it until you open it';
const WEB = { kind: 'dev', listedAs: 'recognised' } as const;
const FOUND = {
  project: 'test',
  ports: [
    { port: 5199, title: '5199 · test · Vite dev server', what: 'Vite dev server', detail: RECOGNISED, project: 'test', own: true, ...WEB, socket: 'b:1' },
    { port: 8000, title: '8000 · drawkit · web app (uvicorn)', what: 'web app (uvicorn)', detail: RECOGNISED, project: 'drawkit', ...WEB, socket: 'b:8' },
  ],
  others: [],
  listening: [5199, 8000],
};
const answering = (found: unknown) => { handler = (p) => (p.startsWith('/api/preview/ports') ? found : p === '/api/preview/config' ? { previewPort: 7602 } : {}); };
const show = (params: Record<string, unknown>) => render(createElement(PreviewPanel, { params }));
const entry = (port: number) => Array.from((screen.getByTestId('preview-detected') as HTMLSelectElement).options).find((o) => o.value === String(port));
const lastAny = () => JSON.parse(localStorage.getItem('cw-preview') ?? 'null') as unknown;
const frameSrc = (port: number, to = '/') => `http://${location.hostname}:7602/__cw/port/${port}?to=${encodeURIComponent(to)}`;
const settle = async () => {
  await waitFor(() => expect(calls).toContain('/api/preview/config'));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
};

beforeEach(() => { calls.length = 0; answering(FOUND); localStorage.clear(); sessionStorage.clear(); useApp.setState({ events: [] }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe.skipIf(!reactDevBuild)('Preview: the last page and storage that fails', () => {
  it('a failed write of the last page clears it, so an older window never reopens its page by itself', async () => {
    // 1. The owner opens 5199 in W1: W1 is the last window, with 5199.
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(entry(5199)).toBeDefined());
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '5199' } });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(5199));
    expect(lastAny()).toEqual({ port: '5199', path: '/', win: 'W1' });
    cleanup(); calls.length = 0;

    // 2. localStorage is full now: writing the last page (a longer path) fails; other storage still works.
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage && k === 'cw-preview') throw new DOMException('full', 'QuotaExceededError');
      return real.call(this, k, v);
    });

    // 3. The owner opens 8000 in W2 (the preview cookie moves to 8000): the write of the last page fails silently.
    show({ session: 'S1', win: 'W2' });
    await waitFor(() => expect(entry(8000)).toBeDefined());
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/dashboard' } });
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '8000' } });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(8000, '/dashboard'));
    expect(lastAny()).toBeNull(); // cleared, not left naming W1's 5199
    cleanup(); calls.length = 0;

    // 4. W1 comes back (a worksheet switch): does it reopen 5199 by itself, pulling the cookie away from 8000?
    show({ session: 'S1', win: 'W1' });
    await settle();
    const frame = screen.queryByTestId('preview-frame');
    expect(frame).toBeNull(); // only the last page opened may come back
  });

  it("a window's own page on another port than the last page, same path, is not the last page (a duplicated tab or a moved window)", async () => {
    sessionStorage.setItem('cw-preview:W1', JSON.stringify({ port: 5199, path: '/', socket: 'b:1' }));
    localStorage.setItem('cw-preview', JSON.stringify({ port: '8000', path: '/', win: 'W1' }));
    show({ session: 'S1', win: 'W1' });
    await settle();
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect(screen.getByTestId('preview-waiting')).toBeTruthy();
  });

  it('a failed write of a window\'s own page is safe: its older page is not the last one, so it waits', async () => {
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(entry(5199)).toBeDefined());
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '5199' } });
    await screen.findByTestId('preview-frame');
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === sessionStorage) throw new DOMException('full', 'QuotaExceededError');
      return real.call(this, k, v);
    });
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '8000' } });
    await waitFor(() => expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(8000)));
    cleanup(); calls.length = 0;
    show({ session: 'S1', win: 'W1' });
    await settle();
    expect(screen.queryByTestId('preview-frame')).toBeNull();
  });

  it("storage that fails for a project's last page loses only that page: the window opens pages as before", async () => {
    const inTest = { ...FOUND, projectPath: '/srv/www/test' };
    answering(inTest);
    const realSet = Storage.prototype.setItem;
    const realGet = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k.startsWith('cw-preview-project:')) throw new DOMException('full', 'QuotaExceededError');
      return realSet.call(this, k, v);
    });
    show({ session: 'S1', win: 'W1' });
    await settle();
    fireEvent.change(screen.getByTestId('preview-port'), { target: { value: '8000' } });
    fireEvent.click(screen.getByTestId('preview-go'));
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(8000));
    expect(lastAny()).toEqual({ port: '8000', path: '/', win: 'W1' });
    cleanup(); calls.length = 0; vi.restoreAllMocks();
    // Reading it fails too: a new window of the project starts as if nothing was opened for it (its only server, 5199).
    localStorage.setItem('cw-preview-project:/srv/www/test', JSON.stringify({ port: 8000, path: '/' }));
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (k.startsWith('cw-preview-project:')) throw new DOMException('blocked', 'SecurityError');
      return realGet.call(this, k);
    });
    show({ session: 'S2', win: 'W2' });
    await settle();
    expect((screen.getByTestId('preview-port') as HTMLInputElement).value).toBe('5199');
    expect(screen.queryByTestId('preview-frame')).toBeNull();
  });
});
