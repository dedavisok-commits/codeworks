import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Window use, drawn: the watcher posts what the workbook tells it (and stops when it goes), and the card in Settings shows the
// counts, the kinds never used, what is kept, and Reset. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/window-use/window-use.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body?: unknown }>, counts: { kinds: [] as unknown[] } as unknown, fail: false }));
vi.mock('../../lib/api', () => ({
  api: async (path: string, o?: { method?: string; body?: unknown }) => {
    h.calls.push({ path, method: o?.method, body: o?.body });
    if (h.fail) throw new Error('gone');
    if (o?.method === 'DELETE') { h.counts = { kinds: [] }; return { cleared: 1 }; }
    return h.counts;
  },
}));

const { default: UseWatcher } = await import('./UseWatcher');
const { default: UseCard, cleanUse } = await import('./UseCard');
const { useWorkbook, addWindowTo } = await import('../../win/workbook');
const { setFeatures } = await import('../state');
const { pickEntries } = await import('../Slot');
const { WEB_FEATURES } = await import('../all');
const { drawAndScan } = await import('../../test/a11y/harness');

const wrap = (el: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, el as never));
const posts = () => h.calls.filter((c) => c.method === 'POST');
const sheet = { sessionId: 'S1', cwd: '/home/dev/projects/alpha', layout: { cols: [{ id: 'c', size: 100, windows: [{ id: 'conv', view: 'conversation', size: 100, scale: 1 }] }] } };

beforeEach(() => {
  h.calls.length = 0; h.counts = { kinds: [] }; h.fail = false;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  useWorkbook.setState({ sheets: [sheet as never], active: 'S1' });
  setFeatures([{ id: 'window-use', title: 'Window use', description: '', group: 'sess', edition: 'both', on: true, switchable: true }]);
});
afterEach(() => { cleanup(); useWorkbook.setState({ sheets: [], active: null }); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('the watcher', () => {
  it('posts only the kind and how for an add, and counts a front once an hour; nothing else leaves', () => {
    wrap(createElement(UseWatcher));
    act(() => { addWindowTo('S1', 'timeline'); });
    expect(posts()).toEqual([{ path: '/api/window-use', method: 'POST', body: { kind: 'timeline', how: 'hand' } }]);
    act(() => { useWorkbook.getState().setActiveWin('S1', 'conv'); });
    act(() => { useWorkbook.getState().setActiveWin('S1', 'conv'); });
    expect(posts().map((c) => c.body)).toEqual([{ kind: 'timeline', how: 'hand' }, { kind: 'conversation', how: 'front' }]);
    expect(JSON.stringify(h.calls)).not.toMatch(/alpha|home\/dev|S1/); // no project, folder or session in anything sent
    expect(vi.mocked(fetch)).not.toHaveBeenCalled(); // and no network call of its own
  });

  it('a failed post never gets in the way of opening a window', () => {
    h.fail = true;
    wrap(createElement(UseWatcher));
    expect(() => act(() => { addWindowTo('S1', 'files'); })).not.toThrow();
    expect(useWorkbook.getState().sheets[0].layout.floats?.length).toBe(1);
  });

  it('counts nothing once it is gone (the feature switched off)', () => {
    const { unmount } = wrap(createElement(UseWatcher));
    unmount();
    act(() => { addWindowTo('S1', 'files'); });
    expect(posts()).toEqual([]);
  });

  it('its top bar entry and card are drawn only while the feature is on', () => {
    const info = (on: boolean) => [{ id: 'window-use', title: 'Window use', description: '', group: 'sess', edition: 'both', on, switchable: true }] as never;
    for (const slot of ['topbar.item', 'settings.card'] as const) {
      expect(pickEntries(WEB_FEATURES, info(true), slot).filter((e) => e.feature === 'window-use')).toHaveLength(1);
      expect(pickEntries(WEB_FEATURES, info(false), slot).filter((e) => e.feature === 'window-use')).toEqual([]);
    }
  });
});

describe.skipIf(!reactDevBuild)('the card in Settings', () => {
  const now = Date.now();
  const counts = { kinds: [
    { kind: 'files', hand: 3, group: 1, link: 0, front: 5, first: now - 5000, last: now - 1000 },
    { kind: 'plan', hand: 0, group: 1, link: 0, front: 0, first: now - 4000, last: now - 2000 },
    { kind: 'zzold', hand: 9, group: 0, link: 0, front: 0, first: 1, last: 2 },
  ] };

  it('says what is kept and that it stays here, lists the used kinds most-used first, and the kinds never used', async () => {
    h.counts = counts;
    wrap(createElement(UseCard));
    const table = await screen.findByTestId('window-use-table');
    expect(screen.getByTestId('window-use-card').textContent).toMatch(/Counted on this server only, and nothing is sent anywhere/);
    expect(screen.getByTestId('window-use-card').textContent).toMatch(/No project, session, folder or text/);
    const names = [...table.querySelectorAll('tbody th')].map((x) => x.textContent);
    expect(names).toEqual(['Files', 'Plan']); // a kind this build does not know ("zzold") is not listed
    expect([...table.querySelectorAll('tbody tr')[0].querySelectorAll('td')].slice(0, 4).map((x) => x.textContent)).toEqual(['3', '1', '0', '5']);
    const never = screen.getByTestId('window-use-never').textContent!;
    expect(never).toMatch(/^Never used here \(\d+\): /);
    expect(never).toMatch(/Conversation/);
    expect(never).not.toMatch(/Files|Plan,|, Plan\b/);
  });

  it('nothing counted yet says so, and every kind is never used', async () => {
    wrap(createElement(UseCard));
    expect(await screen.findByTestId('window-use-empty')).toBeTruthy();
    expect(screen.getByTestId('window-use-never').textContent).toMatch(/^Never used here/);
  });

  it('Reset asks twice, then clears and reads again', async () => {
    h.counts = counts;
    wrap(createElement(UseCard));
    await screen.findByTestId('window-use-table');
    fireEvent.click(screen.getByTestId('window-use-reset'));
    expect(screen.getByTestId('window-use-reset').textContent).toBe('Click again to reset');
    expect(h.calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByTestId('window-use-reset'));
    await waitFor(() => expect(h.calls.some((c) => c.method === 'DELETE')).toBe(true));
    await waitFor(() => expect(screen.getByTestId('window-use-empty')).toBeTruthy());
  });

  it('a failed read says so; a bad reply shows nothing counted', async () => {
    h.fail = true;
    wrap(createElement(UseCard));
    expect((await screen.findByRole('alert')).textContent).toMatch(/gone/);
    expect(cleanUse(null)).toEqual([]);
    expect(cleanUse({ kinds: [{ kind: 'files', hand: -3, group: 'x', front: 2.7 }, 5, { nokind: 1 }] })).toEqual([{ kind: 'files', hand: 0, group: 0, link: 0, front: 2, first: 0, last: 0 }]);
  });

  it('passes the accessibility scan', async () => {
    h.counts = counts;
    const run = await drawAndScan(createElement(UseCard));
    expect(run.why ?? '').toBe('');
    expect(run.checked).toBe(true);
    expect(run.problems).toEqual([]);
  }, 45_000);
});
