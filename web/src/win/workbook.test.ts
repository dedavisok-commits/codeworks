import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { membersOf, moveWin } from './docking';
import type { Layout, Sheet, Template, ViewKind, Win } from './workbook';

type Workbook = typeof import('./workbook');

// The layouts routes as the server keeps them (server/src/routes/v2.ts): main's row `layout:<folder>`, Screen N's
// `layout@N:<folder>` (every screen's row comes with a folder's GET, as `screens`), and the templates with the
// startup default.
const rows = new Map<string, unknown>();
let templates: Record<string, unknown> = {};
let defaultName: string | null = null;
let failGet = false;
/** A lapsed login: a GET gets the login gate's 401 "Not logged in". */
let loggedOut = false;
/** An older server: its GET has no `screens`. */
let noScreens = false;
/** While set, a GET waits for it (to let another open() of the same session finish first). */
let gate: Promise<void> | null = null;
/** While set, a GET never answers (a connection gone dead): only giving it up ends it, as with fetch (`dropped`). */
let stuck = false;
const dropped: string[] = [];
const gets: string[] = [];
const puts: Array<{ body: Record<string, unknown>; keepalive: boolean | undefined }> = [];

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
async function server(path: string, init: RequestInit = {}): Promise<Response> {
  const u = new URL(path, 'https://cw.test');
  if (u.pathname !== '/api/layouts') return reply(404, { error: 'Not found' });
  if (init.method === 'PUT') {
    puts.push({ body: JSON.parse(String(init.body)), keepalive: init.keepalive });
    return reply(200, { ok: true });
  }
  gets.push(path);
  if (stuck) return new Promise<Response>((_, fail) => init.signal?.addEventListener('abort', () => { dropped.push(path); fail(new DOMException('The operation was aborted.', 'AbortError')); }));
  if (gate) await gate;
  if (loggedOut) return reply(401, { error: 'Not logged in' });
  if (failGet) return reply(500, { error: 'Down' });
  const folder = u.searchParams.get('folder'), screen = u.searchParams.get('screen');
  const key = !folder ? null : screen ? `layout@${screen}:${folder}` : `layout:${folder}`;
  const screens = folder ? { 2: rows.get(`layout@2:${folder}`) ?? null, 3: rows.get(`layout@3:${folder}`) ?? null } : {};
  return reply(200, { layout: key ? rows.get(key) ?? null : null, ...(noScreens ? {} : { screens }), templates, defaultName });
}

let app: typeof import('../store/app');
const loaded: Workbook[] = [];
/** A fresh copy of the workbook module, as the window `screen` (1 = main) loads it. */
async function load(screen: 1 | 2 | 3 = 1): Promise<Workbook> {
  vi.resetModules();
  vi.doMock('./screens/protocol', async (orig) => ({ ...(await orig<typeof import('./screens/protocol')>()), SCREEN: screen }));
  const m = await import('./workbook');
  app = await import('../store/app');
  loaded.push(m);
  return m;
}

const W = (id: string, view: ViewKind, size = 50): Win => ({ id, view, size, scale: 1 });
/** One column per list of views. */
const L = (...cols: ViewKind[][]): Layout => ({ cols: cols.map((vs, i) => ({ id: `col${i}`, size: 100 / cols.length, windows: vs.map((v, j) => W(`${v}${i}${j}`, v, 100 / vs.length)) })) });
const sheet = (sessionId: string, cwd: string, layout: Layout = L(['conversation']), extra: Partial<Sheet> = {}): Sheet => ({ sessionId, cwd, layout, ...extra });
/** Every window's kind, a group's tabs too (in tab order). */
const viewsOf = (l: Layout) => [...l.cols.flatMap((c) => c.windows), ...(l.floats ?? [])].flatMap((w) => membersOf(w).map((m) => m.view));
const idsOf = (l: Layout) => [...l.cols.map((c) => c.id), ...[...l.cols.flatMap((c) => c.windows), ...(l.floats ?? [])].flatMap((w) => membersOf(w).map((m) => m.id))];
const later = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

beforeEach(() => {
  rows.clear(); templates = {}; defaultName = null; failGet = false; loggedOut = false; noScreens = false; gate = null; stuck = false; dropped.length = 0; gets.length = 0; puts.length = 0;
  vi.stubGlobal('fetch', vi.fn(server));
  sessionStorage.clear(); localStorage.clear();
});
afterEach(() => {
  // Nothing left waiting to be sent during the next test, and no worksheets for a copy still listening to the
  // window's events (a later test's storage event) to act on.
  for (const m of loaded.splice(0)) { m.flushSaves(); m.useWorkbook.setState({ sheets: [], active: null }); }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock('./screens/protocol');
});

