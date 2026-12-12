import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Layout, Sheet, ViewKind } from '../workbook';
import type { Follow, ScreenEntry } from '../screens/registry';

// Every request is recorded; the other screens' message boxes are played by insertElsewhere (Part 4's routing).
const calls: Array<{ path: string; body?: unknown }> = [];
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  api: vi.fn(async (path: string, opts: { body?: unknown } = {}) => { calls.push({ path, ...opts }); return {}; }),
}));
const insertElsewhere = vi.fn(async (_sessionId: string, _text: string): Promise<1 | 2 | 3 | null> => null);
vi.mock('../screens/route', () => ({ insertElsewhere: (id: string, text: string) => insertElsewhere(id, text) }));

const { hasConversationWindow, insertIntoMessageBox, listenForInserts, putInMessageBox, typeable } = await import('./messageBox');

/** The session's message box open here (its Composer mounted), until closed or the test ends. */
const closers: Array<() => void> = [];
const openBox = (sessionId: string) => { const close = listenForInserts(sessionId); closers.push(close); return close; };
const { useWorkbook } = await import('../workbook');
const { useScreens } = await import('../screens/registry');

const L = (docked: ViewKind[], floats: ViewKind[] = []): Layout => ({
  cols: docked.length ? [{ id: 'c0', size: 100, windows: docked.map((v, i) => ({ id: `${v}${i}`, view: v, size: 100 / docked.length, scale: 1 })) }] : [],
  ...(floats.length ? { floats: floats.map((v, i) => ({ id: `f${v}${i}`, view: v, size: 0, scale: 1, x: 10, y: 10, w: 400, h: 300 })) } : {}),
});
const sheet = (sessionId: string, layout: Layout): Sheet => ({ sessionId, tmux: `cw-${sessionId}`, cwd: '/srv/www/test', layout });
/** What another window shows: its active session and its layout of it. */
const elsewhere = (entries: Partial<Record<1 | 2 | 3, Omit<ScreenEntry, 'screen'>>>) =>
  useScreens.setState({ entries: Object.fromEntries(Object.entries(entries).map(([n, e]) => [n, { screen: Number(n), ...e }])) as never });
const follow = (sheets: Follow['sheets'], active: string | null = null): Follow => ({ t: 'follow', owner: 'M', sheets, active });

const inserted: Array<{ sessionId: string; text: string }> = [];
const onInsert = (e: Event) => inserted.push((e as CustomEvent<{ sessionId: string; text: string }>).detail);
const A = { id: 'A', tmux: 'cw-A' };

beforeEach(() => {
  calls.length = 0; inserted.length = 0;
  insertElsewhere.mockReset().mockResolvedValue(null);
  useWorkbook.setState({ sheets: [], active: null });
  useScreens.setState({ entries: {}, follow: null });
  localStorage.clear();
  window.addEventListener('cw-insert', onInsert);
});
afterEach(() => { window.removeEventListener('cw-insert', onInsert); vi.restoreAllMocks(); closers.splice(0).forEach((c) => c()); });

describe('is there a Conversation window for the session', () => {
  it('here (docked or floating), or in another window showing that session; not for another session or without one', () => {
    expect(hasConversationWindow('A')).toBe(false);
    useWorkbook.setState({ sheets: [sheet('A', L(['activity'], ['conversation']))] });
    expect(hasConversationWindow('A')).toBe(true);
    useWorkbook.setState({ sheets: [sheet('A', L(['activity']))] });
    expect(hasConversationWindow('A')).toBe(false);
    elsewhere({ 2: { sessionId: 'B', layout: L(['conversation']) }, 3: { sessionId: 'A', layout: L(['timeline']) } });
    expect(hasConversationWindow('A')).toBe(false);
    elsewhere({ 2: { sessionId: 'A', layout: L(['conversation']) } });
    expect(hasConversationWindow('A')).toBe(true);
  });
});

