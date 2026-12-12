import { go } from '../nav';
import { activeSheet, addWindowTo, useWorkbook, VIEWS, type ViewKind } from '../workbook';
import { winsOf } from '../docking';
import { useFileRequest } from '../fileRequests';
import { useBoardRequest } from '../boardRequests';
import { useDiagramRequest } from '../diagramRequests';
import { useBrowserRequest } from '../browserRequests';
import { newId, onMsg, post, waitFor } from './bus';
import { participating, viewOnScreens } from './registry';
import { boxOpen } from '../parts/boxOpen';
import { MS, SCREEN, untilOf, type FocusPayload, type ScreenMsg, type ScreenMsgBody, type ScreenNo } from './protocol';

/**
 * Requests that used to assume one window: "show the Files window and open this file",
 * "put this text in the message box". With extra screens, the window showing that kind of window can be another one:
 * the request goes there (`route`), and that window answers whether it took it (`route-ack`). When none does, it
 * happens here, as before.
 */

type Route = Extract<ScreenMsgBody, { t: 'route' }>;
type RouteAck = Extract<ScreenMsg, { t: 'route-ack' }>;

/**
 * The target takes a request at the latest this long before the sender stops waiting (MS.routeAck), or refuses it: a yes
 * that arrives after that is too late, and the request would happen in both windows (text typed into the message box
 * there and into the terminal here). Counted from when the sender sent it (`until`).
 */
const ACK_MARGIN_MS = 300;

/** Ask window `to` to take a request. True once it says it did; false when it couldn't or didn't answer in time. */
async function ask(to: ScreenNo, r: Pick<Route, 'sessionId' | 'view' | 'kind' | 'text' | 'focus'>): Promise<boolean> {
  const id = newId();
  const ack = waitFor<RouteAck>((m) => m.t === 'route-ack' && m.id === id, MS.routeAck);
  post({ t: 'route', id, from: SCREEN, to, ...r, until: Date.now() + MS.routeAck - ACK_MARGIN_MS });
  return (await ack)?.ok === true;
}

/**
 * The "open this" request waiting here for a window of this kind, not yet taken by one (a file link, a board, a page
 * for the Browser window), and how to mark it taken once another window has it.
 */
function waiting(view: ViewKind, sessionId: string): { focus: FocusPayload; taken(): void } | null {
  if (view === 'files') {
    const { req, handled } = useFileRequest.getState();
    if (req && req.seq > handled) {
      return { focus: { file: { cwd: req.cwd, path: req.path, ...(req.line !== undefined ? { line: req.line } : {}) } }, taken: () => useFileRequest.getState().done(req.seq) };
    }
  } else if (view === 'design') {
    const { req, handled } = useBoardRequest.getState();
    if (req && req.seq > handled) {
      return { focus: { board: { project: req.project, name: req.name, ...(req.capture !== undefined ? { capture: req.capture } : {}) } }, taken: () => useBoardRequest.getState().done(req.seq) };
    }
  } else if (view === 'flowchart') {
    const { req, handled } = useDiagramRequest.getState();
    if (req && req.seq > handled) return { focus: { diagram: { project: req.project, path: req.path } }, taken: () => useDiagramRequest.getState().done(req.seq) };
  } else if (view === 'browser') {
    const { req, handled } = useBrowserRequest.getState();
    if (req && req.seq > handled && req.sessionId === sessionId) {
      return { focus: { browser: { sessionId: req.sessionId, url: req.url, pick: req.pick, ...(req.markup ? { markup: true } : {}) } }, taken: () => { useBrowserRequest.getState().take(req.seq); } };
    }
  }
  return null;
}

/**
 * Make sure the owner sees a window of this kind for the session showing here (the Workbook page's ensureWindow): this
 * window's own, brought to the front; else the one another screen shows, which also gets the "open this" request
 * waiting here; else a new one here, floating, which takes that request itself.
 */