describe('ids', () => {
  it('window and column ids fit the Browser tab key and differ between windows started in the same millisecond', async () => {
    // Every CodeWorks window counts from 0, and a window moved to another screen keeps its id.
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const one = await load(1), two = await load(2);
    const all = [one, two].flatMap((m) => [...idsOf(m.defaultLayout()), ...idsOf(m.cloneLayout(L(['files'], ['notepad']))), m.newWin('activity').id]);
    // The standard layout: 3 columns and every window of its 7 spots, a group's tabs too.
    expect(all).toHaveLength(2 * (idsOf(one.defaultLayout()).length + 4 + 1));
    expect(idsOf(one.defaultLayout()).length).toBeGreaterThan(3 + 7);
    for (const id of all) expect(id).toMatch(/^w[\w-]{1,63}$/);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('layouts and templates', () => {
  it('cloneLayout gives every column, window and float a fresh id, and keeps the rest', async () => {
    const m = await load();
    const l: Layout = { ...L(['conversation', 'terminal']), floats: [{ ...W('f', 'notepad'), scale: 1.4, x: 0.1, y: 0.2, w: 0.3, h: 0.4 }] };
    const c = m.cloneLayout(l);
    expect(idsOf(c).filter((id) => idsOf(l).includes(id))).toEqual([]);
    expect(new Set(idsOf(c)).size).toBe(idsOf(l).length);
    expect(viewsOf(c)).toEqual(viewsOf(l));
    expect(c.cols[0].windows.map((w) => w.size)).toEqual([50, 50]);
    expect(c.floats![0]).toMatchObject({ view: 'notepad', scale: 1.4, x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  });

  it("normalizeLayout keeps only main's part of a template, and still turns old row layouts into columns", async () => {
    const m = await load();
    const main = L(['conversation'], ['terminal']);
    const t: Template = { ...main, screens: { '2': L(['activity']) } };
    expect(m.normalizeLayout(t)).toEqual(main);
    expect(m.normalizeLayout(t)).not.toHaveProperty('screens');
    const legacy = { rows: [{ id: 'r1', size: 60, windows: [W('a', 'conversation', 40), W('b', 'terminal', 60)] }, { id: 'r2', size: 40, windows: [W('c', 'files', 100)] }] };
    const n = m.normalizeLayout(legacy)!;
    expect(n.cols.map((c) => c.windows.map((w) => [w.id, w.size]))).toEqual([[['a', 60], ['c', 40]], [['b', 60]]]);
    expect(n.cols.map((c) => c.size)).toEqual([40, 60]);
  });

  it("templateScreen finds a screen's part of a template, and nothing in anything else", async () => {
    const m = await load();
    const two = L(['activity'], ['timeline']);
    const t: Template = { ...L(['conversation']), screens: { '2': two } };
    expect(m.templateScreen(t, 2)).toEqual(two);
    expect(m.templateScreen(t, 3)).toBeNull();
    // A part saved as old rows is read like any saved layout.
    expect(m.templateScreen({ ...t, screens: { '3': { rows: [{ id: 'r', size: 100, windows: [W('a', 'files', 100)] }] } } }, 3)?.cols[0].windows[0].id).toBe('a');
    const badView = { cols: [{ id: 'c', size: 100, windows: [{ id: 'w', view: 'No such window!', size: 100, scale: 1 }] }] };
    for (const junk of [undefined, null, 'x', 7, L(['files']), { screens: 'x' }, { screens: [two, two, two] }, { screens: { 2: { nope: 1 } } }, { screens: { 2: badView } }])
      expect(m.templateScreen(junk, 2)).toBeNull();
  });

  it('a window of a kind this build doesn\'t know (a newer CodeWorks added it) is kept as it is, docked or floating, so its layout is never thrown away', async () => {
    const m = await load();
    // Saved by a newer build: a docked window and a floating one of kinds this one doesn't have.
    const newer = { cols: [{ id: 'c0', size: 60, windows: [W('a', 'conversation', 70), { id: 'b', view: 'brainstorm', size: 30, scale: 1.2 }] }, { id: 'c1', size: 40, windows: [W('c', 'terminal', 100)] }], floats: [{ id: 'f', view: 'ideas-board', size: 50, scale: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] };
    expect(m.normalizeLayout(newer)).toEqual(newer);
    expect(m.templateScreen({ ...L(['files']), screens: { 2: newer } }, 2)).toEqual(newer);
    expect(m.viewInfo('brainstorm')).toEqual({ label: 'Needs a newer CodeWorks', color: '#6b7280' });
    expect(m.viewInfo('ideas')).toEqual(m.VIEWS.ideas);
    expect(m.viewInfo('constructor').label).toBe('Needs a newer CodeWorks');
    // Not a window kind at all: the layout is refused (docked) or the window left out (floating), as before.
    for (const view of ['No such window!', '', 7, null]) {
      expect(m.normalizeLayout({ cols: [{ id: 'c', size: 100, windows: [{ id: 'w', view, size: 100, scale: 1 }] }] })).toBeNull();
      expect(m.normalizeLayout({ ...L(['files']), floats: [{ id: 'f', view, size: 50, scale: 1, x: 0, y: 0, w: 0.5, h: 0.5 }] })).toEqual(L(['files']));
    }
  });

  it("withScreens adds the screens' parts to main's layout, with no screens key when there are none", async () => {
    const m = await load();
    const main = L(['conversation']), two = L(['activity']), three = L(['timeline']);
    expect(m.withScreens(main, {})).toEqual(main);
    expect(m.withScreens(main, {})).not.toHaveProperty('screens');
    expect(m.withScreens(main, { '2': two })).toEqual({ ...main, screens: { '2': two } });
    expect(m.withScreens(main, { '2': undefined, '3': three })).toEqual({ ...main, screens: { '3': three } });
    // Parts the layout already carried don't stay: only the screens given now.
    const old: Template = { ...main, screens: { '2': two } };
    expect(m.withScreens(old, { '3': three })).toEqual({ ...main, screens: { '3': three } });
    expect(m.withScreens(old, {})).toEqual(main);
    // Each window reads back its own part.
    const t = m.withScreens(main, { '2': two, '3': three });
    expect([m.normalizeLayout(t), m.templateScreen(t, 2), m.templateScreen(t, 3)]).toEqual([main, two, three]);
  });
});

describe('saving the layout', () => {
  it('main saves its own row 800 ms after the last change, once, with no screen number', async () => {
    later();
    const m = await load(1);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p')] });
    m.useWorkbook.getState().update('S1', (l) => ({ ...l, cols: [...l.cols, { id: 'x', size: 50, windows: [W('t', 'terminal', 100)] }] }));
    vi.advanceTimersByTime(500);
    m.addWindowTo('S1', 'timeline'); // another change starts the wait again
    vi.advanceTimersByTime(799);
    expect(puts).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toEqual({ folder: '/p', layout: m.useWorkbook.getState().sheets[0].layout });
    expect(puts[0].body).not.toHaveProperty('screen');
    expect(puts[0].keepalive).toBeUndefined();
    expect(viewsOf(puts[0].body.layout as Layout)).toEqual(['conversation', 'terminal', 'timeline']);
    vi.advanceTimersByTime(5000);
    expect(puts).toHaveLength(1);
  });

  it('a screen saves its own row (screen: N); each folder waits on its own', async () => {
    later();
    const m = await load(2);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p'), sheet('S2', '/q')] });
    m.addWindowTo('S1', 'activity');
    m.addWindowTo('S2', 'timeline');
    vi.advanceTimersByTime(800);
    expect(puts.map((p) => [p.body.folder, p.body.screen, viewsOf(p.body.layout as Layout)])).toEqual([['/p', 2, ['conversation', 'activity']], ['/q', 2, ['conversation', 'timeline']]]);
  });

  it("an interview's layout is never saved", async () => {
    later();
    const m = await load(2);
    m.useWorkbook.setState({ sheets: [sheet('I1', '/p', L(['conversation']), { ownLayout: true })] });
    m.addWindowTo('I1', 'activity');
    vi.advanceTimersByTime(5000);
    m.flushSaves();
    expect(puts).toEqual([]);
  });

  it('flushSaves sends what is still waiting at once, as keepalive requests, and only once', async () => {
    later();
    const m = await load(3);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p'), sheet('S2', '/q')] });
    m.addWindowTo('S1', 'activity');
    m.addWindowTo('S2', 'timeline');
    vi.advanceTimersByTime(400);
    m.flushSaves();
    expect(puts.map((p) => [p.body.folder, p.body.screen, p.keepalive])).toEqual([['/p', 3, true], ['/q', 3, true]]);
    vi.advanceTimersByTime(5000);
    m.flushSaves();
    expect(puts).toHaveLength(2);
  });

  it('the page going away (closed or reloaded) sends the waiting save', async () => {
    later();
    const m = await load(1);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p')] });
    m.addWindowTo('S1', 'activity');
    window.dispatchEvent(new Event('pagehide'));
    expect(puts.map((p) => [p.body.folder, 'screen' in p.body, p.keepalive])).toEqual([['/p', false, true]]);
  });
});

describe('afterSaves (a page closing or reloading itself)', () => {
  it('runs at once when nothing is waiting', async () => {
    const m = await load(2);
    const fn = vi.fn();
    m.afterSaves(fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(puts).toEqual([]);
  });

  it('sends what is waiting first and runs once it is answered, or after the wait at most, and only once', async () => {
    const m = await load(2);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p')] });
    m.addWindowTo('S1', 'activity');
    let answer = () => {};
    const held = new Promise<void>((r) => { answer = r; });
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => { const r = await server(path, init); await held; return r; }));
    const fn = vi.fn();
    m.afterSaves(fn);
    expect(puts.map((p) => [p.body.folder, p.body.screen, p.keepalive])).toEqual([['/p', 2, true]]);
    await new Promise((r) => setTimeout(r, 0));
    expect(fn).not.toHaveBeenCalled(); // not answered yet
    answer();
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
    // Never answered: it goes ahead after the wait.
    later();
    m.addWindowTo('S1', 'timeline');
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => { await server(path, init); return new Promise<Response>(() => undefined); }));
    const fn2 = vi.fn();
    m.afterSaves(fn2, 500);
    expect(puts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(499);
    expect(fn2).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fn2).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fn2).toHaveBeenCalledTimes(1);
  });

  it('also waits for a save already sent and not answered yet (its debounce ran just before)', async () => {
    later();
    const m = await load(2);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p')] });
    let answer = () => {};
    const held = new Promise<void>((r) => { answer = r; });
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => { const r = await server(path, init); await held; return r; }));
    m.addWindowTo('S1', 'activity');
    await vi.advanceTimersByTimeAsync(800); // the debounced save goes out, unanswered
    expect(puts.map((p) => p.keepalive)).toEqual([undefined]); // an ordinary save
    const fn = vi.fn();
    m.afterSaves(fn);
    expect(puts).toHaveLength(1); // nothing new to send
    await vi.advanceTimersByTimeAsync(100);
    expect(fn).not.toHaveBeenCalled();
    answer();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
    const fn3 = vi.fn();
    m.afterSaves(fn3); // all answered: at once
    expect(fn3).toHaveBeenCalledTimes(1);
  });
});

describe("open worksheets in this tab's storage", () => {
  it("main keeps them in cw-sheets / cw-sheet-active; Screen N in its own keys, never reading main's", async () => {
    sessionStorage.setItem('cw-sheets', JSON.stringify([sheet('M1', '/p')]));
    sessionStorage.setItem('cw-sheet-active', 'M1');
    const screen = await load(2);
    expect(screen.useWorkbook.getState()).toMatchObject({ sheets: [], active: null });
    screen.useWorkbook.setState({ sheets: [sheet('S1', '/p', L(['activity']))], active: 'S1' });
    expect(JSON.parse(sessionStorage.getItem('cw-sheets@2')!).map((x: Sheet) => x.sessionId)).toEqual(['S1']);
    expect(sessionStorage.getItem('cw-sheet-active@2')).toBe('S1');
    expect(JSON.parse(sessionStorage.getItem('cw-sheets')!).map((x: Sheet) => x.sessionId)).toEqual(['M1']);
    expect(sessionStorage.getItem('cw-sheet-active')).toBe('M1');
    // A reload of each window finds its own again.
    const again = await load(2);
    expect(again.useWorkbook.getState().sheets.map((x) => [x.sessionId, viewsOf(x.layout)])).toEqual([['S1', ['activity']]]);
    expect(again.useWorkbook.getState().active).toBe('S1');
    const main = await load(1);
    expect(main.useWorkbook.getState().sheets.map((x) => x.sessionId)).toEqual(['M1']);
    expect(main.useWorkbook.getState().active).toBe('M1');
    expect(sessionStorage.getItem('cw-sheets@3')).toBeNull();
  });

  it('a stored layout that is no longer readable: main gets the standard layout, a screen an empty one', async () => {
    sessionStorage.setItem('cw-sheets', JSON.stringify([{ ...sheet('M1', '/p'), layout: 'junk' }]));
    sessionStorage.setItem('cw-sheets@2', JSON.stringify([{ ...sheet('S1', '/p'), layout: 'junk' }]));
    const m = await load(1);
    expect(viewsOf(m.useWorkbook.getState().sheets[0].layout)).toEqual(viewsOf(m.defaultLayout()));
    expect(m.useWorkbook.getState().sheets[0].layout.cols.flatMap((c) => c.windows)).toHaveLength(7);
    expect((await load(2)).useWorkbook.getState().sheets[0].layout).toEqual({ cols: [] });
  });
});

describe('opening a worksheet on a screen', () => {
  const PROJECT = '/srv/www/test';
  const projects = () => app.useApp.setState({ projects: [{ name: 'test', path: PROJECT, root: '/srv/www' }] as never });

  it('uses its own saved row with fresh ids, asks for that screen, and keeps the folder main gave it', async () => {
    const m = await load(2);
    projects();
    const saved: Layout = { ...L(['activity'], ['timeline']), floats: [{ ...W('f', 'notepad'), x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] };
    rows.set(`layout@2:${PROJECT}/sub`, saved);
    rows.set(`layout:${PROJECT}/sub`, L(['conversation']));
    defaultName = 'T';
    templates = { T: { ...L(['files']), screens: { '2': L(['errors']) } } };
    await m.useWorkbook.getState().open({ sessionId: 'S1', tmux: 'cw-1', cwd: `${PROJECT}/sub`, interview: false });
    expect(gets).toEqual([`/api/layouts?folder=${encodeURIComponent(`${PROJECT}/sub`)}&screen=2`]);
    const sh = m.useWorkbook.getState().sheets[0];
    expect(sh).toMatchObject({ sessionId: 'S1', tmux: 'cw-1', cwd: `${PROJECT}/sub` });
    expect(sh.ownLayout).toBeUndefined();
    expect(viewsOf(sh.layout)).toEqual(['activity', 'timeline', 'notepad']);
    expect(idsOf(sh.layout).some((id) => idsOf(saved).includes(id))).toBe(false);
    expect(sh.activeWin).toBe(sh.layout.cols[0].windows[0].id);
    expect(m.useWorkbook.getState()).toMatchObject({ active: 'S1', templates, defaultName: 'T' });
  });

  it("with no row of its own: the startup default template's part for that screen, else empty", async () => {
    const m = await load(3);
    defaultName = 'T';
    templates = { T: { ...L(['files']), screens: { '3': { cols: [], floats: [{ ...W('f', 'notepad'), x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] } } } };
    await m.useWorkbook.getState().open({ sessionId: 'S1', cwd: '/p', interview: false });
    const first = m.useWorkbook.getState().sheets[0];
    expect(viewsOf(first.layout)).toEqual(['notepad']);
    expect(first.layout.floats![0].id).not.toBe('f');
    expect(first.activeWin).toBe(first.layout.floats![0].id); // no docked window: the first floating one
    // The default has no part for this screen: empty, nothing active.
    templates = { T: { ...L(['files']), screens: { '2': L(['errors']) } } };
    await m.useWorkbook.getState().open({ sessionId: 'S2', cwd: '/p', interview: false });
    expect(m.useWorkbook.getState().sheets[1]).toMatchObject({ layout: { cols: [] }, activeWin: undefined });
    // No startup default: empty too, never main's 4×2.
    defaultName = null;
    await m.useWorkbook.getState().open({ sessionId: 'S3', cwd: '/p', interview: false });
    expect(m.useWorkbook.getState().sheets.slice(2).map((x) => x.layout)).toEqual([{ cols: [] }]);
    expect(m.useWorkbook.getState().active).toBe('S3');
    // No answer from the server: no worksheet at all, not an empty one (next test).
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'S4', cwd: '/p', interview: false });
    expect(m.useWorkbook.getState().sheets.map((x) => x.sessionId)).toEqual(['S1', 'S2', 'S3']);
    expect(m.useWorkbook.getState().active).toBe('S3');
  });

  it("no answer from the server (a deploy's restart, a blip, a lapsed login): no worksheet, so nothing saves over its row; it opens once the server answers", async () => {
    later();
    const m = await load(2);
    const saved = L(['activity', 'timeline'], ['files', 'notepad']);
    rows.set('layout@2:/p', saved);
    await m.useWorkbook.getState().open({ sessionId: 'A', cwd: '/q', interview: false });
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'B', cwd: '/p', interview: false });
    await m.useWorkbook.getState().open({ sessionId: 'B', cwd: '/p', interview: false }, { activate: false });
    expect(m.useWorkbook.getState()).toMatchObject({ sheets: [{ sessionId: 'A' }], active: 'A' });
    expect(m.addWindowTo('B', 'conversation')).toBeNull(); // nothing for Add window or a move to land on
    // Nor kept for this screen's own reload.
    expect(JSON.parse(sessionStorage.getItem('cw-sheets@2')!).map((x: Sheet) => x.sessionId)).toEqual(['A']);
    // An interview needs nothing from the server: it opens empty as always, and is never saved.
    await m.useWorkbook.getState().open({ sessionId: 'I1', cwd: '/p', interview: true });
    expect(m.useWorkbook.getState().sheets.map((x) => [x.sessionId, x.layout, !!x.ownLayout])).toEqual([['A', { cols: [] }, false], ['I1', { cols: [] }, true]]);
    vi.advanceTimersByTime(5000);
    expect(puts).toEqual([]);
    // The server is back: the next open (main's next follow) shows the saved windows.
    failGet = false;
    await m.useWorkbook.getState().open({ sessionId: 'B', cwd: '/p', interview: false });
    expect(viewsOf(m.useWorkbook.getState().sheets[2].layout)).toEqual(viewsOf(saved));
    expect(m.useWorkbook.getState().active).toBe('B');
    vi.advanceTimersByTime(5000);
    expect(puts).toEqual([]);
  });

  it('an interview starts empty there and is never saved', async () => {
    later();
    const m = await load(2);
    rows.set('layout@2:/p', L(['activity']));
    await m.useWorkbook.getState().open({ sessionId: 'I1', cwd: '/p', interview: true });
    expect(m.useWorkbook.getState().sheets[0]).toMatchObject({ layout: { cols: [] }, ownLayout: true });
    m.addWindowTo('I1', 'conversation');
    vi.advanceTimersByTime(5000);
    m.flushSaves();
    expect(puts).toEqual([]);
  });

  it('activate: false adds the worksheet without switching to it', async () => {
    const m = await load(2);
    await m.useWorkbook.getState().open({ sessionId: 'S1', cwd: '/p', interview: false }, { activate: false });
    expect(m.useWorkbook.getState()).toMatchObject({ sheets: [{ sessionId: 'S1' }], active: null });
    await m.useWorkbook.getState().open({ sessionId: 'S2', cwd: '/p', interview: false });
    expect(m.useWorkbook.getState().active).toBe('S2');
    // Already open: with activate: false it is only updated; without, it is shown. Neither asks the server again.
    await m.useWorkbook.getState().open({ sessionId: 'S1', tmux: 'cw-new', cwd: '/p' }, { activate: false });
    expect(m.useWorkbook.getState().active).toBe('S2');
    expect(m.useWorkbook.getState().sheets[0].tmux).toBe('cw-new');
    await m.useWorkbook.getState().open({ sessionId: 'S1', cwd: '/p' });
    expect(m.useWorkbook.getState().active).toBe('S1');
    expect(gets).toHaveLength(2);
  });

  it('two opens of one session at once make one worksheet; one that finished meanwhile is only updated (main and screens)', async () => {
    for (const screen of [1, 2] as const) {
      const m = await load(screen);
      let release!: () => void;
      gate = new Promise((r) => { release = r; });
      const a = m.useWorkbook.getState().open({ sessionId: 'S1', tmux: 'cw-a', cwd: '/p', interview: false });
      const b = m.useWorkbook.getState().open({ sessionId: 'S1', tmux: 'cw-b', cwd: '/p', interview: false });
      release(); gate = null;
      await Promise.all([a, b]);
      expect(m.useWorkbook.getState().sheets.map((x) => [x.sessionId, x.tmux])).toEqual([['S1', 'cw-b']]);
      expect(m.useWorkbook.getState().active).toBe('S1');
      // Another open() of S2 finished while this one waited for the server: its worksheet and layout stay.
      gate = new Promise((r) => { release = r; });
      const c = m.useWorkbook.getState().open({ sessionId: 'S2', tmux: 'cw-c', cwd: '/p', interview: false });
      const mine = sheet('S2', '/p', L(['timeline']), { tmux: 'cw-old' });
      m.useWorkbook.setState({ sheets: [...m.useWorkbook.getState().sheets, mine] });
      release(); gate = null;
      await c;
      expect(m.useWorkbook.getState().sheets.map((x) => x.sessionId)).toEqual(['S1', 'S2']);
      expect(m.useWorkbook.getState().sheets[1]).toMatchObject({ layout: mine.layout, tmux: 'cw-c' });
      expect(m.useWorkbook.getState().active).toBe('S2');
    }
  });
});

