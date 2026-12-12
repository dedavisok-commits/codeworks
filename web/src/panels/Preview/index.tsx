import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { LAST_PREVIEW, openExternal, rewriteLocalUrl } from '../../lib/links';
import { useApp } from '../../store/app';
import { detectMentions, RESERVED, refusal } from './ports';
import { useWorkbook } from '../../win/workbook';
import { useBrowserRequest, pickWaitState, PICK_WAIT_MS } from '../../win/browserRequests';
import BeforeAfter from '../../win/parts/BeforeAfter';
import { useCompares, NO_COMPARE, clock, notYetMarks, type CompareSummary, type WinCompare } from '../../win/parts/beforeAfter';
import { insertIntoMessageBox } from '../../win/parts/messageBox';
import { IS_CLEAN, PROFILE } from '../../profile';
import { BOX } from '../../lib/box';
import { cleanPreviewOrigin } from '../../lib/edition';
import { Slot } from '../../features/Slot';
import { usePresenting } from '../../features/projector/store';

/**
 * The last port and path any Preview window showed (localStorage, one for the whole browser: lib/links.ts LAST_PREVIEW),
 * and `win`, the id of the window that opened it (Go, a pick, Reload, Open in new window, a page asked for with the
 * window). Only that window reopens its own last page by itself, and only when it is that very page: the preview proxy
 * routes every request of this browser by one cookie (cw_preview_port, set by the page opened last), so two windows
 * reopening two ports would each send their requests to whichever port answered last. A local link opened from a terminal
 * moves that cookie too and names no window: it drops `win` (lib/links.ts openLink), so no window reopens its page by
 * itself until the owner opens one in a Preview window. Every other window only fills its boxes: with its own page, else
 * with its project's last page or its project's only web server (pageForBoxes), else, in no project, with this one.
 */
const KEY = LAST_PREVIEW;
/** One Preview window's own last page, under its window id (sessionStorage, where the worksheets keep their windows). */
const winKey = (win: string) => `cw-preview:${win}`;
/**
 * The last page a Preview window opened for each project, under the project's folder (localStorage: every window of the
 * project's sessions, in any browser tab, starts with it). Only its port and path: it fills a window's boxes and is never
 * opened by itself (only a window's own page, in the last window the owner opened a page in, ever is).
 */
const projectKey = (project: string) => `cw-preview-project:${project}`;

/**
 * A page a Preview window showed: its port and path, and the socket Detected ports listed on that port when it was
 * opened, only when it was a web server CodeWorks recognises (reopenable: none for an Apache site, a port listed only
 * because the owner named it, or one that wasn't listed, none of which is reopened by itself).
 */
interface Shown { port: number; path: string; socket?: string }

