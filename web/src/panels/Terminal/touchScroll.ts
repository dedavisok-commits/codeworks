/**
 * One-finger swipe scrolling for the Terminal window on a touch screen.
 *
 * Why it is needed: xterm.js 6 draws its scroll area with VS Code's scrollable element, which only listens to the mouse
 * wheel (xterm 5's touch handlers are gone) and hides the browser's own scrolling, so a finger moved nothing. Here a
 * swipe scrolls like a web page: the finger drags the text with it (down shows older lines), and a flick keeps gliding
 * and slows down. What a line of it does is the caller's (index.tsx): xterm's history, or what the mouse wheel does
 * for a program that scrolls itself (Claude Code runs full screen).
 *
 * The browser itself doesn't pan the page from here (terminal.css: `touch-action: pinch-zoom`, two fingers still zoom),
 * and a swipe's moves are cancelled as well: otherwise Chrome still reads a flick as its own fling, and swallows the next
 * tap anywhere on the page as the one that stops it (Page up or Bottom pressed during a glide did nothing). Speeds come
 * from the touches' own time stamps, so a busy page that handles them late still reads the finger right.
 *
 * A swipe is not use of the terminal (sizing.ts: it never takes the session's size); a touch that ends without moving
 * is a tap, which is (`onTap`). The click a browser may still send after a swipe is swallowed, so a swipe over the
 * "Sized for another screen" cover never claims the size either.
 */

export interface TouchScrollOptions {
  /** Scroll by whole lines: negative goes up (older), positive down (newer). `at`: where the finger is (client px). */
  scroll: (lines: number, at: { x: number; y: number }) => void;
  /** A row's height in the touch's (CSS page) pixels as it shows on screen; NaN or 0 when it can't be read. */
  rowPx: () => number;
  /** A touch that ended without becoming a swipe (and moved less than SWIPE_SLOP any way). */
  onTap?: () => void;
  /** A touch that starts here isn't ours at all (a scrollbar, a button with its own click). */
  ignore?: (target: Element) => boolean;
  /** Time source and frame scheduler (tests). */
  now?: () => number;
  frame?: (cb: () => void) => number;
  cancelFrame?: (id: number) => void;
}

/** How far a finger moves (CSS px) before a touch is a swipe and not a tap. */
export const SWIPE_SLOP = 10;
/** A row's height when it can't be measured. */
const FALLBACK_ROW = 18;
/** A flick at least this fast (px/ms) at its end keeps gliding; the glide slows by FRICTION each 16 ms and stops below MIN_SPEED. */
const FLING_SPEED = 0.3;
const FRICTION = 0.95;
const MIN_SPEED = 0.03;
/** Only the finger's movement in the last VELOCITY_WINDOW ms before its last move counts for the flick's speed. */
const VELOCITY_WINDOW = 100;
/** A finger that rests this long (ms) after its last move before it lifts was stopped: no glide. */
const RESTED = 60;

export interface TouchScroll {
  /** Stop a glide (a Page up or Bottom press takes over from it). */
  stop(): void;
  detach(): void;
}