/** This browser has had an extra screen: placement.ts wrote down where Screen 2 goes (localStorage `cw-screens`). */
const hadScreen = () => localStorage.setItem('cw-screens', JSON.stringify({ 2: { open: false, left: 10, top: 10, innerW: 1600, innerH: 1000, outerW: 1616, outerH: 1080, monitor: null, at: 1 } }));

describe('opening a worksheet in main (as before)', () => {
  it("keys the project folder: main's row, else the default template's main part, else the standard layout; an interview gets its own layout", async () => {
    hadScreen(); // Screen 2's own row is shown on Screen 2, not here (next block: a browser that never had one)
    const m = await load(1);
    app.useApp.setState({ projects: [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] as never });
    rows.set('layout:/srv/www/test', L(['files'], ['notepad']));
    rows.set('layout@2:/srv/www/test', L(['errors']));
    await m.useWorkbook.getState().open({ sessionId: 'S1', cwd: '/srv/www/test/sub' });
    expect(gets).toEqual([`/api/layouts?folder=${encodeURIComponent('/srv/www/test')}`]);
    const first = m.useWorkbook.getState().sheets[0];
    expect(first.cwd).toBe('/srv/www/test');
    expect(viewsOf(first.layout)).toEqual(['files', 'notepad']);
    expect(first.activeWin).toBe(first.layout.cols[0].windows[0].id);
    rows.clear();
    defaultName = 'T';
    templates = { T: { ...L(['terminal']), screens: { '2': L(['errors']) } } };
    await m.useWorkbook.getState().open({ sessionId: 'S2', cwd: '/srv/www/test' });
    expect(viewsOf(m.useWorkbook.getState().sheets[1].layout)).toEqual(['terminal']);
    expect(m.useWorkbook.getState().sheets[1].layout).not.toHaveProperty('screens');
    defaultName = null;
    await m.useWorkbook.getState().open({ sessionId: 'S3', cwd: '/elsewhere' });
    expect(viewsOf(m.useWorkbook.getState().sheets[2].layout)).toEqual(viewsOf(m.defaultLayout()));
    app.useApp.setState({ sessions: [{ id: 'S4', interview: { idea: 'x', spec: 'docs/specs/x.md' } }] as never });
    await m.useWorkbook.getState().open({ sessionId: 'S4', cwd: '/p' });
    expect(m.useWorkbook.getState().sheets[3]).toMatchObject({ ownLayout: true });
    expect(viewsOf(m.useWorkbook.getState().sheets[3].layout)).toEqual(['interview', 'conversation', 'terminal']);
  });

  it("a row saved by a newer CodeWorks (a window kind this build doesn't know) opens as saved and is saved back with it, never the 4×2 over it", async () => {
    hadScreen();
    const m = await load(1);
    const newer = { cols: [{ id: 'c0', size: 50, windows: [W('a', 'conversation', 60), { id: 'n', view: 'brainstorm', size: 40, scale: 1 }] }, { id: 'c1', size: 50, windows: [W('t', 'terminal', 100)] }] };
    rows.set('layout:/p', newer);
    await m.useWorkbook.getState().open({ sessionId: 'S1', cwd: '/p' });
    expect(viewsOf(m.useWorkbook.getState().sheets[0].layout)).toEqual(['conversation', 'brainstorm', 'terminal']);
    later();
    m.addWindowTo('S1', 'activity');
    vi.advanceTimersByTime(800);
    expect(puts.map((p) => viewsOf(p.body.layout as Layout))).toEqual([['conversation', 'brainstorm', 'terminal', 'activity']]);
  });
});

