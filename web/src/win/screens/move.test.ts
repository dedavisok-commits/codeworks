import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet, ViewKind } from '../workbook';
import { floatsOf, moveWin, winsOf, type Float } from '../docking';
import { MS, PROTOCOL, type FollowSheet, type ScreenMsg, type ScreenNo } from './protocol';
import { fakeChannel, fakeLocks, installLocks, settle, type FakeWindow } from './testkit';

const L = (...cols: ViewKind[][]): Layout => ({ cols: cols.map((vs, i) => ({ id: `c${i}`, size: 100 / cols.length, windows: vs.map((v, j) => ({ id: `${v}${i}${j}`, view: v, size: 100 / vs.length, scale: 1 })) })) });
const withFloat = (l: Layout, f: Float): Layout => ({ ...l, floats: [...(l.floats ?? []), f] });
const sheet = (sessionId: string, layout: Layout, extra: Partial<Sheet> = {}): Sheet => ({ sessionId, cwd: '/p', layout, ...extra });
const viewsOf = (l: Layout) => winsOf(l).map((w) => w.view);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const F = (sessionId: string, extra: Partial<FollowSheet> = {}): FollowSheet => ({ sessionId, tmux: `cw-${sessionId.toLowerCase()}`, cwd: '/p', interview: false, conversation: true, ...extra });
const NOTE: Float = { id: 'note1', view: 'notepad', size: 33, scale: 1.2, x: 0.5, y: 0.1, w: 0.3, h: 0.4 };

let ch: ReturnType<typeof fakeChannel>;
let locks: ReturnType<typeof fakeLocks>;
const stops: Array<() => void> = [];
const workbooks: Array<typeof import('../workbook')> = [];
let gate: Promise<void> | null = null;
const gets: string[] = [];
/** What GET /api/layouts answers for a folder (this screen's saved row). */
let rows: Record<string, Layout> = {};

/**
 * A fresh window `screen` (the page loading) with these worksheet tabs, running the registry and the move handler on
 * the fake channel. `join` (default) makes it take part, as it does once it holds its lock (main as the owner).
 */
async function boot(screen: ScreenNo, tabs: { sheets: Sheet[]; active: string | null }, { join = true } = {}) {
  vi.resetModules();
  vi.doMock('./protocol', async (orig) => ({ ...(await orig<typeof import('./protocol')>()), SCREEN: screen }));
  const bus = await import('./bus');
  const registry = await import('./registry');
  const move = await import('./move');
  const wb = await import('../workbook');
  const browser = await import('../browserRequests');
  const nav = await import('../nav');
  workbooks.push(wb);
  installLocks(locks.client('me'));
  bus.setTransportForTest(ch.window('me'));
  wb.useWorkbook.setState(tabs);
  registry.useScreens.setState({ supported: true });
  stops.push(registry.startRegistry(), move.startMoves());
  if (join) registry.useScreens.setState({ joined: true, isOwner: screen === 1 });
  await settle();
  const sheetOf = (id: string) => wb.useWorkbook.getState().sheets.find((x) => x.sessionId === id)!;
  const picks = (key: string) => browser.useBrowserPicks.getState().wins[key];
  return { bus, registry, move, wb, browser, nav, sheetOf, picks, st: () => registry.useScreens.getState() };
}

/** Another window, screen n, open (it holds its lock) and showing this session with this layout. */
async function other(n: ScreenNo, sessionId: string | null, layout: Layout | null) {
  const w = ch.window(`s${n}`);
  await locks.hold(`s${n}`, n === 1 ? 'cw-owner' : `cw-screen-${n}`);
  w.send({ t: 'screen-state', screen: n, sessionId, layout });
  await settle();
  return w;
}

