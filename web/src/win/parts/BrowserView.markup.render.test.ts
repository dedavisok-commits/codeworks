import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Sheet } from './markup/pageSheet';

// Mark up a page: a frozen picture of the Browser window's page to draw on (red pen, highlighter,
// numbered notes, as many as he likes), sent page by page with Next page. jsdom has no canvas, so loading the picture
// and burning the marks in are stood in for.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/BrowserView.markup.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
const inserted: string[] = [];
let boxRefuses = false;
let boxGate: Promise<void> | null = null; // the message box answers when this is let go
let burnGate: Promise<void> | null = null; // the marked picture is finished when this is let go
vi.mock('./messageBox', () => ({
  hasConversationWindow: () => true,
  insertIntoMessageBox: async (_sessionId: string, text: string) => { if (boxGate) await boxGate; if (boxRefuses) return false; inserted.push(text); return true; },
}));
vi.mock('./MicButton', () => ({ default: () => null }));
const loaded: Array<string | Blob> = [];
vi.mock('./markup/render', () => ({
  loadPicture: async (src: string | Blob) => { loaded.push(src); return { naturalWidth: 800, naturalHeight: 600 }; },
  blurredBase: () => ({}),
  exportPicture: async () => new Blob(['png'], { type: 'image/png' }),
}));
const burned: Sheet[] = [];
vi.mock('./markup/pageRender', () => ({ burnSheet: async (_img: unknown, sheet: Sheet) => { burned.push(sheet); if (burnGate) await burnGate; return new Blob(['marked png'], { type: 'image/png' }); } }));

const { default: BrowserView } = await import('./BrowserView');
const { useBrowserRequest, useBrowserPicks } = await import('../browserRequests');
const { useApp } = await import('../../store/app');
const { resetMarkupStoreForTests } = await import('./markup/markupStore');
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
const ready = (url = 'http://localhost:5173/proposal') => { const ws = FakeWs.all[0]; ws.open(); ws.msg({ t: 'nav', url, title: 'Proposal' }); return ws; };

let freezes = 0;
let place: { n: number; of: number } | null = { n: 1, of: 3 };
let moved: 'picture' | 'screen' | 'last' = 'picture';
const sends = () => calls.filter((c) => c.path === '/api/browser/markup/send');
const formOf = (i: number) => Object.fromEntries([...(sends()[i].body as FormData).entries()].filter(([k]) => k !== 'file'));
const canvasOf = () => screen.findByTestId('page-markup-canvas');
// The canvas box on screen is 1000×500 and the picture 800×600: a point on screen maps to picture pixels by the box.
const stroke = (c: HTMLElement, from: [number, number], to: [number, number]) => {
  fireEvent.pointerDown(c, { clientX: from[0], clientY: from[1], button: 0, pointerId: 1 });
  fireEvent.pointerMove(c, { clientX: (from[0] + to[0]) / 2, clientY: (from[1] + to[1]) / 2, pointerId: 1 });
  fireEvent.pointerMove(c, { clientX: to[0], clientY: to[1], pointerId: 1 });
  fireEvent.pointerUp(c, { clientX: to[0], clientY: to[1], pointerId: 1 });
};
const click = (c: HTMLElement, x: number, y: number) => {
  fireEvent.pointerDown(c, { clientX: x, clientY: y, button: 0, pointerId: 1 });
  fireEvent.pointerUp(c, { clientX: x, clientY: y, pointerId: 1 });
};
const tool = (id: 'pen' | 'highlight' | 'note') => fireEvent.click(screen.getByTestId(`page-markup-tool-${id}`));
const typeNote = (text: string) => {
  const box = screen.getByTestId('page-markup-note');
  fireEvent.change(box.querySelector('textarea')!, { target: { value: text } });
  fireEvent.click(screen.getByTestId('page-markup-note-done'));
};

beforeEach(() => {
  resetMarkupStoreForTests();
  try { sessionStorage.clear(); } catch { /* none */ }
  calls.length = 0; FakeWs.all = []; inserted.length = 0; loaded.length = 0; burned.length = 0; freezes = 0; boxRefuses = false;
  place = { n: 1, of: 3 }; moved = 'picture';
  handler = (p) => {
    if (p === '/api/browser/markup/freeze') { freezes++; return { token: `t${freezes}`, width: 800, height: 600, url: 'http://localhost:5173/proposal', title: 'Proposal', place: place && { ...place, n: place.n + freezes - 1 } }; }
    if (p.startsWith('/api/browser/markup/picture?')) return { blob: async () => new Blob(['frozen png'], { type: 'image/png' }) };
    if (p === '/api/browser/markup/send') return { text: `PAGE MESSAGE ${sends().length}`, path: `/srv/www/test/.codeworks/uploads/markup-${sends().length}.png` };
    if (p === '/api/browser/markup/next') return { moved };
    return {};
  };
  vi.stubGlobal('WebSocket', FakeWs);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // Every canvas call is taken and does nothing (jsdom has no canvas).
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => () => undefined, set: () => true }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 1000, height: 500, x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, toJSON() {} }) as DOMRect);
  useBrowserRequest.setState({ req: null, handled: 0 });
  useBrowserPicks.setState({ wins: {} });
  useApp.setState({ events: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); resetMarkupStoreForTests(); });

