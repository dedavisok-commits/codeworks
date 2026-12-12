import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { ConsoleJob } from './consoleJobs';

// The Dev Console window (C): a live, watch-only picture of the working job's browser tab
// and the History of the project's jobs, newest first. Against a stand-in server and a stand-in /ws/browser socket.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/DevConsole.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
const posted: Array<{ path: string; body: unknown }> = [];
const srv = vi.hoisted(() => ({ jobs: [] as unknown[], fail: '' }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, o?: { body?: unknown }) => {
      calls.push(p);
      if (o?.body !== undefined) { posted.push({ path: p, body: o.body }); if (srv.fail && /\/wheel$/.test(p)) throw new Error(srv.fail); }
      return p.startsWith('/api/console/jobs?project=') ? { jobs: srv.jobs } : {};
    }),
  };
});

// noVNC is loaded on demand when the wheel is held; a stand-in records how the window set it up.
interface RfbRecord { target: HTMLElement; url: string; opts: unknown; disconnected: boolean; focused: boolean; scaleViewport?: boolean; viewOnly?: boolean; focusOnClick?: boolean; listeners: Map<string, () => void> }
const rfbs = vi.hoisted(() => ({ all: [] as unknown[] }));
const rfbAll = () => rfbs.all as RfbRecord[];
vi.mock('@novnc/novnc', () => ({
  default: class {
    private rec: RfbRecord;
    constructor(target: HTMLElement, url: string, opts: unknown) {
      this.rec = { target, url, opts, disconnected: false, focused: false, listeners: new Map() };
      rfbs.all.push(this.rec);
      target.appendChild(document.createElement('canvas'));
      // On a touch device noVNC draws the remote mouse pointer itself: a fixed canvas it appends to <body> while it is made.
      const pointer = document.createElement('canvas');
      pointer.style.position = 'fixed';
      pointer.dataset.testid = 'novnc-pointer';
      document.body.appendChild(pointer);
      this.pointer = pointer;
    }
    private pointer: HTMLCanvasElement;
    set scaleViewport(v: boolean) { this.rec.scaleViewport = v; }
    set viewOnly(v: boolean) { this.rec.viewOnly = v; }
    set focusOnClick(v: boolean) { this.rec.focusOnClick = v; }
    set clipViewport(_v: boolean) { /* not checked */ }
    set background(_v: string) { /* not checked */ }
    addEventListener(name: string, fn: () => void) { this.rec.listeners.set(name, fn); }
    focus() { this.rec.focused = true; }
    disconnect() { this.rec.disconnected = true; this.pointer.remove(); }
  },
}));

const { default: DevConsole } = await import('./DevConsole');
const { useApp } = await import('../../store/app');

class FakeWs {
  static OPEN = 1;
  static all: FakeWs[] = [];
  readyState = 0;
  binaryType = '';
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(d?: string) { if (d) this.sent.push(JSON.parse(d) as Record<string, unknown>); }
  close() { this.readyState = 3; this.closed = true; }
  open() { act(() => { this.readyState = 1; this.onopen?.(); }); }
  msg(m: Record<string, unknown>) { act(() => this.onmessage?.({ data: JSON.stringify(m) })); }
  /** A JPEG frame of the console tab: createImageBitmap (stubbed below) says how big it is. */
  async frame(w: number, h: number) { frameSize.w = w; frameSize.h = h; await act(async () => { this.onmessage?.({ data: new ArrayBuffer(8) }); await new Promise((r) => setTimeout(r, 0)); }); }
}
const frameSize = { w: 1440, h: 900 };
// The picture's box gets its size from a ResizeObserver; these stand-ins let a test give it one.
const observers: Array<{ cb: () => void; el: Element | null }> = [];
const sizeBox = (w: number, h: number, zoom?: number) => {
  const el = screen.getByTestId('devconsole-picture');
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: w });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: h });
  if (zoom !== undefined) Object.defineProperty(el, 'currentCSSZoom', { configurable: true, value: zoom });
  act(() => { for (const o of observers) if (o.el === el) o.cb(); });
};
const canvasSize = () => { const c = screen.getByTestId('devconsole-canvas') as HTMLCanvasElement; return [c.style.width, c.style.height]; };

