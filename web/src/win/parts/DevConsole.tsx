import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Badge, Button, Spinner, Tab, TabList, Text, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { ChevronDown16Regular, ChevronRight16Regular, Checkmark16Regular } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { VIEWS } from '../workbook';
import { fmtTime } from './askClaude';
import { labelOf } from './waitingOnYou';
import { useClock } from './statusLine';
import { CONSOLE_POLL_MS, STATUS_WORD, changesOf, stepsOf, useProjectJobs, wheelAct, type ConsoleJob, type ConsoleStatus } from './consoleJobs';
import WheelView from './WheelView';
import { PROFILE } from '../../profile';
import { loadPictureMode, pictureSize, savePictureMode, type PictureMode, type Size } from './livePicture';
import { SlotBoundary, useSlotEntries } from '../../features/Slot';

/**
 * The Dev Console window: what the console helper does for this project, in two parts, side by side. Left: a live
 * picture of the browser tab of the job that is working now (watch only: it sends nothing, no size, no clicks and no
 * keys, so nothing here can get in the AI's way; the page keeps its own fixed size; the picture fits its box whole, or shows
 * at Zoom 100% in a box that scrolls only the copy here). Right: the History of this project's jobs, newest first;
 * open one to see every change it made (turned on, created, changed: on which site and console project, and where each key
 * went) and, folded under them, every step it took. Declined jobs and jobs that stopped partway are listed too.
 *
 * Take the wheel (a human check such as "Verify you are human" refuses a Chrome that is under remote control): the button
 * above the picture closes the helper's Chrome and opens a plain one on the same profile, which the user drives here through
 * noVNC (WheelView.tsx); Hand it back gives the browser to the helper again, on the page the user ended on.
 */

