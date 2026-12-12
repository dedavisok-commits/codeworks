import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet, ViewKind } from '../workbook';
import { MS, PROTOCOL, type ScreenMsg, type ScreenNo } from './protocol';
import { fakeChannel, fakeLocks, installLocks, restoreProps, settle, stubProp, type FakeWindow } from './testkit';

const L = (...cols: ViewKind[][]): Layout => ({ cols: cols.map((vs, i) => ({ id: `c${i}`, size: 100 / cols.length, windows: vs.map((v, j) => ({ id: `${v}${i}${j}`, view: v, size: 100 / vs.length, scale: 1 })) })) });
const sheet = (sessionId: string, layout: Layout, extra: Partial<Sheet> = {}): Sheet => ({ sessionId, cwd: '/p', layout, ...extra });
const viewsOf = (l: Layout) => [...l.cols.flatMap((c) => c.windows), ...(l.floats ?? [])].map((w) => w.view);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

let ch: ReturnType<typeof fakeChannel>;
let locks: ReturnType<typeof fakeLocks>;
const stops: Array<() => void> = [];
const workbooks: Array<typeof import('../workbook')> = [];

/**
 * A fresh window `screen` (the page loading) with these worksheet tabs, running the registry and the router on the fake
 * channel. `join` (default) makes it take part, as it does once it holds its lock (main as the owner).
 */
async function boot(screen: ScreenNo, tabs: { sheets: Sheet[]; active: string | null }, { join = true } = {}) {
  vi.resetModules();
  vi.doMock('./protocol', async (orig) => ({ ...(await orig<typeof import('./protocol')>()), SCREEN: screen }));
  const bus = await import('./bus');
  const registry = await import('./registry');
  const route = await import('./route');
  const wb = await import('../workbook');
  const files = await import('../fileRequests');
  const boards = await import('../boardRequests');
  const browser = await import('../browserRequests');
  const nav = await import('../nav');
  const boxes = await import('../parts/boxOpen');
  workbooks.push(wb);
  installLocks(locks.client('me'));
  bus.setTransportForTest(ch.window('me'));
  wb.useWorkbook.setState(tabs);
  registry.useScreens.setState({ supported: true });
  stops.push(registry.startRegistry(), route.startRouter());
  if (join) registry.useScreens.setState({ joined: true, isOwner: screen === 1 });
  await settle();
  const sheetOf = (id: string) => wb.useWorkbook.getState().sheets.find((x) => x.sessionId === id)!;
  return { bus, registry, route, wb, files, boards, browser, nav, boxes, sheetOf, st: () => registry.useScreens.getState() };
}

/** Another window, screen n, open (it holds its lock) and showing this session with this layout. */
async function other(n: ScreenNo, sessionId: string | null, layout: Layout | null) {
  const w = ch.window(`s${n}`);
  await locks.hold(`s${n}`, n === 1 ? 'cw-owner' : `cw-screen-${n}`);
  w.send({ t: 'screen-state', screen: n, sessionId, layout });
  await settle();
  return w;
}

/** That window answers every route sent to it: yes, no, or per request. */
function answers(w: FakeWindow, n: ScreenNo, ok: boolean | ((m: Extract<ScreenMsg, { t: 'route' }>) => boolean)) {
  return w.listen((d) => {
    const m = d as ScreenMsg;
    if (m?.t === 'route' && m.to === n) w.send({ t: 'route-ack', id: m.id, ok: typeof ok === 'function' ? ok(m) : ok });
  });
}
/** The routes a window heard that were for it. */
const routesTo = (w: FakeWindow, n: ScreenNo) => w.heardOf('route').filter((m) => m.to === n);

beforeEach(() => {
  ch = fakeChannel();
  locks = fakeLocks();
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => json({ ok: true })));
});
afterEach(() => {
  for (const s of stops.splice(0)) s();
  for (const w of workbooks.splice(0)) w.flushSaves();
  installLocks(null);
  restoreProps();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock('./protocol');
});

