import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, act, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// The Projector layout: the windows it shows keep their own private spots out of view while presenting: the Conversation
// window's context gauge (token counts), account banner, Account button and Clipboard button, and Preview's Detected ports list
// (it names web servers of other projects). Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/projector/windows.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const reading = (percent: number) => ({ at: Date.now(), fiveHour: { percent, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }, week: null });
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string) => {
      if (p.startsWith('/api/accounts')) return { accounts: [{ id: '1', name: 'Main', loggedIn: true }, { id: '2', name: 'claude2', loggedIn: true }] };
      if (p.startsWith('/api/preview/ports')) return { project: 'demo', ports: [{ port: 5199, title: '5199 · other-project-decoy · Vite dev server', what: 'Vite', detail: 'x', kind: 'dev', listedAs: 'recognised' }], others: [], listening: [5199] };
      if (p === '/api/preview/config') return { previewPort: 7602 };
      if (p.startsWith('/api/history/')) return { messages: [] };
      return {};
    }),
  };
});
vi.mock('../../win/parts/MicButton', () => ({ default: () => null }));
vi.mock('../../win/pages/Workbook', () => ({ ensureWindow: vi.fn() }));

const { default: Composer } = await import('../../win/parts/Composer');
const { default: PreviewPanel } = await import('../../panels/Preview');
const { ConversationView } = await import('../../win/views');
const { loadAccounts } = await import('../../win/parts/AccountTag');
const { useApp } = await import('../../store/app');
const { useWorkbook, defaultLayout } = await import('../../win/workbook');
const { setFeatures } = await import('../state');
const { startPresenting, stopPresenting } = await import('./store');

const session = { id: 'S1', tmux: 'cw-demo-1', name: 'lesson', project: 'demo', cwd: '/srv/projects/demo', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'cli', account: '1' } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));

beforeEach(async () => {
  sessionStorage.clear(); localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  setFeatures([{ id: 'projector', title: '', description: '', group: 'edu', edition: 'both', on: true, switchable: false } as never]);
  useApp.setState({ projects: [{ name: 'demo', path: '/srv/projects/demo', root: '/srv/projects' }] as never, sessions: [session], events: [], activeTmux: null, limits: reading(95) as never, limitsByAccount: { '1': reading(95) } as never, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never });
  useWorkbook.setState({ sheets: [{ sessionId: 'S1', tmux: 'cw-demo-1', cwd: '/srv/projects/demo', layout: defaultLayout() }], active: 'S1' });
  await loadAccounts(true);
});
afterEach(() => { stopPresenting(); cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('the windows while presenting', () => {
  it('the Composer has an Account button and a Clipboard button, and neither while presenting', async () => {
    wrap(createElement(Composer, { session }));
    expect(await screen.findByTestId('account-button')).toBeTruthy();
    expect(screen.getByText('Clipboard')).toBeTruthy();
    act(() => { startPresenting('S1'); });
    await waitFor(() => expect(screen.queryByTestId('account-button')).toBeNull());
    expect(screen.queryByText('Clipboard')).toBeNull();
    expect(document.body.textContent).not.toContain('claude2');
  });

  it('the Conversation window has the context gauge, and not while presenting', async () => {
    wrap(createElement(ConversationView, { session }));
    expect(await screen.findByTestId('context-meter')).toBeTruthy();
    act(() => { startPresenting('S1'); });
    await waitFor(() => expect(screen.queryByTestId('context-meter')).toBeNull());
    expect(screen.queryByTestId('account-banner')).toBeNull();
  });

  it('Preview lists Detected ports (with the other project\'s server), and not while presenting', async () => {
    wrap(createElement(PreviewPanel, { params: { session: 'S1' } }));
    const select = await screen.findByTestId('preview-detected');
    select.dispatchEvent(new Event('focus', { bubbles: true }));
    act(() => { startPresenting('S1'); });
    await waitFor(() => expect(screen.queryByTestId('preview-detected')).toBeNull());
    expect(document.body.textContent).not.toContain('other-project-decoy');
    // Its Port, Path and Go boxes stay: the teacher can still open the page.
    expect(screen.getByTestId('preview-go')).toBeTruthy();
  });
});
