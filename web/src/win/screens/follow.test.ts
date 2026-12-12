import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet, ViewKind } from '../workbook';
import { MS, PROTOCOL, type FollowSheet } from './protocol';
import { reconcile } from './follow';
import { fakeChannel, fakeLocks, installLocks, restoreProps, settle, stubProp, type FakeWindow } from './testkit';

const L = (...cols: ViewKind[][]): Layout => ({ cols: cols.map((vs, i) => ({ id: `c${i}`, size: 100 / cols.length, windows: vs.map((v, j) => ({ id: `${v}${i}${j}`, view: v, size: 100 / vs.length, scale: 1 })) })) });
const sheet = (sessionId: string, layout: Layout, extra: Partial<Sheet> = {}): Sheet => ({ sessionId, cwd: '/p', layout, ...extra });
const F = (sessionId: string, tmux?: string, extra: Partial<FollowSheet> = {}): FollowSheet => ({ sessionId, tmux, cwd: '/p', interview: false, conversation: true, ...extra });
const viewsOf = (l: Layout) => [...l.cols.flatMap((c) => c.windows), ...(l.floats ?? [])].map((w) => w.view);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('reconcile (main\'s tabs against this screen\'s worksheets)', () => {
  it('keeps what main still has (with its tmux), re-points a /clear (same pane, new id), drops the rest', () => {
    expect(reconcile(
      [{ sessionId: 'A', tmux: 'cw-1' }, { sessionId: 'B', tmux: 'cw-2' }, { sessionId: 'C', tmux: 'cw-3' }, { sessionId: 'D' }],
      [F('A', 'cw-1b'), F('B2', 'cw-2'), F('E', 'cw-5')],
    )).toEqual({ keep: [{ sessionId: 'A', tmux: 'cw-1b' }], repoint: [{ from: 'B', to: 'B2', tmux: 'cw-2' }], drop: ['C', 'D'] });
  });

  it('re-points one worksheet per new id, never onto one this screen already has; a tab without tmux keeps its own', () => {
    expect(reconcile([{ sessionId: 'A', tmux: 't1' }, { sessionId: 'B', tmux: 't1' }], [F('C', 't1')])).toEqual({ keep: [], repoint: [{ from: 'A', to: 'C', tmux: 't1' }], drop: ['B'] });
    expect(reconcile([{ sessionId: 'A', tmux: 't1' }, { sessionId: 'C', tmux: 't9' }], [F('C', 't1')])).toEqual({ keep: [{ sessionId: 'C', tmux: 't1' }], repoint: [], drop: ['A'] });
    expect(reconcile([{ sessionId: 'A', tmux: 't1' }], [F('A')])).toEqual({ keep: [{ sessionId: 'A', tmux: 't1' }], repoint: [], drop: [] });
    expect(reconcile([{ sessionId: 'A' }], [F('B')])).toEqual({ keep: [], repoint: [], drop: ['A'] });
    expect(reconcile([{ sessionId: 'A', tmux: 't1' }], [])).toEqual({ keep: [], repoint: [], drop: ['A'] });
    expect(reconcile([], [F('A', 't1')])).toEqual({ keep: [], repoint: [], drop: [] });
  });
});

let ch: ReturnType<typeof fakeChannel>;
let locks: ReturnType<typeof fakeLocks>;
const stops: Array<() => void> = [];
const workbooks: Array<typeof import('../workbook')> = [];
let gate: Promise<void> | null = null;
/** Holds the answer to layout saves (PUT) while set. */
let putGate: Promise<void> | null = null;
const gets: string[] = [];
const puts: Array<Record<string, unknown>> = [];
/** What GET /api/layouts answers for a folder (this screen's saved row). */
let rows: Record<string, Layout> = {};

