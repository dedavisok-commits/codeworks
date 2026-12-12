import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarBody,
  Radio, RadioGroup, Spinner, Switch, Text, Tooltip, makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import { ArrowClockwise16Regular, Search16Regular } from '@fluentui/react-icons';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement, ExcalidrawFrameLikeElement, NonDeletedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import { api, ApiError } from '../../lib/api';
import { useApp } from '../../store/app';
import { insertIntoMessageBox } from '../../win/parts/messageBox';
import { visibleGroups, type PageLink, type SiteGroup } from '../../win/parts/siteGroups';
import { exportDimensions, selectedIdsOf, withIndices } from './inbox';
import { guardKeys, loadExcalidraw, useSceneSelector } from './StylePanel';
import {
  buildImport, buildPageChangesPrompt, collectFrameElements, diffFrame, findPageFrame, hostPath, importOrigin, isPageScreenshot,
  newCaptureId, type ImportCounts, type PageCapture,
} from './pageImport';
import { BOX, BOX_CAP } from '../../lib/box';
import { PROFILE } from '../../profile';

/**
 * "Import page" for the Design board: CodeWorks' own Chrome (the Browser window's, with its logins) opens a page at a
 * chosen screen size and the board draws it as editable shapes in a frame, with a faint screenshot underneath.
 * The owner moves, resizes, rewrites and deletes things there; "Send changes to Claude" compares the frame with the page
 * as imported and puts a precise change list, the source file and a picture of the edited frame in the message box.
 * The page is only read: the server loads it with a GET and never clicks or submits anything.
 */
export interface ImportPageProps {
  /** The live editor (null while it loads); read on every action. */
  getApi: () => ExcalidrawImperativeAPI | null;
  /** Absolute project folder and board name (docs/design/<name>.excalidraw). */
  project: string;
  name: string;
  theme: 'dark' | 'light';
  /** tmux name of the Claude session; "Send changes to Claude" is disabled without it. */
  tmux?: string;
  /** Session id: lists the project's pages, and the change list goes into that session's Conversation message box. */
  sessionId?: string;
  notify(msg: string, kind?: 'info' | 'error' | 'success'): void;
  /** Save pending board edits first (BoardEditor's EditorHandle.flush); false = a "changed on disk" conflict blocks it. */
  flush?: () => Promise<boolean>;
}

type El = ExcalidrawElement;
/** What /api/local/pages answers: the session's project's own pages (project null for a folder session, its lists empty). */
interface PagesData { project: string | null; servers: PageLink[]; sites: PageLink[]; pages: PageLink[]; remote: PageLink[] }

export const VIEWPORTS = [
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  { id: 'laptop', label: 'Laptop', width: 1280, height: 800 },
  { id: 'tablet', label: 'Tablet', width: 1024, height: 1366 },
  { id: 'phone', label: 'Phone', width: 412, height: 915 },
] as const;
type ViewportId = (typeof VIEWPORTS)[number]['id'];

const NO_SESSION = 'Start or open a Claude session in this project to use this.';
const PREFS_KEY = 'cw-board-import';
/** Screenshots up to this many base64 characters (~1.1 MB) go into the board as they are; bigger ones become JPEG. */
const SHOT_KEEP = 1_500_000;
const SHOT_TARGET = 2_500_000;

