import { useCallback, useEffect, useRef, useState } from 'react';
import { Portal, Spinner, makeStyles, mergeClasses } from '@fluentui/react-components';
import {
  ChevronLeft20Regular, ChevronRight20Regular, Dismiss20Regular, FullScreenMaximize20Regular, FullScreenMinimize20Regular,
  LaserTool20Regular, SlideGrid20Regular, WeatherMoon20Regular, WeatherSunny20Regular,
} from '@fluentui/react-icons';
import type { ExcalidrawFrameLikeElement } from '@excalidraw/excalidraw/element/types';
import { clampSlide, frameLabel, frameSignature, framesInOrder, pruneTrail, slideAction, trailSegments, type TrailPoint } from './sceneOps';
import { loadExcalidraw, useSceneSelector, type BoardToolProps } from './StylePanel';
import { inSignIn } from '../../shell/Login';

/**
 * Presentation mode: the board's frames as full-screen slides in reading order (no frames: the whole board is one
 * slide). Each slide is Excalidraw's own SVG export of the frame (exportToSvg with exportingFrame), so it looks exactly
 * like the board, scales crisply to any screen, and nothing can be edited by accident. The laser pointer is drawn on a
 * canvas over the slide (a fading red trail). Keys: arrows / PageUp / PageDown / Space / Enter / Backspace to move,
 * Home / End, a slide number then Enter to jump, L laser, B black or white, F full screen, G overview, Esc to leave.
 */
export interface PresenterProps extends BoardToolProps {
  onClose(): void;
  /** Start on this frame (else the first slide). */
  startFrameId?: string | null;
}

interface Slide { id: string; label: string; frameId: string | null; sig: string }
type Bg = 'black' | 'white';
const BG_KEY = 'cw-board-present-bg';
const IDLE_MS = 2500;
const sameSlides = (a: Slide[], b: Slide[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id && x.sig === b[i].sig && x.label === b[i].label);

const useStyles = makeStyles({
  overlay: {
    position: 'fixed', inset: 0, zIndex: 2147483000, display: 'flex', flexDirection: 'column', outline: 'none',
    userSelect: 'none', overflow: 'hidden', fontFamily: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  },
  idle: { cursor: 'none' },
  stage: { position: 'absolute', inset: 0, padding: 'calc(3vmin / var(--cw-scale, 1))', boxSizing: 'border-box', display: 'grid', placeItems: 'center' },
  slide: {
    width: '100%', height: '100%', display: 'grid', placeItems: 'center',
    animationName: { from: { opacity: 0, transform: 'scale(0.985)' }, to: { opacity: 1, transform: 'none' } },
    animationDuration: '220ms', animationTimingFunction: 'ease-out',
    '& > svg': { width: '100%', height: '100%', display: 'block' },
  },
  center: { position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)' },
  message: { position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', fontSize: '20px', textAlign: 'center', maxWidth: 'calc(70vw / var(--cw-scale, 1))' },
  laser: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' },
  progress: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '4px', background: 'rgba(128,128,128,0.25)' },
  progressFill: { height: '100%', background: '#2563eb', transitionProperty: 'width', transitionDuration: '250ms' },
  bar: {
    position: 'absolute', left: '50%', bottom: '18px', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: '2px',
    padding: '6px 8px', borderRadius: '999px', background: 'rgba(24,24,24,0.88)', color: '#ffffff', boxShadow: '0 8px 30px rgba(0,0,0,0.45)',
    transitionProperty: 'opacity, transform', transitionDuration: '200ms', maxWidth: 'calc(100vw / var(--cw-scale, 1) - 32px)', boxSizing: 'border-box', cursor: 'default',
  },
  barHidden: { opacity: 0, transform: 'translateX(-50%) translateY(12px)', pointerEvents: 'none' },
  btn: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px', minWidth: '36px', height: '36px', padding: '0 8px',
    border: 'none', borderRadius: '999px', background: 'transparent', color: '#ffffff', cursor: 'pointer', fontSize: '14px',
    ':hover': { background: 'rgba(255,255,255,0.16)' },
    ':focus-visible': { outline: '2px solid #ffffff', outlineOffset: '1px' },
    ':disabled': { opacity: 0.4, cursor: 'default' },
  },
  btnOn: { background: 'rgba(255,64,64,0.32)', ':hover': { background: 'rgba(255,64,64,0.42)' } },
  counter: { padding: '0 10px', fontSize: '14px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 'calc(40vw / var(--cw-scale, 1))', fontVariantNumeric: 'tabular-nums' },
  sep: { width: '1px', height: '22px', background: 'rgba(255,255,255,0.25)', margin: '0 4px' },
  overview: {
    position: 'absolute', inset: 0, overflowY: 'auto', padding: '32px 32px 96px', boxSizing: 'border-box', display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '20px', alignContent: 'start', background: 'rgba(16,16,16,0.94)',
  },
  card: {
    display: 'grid', gap: '8px', padding: '10px', borderRadius: '12px', border: '2px solid transparent', background: 'rgba(255,255,255,0.06)',
    color: '#ffffff', cursor: 'pointer', textAlign: 'left', font: 'inherit',
    ':hover': { background: 'rgba(255,255,255,0.12)' }, ':focus-visible': { outline: '2px solid #ffffff' },
  },
  cardOn: { border: '2px solid #2563eb' },
  thumb: { aspectRatio: '16 / 10', borderRadius: '8px', overflow: 'hidden', display: 'grid', placeItems: 'center', '& > svg': { width: '100%', height: '100%' } },
  jump: { position: 'absolute', top: '24px', left: '50%', transform: 'translateX(-50%)', padding: '8px 16px', borderRadius: '999px', background: 'rgba(24,24,24,0.88)', color: '#ffffff', fontSize: '16px' },
});

function SlideThumb({ slide, bg, render }: { slide: Slide; bg: Bg; render: (s: Slide, bg: Bg) => Promise<SVGSVGElement> }) {
  const s = useStyles();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    render(slide, bg).then((svg) => { if (live && ref.current) ref.current.replaceChildren(svg.cloneNode(true)); }).catch(() => undefined);
    return () => { live = false; };
  }, [slide, bg, render]);
  return <div ref={ref} className={s.thumb} style={{ background: bg === 'black' ? '#000000' : '#ffffff' }} />;
}

