import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Spinner, Text, makeStyles, tokens } from '@fluentui/react-components';
import { wheelAct } from './consoleJobs';

/**
 * The screen of the plain Chrome the user drives themselves for a human check ("Verify you are human"): the Dev Console's
 * Take the wheel. noVNC draws the server's invisible screen and sends the mouse and keys back, through /ws/wheel (same
 * login as every socket). noVNC is loaded only when the wheel is taken (a dynamic import), so the rest of the app doesn't carry it.
 * While the user uses the screen, the server is told about every 30 seconds (an idle wheel is handed back after 15 minutes).
 *
 * noVNC under a CSS zoom (Text size is a zoom on <html>, a window's own text size a zoom on its body): noVNC measures its room
 * with getBoundingClientRect (zoomed px) but sizes its canvas in CSS px, which the zoom scales again, and maps a press with
 * the canvas's zoomed box against that scale. So at a window's 90 % the picture was drawn at 90 % of its room and every tap
 * and click reached the plain Chrome at 90 % of where it was pressed.
 * The viewer's box takes the zoom back out (zoom: 1 / the zoom it sits in), so inside it a CSS px is a screen px again.
 * The zoom is read again when the room resizes, the page resizes, the page's Text size changes (a style change on <html>,
 * which resizes nothing when a small floating window is held at its smallest size), and just before every press, so
 * noVNC never maps a press under a stale zoom (2026-11-12).
 *
 * On a touch device noVNC draws the plain Chrome's mouse pointer itself: a position:fixed canvas it appends to <body> at
 * the press's clientX/clientY. That canvas sits outside the viewer's box, under the page's Text size zoom only, so it gets
 * its own 1 / that zoom too; otherwise the pointer was drawn at Text size times where the finger is (2026-11-12).
 */