export function attachTouchScroll(el: HTMLElement, o: TouchScrollOptions): TouchScroll {
  const now = o.now ?? (() => performance.now());
  const frame = o.frame ?? ((cb) => requestAnimationFrame(cb));
  const cancelFrame = o.cancelFrame ?? ((id) => cancelAnimationFrame(id));
  /** When a touch happened: its own time stamp (a busy page handles it late, and a late time would read as a slow finger). */
  const at = (e: Event) => (o.now ? o.now() : e.timeStamp || now());
  const row = () => { const r = o.rowPx(); return Number.isFinite(r) && r > 2 ? r : FALLBACK_ROW; };

  let id: number | null = null; // the finger being followed
  let startY = 0;
  let startX = 0;
  let moved = false; // past SWIPE_SLOP any way: not a tap, even when it scrolls only by its up-and-down part
  let lastY = 0;
  let lastX = 0;
  let swiping = false;
  let wasGliding = false; // the touch stopped a glide: like a web page, that touch is not a tap
  let carry = 0; // pixels moved that don't make a whole line yet
  let track: Array<{ t: number; y: number }> = [];
  let glide: number | null = null;
  let swallowUntil = 0;

  /** Move the history by `px` of finger movement (positive: the finger went down, so older lines come into view). */
  const move = (px: number) => {
    carry += px;
    const h = row();
    const lines = Math.trunc(carry / h);
    if (lines) { carry -= lines * h; o.scroll(-lines, { x: lastX, y: lastY }); }
  };
  const stopGlide = () => { if (glide !== null) { cancelFrame(glide); glide = null; return true; } return false; };
  const startGlide = (v: number) => {
    let last = now();
    const step = () => {
      const t = now();
      const dt = Math.min(64, Math.max(1, t - last));
      last = t;
      move(v * dt);
      v *= FRICTION ** (dt / 16);
      glide = Math.abs(v) < MIN_SPEED ? null : frame(step);
    };
    glide = frame(step);
  };

  /** Fingers on this box (one resting elsewhere on the screen doesn't make a swipe a pinch). */
  const fingers = (e: TouchEvent) => [...e.touches].filter((t) => t.target instanceof Node && el.contains(t.target));
  /**
   * A touch's moves and lift are delivered to the element it started on, even once that element is gone from the page,
   * and then they no longer reach the box. Parts of the window can go while a finger is on them: the "Sized for another
   * screen" cover when this window takes or loses the size, a search match's highlight as the view scrolls. (xterm's DOM
   * renderer redraws its rows too, but they take no touches: pointer-events none.) So moves and the lift are listened for
   * on the touch's own element, from its start to its end.
   */
  let on: EventTarget | null = null;
  const follow = (target: EventTarget) => {
    unfollow();
    on = target;
    target.addEventListener('touchmove', onMove as EventListener, { passive: false });
    target.addEventListener('touchend', onEnd as EventListener, { passive: false });
    target.addEventListener('touchcancel', onCancel, { passive: true });
  };
  const unfollow = () => {
    if (!on) return;
    on.removeEventListener('touchmove', onMove as EventListener);
    on.removeEventListener('touchend', onEnd as EventListener);
    on.removeEventListener('touchcancel', onCancel);
    on = null;
  };
  const onStart = (e: TouchEvent) => {
    wasGliding = stopGlide();
    swallowUntil = 0; // a new touch: whatever a swipe before it left to swallow is gone
    const here = fingers(e);
    if (here.length !== 1) { id = null; swiping = false; unfollow(); return; } // two fingers: a pinch, not ours
    const t = here[0];
    if (t.target instanceof Element && o.ignore?.(t.target)) { id = null; swiping = false; unfollow(); return; }
    id = t.identifier;
    follow(t.target ?? el);
    startY = lastY = t.clientY;
    startX = lastX = t.clientX;
    swiping = false;
    moved = false;
    carry = 0;
    track = [{ t: at(e), y: t.clientY }];
  };
  const onMove = (e: TouchEvent) => {
    if (id === null) return;
    if (fingers(e).length > 1) { id = null; swiping = false; unfollow(); return; }
    const t = [...e.changedTouches].find((x) => x.identifier === id);
    if (!t) return;
    if (!moved && Math.hypot(t.clientX - startX, t.clientY - startY) >= SWIPE_SLOP) moved = true;
    if (!swiping && Math.abs(t.clientY - startY) < SWIPE_SLOP) return;
    if (!swiping) { swiping = true; lastY = startY; }
    if (e.cancelable) e.preventDefault(); // no fling of the browser's own (above)
    const dy = t.clientY - lastY;
    lastY = t.clientY;
    lastX = t.clientX;
    move(dy);
    const ts = at(e);
    track.push({ t: ts, y: t.clientY });
    while (track.length > 2 && ts - track[0].t > VELOCITY_WINDOW) track.shift();
  };
  const onEnd = (e: TouchEvent) => {
    if (id === null) return;
    const t = [...e.changedTouches].find((x) => x.identifier === id);
    if (!t) return;
    id = null;
    unfollow();
    if (!swiping && !moved && !wasGliding) { o.onTap?.(); return; }
    // Not a tap (a swipe, a drag sideways, or the touch that stopped a glide): no mouse press and no click for it. The
    // browser would otherwise send them, and xterm would hand the press to a program that has the mouse on.
    if (e.cancelable) e.preventDefault();
    swallowUntil = now() + 400; // in case a click comes all the same
    if (!swiping) return;
    swiping = false;
    const ts = at(e);
    // The speed over the finger's last moves. A busy browser may hand them over as one move (coalesced): then the one
    // before it, the touch's start, stands in for the rest.
    const last = track[track.length - 1];
    let first = track.find((p) => last.t - p.t <= VELOCITY_WINDOW) ?? last;
    if (first === last && track.length > 1) first = track[track.length - 2];
    const dt = last.t - first.t;
    const v = dt > 0 && ts - last.t <= RESTED ? (last.y - first.y) / dt : 0;
    if (Math.abs(v) >= FLING_SPEED) startGlide(v);
  };
  const onCancel = () => { id = null; swiping = false; unfollow(); };
  // A long press opened a menu: the finger that goes on moving is choosing in it, not scrolling behind it.
  const onMenu = () => { id = null; swiping = false; unfollow(); };
  // A swipe (or a touch that only stopped a glide) is not a click: the one a browser may send after it is swallowed.
  const onClick = (e: MouseEvent) => {
    if (now() <= swallowUntil) { e.stopPropagation(); e.preventDefault(); }
    swallowUntil = 0;
  };

  el.addEventListener('touchstart', onStart, { passive: true });
  el.addEventListener('contextmenu', onMenu);
  el.addEventListener('click', onClick, true);
  const detach = () => {
    stopGlide();
    unfollow();
    el.removeEventListener('touchstart', onStart);
    el.removeEventListener('contextmenu', onMenu);
    el.removeEventListener('click', onClick, true);
  };
  return { stop: () => { stopGlide(); }, detach };
}