export async function ensureView(view: ViewKind): Promise<void> {
  const sheet = activeSheet();
  if (!sheet) return;
  const sid = sheet.sessionId;
  const focusHere = () => {
    const sh = useWorkbook.getState().sheets.find((x) => x.sessionId === sid);
    const w = sh && winsOf(sh.layout).find((x) => x.view === view);
    if (w) useWorkbook.getState().setActiveWin(sid, w.id);
    return !!w;
  };
  if (focusHere()) return;
  if (participating()) {
    const req = waiting(view, sid);
    for (const n of viewOnScreens(sid, view)) {
      if (await ask(n, { sessionId: sid, view, kind: 'focus', ...(req ? { focus: req.focus } : {}) })) { req?.taken(); return; }
    }
    if (focusHere()) return; // one was added here in the meantime
  }
  addWindowTo(sid, view, 'link');
}

/**
 * Put text in the session's message box in another window: its Conversation window is there, not here. Returns the
 * window that took it, or null when none did (the caller types it into the terminal instead, as before).
 */
export async function insertElsewhere(sessionId: string, text: string): Promise<ScreenNo | null> {
  if (!participating()) return null;
  for (const n of viewOnScreens(sessionId, 'conversation')) {
    if (await ask(n, { sessionId, view: 'conversation', kind: 'insert', text })) return n;
  }
  return null;
}

const isView = (v: unknown): v is ViewKind => typeof v === 'string' && Object.hasOwn(VIEWS, v);
const str = (v: unknown): v is string => typeof v === 'string';

/** Open a focus route's request in this window's own store, where its window of that kind takes it. */
function openHere(view: ViewKind, f: FocusPayload | undefined) {
  if (!f || typeof f !== 'object') return;
  const { file, board, browser, diagram } = f;
  if (view === 'files' && file && str(file.cwd) && str(file.path)) {
    useFileRequest.getState().open({ cwd: file.cwd, path: file.path, line: typeof file.line === 'number' ? file.line : undefined });
  } else if (view === 'design' && board && str(board.project) && str(board.name)) {
    useBoardRequest.getState().open({ project: board.project, name: board.name, capture: board.capture });
  } else if (view === 'flowchart' && diagram && str(diagram.project) && str(diagram.path)) {
    useDiagramRequest.getState().open({ project: diagram.project, path: diagram.path });
  } else if (view === 'browser' && browser && str(browser.sessionId) && str(browser.url)) {
    useBrowserRequest.getState().open({ sessionId: browser.sessionId, url: browser.url, pick: browser.pick === true, ...(browser.markup === true ? { markup: true } : {}) });
  }
}

/**
 * Take a request here when this window shows that session (its worksheet showing now) with that kind of window, and the
 * sender still waits for the answer (`until`). An insert goes into the message box: its Conversation window hears
 * `cw-insert`. A focus opens its request here and brings the window to the front, only while the owner can see this
 * window; main also shows its Sessions page.
 */
function take(m: Route): boolean {
  if (Date.now() > untilOf(m.until)) return false;
  const sh = activeSheet();
  if (!sh || !str(m.sessionId) || sh.sessionId !== m.sessionId || !isView(m.view)) return false;
  const w = winsOf(sh.layout).find((x) => x.view === m.view);
  if (!w) return false;
  if (m.kind === 'insert') {
    // Its message box must be open here to hear it (the session's tab showing, running in CodeWorks): else the sender keeps it.
    if (m.view !== 'conversation' || !str(m.text) || !boxOpen(m.sessionId)) return false;
    window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: m.sessionId, text: m.text } }));
    return true;
  }
  if (m.kind !== 'focus') return false;
  // Hidden (minimised, or fully covered where the browser reports that): it can't come to the front by itself, so the
  // window is shown where the owner is instead. Text above still goes in: it waits in the message box.
  if (document.visibilityState !== 'visible') return false;
  openHere(m.view, m.focus);
  useWorkbook.getState().setActiveWin(sh.sessionId, w.id);
  if (SCREEN === 1) go({ page: 'sessions' });
  return true;
}

/** This window's side: take the requests the other windows send it, and answer each one. Returns the function that stops it. */
export function startRouter(): () => void {
  return onMsg((m) => {
    if (m.t !== 'route' || m.to !== SCREEN || !str(m.id) || !participating()) return;
    let ok = false;
    try { ok = take(m); } catch (e) { console.error('[screens] route', e); }
    post({ t: 'route-ack', id: m.id, ok });
  });
}