export default function Presenter({ getApi, name, notify, onClose, startFrameId }: PresenterProps) {
  const s = useStyles();
  const slides = useSceneSelector<Slide[]>(getApi, (a) => {
    const els = a.getSceneElements();
    const frames = framesInOrder(els);
    if (!frames.length) return [{ id: '__board', label: name || 'Board', frameId: null, sig: `${els.length}:${els.reduce((n, e) => n + e.version, 0)}` }];
    return frames.map((f, i) => ({ id: f.id, label: frameLabel(f, i), frameId: f.id, sig: frameSignature(els, f) }));
  }, sameSlides, 300);
  const n = slides?.length ?? 0;
  const [index, setIndex] = useState(0);
  const [bg, setBg] = useState<Bg>(() => { try { return localStorage.getItem(BG_KEY) === 'white' ? 'white' : 'black'; } catch { return 'black'; } });
  const [laser, setLaser] = useState(false);
  const [overview, setOverview] = useState(false);
  const [full, setFull] = useState(false);
  const [idle, setIdle] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [jump, setJump] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const laserRef = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, SVGSVGElement>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const trail = useRef<TrailPoint[]>([]);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const laserOn = useRef(false);
  laserOn.current = laser;
  const kick = useRef<() => void>(() => undefined);
  const started = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const apiRef = useRef(getApi); // the getter may be a new function on every render of the parent
  apiRef.current = getApi;

  // Start on the requested frame once the slides are known; keep the index valid when frames come and go.
  useEffect(() => {
    if (!slides) return;
    if (!started.current) {
      started.current = true;
      const at = startFrameId ? slides.findIndex((x) => x.id === startFrameId) : -1;
      if (at > 0) setIndex(at);
    } else setIndex((i) => clampSlide(i, slides.length));
  }, [slides, startFrameId]);

  /** The SVG for a slide: Excalidraw's export of the frame, cached per content version and background. */
  const render = useCallback((slide: Slide, b: Bg): Promise<SVGSVGElement> => {
    const key = `${slide.id}|${b}|${slide.sig}`;
    const hit = cache.current.get(key);
    if (hit) return Promise.resolve(hit);
    const job = queue.current.then(async () => {
      const again = cache.current.get(key);
      if (again) return again;
      const a = apiRef.current();
      if (!a) throw new Error('The board is not open any more.');
      const { exportToSvg } = await loadExcalidraw();
      const elements = a.getSceneElements();
      const frame = slide.frameId ? (elements.find((e) => e.id === slide.frameId) as ExcalidrawFrameLikeElement | undefined) : null;
      if (slide.frameId && !frame) throw new Error('This frame was deleted.');
      if (!elements.length) throw new Error('The board is empty.');
      const svg = await exportToSvg({
        elements, files: a.getFiles(), exportingFrame: frame ?? null, exportPadding: frame ? 0 : 40, skipInliningFonts: true,
        appState: {
          exportBackground: b === 'white', viewBackgroundColor: '#ffffff', exportWithDarkMode: b === 'black', exportEmbedScene: false,
          frameRendering: { enabled: true, name: false, outline: false, clip: true },
        },
      });
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      cache.current.set(key, svg);
      while (cache.current.size > 60) cache.current.delete(cache.current.keys().next().value as string);
      return svg;
    });
    queue.current = job.catch(() => undefined);
    return job;
  }, []);

  // Show the current slide; then get the neighbours ready.
  const slide = slides?.[clampSlide(index, n)];
  useEffect(() => {
    if (!slides || !slide) return;
    let live = true;
    setError('');
    const cached = cache.current.has(`${slide.id}|${bg}|${slide.sig}`);
    if (!cached) setLoading(true);
    render(slide, bg).then((svg) => {
      if (!live) return;
      hostRef.current?.replaceChildren(svg);
      setLoading(false);
      const i = slides.indexOf(slide);
      for (const j of [i + 1, i - 1, i + 2]) if (slides[j]) void render(slides[j], bg).catch(() => undefined);
    }).catch((e: Error) => { if (live) { setError(e.message || 'Could not draw this slide.'); setLoading(false); } });
    return () => { live = false; };
  }, [slides, slide, bg, render]);

  const go = useCallback((to: number) => { setIndex(() => clampSlide(to, n)); setJump(''); }, [n]);
  const toggleFull = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void el.requestFullscreen?.().catch(() => notifyRef.current('The browser did not allow full screen here.', 'info'));
  }, []);
  const toggleBg = useCallback(() => setBg((b) => { const nb = b === 'black' ? 'white' : 'black'; try { localStorage.setItem(BG_KEY, nb); } catch { /* blocked */ } return nb; }), []);

  // Keyboard: captured at the window so nothing reaches the board (or the rest of CodeWorks) while presenting. The one
  // exception is the sign-in that comes up over everything when the login runs out: what is typed there is the password.
  const state = useRef({ index, n, overview, jump });
  state.current = { index, n, overview, jump };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (inSignIn(e.target)) return;
      e.stopPropagation();
      const st = state.current;
      if (/^[0-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); setJump((j) => (j + e.key).slice(-4)); return; }
      if (e.key === 'Enter' && st.jump) { e.preventDefault(); go(Number(st.jump) - 1); return; }
      const act = slideAction(e);
      if (!act) return;
      e.preventDefault();
      if (act === 'next') go(st.index + 1);
      else if (act === 'prev') go(st.index - 1);
      else if (act === 'first') go(0);
      else if (act === 'last') go(st.n - 1);
      else if (act === 'close') { if (st.jump) setJump(''); else if (st.overview) setOverview(false); else closeRef.current(); }
      else if (act === 'laser') setLaser((x) => !x);
      else if (act === 'background') toggleBg();
      else if (act === 'fullscreen') toggleFull();
      else if (act === 'overview') setOverview((x) => !x);
    };
    const block = (e: Event) => { if (!inSignIn(e.target)) e.stopPropagation(); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', block, true);
    for (const t of ['paste', 'copy', 'cut'] as const) window.addEventListener(t, block, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', block, true);
      for (const t of ['paste', 'copy', 'cut'] as const) window.removeEventListener(t, block, true);
    };
  }, [go, toggleBg, toggleFull]);
  useEffect(() => { if (!jump) return; const t = setTimeout(() => setJump(''), 2000); return () => clearTimeout(t); }, [jump]);

  // Focus moves into the presentation (so the board stops taking keys) and comes back afterwards; leave full screen.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    const onFs = () => setFull(document.fullscreenElement === rootRef.current);
    document.addEventListener('fullscreenchange', onFs);
    const root = rootRef.current;
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      if (document.fullscreenElement && document.fullscreenElement === root) void document.exitFullscreen().catch(() => undefined);
      before?.focus?.();
    };
  }, []);

  // Hide the controls and the cursor when the mouse rests.
  const idleTimer = useRef<ReturnType<typeof setTimeout>>();
  const wake = useCallback(() => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(() => { wake(); return () => clearTimeout(idleTimer.current); }, [wake]);

  // Laser pointer: a fading trail drawn on a canvas over the slide.
  useEffect(() => {
    const cv = laserRef.current;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    let raf = 0;
    const resize = () => {
      const r = cv.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.max(1, Math.round(r.width * dpr));
      cv.height = Math.max(1, Math.round(r.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);
    const draw = () => {
      raf = 0;
      const now = performance.now();
      trail.current = pruneTrail(trail.current, now);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const g of trailSegments(trail.current, now)) {
        ctx.strokeStyle = `rgba(255, 46, 46, ${g.alpha})`;
        ctx.shadowColor = `rgba(255, 0, 0, ${0.9 * g.alpha})`;
        ctx.shadowBlur = 14 * g.alpha;
        ctx.lineWidth = g.width;
        ctx.beginPath(); ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2); ctx.stroke();
      }
      if (laserOn.current && pointer.current) {
        ctx.shadowColor = 'rgba(255, 0, 0, 0.95)';
        ctx.shadowBlur = 18;
        ctx.fillStyle = '#ff3b3b';
        ctx.beginPath(); ctx.arc(pointer.current.x, pointer.current.y, 6, 0, Math.PI * 2); ctx.fill();
      }
      ctx.shadowBlur = 0;
      if (trail.current.length || laserOn.current) raf = requestAnimationFrame(draw);
    };
    kick.current = () => { if (!raf) raf = requestAnimationFrame(draw); };
    kick.current();
    return () => { ro.disconnect(); if (raf) cancelAnimationFrame(raf); kick.current = () => undefined; };
  }, []);
  useEffect(() => { if (!laser) pointer.current = null; kick.current(); }, [laser]);

  const onMove = (e: React.PointerEvent) => {
    wake();
    if (!laserOn.current || overview) return;
    const r = laserRef.current?.getBoundingClientRect();
    if (!r) return;
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    pointer.current = p;
    trail.current.push({ ...p, t: performance.now() });
    if (trail.current.length > 400) trail.current.splice(0, trail.current.length - 400);
    kick.current();
  };
  const onStageClick = (e: React.MouseEvent) => { if (e.button === 0 && !laser && !overview) go(index + 1); };
  const wheel = useRef({ acc: 0, until: 0 });
  const onWheel = (e: React.WheelEvent) => {
    if (overview) return;
    const now = Date.now();
    if (now < wheel.current.until) return;
    wheel.current.acc += e.deltaY;
    if (Math.abs(wheel.current.acc) >= 100) { go(index + (wheel.current.acc > 0 ? 1 : -1)); wheel.current = { acc: 0, until: now + 350 }; }
  };

  const fg = bg === 'black' ? '#ffffff' : '#1a1a1a';
  const cur = slide;
  const btn = (label: string, icon: JSX.Element, onClick: () => void, opts: { on?: boolean; disabled?: boolean; text?: string } = {}) => (
    <button type="button" className={mergeClasses(s.btn, opts.on && s.btnOn)} title={label} aria-label={label} aria-pressed={opts.on}
      disabled={opts.disabled} onClick={(e) => { e.stopPropagation(); onClick(); }}>
      {icon}{opts.text ? <span>{opts.text}</span> : null}
    </button>
  );

  return (
    <Portal>
      <div ref={rootRef} className={mergeClasses(s.overlay, idle && !overview && s.idle, laser && !overview && s.idle)} tabIndex={-1}
        role="dialog" aria-modal="true" aria-label={`Presenting ${name}`} data-testid="board-presenter"
        style={{ background: bg === 'black' ? '#000000' : '#ffffff', color: fg }}
        onPointerMove={onMove} onPointerDown={wake} onClick={onStageClick} onWheel={onWheel}
        onContextMenu={(e) => { e.preventDefault(); if (!overview) go(index - 1); }}>
        <div className={s.stage}>
          <div key={cur?.id ?? 'none'} ref={hostRef} className={s.slide} role="img" aria-label={cur ? `Slide ${index + 1} of ${n}: ${cur.label}` : 'No slide'} />
          {(!slides || (loading && !error)) && <Spinner className={s.center} size="large" />}
          {error && <div className={s.message} role="alert">{error}</div>}
        </div>
        <canvas ref={laserRef} className={s.laser} aria-hidden="true" />
        {overview && slides && (
          <div className={s.overview} onClick={(e) => e.stopPropagation()} role="listbox" aria-label="All slides">
            {slides.map((sl, i) => (
              <button key={sl.id} type="button" role="option" aria-selected={i === index} className={mergeClasses(s.card, i === index && s.cardOn)}
                onClick={() => { go(i); setOverview(false); }}>
                <SlideThumb slide={sl} bg={bg} render={render} />
                <span>{i + 1}. {sl.label}</span>
              </button>
            ))}
          </div>
        )}
        {jump && <div className={s.jump} aria-live="polite">Go to slide {jump}… (Enter)</div>}
        <div className={s.progress} aria-hidden="true"><div className={s.progressFill} style={{ width: `${n ? ((index + 1) / n) * 100 : 0}%` }} /></div>
        <div className={mergeClasses(s.bar, idle && !overview && s.barHidden)} onClick={(e) => e.stopPropagation()} onPointerMove={(e) => e.stopPropagation()} role="toolbar" aria-label="Presentation controls">
          {btn('Previous slide (Left)', <ChevronLeft20Regular />, () => go(index - 1), { disabled: index <= 0 })}
          <span className={s.counter} aria-live="polite">{n ? `${index + 1} / ${n}` : '…'}{cur ? ` · ${cur.label}` : ''}</span>
          {btn('Next slide (Right, Space)', <ChevronRight20Regular />, () => go(index + 1), { disabled: index >= n - 1 })}
          <span className={s.sep} />
          {btn(laser ? 'Laser pointer on (L)' : 'Laser pointer (L)', <LaserTool20Regular />, () => setLaser((x) => !x), { on: laser })}
          {btn(bg === 'black' ? 'White background (B)' : 'Black background (B)', bg === 'black' ? <WeatherSunny20Regular /> : <WeatherMoon20Regular />, toggleBg)}
          {btn('All slides (G)', <SlideGrid20Regular />, () => setOverview((x) => !x), { on: overview })}
          {btn(full ? 'Leave full screen (F)' : 'Full screen (F)', full ? <FullScreenMinimize20Regular /> : <FullScreenMaximize20Regular />, toggleFull)}
          <span className={s.sep} />
          {btn('End the presentation (Esc)', <Dismiss20Regular />, () => closeRef.current(), { text: 'End' })}
        </div>
      </div>
    </Portal>
  );
}