describe('main in a browser that has never had a screen (another PC, the laptop, the tablet)', () => {
  // The home PC moved Conversation and Terminal to its Screen 2 in /p: main's row lost them, Screen 2's row holds them.
  const home = () => {
    rows.set('layout:/p', L(['changes'], ['activity', 'status'], ['todo', 'files']));
    rows.set('layout@2:/p', L(['conversation', 'terminal']));
  };
  const savedViews = () => puts.map((p) => [p.body.folder, p.body.screen, viewsOf(p.body.layout as Layout)]);

  it("shows the windows the other PC put on its screens, floating with fresh ids, and never saves them into main's row", async () => {
    later();
    home();
    const m = await load(1);
    await m.useWorkbook.getState().open({ sessionId: 'S', tmux: 'cw-p-1', cwd: '/p' });
    const sh = m.useWorkbook.getState().sheets[0];
    expect(viewsOf(sh.layout)).toEqual(['changes', 'activity', 'status', 'todo', 'files', 'conversation', 'terminal']);
    expect(sh.layout.floats!.map((f) => f.view)).toEqual(['conversation', 'terminal']);
    expect(sh.borrowed).toEqual(sh.layout.floats!.map((f) => f.id));
    expect(sh.layout.floats!.map((f) => f.id)).not.toContain('conversation00');
    expect(sh.activeWin).toBe(sh.layout.cols[0].windows[0].id);
    // Every change saves main's row without them (the other PC's main would show them beside its Screen 2's).
    m.addWindowTo('S', 'timeline');
    vi.advanceTimersByTime(800);
    expect(savedViews()).toEqual([['/p', undefined, ['changes', 'activity', 'status', 'todo', 'files', 'timeline']]]);
    // Docked here by the owner, it is still borrowed; Screen 2's row is never written from here.
    m.useWorkbook.getState().update('S', (l) => moveWin(l, sh.borrowed![0], { edge: 'left' }));
    expect(m.useWorkbook.getState().sheets[0].layout.cols[0].windows[0].view).toBe('conversation');
    vi.advanceTimersByTime(800);
    expect(puts).toHaveLength(2);
    const second = puts[1].body.layout as Layout;
    expect(viewsOf(second)).toEqual(['changes', 'activity', 'status', 'todo', 'files', 'timeline']);
    expect(second.cols.reduce((a, c) => a + c.size, 0)).toBeCloseTo(100);
  });

  it("borrows only the kinds main lacks, once each, from each screen's row, else the startup default's part for it", async () => {
    const m = await load(1);
    rows.set('layout:/p', L(['conversation'], ['changes']));
    rows.set('layout@2:/p', { cols: [{ id: 'c', size: 100, windows: [W('t2', 'terminal'), W('cv2', 'conversation')] }], floats: [{ ...W('n2', 'notepad'), scale: 1.3, x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] });
    defaultName = 'T';
    // Screen 3 has no row for /p: it would open with this part, Terminal again and Activity.
    templates = { T: { ...L(['files']), screens: { '2': L(['errors']), '3': L(['terminal', 'activity']) } } };
    await m.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    const sh = m.useWorkbook.getState().sheets[0];
    expect(viewsOf(sh.layout)).toEqual(['conversation', 'changes', 'terminal', 'notepad', 'activity']);
    expect(sh.layout.floats!.map((f) => f.scale)).toEqual([1, 1.3, 1]); // each keeps its text size
    expect(sh.borrowed).toHaveLength(3);
    expect(idsOf(sh.layout).filter((id) => ['t2', 'cv2', 'n2'].includes(id))).toEqual([]);
    // Nothing on the screens main lacks: nothing borrowed.
    defaultName = null;
    rows.set('layout:/q', L(['conversation', 'terminal'], ['activity', 'notepad']));
    rows.set('layout@2:/q', L(['terminal'], ['notepad']));
    await m.useWorkbook.getState().open({ sessionId: 'Q', cwd: '/q' });
    expect(m.useWorkbook.getState().sheets[1].borrowed).toBeUndefined();
    expect(m.useWorkbook.getState().sheets[1].layout.floats).toBeUndefined();
  });

  it('borrows nothing where its own screens show them, for an interview, or when the server sends no screens', async () => {
    home();
    hadScreen();
    const m = await load(1);
    await m.useWorkbook.getState().open({ sessionId: 'S1', cwd: '/p' }); // main's chip offers Screen 2's windows
    localStorage.clear();
    await m.useWorkbook.getState().open({ sessionId: 'I1', cwd: '/p', interview: true });
    noScreens = true; // a server from before screens
    await m.useWorkbook.getState().open({ sessionId: 'S2', cwd: '/p' });
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'S3', cwd: '/p' });
    expect(m.useWorkbook.getState().sheets.map((x) => [x.sessionId, viewsOf(x.layout), x.borrowed])).toEqual([
      ['S1', ['changes', 'activity', 'status', 'todo', 'files'], undefined],
      ['I1', ['interview', 'conversation', 'terminal'], undefined],
      ['S2', ['changes', 'activity', 'status', 'todo', 'files'], undefined],
      ['S3', viewsOf(m.defaultLayout()), undefined],
    ]);
  });

  it('still leaves them out after main reloads', async () => {
    home();
    await (await load(1)).useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    later();
    const m = await load(1);
    const sh = m.useWorkbook.getState().sheets[0];
    expect(viewsOf(sh.layout)).toEqual(['changes', 'activity', 'status', 'todo', 'files', 'conversation', 'terminal']);
    expect(sh.borrowed).toHaveLength(2);
    m.addWindowTo('S', 'timeline');
    vi.advanceTimersByTime(800);
    expect(savedViews()).toEqual([['/p', undefined, ['changes', 'activity', 'status', 'todo', 'files', 'timeline']]]);
  });

  it("once a screen of this browser starts, what main borrowed is main's own: kept in its row (that screen leaves out the kinds main shows)", async () => {
    home();
    rows.set('layout:/q', L(['conversation'], ['changes']));
    rows.set('layout@3:/q', L(['activity']));
    const m = await load(1);
    await m.useWorkbook.getState().open({ sessionId: 'A', cwd: '/p' });
    await m.useWorkbook.getState().open({ sessionId: 'B', cwd: '/p' });
    await m.useWorkbook.getState().open({ sessionId: 'Q', cwd: '/q' });
    await m.useWorkbook.getState().open({ sessionId: 'N', cwd: '/n' });
    later();
    m.addWindowTo('A', 'timeline');
    m.useWorkbook.getState().setActive('A');
    vi.advanceTimersByTime(800);
    puts.length = 0;
    // Another key, or the screens list cleared: nothing changes.
    window.dispatchEvent(new StorageEvent('storage', { key: 'cw-draft:A', newValue: 'x' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'cw-screens', newValue: null }));
    expect(m.useWorkbook.getState().sheets.filter((x) => x.borrowed).map((x) => x.sessionId)).toEqual(['A', 'B', 'Q']);
    // Screen 2 opened (here or from another window of this browser) and wrote down where it is.
    hadScreen();
    window.dispatchEvent(new StorageEvent('storage', { key: 'cw-screens', newValue: localStorage.getItem('cw-screens') }));
    expect(m.useWorkbook.getState().sheets.map((x) => x.borrowed)).toEqual([undefined, undefined, undefined, undefined]);
    vi.advanceTimersByTime(800);
    // Each project's row gets them now, from the worksheet in front for /p (A, with its Timeline); /n had none.
    expect(Object.fromEntries(puts.map((p) => [p.body.folder, viewsOf(p.body.layout as Layout)]))).toEqual({
      '/p': ['changes', 'activity', 'status', 'todo', 'files', 'conversation', 'terminal', 'timeline'],
      '/q': ['conversation', 'changes', 'activity'],
    });
    expect(puts.every((p) => !('screen' in p.body))).toBe(true);
    // A new session there now opens with main's own row: its screens show their own windows.
    await m.useWorkbook.getState().open({ sessionId: 'C', cwd: '/p' });
    expect(m.useWorkbook.getState().sheets[4].borrowed).toBeUndefined();
  });

  it('a tab that reloads after this browser started having screens keeps them as its own', async () => {
    home();
    await (await load(1)).useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    hadScreen();
    later();
    const m = await load(1);
    expect(m.useWorkbook.getState().sheets[0].borrowed).toBeUndefined();
    vi.advanceTimersByTime(800);
    expect(savedViews()).toEqual([['/p', undefined, ['changes', 'activity', 'status', 'todo', 'files', 'conversation', 'terminal']]]);
  });
});

