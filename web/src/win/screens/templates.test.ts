import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet, ViewKind } from '../workbook';
import { PROTOCOL, type ScreenNo } from './protocol';
import { fakeChannel, fakeLocks, installLocks, settle } from './testkit';

const L = (...cols: ViewKind[][]): Layout => ({ cols: cols.map((vs, i) => ({ id: `c${i}`, size: 100 / cols.length, windows: vs.map((v, j) => ({ id: `${v}${i}${j}`, view: v, size: 100 / vs.length, scale: 1 })) })) });
const sheet = (sessionId: string, layout: Layout, extra: Partial<Sheet> = {}): Sheet => ({ sessionId, cwd: '/p', layout, ...extra });
const viewsOf = (l: Layout) => [...l.cols.flatMap((c) => c.windows), ...(l.floats ?? [])].map((w) => w.view);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
/** Main's part, and a part for each extra screen. */
const TPL = { ...L(['conversation'], ['terminal']), screens: { 2: L(['activity']), 3: L(['notepad']) } };

let ch: ReturnType<typeof fakeChannel>;
let locks: ReturnType<typeof fakeLocks>;
const stops: Array<() => void> = [];
const workbooks: Array<typeof import('../workbook')> = [];
const puts: Array<Record<string, unknown>> = [];
/** While set, saves wait for it (a slow server). */
let gate: Promise<void> | null = null;
/** Saves of a screen's row (main's own layout saves carry no screen). */
const screenPuts = () => puts.filter((p) => 'screen' in p);

/**
 * A fresh window `screen` (the page loading) with these worksheet tabs, running the registry on the fake channel.
 * `join` (default) makes it take part, as it does once it holds its lock (main as the owner).
 */
async function boot(screen: ScreenNo, tabs: { sheets: Sheet[]; active: string | null }, { join = true } = {}) {
  vi.resetModules();
  vi.doMock('./protocol', async (orig) => ({ ...(await orig<typeof import('./protocol')>()), SCREEN: screen }));
  const bus = await import('./bus');
  const registry = await import('./registry');
  const templates = await import('./templates');
  const owner = await import('./owner');
  const follow = await import('./follow');
  const wb = await import('../workbook');
  workbooks.push(wb);
  installLocks(locks.client('me'));
  bus.setTransportForTest(ch.window('me'));
  vi.spyOn(bus.thisWindow, 'close').mockImplementation(() => undefined);
  wb.useWorkbook.setState(tabs);
  registry.useScreens.setState({ supported: true });
  stops.push(registry.startRegistry());
  if (join) registry.useScreens.setState({ joined: true, isOwner: screen === 1, owner: screen === 1 ? owner.ownerId() : null });
  await settle();
  const sheetOf = (id: string) => wb.useWorkbook.getState().sheets.find((x) => x.sessionId === id)!;
  return { bus, registry, templates, owner, follow, wb, sheetOf };
}

/** Another window, screen n, open (it holds its lock) and showing this session with this layout. */
async function other(n: ScreenNo, sessionId: string | null, layout: Layout | null) {
  const w = ch.window(`s${n}`);
  await locks.hold(`s${n}`, n === 1 ? 'cw-owner' : `cw-screen-${n}`);
  w.send({ t: 'screen-state', screen: n, sessionId, layout });
  await settle();
  return w;
}

beforeEach(() => {
  ch = fakeChannel();
  locks = fakeLocks();
  sessionStorage.clear();
  localStorage.clear();
  puts.length = 0;
  gate = null;
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    if (String(path).startsWith('/api/layouts') && init.method === 'PUT') {
      if (gate) await gate;
      puts.push(JSON.parse(String(init.body)));
    }
    return json({ layout: null, screens: {}, templates: {}, defaultName: null });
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

describe('templateFromScreens (Save as template)', () => {
  it("main's layout, plus each open screen showing this session (not one showing another)", async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation'], ['terminal']))], active: 'A' });
    await other(2, 'A', L(['timeline'], ['activity']));
    await other(3, 'B', L(['files']));
    expect(t.templates.templateFromScreens(t.sheetOf('A'))).toEqual({ ...L(['conversation'], ['terminal']), screens: { 2: L(['timeline'], ['activity']) } });
  });

  it('a closed screen, or one showing nothing yet, is not in it; without screen parts there is no screens key', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const s2 = await other(2, 'A', L(['timeline']));
    await other(3, null, null);
    s2.send({ t: 'screen-bye', screen: 2 });
    await settle();
    const tpl = t.templates.templateFromScreens(t.sheetOf('A'));
    expect(tpl).toEqual(L(['conversation']));
    expect(tpl).not.toHaveProperty('screens');
  });

  it("not taking part (a second main window): main's layout only", async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['conversation']))], active: 'A' }, { join: false });
    t.registry.useScreens.setState({ entries: { 2: { screen: 2, sessionId: 'A', layout: L(['timeline']) } } });
    expect(t.templates.templateFromScreens(t.sheetOf('A'))).toEqual(L(['conversation']));
  });
});

