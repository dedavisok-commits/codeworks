import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet, ViewKind } from '../workbook';
import { MS, PROTOCOL } from './protocol';
import type { SavedScreen } from './placement';
import { fakeChannel, fakeLocks, installLocks, restoreProps, settle, stubProp, type FakeWindow } from './testkit';

const L = (...cols: ViewKind[][]): Layout => ({ cols: cols.map((vs, i) => ({ id: `c${i}`, size: 100 / cols.length, windows: vs.map((v, j) => ({ id: `${v}${i}${j}`, view: v, size: 100 / vs.length, scale: 1 })) })) });
const sheet = (sessionId: string, layout: Layout, extra: Partial<Sheet> = {}): Sheet => ({ sessionId, cwd: '/p', layout, ...extra });
const savedAs = (open: boolean): SavedScreen => ({ open, left: 100, top: 100, innerW: 1600, innerH: 900, outerW: 1616, outerH: 980, monitor: null, at: 1 });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

let ch: ReturnType<typeof fakeChannel>;
let locks: ReturnType<typeof fakeLocks>;
let opened: ReturnType<typeof vi.fn>;
const stops: Array<() => void> = [];
const workbooks: Array<typeof import('../workbook')> = [];

/** A fresh main window (the page loading) running the registry and the owner on the fake channel. */
async function boot(tabs: { sheets: Sheet[]; active: string | null } = { sheets: [], active: null }) {
  vi.resetModules();
  vi.doMock('./protocol', async (orig) => ({ ...(await orig<typeof import('./protocol')>()), SCREEN: 1 }));
  const bus = await import('./bus');
  const registry = await import('./registry');
  const owner = await import('./owner');
  const placement = await import('./placement');
  const wb = await import('../workbook');
  const nav = await import('../nav');
  const app = await import('../../store/app');
  workbooks.push(wb);
  installLocks(locks.client('me'));
  bus.setTransportForTest(ch.window('me'));
  registry.useScreens.setState({ supported: true });
  wb.useWorkbook.setState(tabs);
  const stop = [registry.startRegistry(), owner.startOwner()];
  stops.push(...stop);
  await settle();
  const st = () => registry.useScreens.getState();
  return { bus, registry, owner, placement, wb, nav, app, st, stop: () => { for (const s of stop) s(); } };
}

