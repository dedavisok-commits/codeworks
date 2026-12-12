import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView, CwEvent } from '../../lib/types';
import type { Pick } from './PickLayer';
import type { CompareSummary } from './beforeAfter';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/BrowserView.compare.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
const inserted: string[] = [];
vi.mock('./messageBox', () => ({
  hasConversationWindow: () => true,
  insertIntoMessageBox: async (_s: string, text: string) => { inserted.push(text); return true; },
}));

const { default: BrowserView } = await import('./BrowserView');
const { useBrowserPicks } = await import('../browserRequests');
const { useCompares } = await import('./beforeAfter');
const { useApp } = await import('../../store/app');
const { ApiError } = await import('../../lib/api');

class FakeWs {
  static OPEN = 1;
  static all: FakeWs[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  binaryType = '';
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d) as Record<string, unknown>); }
  close() { this.readyState = 3; }
  open() { act(() => { this.readyState = 1; this.onopen?.(); }); }
  msg(m: Record<string, unknown>) { act(() => this.onmessage?.({ data: JSON.stringify(m) })); }
}

const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const view = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(BrowserView, { session, winId: 'W1', scale: 1 }));
const ready = (ws: FakeWs) => { ws.open(); ws.msg({ t: 'nav', url: 'http://localhost:5173/', title: 'Orders' }); };
const snap = (p: string, at: number) => ({ path: p, url: 'http://localhost:5173/', title: 'Orders', at, width: 1000, height: 500, scroll: { x: 0, y: 0 } });
const BEFORE: CompareSummary = { sessionId: 'S1', kind: 'browser', from: 'snap', before: snap('/srv/www/test/.codeworks/uploads/before-2026-10-13-14-05-09.png', 1000), after: null };
const AFTER: CompareSummary = { ...BEFORE, after: snap('/srv/www/test/.codeworks/uploads/after-2026-10-13-14-20-00.png', 2000) };
let id = 0;
const ev = (kind: string, extra: Partial<CwEvent> = {}): CwEvent => ({ id: ++id, ts: 0, session_id: 'S1', project: 'test', agent: 'main', kind, summary: '', payload: null, ...extra });
const turn = (prompt: string) => act(() => useApp.setState((a) => ({ events: [...a.events, ev('prompt', { payload: { prompt } }), ev('stop')] })));
const posted = (p: string) => calls.filter((c) => c.path === p);
let afterFails = false;

