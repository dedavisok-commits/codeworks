import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { placeFor, readSaved, writeSaved, type Here, type Monitor, type SavedScreen } from './placement';
import { MS, type ScreenNo } from './protocol';
import { fakeChannel, fakeLocks, installLocks, restoreProps, settle, stubProp } from './testkit';

/** A monitor whose taskbar takes 40 px at the bottom. */
const mon = (label: string, left: number, top: number, width = 2560, height = 1440): Monitor =>
  ({ label, left, top, width, height, availLeft: left, availTop: top, availWidth: width, availHeight: height - 40 });
const A = mon('LG HDR WQHD', 0, 0), B = mon('DELL U2720Q', 2560, 0), C = mon('Side', 5120, 0, 1920, 1080);
/** Main on A: a 16 px wide, 80 px tall frame around its page. */
const here: Here = { screenX: 100, screenY: 50, outerWidth: 1800, outerHeight: 1000, innerWidth: 1784, innerHeight: 920, availWidth: 2560, availHeight: 1400 };
const saved = (p: Partial<SavedScreen> = {}): SavedScreen => ({ open: true, left: 2660, top: 100, innerW: 1600, innerH: 900, outerW: 1616, outerH: 980, monitor: null, at: 1, ...p });

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => {
  restoreProps();
  installLocks(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock('./protocol');
});

describe('placeFor', () => {
  it('1. its saved monitor is plugged in: the same place on it, wherever that monitor is now', () => {
    // B moved from the right of A to its left; the screen keeps its place on B.
    const movedB = { ...B, left: -2560, availLeft: -2560 };
    expect(placeFor(2, saved({ monitor: B }), [A, movedB], here)).toEqual({ left: -2460, top: 100, width: 1600, height: 900, how: 'monitor' });
  });

  it('1. kept inside that monitor, and no bigger than its free area', () => {
    const smallB = mon('DELL U2720Q', 2560, 0, 1920, 1080); // the same label, now a smaller mode
    const big = saved({ left: 2560 + 1500, top: 600, innerW: 2400, innerH: 1300, outerW: 2416, outerH: 1380, monitor: B });
    expect(placeFor(2, big, [A, smallB], here)).toEqual({ left: 2560, top: 0, width: 1920 - 16, height: 1040 - 80, how: 'monitor' });
    // Partly off the right edge: pulled back in, its size kept.
    expect(placeFor(2, saved({ left: 2560 + 2000, monitor: B }), [A, B], here)).toMatchObject({ left: 2560 + 2560 - 1616, width: 1600, how: 'monitor' });
  });

  it('1. two monitors with that label: the one of the same size first, then the same place', () => {
    const twinSmall = { ...mon('DELL U2720Q', 5120, 0, 1920, 1080) };
    const twinFar = { ...B, left: 7680, availLeft: 7680 };
    expect(placeFor(2, saved({ monitor: B }), [A, twinSmall, twinFar], here)).toMatchObject({ left: 7680 + 100, how: 'monitor' });
    expect(placeFor(2, saved({ monitor: B }), [A, twinFar, B], here)).toMatchObject({ left: 2660, how: 'monitor' });
  });

  it('2. saved coordinates: as saved when no monitors are known, or when they are on one', () => {
    expect(placeFor(2, saved({ monitor: B }), null, here)).toEqual({ left: 2660, top: 100, width: 1600, height: 900, how: 'saved' });
    expect(placeFor(2, saved(), [A, B], here)).toEqual({ left: 2660, top: 100, width: 1600, height: 900, how: 'saved' });
    expect(placeFor(2, saved({ monitor: { ...B, label: '' } }), [A, B], here).how).toBe('saved');
  });

  it('3. never opened here and monitors known: filling the first monitor that has neither main nor an open screen', () => {
    expect(placeFor(2, undefined, [A, B, C], here, ['LG HDR WQHD'])).toEqual({ left: 2560, top: 0, width: 2560 - 16, height: 1400 - 80, how: 'free-monitor' });
    expect(placeFor(3, null, [A, B, C], here, ['LG HDR WQHD', 'DELL U2720Q'])).toEqual({ left: 5120, top: 0, width: 1920 - 16, height: 1040 - 80, how: 'free-monitor' });
    // Every monitor taken: near main.
    expect(placeFor(3, undefined, [A, B], here, ['LG HDR WQHD', 'DELL U2720Q']).how).toBe('near-main');
  });

  it('4. otherwise near main, each screen further down and right, at most 1600 × 1000', () => {
    expect(placeFor(2, undefined, null, here)).toEqual({ left: 160, top: 110, width: 1600, height: 1000, how: 'near-main' });
    expect(placeFor(3, undefined, [], here)).toEqual({ left: 220, top: 170, width: 1600, height: 1000, how: 'near-main' });
    expect(placeFor(2, undefined, null, { ...here, availWidth: 1366, availHeight: 728 })).toMatchObject({ width: 1246, height: 608 });
    expect(placeFor(2, undefined, null, { ...here, availWidth: 0, availHeight: 0 })).toMatchObject({ width: 320, height: 240 });
  });

  it("4. its monitor unplugged, or its place on no monitor there is now: main's monitor", () => {
    expect(placeFor(2, saved({ monitor: B }), [A], here)).toMatchObject({ left: 160, top: 110, how: 'near-main' });
    // Another monitor now stands where it was: still main's (its own monitor is gone).
    expect(placeFor(2, saved({ monitor: B }), [A, mon('Acer XB273K', 2560, 0)], here).how).toBe('near-main');
    expect(placeFor(2, saved({ left: 9000 }), [A, B], here).how).toBe('near-main');
    // A place too small to be one (nothing usable saved): as if it never opened.
    expect(placeFor(2, saved({ innerW: 0, innerH: 0 }), null, here).how).toBe('near-main');
    expect(placeFor(2, saved({ innerW: 0, innerH: 0 }), [A, B], here, ['LG HDR WQHD']).how).toBe('free-monitor');
  });
});