describe('ensureView (the Workbook page\'s ensureWindow)', () => {
  it('a window of that kind here: brought to the front, nothing asked of the others, the request left for it', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation'], ['files']))], active: 'A' });
    const s2 = await other(2, 'A', L(['files']));
    answers(s2, 2, true);
    t.files.useFileRequest.getState().open({ cwd: '/p', path: '/p/a.ts' });
    await t.route.ensureView('files');
    await settle();
    expect(t.sheetOf('A').activeWin).toBe('files10');
    expect(s2.heardOf('route')).toEqual([]);
    expect(t.files.useFileRequest.getState().handled).toBe(0);
  });

  it('only another screen has one: it gets the waiting file request, which counts as taken here', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = await other(2, 'A', L(['files'])), s3 = await other(3, 'A', L(['files']));
    answers(s2, 2, true);
    answers(s3, 3, true);
    t.files.useFileRequest.getState().open({ cwd: '/p', path: '/p/a.ts', line: 7 });
    const { seq } = t.files.useFileRequest.getState().req!;
    await t.route.ensureView('files');
    expect(routesTo(s2, 2)).toEqual([{
      t: 'route', id: expect.any(String), from: 1, to: 2, sessionId: 'A', view: 'files', kind: 'focus', focus: { file: { cwd: '/p', path: '/p/a.ts', line: 7 } }, until: expect.any(Number), v: PROTOCOL,
    }]);
    expect(routesTo(s3, 3)).toEqual([]); // the first that took it was enough
    expect(t.files.useFileRequest.getState().handled).toBe(seq);
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation']); // nothing added here
  });

  it('carries a board request (with its capture) and a Browser page request for this session only', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = await other(2, 'A', L(['design', 'browser']));
    answers(s2, 2, true);
    const diagrams = await import('../diagramRequests');
    const s3 = await other(3, 'A', L(['flowchart']));
    answers(s3, 3, true);
    diagrams.useDiagramRequest.getState().open({ project: '/p', path: 'docs/diagrams/login.mmd' });
    const diagram = diagrams.useDiagramRequest.getState().req!.seq;
    await t.route.ensureView('flowchart');
    expect(routesTo(s3, 3)[0]).toMatchObject({ view: 'flowchart', focus: { diagram: { project: '/p', path: 'docs/diagrams/login.mmd' } } });
    expect(diagrams.useDiagramRequest.getState().handled).toBe(diagram);

    t.boards.useBoardRequest.getState().open({ project: '/p', name: 'home', capture: { html: '<p>' } });
    const board = t.boards.useBoardRequest.getState().req!.seq;
    await t.route.ensureView('design');
    expect(routesTo(s2, 2)[0]).toMatchObject({ view: 'design', focus: { board: { project: '/p', name: 'home', capture: { html: '<p>' } } } });
    expect(t.boards.useBoardRequest.getState().handled).toBe(board);

    t.browser.useBrowserRequest.getState().open({ sessionId: 'A', url: 'http://localhost:5173/', pick: true });
    const page = t.browser.useBrowserRequest.getState().req!.seq;
    await t.route.ensureView('browser');
    expect(routesTo(s2, 2)[1]).toMatchObject({ view: 'browser', focus: { browser: { sessionId: 'A', url: 'http://localhost:5173/', pick: true } } });
    expect(t.browser.useBrowserRequest.getState().handled).toBe(page);

    // A page request for another session isn't this one's to send: the window is only brought to the front there.
    t.browser.useBrowserRequest.getState().open({ sessionId: 'B', url: 'http://localhost:3000/', pick: false });
    await t.route.ensureView('browser');
    expect(routesTo(s2, 2)[2]).not.toHaveProperty('focus');
    expect(t.browser.useBrowserRequest.getState().handled).toBe(page);
    // Nothing waiting (an Error inbox, say): the window is only brought to the front.
    await t.route.ensureView('design');
    expect(routesTo(s2, 2)[3]).not.toHaveProperty('focus');
  });

  it('a request says until when this window still takes a yes: its wait, less the time the target needs to answer', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = await other(2, 'A', L(['files']));
    answers(s2, 2, true);
    await t.route.ensureView('files');
    expect(routesTo(s2, 2).map((m) => m.until)).toEqual([1_800_000_000_000 + MS.routeAck - 300]);
  });

  it('no answer in time: a window is added here, and the request waits for it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = await other(2, 'A', L(['files']));
    t.files.useFileRequest.getState().open({ cwd: '/p', path: '/p/a.ts' });
    let done = false;
    const p = t.route.ensureView('files').then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(MS.routeAck - 1);
    expect(done).toBe(false);
    expect(routesTo(s2, 2)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    const l = t.sheetOf('A').layout;
    expect(viewsOf(l)).toEqual(['conversation', 'files']);
    expect(l.floats?.[0].view).toBe('files');
    expect(t.sheetOf('A').activeWin).toBe(l.floats?.[0].id);
    expect(t.files.useFileRequest.getState().handled).toBe(0); // the new Files window here takes it
  });

  it('a screen that says no: the next one is asked; when none takes it, it is added here', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = await other(2, 'A', L(['errors'])), s3 = await other(3, 'A', L(['errors']));
    answers(s2, 2, false);
    const yes3 = answers(s3, 3, true);
    await t.route.ensureView('errors');
    expect([routesTo(s2, 2).length, routesTo(s3, 3).length]).toEqual([1, 1]);
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation']);
    yes3();
    answers(s3, 3, false);
    await t.route.ensureView('errors');
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'errors']);
  });

  it('a window of that kind added here while the others were asked: brought to the front, not a second one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    await other(2, 'A', L(['notepad']));
    const p = t.route.ensureView('notepad');
    await settle();
    const added = t.wb.addWindowTo('A', 'notepad');
    t.wb.useWorkbook.getState().setActiveWin('A', 'conversation00');
    await vi.advanceTimersByTimeAsync(MS.routeAck);
    await p;
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'notepad']);
    expect(t.sheetOf('A').activeWin).toBe(added);
  });

  it('not taking part (a second main window): nothing is asked, it is added here as before', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' }, { join: false });
    const s2 = ch.window('s2');
    t.registry.useScreens.setState({ entries: { 2: { screen: 2, sessionId: 'A', layout: L(['files']) } } });
    await t.route.ensureView('files');
    expect(s2.heard).toEqual([]);
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'files']);
  });

  it('no worksheet here: nothing happens; with no tab picked it is the first one (what the Workbook page shows)', async () => {
    const t = await boot(1, { sheets: [], active: null });
    await t.route.ensureView('files');
    expect(t.wb.useWorkbook.getState().sheets).toEqual([]);
    t.wb.useWorkbook.setState({ sheets: [sheet('A', L(['conversation'])), sheet('B', L(['conversation']))], active: null });
    await t.route.ensureView('todo');
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'todo']);
    expect(viewsOf(t.sheetOf('B').layout)).toEqual(['conversation']);
  });
});