describe('applyTemplateEverywhere (Apply template)', () => {
  it("main's part here, with fresh ids; an open screen gets its part; a closed screen's part goes into its row", async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['files']))], active: 'A' });
    const s2 = await other(2, 'A', L(['todo']));
    const s3 = ch.window('s3-closed');
    await t.templates.applyTemplateEverywhere(t.sheetOf('A'), TPL);
    await settle();
    const a = t.sheetOf('A').layout;
    expect(viewsOf(a)).toEqual(['conversation', 'terminal']);
    expect(a.cols[0].windows[0].id).not.toBe('conversation00');
    expect(a).not.toHaveProperty('screens');
    expect(s2.heardOf('apply-layout')).toEqual([{ t: 'apply-layout', owner: t.owner.ownerId(), screen: 2, sessionId: 'A', folder: '/p', interview: false, layout: L(['activity']), v: PROTOCOL }]);
    expect(s3.heardOf('apply-layout')).toHaveLength(1); // everyone hears it; it names Screen 2
    expect(screenPuts()).toEqual([{ folder: '/p', screen: 3, layout: L(['notepad']) }]);
  });

  it("resolves once the closed screens' rows are saved (main then counts their windows for its chips)", async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['files']))], active: 'A' });
    let release = () => {};
    gate = new Promise((r) => { release = r; });
    let done = false;
    const p = t.templates.applyTemplateEverywhere(t.sheetOf('A'), TPL).then(() => { done = true; });
    await settle();
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'terminal']); // main's part at once
    expect(done).toBe(false);
    release();
    await p;
    expect(screenPuts().map((x) => x.screen)).toEqual([2, 3]);
  });

  it('a save that fails leaves the others to finish, and nothing is thrown', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['files']))], active: 'A' });
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      if (body.screen === 2) return new Response(JSON.stringify({ error: 'Bad layout' }), { status: 400, headers: { 'content-type': 'application/json' } });
      if (String(path).startsWith('/api/layouts') && init.method === 'PUT') puts.push(body);
      return json({ ok: true });
    }));
    await expect(t.templates.applyTemplateEverywhere(t.sheetOf('A'), TPL)).resolves.toBeUndefined();
    expect(screenPuts()).toEqual([{ folder: '/p', screen: 3, layout: L(['notepad']) }]);
  });

  it('an interview: open screens get their part (shown there, never saved), closed ones nothing', async () => {
    const t = await boot(1, { sheets: [sheet('I', L(['interview']), { ownLayout: true })], active: 'I' });
    const s2 = await other(2, 'I', null);
    await t.templates.applyTemplateEverywhere(t.sheetOf('I'), TPL);
    await settle();
    expect(s2.heardOf('apply-layout')).toEqual([expect.objectContaining({ screen: 2, sessionId: 'I', interview: true, layout: L(['activity']) })]);
    expect(screenPuts()).toEqual([]);
    expect(viewsOf(t.sheetOf('I').layout)).toEqual(['conversation', 'terminal']); // main's part, as before
  });

  it("a screen the template has no part for stays as it is (the owner's answer Q2)", async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['files']))], active: 'A' });
    const s2 = await other(2, 'A', L(['todo']));
    await t.templates.applyTemplateEverywhere(t.sheetOf('A'), { ...L(['conversation']), screens: { 3: L(['notepad']) } });
    await t.templates.applyTemplateEverywhere(t.sheetOf('A'), L(['terminal'])); // a template saved before screens
    await settle();
    expect(s2.heardOf('apply-layout')).toEqual([]);
    expect(screenPuts()).toEqual([{ folder: '/p', screen: 3, layout: L(['notepad']) }]);
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['terminal']);
  });

  it('junk changes nothing; a screen part that is no layout is skipped, an old row-shaped one still applies', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['files']))], active: 'A' });
    const s2 = await other(2, 'A', L(['todo']));
    for (const junk of [null, 'x', 5, { screens: { 2: L(['activity']) } }, { cols: 'no' }]) await t.templates.applyTemplateEverywhere(t.sheetOf('A'), junk);
    await settle();
    expect(t.sheetOf('A').layout).toEqual(L(['files']));
    expect(s2.heard.filter((m) => m.t === 'apply-layout')).toEqual([]);
    expect(screenPuts()).toEqual([]);

    const rows = { rows: [{ id: 'r0', size: 100, windows: [{ id: 'x', view: 'rules', size: 100, scale: 1 }] }] };
    await t.templates.applyTemplateEverywhere(t.sheetOf('A'), { ...L(['conversation']), screens: { 2: 'junk', 3: rows } });
    await settle();
    expect(s2.heardOf('apply-layout')).toEqual([]);
    expect(screenPuts()).toEqual([{ folder: '/p', screen: 3, layout: { cols: [{ id: expect.any(String), size: 100, windows: [{ id: 'x', view: 'rules', size: 100, scale: 1 }] }] } }]);
  });

  it('not taking part (a second main window): every screen part goes into its row', async () => {
    const t = await boot(1, { sheets: [sheet('A', L(['files']))], active: 'A' }, { join: false });
    const s2 = ch.window('s2');
    t.registry.useScreens.setState({ entries: { 2: { screen: 2, sessionId: 'A', layout: L(['todo']) } } }); // known from before, say
    await t.templates.applyTemplateEverywhere(t.sheetOf('A'), TPL);
    await settle();
    expect(s2.heard).toEqual([]);
    expect(screenPuts()).toEqual([{ folder: '/p', screen: 2, layout: L(['activity']) }, { folder: '/p', screen: 3, layout: L(['notepad']) }]);
    expect(viewsOf(t.sheetOf('A').layout)).toEqual(['conversation', 'terminal']);
  });

  it("a screen applies nothing (the template buttons are main's)", async () => {
    const t = await boot(2, { sheets: [sheet('A', L(['files']))], active: 'A' });
    const main = await other(1, 'A', L(['conversation']));
    await t.templates.applyTemplateEverywhere(t.sheetOf('A'), TPL);
    await settle();
    expect(t.sheetOf('A').layout).toEqual(L(['files']));
    expect(main.heard.filter((m) => m.t === 'apply-layout')).toEqual([]);
    expect(screenPuts()).toEqual([]);
  });
});