describe.skipIf(!reactDevBuild)('Browser window: Mark up a page', () => {
  it('Mark up freezes the page; any number of pen strokes, highlights and notes; Send to Claude puts the page in the message box', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    expect(calls[calls.findIndex((x) => x.path === '/api/browser/markup/freeze')].body).toEqual({ session: 'S1', win: 'W1' });
    // The window takes the frozen picture's bytes once (it keeps them), and draws on those.
    expect(calls.filter((x) => x.path.startsWith('/api/browser/markup/picture?')).map((x) => x.path)).toEqual(['/api/browser/markup/picture?session=S1&win=W1&token=t1']);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toBeInstanceOf(Blob);
    expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 1 of 3');
    expect((screen.getByTestId('page-markup-send') as HTMLButtonElement).disabled).toBe(true); // nothing marked yet

    // Three pen circles and two highlights: no limit.
    for (let i = 0; i < 3; i++) stroke(c, [100 + i * 50, 100], [140 + i * 50, 140]);
    tool('highlight');
    stroke(c, [100, 300], [600, 300]);
    stroke(c, [100, 350], [600, 350]);
    // Four notes, each with its words.
    tool('note');
    for (const [i, words] of ['wrong date', 'drop this line', 'bigger logo', 'say March 3'].entries()) { click(c, 200 + i * 100, 400); typeNote(words); }
    expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 1 of 3 · 3 pen, 2 highlights, 4 notes');
    expect([...screen.getByTestId('page-markup-notes').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['1wrong date', '2drop this line', '3bigger logo', '4say March 3']);

    // Undo takes the last note back, one mark at a time; Ctrl+Z does the same.
    fireEvent.click(screen.getByTestId('page-markup-undo'));
    fireEvent.keyDown(screen.getByTestId('page-markup'), { key: 'z', ctrlKey: true });
    expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 1 of 3 · 3 pen, 2 highlights, 2 notes');

    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(inserted).toEqual(['PAGE MESSAGE 1']));
    expect(formOf(0)).toEqual({ session: 'S1', win: 'W1', token: 't1', sheet: '1', id: expect.any(String), notes: JSON.stringify([{ n: 1, text: 'wrong date' }, { n: 2, text: 'drop this line' }]), pens: '3', highlights: '2' });
    expect((sends()[0].body as FormData).get('file')).toBeInstanceOf(Blob);
    // The picture burned: the strokes in picture pixels (x by 800/1000, y by 600/500), the notes where they were clicked.
    expect(burned[0].strokes[0].pts[0]).toEqual({ x: 80, y: 120 });
    expect(burned[0].notes.map((n) => n.at)).toEqual([{ x: 160, y: 480 }, { x: 240, y: 480 }]);
    await waitFor(() => expect(screen.queryByTestId('page-markup')).toBeNull());
    expect(screen.getByText('Your marked page 1 of 3 is in the message box. Read it and press Send.')).toBeTruthy();
  });

  it('notes: a click on a marker opens it again, dragging moves it (Undo puts it back), Remove numbers the rest again', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    tool('note');
    click(c, 100, 100); typeNote('first');
    click(c, 500, 100); typeNote('second');
    click(c, 800, 100); typeNote('third');
    // A click on marker 2 (picture 400,120) opens its note, with any tool.
    tool('pen');
    click(c, 500, 100);
    expect(screen.getByTestId('page-markup-note').textContent).toContain('Note 2');
    expect((screen.getByTestId('page-markup-note').querySelector('textarea') as HTMLTextAreaElement).value).toBe('second');
    fireEvent.click(screen.getByTestId('page-markup-note-done'));
    // Drag marker 1 somewhere else (it draws nothing), then Undo puts it back, and a second drag stays.
    stroke(c, [100, 100], [300, 400]);
    expect(screen.queryByTestId('page-markup-note')).toBeNull(); // a drag doesn't open the note
    fireEvent.click(screen.getByTestId('page-markup-undo'));
    stroke(c, [100, 100], [300, 450]);
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(burned).toHaveLength(1));
    expect(burned[0].notes.map((n) => [n.text, n.at])).toEqual([['first', { x: 240, y: 540 }], ['second', { x: 400, y: 120 }], ['third', { x: 640, y: 120 }]]);
    expect(burned[0].strokes).toHaveLength(0);
  });

  it('Remove takes a note away and the others are numbered again', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    tool('note');
    click(c, 100, 100); typeNote('a');
    click(c, 500, 100); typeNote('b');
    click(c, 800, 100); typeNote('c');
    click(c, 100, 100); // opens note 1
    fireEvent.click(screen.getByTestId('page-markup-note-remove'));
    expect([...screen.getByTestId('page-markup-notes').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['1b', '2c']);
    // Undo brings it back as number 1.
    fireEvent.click(screen.getByTestId('page-markup-undo'));
    expect([...screen.getByTestId('page-markup-notes').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['1a', '2b', '3c']);
    fireEvent.click(screen.getByTestId('page-markup-clear'));
    expect(screen.queryByTestId('page-markup-notes')).toBeNull();
  });

  it('Next page sends this page, moves on and freezes the next one, its notes numbered from 1 again, until the last page', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    let c = await canvasOf();
    tool('note');
    click(c, 100, 100); typeNote('page one note');
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent'));
    expect(calls.map((x) => x.path).filter((p) => p.startsWith('/api/browser/markup/') && !p.includes('/picture?'))).toEqual(['/api/browser/markup/freeze', '/api/browser/markup/send', '/api/browser/markup/next', '/api/browser/markup/freeze']);
    expect(inserted).toEqual(['PAGE MESSAGE 1']);
    expect(formOf(0)).toMatchObject({ token: 't1', sheet: '1' });

    // Page 2: its first note is number 1 again.
    c = await canvasOf();
    click(c, 300, 300); typeNote('page two note');
    expect(screen.getByTestId('page-markup-notes').textContent).toBe('1page two note');
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 3 of 3 · 2 sent'));
    expect(formOf(1)).toMatchObject({ token: 't2', sheet: '2', notes: JSON.stringify([{ n: 1, text: 'page two note' }]) });

    // Page 3 has nothing worth saying: Next page just moves on, and it was the last page.
    moved = 'last';
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.queryByTestId('page-markup')).toBeNull());
    expect(sends()).toHaveLength(2);
    expect(screen.getByText('That was the last page. 2 marked pages are in the message box. Read it and press Send.')).toBeTruthy();
  });

  it('a page without page pictures counts screens; Esc with marks asks before throwing them away', async () => {
    place = null;
    render(view());
    ready('http://localhost:5173/long');
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    await canvasOf();
    expect(screen.getByTestId('page-markup-status').textContent).toBe('Screen 1');
    moved = 'screen';
    fireEvent.click(screen.getByTestId('page-markup-next')); // nothing marked: skipped, not sent
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Screen 2'));
    expect(sends()).toHaveLength(0);
    stroke(await canvasOf(), [10, 10], [50, 50]);

    fireEvent.keyDown(screen.getByTestId('page-markup'), { key: 'Escape' });
    expect(screen.getByTestId('page-markup-ask-close')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('page-markup'), { key: 'Escape' });
    expect(screen.queryByTestId('page-markup')).toBeNull();
    expect(sends()).toHaveLength(0);
  });

  it('a message the box refuses stays to try again or copy; the page is saved only once', async () => {
    boxRefuses = true;
    handler = ((orig) => (p: string, o: { body?: unknown }) => {
      if (p.startsWith('/api/sessions/')) throw new ApiError(409, 'Claude is asking you something');
      return orig(p, o);
    })(handler);
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    stroke(c, [10, 10], [50, 50]);
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(screen.getByTestId('page-markup-unsent').textContent).toContain('Claude is asking you something'));
    expect(sends()).toHaveLength(1);
    expect((screen.getByTestId('page-markup-send') as HTMLButtonElement).disabled).toBe(true); // that page is done
    boxRefuses = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(inserted).toEqual(['PAGE MESSAGE 1']));
    expect(screen.queryByTestId('page-markup-unsent')).toBeNull();
  });

  it("the Preview window's Mark up: the page opens here and Mark up starts once it has arrived; a page already open starts at once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(view());
      const ws = ready('http://localhost:5173/');
      await act(async () => { await Promise.resolve(); }); // the check for markup left half done has its answer
      act(() => useBrowserRequest.getState().open({ sessionId: 'S1', url: 'http://localhost:4000/doc', pick: false, markup: true }));
      expect(ws.sent.some((m) => m.t === 'go' && m.url === 'http://localhost:4000/doc')).toBe(true);
      expect(ws.sent.some((m) => m.t === 'pick')).toBe(false);
      act(() => { vi.advanceTimersByTime(2000); });
      expect(screen.queryByTestId('page-markup')).toBeNull(); // still the old page
      // The page arrives and at once redirects (a sign-in page, a hash route): Mark up opens on where it ended up.
      ws.msg({ t: 'nav', url: 'http://localhost:4000/doc', title: 'Doc' });
      act(() => { vi.advanceTimersByTime(300); });
      ws.msg({ t: 'nav', url: 'http://localhost:4000/doc#/page1', title: 'Doc' });
      act(() => { vi.advanceTimersByTime(500); });
      expect(screen.queryByTestId('page-markup')).toBeNull();
      act(() => { vi.advanceTimersByTime(400); });
      expect(screen.getByTestId('page-markup')).toBeTruthy();
      // Another request while Mark up is open: the page under it stays.
      const gos = ws.sent.filter((m) => m.t === 'go').length;
      act(() => useBrowserRequest.getState().open({ sessionId: 'S1', url: 'http://localhost:4000/other', pick: true }));
      expect(ws.sent.filter((m) => m.t === 'go').length).toBe(gos);
      expect(screen.getByText(/Mark up is open in this window: close it first/)).toBeTruthy();
      fireEvent.click(screen.getByTestId('page-markup-close'));
      expect(screen.queryByTestId('page-markup')).toBeNull();
      // The page this window shows already (its # part included): no reload.
      act(() => useBrowserRequest.getState().open({ sessionId: 'S1', url: 'http://localhost:4000/doc#/page1', pick: false, markup: true }));
      expect(screen.getByTestId('page-markup')).toBeTruthy();
      expect(ws.sent.filter((m) => m.t === 'go').length).toBe(gos);
    } finally { vi.useRealTimers(); }
  });

  it('a picture that fails after Next page moved on: the old page goes, and Try again takes this one', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    stroke(c, [10, 10], [50, 50]);
    const orig = handler;
    handler = (p, o) => { if (p === '/api/browser/markup/freeze') throw new ApiError(429, 'Other pictures are being taken right now; try again in a moment.'); return orig(p, o); };
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByText('Other pictures are being taken right now; try again in a moment.')).toBeTruthy());
    expect(sends()).toHaveLength(1);
    expect(screen.queryByTestId('page-markup-canvas')).toBeNull(); // not the page before, labelled as this one
    handler = orig;
    fireEvent.click(screen.getByTestId('page-markup-retry'));
    await canvasOf();
    expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent');
  });

  it('the page went but the window could not move on: its used-up picture goes, and Try again takes a new one', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    handler = (p, o) => { if (p === '/api/browser/markup/next') throw new ApiError(409, 'This browser window has nothing open yet.'); return orig(p, o); };
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByText('This browser window has nothing open yet.')).toBeTruthy());
    expect(sends()).toHaveLength(1);
    expect(screen.queryByTestId('page-markup-canvas')).toBeNull();
    handler = orig;
    fireEvent.click(screen.getByTestId('page-markup-retry'));
    await canvasOf();
    expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent'); // the stand-in server counts each picture as the next page
  });

  it('no message box anywhere (no Conversation window, not a CodeWorks session): it says so instead of claiming it went', async () => {
    boxRefuses = true;
    const { unmount } = render(createElement(FluentProvider, { theme: webLightTheme }, createElement(BrowserView, { session: { ...session, tmux: undefined } as unknown as SessionView, winId: 'W1', scale: 1 })));
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(screen.getByTestId('page-markup-unsent').textContent).toContain('no message box to put it in'));
    unmount();
  });
});