beforeEach(() => {
  ch = fakeChannel();
  locks = fakeLocks();
  sessionStorage.clear();
  localStorage.clear();
  opened = vi.fn(() => null);
  stubProp(window, 'open', opened);
  vi.stubGlobal('fetch', vi.fn(async (path: string) => (String(path).startsWith('/api/layouts') ? json({ layout: null, screens: {}, templates: {}, defaultName: null }) : json({}))));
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

describe('the owner', () => {
  it('takes cw-owner and says hello; follow carries every tab with its flags, once per change', async () => {
    const s2 = ch.window('s2');
    const t = await boot({ sheets: [sheet('A', L(['conversation'], ['activity']), { tmux: 'cw-a' }), sheet('B', L(['terminal']), { tmux: 'cw-b', ownLayout: true })], active: 'A' });
    const me = t.owner.ownerId();
    expect(t.st()).toMatchObject({ joined: true, isOwner: true, owner: me });
    expect(locks.held()).toEqual([{ name: 'cw-owner', mode: 'exclusive', clientId: 'me' }]);
    expect(kinds(s2)).toEqual(['screen-state', 'main-hello', 'follow', 'roll-call']);
    expect(s2.heardOf('main-hello')[0].owner).toBe(me);
    const follows = () => s2.heardOf('follow');
    expect(follows()).toEqual([{
      t: 'follow', owner: me, active: 'A', v: PROTOCOL,
      sheets: [{ sessionId: 'A', tmux: 'cw-a', cwd: '/p', interview: false, conversation: true }, { sessionId: 'B', tmux: 'cw-b', cwd: '/p', interview: true, conversation: false }],
    }]);

    // A change that leaves the tabs as they were (a window resized) sends nothing.
    t.wb.useWorkbook.getState().update('A', (l) => ({ ...l, cols: l.cols.map((c, i) => ({ ...c, size: i ? 40 : 60 })) }));
    await settle();
    expect(follows()).toHaveLength(1);
    // The interview gets a Conversation window: once.
    t.wb.addWindowTo('B', 'conversation');
    await settle();
    expect(follows()).toHaveLength(2);
    expect(follows()[1].sheets.map((s) => s.conversation)).toEqual([true, true]);
    // Another tab shows: once. Then A's Conversation window goes.
    t.wb.useWorkbook.getState().setActive('B');
    t.wb.useWorkbook.getState().update('A', () => L(['activity']));
    await settle();
    expect(follows().slice(2).map((f) => [f.active, f.sheets[0].conversation])).toEqual([['B', true], ['B', false]]);
    // A screen's hello gets it again, unchanged.
    s2.send({ t: 'screen-hello', screen: 2 });
    await settle();
    expect(follows()).toHaveLength(5);
    expect(follows()[4]).toEqual(follows()[3]);
    // No tab picked: the first one is what shows (as the Workbook page does); none at all: null.
    t.wb.useWorkbook.setState({ active: null });
    await settle();
    expect(follows().at(-1)?.active).toBe('A');
    t.wb.useWorkbook.setState({ sheets: [] });
    await settle();
    expect(follows().at(-1)).toMatchObject({ sheets: [], active: null });
  });

  it("keeps its id over a reload of the page (this tab's storage)", async () => {
    const first = await boot();
    const id = first.owner.ownerId();
    expect(sessionStorage.getItem('cw-main-id')).toBe(id);
    first.stop();
    const s2 = ch.window('s2');
    const again = await boot();
    expect(again.owner.ownerId()).toBe(id);
    expect(s2.heardOf('main-hello')[0].owner).toBe(id);
  });

  it('a second main window waits its turn and takes no part until then', async () => {
    const s2 = ch.window('s2');
    const letGo = await locks.hold('first-main', 'cw-owner');
    const t = await boot({ sheets: [sheet('A', L(['conversation']), { tmux: 'cw-a' })], active: 'A' });
    const reload = vi.spyOn(t.bus.thisWindow, 'reload').mockImplementation(() => undefined);
    expect(t.st()).toMatchObject({ joined: false, isOwner: false });
    expect(locks.pending()).toEqual([{ name: 'cw-owner', mode: 'exclusive', clientId: 'me' }]);
    t.wb.addWindowTo('A', 'files');
    s2.send({ t: 'screen-hello', screen: 2 });
    s2.send({ t: 'open-sheet', sheet: { sessionId: 'Z', cwd: '/z' } });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F5' }));
    t.owner.reloadAll(false); // reloads itself only
    await settle();
    expect(s2.heard).toEqual([]);
    expect(t.wb.useWorkbook.getState().sheets.map((x) => x.sessionId)).toEqual(['A']);
    expect(reload).toHaveBeenCalledTimes(1);
    // The owner closes: this one takes over, and the screens adopt it.
    letGo();
    await settle();
    expect(t.st()).toMatchObject({ joined: true, isOwner: true });
    expect(kinds(s2)).toEqual(['screen-state', 'main-hello', 'follow', 'roll-call']);
  });

  it('stops: lets go of cw-owner (or its place in line) and leads no more', async () => {
    const s2 = ch.window('s2');
    const t = await boot({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const said = s2.heard.length;
    t.stop();
    expect(t.st()).toMatchObject({ joined: false, isOwner: false });
    await settle();
    expect(locks.held()).toEqual([]);
    t.wb.addWindowTo('A', 'files');
    s2.send({ t: 'screen-hello', screen: 2 });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F5' }));
    await settle();
    expect(s2.heard).toHaveLength(said);
    // Stopped while waiting in line: it never gets the lock.
    const letGo = await locks.hold('first-main', 'cw-owner');
    const second = await boot();
    second.stop();
    await settle();
    expect(locks.pending()).toEqual([]);
    letGo();
    await settle();
    expect(locks.held()).toEqual([]);
    expect(second.st().isOwner).toBe(false);
  });
});

describe('reopening screens after a restart', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });

  it('calls the roll, then opens only the screens saved open that did not answer', async () => {
    localStorage.setItem('cw-screens', JSON.stringify({ 2: savedAs(true), 3: savedAs(true) }));
    // Screen 3 is still open (Chrome restored it, or main reloaded): it answers the roll-call.
    const s3 = ch.window('s3');
    s3.listen((m) => { if ((m as { t?: string }).t === 'roll-call') s3.send({ t: 'screen-state', screen: 3, sessionId: null, layout: null }); });
    const t = await boot();
    await vi.advanceTimersByTimeAsync(MS.rollCall - 1);
    expect(opened).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(opened.mock.calls.map((c) => c[0])).toEqual(['/?screen=2']);
    expect(t.st().opening).toEqual({ 2: true });
    // No hello from it in time (pop-ups not allowed): a chip offers the click.
    await vi.advanceTimersByTimeAsync(MS.hello);
    expect(t.st()).toMatchObject({ opening: {}, blocked: [2] });
  });

  it('a screen saved closed stays closed; one saved open comes back', async () => {
    localStorage.setItem('cw-screens', JSON.stringify({ 2: savedAs(false), 3: savedAs(true) }));
    await boot();
    await vi.advanceTimersByTimeAsync(MS.rollCall);
    expect(opened.mock.calls.map((c) => c[0])).toEqual(['/?screen=3']);
  });

  it('only once per page load (React StrictMode starts the owner twice)', async () => {
    localStorage.setItem('cw-screens', JSON.stringify({ 2: savedAs(true) }));
    const s2 = ch.window('s2');
    const t = await boot();
    await vi.advanceTimersByTimeAsync(MS.rollCall);
    expect(opened).toHaveBeenCalledTimes(1);
    for (const s of stops.splice(0)) s();
    stops.push(t.registry.startRegistry(), t.owner.startOwner());
    await settle();
    await vi.advanceTimersByTimeAsync(MS.rollCall + MS.hello);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(kinds(s2).filter((k) => k === 'roll-call')).toHaveLength(1);
    expect(kinds(s2).filter((k) => k === 'main-hello')).toHaveLength(2);
  });

  it('stopped before the roll-call was answered: the next start calls it', async () => {
    localStorage.setItem('cw-screens', JSON.stringify({ 2: savedAs(true) }));
    const t = await boot();
    for (const s of stops.splice(0)) s();
    stops.push(t.registry.startRegistry(), t.owner.startOwner());
    await settle();
    await vi.advanceTimersByTimeAsync(MS.rollCall);
    expect(opened.mock.calls.map((c) => c[0])).toEqual(['/?screen=2']);
  });
});

describe('screens closing', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });

  it('a screen that says goodbye is remembered closed after 5 s, unless it says hello again (a reload)', async () => {
    const s2 = ch.window('s2'), s3 = ch.window('s3');
    for (const w of [s2, s3]) w.listen((m) => { if ((m as { t?: string }).t === 'roll-call') w.send({ t: 'screen-state', screen: w === s2 ? 2 : 3, sessionId: null, layout: null }); });
    localStorage.setItem('cw-screens', JSON.stringify({ 2: savedAs(true), 3: savedAs(true) }));
    const t = await boot();
    const open = (n: 2 | 3) => t.placement.readSaved()[n]?.open;
    s2.send({ t: 'screen-bye', screen: 2 });
    await vi.advanceTimersByTimeAsync(MS.closedOnPurpose - 1);
    expect(open(2)).toBe(true);
    s2.send({ t: 'screen-hello', screen: 2 });
    await vi.advanceTimersByTimeAsync(MS.closedOnPurpose * 3);
    expect(open(2)).toBe(true);
    s3.send({ t: 'screen-bye', screen: 3 });
    await vi.advanceTimersByTimeAsync(MS.closedOnPurpose);
    expect([open(2), open(3)]).toEqual([true, false]);
    expect(opened).not.toHaveBeenCalled();
  });

  it('main closing first (the browser shutting down) leaves them open for the next start', async () => {
    const s2 = ch.window('s2');
    localStorage.setItem('cw-screens', JSON.stringify({ 2: savedAs(true) }));
    s2.listen((m) => { if ((m as { t?: string }).t === 'roll-call') s2.send({ t: 'screen-state', screen: 2, sessionId: null, layout: null }); });
    const t = await boot();
    s2.send({ t: 'screen-bye', screen: 2 });
    await settle();
    t.stop(); // the page goes away
    await vi.advanceTimersByTimeAsync(MS.closedOnPurpose * 2);
    expect(t.placement.readSaved()[2]?.open).toBe(true);
  });
});