/** That window answers every move sent to it. */
function acks(w: FakeWindow, n: ScreenNo, ok: boolean, reason?: string) {
  return w.listen((d) => {
    const m = d as ScreenMsg;
    if (m?.t === 'move' && m.to === n) w.send({ t: 'move-ack', id: m.id, ok, ...(reason ? { reason } : {}) });
  });
}
const moveMsg = (extra: Record<string, unknown> = {}) => ({
  t: 'move', id: 'm1', from: 2, to: 1, sessionId: 'A', win: { id: 'w9', view: 'browser', size: 50, scale: 1.1 }, rect: { x: 0.1, y: 0.2, w: 0.4, h: 0.5 },
  picks: { notes: { a: 'x' }, wait: null, unsent: null }, ...extra,
});
const follow = (sheets: FollowSheet[], active: string | null) => ({ t: 'follow', owner: 'M', sheets, active } as const);

beforeEach(() => {
  ch = fakeChannel();
  locks = fakeLocks();
  sessionStorage.clear();
  localStorage.clear();
  gate = null; gets.length = 0; rows = {};
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    if (!String(path).startsWith('/api/layouts') || init.method === 'PUT') return json({ ok: true });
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock('./protocol');
});

describe('moveToScreen (the window leaves here)', () => {
  it('a docked Browser window leaves at once, travels after its clean-up with its picks, and is gone once the screen says yes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = await boot(1, { sheets: [sheet('A', L(['conversation', 'browser'], ['files']))], active: 'A' });
    const s2 = await other(2, 'A', L(['timeline']));
    acks(s2, 2, true);
    t.browser.useBrowserPicks.getState().patch('A:browser01', { notes: { p1: 'bigger' } });
    const p = t.move.moveToScreen('A', 'browser01', 2);
    await settle();
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'files']);
    expect(s2.heardOf('move')).toEqual([]); // its clean-up runs first
    // What its clean-up (or a late answer of its own) leaves goes with it.
    t.browser.useBrowserPicks.getState().patch('A:browser01', { unsent: { text: 'x', count: 1, why: 'busy', copied: false } });
    await vi.advanceTimersByTimeAsync(MS.unmountSettle);
    await settle();
    expect(s2.heardOf('move')).toEqual([{
      t: 'move', id: expect.any(String), from: 1, to: 2, sessionId: 'A', win: { id: 'browser01', view: 'browser', size: 50, scale: 1 }, rect: null,
      picks: { notes: { p1: 'bigger' }, wait: null, unsent: { text: 'x', count: 1, why: 'busy', copied: false } }, until: expect.any(Number), v: PROTOCOL,
    }]);
    expect(await p).toEqual({ ok: true });
    expect(t.picks('A:browser01')).toBeUndefined();
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'files']);
  });

  it('the move says until when this window still takes a yes: its wait, less the time the target needs to answer', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await boot(1, { sheets: [sheet('A', L(['conversation'], ['files']))], active: 'A' });
    const s2 = await other(2, 'A', null);
    acks(s2, 2, true);
    const p = t.move.moveToScreen('A', 'files10', 2);
    await vi.advanceTimersByTimeAsync(MS.unmountSettle);
    expect(await p).toEqual({ ok: true });
    expect(s2.heardOf('move').map((m) => m.until)).toEqual([1_800_000_000_000 + MS.unmountSettle + MS.moveAck - 500]);
  });

  it('a floating window carries its place and text size; one that is not a Browser window carries no picks', async () => {
    const t = await boot(1, { sheets: [sheet('A', withFloat(L(['conversation']), NOTE))], active: 'A' });
    const s2 = await other(2, 'A', null);
    acks(s2, 2, true);
    t.browser.useBrowserPicks.getState().patch('A:note1', { notes: { a: 'stale' } });
    expect(await t.move.moveToScreen('A', 'note1', 2)).toEqual({ ok: true });
    expect(s2.heardOf('move')[0]).toMatchObject({ win: { id: 'note1', view: 'notepad', size: 33, scale: 1.2 }, rect: { x: 0.5, y: 0.1, w: 0.3, h: 0.4 }, picks: null });
    expect(t.sheetOf('A').layout).toEqual(L(['conversation']));
  });

  it('no answer: it comes back with the same id, at its place, in front; a docked one where new windows go, picks kept', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = await boot(1, { sheets: [sheet('A', withFloat(L(['conversation', 'browser']), NOTE))], active: 'A' });
    const s2 = await other(2, 'A', null);
    t.browser.useBrowserPicks.getState().patch('A:browser01', { notes: { p1: 'bigger' } });
    const p1 = t.move.moveToScreen('A', 'note1', 2);
    await vi.advanceTimersByTimeAsync(MS.unmountSettle + MS.moveAck - 1);
    expect(floatsOf(t.sheetOf('A').layout)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p1).toEqual({ ok: false, reason: "Screen 2 didn't answer." });
    expect(floatsOf(t.sheetOf('A').layout)).toEqual([NOTE]);
    expect(t.sheetOf('A').activeWin).toBe('note1');

    const p2 = t.move.moveToScreen('A', 'browser01', 2);
    await vi.advanceTimersByTimeAsync(MS.unmountSettle + MS.moveAck);
    expect(await p2).toEqual({ ok: false, reason: "Screen 2 didn't answer." });
    const back = floatsOf(t.sheetOf('A').layout).find((f) => f.id === 'browser01')!;
    expect(back).toMatchObject({ view: 'browser', size: 50, scale: 1, w: 0.36, h: 0.55 });
    expect([back.x, back.y]).toEqual([expect.closeTo(0.33), expect.closeTo(0.22)]); // the second float's cascade spot
    expect(t.sheetOf('A').activeWin).toBe('browser01');
    expect(t.picks('A:browser01')).toEqual({ notes: { p1: 'bigger' }, wait: null, unsent: null });
    expect(s2.heardOf('move').map((m) => m.win.id)).toEqual(['note1', 'browser01']);
  });

  it("the screen says no: back here, with the screen's reason (or a plain one)", async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation'], ['activity']))], active: 'A' });
    const s2 = await other(2, 'A', null);
    const no = acks(s2, 2, false, "Screen 2 doesn't show this session.");
    expect(await t.move.moveToScreen('A', 'activity10', 2)).toEqual({ ok: false, reason: "Screen 2 doesn't show this session." });
    expect(floatsOf(t.sheetOf('A').layout).map((f) => f.id)).toEqual(['activity10']);
    expect(t.sheetOf('A').activeWin).toBe('activity10');
    no();
    acks(s2, 2, false);
    expect(await t.move.moveToScreen('A', 'activity10', 2)).toEqual({ ok: false, reason: "Screen 2 couldn't take it." });
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'activity']);
  });

  it('refuses without touching anything: the screen is not open, it is already here, the window is not here, not taking part', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    expect(await t.move.moveToScreen('A', 'conversation00', 3)).toEqual({ ok: false, reason: 'Screen 3 is not open.' });
    expect(await t.move.moveToScreen('A', 'conversation00', 1)).toEqual({ ok: false, reason: 'it is already here.' });
    await other(2, 'A', null);
    expect(await t.move.moveToScreen('A', 'nope', 2)).toEqual({ ok: false, reason: 'that window is no longer here.' });
    expect(await t.move.moveToScreen('B', 'conversation00', 2)).toEqual({ ok: false, reason: 'that window is no longer here.' });
    t.registry.useScreens.setState({ isOwner: false }); // a second main window
    expect(await t.move.moveToScreen('A', 'conversation00', 2)).toEqual({ ok: false, reason: "this window isn't connected to the other screens." });
    expect(t.sheetOf('A').layout).toEqual(L(['conversation']));
    expect(ch.all.filter((x) => (x.m as ScreenMsg).t === 'move')).toEqual([]);

    const s = await boot(2, { sheets: [sheet('A', L(['files']))], active: 'A' });
    expect(await s.move.moveToScreen('A', 'files00', 1)).toEqual({ ok: false, reason: 'the main window is not open.' });
  });
});