describe('what this PC remembers (cw-screens)', () => {
  it('readSaved: anything unreadable counts as nothing remembered', () => {
    for (const raw of ['not json', '[]', 'null', '7', '"x"', '{"2": [1]}', JSON.stringify([null, null, saved(), saved()])]) {
      localStorage.setItem('cw-screens', raw);
      expect(readSaved()).toEqual({});
    }
    localStorage.setItem('cw-screens', JSON.stringify({
      2: 'x',
      3: { open: 'yes', left: 'a', top: 5, innerW: 800, innerH: 600, outerW: null, monitor: { label: 5 }, want: { left: 1 }, at: 'now' },
      4: saved(),
    }));
    expect(readSaved()).toEqual({ 3: { open: false, left: 0, top: 5, innerW: 800, innerH: 600, outerW: 0, outerH: 0, monitor: null, want: null, at: 0 } });
    localStorage.setItem('cw-screens', JSON.stringify({ 2: saved({ monitor: { ...B, availWidth: 0 } }), 3: saved({ monitor: B, want: { left: 1, top: 2, innerW: 3, innerH: 4 } }) }));
    expect(readSaved()[2]?.monitor).toBeNull();
    expect(readSaved()[3]).toEqual(saved({ monitor: B, want: { left: 1, top: 2, innerW: 3, innerH: 4 } }));
  });

  it('writeSaved changes one screen and keeps the rest, stamped with the time', () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    writeSaved(2, { open: true, left: 10 });
    expect(readSaved()).toEqual({ 2: { open: true, left: 10, top: 0, innerW: 0, innerH: 0, outerW: 0, outerH: 0, monitor: null, want: null, at: 1_800_000_000_000 } });
    writeSaved(3, saved({ monitor: C }));
    writeSaved(2, { want: { left: 1, top: 2, innerW: 3, innerH: 4 } });
    expect(readSaved()[2]).toMatchObject({ open: true, left: 10, want: { left: 1, top: 2, innerW: 3, innerH: 4 } });
    expect(readSaved()[3]).toMatchObject({ monitor: C, open: true });
  });
});

/* ---------------- opening, tracking and monitors: a fresh window with the registry ---------------- */

const stops: Array<() => void> = [];
afterEach(() => { for (const s of stops.splice(0)) s(); });

async function boot(screen: ScreenNo = 1, { joined = true, supported = true } = {}) {
  vi.resetModules();
  vi.doMock('./protocol', async (orig) => ({ ...(await orig<typeof import('./protocol')>()), SCREEN: screen }));
  const bus = await import('./bus');
  const registry = await import('./registry');
  const placement = await import('./placement');
  const ch = fakeChannel();
  installLocks(fakeLocks().client('me'));
  bus.setTransportForTest(ch.window('me'));
  registry.useScreens.setState({ supported, joined, isOwner: screen === 1 && joined });
  stops.push(registry.startRegistry());
  await settle();
  return { registry, placement, ch, st: () => registry.useScreens.getState() };
}
function mainOn(m: Monitor = A) {
  stubProp(window, 'screenX', m.availLeft + 100);
  stubProp(window, 'screenY', m.availTop + 50);
  stubProp(screen, 'availWidth', m.availWidth);
  stubProp(screen, 'availHeight', m.availHeight);
}

