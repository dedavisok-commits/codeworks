import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet, ViewKind } from '../workbook';
import { MS, PROTOCOL, type ScreenNo } from './protocol';
import { fakeChannel, fakeLocks, installLocks, settle } from './testkit';

const L = (...cols: ViewKind[][]): Layout => ({ cols: cols.map((vs, i) => ({ id: `c${i}`, size: 100 / cols.length, windows: vs.map((v, j) => ({ id: `${v}${i}${j}`, view: v, size: 100 / vs.length, scale: 1 })) })) });
const sheet = (sessionId: string, layout: Layout = L(['conversation'])): Sheet => ({ sessionId, cwd: '/p', layout });

let ch: ReturnType<typeof fakeChannel>;
let locks: ReturnType<typeof fakeLocks>;
const stops: Array<() => void> = [];
const workbooks: Array<typeof import('../workbook')> = [];

/**
 * A fresh window `screen` running the registry on the fake channel. `join` (default) makes it take part as it would
 * once it holds its lock: main as the owner, a screen as itself; `join: false` leaves that to the test.
 */
async function boot(screen: ScreenNo, { join = true } = {}) {
  vi.resetModules();
  vi.doMock('./protocol', async (orig) => ({ ...(await orig<typeof import('./protocol')>()), SCREEN: screen }));
  const bus = await import('./bus');
  const registry = await import('./registry');
  const wb = await import('../workbook');
  workbooks.push(wb);
  installLocks(locks.client('me'));
  bus.setTransportForTest(ch.window('me'));
  registry.useScreens.setState({ supported: true });
  stops.push(registry.startRegistry());
  const joinNow = () => registry.useScreens.setState({ joined: true, isOwner: screen === 1 });
  if (join) joinNow();
  await settle();
  const st = () => registry.useScreens.getState();
  return { bus, registry, wb, st, joinNow };
}