describe("main when the project's row can't be read (CodeWorks restarting, a blip, a lapsed login)", () => {
  const saved = L(['files', 'notepad'], ['timeline']);
  const sheetOf = (m: Workbook, sid = 'S') => m.useWorkbook.getState().sheets.find((x) => x.sessionId === sid)!;
  /** The Workbook page's panels stating their sizes as they mount: a new layout, the same windows at the same sizes. */
  const mounted = (m: Workbook, sid = 'S') => m.useWorkbook.getState().update(sid, (l) => ({ ...l, cols: l.cols.map((c) => ({ ...c, size: c.size, windows: c.windows.map((w) => ({ ...w, size: w.size })) })) }));
  /** Let a read sent by a timer be answered. */
  const answered = () => new Promise((r) => setImmediate(r));

  it('shows the session at once in the 4×2 default, and no change saves that over the row', async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'S', tmux: 'cw-p-1', cwd: '/p' });
    const sh = sheetOf(m);
    expect(viewsOf(sh.layout)).toEqual(viewsOf(m.defaultLayout()));
    expect(sh.fallback).toEqual(sh.layout);
    expect(sh.activeWin).toBe(sh.layout.cols[0].windows[0].id);
    expect(m.useWorkbook.getState().active).toBe('S');
    // The panels mounting, a window added, a new tmux, /clear, this browser's first screen starting: nothing is sent,
    // not after the wait, not when the page goes away, not after a read that fails again.
    mounted(m);
    m.addWindowTo('S', 'activity');
    await m.useWorkbook.getState().open({ sessionId: 'S', tmux: 'cw-p-2', cwd: '/p' });
    m.rebindSheet('S', 'S2', 'cw-p-2');
    hadScreen();
    window.dispatchEvent(new StorageEvent('storage', { key: 'cw-screens', newValue: localStorage.getItem('cw-screens') }));
    await vi.advanceTimersByTimeAsync(5000);
    await answered();
    m.flushSaves();
    window.dispatchEvent(new Event('pagehide'));
    expect(gets).toHaveLength(2); // open's read, and one more 2 s later
    expect(puts).toEqual([]);
    expect(sheetOf(m, 'S2').fallback).toBeDefined();
    // Kept with it for a reload.
    expect(JSON.parse(sessionStorage.getItem('cw-sheets')!)[0].fallback).toEqual(sheetOf(m, 'S2').fallback);
  });

  it("a later read puts the saved row in place of the untouched fallback, as open() would have, and saves nothing", async () => {
    later();
    const m = await load(1);
    // Saved on the home PC: main's row, and Screen 2's with Conversation and Terminal (this browser has no screens).
    rows.set('layout:/p', saved);
    rows.set('layout@2:/p', L(['conversation', 'terminal']));
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    mounted(m);
    // Tried again after 2 s, then 4 s more, each wait twice the last.
    await vi.advanceTimersByTimeAsync(1999);
    expect(gets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await answered();
    expect(gets).toHaveLength(2);
    expect(sheetOf(m).fallback).toBeDefined();
    failGet = false;
    await vi.advanceTimersByTimeAsync(3999);
    expect(gets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await answered();
    expect(gets).toEqual(Array(3).fill(`/api/layouts?folder=${encodeURIComponent('/p')}`));
    const sh = sheetOf(m);
    expect(sh.fallback).toBeUndefined();
    expect(viewsOf(sh.layout)).toEqual(['files', 'notepad', 'timeline', 'conversation', 'terminal']);
    expect(idsOf(sh.layout).filter((id) => idsOf(saved).includes(id))).toEqual([]);
    expect(sh.borrowed).toEqual(sh.layout.floats!.map((f) => f.id));
    expect(sh.activeWin).toBe(sh.layout.cols[0].windows[0].id);
    // Nothing saved for it (it is the row), and no more reads.
    await vi.advanceTimersByTimeAsync(60_000);
    m.flushSaves();
    expect(puts).toEqual([]);
    expect(gets).toHaveLength(3);
    // From now on it saves as usual, without the borrowed windows.
    m.addWindowTo('S', 'errors');
    await vi.advanceTimersByTimeAsync(800);
    expect(puts.map((p) => [p.body.folder, p.body.screen, viewsOf(p.body.layout as Layout)])).toEqual([['/p', undefined, ['files', 'notepad', 'timeline', 'errors']]]);
  });

  it("a hidden tab of the fallback brought to the front (a file link, Send to) is no change of his: the row still goes in, and nothing is saved over it", async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    mounted(m);
    // The standard layout has window groups: a window in one's hidden tab, asked for the way ensureView asks.
    const spot = [...sheetOf(m).layout.cols.flatMap((c) => c.windows), ...(sheetOf(m).layout.floats ?? [])].find((w) => membersOf(w).length > 1)!;
    const hidden = membersOf(spot)[1].id;
    m.useWorkbook.getState().setActiveWin('S', hidden);
    expect(sheetOf(m).changedAt).toBeUndefined();
    failGet = false;
    await vi.advanceTimersByTimeAsync(2000);
    await answered();
    const sh = sheetOf(m);
    expect(sh.fallback).toBeUndefined();
    expect(viewsOf(sh.layout)).toEqual(viewsOf(saved));
    await vi.advanceTimersByTimeAsync(60_000);
    m.flushSaves();
    expect(puts).toEqual([]);
  });

  it('a change made before the read is kept, and saved once the row has been read; then as usual', async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    mounted(m);
    const added = m.addWindowTo('S', 'errors');
    await vi.advanceTimersByTimeAsync(800);
    expect(puts).toEqual([]);
    failGet = false;
    await vi.advanceTimersByTimeAsync(1200);
    await answered();
    expect(gets).toHaveLength(2);
    const sh = sheetOf(m);
    expect(sh.fallback).toBeUndefined();
    expect(viewsOf(sh.layout)).toEqual([...viewsOf(m.defaultLayout()), 'errors']);
    expect(sh.activeWin).toBe(added);
    await vi.advanceTimersByTimeAsync(799);
    expect(puts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(puts.map((p) => p.body)).toEqual([{ folder: '/p', layout: sh.layout }]);
    m.addWindowTo('S', 'timeline');
    await vi.advanceTimersByTimeAsync(800);
    expect(puts).toHaveLength(2);
    expect(viewsOf(puts[1].body.layout as Layout)).toEqual([...viewsOf(m.defaultLayout()), 'errors', 'timeline']);
    expect(gets).toHaveLength(2);
  });

  it('a reload keeps the mark and reads the row again; nothing is saved before', async () => {
    later();
    const before = await load(1);
    rows.set('layout:/p', saved);
    failGet = true;
    await before.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    const shown = sheetOf(before).layout;
    vi.clearAllTimers(); // that page is gone, its waiting read with it
    const m = await load(1);
    expect(sheetOf(m)).toMatchObject({ layout: shown, fallback: shown });
    mounted(m);
    await vi.advanceTimersByTimeAsync(1000);
    m.flushSaves();
    expect(puts).toEqual([]);
    failGet = false;
    await vi.advanceTimersByTimeAsync(1000);
    await answered();
    expect(gets).toHaveLength(2);
    expect(sheetOf(m).fallback).toBeUndefined();
    expect(viewsOf(sheetOf(m).layout)).toEqual(viewsOf(saved));
    await vi.advanceTimersByTimeAsync(60_000);
    m.flushSaves();
    expect(puts).toEqual([]);
  });

  it('a lapsed login: the sign-in comes up, the read is tried less and less often, and the row is read as soon as the password is in', async () => {
    later();
    const out = vi.fn();
    window.addEventListener('cw-logged-out', out);
    try {
      const m = await load(1);
      rows.set('layout:/p', saved);
      app.useApp.getState().setConnected(true);
      loggedOut = true;
      await m.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
      expect(sheetOf(m).fallback).toBeDefined();
      expect(out).toHaveBeenCalledTimes(1);
      app.useApp.getState().setConnected(false); // App stops the hub while the sign-in is up
      // 2 and 4 s, then every 5 s (kept short: CodeWorks may be back long before the hub is).
      for (const wait of [2000, 4000, 5000, 5000, 5000, 5000]) {
        const n = gets.length;
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(gets).toHaveLength(n);
        await vi.advanceTimersByTimeAsync(1);
        await answered();
        expect(gets).toHaveLength(n + 1);
      }
      expect(out).toHaveBeenCalledTimes(7);
      expect(sheetOf(m).fallback).toBeDefined();
      // The password: App starts the hub again, and the row is read then, not at the end of the 5 s wait.
      loggedOut = false;
      app.useApp.getState().setConnected(true);
      await answered();
      expect(gets).toHaveLength(8);
      expect(sheetOf(m).fallback).toBeUndefined();
      expect(viewsOf(sheetOf(m).layout)).toEqual(viewsOf(saved));
      expect(out).toHaveBeenCalledTimes(7);
      await vi.advanceTimersByTimeAsync(60_000);
      m.flushSaves();
      expect(puts).toEqual([]);
      expect(gets).toHaveLength(8);
    } finally { window.removeEventListener('cw-logged-out', out); }
  });

  it('the hub connecting again (CodeWorks back from a restart) reads the rows at once; a read still out is given up for it', async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    app.useApp.getState().setConnected(true); // nothing unread: nothing read
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    app.useApp.getState().setConnected(false); // the restart drops the hub
    // The read 2 s later goes out on a connection gone dead, and never answers.
    stuck = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(gets).toHaveLength(2);
    stuck = false; failGet = false;
    app.useApp.getState().setConnected(true); // CodeWorks is back
    await answered();
    expect(dropped).toEqual([gets[1]]);
    expect(gets).toHaveLength(3);
    expect(sheetOf(m).fallback).toBeUndefined();
    expect(viewsOf(sheetOf(m).layout)).toEqual(viewsOf(saved));
    await vi.advanceTimersByTimeAsync(60_000);
    m.flushSaves();
    expect(puts).toEqual([]);
    expect(gets).toHaveLength(3);
  });

  it("a read that doesn't answer is given up after 15 s and counts as failed: the reads go on, for every project", async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    rows.set('layout:/q', L(['notepad']));
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'A', cwd: '/p' });
    await m.useWorkbook.getState().open({ sessionId: 'B', cwd: '/q' });
    failGet = false; stuck = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(gets).toHaveLength(4); // both opens, then one read of each project
    stuck = false;
    await vi.advanceTimersByTimeAsync(14_999);
    expect(dropped).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await answered();
    expect(dropped).toHaveLength(2);
    // Read again 4 s later, as after a failed read.
    await vi.advanceTimersByTimeAsync(3999);
    expect(gets).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    await answered();
    expect(gets).toHaveLength(6);
    expect(m.useWorkbook.getState().sheets.map((x) => [x.sessionId, x.fallback, viewsOf(x.layout)])).toEqual([['A', undefined, viewsOf(saved)], ['B', undefined, ['notepad']]]);
    m.flushSaves();
    expect(puts).toEqual([]);
  });

  it("the Files editor's unsaved edits keep the fallback as it is when the row is read (putting it in would remount them away); the row goes in once they are saved", async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p' });
    const shown = sheetOf(m).layout;
    const files = shown.cols.flatMap((c) => c.windows).find((w) => w.view === 'files')!;
    // The Workbook page's frames: this worksheet's Files window, its editor marked as holding unsaved edits, and a
    // window of no worksheet here with unsaved edits too (it holds nothing up).
    const frame = (id: string) => { const f = document.createElement('div'); f.dataset.winId = id; f.appendChild(document.createElement('div')).dataset.unsaved = 'true'; document.body.append(f); return f; };
    const mine = frame(files.id), other = frame('wother');
    try {
      failGet = false;
      await vi.advanceTimersByTimeAsync(2000);
      await answered();
      expect(gets).toHaveLength(2);
      expect(sheetOf(m)).toMatchObject({ layout: shown, fallback: shown });
      // Read again later, each wait longer, and kept while they are unsaved.
      await vi.advanceTimersByTimeAsync(4000);
      await answered();
      expect(gets).toHaveLength(3);
      expect(sheetOf(m).layout).toBe(shown);
      // Saved: the next read puts the row in.
      mine.firstElementChild!.removeAttribute('data-unsaved');
      await vi.advanceTimersByTimeAsync(8000);
      await answered();
      expect(gets).toHaveLength(4);
      expect(sheetOf(m).fallback).toBeUndefined();
      expect(viewsOf(sheetOf(m).layout)).toEqual(viewsOf(saved));
      m.flushSaves();
      expect(puts).toEqual([]);
    } finally { mine.remove(); other.remove(); }
  });

  it("a change older than a save of the project from its other worksheet isn't saved over it; his next change there is", async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'A', cwd: '/p' });
    m.addWindowTo('A', 'errors'); // his change on A, while CodeWorks restarts
    failGet = false;
    await m.useWorkbook.getState().open({ sessionId: 'B', cwd: '/p' }); // back: B shows the row
    await vi.advanceTimersByTimeAsync(500);
    m.addWindowTo('B', 'browser'); // a newer change, on B
    await vi.advanceTimersByTimeAsync(800);
    expect(puts.map((p) => viewsOf(p.body.layout as Layout))).toEqual([[...viewsOf(saved), 'browser']]);
    mounted(m, 'A'); // A's tab shown again: its panels state the same sizes, no change of his
    await vi.advanceTimersByTimeAsync(700); // A's read, 2 s after open's
    await answered();
    expect(gets).toHaveLength(3);
    // A keeps what he sees, no longer marked; the row keeps B's newer layout.
    expect(sheetOf(m, 'A').fallback).toBeUndefined();
    expect(viewsOf(sheetOf(m, 'A').layout)).toEqual([...viewsOf(m.defaultLayout()), 'errors']);
    await vi.advanceTimersByTimeAsync(5000);
    m.flushSaves();
    expect(puts).toHaveLength(1);
    m.addWindowTo('A', 'timeline');
    await vi.advanceTimersByTimeAsync(800);
    expect(viewsOf(puts[1].body.layout as Layout)).toEqual([...viewsOf(m.defaultLayout()), 'errors', 'timeline']);
  });

  it('nor in place of that save while it still waits to be sent', async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'A', cwd: '/p' });
    m.addWindowTo('A', 'errors');
    failGet = false;
    await m.useWorkbook.getState().open({ sessionId: 'B', cwd: '/p' });
    await vi.advanceTimersByTimeAsync(1500);
    m.addWindowTo('B', 'browser'); // to be sent at 2.3 s
    await vi.advanceTimersByTimeAsync(500); // A's read answers at 2 s
    await answered();
    expect(sheetOf(m, 'A').fallback).toBeUndefined();
    expect(puts).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(puts.map((p) => viewsOf(p.body.layout as Layout))).toEqual([[...viewsOf(saved), 'browser']]);
    await vi.advanceTimersByTimeAsync(5000);
    m.flushSaves();
    expect(puts).toHaveLength(1);
  });

  it('of two changed fallbacks of one project, the one changed last is saved', async () => {
    later();
    const m = await load(1);
    rows.set('layout:/p', saved);
    failGet = true;
    await m.useWorkbook.getState().open({ sessionId: 'A', cwd: '/p' });
    await m.useWorkbook.getState().open({ sessionId: 'B', cwd: '/p' });
    m.addWindowTo('B', 'errors');
    m.addWindowTo('A', 'timeline'); // the later change, on the first tab
    failGet = false;
    await vi.advanceTimersByTimeAsync(2000);
    await answered();
    expect(gets).toHaveLength(3);
    expect(m.useWorkbook.getState().sheets.map((x) => x.fallback)).toEqual([undefined, undefined]);
    await vi.advanceTimersByTimeAsync(800);
    m.flushSaves();
    expect(puts.map((p) => viewsOf(p.body.layout as Layout))).toEqual([[...viewsOf(m.defaultLayout()), 'timeline']]);
  });

  it('an interview, or a screen, never gets a fallback', async () => {
    failGet = true;
    const m = await load(1);
    await m.useWorkbook.getState().open({ sessionId: 'I1', cwd: '/p', interview: true });
    expect(sheetOf(m, 'I1')).toMatchObject({ ownLayout: true });
    expect(sheetOf(m, 'I1').fallback).toBeUndefined();
    const two = await load(2);
    await two.useWorkbook.getState().open({ sessionId: 'S', cwd: '/p', interview: false });
    expect(two.useWorkbook.getState().sheets).toEqual([]);
    expect(gets).toHaveLength(2);
  });
});

