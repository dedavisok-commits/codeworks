import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView, CwEvent } from '../../lib/types';
import type { Pick } from './PickLayer';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/BrowserView.pick.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
let conversationWindow = true;
// A Conversation window (here or on another screen) gets the text; without one the window types it into the terminal.
vi.mock('./messageBox', () => ({
  hasConversationWindow: () => conversationWindow,
  insertIntoMessageBox: async (sessionId: string, text: string) => {
    if (conversationWindow) window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId, text } }));
    return conversationWindow;
  },
}));

// Mark up (the feature "Mark up pictures before they go to Claude"): jsdom has no canvas, so the picture is stood in for.
vi.mock('./markup/render', () => ({
  loadPicture: async () => ({ naturalWidth: 800, naturalHeight: 600 }),
  blurredBase: () => ({}),
  exportPicture: async () => new Blob(['png'], { type: 'image/png' }),
}));

const { default: BrowserView } = await import('./BrowserView');
const { useBrowserRequest, useBrowserPicks } = await import('../browserRequests');
const { useApp } = await import('../../store/app');
const { ApiError } = await import('../../lib/api');

/** A stand-in for the /ws/browser socket: the test plays the server. */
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
  drop(code: number) { act(() => { this.readyState = 3; this.onclose?.({ code, reason: '' }); }); }
}
const observers: Array<() => void> = [];
let canvasBox = { width: 1000, height: 500 };

const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const view = (winId = 'W1') => createElement(FluentProvider, { theme: webLightTheme }, createElement(BrowserView, { session, winId, scale: 1 }));
const pick = (n: number, rect: Pick['rect'] = { x: 100, y: 250, w: 200, h: 50 }): Pick => ({ id: `p${n}`, n, rect, pageUrl: 'http://localhost:5173/', tag: 'button', text: `Save ${n}`, selector: `#s${n}`, hasShot: true });
/** A Browser window connected to a page, with these picks. */
const ready = (ws: FakeWs, picks: Pick[] = [], picked?: string) => {
  ws.open();
  ws.msg({ t: 'nav', url: 'http://localhost:5173/', title: 'Orders' });
  if (picks.length) { ws.msg({ t: 'pickMode', on: true }); ws.msg({ t: 'picks', picks, picked }); }
};
const MSG = 'I picked an element on http://localhost:5173/ in the Browser window.\n\n1. make it green\n   Screenshot: /srv/www/test/.codeworks/uploads/pick-2026-10-11-10-00-00-1.png';