const useStyles = makeStyles({
  root: { height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 },
  // One column that never grows past the pane: with no column set, the grid's one column took the header's widest unbreakable text (a long sign-in
  // address) as its least width, so on such a page the picture's box got wider than the pane and the picture, centred in
  // it, was cut off on the right.
  live: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', gridTemplateColumns: 'minmax(0, 1fr)', height: '100%', minHeight: 0, minWidth: 0 },
  // The bar between the picture and the History: drag it to size the browser. Same look as the worksheet's own handles.
  split: { width: '6px', display: 'flex', justifyContent: 'center', cursor: 'col-resize', borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, ':hover > div': { background: '#2563eb' } },
  grip: { width: '4px', height: '100%', background: 'transparent', borderRadius: '3px', transition: 'background .15s' },
  liveHead: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', flexWrap: 'wrap', minHeight: '24px', minWidth: 0, borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  heading: { minWidth: 0, overflowWrap: 'anywhere' },
  address: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: '1 1 160px' },
  wheelNote: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2, minWidth: 0, flex: '1 1 240px' },
  push: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '8px', flexShrink: 0 },
  screen: { position: 'relative', minHeight: 0, minWidth: 0, overflow: 'hidden', background: tokens.colorNeutralBackground3 },
  // The picture's box: a flex box whose picture has margin: auto, so it is centred both ways when it is smaller than the
  // box and, at Zoom 100%, scrolls from its own top-left corner when it is bigger (centring with justify-content would cut
  // off its left and top instead).
  pictureBox: { position: 'absolute', inset: 0, display: 'flex', overflow: 'hidden' },
  pictureScroll: { overflow: 'auto', overscrollBehavior: 'contain', userSelect: 'none' },
  canPan: { cursor: 'grab' },
  dragging: { cursor: 'grabbing', userSelect: 'none' },
  canvas: { display: 'block', flex: 'none', margin: 'auto', pointerEvents: 'none' },
  none: { position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', gap: '6px', textAlign: 'center', padding: '16px' },
  history: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', height: '100%', minHeight: 0 },
  historyHead: { display: 'flex', alignItems: 'baseline', gap: '8px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  list: { overflowY: 'auto', padding: '8px 10px 12px', display: 'flex', flexDirection: 'column', gap: '4px', minHeight: 0, '& > *': { flexShrink: 0 } },
  item: { borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  toggle: {
    width: '100%', display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '6px 8px', margin: 0, border: 'none', borderRadius: '6px', background: 'transparent', color: 'inherit',
    textAlign: 'left', fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, lineHeight: tokens.lineHeightBase300, cursor: 'pointer',
    ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  chev: { flexShrink: 0, display: 'inline-flex', paddingTop: '2px', color: tokens.colorNeutralForeground3 },
  head: { display: 'grid', gap: '1px', minWidth: 0, flex: '1 1 auto' },
  titleLine: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
  title: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  note: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  detail: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px', margin: '0 8px 8px 30px', padding: '8px 10px', borderRadius: '6px',
    background: tokens.colorNeutralBackground2, borderLeft: `3px solid ${VIEWS.devconsole.color}`, minWidth: 0,
  },
  lines: { margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: '4px' },
  line: { display: 'flex', gap: '6px', alignItems: 'flex-start', overflowWrap: 'anywhere' },
  time: { flexShrink: 0, color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, minWidth: '64px' },
  label: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2 },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

/** How often the live picture asks again for a console tab that is gone. */
const TAB_GONE_RETRY_MS = 5000;

const BADGE: Record<ConsoleStatus, 'warning' | 'informative' | 'success' | 'subtle' | 'danger'> = {
  waiting: 'warning', approved: 'informative', done: 'success', declined: 'subtle', stopped: 'danger',
};

/**
 * The live picture of one console tab: connects to /ws/browser as any Browser window does and draws the frames, but sends
 * nothing: the console tab keeps a fixed 1440x900 page. **Fit** (the default) shows the whole picture centred, scaled to its
 * box with its shape kept, whatever size a frame has (a pop-up's first frame can come before its page size is set);
 * **Zoom 100%** shows it at the page's own size in a box that scrolls both ways (wheel, scroll bars, a drag with the mouse,
 * a finger on the tablet). Only the copy here scrolls: nothing reaches the real page. Each viewer's
 * choice is kept in this browser. Reconnects by itself when the connection drops. A tab that is gone (Chromium closed or
 * crashed, or CodeWorks restarted and the session has not looked yet) is tried again every few seconds while the job runs,
 * as the session's next look opens it again; the picture stops when the job ends (the window then drops it). Only a refusal
 * to open the tab at all stops it.
 */
function LivePicture({ sessionId, winId, actions, note: extra }: { sessionId: string; winId: string; actions?: React.ReactNode; note?: React.ReactNode }) {
  const s = useStyles();
  const canvas = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [page, setPage] = useState({ url: '', title: '' });
  const [note, setNote] = useState('');
  const [mode, setModeState] = useState<PictureMode>(loadPictureMode);
  const [frame, setFrame] = useState<Size>({ w: 0, h: 0 });
  const [box, setBox] = useState<Size & { zoom: number }>({ w: 0, h: 0, zoom: 1 });
  const setMode = (m: PictureMode) => { setModeState(m); savePictureMode(m); };
  // The box's size in its own CSS pixels, and its CSS zoom (the window's text size), whenever either changes.
  const measure = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    const zoom = (el as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1;
    const next = { w: el.clientWidth, h: el.clientHeight, zoom };
    setBox((b) => (b.w === next.w && b.h === next.h && b.zoom === next.zoom ? b : next));
  }, []);
  useLayoutEffect(() => {
    measure();
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    // A new text size for the window can leave the box's own size as it was: look again whenever the page is resized too.
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [measure]);
  useEffect(() => { measure(); }, [frame, measure]);
  useEffect(() => {
    const cv = canvas.current!;
    const ctx2d = cv.getContext('2d')!;
    let closed = false;
    let decoding = false;
    let pending: ArrayBuffer | null = null;
    let ws: WebSocket | null = null;
    const draw = async (buf: ArrayBuffer) => {
      if (decoding) { pending = buf; return; } // keep only the newest frame
      decoding = true;
      try {
        const bmp = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
        if (cv.width !== bmp.width || cv.height !== bmp.height) { cv.width = bmp.width; cv.height = bmp.height; }
        try {
          ctx2d.drawImage(bmp, 0, 0);
          if (!closed) { const w = bmp.width, h = bmp.height; setFrame((f) => (f.w === w && f.h === h ? f : { w, h })); }
        } finally { bmp.close(); }
      } catch { /* bad frame */ } finally { decoding = false; }
      if (pending) { const p = pending; pending = null; void draw(p); }
    };
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${location.host}/ws/browser?session=${encodeURIComponent(sessionId)}&win=${encodeURIComponent(winId)}`);
      ws.binaryType = 'arraybuffer';
      setState('connecting');
      ws.onopen = () => { setState('open'); setNote(''); };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') { void draw(ev.data as ArrayBuffer); return; }
        try {
          const m = JSON.parse(ev.data) as { t: string; url?: string; title?: string };
          if (m.t === 'nav') setPage({ url: m.url === 'about:blank' ? '' : m.url ?? '', title: m.title ?? '' });
        } catch { /* ignore */ }
      };
      ws.onclose = (ev) => {
        if (closed) return;
        setState('closed');
        if (ev.code === 4500) { setNote(ev.reason || 'The browser tab could not be opened.'); return; }
        const gone = ev.code === 4410 || ev.code === 4404;
        if (gone) setNote(ev.code === 4404 ? 'Waiting for the job to open its browser tab…' : ev.reason || 'The browser tab closed.');
        setTimeout(() => { if (!closed) connect(); }, gone ? TAB_GONE_RETRY_MS : 1500);
      };
    };
    connect();
    return () => { closed = true; ws?.close(); };
  }, [sessionId, winId]);
  // Zoom 100%: a drag with the mouse moves the view (a finger scrolls the box by itself). Only this box's scroll changes.
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== 'full' || e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = e.currentTarget;
    // A press on the box's own scroll bars is the browser's to handle: only a press on the picture area starts a drag.
    const r = el.getBoundingClientRect(), z = box.zoom > 0 ? box.zoom : 1;
    if ((e.clientX - r.left) / z >= el.clientLeft + el.clientWidth || (e.clientY - r.top) / z >= el.clientTop + el.clientHeight) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    try { el.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    setDragging(true);
    // No preventDefault: the press must still reach the worksheet, which brings this window to the front on it.
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if ((e.buttons & 1) === 0) { endDrag(e); return; } // the button was let go where we didn't hear it
    // The mouse moves in screen pixels, the box scrolls in its own (zoomed) ones: the picture follows the mouse exactly.
    const z = box.zoom > 0 ? box.zoom : 1;
    e.currentTarget.scrollLeft = d.left - (e.clientX - d.x) / z;
    e.currentTarget.scrollTop = d.top - (e.clientY - d.y) / z;
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  };
  const size = pictureSize(box, frame, mode, box.zoom);
  const full = mode === 'full';
  const canPan = full && (size.w > box.w || size.h > box.h);
  // The title, or the address alone when there is no title (never the address twice).
  const heading = note || (state === 'open' ? (page.title || (page.url ? '' : 'Loading the page…')) : state === 'connecting' ? 'Connecting to the browser…' : 'Reconnecting…');
  return (
    <>
      <div className={s.liveHead} data-testid="devconsole-page">
        {heading && <Text size={200} className={mergeClasses(s.muted, s.heading)} data-testid="devconsole-heading">{heading}</Text>}
        {page.url && state === 'open' && !note && <Text size={200} className={mergeClasses(s.muted, s.address)} title={page.url} data-testid="devconsole-address">{page.url}</Text>}
        {extra}
        <span className={s.push}>
          <Button size="small" appearance={full ? 'primary' : 'secondary'} onClick={() => setMode(full ? 'fit' : 'full')} data-testid="devconsole-zoom"
            title={full ? 'Fit the whole page in the window again' : 'Show the page at its real size; then scroll, or drag with the mouse, to look around it. Only your view moves, never the page the helper works on.'}>
            {full ? 'Fit' : 'Zoom 100%'}
          </Button>
          {actions}
        </span>
      </div>
      <div className={s.screen}>
        <div ref={boxRef} className={mergeClasses(s.pictureBox, full && s.pictureScroll, canPan && s.canPan, dragging && s.dragging)} data-testid="devconsole-picture" data-mode={mode}
          {...(full ? { tabIndex: 0, role: 'region', 'aria-label': 'Live browser picture at its real size: scroll to look around it' } : {})}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
          <canvas ref={canvas} className={s.canvas} role="img" aria-label={`Live browser picture: ${page.title || page.url || 'console page'}`} data-testid="devconsole-canvas"
            style={{ width: size.w, height: size.h, visibility: size.w && size.h ? 'visible' : 'hidden' }} />
        </div>
      </div>
    </>
  );
}

/** The wheel is taken: the live screen of the plain Chrome, and the button that hands it back. */
function WheelPane({ job, busy, error, onBack }: { job: ConsoleJob; busy: boolean; error: string; onBack(): void }) {
  const s = useStyles();
  const phase = job.wheel?.state;
  return (
    <>
      <div className={s.liveHead} data-testid="devconsole-wheel" data-phase={phase}>
        <Text size={200} className={s.wheelNote} data-testid="devconsole-wheel-text">
          {phase === 'taking' ? "Taking the wheel: closing the helper's Chrome and opening yours…"
            : phase === 'returning' ? "Handing back: the helper's Chrome is opening the page you ended on…"
              : "You're driving this Chrome yourself; CodeWorks isn't connected to it. Do the check, then Hand it back."}
        </Text>
        {error && <Text size={200} className={s.error} role="alert" data-testid="devconsole-wheel-error">{error}</Text>}
        <span className={s.push}>
          {(phase === 'taking' || phase === 'returning' || busy) && <Spinner size="tiny" />}
          <Button appearance="primary" size="small" disabled={phase !== 'held' || busy} onClick={onBack} data-testid="devconsole-handback">Hand it back</Button>
        </span>
      </div>
      <div className={s.screen}>
        {phase === 'held' ? <WheelView key={job.id} jobId={job.id} project={job.project} /> : (
          <div className={s.none} data-testid="devconsole-wheel-wait"><Spinner size="small" /><Text size={200} className={s.muted}>{phase === 'returning' ? 'Handing back…' : 'Taking the wheel…'}</Text></div>
        )}
      </div>
    </>
  );
}

/** One history row: a click folds the job's details open (its changes first, then every step it took, folded). */
function JobRow({ job, open, onToggle, steps, onSteps, where, now }: {
  job: ConsoleJob; open: boolean; onToggle(): void; steps: boolean; onSteps(): void; where: string; now: number;
}) {
  const s = useStyles();
  const changes = changesOf(job);
  const every = stepsOf(job);
  return (
    <div className={s.item} data-testid="devconsole-job" data-id={job.id} data-status={job.status}>
      <button type="button" className={s.toggle} aria-expanded={open} onClick={onToggle} data-testid="devconsole-job-toggle">
        <span className={s.chev}>{open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}</span>
        <span className={s.head}>
          <span className={s.titleLine}>
            <span className={s.title} title={job.title}>{job.title}</span>
            <Badge appearance="tint" color={BADGE[job.status]} size="small" style={{ flexShrink: 0 }} data-testid="devconsole-status">{STATUS_WORD[job.status]}</Badge>
          </span>
          <span className={s.note} data-testid="devconsole-note">{`${fmtTime(job.createdAt, now)} · ${where} · ${job.site || 'Console'}`}</span>
        </span>
      </button>
      {open && (
        <div className={s.detail} data-testid="devconsole-details">
          {job.summary?.trim() && <Text data-testid="devconsole-summary">{job.summary.trim()}</Text>}
          {job.status === 'stopped' && <Text size={200} className={s.muted}>The session ended before it finished. This is what it had changed by then.</Text>}
          {job.status === 'declined' && <Text size={200} className={s.muted}>You declined this job; nothing was changed.</Text>}
          {job.status === 'waiting' && <Text size={200} className={s.muted}>Waiting for your approval in the session's Conversation window.</Text>}
          <div style={{ display: 'grid', gap: 4 }}>
            <span className={s.label}>{`Changes (${changes.length})`}</span>
            {changes.length === 0
              ? <Text size={200} className={s.muted} data-testid="devconsole-nochanges">Nothing was changed.</Text>
              : <ul className={s.lines} data-testid="devconsole-changes">
                {changes.map((l, i) => <li key={i} className={s.line}><Checkmark16Regular style={{ flexShrink: 0, marginTop: 2 }} /><span>{l.text}</span></li>)}
              </ul>}
          </div>
          {every.length > 0 && (
            <div style={{ display: 'grid', gap: 4 }}>
              <button type="button" className={s.toggle} style={{ padding: '2px 0' }} aria-expanded={steps} onClick={onSteps} data-testid="devconsole-steps-toggle">
                <span className={s.chev}>{steps ? <ChevronDown16Regular /> : <ChevronRight16Regular />}</span>
                <span className={s.label}>{`Every step (${every.length})`}</span>
              </button>
              {steps && (
                <ul className={s.lines} data-testid="devconsole-steps">
                  {every.map((l, i) => (
                    <li key={i} className={s.line} data-kind={l.kind}><span className={s.time}>{fmtTime(l.at, now)}</span><span>{l.kind === 'note' ? `Note: ${l.text}` : l.text}</span></li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The window. While no feature adds a tab (slot devconsole.tab) it is the console and its history, as it always was; with
 * tabs, "Console" is the first of them and each feature's tab takes the window under the tab bar.
 */
export default function DevConsole(props: { session: SessionView; project: string }) {
  const s = useStyles();
  const featureTabs = useSlotEntries('devconsole.tab');
  const [picked, setPicked] = useState('console');
  const entry = featureTabs.find((e) => `feature:${e.feature}:${e.label}` === picked);
  // The same tree with or without tabs: the console stays mounted (hidden while a feature's tab shows), so a tab appearing
  // or going never restarts it. The tab bar shows only when some feature adds a tab.
  return (
    <div className={s.root} style={{ display: 'flex', flexDirection: 'column' }}>
      {featureTabs.length > 0 && (
        <TabList size="small" selectedValue={entry ? picked : 'console'} onTabSelect={(_, d) => setPicked(String(d.value))} aria-label="Dev Console">
          <Tab value="console">Console</Tab>
          {featureTabs.map((e) => <Tab key={e.key} value={`feature:${e.feature}:${e.label}`} data-feature={e.feature}>{e.label}</Tab>)}
        </TabList>
      )}
      <div style={{ flex: 1, minHeight: 0, display: entry ? 'none' : undefined }} role={featureTabs.length ? 'tabpanel' : undefined} aria-label={featureTabs.length ? 'Console' : undefined}>
        <DevConsoleMain {...props} />
      </div>
      {entry && (
        <div style={{ flex: 1, minHeight: 0 }} role="tabpanel" aria-label={entry.label}>
          <SlotBoundary title={entry.title} resetKey={picked}><entry.render session={props.session} project={props.project} /></SlotBoundary>
        </div>
      )}
    </div>
  );
}

function DevConsoleMain({ session, project }: { session: SessionView; project: string }) {
  const s = useStyles();
  const sessions = useApp((a) => a.sessions);
  const now = useClock(30_000);
  // Asked when the window opens, on every console_job event and every 5 s.
  const { jobs, error, reload } = useProjectJobs(project, CONSOLE_POLL_MS);
  // Take the wheel: the request takes a few seconds (a Chrome closes and another opens); the list shows the phase meanwhile.
  const [wheelBusy, setWheelBusy] = useState(false);
  const [wheelErr, setWheelErr] = useState('');
  const wheelCall = async (job: ConsoleJob, action: 'wheel' | 'wheel/return') => {
    setWheelBusy(true); setWheelErr('');
    try { await wheelAct(job.id, action, job.project || project); } catch (e) { setWheelErr((e as Error).message); } finally { setWheelBusy(false); void reload(); }
  };
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [steps, setSteps] = useState<Set<string>>(new Set());
  const flip = (set: Set<string>, id: string) => { const n = new Set(set); if (!n.delete(id)) n.add(id); return n; };
  const running = jobs?.find((j) => j.status === 'approved');
  // Whoever holds the wheel gets the pane, even when its job has ended meanwhile (the server hands the wheel back then, but never leave the user without the button).
  const holder = jobs?.find((j) => j.wheel?.state);
  const last = jobs?.[0];
  return (
    <PanelGroup direction="horizontal" autoSaveId="cw-devconsole-split" className={s.root} data-testid="devconsole-window" data-session={session.id}>
      <Panel defaultSize={60} minSize={20}>
        <div className={s.live}>
          {holder ? <WheelPane job={holder} busy={wheelBusy} error={wheelErr || holder.wheel?.error || ''} onBack={() => void wheelCall(holder, 'wheel/return')} /> : running ? (
            <LivePicture key={running.id} sessionId={running.sessionId} winId={`console-${running.id}`}
              note={(wheelErr || running.wheel?.error) ? <Text size={200} className={s.error} role="alert" data-testid="devconsole-wheel-error">{wheelErr || running.wheel?.error}</Text> : undefined}
              actions={(
                <>
                  {wheelBusy && <Spinner size="tiny" />}
                  <Button size="small" disabled={wheelBusy} onClick={() => void wheelCall(running, 'wheel')} data-testid="devconsole-take"
                    title="For a check only a person can pass (Verify you are human): you get a plain Chrome here to click yourself. The helper waits until you hand it back.">Take the wheel</Button>
                </>
              )} />
          ) : (
            <>
              <div className={s.liveHead}><Text size={200} className={s.muted}>Live browser picture (watch only)</Text></div>
              <div className={s.screen}>
                <div className={s.none} data-testid="devconsole-none">
                  {jobs === null && !error ? <Spinner size="tiny" label="Loading…" /> : <Text weight="semibold">No console job running</Text>}
                  {last && <Text size={200} className={s.muted} data-testid="devconsole-last">{`Last job: ${last.title} · ${STATUS_WORD[last.status]}`}</Text>}
                </div>
              </div>
            </>
          )}
        </div>
      </Panel>
      <PanelResizeHandle className={s.split} data-testid="devconsole-split" title="Drag to size the browser"><div className={s.grip} /></PanelResizeHandle>
      <Panel defaultSize={40} minSize={15}>
        <div className={s.history}>
          <div className={s.historyHead}>
            <Text weight="semibold">History</Text>
            <Text size={200} className={s.muted}>{jobs ? `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'} in this project, newest first` : ''}</Text>
          </div>
          <div className={s.list} data-testid="devconsole-history">
            {error && !jobs && <Text className={s.error} role="alert">{`Could not load the jobs: ${error}`}</Text>}
            {jobs && jobs.length === 0 && (
              <div style={{ display: 'grid', gap: 8, padding: '10px 4px', maxWidth: 640 }} data-testid="devconsole-empty">
                <Text weight="semibold" size={400}>No console jobs yet</Text>
                <Text>When a session in this project needs something set up on a developer console website ({PROFILE.consoleSitesText}), it asks you to approve the plan in its Conversation window. Everything it then changes is listed here.</Text>
              </div>
            )}
            {(jobs ?? []).map((j) => (
              <JobRow key={j.id} job={j} now={now} where={labelOf(j.sessionId, undefined, sessions)}
                open={open.has(j.id)} onToggle={() => setOpen((o) => flip(o, j.id))} steps={steps.has(j.id)} onSteps={() => setSteps((o) => flip(o, j.id))} />
            ))}
          </div>
        </div>
      </Panel>
    </PanelGroup>
  );
}