describe('what screens ask main for', () => {
  it('a worksheet or the session in a tmux pane: opened, and the Sessions page shown', async () => {
    const s2 = ch.window('s2');
    const t = await boot();
    t.app.useApp.setState({ sessions: [{ id: 'S9', tmux: 'cw-9', cwd: '/q', status: 'idle' }] as never });
    s2.send({ t: 'open-sheet', sheet: { sessionId: 'S1', tmux: 'cw-1', cwd: '/p' } });
    await vi.waitFor(() => expect(t.wb.useWorkbook.getState().sheets.map((x) => [x.sessionId, x.tmux, x.cwd])).toEqual([['S1', 'cw-1', '/p']]));
    await vi.waitFor(() => expect(t.nav.useNav.getState().route.page).toBe('sessions'));
    expect(t.wb.useWorkbook.getState().active).toBe('S1');
    t.nav.go({ page: 'home' });
    s2.send({ t: 'open-tmux', tmux: 'cw-9' });
    await vi.waitFor(() => expect(t.wb.useWorkbook.getState().active).toBe('S9'));
    expect(t.wb.useWorkbook.getState().sheets[1]).toMatchObject({ sessionId: 'S9', tmux: 'cw-9', cwd: '/q' });
    await vi.waitFor(() => expect(t.nav.useNav.getState().route.page).toBe('sessions'));
    // Nothing for a pane no session runs in, or a request that makes no sense.
    t.nav.go({ page: 'home' });
    s2.send({ t: 'open-tmux', tmux: 'cw-unknown' });
    s2.send({ t: 'open-sheet', sheet: { sessionId: 5 } });
    s2.send({ t: 'open-sheet' });
    await settle();
    await new Promise((r) => setTimeout(r, 20));
    expect(t.wb.useWorkbook.getState().sheets).toHaveLength(2);
    expect(t.nav.useNav.getState().route.page).toBe('home');
  });
});