/** A fresh Screen 2 (the page loading) on the fake channel; the test plays main. `start: false` leaves starting to it. */
async function boot({ start = true } = {}) {
  vi.resetModules();
  vi.doMock('./protocol', async (orig) => ({ ...(await orig<typeof import('./protocol')>()), SCREEN: 2 }));
  const bus = await import('./bus');
  const registry = await import('./registry');
  const follow = await import('./follow');
  const placement = await import('./placement');
  const wb = await import('../workbook');
  workbooks.push(wb);
  installLocks(locks.client('me'));
  bus.setTransportForTest(ch.window('me'));
  const close = vi.spyOn(bus.thisWindow, 'close').mockImplementation(() => undefined);
  const reload = vi.spyOn(bus.thisWindow, 'reload').mockImplementation(() => undefined);
  registry.useScreens.setState({ supported: true });
  stops.push(registry.startRegistry());
  const startNow = () => { const s = follow.startScreen(2); stops.push(s); return s; };
  if (start) startNow();
  await settle();
  const st = () => registry.useScreens.getState();
  return { bus, registry, follow, placement, wb, st, close, reload, startNow };
}

/** Main: a window on the channel holding cw-owner. */
async function startMain(name = 'main') {
  const w = ch.window(name);
  const letGo = await locks.hold(name, 'cw-owner');
  return { w, letGo };
}

beforeEach(() => {
  ch = fakeChannel();
  locks = fakeLocks();
  sessionStorage.clear();
  localStorage.clear();
  gate = null; putGate = null; gets.length = 0; puts.length = 0; rows = {};
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    if (!String(path).startsWith('/api/layouts')) return json({});
    if (init.method === 'PUT') { puts.push(JSON.parse(String(init.body))); if (putGate) await putGate; return json({ ok: true }); }
    gets.push(String(path));
    if (gate) await gate;
    const folder = new URL(String(path), 'http://x').searchParams.get('folder') ?? '';
    return json({ layout: rows[folder] ?? null, screens: {}, templates: {}, defaultName: null });
  }));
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

const kinds = (w: FakeWindow) => w.heard.map((m) => m.t);
const follow = (sheets: FollowSheet[], active: string | null) => ({ t: 'follow', owner: 'M', sheets, active } as const);

describe('joining', () => {
  it('takes its own lock, says hello, and waits in line for main\'s', async () => {
    const main = await startMain();
    const t = await boot();
    expect(t.st()).toMatchObject({ joined: true, duplicate: false, mainGone: false });
    expect(locks.held().map((l) => [l.name, l.clientId]).sort()).toEqual([['cw-owner', 'main'], ['cw-screen-2', 'me']]);
    expect(locks.pending()).toEqual([{ name: 'cw-owner', mode: 'exclusive', clientId: 'me' }]);
    expect(kinds(main.w)).toEqual(['screen-state', 'screen-hello']);
    expect(main.w.heardOf('screen-hello')).toEqual([{ t: 'screen-hello', screen: 2, v: PROTOCOL }]);
    // And remembers where it is, as open.
    expect(t.placement.readSaved()[2]).toMatchObject({ open: true, innerW: window.innerWidth, innerH: window.innerHeight });
  });

  it('a second copy of this screen closes itself after 3 s, without a word or a save', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const main = await startMain();
    await locks.hold('first-copy', 'cw-screen-2');
    const t = await boot();
    await vi.advanceTimersByTimeAsync(1000); // it asks twice before giving up
    expect(t.st()).toMatchObject({ duplicate: true, joined: false });
    expect(t.registry.participating()).toBe(false);
    expect(t.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(t.close).toHaveBeenCalledTimes(1);
    // It took no part: nothing said, nothing saved, and its Close button closes only it.
    main.w.send(follow([F('A', 'cw-a')], 'A'));
    window.dispatchEvent(new Event('pagehide'));
    t.follow.closeThisScreen();
    await settle();
    expect(main.w.heard).toEqual([]);
    expect(t.wb.useWorkbook.getState().sheets).toEqual([]);
    expect(localStorage.getItem('cw-screens')).toBeNull();
    expect(t.close).toHaveBeenCalledTimes(2);
  });

  it('React StrictMode (start, stop, start at once) is not a second copy', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const main = await startMain();
    const t = await boot({ start: false });
    t.startNow()();
    t.startNow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.st()).toMatchObject({ duplicate: false, joined: true });
    expect(locks.held().find((l) => l.name === 'cw-screen-2')?.clientId).toBe('me');
    expect(main.w.heardOf('screen-hello')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.close).not.toHaveBeenCalled();
  });

  it('stops: lets go of its locks and hears nothing more', async () => {
    const main = await startMain();
    const t = await boot();
    for (const s of stops.splice(0)) s();
    await settle();
    expect(locks.held().map((l) => l.name)).toEqual(['cw-owner']);
    expect(locks.pending()).toEqual([]);
    expect(t.st().joined).toBe(false);
    main.w.send(follow([F('A', 'cw-a')], 'A'));
    await settle();
    expect(t.wb.useWorkbook.getState().sheets).toEqual([]);
  });

  it('a page that opened it (any page can open /?screen=2) keeps no hold on it: CodeWorks opens its screens without an opener', async () => {
    stubProp(window, 'opener', { another: 'page' });
    await startMain();
    await boot();
    expect(window.opener).toBeNull();
  });
});

