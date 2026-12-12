import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../workbook';

// The worksheet tabs and file drops for sessions on other boxes: a tab shows its
// box, says "Box unreachable" while the box is down, and files dropped on a box session's worksheet aren't uploaded to
// this server. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.boxes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return p.endsWith('/drop') ? { files: [{ path: '/srv/www/test/.codeworks/uploads/shot.png' }] } : {}; }) };
});
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { ViewBody: (p: { kind: string }) => h('div', { 'data-testid': `body-${p.kind}` }, p.kind) };
});
vi.mock('../Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/ContextGauge', () => ({ TabGauge: () => null }));
vi.mock('../parts/messageBox', () => ({ insertIntoMessageBox: async () => true }));

const { default: Workbook } = await import('./Workbook');
const { useWorkbook, flushSaves } = await import('../workbook');
const { useApp } = await import('../../store/app');

const session = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: 'Waiting', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/www/test', layout: LAYOUT });
const tab = (name: string) => screen.getAllByTestId('sheet-tab').find((t) => t.textContent?.startsWith(name)) as HTMLElement;
const drop = (on: HTMLElement) => fireEvent.drop(on, { dataTransfer: { files: [new File(['x'], 'shot.png', { type: 'image/png' })], types: ['Files'] } });
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({
    sessions: [session('local'), session('onbox', { host: 'lamp2', project: 'lamp2:test' }), session('down', { host: 'lamp2', project: 'lamp2:test', hostDown: true })],
    settings: { boxes: [{ id: 'lamp2', label: 'Lamp two' }] } as never,
  });
  useWorkbook.setState({ sheets: [sheet('local'), sheet('onbox'), sheet('down')], active: 'local' });
});
afterEach(() => { flushSaves(); cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('worksheet tabs of sessions on another box', () => {
  it("a box session's tab carries its box's name; a this server one doesn't", () => {
    show();
    expect(within(tab('onbox')).getByTestId('box-tag').textContent).toBe('· Lamp two');
    expect(within(tab('local')).queryByTestId('box-tag')).toBeNull();
  });

  it('its tooltip says "Box unreachable" instead of the status while the box is down', async () => {
    show();
    fireEvent.mouseEnter(tab('down'));
    fireEvent.focus(tab('down'));
    await waitFor(() => expect(document.body.textContent).toContain("Box unreachable: its box couldn't be reached at the last check"));
    // The other two tabs (this server's, and the box one that is reachable) keep their status.
    expect(document.body.textContent?.split('Idle since').length).toBe(3);
  });

  it("doesn't flash or colour the tab of a session that needed the owner when its box went down; a reachable one still flashes", () => {
    const asking = { status: 'needs_input', needs: { kind: 'permission_request', message: 'Allow: Running: ls', at: 1 } } as Partial<SessionView>;
    useApp.setState({ sessions: [session('local'), session('onbox', { host: 'lamp2', project: 'lamp2:test', ...asking }), session('down', { host: 'lamp2', project: 'lamp2:test', hostDown: true, ...asking })] });
    show();
    expect(tab('down').className).not.toMatch(/cw-tab-needs/);
    expect(tab('down').getAttribute('data-needs')).toBeNull();
    expect(within(tab('down')).getByTestId('sheet-dot').style.background).toBe('rgb(138, 138, 138)'); // Idle's grey
    expect(tab('onbox').className).toMatch(/cw-tab-needs/);
    expect(tab('onbox').getAttribute('data-needs')).toBe('true');
    expect(within(tab('onbox')).getByTestId('sheet-dot').style.background).toBe('rgb(193, 156, 0)'); // Needs you
  });
});

describe.skipIf(!reactDevBuild)("files dropped on a box session's worksheet", () => {
  it('are not uploaded to this server, and say so', async () => {
    useWorkbook.setState({ active: 'onbox' });
    show();
    drop(screen.getByTestId('body-conversation'));
    await waitFor(() => expect(screen.getByTestId('sheet-message').textContent).toBe("Sending files to sessions on other boxes isn't available yet. Typed text still goes as usual."));
    expect(calls.filter((c) => c.includes('/drop') || c.includes('/input'))).toEqual([]);
  });

  it('on a this server session they upload as before', async () => {
    show();
    drop(screen.getByTestId('body-conversation'));
    await waitFor(() => expect(calls).toContain('/api/sessions/cw-local/drop'));
  });
});