describe('a move is not use (Window use counts nothing for it)', () => {
  it('a window moved onto this screen, and one that comes back unanswered, are not "brought to the front"', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = await boot(1, { sheets: [sheet('A', withFloat(L(['conversation']), NOTE))], active: 'A' });
    const heard: string[] = [];
    stops.push(t.wb.watchWindowUse((e) => heard.push(`${e.kind}:${e.how}`)));
    // coming in from another screen
    ch.window('s2').send(moveMsg());
    await vi.advanceTimersByTimeAsync(50);
    expect(t.sheetOf('A').activeWin).toBe('w9');
    // going out and coming back with no answer
    const s2 = await other(2, 'A', null);
    const p = t.move.moveToScreen('A', 'note1', 2);
    await vi.advanceTimersByTimeAsync(MS.unmountSettle + MS.moveAck);
    expect((await p).ok).toBe(false);
    expect(t.sheetOf('A').activeWin).toBe('note1');
    expect(s2.heardOf('move').length).toBe(1);
    expect(heard).toEqual([]);
    // while a window brought to the front by hand still counts
    t.wb.useWorkbook.getState().setActiveWin('A', 'conversation00');
    expect(heard).toEqual(['conversation:front']);
  });
});

describe('taking a window here (startMoves)', () => {
  it('lands in front of floats already stacked here, a maximized one too (Windows 11 stacking)', async () => {
    await boot(1, { sheets: [sheet('A', withFloat(withFloat(L(['conversation']), NOTE), { ...NOTE, id: 'big', max: true }))], active: 'A' });
    const { useWinCtl } = await import('../winctl');
    useWinCtl.setState({ stack: { A: ['note1', 'big'] } });
    ch.window('s2').send(moveMsg());
    await settle();
    expect(useWinCtl.getState().stack.A?.at(-1)).toBe('w9');
  });

  it('lands floating at its place, in front, with its picks; main shows its Sessions page; a second delivery changes nothing', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = ch.window('s2');
    s2.send(moveMsg());
    await settle();
    expect(floatsOf(t.sheetOf('A').layout)).toEqual([{ id: 'w9', view: 'browser', size: 50, scale: 1.1, x: 0.1, y: 0.2, w: 0.4, h: 0.5 }]);
    expect(t.sheetOf('A').activeWin).toBe('w9');
    expect(t.picks('A:w9')).toEqual({ notes: { a: 'x' }, wait: null, unsent: null });
    expect(t.nav.useNav.getState().route.page).toBe('sessions');
    expect(s2.heardOf('move-ack')).toEqual([{ t: 'move-ack', id: 'm1', ok: true, v: PROTOCOL }]);
    // The same move once more, its picks changed here since: still one window, the picks as they are here.
    t.browser.useBrowserPicks.getState().patch('A:w9', { notes: { a: 'y' } });
    t.wb.useWorkbook.getState().setActiveWin('A', 'conversation00');
    s2.send(moveMsg());
    await settle();
    expect(winsOf(t.sheetOf('A').layout).map((w) => w.id)).toEqual(['conversation00', 'w9']);
    expect(t.picks('A:w9')?.notes).toEqual({ a: 'y' });
    expect(t.sheetOf('A').activeWin).toBe('w9');
    expect(s2.heardOf('move-ack').map((a) => a.ok)).toEqual([true, true]);
  });

  it('without a usable place it goes where new windows go; picks come only with a Browser window, and junk ones not at all', async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const main = ch.window('main');
    main.send(moveMsg({ id: 'm2', from: 1, to: 2, win: { id: 'w10', view: 'notepad', size: 33, scale: 1 }, rect: null }));
    main.send(moveMsg({ id: 'm3', from: 1, to: 2, win: { id: 'w11', view: 'todo', size: 'big', scale: -1 }, rect: { x: Number.NaN, y: 0, w: 1, h: 1 } }));
    main.send(moveMsg({ id: 'm4', from: 1, to: 2, win: { id: 'w12', view: 'browser', size: 50, scale: 1 }, rect: 'here', picks: { notes: ['x'] } }));
    await settle();
    const fl = floatsOf(t.sheetOf('A').layout);
    expect(fl.map((f) => [f.id, f.size, f.scale, f.w, f.h])).toEqual([['w10', 33, 1, 0.36, 0.55], ['w11', 50, 1, 0.36, 0.55], ['w12', 50, 1, 0.36, 0.55]]);
    expect(fl.map((f) => [f.x, f.y])).toEqual([[0.3, 0.18], [expect.closeTo(0.33), expect.closeTo(0.22)], [expect.closeTo(0.36), expect.closeTo(0.26)]]);
    expect(t.browser.useBrowserPicks.getState().wins).toEqual({});
    expect(main.heardOf('move-ack').map((a) => a.ok)).toEqual([true, true, true]);
    expect(t.nav.useNav.getState().route.page).toBe('home'); // a screen has no pages
  });

  it("a screen without that worksheet yet opens it from main's tabs first (its own saved row), and switches to it only if main shows it", async () => {
    rows['/p'] = L(['activity']);
    const t = await boot(2, { sheets: [], active: null });
    t.registry.useScreens.setState({ follow: follow([F('A')], 'A') });
    const main = ch.window('main');
    main.send(moveMsg({ from: 1, to: 2, win: { id: 'w1', view: 'notepad', size: 50, scale: 1 }, rect: null, picks: null }));
    await vi.waitFor(() => expect(main.heardOf('move-ack')).toHaveLength(1));
    expect(main.heardOf('move-ack')[0]).toMatchObject({ id: 'm1', ok: true });
    expect(gets).toEqual([`/api/layouts?folder=${encodeURIComponent('/p')}&screen=2`]);
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['activity', 'notepad']);
    expect(t.sheetOf('A')).toMatchObject({ tmux: 'cw-a', activeWin: 'w1' });
    expect(t.wb.useWorkbook.getState().active).toBe('A');

    // A window of a session main doesn't show (an interview, here): its worksheet is opened, the one showing stays.
    t.registry.useScreens.setState({ follow: follow([F('A'), F('B', { interview: true })], 'A') });
    main.send(moveMsg({ id: 'm2', from: 1, to: 2, sessionId: 'B', win: { id: 'w2', view: 'todo', size: 50, scale: 1 }, rect: null, picks: null }));
    await vi.waitFor(() => expect(main.heardOf('move-ack')).toHaveLength(2));
    expect(main.heardOf('move-ack')[1]).toMatchObject({ id: 'm2', ok: true });
    expect(t.sheetOf('B')).toMatchObject({ ownLayout: true, layout: { cols: [], floats: [expect.objectContaining({ id: 'w2' })] } }); // an interview: empty, never saved
    expect(t.wb.useWorkbook.getState().active).toBe('A');
  });

  it("main's tabs not here yet (a move from the other screen got here first): it waits for them", async () => {
    const t = await boot(2, { sheets: [], active: null });
    const s3 = ch.window('s3');
    s3.send(moveMsg({ from: 3, to: 2, picks: null }));
    await settle();
    await new Promise((r) => setTimeout(r, 30));
    expect(s3.heardOf('move-ack')).toEqual([]);
    t.registry.useScreens.setState({ follow: follow([F('A')], 'A') });
    await vi.waitFor(() => expect(s3.heardOf('move-ack')).toHaveLength(1));
    expect(s3.heardOf('move-ack')[0]).toMatchObject({ ok: true });
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['browser']);
  });

  it('a screen opening the worksheet for a moved window leaves out the kinds the other windows show for that session; the moved window lands whatever its kind', async () => {
    rows['/p'] = L(['conversation', 'activity', 'notepad']);
    const t = await boot(2, { sheets: [], active: null });
    t.registry.useScreens.setState({ follow: follow([F('A')], 'A') });
    const main = await other(1, 'A', L(['conversation'])); // its Notepad is the window moving
    await other(3, 'A', L(['notepad']));
    main.send(moveMsg({ from: 1, to: 2, win: { id: 'w1', view: 'notepad', size: 50, scale: 1 }, rect: null, picks: null }));
    await vi.waitFor(() => expect(main.heardOf('move-ack')).toHaveLength(1));
    expect(main.heardOf('move-ack')[0]).toMatchObject({ id: 'm1', ok: true });
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['activity', 'notepad']);
    expect(floatsOf(t.sheetOf('A').layout).map((f) => f.id)).toEqual(['w1']);
  });

  it('a follow and a move for a session not here yet, while its row loads: its worksheet is opened once', async () => {
    rows['/p'] = L(['activity']);
    const t = await boot(2, { sheets: [], active: null });
    const { startScreen } = await import('./follow');
    const main = ch.window('main');
    await locks.hold('main', 'cw-owner');
    stops.push(startScreen(2));
    await settle();
    let release = () => {};
    gate = new Promise((r) => { release = r; });
    main.send(follow([F('A')], 'A'));
    await settle();
    main.send(moveMsg({ from: 1, to: 2, win: { id: 'w1', view: 'notepad', size: 50, scale: 1 }, rect: null, picks: null }));
    await settle();
    release();
    await vi.waitFor(() => expect(main.heardOf('move-ack')).toHaveLength(1));
    expect(main.heardOf('move-ack')[0]).toMatchObject({ id: 'm1', ok: true });
    expect(gets).toHaveLength(1);
    expect(t.wb.useWorkbook.getState().sheets.map((x) => [x.sessionId, viewsOf(x.layout)])).toEqual([['A', ['activity', 'notepad']]]);
    expect(t.wb.useWorkbook.getState().active).toBe('A');
  });

  it("says no to a window it can't read, or a session it doesn't show; answers nothing that isn't for it", async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = ch.window('s2');
    const bad = [
      moveMsg({ id: 'b1', win: { id: 'a b', view: 'notepad', size: 50, scale: 1 } }),
      moveMsg({ id: 'b2', win: { id: 'w1', view: 'constructor', size: 50, scale: 1 } }),
      moveMsg({ id: 'b3', win: null }),
      moveMsg({ id: 'b4', win: { id: 'x'.repeat(65), view: 'notepad' } }),
      moveMsg({ id: 'b5', sessionId: 7 }),
    ];
    for (const m of bad) s2.send(m);
    s2.send(moveMsg({ id: 'b6', sessionId: 'B' })); // main has no tab for B
    await settle();
    expect(s2.heardOf('move-ack').map((a) => [a.id, a.ok, a.reason])).toEqual([
      ...bad.map((m) => [m.id, false, "the window couldn't be read."]), ['b6', false, "the main window doesn't show this session."],
    ]);
    expect(t.sheetOf('A').layout).toEqual(L(['conversation']));
    expect(t.browser.useBrowserPicks.getState().wins).toEqual({});
    s2.send(moveMsg({ id: 'x1', to: 3 }));
    s2.send(moveMsg({ id: 5 }));
    await settle();
    expect(s2.heardOf('move-ack')).toHaveLength(bad.length + 1);
  });

  it('says no to a move the sender has given up on by now (its until has passed): nothing added, no picks', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = ch.window('s2');
    s2.send(moveMsg({ id: 'late', until: Date.now() - 1 }));
    await settle();
    expect(s2.heardOf('move-ack')).toMatchObject([{ id: 'late', ok: false }]);
    expect(t.sheetOf('A').layout).toEqual(L(['conversation']));
    expect(t.browser.useBrowserPicks.getState().wins).toEqual({});
    // In time; or no time it can use (an older build sends none): taken.
    s2.send(moveMsg({ id: 'soon', until: Date.now() + 2_000 }));
    s2.send(moveMsg({ id: 'junk', win: { id: 'w10', view: 'notepad', size: 50, scale: 1 }, until: 'later' }));
    await settle();
    expect(s2.heardOf('move-ack').map((a) => [a.id, a.ok])).toEqual([['late', false], ['soon', true], ['junk', true]]);
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'browser', 'notepad']);

    // A screen without that worksheet yet doesn't open it for one.
    rows['/p'] = L(['activity']);
    const s = await boot(2, { sheets: [], active: null });
    s.registry.useScreens.setState({ follow: follow([F('A')], 'A') });
    const main = ch.window('main');
    main.send(moveMsg({ id: 'late2', from: 1, to: 2, picks: null, until: Date.now() - 1 }));
    await settle();
    expect(main.heardOf('move-ack')).toMatchObject([{ id: 'late2', ok: false }]);
    expect(gets).toEqual([]);
    expect(s.wb.useWorkbook.getState().sheets).toEqual([]);
  });

  it('a screen that gets nothing from main in time, or opens the worksheet too slowly, says no and keeps the window out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const t = await boot(2, { sheets: [], active: null });
    const main = ch.window('main');
    main.send(moveMsg({ from: 1, to: 2, picks: null }));
    await vi.advanceTimersByTimeAsync(MS.moveAck - 501);
    await settle();
    expect(main.heardOf('move-ack')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(main.heardOf('move-ack')).toEqual([{ t: 'move-ack', id: 'm1', ok: false, reason: "Screen 2 doesn't show this session.", v: PROTOCOL }]);

    let release = () => {};
    gate = new Promise((r) => { release = r; });
    t.registry.useScreens.setState({ follow: follow([F('A')], 'A') });
    main.send(moveMsg({ id: 'm2', from: 1, to: 2, picks: null }));
    await vi.advanceTimersByTimeAsync(MS.moveAck);
    expect(gets).toHaveLength(1); // still opening
    release();
    await vi.advanceTimersByTimeAsync(10);
    await settle();
    expect(main.heardOf('move-ack')[1]).toMatchObject({ id: 'm2', ok: false, reason: 'Screen 2 took too long.' });
    expect(t.sheetOf('A').layout).toEqual({ cols: [] }); // the worksheet is here now, without the window: it went back
  });

  it("a screen catching up stops waiting for main's tabs at the sender's until, when that comes first", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    await boot(2, { sheets: [], active: null });
    const main = ch.window('main');
    main.send(moveMsg({ from: 1, to: 2, picks: null, until: Date.now() + 1_000 }));
    await vi.advanceTimersByTimeAsync(999);
    await settle();
    expect(main.heardOf('move-ack')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(main.heardOf('move-ack')).toMatchObject([{ id: 'm1', ok: false, reason: "Screen 2 doesn't show this session." }]);
  });

  it('not taking part (a second main window): no answer, nothing added', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' }, { join: false });
    const s2 = ch.window('s2');
    s2.send(moveMsg());
    await settle();
    expect(s2.heardOf('move-ack')).toEqual([]);
    expect(t.sheetOf('A').layout).toEqual(L(['conversation']));
  });
});

