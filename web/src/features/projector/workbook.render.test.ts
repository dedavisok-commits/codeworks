import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../../win/workbook';

// The Projector layout: the worksheet's tab strip names the other sessions and shows account and context tags, so it is
// not drawn at all while presenting. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/projector/workbook.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), api: vi.fn(async () => ({})) }));
vi.mock('../../win/views', async () => {
  const { createElement: h } = await import('react');
  return { ViewBody: (p: { kind: string }) => h('div', { 'data-testid': `body-${p.kind}` }, p.kind) };
});
vi.mock('../../win/Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../../win/parts/ContextGauge', () => ({ TabGauge: () => null }));
vi.mock('../../win/parts/messageBox', () => ({ insertIntoMessageBox: async () => true }));

const { default: Workbook } = await import('../../win/pages/Workbook');
const { useWorkbook, flushSaves } = await import('../../win/workbook');
const { useApp } = await import('../../store/app');
const { useNav } = await import('../../win/nav');
const { setFeatures } = await import('../state');
const { startPresenting, stopPresenting } = await import('./store');

const session = (id: string) => ({ id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/projects/test', status: 'working', since: 100, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 100, source: 'cli' }) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/projects/test', layout: LAYOUT });

beforeEach(() => {
  sessionStorage.clear(); localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  setFeatures([{ id: 'projector', title: '', description: '', group: 'edu', edition: 'both', on: true, switchable: false } as never]);
  useApp.setState({ sessions: [session('alpha'), session('grading-decoy')], settings: {} as never, showHidden: false });
  useWorkbook.setState({ sheets: [sheet('alpha'), sheet('grading-decoy')], active: 'alpha' });
  useNav.setState({ route: { page: 'sessions' } });
});
afterEach(() => { stopPresenting(); flushSaves(); cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('the worksheet while presenting', () => {
  it('draws the tab strip normally, and none of it (no tab, no other session\'s name) once presenting', async () => {
    const { container } = render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));
    expect(screen.getAllByTestId('sheet-tab')).toHaveLength(2);
    expect(container.textContent).toContain('grading-decoy');
    act(() => { startPresenting('alpha'); });
    expect(screen.queryAllByTestId('sheet-tab')).toHaveLength(0);
    expect(container.textContent).not.toContain('grading-decoy');
    expect(screen.queryByLabelText('Open sessions')).toBeNull();
    // The windows are the projector's: Conversation, Changes and Preview.
    expect(['conversation', 'changes', 'preview'].every((k) => screen.queryAllByTestId(`body-${k}`).length === 1)).toBe(true);
    expect(screen.queryAllByTestId('body-terminal')).toHaveLength(0);
    act(() => { stopPresenting(); });
    expect(screen.getAllByTestId('sheet-tab')).toHaveLength(2);
  });

  it('a presented session that ends or is hidden keeps presenting: a neutral line, no Resume, no Remove tab, the tab stays', async () => {
    const { container } = render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));
    act(() => { startPresenting('alpha'); });
    act(() => { useApp.setState({ sessions: [{ ...session('alpha'), status: 'done', tmux: undefined, since: Date.now() + 1000, hidden: true } as never, session('grading-decoy')] }); });
    expect(screen.getByTestId('present-ended').textContent).toBe('This session has ended. Press Exit presenting.');
    expect(container.textContent).not.toContain('Resume');
    expect(container.textContent).not.toContain('Remove tab');
    expect(useWorkbook.getState().sheets.map((x) => x.sessionId)).toContain('alpha');
  });

  it('the presented sheet is drawn even if another becomes active in the store', () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));
    act(() => { startPresenting('alpha'); });
    act(() => { useWorkbook.setState({ active: 'grading-decoy' }); });
    // The guard puts alpha back; either way the drawn windows are the projector's three.
    expect(screen.queryAllByTestId('body-conversation')).toHaveLength(1);
  });
});