const useStyles = makeStyles({
  root: { display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' },
  surface: { width: '760px', maxWidth: 'calc(100vw / var(--cw-scale, 1) - 32px)' },
  content: { display: 'grid', gap: '12px' },
  pages: {
    display: 'grid', gap: '4px', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusMedium,
    padding: '6px', background: tokens.colorNeutralBackground2,
  },
  pagesTop: { display: 'flex', alignItems: 'center', gap: '6px', '& > .fui-Input': { flex: 1, minWidth: 0 } },
  pageList: { maxHeight: '260px', overflowY: 'auto', display: 'grid', alignContent: 'start' },
  groupHead: {
    padding: '6px 6px 2px', fontSize: tokens.fontSizeBase100, fontWeight: tokens.fontWeightSemibold, textTransform: 'uppercase',
    letterSpacing: '.04em', color: tokens.colorBrandForeground1,
  },
  restHead: {
    margin: '8px 0 0', padding: '8px 6px 2px', fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2, borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  pageRow: {
    display: 'grid', gridTemplateColumns: 'minmax(160px, 1fr) minmax(200px, 1.4fr)', gap: '10px', padding: '4px 6px', border: 'none', width: '100%',
    borderRadius: tokens.borderRadiusMedium, background: 'transparent', color: tokens.colorNeutralForeground1, font: 'inherit', textAlign: 'left',
    cursor: 'pointer', ':hover': { background: tokens.colorNeutralBackground1Hover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  pageRowOn: { background: tokens.colorBrandBackground2, ':hover': { background: tokens.colorBrandBackground2Hover } },
  pageTitle: { fontWeight: tokens.fontWeightSemibold, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  pageUrl: { color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  switches: { display: 'flex', flexWrap: 'wrap', columnGap: '16px', rowGap: '4px' },
  hint: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
  busy: { display: 'flex', alignItems: 'center', gap: '8px', color: tokens.colorNeutralForeground2 },
});

/* ------------------------------------------------------------------ helpers */

/** What was typed → an http(s) URL (bare hosts get a scheme, like the Browser window's address bar), or null. */
export function pageUrlOf(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^(localhost|[\w.-]+):\d+/i.test(s)) {
    try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; } catch { return null; }
  }
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(s)) return `http://${s}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(s)) return `https://${s}`;
  if (/^[\w-]+(:\d+)?(\/\S*)?$/.test(s)) return `http://${s}`; // a LAN host name such as myhost/myapp/
  return null;
}

interface Prefs { urls: Record<string, string>; viewport: ViewportId; fullPage: boolean; screenshot: boolean; world: boolean }
function readPrefs(): Prefs {
  const d: Prefs = { urls: {}, viewport: 'desktop', fullPage: false, screenshot: true, world: false };
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
    return {
      urls: p.urls && typeof p.urls === 'object' ? p.urls : {}, viewport: VIEWPORTS.some((v) => v.id === p.viewport) ? p.viewport! : d.viewport,
      fullPage: p.fullPage === true, screenshot: p.screenshot !== false, world: p.world === true,
    };
  } catch { return d; }
}
function writePrefs(p: Prefs) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* blocked */ } }

/** Text widths in Liberation Sans (Arial's metrics, which Arial itself stands in for until the font is loaded). */
function canvasMeasure(): ((text: string, size: number) => number) | undefined {
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return undefined;
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return undefined;
    return (text, size) => { ctx.font = `${size}px "Liberation Sans", Arial, Helvetica, sans-serif`; return ctx.measureText(text).width; };
  } catch { return undefined; }
}

/** Load the page font before Excalidraw measures the texts with it (Excalidraw registered it when the board opened). */
async function ensurePageFont(): Promise<void> {
  try {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (!fonts?.load) return;
    await Promise.race([fonts.load('16px "Liberation Sans"', 'Ag'), new Promise((r) => setTimeout(r, 2500))]);
  } catch { /* measured with a stand-in font */ }
}

/** The screenshot for the board file (every autosave sends the whole board): small PNGs as they are, big ones as JPEG. */
async function screenshotForBoard(b64: string): Promise<string> {
  const png = `data:image/png;base64,${b64}`;
  if (b64.length <= SHOT_KEEP) return png;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('the screenshot could not be decoded'));
      i.src = png;
    });
    let scale = Math.min(1, 1600 / Math.max(1, img.naturalWidth));
    for (let i = 0; i < 4; i++) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = c.getContext('2d');
      if (!ctx) return png;
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const jpg = c.toDataURL('image/jpeg', 0.82);
      if (jpg.length <= SHOT_TARGET || i === 3) return jpg.length < png.length ? jpg : png;
      scale *= Math.sqrt(SHOT_TARGET / jpg.length) * 0.95;
    }
  } catch { /* keep the PNG */ }
  return png;
}

