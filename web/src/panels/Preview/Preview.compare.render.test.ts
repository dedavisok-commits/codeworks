import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import type { CwEvent, SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Preview/Preview.compare.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p); }) };
});
vi.mock('../../win/pages/Workbook', () => ({ ensureWindow: () => undefined }));
let conversation = true;
const inserted: string[] = [];
vi.mock('../../win/parts/messageBox', () => ({
  hasConversationWindow: () => conversation,
  insertIntoMessageBox: async (_s: string, text: string) => { if (conversation) inserted.push(text); return conversation; },
}));

const { default: PreviewPanel } = await import('./index');
const { useApp } = await import('../../store/app');
const { useCompares } = await import('../../win/parts/beforeAfter');

const snap = (p: string, at: number) => ({ path: p, url: 'http://localhost:5199/', title: 'App', at, width: 1280, height: 800, scroll: { x: 0, y: 0 } });
const BEFORE = { sessionId: 'S1', kind: 'preview', from: 'snap', before: snap('/srv/www/test/.codeworks/uploads/before-1.png', 1000), after: null, target: { port: 5199, path: '/', width: 1280, height: 800 } };
const AFTER = { ...BEFORE, after: snap('/srv/www/test/.codeworks/uploads/after-1.png', 2000) };
let id = 0;
const ev = (kind: string, extra: Partial<CwEvent> = {}): CwEvent => ({ id: ++id, ts: 0, session_id: 'S1', project: 'test', agent: 'main', kind, summary: '', payload: null, ...extra });
const turn = (prompt: string) => act(() => useApp.setState((a) => ({ events: [...a.events, ev('prompt', { payload: { prompt } }), ev('stop')] })));
const posted = (p: string) => calls.filter((c) => c.path === p);
const show = (params: Record<string, unknown>) => render(createElement(PreviewPanel, { params }));

beforeEach(() => {
  calls.length = 0; inserted.length = 0; id = 0; conversation = true;
  handler = (p) => {
    if (p === '/api/preview/config') return { previewPort: 7602 };
    if (p.startsWith('/api/preview/ports')) return { ports: [], others: [], listening: [], project: 'test', projectPath: '/srv/www/test' };
    if (p === '/api/compare/before') return { compare: BEFORE };
    if (p === '/api/compare/after') return { compare: AFTER };
    return {};
  };
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no pictures in this test'); }));
  useCompares.setState({ wins: {} });
  useApp.setState({ events: [], sessions: [{ id: 'S1', tmux: 'cw-test-1' } as unknown as SessionView] });
  try { localStorage.clear(); sessionStorage.clear(); } catch { /* none */ }
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.skipIf(!reactDevBuild)('Preview window: Before / after', () => {
  it('Snap before needs an open page', () => {
    show({ session: 'S1', win: 'P1' });
    expect((screen.getByTestId('preview-snap') as HTMLButtonElement).disabled).toBe(true);
  });

  it("photographs its page at the window's size, and after Claude's turn reloads it here and opens the view", async () => {
    show({ session: 'S1', win: 'P1', port: 5199 });
    const frame = await screen.findByTestId('preview-frame');
    fireEvent.click(screen.getByTestId('preview-snap'));
    await screen.findByTestId('preview-compare-bar');
    // jsdom lays nothing out: the window's size falls back to 1280 by 800.
    expect(posted('/api/compare/before').map((c) => c.body)).toEqual([{ session: 'S1', win: 'P1', kind: 'preview', port: 5199, path: '/', width: 1280, height: 800 }]);
    expect(useCompares.getState().wins['S1:P1'].wait).toMatchObject({ any: true, compare: true });
    turn('make the button green');
    await screen.findByTestId('before-after');
    expect(posted('/api/compare/after').map((c) => c.body)).toEqual([{ session: 'S1', win: 'P1' }]);
    expect(screen.getByTestId('preview-frame')).not.toBe(frame); // the page here was reloaded too
    fireEvent.click(screen.getByTestId('ba-ok'));
    expect(screen.queryByTestId('before-after')).toBeNull();
    expect(posted('/api/compare/clear')).toHaveLength(1);
    expect(useCompares.getState().wins['S1:P1']).toMatchObject({ compare: null, wait: null });
  });

  it("Not yet without a Conversation window types it into Claude's input line, and the next turn on it compares again", async () => {
    conversation = false;
    useCompares.getState().patch('S1:P1', { compare: AFTER as never, open: true });
    show({ session: 'S1', win: 'P1', port: 5199 });
    fireEvent.click(await screen.findByTestId('ba-notyet'));
    fireEvent.click(screen.getByTestId('ba-notyet-send'));
    await waitFor(() => expect(screen.queryByTestId('before-after')).toBeNull());
    const typed = posted('/api/sessions/cw-test-1/input').map((c) => c.body as { text: string; submit: boolean });
    expect(typed).toHaveLength(1);
    expect(typed[0]).toMatchObject({ submit: false });
    expect(typed[0].text).toMatch(/^Not yet: \(no note\)\n/);
    expect(useCompares.getState().wins['S1:P1'].wait?.marks).toEqual(['after-1.png', 'before-1.png']);
    turn(typed[0].text);
    await screen.findByTestId('before-after');
  });
});