describe('insertIntoMessageBox', () => {
  it('here: straight into its message box, at once (with no tab marked active, the first worksheet is the one showing)', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation']))], active: null });
    openBox('A');
    elsewhere({ 2: { sessionId: 'A', layout: L(['conversation']) } });
    const done = insertIntoMessageBox('A', '/p/shot.png');
    expect(inserted).toEqual([{ sessionId: 'A', text: '/p/shot.png' }]); // before anything is awaited
    expect(await done).toBe(true);
    expect(insertElsewhere).not.toHaveBeenCalled();
  });

  it('here, but its message box is not open (its tab not showing): its saved draft', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation'])), sheet('B', L(['conversation']))], active: 'A' });
    openBox('B'); // another session's box is open: not A's
    localStorage.setItem('cw-draft:A', 'Look at');
    expect(await insertIntoMessageBox('A', '/p/board.png')).toBe(true);
    expect(localStorage.getItem('cw-draft:A')).toBe('Look at /p/board.png');
    expect(inserted).toEqual([]);
    expect(insertElsewhere).not.toHaveBeenCalled();
    // A box that opened and closed again: the draft too.
    openBox('A')();
    expect(await insertIntoMessageBox('A', 'more')).toBe(true);
    expect(localStorage.getItem('cw-draft:A')).toBe('Look at /p/board.png more');
    expect(inserted).toEqual([]);
    // Storage blocked: false, so the caller types it into Claude's input line.
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    expect(await insertIntoMessageBox('A', 'x')).toBe(false);
  });

  it('here but not open, while another screen has its box open: that screen takes it (no draft written under typing there)', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation'])), sheet('B', L(['conversation']))], active: 'B' });
    elsewhere({ 2: { sessionId: 'A', layout: L(['conversation']) } });
    insertElsewhere.mockResolvedValueOnce(2);
    expect(await insertIntoMessageBox('A', 'one')).toBe(true);
    expect(await putInMessageBox(A, 'two')).toBe('other-tab'); // no answer this time: the draft
    expect(insertElsewhere.mock.calls).toEqual([['A', 'one'], ['A', 'two']]);
    expect(localStorage.getItem('cw-draft:A')).toBe('two');
    expect(inserted).toEqual([]);
  });

  it('a box opened twice (a new one mounting before the old one goes) stays open until both have closed', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const first = openBox('A');
    const second = openBox('A');
    first();
    first(); // closing the same one again changes nothing
    expect(await insertIntoMessageBox('A', 'one')).toBe(true);
    expect(inserted).toEqual([{ sessionId: 'A', text: 'one' }]);
    second();
    expect(await insertIntoMessageBox('A', 'two')).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(localStorage.getItem('cw-draft:A')).toBe('two');
  });

  it('not here: the window showing it with a Conversation window takes it; false when it does not answer', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['activity']))], active: 'A' });
    elsewhere({ 2: { sessionId: 'A', layout: L(['conversation']) } });
    insertElsewhere.mockResolvedValueOnce(2);
    expect(await insertIntoMessageBox('A', 'hello')).toBe(true);
    expect(insertElsewhere).toHaveBeenCalledWith('A', 'hello');
    expect(await insertIntoMessageBox('A', 'again')).toBe(false); // no answer this time
    expect(inserted).toEqual([]);
  });

  it('no Conversation window anywhere: false without asking the other windows', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['terminal']))], active: 'A' });
    elsewhere({ 2: { sessionId: 'A', layout: L(['files']) } });
    expect(await insertIntoMessageBox('A', 'x')).toBe(false);
    expect(insertElsewhere).not.toHaveBeenCalled();
  });
});