beforeEach(() => {
  calls.length = 0; inserted.length = 0; FakeWs.all = []; id = 0; afterFails = false;
  handler = (p) => {
    if (p === '/api/compare/before') return { compare: BEFORE };
    if (p === '/api/compare/after') { if (afterFails) throw new ApiError(409, "This browser window's tab closed."); return { compare: AFTER }; }
    if (p.startsWith('/api/compare?')) return { compare: useCompares.getState().wins['S1:W1']?.compare ?? null };
    return {};
  };
  vi.stubGlobal('WebSocket', FakeWs);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no pictures in this test'); }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 1000, height: 500, x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, toJSON() {} }) as DOMRect);
  useBrowserPicks.setState({ wins: {} });
  useCompares.setState({ wins: {} });
  useApp.setState({ events: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.skipIf(!reactDevBuild)('Browser window: Before / after', () => {
  it('Snap before, then any request to Claude: when the turn ends the server takes the after picture and the view opens', async () => {
    render(view());
    ready(FakeWs.all[0]);
    fireEvent.click(screen.getByTestId('snap-before'));
    await waitFor(() => expect(screen.getByTestId('compare-bar').textContent).toContain("The after picture is taken when Claude's turn ends."));
    expect(posted('/api/compare/before').map((c) => c.body)).toEqual([{ session: 'S1', win: 'W1', kind: 'browser' }]);
    expect(useBrowserPicks.getState().wins['S1:W1'].wait).toMatchObject({ marks: [], any: true, compare: true });
    turn('make the header blue');
    await screen.findByTestId('before-after');
    expect(posted('/api/compare/after')).toHaveLength(1);
    expect(FakeWs.all[0].sent.some((m) => m.t === 'reload')).toBe(false); // the server reloaded it for the picture
    expect(useBrowserPicks.getState().wins['S1:W1'].wait).toBeNull();
    // Looks right: the comparison ends, here and on the server.
    fireEvent.click(screen.getByTestId('ba-ok'));
    expect(screen.queryByTestId('before-after')).toBeNull();
    expect(screen.queryByTestId('compare-bar')).toBeNull();
    expect(posted('/api/compare/clear').map((c) => c.body)).toEqual([{ session: 'S1', win: 'W1' }]);
  });

  it("sending picks keeps the server's whole-window picture as the before one: the turn on them ends in the view", async () => {
    const MSG = 'I picked an element on http://localhost:5173/ in the Browser window.\n\n1. make it green\n   Screenshot: /srv/www/test/.codeworks/uploads/pick-2026-10-11-10-00-00-1.png';
    handler = ((h) => (p: string, o: { body?: unknown }) => (p === '/api/browser/pick' ? { text: MSG, count: 1, ids: ['p1'], compare: { ...BEFORE, from: 'pick' } } : h(p, o)))(handler);
    render(view());
    ready(FakeWs.all[0]);
    const pick: Pick = { id: 'p1', n: 1, rect: { x: 1, y: 1, w: 10, h: 10 }, pageUrl: 'http://localhost:5173/', tag: 'button', text: 'Save', selector: '#s', hasShot: true };
    FakeWs.all[0].msg({ t: 'pickMode', on: true });
    FakeWs.all[0].msg({ t: 'picks', picks: [pick] });
    fireEvent.click(screen.getByTestId('pick-send'));
    await waitFor(() => expect(inserted).toEqual([MSG]));
    expect(useBrowserPicks.getState().wins['S1:W1'].wait).toMatchObject({ compare: true });
    expect(useBrowserPicks.getState().wins['S1:W1'].wait?.any).toBeUndefined();
    turn('fix the tests'); // a turn that doesn't carry the picks: nothing
    expect(posted('/api/compare/after')).toHaveLength(0);
    turn(MSG);
    await screen.findByTestId('before-after');
  });

  it("Not yet puts the note and both pictures in the message box and compares again after Claude's next turn on it", async () => {
    useCompares.getState().patch('S1:W1', { compare: AFTER, open: true });
    render(view());
    ready(FakeWs.all[0]);
    fireEvent.click(screen.getByTestId('ba-notyet'));
    fireEvent.change(screen.getByTestId('ba-note'), { target: { value: 'still blue' } });
    fireEvent.click(screen.getByTestId('ba-notyet-send'));
    await waitFor(() => expect(screen.queryByTestId('before-after')).toBeNull());
    expect(inserted[0]).toMatch(/^Not yet: still blue\n/);
    expect(inserted[0]).toContain(`After: ${AFTER.after!.path}`);
    expect(useBrowserPicks.getState().wins['S1:W1'].wait?.marks).toEqual(['after-2026-10-13-14-20-00.png', 'before-2026-10-13-14-05-09.png']);
    turn('something else');
    expect(posted('/api/compare/after')).toHaveLength(0);
    turn(inserted[0]);
    await screen.findByTestId('before-after');
    expect(posted('/api/compare/after')).toHaveLength(1);
  });

  it('an after picture that fails still reloads the page; Discard ends a comparison but keeps a pick reload', async () => {
    afterFails = true;
    render(view());
    ready(FakeWs.all[0]);
    fireEvent.click(screen.getByTestId('snap-before'));
    await screen.findByTestId('compare-bar');
    turn('make it blue');
    await screen.findByText("The after picture couldn't be taken: This browser window's tab closed.");
    expect(FakeWs.all[0].sent.filter((m) => m.t === 'reload')).toHaveLength(1);
    // Compare now, by hand, works whenever there is a before picture; Show reopens the view.
    afterFails = false;
    fireEvent.click(screen.getByTestId('compare-now'));
    await screen.findByTestId('before-after');
    fireEvent.click(screen.getByTestId('ba-close'));
    fireEvent.click(screen.getByTestId('compare-show'));
    await screen.findByTestId('before-after');
    fireEvent.click(screen.getByTestId('ba-close'));
    act(() => useBrowserPicks.getState().patch('S1:W1', { wait: { after: id, marks: ['pick-1.png'], at: Date.now(), compare: true } }));
    fireEvent.click(screen.getByTestId('compare-discard'));
    expect(screen.queryByTestId('compare-bar')).toBeNull();
    expect(useBrowserPicks.getState().wins['S1:W1'].wait).toMatchObject({ marks: ['pick-1.png'], compare: false });
  });

  it('a comparison the server no longer has (it restarted) is dropped here too', async () => {
    useCompares.getState().patch('S1:W1', { compare: AFTER, open: false });
    handler = (p) => (p.startsWith('/api/compare?') ? { compare: null } : {});
    render(view());
    ready(FakeWs.all[0]);
    await waitFor(() => expect(screen.queryByTestId('compare-bar')).toBeNull());
    expect(calls.some((c) => c.path === '/api/compare?session=S1&win=W1')).toBe(true);
  });
});