describe('worksheet helpers', () => {
  it("addWindowTo floats a new window in front on that session's worksheet, active or not; null without one", async () => {
    const m = await load(2);
    m.useWorkbook.setState({ sheets: [sheet('A', '/p'), sheet('B', '/p', L(['terminal']))], active: 'A' });
    const id = m.addWindowTo('B', 'timeline');
    const b = m.useWorkbook.getState().sheets[1];
    expect(id).toMatch(/^w[\w-]+$/);
    expect(b.layout.floats).toEqual([expect.objectContaining({ id, view: 'timeline' })]);
    expect(viewsOf(b.layout)).toEqual(['terminal', 'timeline']);
    expect(b.activeWin).toBe(id);
    expect(m.useWorkbook.getState().active).toBe('A');
    expect(m.addWindowTo('nope', 'files')).toBeNull();
    expect(m.useWorkbook.getState().sheets.map((x) => viewsOf(x.layout))).toEqual([['conversation'], ['terminal', 'timeline']]);
  });

  it('activeSheet is the active worksheet, else the first', async () => {
    const m = await load();
    expect(m.activeSheet()).toBeUndefined();
    m.useWorkbook.setState({ sheets: [sheet('A', '/p'), sheet('B', '/p')], active: 'B' });
    expect(m.activeSheet()?.sessionId).toBe('B');
    m.useWorkbook.setState({ active: null });
    expect(m.activeSheet()?.sessionId).toBe('A');
    m.useWorkbook.setState({ active: 'gone' });
    expect(m.activeSheet()?.sessionId).toBe('A');
  });

  it('rebindSheet re-points a worksheet after /clear (layout and draft kept); a repeat changes nothing', async () => {
    const m = await load(2);
    const layout = L(['conversation'], ['activity']);
    localStorage.setItem('cw-draft:R1', 'half a message');
    m.useWorkbook.setState({ sheets: [sheet('R1', '/p', layout, { tmux: 'cw-1' }), sheet('R9', '/q')], active: 'R1' });
    m.rebindSheet('R1', 'R2', 'cw-1');
    const st = m.useWorkbook.getState();
    expect(st.sheets[0]).toMatchObject({ sessionId: 'R2', tmux: 'cw-1' });
    expect(st.sheets[0].layout).toBe(layout);
    expect(st.active).toBe('R2');
    expect([localStorage.getItem('cw-draft:R1'), localStorage.getItem('cw-draft:R2')]).toEqual([null, 'half a message']);
    // Again (the hub's rebind and main's follow both arrive), or onto a session that has a worksheet: no change.
    m.rebindSheet('R1', 'R2', 'cw-1');
    m.rebindSheet('R9', 'R2');
    expect(m.useWorkbook.getState()).toBe(st);
    // Without a tmux the old one stays; the hub's event goes through it too.
    m.rebindSheet('R2', 'R3');
    expect(m.useWorkbook.getState().sheets[0]).toMatchObject({ sessionId: 'R3', tmux: 'cw-1' });
    window.dispatchEvent(new CustomEvent('cw-rebind', { detail: { from: 'R3', to: 'R4', tmux: 'cw-2' } }));
    expect(m.useWorkbook.getState().sheets.map((x) => [x.sessionId, x.tmux])).toEqual([['R4', 'cw-2'], ['R9', undefined]]);
    expect(m.useWorkbook.getState().active).toBe('R4');
  });

  it('rebindSheet takes the float stack and the Minimized bar order along to the new session id (/clear)', async () => {
    const m = await load(2);
    const ctl = await import('./winctl');
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L(['conversation'])), sheet('S9', '/q')], active: 'S1' });
    ctl.useWinCtl.setState({ stack: { S1: ['m', 'c'], S9: ['z'] }, mins: { S1: ['y', 'x'] } });
    m.rebindSheet('S1', 'S2');
    expect(ctl.useWinCtl.getState()).toEqual({ stack: { S2: ['m', 'c'], S9: ['z'] }, mins: { S2: ['y', 'x'] } });
    // A repeat, or onto a session with a worksheet, moves nothing.
    m.rebindSheet('S1', 'S2');
    m.rebindSheet('S9', 'S2');
    expect(ctl.useWinCtl.getState()).toEqual({ stack: { S2: ['m', 'c'], S9: ['z'] }, mins: { S2: ['y', 'x'] } });
  });
});

