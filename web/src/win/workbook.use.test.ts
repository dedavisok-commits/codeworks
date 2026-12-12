import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet, ViewKind, Win, WindowUseEvent } from './workbook';

// Window use: which functions of workbook.ts tell the counter, and which do not. Restoring a saved layout, the
// standard layout and a plain layout change add nothing; an add counts once, not once as an add and again as a front.
const W = (id: string, view: ViewKind): Win => ({ id, view, size: 50, scale: 1 });
const L = (...views: ViewKind[]): Layout => ({ cols: [{ id: 'c0', size: 100, windows: views.map((v, i) => W(`${v}${i}`, v)) }] });
const sheet = (sessionId: string, cwd: string, layout: Layout): Sheet => ({ sessionId, cwd, layout });

type Workbook = typeof import('./workbook');
let m: Workbook;
let heard: WindowUseEvent[];
let stop: () => void;

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ layout: null, templates: {}, defaultName: null }), { status: 200, headers: { 'content-type': 'application/json' } })));
  sessionStorage.clear(); localStorage.clear();
  m = await import('./workbook');
  heard = [];
  stop = m.watchWindowUse((e) => heard.push(e));
});
afterEach(() => { stop(); m.flushSaves(); m.useWorkbook.setState({ sheets: [], active: null }); vi.unstubAllGlobals(); });

describe('window use is told about adds and fronts, once each', () => {
  it('an add by hand is one "hand" event with the kind and the project folder, and no second "front" for the same add', () => {
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L('conversation'))] });
    const id = m.addWindowTo('S1', 'timeline');
    expect(id).toBeTruthy();
    expect(heard).toEqual([{ kind: 'timeline', how: 'hand', project: '/p' }]);
    expect(m.useWorkbook.getState().sheets[0].activeWin).toBe(id); // it was still brought forward
  });

  it('a link or a file asking for a window is "link"', () => {
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L('conversation'))] });
    m.addWindowTo('S1', 'files', 'link');
    expect(heard.map((e) => `${e.kind}:${e.how}`)).toEqual(['files:link']);
  });

  it('a ready-made group is one "group" event per kind in it, and no "front"', async () => {
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L('conversation'))] });
    const { GROUPS, groupKinds } = await import('./groups');
    const g = GROUPS.find((x) => groupKinds(x).length > 1)!;
    expect(m.addGroupTo('S1', g.key)).toBeTruthy();
    expect(heard.map((e) => e.how)).toEqual(groupKinds(g).map(() => 'group'));
    expect(heard.map((e) => e.kind)).toEqual(groupKinds(g));
  });

  it('bringing a window to the front is a "front" event with its kind (a tab in a group too)', () => {
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L('conversation', 'files'))] });
    m.useWorkbook.getState().setActiveWin('S1', 'files1');
    expect(heard).toEqual([{ kind: 'files', how: 'front', project: '/p' }]);
    m.useWorkbook.getState().setActiveWin('S1', 'nosuchwindow');
    m.useWorkbook.getState().setActiveWin('NOSUCHSHEET', 'files1');
    expect(heard).toHaveLength(1);
  });

  it('an add to a session with no worksheet here counts nothing', () => {
    expect(m.addWindowTo('NONE', 'files')).toBeNull();
    expect(heard).toEqual([]);
  });

  it('restoring a saved layout (opening a worksheet) and changing a layout count nothing', async () => {
    const saved: Layout = L('activity', 'files', 'timeline');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ layout: saved, templates: {}, defaultName: null, screens: {} }), { status: 200, headers: { 'content-type': 'application/json' } })));
    await m.useWorkbook.getState().open({ sessionId: 'S9', tmux: 'cw-9', cwd: '/p', interview: false });
    expect(m.useWorkbook.getState().sheets).toHaveLength(1);
    m.useWorkbook.getState().update('S9', (l) => ({ ...l, cols: [...l.cols] }));
    m.useWorkbook.getState().setActive('S9');
    expect(heard).toEqual([]);
  });

  it('only the kind, how and project are in an event, and a listener that throws never stops the add', () => {
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L('conversation'))] });
    stop();
    stop = m.watchWindowUse(() => { throw new Error('boom'); });
    expect(m.addWindowTo('S1', 'files')).toBeTruthy();
    stop();
    stop = m.watchWindowUse((e) => heard.push(e));
    m.addWindowTo('S1', 'changes');
    expect(Object.keys(heard[0]).sort()).toEqual(['how', 'kind', 'project']);
  });

  it('taking the listener away stops the events (the feature is off)', () => {
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L('conversation'))] });
    stop();
    m.addWindowTo('S1', 'files');
    m.useWorkbook.getState().setActiveWin('S1', 'conversation0');
    expect(heard).toEqual([]);
  });

  it('a sheet saved without a folder still adds and comes to the front, with and without a listener', async () => {
    const noCwd = { sessionId: 'S1', layout: L('conversation', 'files') } as unknown as Sheet; // an old tab: no cwd
    (await import('../store/app')).useApp.setState({ projects: [{ name: 'x', path: '/x', root: '/' }] } as never); // so a folder is looked up
    m.useWorkbook.setState({ sheets: [noCwd] });
    // with the listener (its project can't be worked out: nothing is heard, nothing breaks)
    const id = m.addWindowTo('S1', 'timeline');
    expect(id).toBeTruthy();
    expect(m.useWorkbook.getState().sheets[0].activeWin).toBe(id);
    expect(() => m.useWorkbook.getState().setActiveWin('S1', 'files1')).not.toThrow();
    expect(m.useWorkbook.getState().sheets[0].activeWin).toBe('files1');
    expect(m.addGroupTo('S1', 'notes')).toBeTruthy();
    // without one
    stop();
    m.useWorkbook.setState({ sheets: [noCwd] });
    const id2 = m.addWindowTo('S1', 'changes');
    expect(m.useWorkbook.getState().sheets[0].activeWin).toBe(id2);
    expect(() => m.useWorkbook.getState().setActiveWin('S1', 'files1')).not.toThrow();
  });

  it('bringing a window forward quietly (a move onto this screen) is not a front', () => {
    m.useWorkbook.setState({ sheets: [sheet('S1', '/p', L('conversation', 'files'))] });
    m.frontQuietly('S1', 'files1');
    expect(heard).toEqual([]);
    expect(m.useWorkbook.getState().sheets[0].activeWin).toBe('files1');
  });
});