describe('putInMessageBox', () => {
  it('here, on the worksheet showing: into its message box', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    openBox('A');
    expect(await putInMessageBox(A, 'x')).toBe('conversation');
    expect(inserted).toEqual([{ sessionId: 'A', text: 'x' }]);
    expect(calls).toEqual([]);
  });

  it('here, on a worksheet that is not showing: added to its saved draft', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation'])), sheet('B', L(['conversation']))], active: 'B' });
    localStorage.setItem('cw-draft:A', 'Look at');
    expect(await putInMessageBox(A, 'this')).toBe('other-tab');
    expect(localStorage.getItem('cw-draft:A')).toBe('Look at this');
    localStorage.setItem('cw-draft:A', 'Two lines\n');
    await putInMessageBox(A, 'more');
    expect(localStorage.getItem('cw-draft:A')).toBe('Two lines\nmore');
    expect(inserted).toEqual([]);
    expect(insertElsewhere).not.toHaveBeenCalled();
  });

  it('its worksheet listed as showing but its message box not open (not mounted yet, or not running in CodeWorks): added to its saved draft', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    expect(await putInMessageBox(A, 'from a Design window')).toBe('other-tab');
    expect(localStorage.getItem('cw-draft:A')).toBe('from a Design window');
    expect(inserted).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('here but storage is blocked: Claude\'s input line, as before', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation'])), sheet('B', L([]))], active: 'B' });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    expect(await putInMessageBox(A, 'x')).toBe('terminal');
    expect(calls).toEqual([{ path: '/api/sessions/cw-A/input', body: { text: 'x', submit: false } }]);
  });

  it('on another screen: into that screen\'s message box', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['terminal']))], active: 'A' });
    elsewhere({ 3: { sessionId: 'A', layout: L(['conversation']) } });
    insertElsewhere.mockResolvedValueOnce(3);
    expect(await putInMessageBox(A, 'x')).toBe('conversation');
    expect(insertElsewhere).toHaveBeenCalledWith('A', 'x');
    expect(calls).toEqual([]);
    expect(localStorage.getItem('cw-draft:A')).toBeNull();
  });

  it('a screen whose session has a Conversation window in a main tab that is not showing: that box\'s saved draft', async () => {
    useScreens.setState({ follow: follow([{ sessionId: 'A', tmux: 'cw-A', cwd: '/p', interview: false, conversation: true }, { sessionId: 'B', cwd: '/p', interview: false, conversation: false }], 'B') });
    expect(await putInMessageBox(A, 'x')).toBe('other-tab');
    expect(localStorage.getItem('cw-draft:A')).toBe('x');
    // Main's tab has no Conversation window: the terminal.
    expect(await putInMessageBox({ id: 'B', tmux: 'cw-B' }, 'y')).toBe('terminal');
    expect(calls).toEqual([{ path: '/api/sessions/cw-B/input', body: { text: 'y', submit: false } }]);
  });

  it('nowhere: Claude\'s input line, never sent; an outside session (no tmux) has no message box at all', async () => {
    elsewhere({ 2: { sessionId: 'A', layout: L(['conversation']) } }); // it doesn't answer
    expect(await putInMessageBox(A, 'x')).toBe('terminal');
    expect(insertElsewhere).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([{ path: '/api/sessions/cw-A/input', body: { text: 'x', submit: false } }]);
    await expect(putInMessageBox({ id: 'Z' }, 'x')).rejects.toThrow("This session isn't running in CodeWorks, so there is no message box to put it in.");
  });
});

describe('control characters never go in (review 2026-10-16)', () => {
  // An ESC[201~ in the text would end the terminal's paste early, and the keys after it (two Shift+Tabs and an Enter)
  // would act on the session; in the message box they can't even be seen.
  const EVIL = 'foo\x1b[201~\x1b[Z\x1b[Z\r';
  const CLEAN = 'foo[201~[Z[Z\n';

  it('typeable keeps line ends and tabs and takes out every other C0 and C1 control character', () => {
    expect(typeable('a\tb\nc\r\nd\re')).toBe('a\tb\nc\nd\ne');
    expect(typeable('x\u0000\u0007\u000b\u000c\u001b\u007f\u0080\u009b\u009fy é —')).toBe('xy é —');
  });

  it('cleaned on every way in: this message box, a saved draft, another screen\'s box and Claude\'s input line', async () => {
    useWorkbook.setState({ sheets: [sheet('A', L(['conversation']))], active: 'A' });
    const close = openBox('A');
    await putInMessageBox(A, EVIL);
    await insertIntoMessageBox('A', EVIL);
    expect(inserted).toEqual([{ sessionId: 'A', text: CLEAN }, { sessionId: 'A', text: CLEAN }]);
    close();

    useWorkbook.setState({ sheets: [sheet('A', L(['conversation'])), sheet('B', L([]))], active: 'B' });
    expect(await putInMessageBox(A, EVIL)).toBe('other-tab');
    expect(localStorage.getItem('cw-draft:A')).toBe(CLEAN);

    useWorkbook.setState({ sheets: [sheet('A', L(['terminal']))], active: 'A' });
    elsewhere({ 3: { sessionId: 'A', layout: L(['conversation']) } });
    insertElsewhere.mockResolvedValueOnce(3);
    expect(await putInMessageBox(A, EVIL)).toBe('conversation');
    expect(insertElsewhere).toHaveBeenLastCalledWith('A', CLEAN);

    expect(await putInMessageBox(A, EVIL)).toBe('terminal');
    expect(calls).toEqual([{ path: '/api/sessions/cw-A/input', body: { text: CLEAN, submit: false } }]);
  });
});