describe('following main', () => {
  it('opens main\'s active session here; a follow that went stale while that opened does not switch to it', async () => {
    const main = await startMain();
    const t = await boot();
    const shown: Array<string | null> = [];
    t.wb.useWorkbook.subscribe((s, p) => { if (s.active !== p.active) shown.push(s.active); });
    let release = () => {};
    gate = new Promise((r) => { release = r; });
    const tabs = [F('A', 'cw-a'), F('B', 'cw-b'), F('C', 'cw-c', { interview: true })];
    main.w.send(follow(tabs, 'A'));
    await settle();
    expect(gets).toEqual([`/api/layouts?folder=${encodeURIComponent('/p')}&screen=2`]); // A opening
    main.w.send(follow(tabs, 'B'));
    main.w.send(follow(tabs, 'C'));
    await settle();
    expect(t.st().follow?.active).toBe('C'); // the bar shows the newest at once
    expect(gets).toHaveLength(1); // one at a time
    release();
    gate = null;
    await vi.waitFor(() => expect(t.wb.useWorkbook.getState().active).toBe('C'));
    expect(t.wb.useWorkbook.getState().sheets.map((x) => x.sessionId)).toEqual(['A', 'C']); // B was never the newest waiting
    expect(shown).toEqual(['C']); // A finished opening after main moved on: never shown
    expect(t.wb.useWorkbook.getState().sheets[1]).toMatchObject({ layout: { cols: [] }, ownLayout: true }); // C is an interview
    // Back to A, which is here already: at once, nothing asked.
    main.w.send(follow(tabs, 'A'));
    await settle();
    expect(t.wb.useWorkbook.getState().active).toBe('A');
    expect(gets).toHaveLength(2);
    expect(t.st().mainGone).toBe(false);
  });

  it("drops the worksheets main closed, keeps a /clear'ed pane's layout, and shows nothing when main has no tab", async () => {
    const main = await startMain();
    const t = await boot();
    t.wb.useWorkbook.setState({ sheets: [sheet('A', L(['activity']), { tmux: 'cw-a' }), sheet('X', L(['files']), { tmux: 'cw-x' }), sheet('K', L(['notepad']), { tmux: 'cw-k' })], active: 'X' });
    main.w.send(follow([F('A2', 'cw-a'), F('K', 'cw-k2')], 'A2'));
    await settle();
    const st = t.wb.useWorkbook.getState();
    expect(st.sheets.map((x) => [x.sessionId, x.tmux, viewsOf(x.layout)])).toEqual([['A2', 'cw-a', ['activity']], ['K', 'cw-k2', ['notepad']]]);
    expect(st.active).toBe('A2');
    expect(gets).toEqual([]);
    main.w.send(follow([], null));
    await settle();
    expect(t.wb.useWorkbook.getState()).toMatchObject({ sheets: [], active: null });
    expect(t.st().follow).toMatchObject({ sheets: [], active: null });
  });

  it('a worksheet opened here leaves out the kinds of windows the other windows show for that session, and its row is saved without them', async () => {
    // This screen's row: a Terminal was moved here while main showed tab A. Main's tab B was open before that, so its
    // layout there still has its own Terminal.
    rows['/p'] = L(['terminal', 'notepad']);
    const main = await startMain();
    const t = await boot();
    main.w.send({ t: 'screen-state', screen: 1, sessionId: 'B', layout: L(['conversation', 'terminal'], ['activity']) });
    main.w.send(follow([F('A', 'cw-a'), F('B', 'cw-b')], 'B'));
    await vi.waitFor(() => expect(t.wb.useWorkbook.getState().active).toBe('B'));
    expect(t.wb.useWorkbook.getState().sheets.map((x) => [x.sessionId, viewsOf(x.layout)])).toEqual([['B', ['notepad']]]);
    await vi.waitFor(() => expect(puts).toHaveLength(1), { timeout: 2_000 });
    expect(puts[0]).toMatchObject({ folder: '/p', screen: 2 });
    expect(viewsOf(puts[0].layout as Layout)).toEqual(['notepad']);
  });

  it("while main shows its fallback (its project's row not read yet) nothing is left out, and the row isn't saved", async () => {
    rows['/p'] = L(['terminal', 'notepad']);
    const main = await startMain();
    const t = await boot();
    main.w.send({ t: 'screen-state', screen: 1, sessionId: 'B', layout: L(['conversation', 'terminal'], ['activity']), fallback: true });
    main.w.send(follow([F('B', 'cw-b')], 'B'));
    await vi.waitFor(() => expect(t.wb.useWorkbook.getState().active).toBe('B'));
    expect(t.wb.useWorkbook.getState().sheets.map((x) => [x.sessionId, viewsOf(x.layout)])).toEqual([['B', ['terminal', 'notepad']]]);
    await new Promise((r) => setTimeout(r, 1_000)); // past the 800 ms wait before a save
    expect(puts).toEqual([]);
  });

  it("a worksheet that couldn't be opened (its row didn't load) is tried again every 3 s while main shows it", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    rows['/p'] = L(['activity', 'timeline'], ['files']);
    const main = await startMain();
    const t = await boot();
    // CodeWorks restarting for a deploy: the row can't be read, and a screen makes no worksheet without it.
    const open = t.wb.useWorkbook.getState().open;
    let down = true;
    const tried: string[] = [];
    t.wb.useWorkbook.setState({ open: async (s, o) => { tried.push(s.sessionId); if (!down) await open(s, o); } });
    const tabs = [F('A', 'cw-a'), F('B', 'cw-b')];
    main.w.send(follow(tabs, 'A'));
    await settle();
    expect(tried).toEqual(['A']);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(tried).toEqual(['A']);
    await vi.advanceTimersByTimeAsync(1);
    expect(tried).toEqual(['A', 'A']); // still down
    down = false;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.waitFor(() => expect(t.wb.useWorkbook.getState().active).toBe('A'));
    expect(viewsOf(t.wb.useWorkbook.getState().sheets[0].layout)).toEqual(['activity', 'timeline', 'files']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tried).toEqual(['A', 'A', 'A']); // here now: not again
    // Down again while main shows B; main is back on A (here already) before B's next try: B isn't tried again.
    down = true;
    main.w.send(follow(tabs, 'B'));
    await settle();
    main.w.send(follow(tabs, 'A'));
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tried).toEqual(['A', 'A', 'A', 'B']);
    expect(t.wb.useWorkbook.getState().active).toBe('A');
    // Nor once the screen has stopped.
    main.w.send(follow(tabs, 'B'));
    await settle();
    for (const s of stops.splice(0)) s();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tried).toEqual(['A', 'A', 'A', 'B', 'B']);
  });

  it('ignores a follow that makes no sense, and everything before it has joined', async () => {
    const main = await startMain();
    await locks.hold('first-copy', 'cw-screen-2');
    const t = await boot();
    main.w.send(follow([F('A', 'cw-a')], 'A')); // not joined yet (its lock is taken)
    await settle();
    expect(t.st().follow).toBeNull();
    for (const s of stops.splice(0)) s();
    locks.close('first-copy');
    const u = await boot();
    for (const junk of [{ ...follow([F('A')], 'A'), sheets: 'A' }, { ...follow([F('A')], 'A'), active: 5 }, { ...follow([F('A')], 'A'), owner: null }, { ...follow([{ sessionId: 'A' } as FollowSheet], 'A') }]) main.w.send(junk);
    await settle();
    expect(u.st().follow).toBeNull();
    expect(u.wb.useWorkbook.getState().sheets).toEqual([]);
  });
});

