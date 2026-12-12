import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { SessionView, Settings } from '../../lib/types';

// Resume from the History panel for a session on another box: it resumes on that box, as
// win/parts/actions.ts › openOrContinue does, never at the same path on this server. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/History/History.boxes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const ENTRY = { id: '11111111-2222-3333-4444-555555555555', cwd: '/srv/www/test', project: 'test', title: 'Fix the login', startedAt: 1, lastActivity: 2, messageCount: 3, sizeBytes: 10 };
const calls: Array<{ path: string; body?: unknown }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => {
      calls.push({ path: p, ...opts });
      if (p.startsWith('/api/history?')) return { sessions: [ENTRY], total: 1, projects: ['test'] };
      if (p.startsWith('/api/history/')) return { session: ENTRY, messages: [], total: 0, model: '', contextTokens: 0, compactions: 0 };
      if (p === '/api/sessions') return { tmux: 'cw-new-1' };
      return {};
    }),
  };
});
vi.mock('../../layout/dock', () => ({ openTerminal: vi.fn() }));

const { default: HistoryPanel } = await import('./index');
const { useApp } = await import('../../store/app');

const live = (extra: Partial<SessionView> = {}) => ({
  id: ENTRY.id, project: 'test', cwd: ENTRY.cwd, status: 'done', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0,
  source: 'codeworks', ...extra,
}) as unknown as SessionView;
async function resume() {
  render(createElement(HistoryPanel));
  fireEvent.click(await screen.findByText('Fix the login'));
  fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
  await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions')).toBe(true));
  return calls.find((c) => c.path === '/api/sessions')!.body as Record<string, unknown>;
}

beforeEach(() => { calls.length = 0; });
afterEach(() => { cleanup(); useApp.setState({ sessions: [], settings: null }); });

describe.skipIf(!reactDevBuild)('History › Resume', () => {
  it("resumes a box session's conversation on its box", async () => {
    useApp.setState({ sessions: [live({ host: 'lamp2', project: 'lamp2:test' })] });
    const body = await resume();
    expect(body.box).toBe('lamp2');
    expect(body.resume).toBe(ENTRY.id);
    expect(body.project).toBe('/srv/www/test');
  });

  it('resumes a this server conversation on this server, with no box', async () => {
    useApp.setState({ sessions: [live()] });
    const body = await resume();
    expect('box' in body).toBe(false);
    expect(body.resume).toBe(ENTRY.id);
  });

  // As Home's Resume does (win/parts/actions.ts › resumeSettings): the effort and Remote Control it last ran with.
  it('resumes at the effort and with the Remote Control the session last ran with', async () => {
    useApp.setState({ sessions: [live({ effortNow: 'max', launch: { effort: 'low', remoteControl: true } })], settings: { defaultEffort: 'high', remoteControl: false } as Settings });
    const body = await resume();
    expect(body.effort).toBe('max');
    expect(body.remoteControl).toBe(true);
  });

  it('takes the Settings defaults for a conversation CodeWorks no longer remembers', async () => {
    useApp.setState({ sessions: [], settings: { defaultEffort: 'xhigh', remoteControl: true } as Settings });
    const body = await resume();
    expect(body.effort).toBe('xhigh');
    expect(body.remoteControl).toBe(true);
  });
});