describe('VIEW_KINDS_AZ (the Add window list in alphabetical order)', () => {
  it('lists every kind of window once, A to Z by its label', async () => {
    const { VIEWS, VIEW_KINDS_AZ } = await import('./workbook');
    expect([...VIEW_KINDS_AZ].sort()).toEqual(Object.keys(VIEWS).sort());
    const labels = VIEW_KINDS_AZ.map((k) => VIEWS[k].label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    expect(labels[0]).toBe('Activity');
  });
});

describe('window groups (docs/specs/window-groups.md)', () => {
  /** A group spot: its own window `id` (Waiting On You) with these tabs; `front` shown. */
  const G = (id: string, size: number, tabs: Array<[string, ViewKind]>, front?: string): Win => ({ id, view: 'waitingonyou', size, scale: 1, tabs: tabs.map(([tid, view]) => ({ id: tid, view, scale: 1 })), ...(front ? { front } : {}) });
  const grouped = (): Layout => ({ cols: [{ id: 'c0', size: 60, windows: [W('conv', 'conversation', 50), G('g', 50, [['ask', 'askclaude'], ['err', 'errors']], 'err')] }, { id: 'c1', size: 40, windows: [W('term', 'terminal', 100)] }] });

  it('old layouts load exactly as saved: a 1.x rows layout, plain columns, floats, an unknown kind', async () => {
    const m = await load();
    const plain = L(['conversation', 'changes'], ['terminal']);
    const floats: Layout = { ...L(['files']), floats: [{ ...W('f', 'notepad'), scale: 1.4, x: 0.1, y: 0.2, w: 0.3, h: 0.4 }] };
    const unknown = { cols: [{ id: 'c', size: 100, windows: [W('a', 'conversation'), { id: 'n', view: 'brainstorm', size: 50, scale: 1 }] }] };
    for (const l of [plain, floats, unknown]) {
      const before = JSON.stringify(l);
      expect(m.normalizeLayout(JSON.parse(before))).toEqual(l);
      expect(JSON.stringify(m.normalizeLayout(JSON.parse(before)))).toBe(before); // byte for byte, no new keys
    }
    const rowsLayout = { rows: [{ id: 'r1', size: 100, windows: [W('a', 'conversation', 50), W('b', 'terminal', 50)] }] };
    const n = m.normalizeLayout(rowsLayout)!;
    for (const w of n.cols.flatMap((c) => c.windows)) { expect(w).not.toHaveProperty('tabs'); expect(w).not.toHaveProperty('front'); }
    // A saved row opens as it was, and is saved back as it was (fresh ids aside): no tabs or front keys appear.
    hadScreen();
    rows.set('layout:/p', plain);
    await m.useWorkbook.getState().open({ sessionId: 'S1', cwd: '/p' });
    later();
    m.useWorkbook.getState().update('S1', (l) => l);
    vi.advanceTimersByTime(800);
    const saved = puts[0].body.layout as Layout;
    expect(viewsOf(saved)).toEqual(viewsOf(plain));
    expect(JSON.stringify(saved)).not.toMatch(/"tabs"|"front"/);
    expect(saved.cols.map((c) => c.windows.map((w) => Object.keys(w).sort()))).toEqual(plain.cols.map((c) => c.windows.map((w) => Object.keys(w).sort())));
  });

  it('normalizeLayout keeps a group, drops only bad tabs, a bad text size becomes 1, a front not among the tabs goes', async () => {
    const m = await load();
    expect(m.normalizeLayout(grouped())).toEqual(grouped());
    const bad = { cols: [{ id: 'c', size: 100, windows: [{ id: 'g', view: 'conversation', size: 100, scale: 1, front: 7, tabs: [{ id: 't1', view: 'terminal', scale: -2 }, { id: 't2', view: 'No such window!', scale: 1 }, null, { view: 'files', scale: 1 }, { id: 'g', view: 'files', scale: 1 }, { id: 't1', view: 'files', scale: 1 }, { id: 't3', view: 'brainstorm', scale: 1.5 }] }] }] };
    const n = m.normalizeLayout(bad)!;
    expect(n.cols[0].windows[0]).toEqual({ id: 'g', view: 'conversation', size: 100, scale: 1, tabs: [{ id: 't1', view: 'terminal', scale: 1 }, { id: 't3', view: 'brainstorm', scale: 1.5 }] });
    // Nothing valid left: a plain window, no keys; a front naming no tab is dropped.
    expect(m.normalizeLayout({ cols: [{ id: 'c', size: 100, windows: [{ ...W('a', 'files'), tabs: 'x', front: 'zz' }] }] })!.cols[0].windows[0]).toEqual(W('a', 'files'));
    expect(m.normalizeLayout({ cols: [{ id: 'c', size: 100, windows: [{ ...W('a', 'files'), tabs: [] }] }] })!.cols[0].windows[0]).toEqual(W('a', 'files'));
    // Floating groups too; a layout is never refused because of its tabs.
    const fl = { cols: [], floats: [{ ...G('f', 33, [['x', 'notepad']], 'x'), x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] };
    expect(m.normalizeLayout(fl)).toEqual(fl);
    expect(m.normalizeLayout({ cols: [{ id: 'c', size: 100, windows: [{ ...W('a', 'files'), tabs: [{ id: 'q', view: 7 }] }] }] })).not.toBeNull();
  });

  it('cloneLayout gives every window of a group a fresh id and keeps the same tab in front', async () => {
    const m = await load();
    const c = m.cloneLayout(grouped());
    const g = c.cols[0].windows[1];
    expect(membersOf(g).map((t) => t.view)).toEqual(['waitingonyou', 'askclaude', 'errors']);
    const fresh = membersOf(g).map((t) => t.id);
    expect(fresh.filter((id) => ['g', 'ask', 'err'].includes(id))).toEqual([]);
    expect(new Set(idsOf(c)).size).toBe(idsOf(c).length);
    expect(g.front).toBe(fresh[2]);
    expect(m.cloneLayout(L(['files'])).cols[0].windows[0]).not.toHaveProperty('tabs');
  });

  it('save and restore with tabs: the PUT has the tabs and front; open() from that row restores them (fresh ids, same tab in front)', async () => {
    hadScreen();
    const m = await load(1);
    await m.useWorkbook.getState().open({ sessionId: 'S1', cwd: '/p' });
    later();
    m.useWorkbook.getState().update('S1', () => grouped());
    vi.advanceTimersByTime(800);
    const saved = puts[0].body.layout as Layout;
    expect(saved).toEqual(grouped());
    rows.set('layout:/p', JSON.parse(JSON.stringify(saved)));
    vi.useRealTimers();
    const again = await load(1);
    await again.useWorkbook.getState().open({ sessionId: 'S2', cwd: '/p' });
    const g = again.useWorkbook.getState().sheets.find((x) => x.sessionId === 'S2')!.layout.cols[0].windows[1];
    expect(membersOf(g).map((t) => t.view)).toEqual(['waitingonyou', 'askclaude', 'errors']);
    expect(g.id).not.toBe('g');
    expect(membersOf(g).find((t) => t.id === g.front)?.view).toBe('errors');
  });

  it('setActiveWin on a hidden tab brings it to the front, and that is saved; on the window in front it changes nothing', async () => {
    const m = await load(1);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', grouped())], active: 'S1' });
    later();
    m.useWorkbook.getState().setActiveWin('S1', 'err');
    vi.advanceTimersByTime(800);
    expect(puts).toHaveLength(0);
    m.useWorkbook.getState().setActiveWin('S1', 'ask');
    const sh = m.useWorkbook.getState().sheets[0];
    expect(sh.activeWin).toBe('ask');
    expect(sh.layout.cols[0].windows[1].front).toBe('ask');
    vi.advanceTimersByTime(800);
    expect((puts[0].body.layout as Layout).cols[0].windows[1].front).toBe('ask');
    // The host: no front key.
    m.useWorkbook.getState().setActiveWin('S1', 'g');
    expect(m.useWorkbook.getState().sheets[0].layout.cols[0].windows[1]).not.toHaveProperty('front');
  });

  it('defaultLayout is the standard layout: 3 columns, 7 spots, the groups with their windows in front; classicLayout is the old 4 × 2', async () => {
    const m = await load();
    const d = m.defaultLayout();
    expect(d.cols.map((c) => c.size)).toEqual([36, 32, 32]);
    expect(d.cols.map((c) => c.windows.length)).toEqual([2, 2, 3]);
    const fronts = d.cols.map((c) => c.windows.map((w) => (membersOf(w).find((t) => t.id === w.front) ?? membersOf(w)[0]).view));
    expect(fronts).toEqual([['conversation', 'waitingonyou'], ['terminal', 'activity'], ['todo', 'changes', 'preview']]);
    expect(d.cols.map((c) => c.windows.map((w) => Math.round(w.size)))).toEqual([[62, 38], [58, 42], [34, 33, 33]]);
    const kinds = d.cols.map((c) => c.windows.map((w) => membersOf(w).map((t) => t.view)));
    // Kinds this build doesn't have yet (Plan, Code: other branches) are left out.
    const has = (k: string) => Object.hasOwn(m.VIEWS, k);
    expect(kinds).toEqual([
      [['conversation'], ['waitingonyou', 'askclaude', 'errors', 'handoffdesk', 'finished']],
      [['terminal'], ['activity', 'status']],
      [(['plan', 'todo', 'upnext', 'ideas'] as ViewKind[]).filter(has), (['files', 'code', 'changes', 'database'] as ViewKind[]).filter(has), ['preview', 'browser', 'devconsole']],
    ]);
    expect(d.cols[0].windows[0]).not.toHaveProperty('tabs');
    expect(new Set(idsOf(d)).size).toBe(idsOf(d).length);
    const c = m.classicLayout();
    expect(c.cols.map((x) => x.windows.map((w) => w.view))).toEqual([['conversation', 'changes'], ['terminal', 'activity'], ['status', 'todo'], ['preview', 'files']]);
    expect(c.cols.map((x) => x.size)).toEqual([30, 28, 20, 22]);
    expect(JSON.stringify(c)).not.toMatch(/"tabs"|"front"/);
  });

  it('addGroupTo adds a ready-made group floating in front, its front tab the active window; unknown groups add nothing', async () => {
    const m = await load(1);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L(['conversation']))], active: 'S1' });
    const id = m.addGroupTo('S1', 'inbox');
    const sh = m.useWorkbook.getState().sheets[0];
    const f = sh.layout.floats![0];
    expect(membersOf(f).map((t) => t.view)).toEqual(['waitingonyou', 'askclaude', 'errors']);
    expect(id).toBe(membersOf(f)[0].id);
    expect(sh.activeWin).toBe(id);
    const p = m.addGroupTo('S1', 'plan');
    const pf = m.useWorkbook.getState().sheets[0].layout.floats![1];
    expect(membersOf(pf).find((t) => t.id === p)?.view).toBe('todo');
    expect(m.addGroupTo('S1', 'nope')).toBeNull();
    expect(m.addGroupTo('S9', 'inbox')).toBeNull();
  });
});