/** The capture's errors in the owner's words (400 bad input, 403 blocked, 502 did not load, 504 timeout). */
function captureError(e: unknown, world: boolean): string {
  const msg = (e as Error)?.message || String(e);
  if (!(e instanceof ApiError)) return msg;
  if (e.status === 400) return `That was not accepted: ${msg}`;
  if (e.status === 403) return world || /open to the world/i.test(msg) ? `Blocked: ${msg}` : `Blocked: ${msg} Pages outside our sites need "Open to the world" on.`;
  if (e.status === 502) return `The page did not load: ${msg}`;
  if (e.status === 504) return `The page took longer than 30 s to load: ${msg}`;
  if (e.status === 404) return `Not found: ${msg}`;
  return msg;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');

/** "42 parts: 6 buttons, 9 fields, 20 texts, 4 links, 2 images" */
export function describeCounts(c: ImportCounts): string {
  const parts = [plural(c.buttons, 'button'), plural(c.fields, 'field'), plural(c.texts, 'text'), plural(c.links, 'link'), plural(c.images, 'image'), plural(c.boxes, 'box')]
    .filter((p) => !p.startsWith('0 ')).map((p) => p.replace(/^(\d+) boxs$/, '$1 boxes'));
  return `${plural(c.total, 'part')}${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

/* ------------------------------------------------------------------ the project's pages */

/**
 * What to pick from: the session's project's own pages (our servers for it, its page files, the Apache sites serving it,
 * its dev servers; GET /api/local/pages), then everything else this server serves, grouped by project as the Browser
 * window lists it (GET /api/local/sites: Apache's sites, the web servers CodeWorks recognises and the ports the owner named,
 * never CodeWorks itself; the session's own group keeps only what isn't listed above it). Both are read afresh when the
 * dialog opens and on "Look again". The filter works across everything (a project's name matches its whole group).
 */
function PagesPicker({ sessionId, current, onPick }: { sessionId?: string; current: string; onPick(url: string): void }) {
  const s = useStyles();
  const [data, setData] = useState<PagesData | null>(null);
  const [groups, setGroups] = useState<SiteGroup[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const ticket = useRef(0);
  const load = useCallback(() => {
    if (!sessionId) return;
    const t = ++ticket.current; // an answer to an earlier look is dropped
    setErr(''); setData(null); setGroups(null);
    const sid = encodeURIComponent(sessionId);
    const failed = (e: unknown) => { if (t === ticket.current) setErr((e as Error).message); };
    api<PagesData>(`/api/local/pages?session=${sid}`).then((r) => { if (t === ticket.current) setData(r); }).catch(failed);
    api<{ groups?: SiteGroup[] }>(`/api/local/sites?session=${sid}`).then((r) => { if (t === ticket.current) setGroups(r.groups ?? []); }).catch(failed);
  }, [sessionId]);
  useEffect(() => { load(); }, [load]);

  if (!sessionId) return <Text size={200} className={s.hint}>Open a Claude session in this project to pick from its pages here, or type an address above.</Text>;
  const needle = q.trim().toLowerCase();
  const match = (l: PageLink) => !needle || `${l.title} ${l.url}`.toLowerCase().includes(needle);
  const own: Array<[string, PageLink[]]> = data ? [
    ['Our servers for this project', data.remote ?? []],
    ['Pages in this project', data.pages ?? []],
    ['Apache sites serving this project', data.sites ?? []],
    ['Dev servers running from this project', data.servers ?? []],
  ] : [];
  const shown = own.map(([t, l]) => [t, l.filter(match)] as const).filter(([, l]) => l.length);
  const rest = visibleGroups(groups ?? [], needle, new Set(own.flatMap(([, l]) => l.map((x) => x.url))));
  const row = (l: PageLink, key: string) => (
    <button key={key} type="button" role="option" aria-selected={l.url === current} title={l.detail}
      className={mergeClasses(s.pageRow, l.url === current && s.pageRowOn)} onClick={() => onPick(l.url)}>
      <span className={s.pageTitle}>{l.title}</span><span className={s.pageUrl}>{l.url}</span>
    </button>
  );
  return (
    <div className={s.pages} data-testid="import-page-list">
      <div className={s.pagesTop}>
        <Text weight="semibold" size={200}>Project pages</Text>
        <Input size="small" contentBefore={<Search16Regular />} placeholder="Filter…" value={q} onChange={(_, d) => setQ(d.value)} aria-label="Filter project pages" />
        <Tooltip content="Look again" relationship="label" withArrow>
          <Button size="small" appearance="subtle" icon={<ArrowClockwise16Regular />} onClick={load} />
        </Tooltip>
      </div>
      <div className={s.pageList} role="listbox" aria-label="Project pages">
        {err && <Text size={200} className={s.error} role="alert">Could not list the pages: {err}</Text>}
        {(!data || !groups) && !err && <Spinner size="tiny" label={`Looking at what ${BOX} serves…`} />}
        {shown.map(([title, list]) => (
          <div key={title} role="group" aria-label={title}>
            <div className={s.groupHead}>{title} ({list.length})</div>
            {list.map((l, i) => row(l, `${title}-${i}`))}
          </div>
        ))}
        {rest.length > 0 && <div role="presentation" className={s.restHead}>{data?.project ? `Everything else on ${BOX}, by project` : `What ${BOX} serves, by project`}</div>}
        {rest.map(({ g, rows }) => (
          <div key={g.key} role="group" aria-label={g.title} data-testid="import-site-group" data-group={g.kind} data-project={g.project?.name ?? ''}>
            <div className={s.groupHead} title={g.project?.path}>{g.title}{g.own ? ' (this project)' : ''} ({rows.length})</div>
            {rows.map((l, i) => row(l, `${g.key}#${i}`))}
          </div>
        ))}
        {data && groups && !shown.length && !rest.length && <Text size={200} className={s.hint}>{needle ? `Nothing matches "${q.trim()}".` : `${BOX_CAP} serves no pages right now.`}</Text>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the dialog */

function ImportDialog({ getApi, project, sessionId, notify, onClose }: Pick<ImportPageProps, 'getApi' | 'project' | 'sessionId' | 'notify'> & { onClose(): void }) {
  const s = useStyles();
  const [prefs, setPrefs] = useState(readPrefs);
  const [typed, setTyped] = useState(() => prefs.urls[project] ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [secs, setSecs] = useState(0);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []); // closing the dialog drops a capture still on its way
  useEffect(() => {
    if (!busy) return;
    setSecs(0);
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const url = pageUrlOf(typed);
  const vp = VIEWPORTS.find((v) => v.id === prefs.viewport) ?? VIEWPORTS[0];
  const set = (p: Partial<Prefs>) => setPrefs((cur) => { const next = { ...cur, ...p }; writePrefs(next); return next; });

  const run = async () => {
    if (!url || busy) return;
    const a = getApi();
    if (!a) { setErr('The board is still loading; try again in a moment.'); return; }
    const token = ++request.current;
    setBusy(true); setErr('');
    try {
      const capture = await api<PageCapture>('/api/boards/capture', {
        body: { project, url, viewport: { width: vp.width, height: vp.height }, fullPage: prefs.fullPage, reach: prefs.world ? 'world' : 'ours', screenshot: prefs.screenshot },
      });
      if (token !== request.current) return;
      if (!capture || typeof capture !== 'object' || !Array.isArray(capture.nodes)) throw new Error('The server sent no page layout.');
      if (getApi() !== a) throw new Error('The board changed while the page was loading, so nothing was added. Import it again.');
      const placed = await placeCapture(a, capture, { screenshot: prefs.screenshot, width: vp.width, isCurrent: () => token === request.current && getApi() === a });
      if (!placed) return;
      writePrefs({ ...prefs, urls: { ...prefs.urls, [project]: typed.trim() } });
      notify(placed.message, capture.truncated ? 'info' : 'success');
      onClose();
    } catch (e) {
      if (token === request.current) setErr(captureError(e, prefs.world));
    } finally {
      if (token === request.current) setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface className={s.surface} aria-label="Import a page" onKeyDown={guardKeys}>
        <DialogBody>
          <DialogTitle>Import a page onto the board</DialogTitle>
          <DialogContent className={s.content}>
            <Field label="Page address" validationState={typed.trim() && !url ? 'error' : 'none'}
              validationMessage={typed.trim() && !url ? PROFILE.importAddressHint : undefined}>
              <Input autoFocus value={typed} disabled={busy} placeholder="http://localhost/… or https://…" aria-label="Page address"
                onChange={(_, d) => setTyped(d.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void run(); } }} />
            </Field>
            <PagesPicker sessionId={sessionId} current={url ?? ''} onPick={(u) => { setTyped(u); setErr(''); }} />
            <Field label="Screen size">
              <RadioGroup layout="horizontal" value={vp.id} disabled={busy} onChange={(_, d) => set({ viewport: d.value as ViewportId })} aria-label="Screen size">
                {VIEWPORTS.map((v) => <Radio key={v.id} value={v.id} label={`${v.label} ${v.width}×${v.height}`} />)}
              </RadioGroup>
            </Field>
            <div className={s.switches}>
              <Switch label="Whole page (not just the first screen)" checked={prefs.fullPage} disabled={busy} onChange={(_, d) => set({ fullPage: d.checked })} />
              <Switch label="Faint screenshot underneath" checked={prefs.screenshot} disabled={busy} onChange={(_, d) => set({ screenshot: d.checked })} />
              <Switch label="Open to the world (any site, not just ours)" checked={prefs.world} disabled={busy} onChange={(_, d) => set({ world: d.checked })} />
            </div>
            <Text size={200} className={s.hint}>
              The page opens in CodeWorks' own browser, the one the Browser window uses, and is only read: nothing is clicked or
              submitted. Pages that need a login use the Browser window's login: log in there once.
            </Text>
            {err && <MessageBar intent="error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
            {busy && <div className={s.busy} role="status"><Spinner size="tiny" />Loading {url ? hostPath(url) : 'the page'} at {vp.width}px… {secs ? `${secs} s` : ''}</div>}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{busy ? 'Stop waiting' : 'Cancel'}</Button>
            <Button appearance="primary" disabled={!url || busy} onClick={() => void run()} data-testid="import-page-go">Import</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ the toolbar group */

/**
 * Draw a capture onto the board: one frame to the right of what is there, selected and scrolled to, as one undo step.
 * Used by the Import dialog and by a capture sent from a Browser window ("To Design board"). Resolves null when the
 * board changed meanwhile (isCurrent turned false) and nothing was added.
 */
export async function placeCapture(a: NonNullable<ReturnType<ImportPageProps['getApi']>>, capture: PageCapture, o: { screenshot: boolean; isCurrent: () => boolean; width?: number }): Promise<{ message: string } | null> {
  if (!capture.nodes.length && !capture.screenshot) throw new Error('The page showed nothing to draw (no elements, no screenshot).');
  await ensurePageFont();
  const shot = o.screenshot && capture.screenshot ? await screenshotForBoard(capture.screenshot) : undefined;
  const X = await loadExcalidraw();
  if (!o.isCurrent()) return null;
  const scene = a.getSceneElementsIncludingDeleted();
  const built = buildImport(capture, {
    origin: importOrigin(scene), includeScreenshot: !!shot, screenshotDataURL: shot, captureId: newCaptureId(), measure: canvasMeasure(),
  }, (sk: ExcalidrawElementSkeleton[]) => X.convertToExcalidrawElements(sk, { regenerateIds: false }) as unknown as El[]);
  const additions = withIndices(scene, built.elements);
  // The elements first, then the file: Excalidraw loads files only for images already in the scene. One undo step.
  a.updateScene({
    elements: [...scene, ...additions],
    appState: { selectedElementIds: { [built.frameId]: true as const }, selectedGroupIds: {} },
    captureUpdate: X.CaptureUpdateAction.IMMEDIATELY,
  });
  if (built.files.length) a.addFiles(built.files);
  const frame = additions.find((e) => e.id === built.frameId);
  try { a.scrollToContent(frame ?? additions, { fitToContent: true, animate: true, duration: 400 }); } catch { /* cosmetic */ }
  const where = hostPath(capture.finalUrl || capture.url);
  let message = `Imported ${where} at ${o.width ?? capture.viewport.width}px: ${describeCounts(built.counts)}${built.meta.screenshot ? ', with the screenshot underneath' : ''}. Change it on the board, then "Send changes to Claude".`;
  if (capture.truncated) message += ' The page has more elements than an import takes, so small details are only in the screenshot.';
  if (o.screenshot && !capture.screenshot) message += ' The screenshot was too big to bring along.';
  return { message };
}

export default function ImportPage({ getApi, project, name, tmux, sessionId, notify, flush }: ImportPageProps) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  // The imported page the selection belongs to: "<frame id>\n<frame name>", '' for none.
  const target = useSceneSelector(getApi, (a) => {
    const f = findPageFrame(a.getSceneElementsIncludingDeleted(), selectedIdsOf(a.getAppState()));
    return f ? `${f.frame.id}\n${(f.frame as { name?: string | null }).name || f.meta.frameName}` : '';
  }, (x, y) => x === y, 200) ?? '';
  const targetName = target.split('\n')[1] ?? '';

  const send = async () => {
    if (sending) return;
    const say = (m: string, k?: 'info' | 'error' | 'success') => notifyRef.current(m, k);
    setSending(true);
    try {
      if (!tmux) throw new Error(NO_SESSION);
      const a = getApi();
      if (!a) throw new Error('The board is still loading.');
      const found = findPageFrame(a.getSceneElementsIncludingDeleted(), selectedIdsOf(a.getAppState()));
      if (!found) throw new Error('Select an imported page (its frame or anything in it) first.');
      if (flush && (await flush()) === false) throw new Error('Resolve the "Changed on disk" conflict first, so Claude sees the same board as you.');
      const scene = a.getSceneElementsIncludingDeleted();
      const frame = scene.find((e) => e.id === found.frame.id && !e.isDeleted);
      if (!frame) throw new Error('That imported page is not on the board any more.');
      const frameName = (frame as { name?: string | null }).name || found.meta.frameName;
      const changes = diffFrame(collectFrameElements(scene, frame, found.meta), found.meta);
      if (!changes.length) {
        say(`Nothing changed in "${frameName}" since it was imported. Move, resize, rewrite, delete or add things in it (or put a note on it), then send.`, 'info');
        return;
      }
      const X = await loadExcalidraw();
      // The edited frame as a light PNG, without the screenshot of the old layout underneath.
      const blob = await X.exportToBlob({
        elements: a.getSceneElements().filter((e) => !isPageScreenshot(e)) as NonDeletedExcalidrawElement[], files: a.getFiles(),
        exportingFrame: frame as ExcalidrawFrameLikeElement, mimeType: 'image/png',
        appState: { exportBackground: true, exportWithDarkMode: false, viewBackgroundColor: '#ffffff' },
        getDimensions: (w: number, h: number) => exportDimensions(w, h),
      });
      const fd = new FormData();
      fd.append('file', blob, `page-changes-${stamp()}.png`);
      const r = await api<{ files: Array<{ path: string }> }>(`/api/sessions/${encodeURIComponent(tmux)}/drop`, { body: fd });
      const imagePath = r.files?.[0]?.path;
      if (!imagePath) throw new Error('The upload did not return a file.');
      const text = buildPageChangesPrompt({ frameMeta: found.meta, changes, imagePath, board: { project, name }, frameName });
      const what = `${plural(changes.length, 'change')} to "${frameName}" and a picture of it`;
      if (sessionId && (await insertIntoMessageBox(sessionId, text))) {
        say(`${what} are in your message box. Add anything, then press Send.`, 'success');
      } else {
        // Typing into the terminal while Claude asks a question would answer it.
        if (useApp.getState().sessions.find((x) => x.tmux === tmux)?.status === 'needs_input') throw new Error('Claude is waiting for your answer in the session. Answer it first, then try again.');
        await api(`/api/sessions/${encodeURIComponent(tmux)}/input`, { body: { text, submit: false } });
        say(`${what} are in Claude's input line (Terminal). Add anything, then press Enter.`, 'success');
      }
    } catch (e) {
      say(`Could not send the changes: ${(e as Error)?.message || String(e)}`, 'error');
    } finally { setSending(false); }
  };

  const sendTip = !tmux ? NO_SESSION
    : !target ? 'Select an imported page (its frame or anything in it), then send what you changed.'
      : `Compare "${targetName}" with the page as imported and put the change list and a picture in your message box.`;
  return (
    <span className={s.root} role="group" aria-label="Import a page" data-testid="board-import-page" onKeyDown={guardKeys}>
      <Tooltip relationship="description" withArrow content={PROFILE.importTooltip}>
        <Button size="small" onClick={() => setOpen(true)} disabled={!project}>🌐 Import page</Button>
      </Tooltip>
      <Tooltip relationship="description" withArrow content={sendTip}>
        <Button size="small" onClick={() => void send()} disabledFocusable={!tmux || !target || sending} icon={sending ? <Spinner size="extra-tiny" /> : undefined}>
          {sending ? 'Sending…' : '📤 Send changes to Claude'}
        </Button>
      </Tooltip>
      {open && <ImportDialog getApi={getApi} project={project} sessionId={sessionId} notify={notify} onClose={() => setOpen(false)} />}
    </span>
  );
}