describe('main reloading', () => {
  it('F5 and Ctrl+R tell the screens main is coming back (they wait longer); the browser reloads as usual', async () => {
    const s2 = ch.window('s2');
    const t = await boot();
    const reload = vi.spyOn(t.bus.thisWindow, 'reload').mockImplementation(() => undefined);
    const key = (init: KeyboardEventInit) => {
      const e = new KeyboardEvent('keydown', { ...init, cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const prevented = [{ key: 'F5' }, { key: 'r', ctrlKey: true }, { key: 'R', ctrlKey: true, shiftKey: true }, { key: 'F5', ctrlKey: true }].map(key);
    [{ key: 'r' }, { key: 'r', ctrlKey: true, altKey: true }, { key: 'F4' }, { key: 'R', shiftKey: true }].forEach(key);
    await settle();
    expect(prevented).toEqual([false, false, false, false]);
    expect(s2.heardOf('reload')).toEqual(Array(4).fill({ t: 'reload', owner: t.owner.ownerId(), soon: true, v: PROTOCOL }));
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloadAll sends the layout save still waiting first, then reloads (a reload under the service worker drops it)', async () => {
    const t = await boot({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const reload = vi.spyOn(t.bus.thisWindow, 'reload').mockImplementation(() => undefined);
    t.wb.addWindowTo('A', 'activity'); // still waiting out the save's debounce
    t.owner.reloadAll(false);
    const puts = vi.mocked(fetch).mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'PUT');
    expect(puts.map(([p, i]) => [p, (i as RequestInit).keepalive, JSON.parse(String((i as RequestInit).body)).folder])).toEqual([['/api/layouts', true, '/p']]);
    expect(reload).not.toHaveBeenCalled(); // until the save is answered
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloadAll: after a new version the screens reload too; otherwise they wait for main', async () => {
    const s2 = ch.window('s2');
    const t = await boot();
    const reload = vi.spyOn(t.bus.thisWindow, 'reload').mockImplementation(() => undefined);
    t.owner.reloadAll(true);
    await settle();
    expect(s2.heardOf('reload').map((m) => m.soon)).toEqual([false]);
    t.owner.reloadAll(false);
    await settle();
    expect(s2.heardOf('reload').map((m) => m.soon)).toEqual([false, true]);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
