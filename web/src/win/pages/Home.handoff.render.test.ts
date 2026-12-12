import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Home › Handed off (Handoff in one flow): once a session started from another's handoff runs, Home offers End for the
// old one, with End's usual confirm. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.handoff.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method?: string }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, o: { method?: string } = {}) => { calls.push({ path: p, method: o.method }); return p.startsWith('/api/history?') ? { sessions: [], projects: [] } : {}; }) };
});
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async () => undefined), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));

const { default: Home, handedOff, KEPT_KEY } = await import('./Home');
const { useApp } = await import('../../store/app');

const live = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'idle', since: 1, activity: '', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: Date.now(), source: 'codeworks', ...extra,
}) as unknown as SessionView;
const passedOn = (next: string) => ({ handoff: { file: '/srv/www/test/.codeworks/handoff-x.md', askedAt: 1, writtenAt: 2, next } });
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [], loadProjects: async () => undefined, settings: {} as never });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('which sessions Home offers to end', () => {
  it('those running in CodeWorks whose new session runs now, except the ones kept', () => {
    const old = live('old', passedOn('new')), fresh = live('new');
    const byId = (...v: SessionView[]) => new Map(v.map((x) => [x.id, x]));
    expect(handedOff([old, fresh], byId(old, fresh), []).map((r) => [r.old.id, r.next.id])).toEqual([['old', 'new']]);
    expect(handedOff([old], byId(old, live('new', { status: 'done' })), [])).toEqual([]); // the new one ended
    expect(handedOff([old], byId(old), [])).toEqual([]); // the new one isn't known
    expect(handedOff([old, fresh], byId(old, fresh), ['old'])).toEqual([]); // Keep it running
    expect(handedOff([live('old', { ...passedOn('new'), tmux: undefined })], byId(fresh), [])).toEqual([]); // not in CodeWorks
    expect(handedOff([live('plain')], byId(fresh), [])).toEqual([]);
  });
});

describe.skipIf(!reactDevBuild)('Home › Handed off', () => {
  it('names both sessions, and End asks first, then ends the old one', async () => {
    useApp.setState({ sessions: [live('Login fix', passedOn('Login fix 2')), live('Login fix 2')] });
    show();
    const card = screen.getByTestId('handed-off');
    expect(within(card).getByTestId('handed-off-row').textContent).toContain('Login fix handed off to Login fix 2 ›');
    fireEvent.click(within(card).getByRole('button', { name: 'End Login fix' }));
    const confirm = await screen.findByRole('dialog', { name: 'End Login fix?' });
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(confirm).getByRole('button', { name: 'End session' }));
    await waitFor(() => expect(calls).toContainEqual({ path: '/api/sessions/cw-Login fix', method: 'DELETE' }));
  });

  it('Keep it running stops offering it, in this browser', () => {
    useApp.setState({ sessions: [live('Login fix', passedOn('Login fix 2')), live('Login fix 2')] });
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it running' }));
    expect(screen.queryByTestId('handed-off')).toBeNull();
    expect(JSON.parse(localStorage.getItem(KEPT_KEY)!)).toEqual(['Login fix']);
  });

  it('shows nothing while no session was handed off', () => {
    useApp.setState({ sessions: [live('Login fix'), live('Other')] });
    show();
    expect(screen.queryByTestId('handed-off')).toBeNull();
  });
});