beforeEach(() => {
  calls.length = 0; FakeWs.all = []; observers.length = 0; canvasBox = { width: 1000, height: 500 }; conversationWindow = true;
  handler = (p) => (p === '/api/local/ports' ? { ports: [] } : {});
  vi.stubGlobal('WebSocket', FakeWs);
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb); } observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ ...canvasBox, x: 0, y: 0, left: 0, top: 0, right: canvasBox.width, bottom: canvasBox.height, toJSON() {} }) as DOMRect);
  useBrowserRequest.setState({ req: null, handled: 0 });
  useBrowserPicks.setState({ wins: {} });
  useApp.setState({ events: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe.skipIf(!reactDevBuild)('Browser window: Pick', () => {
  it('a reconnect (new tab) drops pick mode and old outlines until the server says otherwise', () => {
    render(view());
    ready(FakeWs.all[0], [pick(1)]);
    expect(screen.getByTestId('pick-toggle').textContent).toBe('Picking…');
    expect(screen.getByTestId('pick-bar')).toBeTruthy();
    vi.useFakeTimers();
    FakeWs.all[0].drop(1006); // the service restarted
    act(() => { vi.advanceTimersByTime(1600); });
    vi.useRealTimers();
    expect(FakeWs.all).toHaveLength(2);
    FakeWs.all[1].open();
    expect(screen.getByTestId('pick-toggle').textContent).toBe('Pick');
    expect(screen.queryByTestId('pick-bar')).toBeNull();
    expect(screen.queryByTestId('pick-layer')).toBeNull();
  });

  it('notes survive the window unmounting (worksheet switch) and a new pick starts with an empty note', () => {
    const first = render(view());
    ready(FakeWs.all[0], [pick(1)], 'p1');
    fireEvent.change(screen.getByLabelText('What should change for pick 1'), { target: { value: 'make it green' } });
    first.unmount();
    render(view());
    ready(FakeWs.all[1], [pick(1)]); // the server shows the window its picks again
    expect(screen.getByTestId('pick-bar').textContent).toContain('make it green');
    // A fresh tab numbers from p1 again: that pick has no note yet.
    FakeWs.all[1].msg({ t: 'picks', picks: [pick(1)], picked: 'p1' });
    expect((screen.getByLabelText('What should change for pick 1') as HTMLTextAreaElement).value).toBe('');
  });

  it('the reload after Claude survives the window unmounting and waits for the prompt that carries the picks', async () => {
    handler = (p) => (p === '/api/browser/pick' ? { text: MSG, count: 1 } : p === '/api/local/ports' ? { ports: [] } : {});
    const inserted: string[] = [];
    const onInsert = (e: Event) => inserted.push((e as CustomEvent<{ text: string }>).detail.text);
    window.addEventListener('cw-insert', onInsert);
    const first = render(view());
    ready(FakeWs.all[0], [pick(1)]);
    fireEvent.click(screen.getByTestId('pick-send'));
    await waitFor(() => expect(inserted).toEqual([MSG]));
    window.removeEventListener('cw-insert', onInsert);
    first.unmount();
    const ev = (id: number, kind: string, extra: Partial<CwEvent> = {}): CwEvent => ({ id, ts: 0, session_id: 'S1', project: 'test', agent: 'main', kind, summary: '', payload: null, ...extra });
    // An unrelated turn: no reload.
    act(() => useApp.setState({ events: [ev(1, 'prompt', { payload: { prompt: 'fix the tests' } }), ev(2, 'stop')] }));
    render(view());
    ready(FakeWs.all[1]);
    expect(FakeWs.all[1].sent.some((m) => m.t === 'reload')).toBe(false);
    // The owner sends the picks and Claude's turn ends.
    act(() => useApp.setState((a) => ({ events: [...a.events, ev(3, 'prompt', { payload: { prompt: MSG } }), ev(4, 'stop')] })));
    expect(FakeWs.all[1].sent.filter((m) => m.t === 'reload')).toHaveLength(1);
    expect(useBrowserPicks.getState().wins['S1:W1'].wait).toBeNull();
  });

  it('a refused hand-off keeps the message to retry, and never claims a clipboard copy that failed', async () => {
    conversationWindow = false;
    let refuse = true;
    handler = (p) => {
      if (p === '/api/browser/pick') return { text: MSG, count: 1 };
      if (p.endsWith('/input') && refuse) throw new ApiError(409, 'Claude is asking you something.');
      return p === '/api/local/ports' ? { ports: [] } : {};
    };
    const writeText = vi.fn(async () => { throw new Error('Document is not focused.'); });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, readText: async () => '' }, configurable: true });
    render(view());
    ready(FakeWs.all[0], [pick(1)]);
    fireEvent.click(screen.getByTestId('pick-send'));
    const bar = await screen.findByTestId('pick-unsent');
    expect(writeText).toHaveBeenCalledWith(MSG);
    expect(bar.textContent).toContain('Claude is asking you something.');
    expect(bar.textContent).not.toMatch(/clipboard/);
    expect((screen.getByLabelText('Your picks, to copy') as HTMLTextAreaElement).value).toBe(MSG);
    FakeWs.all[0].msg({ t: 'picks', picks: [] }); // the server has handed them over
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByTestId('pick-unsent')).toBeNull());
    expect(calls.filter((c) => c.path === '/api/sessions/cw-test-1/input').map((c) => c.body)).toEqual([{ text: MSG, submit: false }, { text: MSG, submit: false }]);
    expect(useBrowserPicks.getState().wins['S1:W1'].wait?.marks).toEqual(['pick-2026-10-11-10-00-00-1.png']);
  });

  it('outlines re-place when the picture resizes, even if the element did not move', () => {
    render(view());
    ready(FakeWs.all[0], [pick(1)]);
    const box = () => screen.getByTestId('pick-badge-1').parentElement!;
    expect(box().style.top).toBe('50%'); // 250 of 500
    canvasBox = { width: 1000, height: 400 };
    act(() => observers.forEach((cb) => cb()));
    expect(FakeWs.all[0].sent.at(-1)).toMatchObject({ t: 'size', w: 1000, h: 400 });
    expect(box().style.top).toBe('62.5%'); // 250 of 400
  });

  it("the Preview window's Pick request is taken by one Browser window only", async () => {
    render(createElement('div', null, view('W1'), view('W2')));
    ready(FakeWs.all[0]);
    ready(FakeWs.all[1]);
    await act(async () => { await Promise.resolve(); }); // each window has checked for markup left half done
    act(() => useBrowserRequest.getState().open({ sessionId: 'S1', url: 'http://localhost:5173/x', pick: true }));
    const went = FakeWs.all.map((ws) => ws.sent.filter((m) => m.t === 'go').length);
    expect(went.sort()).toEqual([0, 1]);
    expect(FakeWs.all.flatMap((ws) => ws.sent).filter((m) => m.t === 'pick')).toEqual([{ t: 'pick', on: true }]);
  });
});