beforeEach(() => {
  ch = fakeChannel();
  locks = fakeLocks();
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(() => {
  for (const s of stops.splice(0)) s();
  for (const w of workbooks.splice(0)) w.flushSaves(); // layout saves still waiting: sent to the fake fetch now
  vi.unstubAllGlobals();
  installLocks(null);
  delete (window as unknown as { __cwScreens?: unknown }).__cwScreens;
  vi.useRealTimers();
  vi.doUnmock('./protocol');
});

describe('what the other windows show', () => {
  it('keeps each other window\'s state (never its own), and answers hellos and roll-calls with its own', async () => {
    const s2 = ch.window('s2'), s3 = ch.window('s3');
    const { wb, st } = await boot(1);
    wb.useWorkbook.setState({ sheets: [sheet('A', L(['conversation', 'activity']))], active: 'A' });
    s2.send({ t: 'screen-state', screen: 2, sessionId: 'A', layout: L(['timeline']) });
    s2.send({ t: 'screen-state', screen: 1, sessionId: 'X', layout: L(['files']) }); // "main" is this window
    s2.send({ t: 'screen-state', screen: 7, sessionId: 'X', layout: null });
    await settle();
    expect(st().entries).toEqual({ 2: { screen: 2, sessionId: 'A', layout: L(['timeline']) } });

    // A screen's hello: known from now on (nothing shown yet), and told what main shows.
    s3.send({ t: 'screen-hello', screen: 3 });
    await settle();
    expect(st().entries[3]).toEqual({ screen: 3, sessionId: null, layout: null });
    expect(s3.heardOf('screen-state').at(-1)).toEqual({ t: 'screen-state', screen: 1, sessionId: 'A', layout: L(['conversation', 'activity']), v: PROTOCOL });

    // A hello from a screen that already said what it shows keeps that; a roll-call gets an answer too.
    const said = s2.heardOf('screen-state').length;
    s2.send({ t: 'screen-hello', screen: 2 });
    s2.send({ t: 'roll-call', owner: 'M' });
    await settle();
    expect(st().entries[2]?.layout).toEqual(L(['timeline']));
    expect(s2.heardOf('screen-state')).toHaveLength(said + 2);

    // Goodbye: forgotten.
    s2.send({ t: 'screen-bye', screen: 2 });
    await settle();
    expect(Object.keys(st().entries)).toEqual(['3']);
  });

  it('a hello clears that screen from opening and blocked', async () => {
    const s2 = ch.window('s2');
    const { registry, st } = await boot(1);
    registry.useScreens.setState({ opening: { 2: true, 3: true }, blocked: [2, 3] });
    s2.send({ t: 'screen-hello', screen: 2 });
    await settle();
    expect(st().opening).toEqual({ 3: true });
    expect(st().blocked).toEqual([3]);
  });

  it('says what it shows when it joins and whenever that changes, and only then', async () => {
    const main = ch.window('main');
    const { wb, joinNow } = await boot(2, { join: false });
    const said = () => main.heardOf('screen-state').map((m) => [m.screen, m.sessionId, m.layout]);
    wb.useWorkbook.setState({ sheets: [sheet('A', L(['files'])), sheet('B', L(['notepad']))], active: 'A' });
    await settle();
    expect(said()).toEqual([]); // not joined yet: says nothing
    joinNow();
    await settle();
    expect(said()).toEqual([[2, 'A', L(['files'])]]);
    // B isn't shown here; A's layout the same again: nothing to say.
    wb.useWorkbook.getState().update('B', () => L(['errors']));
    wb.useWorkbook.getState().update('A', () => L(['files']));
    await settle();
    expect(said()).toHaveLength(1);
    wb.useWorkbook.getState().update('A', () => L(['files', 'timeline']));
    wb.useWorkbook.getState().setActive('B');
    await settle();
    expect(said()).toEqual([[2, 'A', L(['files'])], [2, 'A', L(['files', 'timeline'])], [2, 'B', L(['errors'])]]);
    // Main says hello (it reloaded): a screen tells it again.
    main.send({ t: 'main-hello', owner: 'M' });
    await settle();
    expect(said()).toHaveLength(4);
  });

  it("main showing a fallback (its project's row not read yet) says so with its windows; once the row is in, without", async () => {
    const s2 = ch.window('s2');
    const { wb } = await boot(1);
    const said = () => s2.heardOf('screen-state').map((m) => [m.sessionId, m.layout, m.fallback]);
    const shown = L(['conversation', 'terminal']);
    wb.useWorkbook.setState({ sheets: [{ ...sheet('A', shown), fallback: shown }], active: 'A' });
    await settle();
    expect(said().at(-1)).toEqual(['A', shown, true]);
    // Changed by the owner meanwhile: kept as it is, and no longer a fallback.
    wb.useWorkbook.setState({ sheets: [sheet('A', shown)] });
    await settle();
    expect(said().at(-1)).toEqual(['A', shown, undefined]);
    wb.useWorkbook.setState({ sheets: [sheet('A', L(['files']))] });
    await settle();
    expect(said().at(-1)).toEqual(['A', L(['files']), undefined]);
  });

  it("a screen sends main's fallback the requests for its windows, but doesn't count them as shown (it would leave them out of its own row)", async () => {
    const main = ch.window('main');
    const { registry, st } = await boot(2);
    main.send({ t: 'screen-state', screen: 1, sessionId: 'A', layout: L(['conversation', 'terminal']), fallback: true });
    await settle();
    expect(st().entries[1]).toEqual({ screen: 1, sessionId: 'A', layout: L(['conversation', 'terminal']), fallback: true });
    expect(registry.viewOnScreens('A', 'conversation')).toEqual([1]);
    expect(registry.viewsElsewhere('A').size).toBe(0);
    // Its row is in.
    main.send({ t: 'screen-state', screen: 1, sessionId: 'A', layout: L(['terminal']) });
    await settle();
    expect(st().entries[1]).toEqual({ screen: 1, sessionId: 'A', layout: L(['terminal']) });
    expect([...registry.viewsElsewhere('A')]).toEqual(['terminal']);
  });

  it('a window that takes no part (a second main window) neither speaks nor keeps anything', async () => {
    const s2 = ch.window('s2');
    const { wb, st, registry } = await boot(1, { join: false });
    registry.useScreens.setState({ joined: true, isOwner: false });
    expect(registry.participating()).toBe(false);
    wb.useWorkbook.setState({ sheets: [sheet('A')], active: 'A' });
    s2.send({ t: 'screen-state', screen: 2, sessionId: 'A', layout: L(['files']) });
    s2.send({ t: 'screen-hello', screen: 3 });
    s2.send({ t: 'roll-call', owner: 'M' });
    await settle();
    expect(st().entries).toEqual({});
    expect(s2.heard).toEqual([]);
  });
});

describe('liveness', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] }); });

  it('every 5 s, screens whose lock is no longer held are forgotten', async () => {
    const s2 = ch.window('s2'), s3 = ch.window('s3');
    const letGo2 = await locks.hold('s2', 'cw-screen-2');
    const { st } = await boot(1);
    s2.send({ t: 'screen-state', screen: 2, sessionId: 'A', layout: L(['files']) });
    s3.send({ t: 'screen-state', screen: 3, sessionId: 'A', layout: L(['notepad']) }); // its window has gone (no lock)
    await settle();
    await vi.advanceTimersByTimeAsync(MS.liveness - 1);
    expect(Object.keys(st().entries)).toEqual(['2', '3']);
    await vi.advanceTimersByTimeAsync(1);
    expect(Object.keys(st().entries)).toEqual(['2']);
    letGo2();
    await vi.advanceTimersByTimeAsync(MS.liveness);
    expect(st().entries).toEqual({});
  });

  it('in a screen, main is forgotten once nobody holds cw-owner', async () => {
    const main = ch.window('main');
    const letGo = await locks.hold('main', 'cw-owner');
    const { st } = await boot(2);
    main.send({ t: 'screen-state', screen: 1, sessionId: 'A', layout: L(['conversation']) });
    await settle();
    await vi.advanceTimersByTimeAsync(MS.liveness);
    expect(st().entries[1]?.sessionId).toBe('A');
    letGo();
    await vi.advanceTimersByTimeAsync(MS.liveness);
    expect(st().entries).toEqual({});
  });

  it('keeps a screen heard from while the lock check was under way', async () => {
    const s3 = ch.window('s3');
    const { st } = await boot(1);
    const mine = locks.client('me');
    let open = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    // The check reads the locks at once and answers late; meanwhile screen 3 takes its lock and says hello.
    installLocks({ request: mine.request, query: async () => { const snap = await mine.query(); await gate; return snap; } });
    await vi.advanceTimersByTimeAsync(MS.liveness);
    await locks.hold('s3', 'cw-screen-3');
    s3.send({ t: 'screen-hello', screen: 3 });
    await settle();
    open();
    await settle();
    expect(st().entries[3]).toBeDefined();
    await vi.advanceTimersByTimeAsync(MS.liveness);
    expect(st().entries[3]).toBeDefined();
  });

  it('stops: no more listening, saying or checking', async () => {
    const { wb, st } = await boot(1);
    const s2 = ch.window('s2');
    const query = vi.spyOn(locks.client('me'), 'query');
    installLocks({ request: locks.client('me').request, query });
    for (const s of stops.splice(0)) s();
    s2.send({ t: 'screen-state', screen: 2, sessionId: 'A', layout: L(['files']) });
    wb.useWorkbook.setState({ sheets: [sheet('A')], active: 'A' });
    await vi.advanceTimersByTimeAsync(3 * MS.liveness);
    expect(st().entries).toEqual({});
    expect(s2.heard).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('which windows show what', () => {
  it('viewOnScreens, viewsElsewhere, screenOpen and openScreens, seen from Screen 2', async () => {
    const { registry, wb } = await boot(2);
    wb.useWorkbook.setState({ sheets: [sheet('A', L(['files']))], active: 'A' }); // this window: never counted
    const floating: Layout = { ...L(['conversation']), floats: [{ id: 'f', view: 'timeline', size: 50, scale: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] };
    registry.useScreens.setState({ entries: { 1: { screen: 1, sessionId: 'A', layout: L(['conversation', 'activity']) }, 3: { screen: 3, sessionId: 'A', layout: floating } } });
    expect(registry.viewOnScreens('A', 'conversation')).toEqual([1, 3]);
    expect(registry.viewOnScreens('A', 'timeline')).toEqual([3]);
    expect(registry.viewOnScreens('A', 'files')).toEqual([]);
    expect(registry.viewOnScreens('B', 'conversation')).toEqual([]);
    expect([...registry.viewsElsewhere('A')].sort()).toEqual(['activity', 'conversation', 'timeline']);
    expect(registry.viewsElsewhere('B').size).toBe(0);
    expect([registry.screenOpen(1), registry.screenOpen(2), registry.screenOpen(3)]).toEqual([true, true, true]);
    expect(registry.openScreens()).toEqual([2, 3]);
    registry.dropEntry(3);
    registry.dropEntry(1);
    expect([registry.screenOpen(1), registry.screenOpen(3), registry.openScreens()]).toEqual([false, false, [2]]);
  });

  it('main sees an extra screen as open only while it is known; a window with nothing shown counts for nothing', async () => {
    const { registry } = await boot(1);
    expect(registry.openScreens()).toEqual([]);
    registry.useScreens.setState({ entries: { 3: { screen: 3, sessionId: null, layout: null } } });
    expect(registry.openScreens()).toEqual([3]);
    expect(registry.viewsElsewhere('A').size).toBe(0);
    expect(registry.viewOnScreens('A', 'conversation')).toEqual([]);
  });

  it('the e2e hook is there only with cw-e2e set', async () => {
    const plain = await boot(1);
    expect((window as unknown as { __cwScreens?: unknown }).__cwScreens).toBeUndefined();
    localStorage.setItem('cw-e2e', '1');
    const e2e = await boot(1);
    expect((window as unknown as { __cwScreens?: unknown }).__cwScreens).toBe(e2e.registry.useScreens);
    expect(e2e.registry.useScreens).not.toBe(plain.registry.useScreens);
  });
});