describe('Windows 11 windows: maximized, minimized and snapped in the layout (win11-windows brief)', () => {
  const F = (id: string, extra: Record<string, unknown> = {}) => ({ id, view: 'files' as ViewKind, size: 50, scale: 1, x: 0.2, y: 0.2, w: 0.4, h: 0.5, ...extra });
  it('normalizeLayout keeps valid flags and drops bad ones; a second docked max goes; min and snapped never on a docked window', async () => {
    const m = await load(1);
    const raw = {
      cols: [
        { id: 'c1', size: 50, windows: [{ ...W('a', 'files'), max: true, min: true, snapped: { w: 0.3, h: 0.3 } }, { ...W('b', 'files'), max: true }] },
        { id: 'c2', size: 50, windows: [{ ...W('c', 'files'), max: false }] },
      ],
      floats: [F('f', { max: true, min: true, snapped: { w: 0.3, h: 0.4 } }), F('g', { max: 'yes', min: 'yes', snapped: { w: 2, h: 0.3 } }), F('h', { snapped: { w: 0.3 } }), F('i', { max: true })],
    };
    const l = m.normalizeLayout(raw)!;
    expect(l.cols[0].windows[0]).toEqual({ ...W('a', 'files'), max: true });
    expect(l.cols[0].windows[1]).toEqual(W('b', 'files'));
    expect(l.cols[1].windows[0]).toEqual(W('c', 'files'));
    expect(l.floats![0]).toEqual(F('f', { max: true, min: true, snapped: { w: 0.3, h: 0.4 } }));
    expect(l.floats![1]).toEqual(F('g'));
    expect(l.floats![2]).toEqual(F('h'));
    expect(l.floats![3]).toEqual(F('i', { max: true })); // floats may each be maximized
  });
  it('a layout without the new keys loads as the very same spot objects, and saves back byte for byte', async () => {
    const m = await load(1);
    const raw: Layout = { cols: [{ id: 'c1', size: 100, windows: [W('a', 'files')] }], floats: [F('f')] };
    const l = m.normalizeLayout(raw)!;
    expect(l.cols[0]).toBe(raw.cols[0]);
    expect(l.floats![0]).toBe(raw.floats![0]);
    expect(JSON.stringify(l)).toBe(JSON.stringify(raw));
  });
  it('cloneLayout keeps the flags with fresh ids', async () => {
    const m = await load(1);
    const c = m.cloneLayout({ cols: [{ id: 'c1', size: 100, windows: [{ ...W('a', 'files'), max: true }] }], floats: [F('f', { min: true, snapped: { w: 0.3, h: 0.3 } })] });
    expect(c.cols[0].windows[0]).toMatchObject({ max: true });
    expect(c.cols[0].windows[0].id).not.toBe('a');
    expect(c.floats![0]).toMatchObject({ min: true, snapped: { w: 0.3, h: 0.3 } });
    expect(c.floats![0].id).not.toBe('f');
  });
  it('setActiveWin on a minimized float brings it back, and that is saved', async () => {
    const m = await load(1);
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', { cols: [{ id: 'c1', size: 100, windows: [W('a', 'files')] }], floats: [F('f', { min: true })] })], active: 'S1' });
    later();
    m.useWorkbook.getState().setActiveWin('S1', 'f');
    expect(m.useWorkbook.getState().sheets[0].layout.floats![0]).not.toHaveProperty('min');
    vi.advanceTimersByTime(800);
    expect(puts).toHaveLength(1);
    expect((puts[0].body.layout as Layout).floats![0]).not.toHaveProperty('min');
  });
  it('reveal: a docked target clears another docked max and every float max; with reveal false only min changes', async () => {
    const m = await load(1);
    const lay = (): Layout => ({ cols: [{ id: 'c1', size: 100, windows: [{ ...W('term', 'terminal'), max: true }, W('files', 'files')] }], floats: [F('f', { max: true }), F('g', { min: true })] });
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', lay())], active: 'S1' });
    m.useWorkbook.getState().setActiveWin('S1', 'files', { reveal: false });
    expect(m.useWorkbook.getState().sheets[0].layout).toEqual(lay());
    m.useWorkbook.getState().setActiveWin('S1', 'files');
    const l = m.useWorkbook.getState().sheets[0].layout;
    expect(l.cols[0].windows[0]).not.toHaveProperty('max');
    expect(l.floats![0]).not.toHaveProperty('max');
    expect(l.floats![1].min).toBe(true); // another float's min is left as it is
    // The maximized docked window itself, made active: it stays maximized.
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', lay())], active: 'S1' });
    m.useWorkbook.getState().setActiveWin('S1', 'term');
    expect(m.useWorkbook.getState().sheets[0].layout.cols[0].windows[0].max).toBe(true);
  });
  it('a float made active comes to the front of the stack; a click (reveal false) does not', async () => {
    const m = await load(1);
    const { useWinCtl } = await import('./winctl');
    useWinCtl.setState({ stack: {}, mins: {} });
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', { cols: [], floats: [F('f'), F('g')] })], active: 'S1' });
    m.useWorkbook.getState().setActiveWin('S1', 'f', { reveal: false });
    expect(useWinCtl.getState().stack.S1).toBeUndefined();
    m.useWorkbook.getState().setActiveWin('S1', 'f');
    expect(useWinCtl.getState().stack.S1).toEqual(['f']);
  });
});