describe('openScreen', () => {
  it('opens the lowest free screen near main, waits for its hello, and counts it blocked without one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mainOn();
    const open = vi.fn(() => null);
    stubProp(window, 'open', open);
    const t = await boot();
    expect(t.placement.freeScreen()).toBe(2);
    expect(t.placement.openScreen()).toBe(2);
    expect(open).toHaveBeenCalledWith('/?screen=2', '_blank', 'noopener,popup,left=160,top=110,width=1600,height=1000');
    expect(t.st().opening).toEqual({ 2: true });
    expect(readSaved()[2]?.want).toEqual({ left: 160, top: 110, innerW: 1600, innerH: 1000 });
    // While it opens: the next free one is 3, and asking for 2 again opens nothing.
    expect(t.placement.freeScreen()).toBe(3);
    expect(t.placement.openScreen(2)).toBe(2);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MS.hello - 1);
    expect(t.st().blocked).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.st()).toMatchObject({ opening: {}, blocked: [2] });
    // Its chip: a click tries again, and this time it says hello.
    expect(t.placement.openScreen(2)).toBe(2);
    expect(open).toHaveBeenCalledTimes(2);
    expect(t.st()).toMatchObject({ opening: { 2: true }, blocked: [] });
    t.ch.window('s2').send({ t: 'screen-hello', screen: 2 });
    await settle();
    await vi.advanceTimersByTimeAsync(MS.hello);
    expect(t.st()).toMatchObject({ opening: {}, blocked: [] });
    expect(t.registry.screenOpen(2)).toBe(true);
    // Open already: nothing to open. Then 3; then none is left.
    expect(t.placement.openScreen(2)).toBe(2);
    expect(t.placement.openScreen()).toBe(3);
    expect(open.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['/?screen=2', '/?screen=2', '/?screen=3']);
    expect(t.placement.openScreen()).toBeNull();
    expect(t.placement.freeScreen()).toBeNull();
  });

  it('opens nothing where screens do not work, or from a main window that is not the owner', async () => {
    const open = vi.fn(() => null);
    stubProp(window, 'open', open);
    expect((await boot(1, { supported: false })).placement.openScreen()).toBeNull();
    expect((await boot(1, { joined: false })).placement.openScreen(3)).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('a screen opens another one (Move to › Screen 3), never itself', async () => {
    const open = vi.fn(() => null);
    stubProp(window, 'open', open);
    const t = await boot(2);
    expect(t.placement.freeScreen()).toBe(3);
    expect(t.placement.openScreen(2)).toBe(2);
    expect(open).not.toHaveBeenCalled();
    expect(t.placement.openScreen(3)).toBe(3);
    expect(open.mock.calls[0]).toEqual(['/?screen=3', '_blank', expect.stringMatching(/^noopener,popup,left=-?\d+,top=-?\d+,width=\d+,height=\d+$/)]);
  });

  it('with the monitors known: on a monitor main is not on; the next one on another free monitor', async () => {
    mainOn(A);
    stubProp(window, 'outerWidth', window.innerWidth + 16); // main's frame: what a new window's is guessed to be
    stubProp(window, 'outerHeight', window.innerHeight + 80);
    const open = vi.fn(() => null);
    stubProp(window, 'open', open);
    const details = Object.assign(new EventTarget(), { screens: [A, B, C], currentScreen: A });
    stubProp(window, 'getScreenDetails', vi.fn(async () => details));
    stubProp(navigator, 'permissions', { query: vi.fn(async () => ({ state: 'granted' })) });
    const t = await boot();
    await t.placement.loadMonitors();
    t.placement.openScreen(2);
    // Screen 2 is open on B: Screen 3 goes to C.
    writeSaved(2, saved({ monitor: B }));
    t.ch.window('s2').send({ t: 'screen-hello', screen: 2 });
    await settle();
    t.placement.openScreen(3);
    expect(open.mock.calls.map((c) => (c as unknown[])[2])).toEqual([
      'noopener,popup,left=2560,top=0,width=2544,height=1320',
      'noopener,popup,left=5120,top=0,width=1904,height=960',
    ]);
  });

  it("a screen opening another (Move to › Screen 3) can't tell which monitor main is on: near itself, not filling one; a remembered monitor still counts", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mainOn(B); // this window, Screen 2, is on B; main is on A, which a screen doesn't know
    const open = vi.fn(() => null);
    stubProp(window, 'open', open);
    const details = Object.assign(new EventTarget(), { screens: [A, B, C], currentScreen: B });
    stubProp(window, 'getScreenDetails', vi.fn(async () => details));
    stubProp(navigator, 'permissions', { query: vi.fn(async () => ({ state: 'granted' })) });
    const t = await boot(2);
    await t.placement.loadMonitors();
    expect(t.placement.openScreen(3)).toBe(3);
    // Rule 4 from here: Screen 3's step down and right of this window.
    expect((open.mock.calls[0] as unknown[])[2]).toBe(`noopener,popup,left=${B.availLeft + 100 + 120},top=${B.availTop + 50 + 120},width=1600,height=1000`);
    // Remembered on C (it was opened before and placed there): there again (rule 1).
    await vi.advanceTimersByTimeAsync(MS.hello); // it never said hello: counted blocked, its chip opens it again
    writeSaved(3, saved({ left: C.availLeft + 50, top: 30, innerW: 1600, innerH: 900, monitor: C }));
    expect(t.placement.openScreen(3)).toBe(3);
    expect((open.mock.calls[1] as unknown[])[2]).toBe(`noopener,popup,left=${C.availLeft + 50},top=30,width=1600,height=900`);
  });
});