describe('insertElsewhere (message-box text for a Conversation window on another screen)', () => {
  it('goes to the window showing that session with a Conversation window; null when none takes it', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['files']))], active: 'A' });
    const s2 = await other(2, 'A', L(['conversation']));
    await other(3, 'B', L(['conversation']));
    const yes = answers(s2, 2, true);
    expect(await t.route.insertElsewhere('A', '/p/.codeworks/uploads/x.png ')).toBe(2);
    expect(routesTo(s2, 2)).toEqual([{ t: 'route', id: expect.any(String), from: 1, to: 2, sessionId: 'A', view: 'conversation', kind: 'insert', text: '/p/.codeworks/uploads/x.png ', until: expect.any(Number), v: PROTOCOL }]);
    // No window shows session C: nobody is asked (Screen 3 shows B).
    expect(await t.route.insertElsewhere('C', 'x')).toBeNull();
    expect(ch.all.filter((x) => (x.m as ScreenMsg).t === 'route')).toHaveLength(1);
    yes();
    answers(s2, 2, false);
    expect(await t.route.insertElsewhere('A', 'again')).toBeNull();
  });

  it('not taking part: null, nothing asked', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['files']))], active: 'A' }, { join: false });
    t.registry.useScreens.setState({ entries: { 2: { screen: 2, sessionId: 'A', layout: L(['conversation']) } } });
    expect(await t.route.insertElsewhere('A', 'x')).toBeNull();
    expect(ch.all.filter((x) => (x.m as ScreenMsg).t === 'route')).toEqual([]);
  });
});