describe('when main goes away', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }); });

  it('closes itself after 10 s unless main says hello again, and comes back with main\'s next start', async () => {
    const main = await startMain();
    const s3 = ch.window('s3');
    const t = await boot();
    main.w.send({ t: 'screen-state', screen: 1, sessionId: 'A', layout: L(['conversation']) });
    await settle();
    expect(t.st().entries[1]).toBeDefined();
    locks.close('main'); // main closed: its lock comes to this screen, which hands it straight back
    main.w.close();
    await settle();
    expect(t.st().mainGone).toBe(true);
    expect(t.st().entries[1]).toBeUndefined();
    expect(locks.held().map((l) => l.name)).toEqual(['cw-screen-2']);
    await vi.advanceTimersByTimeAsync(MS.grace - 1);
    expect(t.close).not.toHaveBeenCalled();
    // Main is back (it reloaded): no closing, and the screen waits in line for its lock again.
    const back = await startMain('main2');
    back.w.send({ t: 'main-hello', owner: 'M2' });
    await settle();
    expect(t.st()).toMatchObject({ mainGone: false, owner: 'M2' });
    expect(locks.pending()).toEqual([{ name: 'cw-owner', mode: 'exclusive', clientId: 'me' }]);
    await vi.advanceTimersByTimeAsync(MS.reloadGrace * 2);
    expect(t.close).not.toHaveBeenCalled();
    // Gone for good this time.
    locks.close('main2');
    await settle();
    expect(t.st().mainGone).toBe(true);
    await vi.advanceTimersByTimeAsync(MS.grace - 1);
    expect(t.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.close).toHaveBeenCalledTimes(1);
    expect(s3.heardOf('screen-bye')).toEqual([{ t: 'screen-bye', screen: 2, v: PROTOCOL }]);
    expect(t.placement.readSaved()[2]?.open).toBe(true);
  });

  it('closing after main went away sends the layout save still waiting first (a page closing itself gets no pagehide)', async () => {
    const main = await startMain();
    const t = await boot();
    t.wb.useWorkbook.setState({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    locks.close('main');
    main.w.close();
    await settle();
    expect(t.st().mainGone).toBe(true);
    await vi.advanceTimersByTimeAsync(MS.grace - 300);
    t.wb.useWorkbook.getState().update('A', () => L(['terminal'])); // still waiting out the save's debounce at closing
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    expect(puts).toEqual([{ folder: '/p', layout: L(['terminal']), screen: 2 }]);
    expect(t.close).toHaveBeenCalledTimes(1); // once it was answered
    const put = vi.mocked(fetch).mock.calls.find(([p, i]) => String(p) === '/api/layouts' && (i as RequestInit | undefined)?.method === 'PUT');
    expect(put?.[1]).toMatchObject({ keepalive: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(puts).toHaveLength(1); // sent once
  });

  it('main said it is reloading (F5): waits 60 s instead', async () => {
    const main = await startMain();
    const t = await boot();
    main.w.send({ t: 'reload', owner: 'M', soon: true });
    await settle();
    expect(t.reload).not.toHaveBeenCalled();
    locks.close('main');
    await settle();
    expect(t.st().mainGone).toBe(true);
    await vi.advanceTimersByTimeAsync(MS.reloadGrace - 1);
    expect(t.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it('a reload stretches only the wait it was announced for: main back, then gone again, gets the usual 10 s', async () => {
    const main = await startMain();
    const t = await boot();
    main.w.send({ t: 'reload', owner: 'M', soon: true });
    await settle();
    locks.close('main');
    await settle();
    const back = await startMain('main2');
    back.w.send({ t: 'main-hello', owner: 'M2' });
    await settle();
    locks.close('main2');
    await settle();
    expect(t.st().mainGone).toBe(true);
    await vi.advanceTimersByTimeAsync(MS.grace);
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it("a reload main announced long ago doesn't stretch the wait", async () => {
    const main = await startMain();
    const t = await boot();
    main.w.send({ t: 'reload', owner: 'M', soon: true });
    await vi.advanceTimersByTimeAsync(MS.reloadGrace + 1000);
    locks.close('main');
    await settle();
    await vi.advanceTimersByTimeAsync(MS.grace);
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it('a main-hello, roll-call or follow from main ends the wait too', async () => {
    for (const msg of [{ t: 'roll-call', owner: 'M2' }, follow([], null)]) {
      const main = await startMain(`main-${msg.t}`);
      const t = await boot();
      locks.close(`main-${msg.t}`);
      await settle();
      expect(t.st().mainGone).toBe(true);
      const back = await startMain(`back-${msg.t}`);
      back.w.send(msg);
      await settle();
      expect(t.st().mainGone).toBe(false);
      await vi.advanceTimersByTimeAsync(MS.reloadGrace * 2);
      expect(t.close).not.toHaveBeenCalled();
      for (const s of stops.splice(0)) s();
      locks.close(`back-${msg.t}`);
      main.w.close();
    }
  });

  it('a new version: this screen reloads too', async () => {
    const main = await startMain();
    const t = await boot();
    main.w.send({ t: 'reload', owner: 'M', soon: false });
    await settle();
    expect(t.reload).toHaveBeenCalledTimes(1);
    expect(t.close).not.toHaveBeenCalled();
  });
});

describe('closing', () => {
  it('"Close screen": remembered closed, one goodbye, the window closes', async () => {
    const main = await startMain();
    const t = await boot();
    t.follow.closeThisScreen();
    expect(t.placement.readSaved()[2]?.open).toBe(false);
    expect(t.close).toHaveBeenCalledTimes(1);
    stubProp(window, 'screenX', 1234); // the page then goes away (its last place is saved, still closed)
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(t.placement.readSaved()[2]?.left).toBe(1234);
    expect(main.w.heardOf('screen-bye')).toEqual([{ t: 'screen-bye', screen: 2, v: PROTOCOL }]);
    expect(t.placement.readSaved()[2]?.open).toBe(false);
  });

  it('"Close screen" sends the layout save still waiting and closes once it is answered (a page closing itself gets no pagehide)', async () => {
    const main = await startMain();
    const t = await boot();
    t.wb.useWorkbook.setState({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    t.wb.useWorkbook.getState().update('A', () => L(['conversation', 'notepad']));
    await settle();
    expect(puts).toEqual([]); // waiting out the debounce
    let answer = () => {};
    putGate = new Promise<void>((r) => { answer = r; });
    t.follow.closeThisScreen();
    await settle();
    expect(puts).toEqual([{ folder: '/p', layout: L(['conversation', 'notepad']), screen: 2 }]);
    const put = vi.mocked(fetch).mock.calls.find(([p, i]) => String(p) === '/api/layouts' && (i as RequestInit | undefined)?.method === 'PUT');
    expect(put?.[1]).toMatchObject({ keepalive: true });
    expect(t.close).not.toHaveBeenCalled(); // the save isn't answered yet
    expect(main.w.heardOf('screen-bye')).toEqual([]); // nor goodbye: main counts the row's windows once it has them
    answer();
    await settle();
    expect(t.close).toHaveBeenCalledTimes(1);
    expect(main.w.heardOf('screen-bye')).toEqual([{ t: 'screen-bye', screen: 2, v: PROTOCOL }]);
  });

  it('"Close screen" waits at most 2 s for a save that is not answered', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    await startMain();
    const t = await boot();
    t.wb.useWorkbook.setState({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    t.wb.useWorkbook.getState().update('A', () => L(['terminal']));
    putGate = new Promise<void>(() => undefined); // never answered
    t.follow.closeThisScreen();
    await vi.advanceTimersByTimeAsync(1999);
    expect(puts).toHaveLength(1);
    expect(t.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.close).toHaveBeenCalledTimes(1);
    t.follow.closeThisScreen(); // clicked again: nothing sent twice, and again 2 s at most for the unanswered save
    expect(puts).toHaveLength(1);
    expect(t.close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.close).toHaveBeenCalledTimes(2);
  });

  it('its X, or a reload: one goodbye, remembered open where it was', async () => {
    const main = await startMain();
    stubProp(window, 'screenX', 2700);
    stubProp(window, 'screenY', 40);
    const t = await boot();
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(main.w.heardOf('screen-bye')).toHaveLength(1);
    expect(t.placement.readSaved()[2]).toMatchObject({ open: true, left: 2700, top: 40 });
  });

  it('main asks it to close (close-screen): only the screen named does', async () => {
    const main = await startMain();
    const t = await boot();
    main.w.send({ t: 'close-screen', owner: 'M', screen: 3 });
    await settle();
    expect(t.close).not.toHaveBeenCalled();
    main.w.send({ t: 'close-screen', owner: 'M', screen: 2 });
    await settle();
    expect(t.close).toHaveBeenCalledTimes(1);
    expect(t.placement.readSaved()[2]?.open).toBe(false);
  });
});

describe('templates from main (apply-layout)', () => {
  it('the worksheet showing here takes its part; a session not here gets it in its row; an interview never', async () => {
    const main = await startMain();
    const t = await boot();
    t.wb.useWorkbook.setState({ sheets: [sheet('A', L(['files']))], active: 'A' });
    const apply = (extra: Record<string, unknown>) => main.w.send({ t: 'apply-layout', owner: 'M', screen: 2, sessionId: 'A', folder: '/p', interview: false, layout: L(['timeline'], ['activity']), ...extra });
    apply({});
    await settle();
    const a = t.wb.useWorkbook.getState().sheets[0].layout;
    expect(viewsOf(a)).toEqual(['timeline', 'activity']);
    expect(a.cols[0].windows[0].id).not.toBe('timeline00'); // fresh ids
    apply({ screen: 3, layout: L(['errors']) }); // Screen 3's part
    apply({ sessionId: 'B', folder: '/q', layout: L(['notepad']) });
    apply({ sessionId: 'I', folder: '/q', interview: true, layout: L(['rules']) });
    apply({ sessionId: 'J', folder: '/q', layout: 'junk' });
    await vi.waitFor(() => expect(puts.filter((p) => p.folder === '/q')).toEqual([{ folder: '/q', screen: 2, layout: L(['notepad']) }]));
    await new Promise((r) => setTimeout(r, 20));
    expect(puts.filter((p) => p.folder === '/q')).toHaveLength(1);
    expect(viewsOf(t.wb.useWorkbook.getState().sheets[0].layout)).toEqual(['timeline', 'activity']);
    // A part with nothing on it empties the worksheet here.
    apply({ layout: { cols: [] } });
    await settle();
    expect(t.wb.useWorkbook.getState().sheets[0].layout).toEqual({ cols: [] });
  });

  it("a part this build can't read leaves the worksheet here as it is and saves nothing; one with a kind of window from a newer build is applied, that window kept", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const main = await startMain();
    const t = await boot();
    t.wb.useWorkbook.setState({ sheets: [sheet('A', L(['activity', 'timeline'], ['files']))], active: 'A' });
    const junk = { cols: [{ id: 'k', size: 100, windows: [{ id: 'q1', view: 'Not a window!', size: 50, scale: 1 }, { id: 'q2', view: 'terminal', size: 50, scale: 1 }] }] };
    main.w.send({ t: 'apply-layout', owner: 'M', screen: 2, sessionId: 'A', folder: '/p', interview: false, layout: junk });
    await settle();
    await vi.advanceTimersByTimeAsync(900); // past the save's debounce
    expect(t.wb.useWorkbook.getState().sheets[0].layout).toEqual(L(['activity', 'timeline'], ['files']));
    expect(puts).toEqual([]);
    // A newer build's window kind: shown here as "needs a newer CodeWorks" and saved as it is, so nothing of main's part is lost.
    const newer = { cols: [{ id: 'k', size: 100, windows: [{ id: 'q1', view: 'futurekind', size: 50, scale: 1 }, { id: 'q2', view: 'terminal', size: 50, scale: 1 }] }] };
    main.w.send({ t: 'apply-layout', owner: 'M', screen: 2, sessionId: 'A', folder: '/p', interview: false, layout: newer });
    await settle();
    expect(viewsOf(t.wb.useWorkbook.getState().sheets[0].layout)).toEqual(['futurekind', 'terminal']);
    await vi.advanceTimersByTimeAsync(900);
    expect(puts.map((p) => [p.folder, p.screen, viewsOf(p.layout as Layout)])).toEqual([['/p', 2, ['futurekind', 'terminal']]]);
  });
});