describe.skipIf(!reactDevBuild)('Browser window: Mark up the screenshot sent to Claude', () => {
  const SHOT = '/srv/www/test/.codeworks/uploads/browser-2026-10-16-01-00-00.png';
  const replaced: Array<{ from: string; to: string }> = [];
  const onReplace = (e: Event) => replaced.push((e as CustomEvent<{ from: string; to: string }>).detail);
  beforeEach(() => { replaced.length = 0; window.addEventListener('cw-picture-replaced', onReplace); });
  afterEach(() => window.removeEventListener('cw-picture-replaced', onReplace));

  it("the note after Send to Claude offers Mark up; Save puts the marked copy in the message box in the shot's place", async () => {
    handler = (p) => (p === '/api/browser/shot' ? { path: SHOT, url: 'http://localhost:5173/', title: 'Orders' }
      : p === '/api/pictures/markup' ? { path: SHOT.replace('.png', '-marked.png'), bytes: 3, removed: [SHOT] } : p === '/api/local/ports' ? { ports: [] } : {});
    render(view());
    ready(FakeWs.all[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Send to Claude' }));
    fireEvent.click(await screen.findByTestId('browser-markup'));
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    const canvas = await screen.findByTestId('markup-canvas');
    fireEvent.click(screen.getByTestId('markup-tool-blur'));
    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, button: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 90, clientY: 40, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 90, clientY: 40, pointerId: 1 });
    fireEvent.click(screen.getByTestId('markup-save'));
    await waitFor(() => expect(replaced).toEqual([{ sessionId: 'S1', from: SHOT, to: SHOT.replace('.png', '-marked.png') }]));
    const form = calls.find((c) => c.path === '/api/pictures/markup')!.body as FormData;
    expect([form.get('session'), form.get('from'), form.get('removeOriginal')]).toEqual(['S1', SHOT, '1']);
    expect(await screen.findByText('The marked copy is in the message box; the original was removed from the uploads folder. Type a note and press Send.')).toBeTruthy();
  });

  it('the shot marked up from the message box (or removed by a blur there): the note offering Mark up for it goes', async () => {
    handler = (p) => (p === '/api/browser/shot' ? { path: SHOT, url: 'http://localhost:5173/', title: 'Orders' } : p === '/api/local/ports' ? { ports: [] } : {});
    render(view());
    ready(FakeWs.all[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Send to Claude' }));
    await screen.findByTestId('browser-markup');
    const replaced = (sessionId: string, from: string) => act(() => { window.dispatchEvent(new CustomEvent('cw-picture-replaced', { detail: { sessionId, from, to: SHOT.replace('.png', '-marked.png') } })); });
    replaced('S9', SHOT); // another session's: left alone
    expect(screen.getByTestId('browser-markup')).toBeTruthy();
    replaced('S1', SHOT);
    expect(screen.queryByTestId('browser-markup')).toBeNull();
  });

  it('no Mark up when the shot went to the terminal instead (no message box to swap it in)', async () => {
    conversationWindow = false;
    handler = (p) => (p === '/api/browser/shot' ? { path: SHOT, url: 'http://localhost:5173/', title: 'Orders' } : p === '/api/local/ports' ? { ports: [] } : {});
    render(view());
    ready(FakeWs.all[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Send to Claude' }));
    await screen.findByText('Screenshot saved and added to the message box. Type a note and press Send.');
    expect(screen.queryByTestId('browser-markup')).toBeNull();
  });
});