describe('waitForScreen', () => {
  it('true at once when it is open, or as soon as it says hello; false when it does not in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = await boot(1, { sheets: [], active: null });
    await other(2, null, null);
    expect(await t.move.waitForScreen(2, 1000)).toBe(true);
    let got: boolean | null = null;
    void t.move.waitForScreen(3, MS.hello + 2000).then((v) => { got = v; });
    await vi.advanceTimersByTimeAsync(MS.hello);
    expect(got).toBeNull();
    const s3 = ch.window('s3');
    s3.send({ t: 'screen-hello', screen: 3 });
    await settle();
    expect(got).toBe(true);
    s3.send({ t: 'screen-bye', screen: 3 });
    await settle();
    let late: boolean | null = null;
    void t.move.waitForScreen(3, MS.hello + 2000).then((v) => { late = v; });
    await vi.advanceTimersByTimeAsync(MS.hello + 1999);
    expect(late).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(late).toBe(false);
  });
});

describe('main and a screen, both real', () => {
  it('there and back: the same window, its place on the screen, and its picks', async () => {
    const main = await boot(1, { sheets: [sheet('A', L(['conversation'], ['browser']))], active: 'A' });
    const s2 = await boot(2, { sheets: [sheet('A', L(['timeline']))], active: 'A' });
    s2.bus.post({ t: 'screen-hello', screen: 2 }); // main answers with what it shows
    await settle();
    main.browser.useBrowserPicks.getState().patch('A:browser10', { notes: { a: 'x' } });

    expect(await main.move.moveToScreen('A', 'browser10', 2)).toEqual({ ok: true });
    expect(main.sheetOf('A').layout).toEqual(L(['conversation']));
    expect(main.picks('A:browser10')).toBeUndefined();
    expect(floatsOf(s2.sheetOf('A').layout)).toEqual([{ id: 'browser10', view: 'browser', size: 100, scale: 1, x: 0.3, y: 0.18, w: 0.36, h: 0.55 }]);
    expect(s2.sheetOf('A').activeWin).toBe('browser10');
    expect(s2.picks('A:browser10')).toEqual({ notes: { a: 'x' }, wait: null, unsent: null });

    // The owner drags it somewhere on Screen 2, notes one more pick there, then sends it back.
    s2.wb.useWorkbook.getState().update('A', (l) => moveWin(l, 'browser10', { float: { x: 0.5, y: 0.4, w: 0.3, h: 0.3 } }));
    s2.browser.useBrowserPicks.getState().patch('A:browser10', (c) => ({ notes: { ...c.notes, b: 'y' } }));
    expect(await s2.move.moveToScreen('A', 'browser10', 1)).toEqual({ ok: true });
    expect(floatsOf(main.sheetOf('A').layout)).toEqual([{ id: 'browser10', view: 'browser', size: 100, scale: 1, x: 0.5, y: 0.4, w: 0.3, h: 0.3 }]);
    expect(main.picks('A:browser10')?.notes).toEqual({ a: 'x', b: 'y' });
    expect(main.nav.useNav.getState().route.page).toBe('sessions');
    expect(s2.sheetOf('A').layout).toEqual(L(['timeline']));
  });
});