function loadSaved(): { port: string; path: string; win?: string } {
  try { return { port: '', path: '/', ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return { port: '', path: '/' }; }
}

/**
 * Is this window's own page the last page opened through the preview, and opened in this window? Its own page is kept in
 * this browser tab (sessionStorage), the last page for the whole browser (localStorage): they differ when the window was
 * moved to another screen and a page was opened there (a window keeps its id when it moves), or when this tab is a copy
 * of another. Reopening its own page then would pull the preview's cookie away from the page the owner opened last.
 */
function isLastPage(win: string, shown: Shown): boolean {
  const last = loadSaved();
  return !!win && last.win === win && String(last.port) === String(shown.port) && last.path === shown.path;
}

/** The last page opened for this project, or null (none kept, a port Preview refuses, or storage blocked). */
function loadProjectPage(project: string): { port: number; path: string } | null {
  try {
    const v = JSON.parse(localStorage.getItem(projectKey(project)) ?? 'null') as { port?: unknown; path?: unknown } | null;
    const port = Number(v?.port);
    if (!v || !Number.isInteger(port) || RESERVED(port)) return null;
    return { port, path: typeof v.path === 'string' && v.path.startsWith('/') ? v.path : '/' };
  } catch { return null; }
}

/** Keep this page as the project's last one (a full or blocked storage keeps none: it only fills boxes). */
function saveProjectPage(project: string, port: number, path: string): void {
  try { localStorage.setItem(projectKey(project), JSON.stringify({ port, path })); } catch { /* storage full or blocked */ }
}

/** This window's own last page, or null (none kept, or storage blocked). */
function loadShown(win: string): Shown | null {
  if (!win) return null;
  try {
    const v = JSON.parse(sessionStorage.getItem(winKey(win)) ?? 'null') as Partial<Shown> | null;
    const port = Number(v?.port);
    if (!v || !Number.isInteger(port) || RESERVED(port)) return null;
    return { port, path: typeof v.path === 'string' && v.path.startsWith('/') ? v.path : '/', ...(typeof v.socket === 'string' && v.socket ? { socket: v.socket } : {}) };
  } catch { return null; }
}

/** The URL the iframe should load: the HTTPS preview origin, or the plain-http preview port when the app itself is on http (dev).
 *  A clean server's own preview door (cleanPreviewOrigin) is used whatever the scheme: behind an SSH tunnel the app is
 *  http://localhost:<port>. */
export function previewUrl(port: number, path: string, loc: { protocol: string; hostname: string }, devPort: number | null): string | null {
  const target = `http://localhost:${port}${path.startsWith('/') ? path : `/${path}`}`;
  if (loc.protocol === 'https:' || cleanPreviewOrigin()) return rewriteLocalUrl(target, loc.hostname);
  return devPort ? rewriteLocalUrl(target, loc.hostname, `http://${loc.hostname}:${devPort}`) : null;
}

/**
 * A port Detected ports lists, from GET /api/preview/ports (server/src/services/localSites.ts webPorts): a web server
 * CodeWorks recognises from its program, an Apache site, or a port the owner named, read from what `ss`, /proc and Apache's
 * config say (nothing is sent to a program until the owner opens it). title is "8000 · shop · web app (uvicorn)",
 * what is what it is (or the owner's own name for the port), detail says how it was found, kind what holds it ('apache' for
 * an Apache site), listedAs why it is listed (notListed: on a port listed only because the owner named it, why it wouldn't
 * be listed otherwise), socket tells the listener holding the port now from any other (the same value: the same
 * listener; what answers behind an Apache site's socket, or a named port's, can change, so only a recognised web server
 * is reopened by itself: reopenable).
 */
interface WebPort {
  port: number; title: string; what: string; detail: string; project?: string; own?: boolean; socket?: string;
  kind?: string; listedAs?: 'apache' | 'recognised' | 'named'; notListed?: string;
}

/**
 * May a page on this listed port come back by itself? Only on a web server CodeWorks recognises (listedAs 'recognised'),
 * on a socket Detected ports gave. Never on an Apache site or a port listed only because the owner named it: what holds those
 * may pass requests on (Apache's ProxyPass, an ssh tunnel, socat) to a program that changed while the socket stayed. Nor
 * on one the answer gives no reason for (a server from before listedAs).
 */
const reopenable = (p: WebPort | undefined): p is WebPort & { socket: string } => !!p && p.listedAs === 'recognised' && p.kind !== 'apache' && !!p.socket;
/** A listening port not listed ("53682 · rclone (in /home/u)"): only to name a port Claude mentioned. */
interface OtherPort { port: number; title: string; detail: string }
/**
 * `listening`: every port anything listens on, listed or not. `project`, `projectPath`: the session's project, by name
 * and folder (null for none: a folder session, one on another box, or no session).
 */
interface Found { ports: WebPort[]; others: OtherPort[]; listening: number[]; project?: string | null; projectPath?: string | null }
/**
 * What put a page in the boxes of a window that has none of its own (the empty window says which): the last page opened
 * for this project, the only web server running in this project (`title`: its entry in Detected ports), or, for a
 * window in no project, the last page any Preview window showed.
 */
type Filled = { from: 'project' } | { from: 'only'; title: string } | { from: 'any' };

/**
 * The page for the boxes of a window with no page of its own, from a Detected ports answer: the last page opened for its
 * project; else, when nothing was opened for the project yet and exactly one web server CodeWorks recognises runs in it,
 * that one (at the address Claude gave for it, if Claude mentioned it); a window in no project takes the last page any
 * Preview window showed, as before. null: nothing to put there (yet). It only fills the boxes: nothing is opened by
 * itself, since CodeWorks can't tell an app from a one-time sign-in page, which the first request would use up.
 */
export function pageForBoxes(found: Pick<Found, 'ports' | 'project' | 'projectPath'>, mentions: Map<number, string>): { port: number; path: string; filled: Filled } | null {
  const project = found.projectPath || found.project || '';
  if (!project) {
    const last = loadSaved();
    const port = Number(last.port);
    return Number.isInteger(port) && port > 0 && !RESERVED(port) ? { port, path: typeof last.path === 'string' && last.path.startsWith('/') ? last.path : '/', filled: { from: 'any' } } : null;
  }
  const kept = loadProjectPage(project);
  if (kept) return { ...kept, filled: { from: 'project' } };
  const servers = found.ports.filter((p) => p.own && p.listedAs === 'recognised' && p.kind !== 'apache' && !RESERVED(p.port));
  if (servers.length !== 1) return null;
  const [only] = servers;
  return { port: only.port, path: mentions.get(only.port) ?? '/', filled: { from: 'only', title: only.title } };
}
/**
 * An entry of Detected ports. `path`: on a port Claude mentioned, the address Claude gave (its path, with its query),
 * which picking uses in place of the Path box. `note`: picking only puts the port and `path` in the boxes and shows this
 * note, and only Go opens it (a port Claude mentioned that isn't listed, or is listed only because the owner named it).
 */
interface Option { port: number; text: string; detail: string; path?: string; note?: string }

/** Open this session's Browser window, or bring it to the front: Apache's sites on port 80 open there. */
const openBrowserWindow = () => void import('../../win/pages/Workbook').then((m) => m.ensureWindow('browser'));

/**
 * params.session: the session whose window this is (its project's ports come first); params.win: this window's id in the
 * worksheet (views.tsx PreviewWindow); params.port/path: open that page.
 * Without params.port the window puts its own last page in the boxes (else, once the first Detected ports answer names its
 * project, the page pageForBoxes gives: the project's last page, or its only web server; never opened by itself), and
 * reopens its own by itself only when it is its own, it is the last page opened and was opened in this window (KEY's `win`: a
 * browser shows one preview port at a time; isLastPage), and the window's first Detected ports answer lists that port as
 * a web server CodeWorks recognises with the very socket it had when the owner opened it (reopenable; WebPort.socket: the
 * same listener). So a page comes back after a worksheet switch, a layout change or a reload of CodeWorks, while a port
 * another window opened, one another program holds now, an Apache site or a port listed only because the owner named it
 * (what holds those may pass requests on to a program that changed while its socket stayed) waits in the boxes for Go:
 * CodeWorks sends nothing to a program the owner didn't open.
 */
export default function PreviewPanel({ params }: { params?: Record<string, unknown> }) {
  const presenting = usePresenting(); // Projector layout: the Detected ports list names servers of other projects
  const events = useApp((s) => s.events);
  const linkTarget = useApp((s) => s.settings?.linkTarget ?? 'window');
  const session = typeof params?.session === 'string' ? params.session : '';
  const win = typeof params?.win === 'string' ? params.win : '';
  const mine = useMemo(() => loadShown(win), [win]);
  /**
   * The session whose ports these are: this window's, else (the full-page Preview, which has no session of its own) the
   * worksheet the owner was in when the page was opened, for as long as it stays open. Its project is the one the page's
   * pages are kept for and its boxes are filled from, so switching worksheets meanwhile never files a page under, or
   * fills the boxes from, another project.
   */
  const [opener] = useState(() => useWorkbook.getState().active || '');
  const sid = session || opener;
  /** The session itself, for the buttons features add to the toolbar (slot preview.button). */
  const sessionView = useApp((s) => s.sessions.find((x) => x.id === sid));
  /** A page asked for with the window (params.port: a terminal link) opens at once. */
  const asked = Number(params?.port) > 0;
  const askedPath = typeof params?.path === 'string' ? params.path : '/';
  const [portText, setPortText] = useState(String(asked ? params?.port : mine?.port ?? ''));
  const [pathText, setPathText] = useState(asked ? askedPath : mine?.path ?? '/');
  const [active, setActive] = useState<{ port: number; path: string; n: number } | null>(() => {
    const p = Number(params?.port);
    return p && !RESERVED(p) ? { port: p, path: askedPath, n: 0 } : null;
  });
  /**
   * This window's own last page, waiting for the first Detected ports answer, when it is the last page opened and was
   * opened in this window (only one window may reopen: the preview proxy's one cookie per browser would send each
   * window's requests to whichever page answered last; isLastPage). Reopened then only if that answer lists its port as
   * a web server CodeWorks recognises with the same socket (reopenable); else left in the boxes. Forgotten as soon as
   * the owner opens or types something himself.
   */
  const reopen = useRef<Shown | null | undefined>(undefined);
  if (reopen.current === undefined) reopen.current = !asked && mine?.socket && isLastPage(win, mine) ? mine : null; // the first render only
  /** The boxes hold a page that wasn't opened: the empty window says so, and that Go opens it. */
  const [held, setHeld] = useState(() => !asked && !reopen.current && Number(mine?.port) > 0);
  /**
   * The window has no page of its own and the owner hasn't touched its boxes: a Detected ports answer may fill them
   * (pageForBoxes), once. Any answer may, so a project's only server that starts later still lands there.
   */
  const free = useRef(!asked && !mine);
  /**
   * The boxes hold the last page any Preview window showed only because the first Detected ports request failed (no
   * answer said which project this is): a later answer may still put the project's page there, unless the owner went on.
   */
  const provisional = useRef(false);
  /** A Detected ports answer has come (a request that failed is none). */
  const answered = useRef(false);
  /** What filled the boxes of a window with no page of its own (the empty window says so), until the owner goes on. */
  const [filled, setFilled] = useState<Filled | null>(null);
  /** The session's project folder from the latest answer (null: in no project), undefined until one comes. */
  const project = useRef<string | null | undefined>(undefined);
  /** A page opened before the first answer said which project this is: kept as the project's page once it does. */
  const pending = useRef<{ port: number; path: string } | null>(null);
  /** The ports Claude mentioned, with their addresses, for the scans (the 10 s timer keeps its first render's scan). */
  const said = useRef(new Map<number, string>());
  /** What picking a port Claude mentioned did (Option.note), until the owner goes on. */
  const [mention, setMention] = useState('');
  const [found, setFound] = useState<Found>({ ports: [], others: [], listening: [] });
  const [devPort, setDevPort] = useState<number | null>(null);
  const [error, setError] = useState('');
  /** Why the port typed can't be shown, in plain words (refusal); '' when nothing was refused. */
  const [refused, setRefused] = useState('');

  useEffect(() => {
    if (location.protocol === 'https:' || cleanPreviewOrigin()) return;
    api<{ previewPort: number }>('/api/preview/config').then((c) => setDevPort(c.previewPort)).catch(() => undefined);
  }, []);
  /**
   * The first Detected ports answer decides whether this window's own page comes back, and so does a first request that
   * fails (it lists nothing: the page waits), never a later answer. Still the last page opened, in this window (the owner
   * may have opened a page in another window, or a local link from a terminal, since this one came back), and listed as a
   * web server CodeWorks recognises on the very socket it had (the same listener): never an Apache site or a port listed
   * only because he named it, whose socket is what receives the request, not necessarily what answers it.
   */
  const decide = (ports: WebPort[] | null) => {
    const want = reopen.current;
    if (!want) return;
    reopen.current = null; // decided on this answer, never on a later one
    const now = ports?.find((p) => p.port === want.port);
    if (isLastPage(win, want) && reopenable(now) && now.socket === want.socket) setActive((a) => a ?? { port: want.port, path: want.path, n: 0 });
    else setHeld(true);
  };
  // The web servers running here, named by project, this session's project first: read from `ss`, /proc and Apache's
  // config on the server, which sends nothing to any of them.
  const scan = () => {
    return api<Found>(`/api/preview/ports${sid ? `?session=${encodeURIComponent(sid)}` : ''}`)
      .then((r) => {
        answered.current = true;
        const ports = r?.ports ?? [];
        setFound({ ports, others: r?.others ?? [], listening: r?.listening ?? [] });
        decide(ports);
        project.current = r?.projectPath || r?.project || null;
        if (pending.current && project.current) saveProjectPage(project.current, pending.current.port, pending.current.path);
        pending.current = null;
        fill({ ports, project: r?.project, projectPath: r?.projectPath });
      }, () => {
        decide(null);
        // The first request failed (CodeWorks restarting, a blip): nothing says which project this is yet, so a window
        // with no page of its own takes the last page any Preview window showed, as before, only in its boxes. A later
        // answer may still put the project's page there.
        if (!answered.current && free.current && !provisional.current) {
          const page = pageForBoxes({ ports: [], project: null, projectPath: null }, said.current);
          if (page) { provisional.current = true; setPortText(String(page.port)); setPathText(page.path); setFilled(page.filled); setHeld(true); }
        }
      }).catch(() => undefined);
  };
  /** Fill the boxes of a window with no page of its own (pageForBoxes), unless the owner has touched them or opened a page. */
  const fill = (answer: Pick<Found, 'ports' | 'project' | 'projectPath'>) => {
    if (!free.current) return;
    const page = pageForBoxes(answer, said.current);
    if (!page) return;
    free.current = false; provisional.current = false;
    setPortText(String(page.port)); setPathText(page.path); setFilled(page.filled); setHeld(true);
  };
  useEffect(() => {
    void scan();
    const t = setInterval(() => void scan(), 10_000);
    return () => clearInterval(t);
  }, [session]);

  // Ports Claude mentioned in this session's Bash output (another session's are its own window's business), each with
  // the address its newest mention gave.
  const mentioned = useMemo(() => detectMentions(sid ? events.filter((e) => e.session_id === sid) : events), [events, sid]);
  said.current = new Map(mentioned.map((m) => [m.port, m.path]));
  const options = useMemo(() => {
    const said = new Map(mentioned.map((m) => [m.port, m.path]));
    // The listed ports, in the server's order. One Claude mentioned says so, and picking it uses the address Claude gave
    // (its path and query) in place of the Path box: a web server CodeWorks recognises, or an Apache site, opens it at
    // once; a port listed only because the owner named it is treated like a port not listed (below): CodeWorks doesn't know
    // what runs there, and it may be a one-time sign-in page (rclone's quits on a request for "/"), so only Go opens it.
    const out: Option[] = found.ports.filter((p) => !RESERVED(p.port)).map((p) => {
      const path = said.get(p.port);
      if (path === undefined) return { port: p.port, text: p.title, detail: p.detail };
      const address = `http://localhost:${p.port}${path}`;
      const entry = { port: p.port, text: `${p.title} · mentioned by Claude`, detail: `${p.detail} · Claude mentioned ${address}`, path };
      if (p.listedAs === 'recognised' || p.listedAs === 'apache') return entry;
      return { ...entry, note: `Claude mentioned ${address}. Detected ports lists port ${p.port} only because you named it${p.notListed ? ` (${p.notListed})` : ''}, so picking it only puts that address in the boxes: if it is a one-time sign-in page, the first request uses it up. Press Go to open it.` };
    });
    // Ports Claude mentioned that aren't listed: one that listens is named as the server names it (pointing at it says
    // why it isn't listed); one nothing listens on (yet) says so. One that listens but isn't named (Preview never lists
    // it: a database, say, or CodeWorks itself) stays out. Picking one puts the address Claude gave in the boxes: only
    // Go opens it (it may be a one-time sign-in page, which the first request uses up).
    const running = new Set(found.listening);
    const others = new Map(found.others.map((o) => [o.port, o]));
    for (const { port: p, path } of [...mentioned].sort((a, b) => a.port - b.port)) {
      if (RESERVED(p) || out.some((o) => o.port === p)) continue;
      const address = `http://localhost:${p}${path}`;
      const o = others.get(p);
      if (o) {
        const why = o.detail.replace(/^not listed: /, '');
        out.push({
          port: p, text: `${o.title} · mentioned by Claude`, detail: `${o.detail} · Claude mentioned ${address}`, path,
          note: `Claude mentioned ${address}. Detected ports doesn't list port ${p}${why ? ` (${why})` : ''}, so picking it only puts that address in the boxes: if it is a one-time sign-in page, the first request uses it up. Press Go to open it.`,
        });
      } else if (!running.has(p)) {
        out.push({
          port: p, text: `${p} · mentioned by Claude, not running`, detail: `Claude mentioned ${address}; nothing is running on port ${p}`, path,
          note: `Claude mentioned ${address}, where nothing is running yet. Press Go to open it once it is.`,
        });
      }
    }
    return out;
  }, [mentioned, found]);

  /**
   * Keep the page the owner opened (Go, a pick, Reload, Open in new window, a page asked for with the window): as this
   * window's own, with the socket listed on its port right now when it is a web server CodeWorks recognises (none on an
   * Apache site, a port listed only because he named it or one not listed: those are never reopened by itself), and as
   * the last one any window showed, with this window's id (only this window reopens its page by itself from now on; none
   * does when it has no id).
   */
  const remember = (port: number, path: string) => {
    const now = found.ports.find((x) => x.port === port);
    const socket = reopenable(now) ? now.socket : undefined;
    if (win) try { sessionStorage.setItem(winKey(win), JSON.stringify({ port, path, ...(socket ? { socket } : {}) })); } catch { /* storage blocked */ }
    // The project's page too (it fills the boxes of the project's windows that have none), once its project is known.
    if (project.current) saveProjectPage(project.current, port, path);
    else if (project.current === undefined) pending.current = { port, path };
    // A write that fails (storage full) must not leave the record naming an older window and page: it is cleared, as
    // forgetPreviewWindow does, so no window reopens a page by itself until one is recorded again.
    try { localStorage.setItem(KEY, JSON.stringify({ port: String(port), path, ...(win ? { win } : {}) })); } catch { try { localStorage.removeItem(KEY); } catch { /* storage blocked */ } }
  };
  /** The owner takes over: the page waiting to reopen, the boxes' filling, and the notes about the boxes, go. */
  const takeOver = () => { reopen.current = null; free.current = false; provisional.current = false; setHeld(false); setFilled(null); setMention(''); };

  const go = (port = portText, path = pathText) => {
    takeOver();
    const why = refusal(port);
    if (why) { setRefused(why); return; }
    setRefused(''); setError('');
    const n = Number(port);
    const p = path.startsWith('/') ? path : `/${path}`;
    setPathText(p);
    setActive((a) => ({ port: n, path: p, n: (a?.n ?? 0) + 1 }));
    remember(n, p);
  };

  // Opened with a page asked for (params.port), or again with new params: follow them. It opens through the preview and
  // moves its cookie like any page opened here, so it is kept as this window's own and the last one any window showed.
  useEffect(() => {
    const n = Number(params?.port);
    if (!n || RESERVED(n)) return;
    takeOver();
    const p = typeof params?.path === 'string' ? params.path : '/';
    setPortText(String(n)); setPathText(p);
    setActive((a) => (a && a.port === n && a.path === p ? a : { port: n, path: p, n: (a?.n ?? 0) + 1 }));
    remember(n, p);
  }, [params]);

  const url = active ? previewUrl(active.port, active.path, location, devPort) : null;

  /* ---- Before / after (win/parts/beforeAfter.ts): pictures taken by CodeWorks' own browser, at this window's size ---- */
  const frameRef = useRef<HTMLDivElement>(null);
  const cmpKey = `${sid}:${win || 'page'}`;
  const cw = useCompares((s) => s.wins[cmpKey]) ?? NO_COMPARE;
  const patchCmp = (p: Partial<WinCompare> | ((c: WinCompare) => Partial<WinCompare>)) => useCompares.getState().patch(cmpKey, p);
  const [shooting, setShooting] = useState<'' | 'before' | 'after'>('');
  const [note, setNote] = useState('');
  const say = (text: string) => { setNote(text); setTimeout(() => setNote((n) => (n === text ? '' : n)), 8000); };
  const lastEvent = () => useApp.getState().events.at(-1)?.id ?? 0;
  /** Snap before: the page this window shows, opened in CodeWorks' own browser at this window's size. */
  const snapBefore = async () => {
    if (!active || !sid) return;
    const r = frameRef.current?.getBoundingClientRect();
    setShooting('before'); setError(''); setNote('');
    try {
      const got = await api<{ compare: CompareSummary }>('/api/compare/before', { body: { session: sid, win: win || 'page', kind: 'preview', port: active.port, path: active.path, width: Math.round(r?.width || 1280), height: Math.round(r?.height || 800) } });
      patchCmp({ compare: got.compare, open: false, wait: { after: lastEvent(), marks: [], at: Date.now(), any: true, compare: true } });
      say("Before picture taken. Now ask Claude for the change: when Claude's turn ends, this page reloads and the Before / after view shows both.");
    } catch (e) { setError((e as Error).message); } finally { setShooting(''); }
  };
  /** The after picture (the page opened again at the same size), then the view; `afterTurn`: Claude's turn just ended. */
  const takeAfter = async (afterTurn = false) => {
    setShooting('after'); setError('');
    try {
      const got = await api<{ compare: CompareSummary }>('/api/compare/after', { body: { session: sid, win: win || 'page' } });
      patchCmp({ compare: got.compare, open: true });
      if (afterTurn) say('Claude finished: the page was reloaded and photographed again, so you can compare it with how it looked before.');
    } catch (e) { setError(`The after picture couldn't be taken: ${(e as Error).message}`); } finally { setShooting(''); }
  };
  const endCompare = () => {
    void api('/api/compare/clear', { body: { session: sid, win: win || 'page' } }).catch(() => undefined);
    patchCmp({ compare: null, open: false, wait: null });
  };
  /** Not yet: into the message box (here or on another screen), else Claude's input line; Claude's next turn on it compares again. */
  const notYet = async (text: string) => {
    const c = useCompares.getState().wins[cmpKey]?.compare;
    if (!(await insertIntoMessageBox(sid, text))) {
      const tmux = useApp.getState().sessions.find((x) => x.id === sid)?.tmux;
      if (!tmux) throw new Error('this session has no Conversation window or terminal to put it in');
      await api(`/api/sessions/${encodeURIComponent(tmux)}/input`, { body: { text, submit: false } });
    }
    patchCmp({ open: false, wait: c?.after ? { after: lastEvent(), marks: notYetMarks({ before: c.before, after: c.after }), at: Date.now(), compare: true } : null });
    say('Your note and both pictures are in the message box. Press Send there; when Claude has finished, this page reloads and is compared again.');
  };
  // Claude's turn on it ended: reload the page here too, and compare. A failed turn, or half an hour without the prompt, ends the wait.
  const waitState = useApp((a) => (cw.wait && sid ? pickWaitState(a.events, sid, cw.wait) : null));
  useEffect(() => {
    if (waitState === 'reload') {
      patchCmp({ wait: null });
      setActive((a) => a && { ...a, n: a.n + 1 });
      void takeAfter(true);
    } else if (waitState === 'cancel') patchCmp({ wait: null });
    else if (waitState === 'waiting' && cw.wait) {
      const w = cw.wait;
      const t = setTimeout(() => patchCmp((c) => (c.wait === w ? { wait: null } : {})), Math.max(0, w.at + PICK_WAIT_MS - Date.now()));
      return () => clearTimeout(t);
    }
  }, [waitState, cw.wait]);

  return (
    <div className="panel">
      <div className="panel-toolbar">
        <input aria-label="Port" placeholder="port" inputMode="numeric" style={{ width: 80 }} value={portText} onChange={(e) => { takeOver(); setPortText(e.target.value.replace(/\D/g, '')); setRefused(''); }} onKeyDown={(e) => e.key === 'Enter' && go()} data-testid="preview-port" />
        {!presenting && <select aria-label="Detected ports" value="" style={{ maxWidth: 340 }} onFocus={() => void scan()} onChange={(e) => {
          const n = Number(e.target.value);
          if (!n) return;
          const o = options.find((x) => x.port === n);
          // A listed entry opens at once: at the address Claude gave when Claude mentioned it, else at the Path box.
          if (!o?.note) { setPortText(String(n)); go(String(n), o?.path); return; }
          // A port Claude mentioned that isn't listed, or is listed only because the owner named it: the address Claude gave
          // goes in the boxes; only Go opens it.
          takeOver(); setRefused('');
          setPortText(String(n)); setPathText(o.path ?? '/'); setMention(o.note);
        }} data-testid="preview-detected">
          <option value="">{options.length ? 'Detected ports…' : 'No web pages detected'}</option>
          {options.map((o) => <option key={o.port} value={o.port} title={o.detail}>{o.text}</option>)}
        </select>}
        <input aria-label="Path" placeholder="/" className="grow" style={{ minWidth: 80 }} value={pathText} onChange={(e) => { takeOver(); setPathText(e.target.value); }} onKeyDown={(e) => e.key === 'Enter' && go()} data-testid="preview-path" />
        <button className="btn sm primary" onClick={() => go()} data-testid="preview-go">Go</button>
        <button className="btn sm" disabled={!Number(portText)} title="Give this port your own name (shown everywhere ports are listed)" onClick={() => {
          const n = Number(portText);
          const cur = found.ports.find((x) => x.port === n)?.what ?? '';
          const label = window.prompt(`Name for port ${n} (empty = automatic):`, cur);
          if (label !== null) void api(`/api/local/ports/${n}/label`, { method: 'PUT', body: { label } }).then(scan).catch((e) => setError((e as Error).message));
        }} data-testid="preview-name-port">✎ Name</button>
        <button className="btn sm" disabled={!active} onClick={() => {
          if (!active) return;
          takeOver();
          setActive((a) => a && { ...a, n: a.n + 1 });
          remember(active.port, active.path); // The owner's own request to whatever holds the port now
        }} title="Reload the preview" data-testid="preview-reload">⟳ Reload</button>
        {!presenting && <>
        <button className="btn sm" disabled={!active} data-testid="preview-pick" onClick={() => {
          // Pick works in the Browser window (Chromium's own element picker): open this page there with Pick on.
          const sessionId = useWorkbook.getState().active;
          if (!active || !sessionId) return;
          useBrowserRequest.getState().open({ sessionId, url: `http://localhost:${active.port}${active.path}`, pick: true });
          openBrowserWindow();
        }} title="Point at things on this page and say what should change: opens it in the Browser window with Pick on">⌖ Pick</button>
        <button className="btn sm" disabled={!active} data-testid="preview-markup" onClick={() => {
          // Mark up works where Pick does, in the Browser window (it photographs the page losslessly and moves through it page by page).
          const sessionId = useWorkbook.getState().active;
          if (!active || !sessionId) return;
          useBrowserRequest.getState().open({ sessionId, url: `http://localhost:${active.port}${active.path}`, pick: false, markup: true });
          openBrowserWindow();
        }} title="Draw on this page before it goes to Claude (a red pen, a yellow highlighter, numbered notes): opens it in the Browser window with Mark up on">✎ Mark up</button>
        <button className="btn sm" disabled={!active || !sid || !!shooting} data-testid="preview-snap" onClick={() => void snapBefore()}
          title="Take a picture of this page as it is now (CodeWorks' own browser opens it at this window's size). When Claude's next turn ends, it is photographed again and the Before / after view shows the two with the changes outlined">
          {shooting === 'before' ? 'Taking it…' : '◧ Snap before'}
        </button>
        </>}
        <button className="btn sm" disabled={!url} onClick={() => {
          if (!url || !active) return;
          remember(active.port, active.path); // it opens through the preview too: this window's page is the last one opened
          openExternal(url, linkTarget);
        }} title="Open in a separate window" data-testid="preview-open-new">Open in new window ↗</button>
        {sessionView && <Slot name="preview.button" props={{ session: sessionView, url }} />}
      </div>
      {IS_CLEAN && cleanPreviewOrigin() && (
        // The preview has its own address on this server, behind its own door (with Cloudflare, its own Access check, whose
        // sign-in page can't show inside a frame): opening it once in a tab of its own lets the check happen, then the frame works.
        <div className="files-banner" data-testid="preview-own-tab" style={{ padding: '4px 12px', fontSize: 12 }}>
          Preview blank or asking you to sign in? <a href={`${cleanPreviewOrigin()}/`} target="_blank" rel="noopener noreferrer">Open the preview in its own tab once ↗</a>, sign in if it asks (with Cloudflare: Sign in with Google), then reload this window.
        </div>
      )}
      {error && <div className="files-banner warn" style={{ padding: '7px 12px', background: 'var(--needs-bg)', color: 'var(--needs)' }}>{error}</div>}
      {refused && (
        <div className="files-banner warn" role="alert" data-testid="preview-refused" style={{ padding: '7px 12px', background: 'var(--needs-bg)', color: 'var(--needs)' }}>
          <span style={{ flex: 1, minWidth: 220 }}>{refused} The Apache sites on port 80 open in the Browser window.</span>
          {!presenting && <button className="btn sm" onClick={openBrowserWindow} data-testid="preview-refused-browser">Open in Browser window</button>}
        </div>
      )}
      {mention && <div className="files-banner warn" role="status" data-testid="preview-mentioned" style={{ padding: '7px 12px', background: 'var(--needs-bg)', color: 'var(--needs)' }}>{mention}</div>}
      {note && <div className="files-banner" role="status" data-testid="preview-note" style={{ padding: '7px 12px' }}>{note}</div>}
      {cw.compare && !cw.open && (
        <div className="files-banner" data-testid="preview-compare-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', padding: '5px 12px', borderBottom: '1px solid var(--border)' }}>
          <span style={{ flex: 1, minWidth: 200 }}>
            Before picture taken at {clock(cw.compare.before.at)}{cw.compare.after ? `, after picture at ${clock(cw.compare.after.at)}` : ''}.
            {cw.wait ? " The after picture is taken when Claude's turn ends." : ''}
          </span>
          {cw.compare.after && <button className="btn sm" data-testid="preview-compare-show" onClick={() => patchCmp({ open: true })}>Show</button>}
          <button className="btn sm" data-testid="preview-compare-now" disabled={!!shooting} onClick={() => void takeAfter()}>{shooting === 'after' ? 'Taking it…' : 'Compare now'}</button>
          <button className="btn sm ghost" data-testid="preview-compare-discard" onClick={endCompare}>Discard</button>
        </div>
      )}
      {/* The page and, over it, the Before / after view. */}
      <div ref={frameRef} style={{ flex: 1, position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {url && active ? (
        <iframe key={`${active.port}:${active.path}:${active.n}`} src={url} title="Preview" data-testid="preview-frame" style={{ flex: 1, border: 0, background: '#fff', width: '100%' }} allow="clipboard-write"
          // A different origin (7444), sandboxed so the previewed app can't navigate CodeWorks away or read the clipboard.
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads" />
      ) : (
        <div className="empty" style={{ margin: 'auto', maxWidth: 500 }} data-testid="preview-empty">
          <h3>Preview a web app running on {BOX}</h3>
          {held && !active && Number(portText) > 0 && filled?.from === 'only' && (
            <p data-testid="preview-waiting"><b>{filled.title} is the only web server running in this project, so it is in the port box: press Go to open it.</b> CodeWorks doesn't open it by itself: it can't tell an app from a one-time sign-in page, which the first request would use up.</p>
          )}
          {held && !active && Number(portText) > 0 && filled?.from !== 'only' && (
            <p data-testid="preview-waiting"><b>Port {portText}{pathText && pathText !== '/' ? ` (${pathText})` : ''} is in the port box: press Go to open it.</b> {filled?.from === 'project' ? 'It is the last page you opened in a Preview window for this project. ' : ''}A page you opened comes back by itself only in the last Preview window you opened a page in, if you haven't opened a local link from a terminal since (a browser shows one preview port at a time), and only on a web server CodeWorks recognises, while the same program is still running on its port: never on an Apache site or a port listed only because you named it.</p>
          )}
          <p>Preview shows a web app running on {BOX} on a port from 1024 up: a dev server Claude starts (for example <code>npm run dev</code> on port 5173), or {PROFILE.previewExampleApp}. It shows here, live reload included.</p>
          <p><b>Detected ports</b> lists the web servers CodeWorks recognises from their program (Vite, uvicorn, php -S and the like), named by project with this session's project first; Apache's sites; the ports you named with ✎ Name; and the ports Claude mentioned in this session. CodeWorks sends nothing to a program until you open it. Picking a port Claude mentioned opens the address Claude gave if it is a web server CodeWorks recognises or an Apache site; otherwise (a port listed only because you named it, or not listed at all) it only puts that address in the boxes, and Go opens it. A server it doesn't recognise (a <code>node server.js</code>, a test copy of CodeWorks) shows there once you name its port or Claude mentions it, and typing a port always works.</p>
          <p>The Apache sites on port 80 open in the Browser window: it lists them by project when it's empty, and under <b>Project pages</b>.</p>
          {!presenting && <button className="btn sm primary" onClick={openBrowserWindow} data-testid="preview-open-browser">Open in Browser window</button>}
          {active && !url && <p>Loading preview settings…</p>}
        </div>
      )}
      {cw.open && cw.compare?.after && (
        <BeforeAfter sessionId={sid} win={win || 'page'} compare={{ ...cw.compare, after: cw.compare.after }} busy={shooting === 'after'}
          onLooksRight={endCompare} onNotYet={notYet} onRetake={() => void takeAfter()} onClose={() => patchCmp({ open: false })} />
      )}
      </div>
    </div>
  );
}