describe('taking requests here (startRouter)', () => {
  const focus = (extra: Record<string, unknown>) => ({ t: 'route', id: 'r1', from: 1, to: 2, sessionId: 'A', view: 'files', kind: 'focus', ...extra });

  it('a focus for the session showing here: its request opens here, the window comes to the front, and it says yes', async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['conversation'], ['files', 'design', 'browser']))], active: 'A' });
    const main = ch.window('main');
    main.send(focus({ focus: { file: { cwd: '/p', path: '/p/x.ts', line: 3 } } }));
    await settle();
    expect(t.files.useFileRequest.getState().req).toEqual({ cwd: '/p', path: '/p/x.ts', line: 3, seq: expect.any(Number) });
    expect(t.sheetOf('A').activeWin).toBe('files10');
    expect(main.heardOf('route-ack')).toEqual([{ t: 'route-ack', id: 'r1', ok: true, v: PROTOCOL }]);
    expect(t.nav.useNav.getState().route.page).toBe('home'); // a screen has no pages

    main.send(focus({ id: 'r2', view: 'design', focus: { board: { project: '/p', name: 'home', capture: { n: 1 } } } }));
    main.send(focus({ id: 'r3', view: 'browser', focus: { browser: { sessionId: 'A', url: 'http://localhost:5173/', pick: true } } }));
    await settle();
    expect(t.boards.useBoardRequest.getState().req).toEqual({ project: '/p', name: 'home', capture: { n: 1 }, seq: expect.any(Number) });
    expect(t.browser.useBrowserRequest.getState().req).toEqual({ sessionId: 'A', url: 'http://localhost:5173/', pick: true, seq: expect.any(Number) });
    expect(t.sheetOf('A').activeWin).toBe('browser12');
    // A request that isn't for that kind of window, or junk, isn't opened; the window still comes to the front.
    main.send(focus({ id: 'r4', focus: { board: { project: '/p', name: 'other' } } }));
    main.send(focus({ id: 'r5', focus: { file: { cwd: 5, path: '/p/y.ts' } } }));
    main.send(focus({ id: 'r6', focus: 'junk' }));
    main.send(focus({ id: 'r7', view: 'design', focus: { file: { cwd: '/p', path: '/p/z.ts' } } }));
    await settle();
    expect(t.boards.useBoardRequest.getState().req?.name).toBe('home');
    expect(t.files.useFileRequest.getState().req?.path).toBe('/p/x.ts');
    // A page to open without Pick stays without it.
    main.send(focus({ id: 'r8', view: 'browser', focus: { browser: { sessionId: 'A', url: 'http://localhost:3000/', pick: false } } }));
    await settle();
    expect(t.browser.useBrowserRequest.getState().req).toMatchObject({ url: 'http://localhost:3000/', pick: false });
    expect(main.heardOf('route-ack').map((a) => [a.id, a.ok])).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'].map((id) => [id, true]));
  });

  it('main takes it too, and shows its Sessions page', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation', 'errors']))], active: 'A' });
    const s2 = ch.window('s2');
    s2.send(focus({ from: 2, to: 1, view: 'errors' }));
    await settle();
    expect(s2.heardOf('route-ack')).toEqual([{ t: 'route-ack', id: 'r1', ok: true, v: PROTOCOL }]);
    expect(t.sheetOf('A').activeWin).toBe('errors01');
    expect(t.nav.useNav.getState().route.page).toBe('sessions');
  });

  it("says no when that kind of window isn't here, the session isn't the one showing, or the request makes no sense", async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['conversation', 'files'])), sheet('B', L(['terminal']))], active: 'A' });
    const main = ch.window('main');
    const no = [
      focus({ id: 'n1', view: 'terminal' }), // B has one, but B isn't showing
      focus({ id: 'n2', sessionId: 'B', view: 'terminal' }),
      focus({ id: 'n3', view: 'constructor' }),
      focus({ id: 'n4', sessionId: 5 }),
      focus({ id: 'n5', kind: 'other' }),
      focus({ id: 'n6', kind: 'insert', text: 'x' }), // an insert goes to a Conversation window only
      focus({ id: 'n7', view: 'conversation', kind: 'insert', text: 5 }),
    ];
    for (const m of no) main.send(m);
    await settle();
    expect(main.heardOf('route-ack').map((a) => [a.id, a.ok])).toEqual(no.map((m) => [m.id, false]));
    expect(t.sheetOf('A').activeWin).toBeUndefined();
    expect(t.files.useFileRequest.getState().req).toBeNull();
    // Not for this window, or no id to answer: no answer at all.
    main.send(focus({ id: 'x1', to: 3 }));
    main.send(focus({ id: undefined }));
    await settle();
    expect(main.heardOf('route-ack')).toHaveLength(no.length);
  });

  it('an insert: the message box here hears cw-insert, only for the session showing with a Conversation window', async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['conversation'])), sheet('B', L(['conversation']))], active: 'A' });
    const main = ch.window('main');
    const heard: unknown[] = [];
    const h = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener('cw-insert', h);
    const close = t.boxes.listenForInserts('A'); // its Conversation window's message box is open
    try {
      main.send({ t: 'route', id: 'i1', from: 1, to: 2, sessionId: 'A', view: 'conversation', kind: 'insert', text: 'hello ' });
      main.send({ t: 'route', id: 'i2', from: 1, to: 2, sessionId: 'B', view: 'conversation', kind: 'insert', text: 'not showing' });
      await settle();
      t.wb.useWorkbook.getState().update('A', () => L(['files']));
      main.send({ t: 'route', id: 'i3', from: 1, to: 2, sessionId: 'A', view: 'conversation', kind: 'insert', text: 'no box' });
      await settle();
    } finally { window.removeEventListener('cw-insert', h); close(); }
    expect(heard).toEqual([{ sessionId: 'A', text: 'hello ' }]);
    expect(main.heardOf('route-ack').map((a) => [a.id, a.ok])).toEqual([['i1', true], ['i2', false], ['i3', false]]);
  });

  it('an insert while its message box is not open here (not mounted yet, or not running in CodeWorks): no, so the sender keeps the text', async () => {
    await boot(2, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const main = ch.window('main');
    const heard: unknown[] = [];
    const h = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener('cw-insert', h);
    try {
      main.send({ t: 'route', id: 'p1', from: 1, to: 2, sessionId: 'A', view: 'conversation', kind: 'insert', text: 'lost? ' });
      await settle();
    } finally { window.removeEventListener('cw-insert', h); }
    expect(heard).toEqual([]);
    expect(main.heardOf('route-ack').map((a) => [a.id, a.ok])).toEqual([['p1', false]]);
  });

  it('a screen nobody can see (minimised, or covered) says no to a focus, so the window shows where the owner is; message-box text still goes in', async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['files', 'conversation']))], active: 'A' });
    t.boxes.listenForInserts('A');
    const main = ch.window('main');
    const heard: unknown[] = [];
    const h = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener('cw-insert', h);
    try {
      stubProp(document, 'visibilityState', 'hidden');
      main.send(focus({ focus: { file: { cwd: '/p', path: '/p/a.ts' } } }));
      main.send({ t: 'route', id: 'i1', from: 1, to: 2, sessionId: 'A', view: 'conversation', kind: 'insert', text: 'kept in the draft ' });
      await settle();
      expect(main.heardOf('route-ack').map((a) => [a.id, a.ok])).toEqual([['r1', false], ['i1', true]]);
      expect(t.files.useFileRequest.getState().req).toBeNull();
      expect(t.sheetOf('A').activeWin).toBeUndefined();
      expect(heard).toEqual([{ sessionId: 'A', text: 'kept in the draft ' }]);
      // Showing again: it takes it.
      stubProp(document, 'visibilityState', 'visible');
      main.send(focus({ id: 'r2', focus: { file: { cwd: '/p', path: '/p/a.ts' } } }));
      await settle();
    } finally { window.removeEventListener('cw-insert', h); }
    expect(main.heardOf('route-ack').map((a) => [a.id, a.ok])).toEqual([['r1', false], ['i1', true], ['r2', true]]);
    expect(t.files.useFileRequest.getState().req).toMatchObject({ path: '/p/a.ts' });
    expect(t.sheetOf('A').activeWin).toBe('files00');
  });

  it('says no to a request the sender has given up on by now (its until has passed): nothing opened, no text put in', async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['files', 'conversation']))], active: 'A' });
    t.boxes.listenForInserts('A');
    const main = ch.window('main');
    const heard: unknown[] = [];
    const h = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener('cw-insert', h);
    try {
      main.send(focus({ id: 'late1', until: Date.now() - 1, focus: { file: { cwd: '/p', path: '/p/a.ts' } } }));
      main.send({ t: 'route', id: 'late2', from: 1, to: 2, sessionId: 'A', view: 'conversation', kind: 'insert', text: 'twice? ', until: Date.now() - 1 });
      await settle();
      expect(heard).toEqual([]);
      // In time; or no time it can use (an older build sends none): taken.
      main.send({ t: 'route', id: 'soon', from: 1, to: 2, sessionId: 'A', view: 'conversation', kind: 'insert', text: 'once ', until: Date.now() + 1_000 });
      main.send(focus({ id: 'junk', until: 'later' }));
      await settle();
    } finally { window.removeEventListener('cw-insert', h); }
    expect(main.heardOf('route-ack').map((a) => [a.id, a.ok])).toEqual([['late1', false], ['late2', false], ['soon', true], ['junk', true]]);
    expect(t.files.useFileRequest.getState().req).toBeNull();
    expect(heard).toEqual([{ sessionId: 'A', text: 'once ' }]);
  });

  it('not taking part (a second copy of a screen): no answer', async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['files']))], active: 'A' });
    t.registry.useScreens.setState({ duplicate: true });
    const main = ch.window('main');
    main.send(focus({}));
    await settle();
    expect(main.heardOf('route-ack')).toEqual([]);
    expect(t.files.useFileRequest.getState().req).toBeNull();
  });
});

