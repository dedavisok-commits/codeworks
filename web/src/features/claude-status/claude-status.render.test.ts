import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Drawn: the line under the Conversation window's header while a session failed, and the top bar's button while a
// session sits on an "API error, retrying" line. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/claude-status/claude-status.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as string[], answer: null as unknown, fail: false }));
vi.mock('../../lib/api', () => ({
  api: async (path: string) => { h.calls.push(path); if (h.fail) throw new Error('gone'); return h.answer; },
}));

const { default: StatusStrip } = await import('./StatusStrip');
const { default: StatusAlert } = await import('./StatusAlert');
const { useApp } = await import('../../store/app');
const { useAlertStore, clearAlert } = await import('../../lib/alerts');

const sess = (status: SessionView['status'], extra: Partial<SessionView> = {}): SessionView => ({
  id: 's1', tmux: 'cw-s1', name: 's1', project: 'p', cwd: '/home/dev/projects/p', status, since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks', ...extra,
} as SessionView);
const wrap = (c: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, c as never));
const PROBLEM = { kind: 'service', status: { state: 'problem', title: 'Elevated errors on Claude Code', since: Date.UTC(2026, 10, 2, 14, 2), checkedAt: 1 } };

beforeEach(() => { h.calls.length = 0; h.answer = null; h.fail = false; });
afterEach(() => { cleanup(); useApp.setState({ stuck: null }); useAlertStore.setState({ alerts: [] }); });

describe.skipIf(!reactDevBuild)('the line under the header', () => {
  it('a session that did not fail draws nothing and asks nothing (a quiet day sends nothing)', async () => {
    h.answer = PROBLEM;
    wrap(createElement(StatusStrip, { session: sess('working') }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('claude-status-line')).toBeNull();
    expect(h.calls).toEqual([]);
  });

  it('a failed session asks for its own failure and draws what Anthropic reports', async () => {
    h.answer = PROBLEM;
    wrap(createElement(StatusStrip, { session: sess('failed') }));
    const line = await screen.findByTestId('claude-status-line');
    expect(h.calls).toEqual(['/api/claude-status?session=s1']);
    expect(line.getAttribute('data-tone')).toBe('problem');
    expect(line.textContent).toMatch(/^Anthropic reports a problem right now: Elevated errors on Claude Code, since /);
  });

  it('says it is about the account, with no outage claim', async () => {
    h.answer = { kind: 'account', status: null };
    wrap(createElement(StatusStrip, { session: sess('failed') }));
    expect((await screen.findByTestId('claude-status-line')).textContent).toBe("Claude Code named this an account error; that usually isn't an outage.");
  });

  it('an error that is neither, a failed ask and an odd answer all draw nothing', async () => {
    for (const [answer, fail] of [[{ kind: 'none', status: null }, false], [null, true], [{ rubbish: 1 }, false]] as Array<[unknown, boolean]>) {
      h.calls.length = 0; h.answer = answer; h.fail = fail;
      const { unmount } = wrap(createElement(StatusStrip, { session: sess('failed') }));
      await waitFor(() => expect(h.calls.length).toBe(1));
      expect(screen.queryByTestId('claude-status-line')).toBeNull();
      unmount();
    }
  });
});

describe.skipIf(!reactDevBuild)('the top bar button', () => {
  const stuck = (kind: string, id = 's1') => ({ at: 1, sessions: { [id]: [{ kind, text: 't', since: 1, key: 'k' }] } });
  const show = (kind: string, s: SessionView = sess('working')) => useApp.setState({ sessions: [s], stuck: stuck(kind, s.id) as never });

  it('no retrying sign: no button and no request', async () => {
    h.answer = PROBLEM;
    show('quiet');
    wrap(createElement(StatusAlert));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('alert-button')).toBeNull();
    expect(h.calls).toEqual([]);
  });

  it('a retrying sign: one button with what the page reports, asked about that session; it goes with the sign', async () => {
    h.answer = PROBLEM;
    show('retrying');
    wrap(createElement(StatusAlert));
    const b = await screen.findByTestId('alert-button');
    expect(h.calls).toEqual(['/api/claude-status?session=s1']);
    expect(b.textContent).toBe('Anthropic reports a problem');
    fireEvent.click(b);
    expect((await screen.findByTestId('alert-row')).textContent).toMatch(/Elevated errors on Claude Code/);
    act(() => show('quiet'));
    await waitFor(() => expect(screen.queryByTestId('alert-button')).toBeNull());
  });

  it('the page reporting nothing is told plainly, in the same button', async () => {
    h.answer = { kind: 'service', status: { state: 'ok', title: '', since: null, checkedAt: 1 } };
    show('retrying');
    wrap(createElement(StatusAlert));
    expect((await screen.findByTestId('alert-button')).textContent).toBe('Anthropic reports no problem');
  });

  it('judges the same sessions the stuck alert shows: a hidden, test or box-down session, or one that is not working, asks nothing', async () => {
    h.answer = PROBLEM;
    for (const s of [sess('working', { hidden: true }), sess('working', { test: true }), sess('working', { hostDown: true }), sess('idle'), sess('needs_input')]) {
      show('retrying', s);
      const { unmount } = wrap(createElement(StatusAlert));
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByTestId('alert-button'), JSON.stringify([s.status, s.hidden, s.test, s.hostDown])).toBeNull();
      unmount();
    }
    expect(h.calls).toEqual([]);
  });

  it('Dismiss holds through a failed check: one failed minute does not bring the same button back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      h.answer = PROBLEM;
      show('retrying');
      wrap(createElement(StatusAlert));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.queryByTestId('alert-button')).not.toBeNull();
      act(() => clearAlert('claude-status:retrying')); // what Dismiss in its list does
      expect(screen.queryByTestId('alert-button')).toBeNull();
      h.fail = true; // CodeWorks restarting, a network blip
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      h.fail = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(h.calls.length).toBe(3);
      expect(screen.queryByTestId('alert-button')).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('a new session starts without the last one\'s answer', async () => {
    h.answer = PROBLEM;
    const { rerender } = wrap(createElement(StatusStrip, { session: { ...sess('failed'), id: 'a' } }));
    expect((await screen.findByTestId('claude-status-line')).textContent).toMatch(/Elevated errors/);
    h.answer = { kind: 'none', status: null };
    rerender(createElement(FluentProvider, { theme: webLightTheme }, createElement(StatusStrip, { session: { ...sess('failed'), id: 'b' } }) as never));
    // the other session's line is gone at once, before its own answer comes
    expect(screen.queryByTestId('claude-status-line')).toBeNull();
    await waitFor(() => expect(h.calls.at(-1)).toBe('/api/claude-status?session=b'));
  });
});
