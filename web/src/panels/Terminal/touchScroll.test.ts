import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { attachTouchScroll, SWIPE_SLOP } from './touchScroll';

// One-finger swipe scrolling for the Terminal window on a tablet. The clock and the animation frames are the test's.

let el: HTMLDivElement;
let scrolled: number[];
let taps: number;
let t: number;
let frames: Array<() => void>;
let detach: () => void;
let stop: () => void;
const total = () => scrolled.reduce((a, b) => a + b, 0);

/** `on`: the element the finger is on (default the box itself). `elsewhere`: one more finger resting outside the box. */
function touchEv(type: string, y: number | null, opts: { fingers?: number; id?: number; x?: number; on?: Element; elsewhere?: boolean } = {}) {
  const id = opts.id ?? 1;
  const on = opts.on ?? el;
  const touch = { identifier: id, clientY: y ?? 0, clientX: opts.x ?? 50, target: on } as unknown as Touch;
  const fingers = type === 'touchend' || type === 'touchcancel' ? [] : Array.from({ length: opts.fingers ?? 1 }, (_, i) => (i === 0 ? touch : ({ ...touch, identifier: id + i } as Touch)));
  if (opts.elsewhere) fingers.push({ identifier: 99, clientY: 5, clientX: 5, target: document.body } as unknown as Touch);
  const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
  Object.defineProperty(ev, 'touches', { value: fingers });
  Object.defineProperty(ev, 'changedTouches', { value: [touch] });
  on.dispatchEvent(ev);
  return ev;
}
/** A finger down at `from`, moved to each of `to` (`ms` apart), then lifted. */
function swipe(from: number, to: number[], ms = 16) {
  touchEv('touchstart', from);
  let last = from;
  const moves = to.map((y) => { t += ms; last = y; return touchEv('touchmove', y); });
  t += ms;
  touchEv('touchend', last);
  return moves;
}
const runFrames = (n = 500) => { for (let i = 0; i < n && frames.length; i++) { t += 16; frames.shift()!(); } };

beforeEach(() => {
  el = document.createElement('div');
  document.body.appendChild(el);
  scrolled = [];
  taps = 0;
  t = 1000;
  frames = [];
  ({ detach, stop } = attachTouchScroll(el, {
    scroll: (n) => scrolled.push(n),
    rowPx: () => 20,
    onTap: () => taps++,
    ignore: (target) => target.classList.contains('bar'),
    now: () => t,
    frame: (cb) => { frames.push(cb); return frames.length; },
    cancelFrame: () => { frames = []; },
  }));
});
afterEach(() => { detach(); el.remove(); });