describe('Windows 11 windows: a maximized or snapped float keeps its state on the other screen (win11-windows brief)', () => {
  it('rect.max and rect.snapped travel; minimized never does', async () => {
    const t = await boot(1, { sheets: [sheet('A', withFloat(L(['conversation']), { ...NOTE, max: true, snapped: { w: 0.3, h: 0.4 }, min: true }))], active: 'A' });
    const s2 = await other(2, 'A', null);
    acks(s2, 2, true);
    expect(await t.move.moveToScreen('A', 'note1', 2)).toEqual({ ok: true });
    expect(s2.heardOf('move')[0].rect).toEqual({ x: 0.5, y: 0.1, w: 0.3, h: 0.4, max: true, snapped: { w: 0.3, h: 0.4 } });
  });

  it('a failed move puts the window back here maximized and snapped as it was', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const t = await boot(1, { sheets: [sheet('A', withFloat(L(['conversation']), { ...NOTE, max: true, snapped: { w: 0.2, h: 0.2 } }))], active: 'A' });
    await other(2, 'A', null);
    const p = t.move.moveToScreen('A', 'note1', 2);
    await vi.advanceTimersByTimeAsync(MS.unmountSettle + MS.moveAck);
    expect((await p).ok).toBe(false);
    expect(floatsOf(t.sheetOf('A').layout)).toEqual([{ ...NOTE, max: true, snapped: { w: 0.2, h: 0.2 } }]);
  });

  it('the receiving side keeps max only when exactly true and snapped only when valid', async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const main = ch.window('main');
    main.send(moveMsg({ id: 'a1', from: 1, to: 2, win: { id: 'w1', view: 'notepad', size: 33, scale: 1 }, rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.3, max: true, snapped: { w: 0.25, h: 0.5 } } }));
    main.send(moveMsg({ id: 'a2', from: 1, to: 2, win: { id: 'w2', view: 'notepad', size: 33, scale: 1 }, rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.3, max: 'yes', snapped: { w: 3, h: 0.5 }, min: true } }));
    await settle();
    const fl = floatsOf(t.sheetOf('A').layout);
    expect(fl.find((f) => f.id === 'w1')).toMatchObject({ max: true, snapped: { w: 0.25, h: 0.5 } });
    const w2 = fl.find((f) => f.id === 'w2')!;
    expect(w2).not.toHaveProperty('max');
    expect(w2).not.toHaveProperty('snapped');
    expect(w2).not.toHaveProperty('min');
    expect(t.move.readRect({ x: 0, y: 0, w: 1 })).toBeNull();
  });
});