describe('in a screen: where it is', () => {
  it('trackHere saves its place now, every 2 s while showing, on resize and when the page goes away', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    stubProp(window, 'screenX', 2600);
    stubProp(window, 'screenY', 40);
    const t = await boot(2);
    let open = true;
    const stop = t.placement.trackHere(2, () => open);
    expect(readSaved()[2]).toMatchObject({ open: true, left: 2600, top: 40, innerW: window.innerWidth, innerH: window.innerHeight, outerW: window.outerWidth, outerH: window.outerHeight, monitor: null });
    // Moved (browsers send no event for that): saved within 2 s.
    stubProp(window, 'screenX', 2900);
    await vi.advanceTimersByTimeAsync(MS.position);
    expect(readSaved()[2]?.left).toBe(2900);
    // Resized: saved at once.
    stubProp(window, 'innerWidth', 900);
    window.dispatchEvent(new Event('resize'));
    expect(readSaved()[2]?.innerW).toBe(900);
    // Minimised (hidden): its coordinates mean nothing, so they are not saved.
    stubProp(document, 'visibilityState', 'hidden');
    stubProp(window, 'screenX', -32000);
    await vi.advanceTimersByTimeAsync(MS.position * 2);
    expect(readSaved()[2]?.left).toBe(2900);
    stubProp(document, 'visibilityState', 'visible');
    // The page goes away: saved with whether it should come back.
    open = false;
    stubProp(window, 'screenX', 3000);
    window.dispatchEvent(new Event('pagehide'));
    expect(readSaved()[2]).toMatchObject({ open: false, left: 3000 });
    stop();
    stubProp(window, 'screenX', 5);
    window.dispatchEvent(new Event('resize'));
    await vi.advanceTimersByTimeAsync(MS.position * 2);
    expect(readSaved()[2]?.left).toBe(3000);
  });

  it('trackHere saves the monitor once the browser may say it, and when the window moves to another', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const details = Object.assign(new EventTarget(), { screens: [A, B], currentScreen: A });
    const getScreenDetails = vi.fn(async () => details);
    stubProp(window, 'getScreenDetails', getScreenDetails);
    stubProp(navigator, 'permissions', { query: vi.fn(async () => ({ state: 'prompt' })) });
    const t = await boot(2);
    const stop = t.placement.trackHere(2);
    await t.placement.loadMonitors(); // not allowed yet: never asks
    expect(getScreenDetails).not.toHaveBeenCalled();
    expect(readSaved()[2]?.monitor).toBeNull();
    // "Remember this monitor": asked, and the monitor saved.
    await expect(t.placement.askWindowPlacement()).resolves.toBe(true);
    expect(localStorage.getItem('cw-screens-asked')).toBe('1');
    expect(readSaved()[2]?.monitor).toEqual(A);
    details.currentScreen = B;
    details.dispatchEvent(new Event('currentscreenchange'));
    expect(readSaved()[2]?.monitor).toEqual(B);
    stop();
  });

  it('correctHere: more than 40 px from where it was asked to go, it moves and sizes itself there; the request is used up', async () => {
    const t = await boot(2);
    stubProp(window, 'outerWidth', window.innerWidth + 16);
    stubProp(window, 'outerHeight', window.innerHeight + 80);
    const moveTo = vi.fn(), resizeTo = vi.fn();
    stubProp(window, 'moveTo', moveTo);
    stubProp(window, 'resizeTo', resizeTo);
    t.placement.correctHere(2); // nothing asked: nothing done
    writeSaved(2, { want: { left: 2600, top: 40, innerW: 1600, innerH: 900 } });
    t.placement.correctHere(2);
    expect(moveTo).toHaveBeenCalledWith(2600, 40);
    expect(resizeTo).toHaveBeenCalledWith(1616, 980);
    expect(readSaved()[2]?.want).toBeNull();
    // Within 40 px: left as it is. 41 px off in any one way: corrected.
    const at = { left: window.screenX, top: window.screenY, innerW: window.innerWidth, innerH: window.innerHeight };
    writeSaved(2, { want: { left: at.left + 40, top: at.top - 40, innerW: at.innerW - 40, innerH: at.innerH + 40 } });
    t.placement.correctHere(2);
    expect(moveTo).toHaveBeenCalledTimes(1);
    expect(readSaved()[2]?.want).toBeNull();
    for (const off of [{ left: at.left + 41 }, { top: at.top - 41 }, { innerW: at.innerW + 41 }, { innerH: at.innerH - 41 }]) {
      writeSaved(2, { want: { ...at, ...off } });
      t.placement.correctHere(2);
    }
    expect(moveTo).toHaveBeenCalledTimes(5);
  });
});