// A restart of CodeWorks, a reload or a switch of worksheet keeps the markup; drawing never waits for the
// server; a page that can't go waits and goes when CodeWorks is back.
describe.skipIf(!reactDevBuild)('Mark up survives a restart of CodeWorks', () => {
  const lastWs = () => FakeWs.all[FakeWs.all.length - 1];
  const showAgain = (url = 'http://localhost:5173/proposal') => { const ws = lastWs(); ws.open(); ws.msg({ t: 'nav', url, title: 'Proposal' }); return ws; };
  const pens = (n: number) => expect(screen.getByTestId('page-markup-status').textContent).toContain(`${n} pen`);
  const netError = () => new TypeError('Failed to fetch');

  beforeEach(() => { useApp.setState({ connected: true }); });
  afterEach(() => { useApp.setState({ connected: false }); vi.useRealTimers(); });

  it('the window opened again (a reload, a switch of worksheet): the picture, marks, page number and sent count come back, and no new picture is taken', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    let c = await canvasOf();
    tool('note');
    click(c, 100, 100); typeNote('page one note');
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent'));
    c = await canvasOf();
    tool('pen');
    stroke(c, [100, 100], [140, 140]); stroke(c, [200, 100], [240, 140]);
    tool('note');
    click(c, 300, 300); typeNote('second page note');
    expect(freezes).toBe(2);
    first.unmount();

    // The window opens again: Mark up opens by itself, where it was left.
    calls.length = 0;
    render(view());
    showAgain();
    await canvasOf();
    expect(screen.getByTestId('page-markup-info').textContent).toContain('Your markup was put back where you left off (page 2 of 3).');
    expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 2 pen, 1 note · 1 sent');
    expect(screen.getByTestId('page-markup-notes').textContent).toBe('1second page note');
    expect(calls.filter((x) => x.path === '/api/browser/markup/freeze')).toEqual([]);
    expect(loaded[loaded.length - 1]).toBeInstanceOf(Blob); // drawn from the copy kept in the browser
    // Undo still works on what was drawn before.
    fireEvent.click(screen.getByTestId('page-markup-undo'));
    fireEvent.click(screen.getByTestId('page-markup-undo'));
    pens(1);
    // And it goes: the picture is the one kept, with this page's number and marks.
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(inserted).toHaveLength(2)); // (the stand-in server numbers its messages from the calls since the window opened again)
    expect(formOf(0)).toMatchObject({ token: 't2', sheet: '2', pens: '1' });
  });

  it('closed normally, nothing is kept: the window opens without Mark up', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    fireEvent.keyDown(screen.getByTestId('page-markup'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('page-markup-close-unsent'));
    expect(screen.queryByTestId('page-markup')).toBeNull();
    first.unmount();
    render(view());
    showAgain();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('page-markup')).toBeNull();
    // Sent and finished: the same.
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(screen.queryByTestId('page-markup')).toBeNull());
    cleanup();
    render(view());
    showAgain();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('page-markup')).toBeNull();
  });

  it('Send while CodeWorks cannot be reached: the page waits, drawing goes on, and it goes (as it is then) when CodeWorks is back', async () => {
    useApp.setState({ connected: false });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    stroke(c, [10, 10], [50, 50]);
    const orig = handler;
    let down = true;
    handler = (p, o) => { if (p === '/api/browser/markup/send' && down) throw netError(); return orig(p, o); };
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(screen.getByTestId('page-markup-queued').textContent).toContain("Reconnecting to CodeWorks… this page goes as soon as it's back. You can keep drawing."));
    expect(sends()).toHaveLength(1);
    // Everything works while it waits: pen, notes, undo, clear.
    expect((screen.getByTestId('page-markup-undo') as HTMLButtonElement).disabled).toBe(false);
    stroke(c, [100, 100], [150, 150]);
    tool('note'); click(c, 300, 300); typeNote('added while waiting'); tool('pen');
    pens(2);
    fireEvent.click(screen.getByTestId('page-markup-undo')); // the note
    stroke(c, [200, 200], [250, 250]);
    pens(3);
    expect((screen.getByTestId('page-markup-send') as HTMLButtonElement).disabled).toBe(true); // one page is already waiting
    // CodeWorks comes back (the hub connects).
    down = false;
    act(() => useApp.setState({ connected: true }));
    await waitFor(() => expect(inserted).toEqual(['PAGE MESSAGE 2']));
    expect(sends()).toHaveLength(2);
    expect(formOf(1)).toMatchObject({ pens: '3', notes: '[]' }); // the sheet as it was then
    await waitFor(() => expect(screen.queryByTestId('page-markup')).toBeNull());
    expect(screen.getByText('Your marked page 1 of 3 is in the message box. Read it and press Send.')).toBeTruthy();
  });

  it('it also tries again every few seconds, on a 502/503/504; Cancel drops the waiting page and keeps the marks', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    stroke(c, [10, 10], [50, 50]);
    const orig = handler;
    let fails = 2;
    handler = (p, o) => {
      if (p === '/api/browser/markup/send' && fails-- > 0) throw new ApiError(fails === 1 ? 502 : 503, 'Bad Gateway');
      return orig(p, o);
    };
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-queued')).toBeTruthy());
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(sends()).toHaveLength(2); // tried again: still down
    expect(screen.getByTestId('page-markup-queued')).toBeTruthy();
    // Cancel: the waiting page is dropped.
    fireEvent.click(screen.getByTestId('page-markup-queued-cancel'));
    expect(screen.queryByTestId('page-markup-queued')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(sends()).toHaveLength(2);
    pens(1); // the marks stayed
    expect((screen.getByTestId('page-markup-send') as HTMLButtonElement).disabled).toBe(false);
    // The same page again goes at once (CodeWorks is back).
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(inserted).toEqual(['PAGE MESSAGE 3']));
    expect(sends()).toHaveLength(3);
  });

  it('a request that hangs is given up after its time limit and then waits like any other that could not be reached', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    let hang = true;
    // A request that never answers, until it is aborted (as fetch does).
    handler = (p, o) => {
      const signal = (o as { signal?: AbortSignal }).signal;
      if (p === '/api/browser/markup/send' && hang) return new Promise((_, rej) => signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
      return orig(p, o);
    };
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(sends()).toHaveLength(1));
    stroke(await canvasOf(), [100, 100], [150, 150]); // drawing goes on while the request hangs
    pens(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    await waitFor(() => expect(screen.getByTestId('page-markup-queued')).toBeTruthy());
    hang = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    await waitFor(() => expect(inserted).toEqual(['PAGE MESSAGE 2']));
  });

  it('marks made while a page is on its way are kept, not thrown away with it', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    stroke(c, [10, 10], [50, 50]);
    const orig = handler;
    let answer: (v: unknown) => void = () => undefined;
    handler = (p, o) => (p === '/api/browser/markup/send' ? new Promise((res) => { answer = res; }) : orig(p, o));
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(sends()).toHaveLength(1));
    stroke(c, [100, 100], [150, 150]);
    pens(2);
    answer({ text: 'PAGE MESSAGE 1', path: '/x.png' });
    await waitFor(() => expect(inserted).toEqual(['PAGE MESSAGE 1']));
    await waitFor(() => expect(screen.getByTestId('page-markup-info').textContent).toContain('you kept marking while it was going'));
    expect(screen.getByTestId('page-markup')).toBeTruthy(); // still open
    pens(2);
  });

  it('a picture the server lost (CodeWorks restarted): the window puts its copy back, then sends again with the new token', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    handler = (p, o) => {
      if (p === '/api/browser/markup/send' && (o.body as FormData).get('token') === 't1') throw new ApiError(409, "That page's picture is gone (CodeWorks restarted, or it was long ago). Press Mark up again.", 'gone');
      if (p === '/api/browser/markup/refreeze') return { token: 'fresh', width: 800, height: 600, url: 'http://localhost:5173/proposal', title: 'Proposal', place: { n: 1, of: 3 } };
      return orig(p, o);
    };
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(inserted).toEqual(['PAGE MESSAGE 2']));
    expect(calls.map((x) => x.path).filter((p) => p.startsWith('/api/browser/markup/') && !p.includes('/picture?'))).toEqual([
      '/api/browser/markup/freeze', '/api/browser/markup/send', '/api/browser/markup/refreeze', '/api/browser/markup/send',
    ]);
    const re = calls.find((x) => x.path === '/api/browser/markup/refreeze')!.body as FormData;
    expect(Object.fromEntries([...re.entries()].filter(([k]) => k !== 'file'))).toEqual({ session: 'S1', win: 'W1', url: 'http://localhost:5173/proposal', title: 'Proposal', place: JSON.stringify({ n: 1, of: 3 }) });
    expect(re.get('file')).toBeInstanceOf(Blob);
    expect(formOf(1)).toMatchObject({ token: 'fresh' });
  });

  it('Next page after a restart: the picture is put back, the server is told which page it was, and a page opened again from its top is said plainly', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    first.unmount();
    render(view());
    showAgain();
    await canvasOf();
    const orig = handler;
    handler = (p, o) => {
      if (p === '/api/browser/markup/send' && (o.body as FormData).get('token') === 't1') throw new ApiError(409, 'gone', 'gone');
      if (p === '/api/browser/markup/refreeze') return { token: 'fresh', width: 800, height: 600, url: 'http://localhost:5173/proposal', title: 'Proposal', place: { n: 1, of: 3 } };
      if (p === '/api/browser/markup/next') return { moved: 'picture', reopened: true };
      return orig(p, o);
    };
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-info').textContent).toContain('CodeWorks had restarted, so the browser opened this page again from its top. Check that this is the page you want to mark.'));
    const next = calls.find((x) => x.path === '/api/browser/markup/next')!.body as Record<string, unknown>;
    expect(next).toMatchObject({ session: 'S1', win: 'W1', url: 'http://localhost:5173/proposal', place: { n: 1, of: 3 } });
    expect(inserted).toEqual(['PAGE MESSAGE 2']);
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent'));
  });

  it('Next page that cannot reach CodeWorks after its page went: the page is not sent twice when it goes through', async () => {
    useApp.setState({ connected: false });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    let down = true;
    handler = (p, o) => { if (p === '/api/browser/markup/next' && down) throw netError(); return orig(p, o); };
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-queued')).toBeTruthy());
    expect(sends()).toHaveLength(1);
    expect(inserted).toEqual(['PAGE MESSAGE 1']);
    down = false;
    act(() => useApp.setState({ connected: true }));
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent'));
    expect(sends()).toHaveLength(1); // the page went once
    expect(inserted).toEqual(['PAGE MESSAGE 1']);
  });
});

