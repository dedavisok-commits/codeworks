import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/VanishAlerts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }>, fail: null as Error | null }));
vi.mock('../../lib/api', () => ({
  api: async (path: string, opts: { body?: unknown } = {}) => { h.calls.push({ path, body: opts.body }); if (h.fail) throw h.fail; return { ok: true }; },
}));

const { default: VanishAlerts, vanishedAtOnce } = await import('./VanishAlerts');
const { useApp } = await import('../../store/app');

const sess = (id: string, extra: Partial<SessionView> = {}): SessionView => ({
  id, project: 'shop', cwd: '/srv/www/shop', status: 'done', since: 1, activity: 'Working',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks', ...extra,
});
const label = (s: SessionView) => s.name ?? s.id;
const view = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(VanishAlerts, { label }));
const alert = () => screen.queryByTestId('vanish-alert');

afterEach(() => { cleanup(); useApp.setState({ sessions: [] }); h.calls.length = 0; h.fail = null; });

describe('vanishedAtOnce', () => {
  it('needs two or more sessions ended by the same check; picks the newest such check', () => {
    expect(vanishedAtOnce([])).toBeNull();
    expect(vanishedAtOnce([sess('a', { vanishedAt: 5 })])).toBeNull();
    expect(vanishedAtOnce([sess('a', { vanishedAt: 5 }), sess('b', { vanishedAt: 6 })])).toBeNull();
    const two = vanishedAtOnce([sess('a', { vanishedAt: 5 }), sess('b', { vanishedAt: 5 }), sess('c')]);
    expect(two?.at).toBe(5);
    expect(two?.sessions.map((x) => x.id)).toEqual(['a', 'b']);
    const newest = vanishedAtOnce([sess('a', { vanishedAt: 5 }), sess('b', { vanishedAt: 5 }), sess('c', { vanishedAt: 9 }), sess('d', { vanishedAt: 9 }), sess('e', { vanishedAt: 9 })]);
    expect(newest?.at).toBe(9);
    expect(newest?.sessions).toHaveLength(3);
  });

  it('a session running in a pane again (linked back, or resumed) no longer counts', () => {
    expect(vanishedAtOnce([sess('a', { vanishedAt: 5 }), sess('b', { vanishedAt: 5, tmux: 'cw-shop-2' })])).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('"sessions vanished at once" title-bar alert', () => {
  it('hidden while fewer than two vanished at one check; flashing red with the count while they did', () => {
    useApp.setState({ sessions: [sess('a', { vanishedAt: 5, name: 'shop-1' })] });
    render(view());
    expect(alert()).toBeNull();
    act(() => useApp.setState({ sessions: [sess('a', { vanishedAt: 5, name: 'shop-1' }), sess('b', { vanishedAt: 5, name: 'blog-1' })] }));
    const b = alert()!;
    expect(b.textContent).toBe('2 sessions vanished at once');
    expect(b.className).toMatch(/cw-flash-red/);
    expect(b.title).toMatch(/^Vanished from tmux at .+:\nshop-1\nblog-1$/);
    // One of them is linked back: the alert goes.
    act(() => useApp.setState({ sessions: [sess('a', { vanishedAt: 5, name: 'shop-1' }), sess('b', { name: 'blog-1', tmux: 'cw-blog-1', status: 'working' })] }));
    expect(alert()).toBeNull();
  });

  it('a click explains what happened and lists them; Got it dismisses that check on the server', async () => {
    useApp.setState({ sessions: [sess('a', { vanishedAt: 77, name: 'shop-1' }), sess('b', { vanishedAt: 77, name: 'blog-1' })] });
    render(view());
    fireEvent.click(alert()!);
    const box = await screen.findByTestId('vanish-details');
    expect(box.textContent).toContain('tmux stopped listing these sessions, at two checks in a row, so CodeWorks marked them ended');
    expect(box.textContent).toContain('links each one back by itself');
    expect(box.textContent).toContain('tmux -L codeworks ls');
    expect([...box.querySelectorAll('li')].map((x) => x.textContent)).toEqual(['shop-1', 'blog-1']);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(h.calls).toEqual([{ path: '/api/vanished-sessions/dismiss', body: { at: 77 } }]));
    await waitFor(() => expect(screen.queryByTestId('vanish-details')).toBeNull());
  });

  it('says why when the dismiss fails, and stays open', async () => {
    h.fail = new Error('Not signed in');
    useApp.setState({ sessions: [sess('a', { vanishedAt: 77 }), sess('b', { vanishedAt: 77 })] });
    render(view());
    fireEvent.click(alert()!);
    fireEvent.click(await screen.findByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(screen.getByTestId('vanish-details').textContent).toContain('Not signed in'));
  });
});