describe('the Window Management permission', () => {
  it('wmPermission: unsupported without the API; otherwise what the browser says, "prompt" when it can\'t say', async () => {
    const t = await boot(2);
    expect(await t.placement.wmPermission()).toBe('unsupported');
    stubProp(window, 'getScreenDetails', vi.fn());
    let answer: () => Promise<{ state: string }> = async () => ({ state: 'granted' });
    stubProp(navigator, 'permissions', { query: vi.fn(() => answer()) });
    expect(await t.placement.wmPermission()).toBe('granted');
    answer = async () => ({ state: 'denied' });
    expect(await t.placement.wmPermission()).toBe('denied');
    answer = async () => { throw new TypeError("'window-management' is not a valid PermissionName"); };
    expect(await t.placement.wmPermission()).toBe('prompt');
  });

  it('loadMonitors: nothing until allowed; allowed later (in a screen), main learns them then, and places screens by them', async () => {
    mainOn(A);
    const open = vi.fn(() => null);
    stubProp(window, 'open', open);
    const details = Object.assign(new EventTarget(), { screens: [A, B], currentScreen: A });
    const getScreenDetails = vi.fn(async () => details);
    stubProp(window, 'getScreenDetails', getScreenDetails);
    const status = Object.assign(new EventTarget(), { state: 'prompt' });
    stubProp(navigator, 'permissions', { query: vi.fn(async () => status) });
    const t = await boot();
    await t.placement.loadMonitors();
    await t.placement.loadMonitors(); // (StrictMode: twice)
    expect(getScreenDetails).not.toHaveBeenCalled();
    status.state = 'granted';
    status.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(getScreenDetails).toHaveBeenCalledTimes(1));
    await settle();
    t.placement.openScreen(2);
    expect((open.mock.calls[0] as unknown[])[2]).toMatch(/^noopener,popup,left=2560,top=0,/);
  });

  it('askWindowPlacement: refused, or no API, gives false (still marked asked); isExtended reads the browser', async () => {
    const t = await boot(2);
    await expect(t.placement.askWindowPlacement()).resolves.toBe(false);
    expect(t.placement.wasAsked()).toBe(true);
    stubProp(window, 'getScreenDetails', vi.fn(async () => { throw new DOMException('denied', 'NotAllowedError'); }));
    await expect(t.placement.askWindowPlacement()).resolves.toBe(false);
    expect(readSaved()[2]?.monitor ?? null).toBeNull();
    expect(t.placement.isExtended()).toBe(false);
    stubProp(screen, 'isExtended', true);
    expect(t.placement.isExtended()).toBe(true);
  });
});