describe.skipIf(!reactDevBuild)('Browser window: the page is opened again when the browser comes back blank', () => {
  const goes = (ws: FakeWs) => ws.sent.filter((m) => m.t === 'go');

  it('a dropped connection that comes back to a blank tab opens the address the window showed, once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(view());
      const ws = ready('http://localhost:5173/proposal#top');
      expect(goes(ws)).toEqual([]); // the first connection never does
      act(() => ws.onclose?.({ code: 1006, reason: '' }));
      act(() => { vi.advanceTimersByTime(1500); });
      const again = FakeWs.all[1];
      again.open();
      expect(goes(again)).toEqual([]);
      again.msg({ t: 'nav', url: 'about:blank', title: '' }); // CodeWorks restarted: its browser is new, and blank
      expect(goes(again)).toEqual([{ t: 'go', url: 'http://localhost:5173/proposal#top' }]);
      again.msg({ t: 'nav', url: 'about:blank', title: '' });
      expect(goes(again)).toHaveLength(1); // once
      again.msg({ t: 'nav', url: 'http://localhost:5173/proposal#top', title: 'Proposal' });
    } finally { vi.useRealTimers(); }
  });

  it('a dropped connection that finds its page still open does nothing; neither does a window that never showed a page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(view());
      const ws = ready('http://localhost:5173/proposal');
      act(() => ws.onclose?.({ code: 1006, reason: '' }));
      act(() => { vi.advanceTimersByTime(1500); });
      const again = FakeWs.all[1];
      again.open();
      again.msg({ t: 'nav', url: 'http://localhost:5173/proposal', title: 'Proposal' });
      expect(goes(again)).toEqual([]);
      // A window that showed nothing before the drop has nothing to open again.
      cleanup();
      FakeWs.all = [];
      sessionStorage.clear();
      render(view());
      const fresh = FakeWs.all[0];
      fresh.open();
      fresh.msg({ t: 'nav', url: 'about:blank', title: '' });
      act(() => fresh.onclose?.({ code: 1006, reason: '' }));
      act(() => { vi.advanceTimersByTime(1500); });
      FakeWs.all[1].open();
      FakeWs.all[1].msg({ t: 'nav', url: 'about:blank', title: '' });
      expect(goes(FakeWs.all[1])).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it('CodeWorks\' own page reloaded while CodeWorks was down: the address the window showed before is still known, and opened again once the browser is back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const first = render(view());
      ready('http://localhost:5173/proposal#top');
      first.unmount(); // the page reloads
      FakeWs.all = [];
      render(view());
      const down = FakeWs.all[0];
      act(() => down.onclose?.({ code: 1006, reason: '' })); // CodeWorks is down: this connection never opens
      act(() => { vi.advanceTimersByTime(1500); });
      const back = FakeWs.all[1];
      back.open();
      back.msg({ t: 'nav', url: 'about:blank', title: '' });
      expect(goes(back)).toEqual([{ t: 'go', url: 'http://localhost:5173/proposal#top' }]);
    } finally { vi.useRealTimers(); }
  });

  it('a blank tab on the first connection is left alone (a new window)', () => {
    render(view());
    const ws = FakeWs.all[0];
    ws.open();
    ws.msg({ t: 'nav', url: 'about:blank', title: '' });
    expect(goes(ws)).toEqual([]);
  });
});