describe('Terminal swipe scrolling', () => {
  it('a swipe\'s lift and the lift of a touch that stops a glide are cancelled (no mouse press or click for the program); a tap\'s is not', () => {
    swipe(100, [140, 180, 220], 16); // a flick: glides
    touchEv('touchstart', 300);
    t += 50;
    const stopLift = touchEv('touchend', 300);
    expect(stopLift.defaultPrevented).toBe(true);
    touchEv('touchstart', 300);
    t += 300;
    swipe(100, [140, 180], 300);
    touchEv('touchstart', 100);
    t += 50;
    const tapLift = touchEv('touchend', 100);
    expect(tapLift.defaultPrevented).toBe(false);
    expect(taps).toBe(1);
  });

  it('a drag sideways is not a tap, and scrolls nothing', () => {
    touchEv('touchstart', 100, { x: 50 });
    t += 30;
    const m = touchEv('touchmove', 103, { x: 120 });
    t += 30;
    const lift = touchEv('touchend', 103, { x: 120 });
    expect(scrolled).toEqual([]);
    expect(taps).toBe(0);
    expect(m.defaultPrevented).toBe(false); // not a swipe: nothing to cancel while it moves
    expect(lift.defaultPrevented).toBe(true);
  });

  it('a touch on what it is told to leave alone (the scrollbar, Fit here) is neither a swipe nor a tap', () => {
    const bar = document.createElement('div');
    bar.className = 'bar';
    el.appendChild(bar);
    touchEv('touchstart', 100, { on: bar });
    for (const y of [140, 180]) { t += 100; touchEv('touchmove', y, { on: bar }); }
    const lift = touchEv('touchend', 180, { on: bar });
    expect(scrolled).toEqual([]);
    expect(taps).toBe(0);
    expect(lift.defaultPrevented).toBe(false);
  });

  it('a finger resting elsewhere on the screen doesn\'t make a swipe a pinch', () => {
    touchEv('touchstart', 100, { elsewhere: true });
    for (const y of [140, 180]) { t += 200; touchEv('touchmove', y, { elsewhere: true }); }
    touchEv('touchend', 180);
    expect(total()).toBe(-4);
  });

  it('after a long press opened a menu, moving the finger scrolls nothing', () => {
    touchEv('touchstart', 100);
    el.dispatchEvent(new Event('contextmenu', { bubbles: true }));
    t += 100;
    touchEv('touchmove', 200);
    touchEv('touchend', 200);
    expect(scrolled).toEqual([]);
    expect(taps).toBe(0);
  });

  it('a swipe goes on when the element it started on is taken off the page (the cover going as the size changes, say)', () => {
    const span = document.createElement('span');
    el.appendChild(span);
    touchEv('touchstart', 100, { on: span });
    t += 200;
    touchEv('touchmove', 140, { on: span });
    span.remove(); // the row was drawn again
    t += 200;
    const m = touchEv('touchmove', 180, { on: span });
    t += 200;
    const lift = touchEv('touchend', 180, { on: span });
    expect(total()).toBe(-4);
    expect(m.defaultPrevented).toBe(true);
    expect(lift.defaultPrevented).toBe(true);
    expect(taps).toBe(0);
  });

  it('a new touch forgets the click a swipe before it left to swallow', () => {
    let clicks = 0;
    el.addEventListener('click', () => clicks++);
    swipe(100, [140, 180], 200);
    touchEv('touchstart', 100);
    touchEv('touchend', 100);
    el.click();
    expect(clicks).toBe(1);
  });

  it('a finger moved down drags older lines into view, a line per row height, like a web page', () => {
    swipe(100, [130, 160, 200], 200); // slow: no glide
    expect(total()).toBe(-5); // 100 px at 20 px a row; the first 10 px aren't lost to the swipe threshold
    expect(scrolled.every((n) => n < 0)).toBe(true);
    expect(frames).toHaveLength(0);
  });

  it('a finger moved up brings newer lines back', () => {
    swipe(300, [270, 240, 200], 200);
    expect(total()).toBe(5);
  });

  it('a swipe is not a tap, and its moves are cancelled (no fling of the browser\'s own, which would eat the next tap)', () => {
    const moves = swipe(100, [130, 170], 200);
    expect(moves.every((e) => e.defaultPrevented)).toBe(true);
    expect(taps).toBe(0);
  });

  it('stop() ends a glide where it is (a scroll key takes over)', () => {
    swipe(100, [140, 180, 220], 16);
    expect(frames.length).toBe(1);
    stop();
    expect(frames).toHaveLength(0);
  });

  it('a touch that hardly moves is a tap: it scrolls nothing, and its move is left alone', () => {
    const moves = swipe(100, [100 + SWIPE_SLOP - 1]);
    expect(scrolled).toEqual([]);
    expect(moves[0].defaultPrevented).toBe(false);
    expect(taps).toBe(1);
  });

  it('a flick keeps gliding the same way and slows to a stop', () => {
    swipe(100, [140, 180, 220], 16); // 2.5 px a ms
    const during = total();
    expect(frames.length).toBe(1);
    runFrames();
    expect(frames).toHaveLength(0);
    expect(total()).toBeLessThan(during - 10);
  });

  it('a flick handed over as one move (a busy browser coalesces them) still glides', () => {
    touchEv('touchstart', 100);
    t += 150; // slow to arrive: more than the speed window after the start
    touchEv('touchmove', 300);
    touchEv('touchend', 300); // lifted at once
    expect(frames.length).toBe(1);
  });

  it('a finger that rests before it lifts doesn\'t glide, like on a web page', () => {
    touchEv('touchstart', 100);
    for (const y of [140, 180, 220]) { t += 16; touchEv('touchmove', y); }
    t += 200;
    touchEv('touchend', 220);
    expect(frames).toHaveLength(0);
  });

  it('a touch during a glide stops it, and is not a tap', () => {
    swipe(100, [140, 180, 220], 16);
    expect(frames.length).toBe(1);
    touchEv('touchstart', 300);
    expect(frames).toHaveLength(0);
    t += 50;
    touchEv('touchend', 300);
    expect(taps).toBe(0);
  });

  it('the click a browser sends after a swipe is swallowed, so a swipe never counts as a tap on what lies under it', () => {
    let clicks = 0;
    const child = document.createElement('div');
    el.appendChild(child);
    child.addEventListener('click', () => clicks++);
    swipe(100, [140, 180], 200);
    child.click();
    expect(clicks).toBe(0);
    child.click(); // only that one
    expect(clicks).toBe(1);
    swipe(100, [102]); // a tap's click goes through
    child.click();
    expect(clicks).toBe(2);
  });

  it('two fingers are a pinch, not a swipe', () => {
    touchEv('touchstart', 100, { fingers: 2 });
    t += 16;
    touchEv('touchmove', 160, { fingers: 2 });
    touchEv('touchend', 160);
    expect(scrolled).toEqual([]);
    expect(taps).toBe(0);
  });

  it('a row height that can\'t be measured still scrolls, at a stand-in height', () => {
    detach();
    ({ detach } = attachTouchScroll(el, { scroll: (n) => scrolled.push(n), rowPx: () => NaN, now: () => t, frame: () => 0, cancelFrame: () => undefined }));
    swipe(100, [200], 300);
    expect(total()).toBeLessThan(0);
  });

  it('once detached it does nothing', () => {
    detach();
    swipe(100, [200], 300);
    expect(scrolled).toEqual([]);
    detach = () => undefined;
  });
});