describe('main and a screen, both real', () => {
  it("a file link in main opens in Screen 2's Files window; message-box text reaches Screen 2's Conversation window", async () => {
    const tabs = { sheets: [sheet('A', L(['terminal']))], active: 'A' };
    const main = await boot(1, tabs);
    const s2 = await boot(2, { sheets: [sheet('A', L(['files', 'conversation']))], active: 'A' });
    s2.boxes.listenForInserts('A');
    s2.bus.post({ t: 'screen-hello', screen: 2 }); // main answers with what it shows
    await settle();
    expect(main.registry.viewOnScreens('A', 'files')).toEqual([2]);
    expect(s2.registry.viewOnScreens('A', 'terminal')).toEqual([1]);

    main.files.useFileRequest.getState().open({ cwd: '/p', path: '/p/src/app.ts', line: 12 });
    await main.route.ensureView('files');
    expect(s2.files.useFileRequest.getState().req).toMatchObject({ cwd: '/p', path: '/p/src/app.ts', line: 12 });
    expect(s2.sheetOf('A').activeWin).toBe('files00');
    expect(main.files.useFileRequest.getState().handled).toBe(main.files.useFileRequest.getState().req!.seq);
    expect(viewsOf(main.sheetOf('A').layout)).toEqual(['terminal']);

    const heard: unknown[] = [];
    const h = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener('cw-insert', h);
    try { expect(await main.route.insertElsewhere('A', '/p/shot.png ')).toBe(2); } finally { window.removeEventListener('cw-insert', h); }
    expect(heard).toEqual([{ sessionId: 'A', text: '/p/shot.png ' }]);

    // And back: the screen's request for a Terminal window goes to main, which shows its Sessions page.
    await s2.route.ensureView('terminal');
    expect(main.sheetOf('A').activeWin).toBe('terminal00');
    expect(main.nav.useNav.getState().route.page).toBe('sessions');
  });
});