const NOW = Date.now();
const PROJECT = '/srv/www/shop';
const session = () => ({ id: 'S1', tmux: 'cw-shop-1', name: 'Shop builder', project: 'shop', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' }) as unknown as SessionView;
const job = (id: string, over: Partial<ConsoleJob> = {}): ConsoleJob => ({
  id, sessionId: 'S1', project: PROJECT, site: 'Google Cloud Console', url: 'https://console.cloud.google.com/', title: `Job ${id}`, steps: ['One', 'Two'], status: 'done', createdAt: NOW - 3_600_000, log: [], ...over,
});
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(DevConsole, { session: session(), project: PROJECT })));
const titles = () => screen.getAllByTestId('devconsole-job').map((j) => within(j).getByText(/^Job /).textContent);

beforeEach(() => {
  calls.length = 0; posted.length = 0; srv.jobs = []; srv.fail = ''; FakeWs.all = []; rfbs.all.length = 0;
  vi.stubGlobal('WebSocket', FakeWs);
  observers.length = 0; frameSize.w = 1440; frameSize.h = 900;
  try { localStorage.clear(); } catch { /* none */ }
  vi.stubGlobal('ResizeObserver', class { private o: { cb: () => void; el: Element | null }; constructor(cb: () => void) { this.o = { cb, el: null }; observers.push(this.o); } observe(el: Element) { this.o.el = el; } unobserve() {} disconnect() { this.o.el = null; } });
  vi.stubGlobal('createImageBitmap', async () => ({ width: frameSize.w, height: frameSize.h, close() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never);
  useApp.setState({ sessions: [session()], events: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); useApp.setState({ events: [] }); });

describe.skipIf(!reactDevBuild)('the Dev Console window', () => {
  it('no job running: says so, names the last job and how it ended, and opens no browser connection', async () => {
    srv.jobs = [job('k2', { status: 'declined', createdAt: NOW - 1000 }), job('k1', { status: 'done' })];
    show();
    expect((await screen.findByTestId('devconsole-none')).textContent).toContain('No console job running');
    expect(screen.getByTestId('devconsole-last').textContent).toBe('Last job: Job k2 · Declined');
    expect(FakeWs.all).toEqual([]);
    expect(calls[0]).toBe('/api/console/jobs?project=%2Fsrv%2Fwww%2Fshop');
  });

  it('a drag bar between the browser picture and the History sizes them (the owner: "make the split adjustable")', async () => {
    show();
    await screen.findByTestId('devconsole-none');
    const bar = screen.getByTestId('devconsole-split');
    expect(bar.getAttribute('title')).toBe('Drag to size the browser');
    expect(bar.getAttribute('data-panel-group-direction')).toBe('horizontal');
    // The picture comes first, the bar, then the History.
    const order = Array.from(screen.getByTestId('devconsole-window').children).map((c) => c.getAttribute('data-testid') ?? (c.querySelector('[data-testid="devconsole-history"]') ? 'history' : 'picture'));
    expect(order).toEqual(['picture', 'devconsole-split', 'history']);
  });

  it('an empty project explains how a job starts', async () => {
    show();
    expect((await screen.findByTestId('devconsole-empty')).textContent).toContain('No console jobs yet');
    expect(screen.getByTestId('devconsole-none').textContent).toContain('No console job running');
    expect(screen.queryByTestId('devconsole-last')).toBeNull();
  });

  it('History lists the jobs newest first with time, session, site, title and status', async () => {
    srv.jobs = [job('k1', { createdAt: NOW - 7_200_000 }), job('k3', { status: 'stopped', createdAt: NOW - 1000 }), job('k2', { status: 'declined', createdAt: NOW - 3_600_000 })];
    show();
    await screen.findAllByTestId('devconsole-job');
    expect(titles()).toEqual(['Job k3', 'Job k2', 'Job k1']);
    const row = screen.getAllByTestId('devconsole-job')[0];
    expect(within(row).getByTestId('devconsole-status').textContent).toBe('Stopped partway');
    expect(within(row).getByTestId('devconsole-note').textContent).toMatch(/ · Shop builder · Google Cloud Console$/);
    expect(screen.getAllByTestId('devconsole-job').map((r) => r.dataset.status)).toEqual(['stopped', 'declined', 'done']);
  });

  it('opening a job shows its changes first; every step is folded under them and opens on a click', async () => {
    srv.jobs = [job('k1', {
      summary: 'Maps is on and the key is in .env',
      log: [
        { at: NOW - 3000, kind: 'action', text: 'Clicked button "Enable"' },
        { at: NOW - 2000, kind: 'change', text: 'Turned on the Maps API in shop-prod (Google Cloud Console)' },
        { at: NOW - 1500, kind: 'note', text: 'Credentials are under APIs & Services' },
        { at: NOW - 1000, kind: 'change', text: 'Made key shop-maps; it went into /srv/www/shop/.env' },
      ],
    })];
    show();
    expect(screen.queryByTestId('devconsole-details')).toBeNull();
    fireEvent.click(await screen.findByTestId('devconsole-job-toggle'));
    const details = screen.getByTestId('devconsole-details');
    expect(within(details).getByTestId('devconsole-summary').textContent).toBe('Maps is on and the key is in .env');
    expect(Array.from(within(details).getByTestId('devconsole-changes').querySelectorAll('li')).map((l) => l.textContent)).toEqual([
      'Turned on the Maps API in shop-prod (Google Cloud Console)', 'Made key shop-maps; it went into /srv/www/shop/.env',
    ]);
    const toggle = within(details).getByTestId('devconsole-steps-toggle');
    expect(toggle.textContent).toBe('Every step (2)');
    expect(within(details).queryByTestId('devconsole-steps')).toBeNull();
    // The changes come before the folded steps.
    expect(within(details).getByTestId('devconsole-changes').compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(toggle);
    expect(Array.from(within(details).getByTestId('devconsole-steps').querySelectorAll('li')).map((l) => l.lastElementChild?.textContent)).toEqual([
      'Clicked button "Enable"', 'Note: Credentials are under APIs & Services',
    ]);
  });

  it('a declined job and a stopped one say so when opened: nothing changed, or what it had changed', async () => {
    srv.jobs = [job('k2', { status: 'stopped', createdAt: NOW - 1000, log: [{ at: 1, kind: 'change', text: 'Turned on the Maps API' }] }), job('k1', { status: 'declined' })];
    show();
    const toggles = await screen.findAllByTestId('devconsole-job-toggle');
    fireEvent.click(toggles[0]); fireEvent.click(toggles[1]);
    const details = screen.getAllByTestId('devconsole-details');
    expect(details[0].textContent).toContain('This is what it had changed by then');
    expect(within(details[0]).getByTestId('devconsole-changes').textContent).toBe('Turned on the Maps API');
    expect(details[1].textContent).toContain('You declined this job; nothing was changed.');
    expect(within(details[1]).getByTestId('devconsole-nochanges').textContent).toBe('Nothing was changed.');
    expect(within(details[1]).queryByTestId('devconsole-steps-toggle')).toBeNull();
  });

  it("a working job shows its console tab live: connects as that session's console window, watch only (it sends nothing, not even a size)", async () => {
    srv.jobs = [job('k4', { status: 'approved' }), job('k1')];
    show();
    await waitFor(() => expect(FakeWs.all.length).toBe(1));
    const ws = FakeWs.all[0];
    expect(ws.url).toMatch(/\/ws\/browser\?session=S1&win=console-k4$/);
    expect(screen.queryByTestId('devconsole-none')).toBeNull();
    // The console tab keeps its own page size, so the window sends no size message either.
    ws.open();
    ws.msg({ t: 'nav', url: 'https://console.cloud.google.com/apis', title: 'APIs & Services' });
    expect(screen.getByTestId('devconsole-page').textContent).toContain('APIs & Services');
    const canvas = screen.getByTestId('devconsole-canvas') as HTMLCanvasElement;
    fireEvent.mouseDown(canvas); fireEvent.keyDown(canvas, { key: 'a' }); fireEvent.wheel(canvas);
    expect(ws.sent).toEqual([]);
    expect(canvas.style.pointerEvents || getComputedStyle(canvas).pointerEvents).toBe('none');
  });

  // Fit + zoom, scroll the copy.
  it('Fit (the default): the whole picture, scaled to its box with its shape kept and centred, for any frame size', async () => {
    srv.jobs = [job('k4', { status: 'approved' })];
    show();
    await waitFor(() => expect(FakeWs.all.length).toBe(1));
    const ws = FakeWs.all[0];
    ws.open();
    const box = screen.getByTestId('devconsole-picture');
    expect(box.dataset.mode).toBe('fit');
    expect(screen.getByTestId('devconsole-zoom').textContent).toBe('Zoom 100%');
    // Before the first frame nothing is drawn.
    expect((screen.getByTestId('devconsole-canvas') as HTMLCanvasElement).style.visibility).toBe('hidden');
    sizeBox(800, 600);
    await ws.frame(1440, 900);
    expect(canvasSize()).toEqual(['800px', '500px']);
    expect((screen.getByTestId('devconsole-canvas') as HTMLCanvasElement).style.visibility).toBe('visible');
    // Centred by its box: a flex box, the picture with margin auto (so a wide box leaves equal room both sides).
    expect(getComputedStyle(box).display).toBe('flex');
    expect(getComputedStyle(screen.getByTestId('devconsole-canvas')).marginLeft).toBe('auto');
    expect(getComputedStyle(screen.getByTestId('devconsole-canvas')).marginTop).toBe('auto');
    // The box is sized: the picture follows.
    sizeBox(1400, 363);
    expect(canvasSize()).toEqual(['580px', '363px']);
    // A frame of another size (a pop-up's first frame) is fitted too.
    await ws.frame(500, 600);
    expect(canvasSize()).toEqual(['302px', '363px']);
    expect(ws.sent).toEqual([]);
  });

  it('a long page address never widens the picture: the address is cut short with … and the pane keeps one column', async () => {
    srv.jobs = [job('k4', { status: 'approved' })];
    show();
    await waitFor(() => expect(FakeWs.all.length).toBe(1));
    const ws = FakeWs.all[0];
    ws.open();
    const long = `https://accounts.google.com/v3/signin/identifier?continue=${'x'.repeat(600)}`;
    ws.msg({ t: 'nav', url: long, title: 'Sign in' });
    const address = screen.getByTestId('devconsole-address');
    expect(address.getAttribute('title')).toBe(long);
    expect(getComputedStyle(address).whiteSpace).toBe('nowrap');
    expect(getComputedStyle(address).textOverflow).toBe('ellipsis');
    expect(getComputedStyle(address).minWidth).toBe('0px');
    // The cause of the off-centre, cut-off picture: with no column set, the grid's column grew to the address's width.
    const live = screen.getByTestId('devconsole-page').parentElement!;
    expect(getComputedStyle(live).gridTemplateColumns).toBe('minmax(0, 1fr)');
  });

  it('Zoom 100%: the page at its own size in a box that scrolls both ways; only the view moves (nothing is sent); the choice is remembered', async () => {
    srv.jobs = [job('k4', { status: 'approved' })];
    const view = show();
    await waitFor(() => expect(FakeWs.all.length).toBe(1));
    const ws = FakeWs.all[0];
    ws.open();
    sizeBox(500, 400);
    await ws.frame(1440, 900);
    expect(canvasSize()).toEqual(['500px', '312px']);
    fireEvent.click(screen.getByTestId('devconsole-zoom'));
    const box = screen.getByTestId('devconsole-picture');
    expect(box.dataset.mode).toBe('full');
    expect(canvasSize()).toEqual(['1440px', '900px']);
    expect(screen.getByTestId('devconsole-zoom').textContent).toBe('Fit');
    expect(box.getAttribute('role')).toBe('region');
    expect(box.tabIndex).toBe(0);
    expect(getComputedStyle(box).overflow).toBe('auto');
    expect(localStorage.getItem('cw-devconsole-picture')).toBe('full');
    // The wheel and scroll bars scroll the box itself; a drag with the mouse moves the view with the mouse.
    box.scrollLeft = 100; box.scrollTop = 50;
    fireEvent.wheel(box, { deltaY: 120 }); fireEvent.scroll(box);
    fireEvent.pointerDown(box, { pointerType: 'mouse', button: 0, pointerId: 1, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(box, { pointerType: 'mouse', pointerId: 1, buttons: 1, clientX: 200, clientY: 260 });
    expect([box.scrollLeft, box.scrollTop]).toEqual([200, 90]);
    fireEvent.pointerUp(box, { pointerType: 'mouse', pointerId: 1, clientX: 200, clientY: 260 });
    fireEvent.pointerMove(box, { pointerType: 'mouse', pointerId: 1, buttons: 1, clientX: 0, clientY: 0 });
    expect([box.scrollLeft, box.scrollTop]).toEqual([200, 90]); // the drag ended
    // A button let go where the window didn't hear it ends the drag at the next move.
    fireEvent.pointerDown(box, { pointerType: 'mouse', button: 0, pointerId: 4, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(box, { pointerType: 'mouse', pointerId: 4, buttons: 0, clientX: 250, clientY: 250 });
    fireEvent.pointerMove(box, { pointerType: 'mouse', pointerId: 4, buttons: 1, clientX: 100, clientY: 100 });
    expect([box.scrollLeft, box.scrollTop]).toEqual([200, 90]);
    // A press on the box's scroll bars (past its content area) is left to the browser.
    fireEvent.pointerDown(box, { pointerType: 'mouse', button: 0, pointerId: 5, clientX: 505, clientY: 100 });
    fireEvent.pointerMove(box, { pointerType: 'mouse', pointerId: 5, buttons: 1, clientX: 400, clientY: 100 });
    expect([box.scrollLeft, box.scrollTop]).toEqual([200, 90]);
    // A finger is left to the browser's own scrolling (the tablet): no drag of ours starts.
    fireEvent.pointerDown(box, { pointerType: 'touch', button: 0, pointerId: 2, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(box, { pointerType: 'touch', pointerId: 2, buttons: 1, clientX: 100, clientY: 100 });
    expect([box.scrollLeft, box.scrollTop]).toEqual([200, 90]);
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(ws.sent).toEqual([]);
    expect(posted).toEqual([]);
    // At a bigger window text size the page still shows at its real size, and a drag still follows the mouse exactly
    // (the mouse moves in screen pixels, the box scrolls in its own zoomed ones).
    sizeBox(400, 320, 1.25);
    expect(canvasSize()).toEqual(['1152px', '720px']);
    fireEvent.pointerDown(box, { pointerType: 'mouse', button: 0, pointerId: 6, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(box, { pointerType: 'mouse', pointerId: 6, buttons: 1, clientX: 175, clientY: 250 });
    expect([box.scrollLeft, box.scrollTop]).toEqual([300, 130]);
    fireEvent.pointerUp(box, { pointerType: 'mouse', pointerId: 6 });
    // Opened again, the window starts at Zoom 100%; Fit goes back and is remembered too.
    view.unmount();
    show();
    await waitFor(() => expect(FakeWs.all.length).toBe(2));
    expect(screen.getByTestId('devconsole-picture').dataset.mode).toBe('full');
    fireEvent.click(screen.getByTestId('devconsole-zoom'));
    expect(screen.getByTestId('devconsole-picture').dataset.mode).toBe('fit');
    expect(localStorage.getItem('cw-devconsole-picture')).toBe('fit');
    // Fit never drags.
    const box2 = screen.getByTestId('devconsole-picture');
    fireEvent.pointerDown(box2, { pointerType: 'mouse', button: 0, pointerId: 3, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(box2, { pointerType: 'mouse', pointerId: 3, buttons: 1, clientX: 100, clientY: 100 });
    expect([box2.scrollLeft, box2.scrollTop]).toEqual([0, 0]);
    expect(FakeWs.all[1].sent).toEqual([]);
    expect(posted).toEqual([]);
  });

  it('a page with no title shows its address once', async () => {
    srv.jobs = [job('k4', { status: 'approved' })];
    show();
    await waitFor(() => expect(FakeWs.all.length).toBe(1));
    const ws = FakeWs.all[0];
    ws.open();
    expect(screen.getByTestId('devconsole-heading').textContent).toBe('Loading the page…');
    ws.msg({ t: 'nav', url: 'https://console.cloud.google.com/apis', title: '' });
    expect(screen.queryByTestId('devconsole-heading')).toBeNull();
    expect(screen.getByTestId('devconsole-address').textContent).toBe('https://console.cloud.google.com/apis');
    ws.msg({ t: 'nav', url: 'https://console.cloud.google.com/apis', title: 'APIs' });
    expect(screen.getByTestId('devconsole-heading').textContent).toBe('APIs');
  });

  it('when the job ends the connection is closed and the picture goes', async () => {
    srv.jobs = [job('k4', { status: 'approved' })];
    show();
    await waitFor(() => expect(FakeWs.all.length).toBe(1));
    srv.jobs = [job('k4', { status: 'done', endedAt: NOW })];
    act(() => useApp.setState({ consoleVersion: useApp.getState().consoleVersion + 1 }));
    await waitFor(() => expect(screen.getByTestId('devconsole-none')).toBeTruthy());
    expect(FakeWs.all[0].closed).toBe(true);
    expect(screen.getByTestId('devconsole-last').textContent).toBe('Last job: Job k4 · Done');
  });

  it('a tab that is gone (closed, crashed, not opened yet after a restart) is asked for again every few seconds while the job runs; a refusal to open it is not', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      srv.jobs = [job('k4', { status: 'approved' })];
      show();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const ws = FakeWs.all[0];
      ws.open();
      act(() => ws.onclose?.({ code: 4410, reason: 'Chromium closed' }));
      expect(screen.getByTestId('devconsole-page').textContent).toContain('Chromium closed');
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(FakeWs.all.length).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(FakeWs.all.length).toBe(2); // tried again
      // No job tab yet (CodeWorks restarted; the session has not looked): keeps asking, saying what it waits for.
      act(() => FakeWs.all[1].onclose?.({ code: 4404, reason: 'No console job running' }));
      expect(screen.getByTestId('devconsole-page').textContent).toContain('Waiting for the job to open its browser tab');
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(FakeWs.all.length).toBe(3);
      FakeWs.all[2].open();
      expect(screen.getByTestId('devconsole-page').textContent).not.toContain('Waiting for the job');
      // The browser refusing to open the tab at all is final.
      act(() => FakeWs.all[2].onclose?.({ code: 4500, reason: 'At most 4 console jobs can run at once.' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(FakeWs.all.length).toBe(3);
      expect(screen.getByTestId('devconsole-page').textContent).toContain('At most 4 console jobs');
    } finally { vi.useRealTimers(); }
  });

  // ---- Take the wheel ----
  const running = (over: Partial<ConsoleJob> = {}) => job('k4', { status: 'approved', ...over });
  const listReads = () => calls.filter((c) => c.startsWith('/api/console/jobs?project=')).length;

  it('a working job has a Take the wheel button; pressing it asks the server for this job, and the list is read again', async () => {
    srv.jobs = [running()];
    show();
    const take = await screen.findByTestId('devconsole-take');
    expect(take.textContent).toBe('Take the wheel');
    expect(take.getAttribute('title')).toContain('Verify you are human');
    const before = listReads();
    fireEvent.click(take);
    await waitFor(() => expect(posted).toEqual([{ path: '/api/console/jobs/k4/wheel', body: { project: PROJECT } }]));
    await waitFor(() => expect(listReads()).toBeGreaterThan(before));
  });

  it('no button without a working job (none, finished, declined)', async () => {
    srv.jobs = [job('k2', { status: 'done' }), job('k1', { status: 'declined' })];
    show();
    await screen.findByTestId('devconsole-none');
    expect(screen.queryByTestId('devconsole-take')).toBeNull();
  });

  it('a take that fails says why next to the button, and the picture of the helper\'s Chrome stays', async () => {
    srv.jobs = [running()];
    srv.fail = 'Taking the wheel needs x11vnc.';
    show();
    fireEvent.click(await screen.findByTestId('devconsole-take'));
    expect((await screen.findByTestId('devconsole-wheel-error')).textContent).toBe('Taking the wheel needs x11vnc.');
    expect(screen.getByTestId('devconsole-canvas')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('devconsole-take').hasAttribute('disabled')).toBe(false));
  });

  it('the last error of a wheel that ended by itself is shown until the next take', async () => {
    srv.jobs = [running({ wheel: { error: 'The wheel was handed back after 15 minutes without any input.' } })];
    show();
    expect((await screen.findByTestId('devconsole-wheel-error')).textContent).toBe('The wheel was handed back after 15 minutes without any input.');
    expect(screen.getByTestId('devconsole-take')).toBeTruthy();
  });

  it('while the wheel is being taken or handed back: the phase is said, there is no picture of the helper\'s Chrome, and Hand it back waits', async () => {
    srv.jobs = [running({ wheel: { state: 'taking' } })];
    show();
    const head = await screen.findByTestId('devconsole-wheel');
    expect(head.getAttribute('data-phase')).toBe('taking');
    expect(screen.getByTestId('devconsole-wheel-text').textContent).toContain('closing the helper');
    expect(screen.getByTestId('devconsole-handback').hasAttribute('disabled')).toBe(true);
    expect(screen.queryByTestId('devconsole-canvas')).toBeNull();
    expect(screen.queryByTestId('devconsole-take')).toBeNull();
    expect(FakeWs.all).toEqual([]);
    expect(rfbAll()).toEqual([]);
    srv.jobs = [running({ wheel: { state: 'returning' } })];
    act(() => useApp.setState({ consoleVersion: useApp.getState().consoleVersion + 1 }));
    await waitFor(() => expect(screen.getByTestId('devconsole-wheel').getAttribute('data-phase')).toBe('returning'));
    expect(screen.getByTestId('devconsole-wheel-text').textContent).toContain('opening the page you ended on');
    expect(rfbAll()).toEqual([]);
  });

  it('held: the plain Chrome\'s screen through noVNC (same-origin /ws/wheel, mouse and keys on), the explanation, and a Hand it back that works', async () => {
    srv.jobs = [running({ wheel: { state: 'held' } })];
    show();
    await waitFor(() => expect(rfbAll().length).toBe(1));
    const r = rfbAll()[0];
    // Job numbers repeat from project to project: the socket names the project too.
    expect(r.url).toMatch(/^wss?:\/\/[^/]+\/ws\/wheel\?job=k4&project=%2Fsrv%2Fwww%2Fshop$/);
    expect(r.scaleViewport).toBe(true);
    expect(r.viewOnly).toBe(false);
    expect(r.focusOnClick).toBe(true);
    expect(screen.getByTestId('devconsole-wheel-text').textContent).toBe("You're driving this Chrome yourself; CodeWorks isn't connected to it. Do the check, then Hand it back.");
    expect(screen.getByTestId('devconsole-wheel-screen').contains(r.target)).toBe(true);
    expect(FakeWs.all).toEqual([]); // the helper's own picture is not connected
    act(() => r.listeners.get('connect')?.());
    expect(r.focused).toBe(true);
    expect(screen.queryByTestId('devconsole-wheel-status')).toBeNull();
    // Hand it back: asks the server and reads the list again; the picture of the helper's Chrome returns when the wheel is gone.
    const back = screen.getByTestId('devconsole-handback');
    expect(back.hasAttribute('disabled')).toBe(false);
    srv.jobs = [running()];
    fireEvent.click(back);
    await waitFor(() => expect(posted).toEqual([{ path: '/api/console/jobs/k4/wheel/return', body: { project: PROJECT } }]));
    await waitFor(() => expect(screen.getByTestId('devconsole-take')).toBeTruthy());
    expect(r.disconnected).toBe(true);
    await waitFor(() => expect(FakeWs.all.length).toBe(1));
  });

  it('held, under a text size: the screen\'s box takes the zoom it sits in back out, and again when the text size changes (2026-11-11: taps landed at 90 % of where they were pressed)', async () => {
    srv.jobs = [running({ wheel: { state: 'held' } })];
    show();
    await waitFor(() => expect(rfbAll().length).toBe(1));
    const host = screen.getByTestId('devconsole-wheel-screen');
    const room = host.parentElement!;
    expect(host.style.zoom).toBe('1'); // no zoom around it: nothing to undo
    // A window at 90 % on a page at 120 %: noVNC must see screen px, so its box is zoomed by 1 / 1.08.
    Object.defineProperty(room, 'currentCSSZoom', { configurable: true, value: 0.9 * 1.2 });
    act(() => { for (const o of observers) if (o.el === room) o.cb(); });
    expect(Number(host.style.zoom)).toBeCloseTo(1 / 1.08, 6);
    // Text size back to 100 % (the page's own 120 % stays): read again on the next resize of the room or the page.
    Object.defineProperty(room, 'currentCSSZoom', { configurable: true, value: 1.2 });
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(Number(host.style.zoom)).toBeCloseTo(1 / 1.2, 6);
  });

  it('held, a page Text size change that resizes nothing (a floating window at its smallest size): the zoom is read again anyway, and just before each press (2026-11-12: clicks drifted again)', async () => {
    srv.jobs = [running({ wheel: { state: 'held' } })];
    show();
    await waitFor(() => expect(rfbAll().length).toBe(1));
    const host = screen.getByTestId('devconsole-wheel-screen');
    const room = host.parentElement!;
    const page = document.documentElement;
    const before = page.style.getPropertyValue('zoom');
    try {
      expect(host.style.zoom).toBe('1');
      // Text size 125 %: a style on <html>; the room keeps its CSS size, so no observer of it fires and the page doesn't resize.
      Object.defineProperty(room, 'currentCSSZoom', { configurable: true, value: 1.25 });
      await act(async () => { page.style.setProperty('zoom', '1.25'); await Promise.resolve(); });
      expect(Number(host.style.zoom)).toBeCloseTo(1 / 1.25, 6);
      // Whatever changed the zoom without telling anyone, a press re-reads it before noVNC (on its canvas, inside) maps it.
      Object.defineProperty(room, 'currentCSSZoom', { configurable: true, value: 1.5 });
      const canvas = rfbAll()[0].target.querySelector('canvas')!;
      fireEvent.pointerDown(canvas);
      expect(Number(host.style.zoom)).toBeCloseTo(1 / 1.5, 6);
      Object.defineProperty(room, 'currentCSSZoom', { configurable: true, value: 1.1 });
      fireEvent.touchStart(canvas);
      expect(Number(host.style.zoom)).toBeCloseTo(1 / 1.1, 6);
    } finally { if (before) page.style.setProperty('zoom', before); else page.style.removeProperty('zoom'); }
  });

  it('held, on a touch device: noVNC\'s own pointer on <body> takes the page\'s Text size zoom back out too, so it is drawn under the finger (2026-11-12)', async () => {
    const body = document.body;
    Object.defineProperty(body, 'currentCSSZoom', { configurable: true, value: 1.25 });
    const page = document.documentElement;
    try {
      srv.jobs = [running({ wheel: { state: 'held' } })];
      show();
      await waitFor(() => expect(rfbAll().length).toBe(1));
      const pointer = () => body.querySelector('[data-testid="novnc-pointer"]') as HTMLCanvasElement;
      expect(Number(pointer().style.zoom)).toBeCloseTo(1 / 1.25, 6);
      // The page's Text size changes: the pointer follows.
      Object.defineProperty(body, 'currentCSSZoom', { configurable: true, value: 0.9 });
      await act(async () => { page.style.setProperty('--cw-scale', '0.9'); await Promise.resolve(); });
      expect(Number(pointer().style.zoom)).toBeCloseTo(1 / 0.9, 6);
      // The connection drops and comes back: the new pointer is found as well, the old one is gone with its noVNC.
      act(() => { pointer().remove(); rfbAll()[0].listeners.get('disconnect')?.(); }); // noVNC takes its pointer away as it disconnects
      await waitFor(() => expect(rfbAll().length).toBe(2), { timeout: 4000 });
      expect(body.querySelectorAll('[data-testid="novnc-pointer"]').length).toBe(1);
      expect(Number(pointer().style.zoom)).toBeCloseTo(1 / 0.9, 6);
    } finally {
      delete (body as unknown as Record<string, unknown>).currentCSSZoom;
      page.style.removeProperty('--cw-scale');
    }
  });

  it('the pane follows whoever holds the wheel, even when that job has ended meanwhile: the button stays until the server has taken the wheel back', async () => {
    srv.jobs = [job('k4', { status: 'done', endedAt: NOW, wheel: { state: 'held' } }), job('k1')];
    show();
    await waitFor(() => expect(rfbAll().length).toBe(1));
    expect(screen.getByTestId('devconsole-wheel').getAttribute('data-phase')).toBe('held');
    expect(screen.getByTestId('devconsole-handback').hasAttribute('disabled')).toBe(false);
    expect(screen.queryByTestId('devconsole-none')).toBeNull();
    // The server hands it back: the pane goes and, with no job working, the usual empty picture is shown.
    srv.jobs = [job('k4', { status: 'done', endedAt: NOW }), job('k1')];
    act(() => useApp.setState({ consoleVersion: useApp.getState().consoleVersion + 1 }));
    await waitFor(() => expect(screen.getByTestId('devconsole-none')).toBeTruthy());
    expect(rfbAll()[0].disconnected).toBe(true);
  });

  it('held: a dropped connection is tried again; the server hears the screen is in use at most every 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      srv.jobs = [running({ wheel: { state: 'held' } })];
      show();
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(rfbAll().length).toBe(1);
      const host = screen.getByTestId('devconsole-wheel-screen');
      const pings = () => posted.filter((p) => p.path === '/api/console/jobs/k4/wheel/active');
      expect(pings()).toEqual([]); // looking is not using
      fireEvent.pointerMove(host); fireEvent.keyDown(host, { key: 'a' }); fireEvent.pointerDown(host);
      expect(pings()).toEqual([{ path: '/api/console/jobs/k4/wheel/active', body: { project: PROJECT } }]);
      await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
      fireEvent.pointerMove(host);
      expect(pings().length).toBe(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      fireEvent.pointerMove(host);
      expect(pings().length).toBe(2);
      // The connection drops: it says so and connects again after a moment.
      act(() => rfbAll()[0].listeners.get('disconnect')?.());
      expect(screen.getByTestId('devconsole-wheel-status').textContent).toContain('Reconnecting');
      await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
      expect(rfbAll().length).toBe(2);
    } finally { vi.useRealTimers(); }
  });
});
