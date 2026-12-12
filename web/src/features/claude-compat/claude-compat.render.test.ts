import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Drawn: the top bar's button while the installed Claude Code is newer than the tested one. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/claude-compat/claude-compat.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
const h = vi.hoisted(() => ({ calls: [] as string[], answer: null as unknown, fail: false }));
vi.mock('../../lib/api', () => ({ api: async (path: string) => { h.calls.push(path); if (h.fail) throw new Error('gone'); return h.answer; } }));
const { default: CompatAlert } = await import('./CompatAlert');
const { useAlertStore } = await import('../../lib/alerts');

const base = { installed: '2.1.316', tested: '2.1.316', testedOn: '2026-11-01', expires: '2026-12-15', channel: 'stable', state: 'tested', expired: false, source: 'shipped' };
const wrap = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(CompatAlert)));
beforeEach(() => { h.calls.length = 0; h.fail = false; });
afterEach(() => { cleanup(); useAlertStore.setState({ alerts: [] }); });

describe.skipIf(!reactDevBuild)('the top bar button', () => {
  it('draws nothing while the installed Claude Code is the tested one', async () => {
    h.answer = base;
    wrap();
    await waitFor(() => expect(h.calls).toEqual(['/api/claude-compat']));
    expect(screen.queryByTestId('alert-button')).toBeNull();
  });

  it('a newer one: one button, its sentence in the list, Dismiss hides it', async () => {
    h.answer = { ...base, installed: '2.1.320', state: 'newer' };
    wrap();
    const b = await screen.findByTestId('alert-button');
    expect(b.textContent).toBe("Claude Code 2.1.320 isn't tested yet");
    fireEvent.click(b);
    expect((await screen.findByTestId('alert-row')).textContent).toContain('tested with Claude Code 2.1.316');
    fireEvent.click(screen.getByText('Dismiss'));
    await waitFor(() => expect(screen.queryByTestId('alert-button')).toBeNull());
  });

  it('Dismiss lasts: the next look, ten minutes later, gives the same warning and it does not come back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      h.answer = { ...base, installed: '2.1.320', state: 'newer' };
      wrap();
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      fireEvent.click(screen.getByTestId('alert-button'));
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      fireEvent.click(screen.getByText('Dismiss'));
      expect(screen.queryByTestId('alert-button')).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 10); });
      expect(h.calls.length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByTestId('alert-button')).toBeNull();
      // a different warning (a newer version again) is shown
      h.answer = { ...base, installed: '2.1.321', state: 'newer' };
      await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 10); });
      expect(screen.getByTestId('alert-button').textContent).toBe("Claude Code 2.1.321 isn't tested yet");
    } finally { vi.useRealTimers(); }
  });

  it('an old date draws its button; a failed ask or an odd answer draws nothing', async () => {
    h.answer = { ...base, expired: true };
    wrap();
    expect((await screen.findByTestId('alert-button')).textContent).toBe('The tested Claude Code version is out of date');
    cleanup(); useAlertStore.setState({ alerts: [] });
    h.fail = true; h.calls.length = 0;
    wrap();
    await waitFor(() => expect(h.calls.length).toBe(1));
    expect(screen.queryByTestId('alert-button')).toBeNull();
    cleanup();
    h.fail = false; h.answer = { rubbish: 1 };
    wrap();
    await waitFor(() => expect(h.calls.length).toBe(2));
    expect(screen.queryByTestId('alert-button')).toBeNull();
  });
});