// The review of the restart fix: nothing marked is ever dropped or sent twice, whichever way the window, CodeWorks or the
// connection goes.
describe.skipIf(!reactDevBuild)('Mark up: marks and pages are never lost or doubled', () => {
  const lastWs = () => FakeWs.all[FakeWs.all.length - 1];
  const showAgain = (url = 'http://localhost:5173/proposal') => { const ws = lastWs(); ws.open(); ws.msg({ t: 'nav', url, title: 'Proposal' }); return ws; };
  const pens = (n: number) => expect(screen.getByTestId('page-markup-status').textContent).toContain(`${n} pen`);
  const netError = () => new TypeError('Failed to fetch');
  const nexts = () => calls.filter((c) => c.path === '/api/browser/markup/next');
  /** A request that never answers until it is aborted, as fetch does. */
  const hangs = (signal?: AbortSignal) => new Promise((_, rej) => signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));

  beforeEach(() => { useApp.setState({ connected: true }); });
  afterEach(() => { useApp.setState({ connected: false }); vi.useRealTimers(); });

  it('marks drawn while Next page waits for CodeWorks are sent before the page moves on, and the move happens once', async () => {
    useApp.setState({ connected: false });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    stroke(c, [10, 10], [50, 50]);
    const orig = handler;
    let down = true;
    handler = (p, o) => { if (p === '/api/browser/markup/next' && down) throw netError(); return orig(p, o); };
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-queued')).toBeTruthy());
    expect(inserted).toEqual(['PAGE MESSAGE 1']); // page 1 went; the move is waiting
    tool('note'); click(c, 300, 300); typeNote('added after the page went');
    down = false;
    act(() => useApp.setState({ connected: true }));
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 2 sent'));
    expect(sends()).toHaveLength(2);
    expect(formOf(1)).toMatchObject({ notes: JSON.stringify([{ n: 1, text: 'added after the page went' }]), sheet: '1' });
    expect(inserted).toHaveLength(2);
    // The move was asked for twice with one id: CodeWorks moves once.
    const ids = nexts().map((n) => (n.body as { id: string }).id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
    expect(burned[1].notes[0].text).toBe('added after the page went');
  });

  it('marks drawn while the move is under way belong to the page just left: they are sent, then the next page is taken', async () => {
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    stroke(c, [10, 10], [50, 50]);
    const orig = handler;
    let answer: (v: unknown) => void = () => undefined;
    handler = (p, o) => (p === '/api/browser/markup/next' ? new Promise((res) => { answer = res; }) : orig(p, o));
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(nexts()).toHaveLength(1));
    tool('note'); click(c, 300, 300); typeNote('drawn while it moved');
    answer({ moved: 'picture' });
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 2 sent'));
    expect(sends()).toHaveLength(2);
    expect(formOf(1).notes).toBe(JSON.stringify([{ n: 1, text: 'drawn while it moved' }]));
    expect(nexts()).toHaveLength(1); // moved once
    expect(freezes).toBe(2);
  });

  it('the window going away in the middle of a send (a switch of worksheet): the send is given up, and the window that opens again asks with the same id, so the page is saved once', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    let hang = true;
    handler = (p, o) => (p === '/api/browser/markup/send' && hang ? hangs((o as { signal?: AbortSignal }).signal) : orig(p, o));
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(sends()).toHaveLength(1));
    first.unmount();
    hang = false;
    render(view());
    showAgain();
    await canvasOf();
    pens(1); // the marks are still there
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(inserted).toHaveLength(1));
    expect(sends()).toHaveLength(2);
    expect(formOf(1).id).toBe(formOf(0).id); // the server answers a repeat of an id with the first answer
    expect(inserted).toHaveLength(1);
  });

  it('the window going away in the middle of Next page: the move keeps its id, so the window that opens again does not move the tab a second time', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    let hang = true;
    handler = (p, o) => (p === '/api/browser/markup/next' && hang ? hangs((o as { signal?: AbortSignal }).signal) : orig(p, o));
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(nexts()).toHaveLength(1));
    expect(inserted).toEqual(['PAGE MESSAGE 1']);
    first.unmount();
    hang = false;
    render(view());
    showAgain();
    await canvasOf();
    // The page had gone before the window did: it is not marked again, and the move asked for again carries the first id.
    expect(sends()).toHaveLength(1);
    expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 1 of 3 · 1 sent');
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent'));
    expect((nexts()[1].body as { id: string }).id).toBe((nexts()[0].body as { id: string }).id);
    expect(sends()).toHaveLength(1);
  });

  it('the tab had already moved on when the window went away: the window that opens again takes the next page, not a second move', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    let answer: (v: unknown) => void = () => undefined;
    handler = (p, o) => (p === '/api/browser/markup/next' ? new Promise((res) => { answer = res; }) : orig(p, o));
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(nexts()).toHaveLength(1));
    // The answer lands, and the window goes before the new picture is taken (a deploy, a switch of worksheet).
    let freezeAsked = false;
    handler = (p, o) => (p === '/api/browser/markup/freeze' ? new Promise(() => { freezeAsked = true; }) : orig(p, o));
    answer({ moved: 'picture' });
    await waitFor(() => expect(freezeAsked).toBe(true));
    first.unmount();
    handler = orig;
    render(view());
    showAgain();
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent'));
    expect(nexts()).toHaveLength(1); // the tab moved once
  });

  it('CodeWorks says the browser is starting again (no tab yet): the page waits and its picture is kept; a page that cannot be opened again keeps it too', async () => {
    useApp.setState({ connected: false });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    let answers: Array<() => unknown> = [
      () => { throw new ApiError(503, 'The browser is starting again; the page moves on as soon as it is ready.', 'starting'); },
    ];
    handler = (p, o) => (p === '/api/browser/markup/next' && answers.length ? answers.shift()!() : orig(p, o));
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-queued')).toBeTruthy());
    expect(screen.getByTestId('page-markup-canvas')).toBeTruthy(); // the picture is not dropped
    act(() => useApp.setState({ connected: true }));
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toBe('Page 2 of 3 · 1 sent'));
    // A page that could not be opened again: the reason, nothing moved, and the picture is still there.
    answers = [() => { throw new ApiError(409, "The browser couldn't open that page again, so nothing moved.", 'reopen'); }];
    stroke(await canvasOf(), [10, 10], [50, 50]);
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByText("The browser couldn't open that page again, so nothing moved.")).toBeTruthy());
    expect(screen.getByTestId('page-markup-canvas')).toBeTruthy();
    expect(screen.queryByTestId('page-markup-queued')).toBeNull();
  });

  it('a message the box refused is kept with the markup: a reload does not lose it, and it is tried again when the window opens and when CodeWorks is back', async () => {
    boxRefuses = true;
    handler = ((orig) => (p: string, o: { body?: unknown }) => {
      if (p.startsWith('/api/sessions/')) throw new ApiError(409, 'Claude is asking you something');
      return orig(p, o);
    })(handler);
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(screen.getByTestId('page-markup-unsent').textContent).toContain('Claude is asking you something'));
    first.unmount();
    render(view());
    showAgain();
    await canvasOf();
    expect(screen.getByTestId('page-markup-unsent').textContent).toContain('Claude is asking you something'); // still waiting for the box
    boxRefuses = false;
    act(() => useApp.setState({ connected: false }));
    act(() => useApp.setState({ connected: true }));
    await waitFor(() => expect(inserted).toEqual(['PAGE MESSAGE 1']));
    expect(screen.queryByTestId('page-markup-unsent')).toBeNull();
    expect(screen.getByTestId('page-markup-status').textContent).toContain('1 sent');
  });

  it('a browser that cannot keep the markup (storage full or blocked) says so plainly; the memory copy and drawing go on', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('QuotaExceededError'); } });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    expect((await screen.findByTestId('page-markup-save-warning', {}, { timeout: 3000 })).textContent).toContain("can't be saved in this browser");
    stroke(await canvasOf(), [60, 60], [90, 90]);
    pens(2);
  });

  it('a Preview window Mark up request that arrives while marks were left half done does not throw them away: Mark up opens on them and the request is told to wait', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    first.unmount();
    render(view());
    const ws = showAgain('http://localhost:5173/proposal');
    act(() => useBrowserRequest.getState().open({ sessionId: 'S1', url: 'http://localhost:4000/other', pick: false, markup: true }));
    await waitFor(() => expect(screen.getByText(/Mark up is open in this window: close it first/)).toBeTruthy());
    expect(ws.sent.some((m) => m.t === 'go')).toBe(false);
    pens(1);
  });
});