const useStyles = makeStyles({
  host: { position: 'absolute', inset: 0, background: '#1b1b1b', overflow: 'hidden', '& > div': { background: '#1b1b1b' } },
  veil: { position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', gap: '6px', textAlign: 'center', padding: '16px', pointerEvents: 'none', color: '#e6e6e6' },
});

/** The server hears "he is using the screen" at most this often. */
export const PING_MS = 30_000;
const RECONNECT_MS = 2000;

type RfbClass = typeof import('@novnc/novnc').default;
type RfbLike = InstanceType<RfbClass>;

export function wheelSocketUrl(jobId: string, project: string): string {
  // Job numbers repeat from project to project: the socket names both.
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/wheel?job=${encodeURIComponent(jobId)}&project=${encodeURIComponent(project)}`;
}

/** The CSS zoom an element sits in, all of its ancestors' together (1 when the browser can't say). */
export function zoomAround(el: HTMLElement): number {
  const z = (el as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom;
  if (typeof z === 'number' && Number.isFinite(z) && z > 0) return z;
  const w = el.offsetWidth;
  const r = w ? el.getBoundingClientRect().width / w : 1;
  return Number.isFinite(r) && r > 0 ? r : 1;
}

function setZoom(el: HTMLElement, z: number): void {
  const want = String(z);
  if (el.style.zoom !== want) el.style.zoom = want;
}

/**
 * Takes the zoom back out of the viewer's box (against the room it sits in) and out of each of noVNC's own pointer canvases
 * (against wherever noVNC put them, <body>), so inside each a CSS px is a screen px again.
 */
export function undoZoom(viewer: HTMLElement, pointers: Iterable<HTMLElement> = []): void {
  const room = viewer.parentElement;
  if (room) setZoom(viewer, 1 / zoomAround(room));
  for (const p of pointers) {
    const around = p.parentElement;
    if (around) setZoom(p, 1 / zoomAround(around));
  }
}

/** The live screen of a held wheel. Reconnects by itself while the wheel is held; the window drops it when the wheel ends. */
export default function WheelView({ jobId, project }: { jobId: string; project: string }) {
  const s = useStyles();
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'open' | 'closed' | 'failed'>('loading');

  // noVNC's own pointer canvases on <body> (touch devices only), dropped when noVNC takes them away.
  const pointers = useRef(new Set<HTMLElement>());
  const fitRef = useRef<() => void>(() => undefined);

  // The viewer's box undoes the zoom it sits in (see the top), again whenever the room, the page or a text size changes,
  // and just before each press reaches noVNC (a capture listener on the box runs before noVNC's own on its canvas).
  useLayoutEffect(() => {
    const el = host.current!;
    if (!el.parentElement) return;
    const fit = () => {
      for (const p of pointers.current) if (!p.isConnected) pointers.current.delete(p);
      undoZoom(el, pointers.current);
    };
    fitRef.current = fit;
    fit();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    ro?.observe(el.parentElement);
    // The page's Text size is a style on <html>: when it changes, the room's own CSS size may not (a floating window held
    // at its smallest size), so the room's observer stays quiet.
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(fit);
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    window.addEventListener('resize', fit);
    const presses = ['pointerdown', 'pointermove', 'touchstart', 'wheel'] as const;
    for (const e of presses) el.addEventListener(e, fit, { capture: true, passive: true });
    return () => {
      ro?.disconnect(); mo?.disconnect(); window.removeEventListener('resize', fit);
      for (const e of presses) el.removeEventListener(e, fit, { capture: true });
      fitRef.current = () => undefined;
    };
  }, []);

  useEffect(() => {
    const el = host.current!;
    let dead = false;
    let rfb: RfbLike | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let Rfb: RfbClass | null = null;
    const connect = () => {
      if (dead || !Rfb) return;
      try {
        // noVNC appends its pointer canvas to <body> while it is made (touch devices): find it to undo the zoom on it too.
        const had = new Set(Array.from(document.body.children));
        const r = new Rfb(el, wheelSocketUrl(jobId, project), { shared: true });
        for (const c of Array.from(document.body.children)) if (!had.has(c) && c instanceof HTMLCanvasElement) pointers.current.add(c);
        fitRef.current();
        r.scaleViewport = true;
        r.clipViewport = false;
        r.viewOnly = false;
        r.focusOnClick = true;
        r.background = '#1b1b1b';
        r.addEventListener('connect', () => { if (!dead) { setStatus('open'); r.focus(); } });
        r.addEventListener('disconnect', () => {
          if (rfb === r) rfb = null;
          if (dead) return;
          setStatus('closed');
          retry = setTimeout(connect, RECONNECT_MS);
        });
        rfb = r;
      } catch { setStatus('failed'); }
    };
    void import('@novnc/novnc').then((m) => { Rfb = m.default; connect(); }, () => { if (!dead) setStatus('failed'); });

    // The user is using the screen: tell the server, at most every PING_MS.
    let last = 0;
    const used = () => {
      const now = Date.now();
      if (now - last < PING_MS) return;
      last = now;
      void wheelAct(jobId, 'wheel/active', project).catch(() => undefined);
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
    for (const e of events) el.addEventListener(e, used, { capture: true, passive: true });
    return () => {
      dead = true;
      clearTimeout(retry);
      for (const e of events) el.removeEventListener(e, used, { capture: true });
      try { rfb?.disconnect(); } catch { /* already gone */ }
      el.replaceChildren();
    };
  }, [jobId, project]);

  return (
    <>
      <div ref={host} className={s.host} data-testid="devconsole-wheel-screen" />
      {status !== 'open' && (
        <div className={s.veil} data-testid="devconsole-wheel-status">
          {status === 'failed'
            ? <Text>The screen viewer could not be loaded. Reload CodeWorks and try again.</Text>
            : <><Spinner size="tiny" /><Text size={200} style={{ color: tokens.colorNeutralForegroundOnBrand }}>{status === 'closed' ? 'Reconnecting to the screen…' : 'Connecting to the screen…'}</Text></>}
        </div>
      )}
    </>
  );
}