describe('main and a real Screen 2', () => {
  it('Save as template takes what Screen 2 shows; Apply puts it back there, and fills closed Screen 3\'s row', async () => {
    await locks.hold('main', 'cw-owner'); // Screen 2 waits in line for it: main is there
    const main = await boot(1, { sheets: [sheet('A', L(['conversation'], ['terminal']))], active: 'A' });
    const s2 = await boot(2, { sheets: [sheet('A', L(['timeline'], ['activity']))], active: 'A' }, { join: false });
    stops.push(s2.follow.startScreen(2)); // takes its lock, says hello: main answers with what it shows
    await settle();
    expect(main.registry.openScreens()).toEqual([2]);

    const tpl = main.templates.templateFromScreens(main.sheetOf('A'));
    expect(tpl.screens).toEqual({ 2: L(['timeline'], ['activity']) });
    s2.wb.addWindowTo('A', 'todo');
    main.wb.useWorkbook.getState().update('A', () => L(['files']));
    await settle();

    await main.templates.applyTemplateEverywhere(main.sheetOf('A'), { ...tpl, screens: { ...tpl.screens, 3: L(['notepad']) } });
    await settle();
    expect(viewsOf(main.sheetOf('A').layout)).toEqual(['conversation', 'terminal']);
    expect(viewsOf(s2.sheetOf('A').layout)).toEqual(['timeline', 'activity']);
    expect(s2.sheetOf('A').layout.cols[0].windows[0].id).not.toBe('timeline00');
    expect(screenPuts()).toEqual([{ folder: '/p', screen: 3, layout: L(['notepad']) }]);
  });
});