// Round 3 of the review: a window that went away or was cancelled sends nothing more, however far along it was.
describe.skipIf(!reactDevBuild)('Mark up: a gone or cancelled window does nothing more', () => {
  const lastWs = () => FakeWs.all[FakeWs.all.length - 1];
  const showAgain = (url = 'http://localhost:5173/proposal') => { const ws = lastWs(); ws.open(); ws.msg({ t: 'nav', url, title: 'Proposal' }); return ws; };
  const pens = (n: number) => expect(screen.getByTestId('page-markup-status').textContent).toContain(`${n} pen`);
  const netError = () => new TypeError('Failed to fetch');
  const nexts = () => calls.filter((c) => c.path === '/api/browser/markup/next');
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

  beforeEach(() => { useApp.setState({ connected: true }); });
  afterEach(() => { burnGate = null; boxGate = null; useApp.setState({ connected: false }); vi.useRealTimers(); });

  it('the window going away while the picture is being made: that send never goes out, and the window that opens again sends the page once', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    let release: () => void = () => undefined;
    burnGate = new Promise<void>((res) => { release = res; });
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(burned).toHaveLength(1));
    first.unmount(); // a switch of worksheet, while the marked picture is still being drawn
    release(); burnGate = null;
    await flush();
    expect(sends()).toHaveLength(0); // the old window did not send
    render(view());
    showAgain();
    await canvasOf();
    pens(1);
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(inserted).toHaveLength(1));
    await flush();
    expect(sends()).toHaveLength(1); // once
  });

  it('the window going away between the send and the move: the move is not made by the old window, and not twice by the new one', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    let answer: (v: unknown) => void = () => undefined;
    handler = (p, o) => (p === '/api/browser/markup/send' ? new Promise((res) => { answer = res; }) : orig(p, o));
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(sends()).toHaveLength(1));
    first.unmount();
    answer({ text: 'PAGE MESSAGE 1', path: '/x.png' }); // the answer lands after the window has gone
    await flush();
    expect(nexts()).toHaveLength(0);
    handler = orig;
    render(view());
    showAgain();
    await canvasOf();
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-status').textContent).toContain('Page 2 of 3'));
    expect(nexts()).toHaveLength(1);
    expect(sends()).toHaveLength(2); // the page asked for again with its own id: the server saves it once (its answer is the first one)
    expect(formOf(1).id).toBe(formOf(0).id);
  });

  it('Cancel while a waiting page\'s picture is being made: nothing is sent after it', async () => {
    useApp.setState({ connected: false });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    let down = true;
    handler = (p, o) => { if (p === '/api/browser/markup/send' && down) throw netError(); return orig(p, o); };
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(screen.getByTestId('page-markup-queued')).toBeTruthy());
    expect(sends()).toHaveLength(1);
    // CodeWorks is back and the page tries again: its picture is being made when Cancel is pressed.
    let release: () => void = () => undefined;
    burnGate = new Promise<void>((res) => { release = res; });
    down = false;
    act(() => useApp.setState({ connected: true }));
    await waitFor(() => expect(burned).toHaveLength(2));
    fireEvent.click(screen.getByTestId('page-markup-queued-cancel'));
    release(); burnGate = null;
    await flush();
    expect(sends()).toHaveLength(1);
    expect(inserted).toEqual([]);
    pens(1); // the marks stayed
  });

  it('closing a markup that was left half done: a Preview window Pick or Mark up then goes through', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    first.unmount();
    render(view());
    const ws = showAgain();
    await canvasOf();
    fireEvent.keyDown(screen.getByTestId('page-markup'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('page-markup-close-unsent'));
    expect(screen.queryByTestId('page-markup')).toBeNull();
    act(() => useBrowserRequest.getState().open({ sessionId: 'S1', url: 'http://localhost:4000/other', pick: true }));
    await waitFor(() => expect(ws.sent.some((m) => m.t === 'go' && m.url === 'http://localhost:4000/other')).toBe(true));
    expect(screen.queryByText(/Mark up is open in this window/)).toBeNull();
  });

  it('a message kept for the box is put there once, however many things try at the same time (opening, reconnecting, Try again)', async () => {
    boxRefuses = true;
    handler = ((orig) => (p: string, o: { body?: unknown }) => {
      if (p.startsWith('/api/sessions/')) throw new ApiError(409, 'Claude is asking you something');
      return orig(p, o);
    })(handler);
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    fireEvent.click(screen.getByTestId('page-markup-send'));
    await waitFor(() => expect(screen.getByTestId('page-markup-unsent')).toBeTruthy());
    first.unmount();
    // The box takes messages again, but slowly; three things ask at once.
    boxRefuses = false;
    let release: () => void = () => undefined;
    boxGate = new Promise<void>((res) => { release = res; });
    render(view());
    showAgain();
    await canvasOf(); // opening: the first try
    act(() => useApp.setState({ connected: false }));
    act(() => useApp.setState({ connected: true })); // CodeWorks is back: the second
    fireEvent.click(screen.getByRole('button', { name: 'Try again' })); // Try again: the third
    release(); boxGate = null;
    await flush();
    expect(inserted).toEqual(['PAGE MESSAGE 1']);
  });

  it('a markup restored after the tab moved onto the last page, with marks still on the sheet: they go, and it ends as the last page (no extra page)', async () => {
    const first = render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    const c = await canvasOf();
    stroke(c, [10, 10], [50, 50]);
    const orig = handler;
    let answer: (v: unknown) => void = () => undefined;
    handler = (p, o) => (p === '/api/browser/markup/next' ? new Promise((res) => { answer = res; }) : orig(p, o));
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(nexts()).toHaveLength(1));
    stroke(c, [100, 100], [150, 150]); // marked again while the tab moved
    answer({ moved: 'last' });
    // The window goes away as the answer lands, before the second send gets anywhere.
    let hold: () => void = () => undefined;
    burnGate = new Promise<void>((res) => { hold = res; });
    await waitFor(() => expect(burned).toHaveLength(2));
    first.unmount();
    hold(); burnGate = null;
    handler = orig;
    render(view());
    showAgain();
    await canvasOf();
    pens(1);
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.queryByTestId('page-markup')).toBeNull());
    expect(screen.getByText(/That was the last page\. 2 marked pages are in the message box/)).toBeTruthy();
    expect(freezes).toBe(1); // no picture of the last page was taken again
    expect(nexts()).toHaveLength(1);
  });

  it('the browser has not started yet: the words say so, the picture is kept, and after a while it stops with a plain reason', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(view());
    ready();
    fireEvent.click(screen.getByTestId('page-markup-toggle'));
    stroke(await canvasOf(), [10, 10], [50, 50]);
    const orig = handler;
    handler = (p, o) => { if (p === '/api/browser/markup/next') throw new ApiError(503, 'The browser is starting again; the page moves on as soon as it is ready.', 'starting'); return orig(p, o); };
    fireEvent.click(screen.getByTestId('page-markup-next'));
    await waitFor(() => expect(screen.getByTestId('page-markup-queued').textContent).toContain("Waiting for the browser to start… this page moves on as soon as it's ready."));
    for (let i = 0; i < 25; i++) await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    await waitFor(() => expect(screen.getByText(/The browser hasn't started again, so the page didn't move on\. Your marks and the picture are kept/)).toBeTruthy());
    expect(screen.queryByTestId('page-markup-queued')).toBeNull();
    expect(screen.getByTestId('page-markup-canvas')).toBeTruthy();
    expect(inserted).toEqual(['PAGE MESSAGE 1']); // the page itself went
  });
});
