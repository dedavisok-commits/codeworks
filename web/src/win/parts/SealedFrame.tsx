import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { SEAL_ALLOW, SEAL_CLICK, SEAL_DOWN, SEAL_FRAME, SEAL_FRAME_CSP, SEAL_PRESS, SEAL_TEXT, SEAL_GRACE_MS, SEAL_LOADED, SEAL_RESET, SEAL_REFERRER, SEAL_SANDBOX, newSealToken, sealPage, type SealBlockReason } from './sealedPage';

/**
 * The sealed frame: shows a saved artifact page (untrusted, maybe hostile) so it can run its own scripts but can't reach
 * CodeWorks, its cookies or storage, the parent page, or the network beyond the CDN hosts in SEAL_CSP. How the seal works
 * is in sealedPage.ts. Never reuse the Preview window's frame for this: it allows same-origin.
 *
 * The frame is removed (which ends the page) and onBlocked is called with the reason, once, when the page:
 * - navigates its own frame ('navigated'): a second load event, or a first one the tripwire didn't vouch for;
 * - replaces its own document ('replaced'): the tripwire saw document.open, which wipes every listener, its own too;
 * - makes a frame inside itself ('frame'): the tripwire saw one, or the frame's own count of child frames
 *   (contentWindow.length, readable across origins and not something the page can fake) is above 0, checked every
 *   FRAME_POLL_MS. A frame inside would run scripts without the tripwire (the clipboard guard among them);
 * - keeps taking the keyboard ('focus'): focus may enter the frame only by a real press in it or by Tab. Any other
 *   time SealedFrame puts focus back where it was; the third time within FOCUS_WINDOW_MS the page goes.
 * The window shows SEAL_BLOCKED_TEXT[reason].
 */
export interface SealedFrameProps {
  html: string;
  kind: 'html' | 'md';
  title: string;
  onBlocked?: (reason: SealBlockReason) => void;
  style?: CSSProperties;
}

/** How often SealedFrame counts the frames inside the page. */
const FRAME_POLL_MS = 100;

/** Focus taken this many times within FOCUS_WINDOW_MS, without a click or Tab, removes the page. */
export const FOCUS_STRIKES = 3;
export const FOCUS_WINDOW_MS = 5000;
/** A Tab press this recent counts as the user moving into the frame. */
const TAB_MS = 600;
/** A press in the frame this long before focus moved in, or up to CLICK_LATE_MS after, counts as the user's click. */
const PRESS_MS = 1000;
const CLICK_LATE_MS = 150;

export default function SealedFrame(props: SealedFrameProps) {
  // A new page (or kind) is a new frame with a new token: nothing carries over from the last one.
  const token = useMemo(() => newSealToken(), [props.html, props.kind]);
  return <Sealed key={token} token={token} {...props} />;
}

/** Chrome's `csp` attribute (CSP Embedded Enforcement): not in React's types, so passed as a plain attribute. */
const FRAME_CSP = { csp: SEAL_FRAME_CSP } as Record<string, string>;

function Sealed({ html, kind, title, onBlocked, style, token }: SealedFrameProps & { token: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [blocked, setBlocked] = useState(false);
  const srcDoc = useMemo(() => sealPage(html, kind, { token }), [html, kind, token]);
  const told = useRef(onBlocked);
  told.current = onBlocked;
  const st = useRef({ loads: 0, loaded: false, downAt: -Infinity, done: false, port: null as MessagePort | null, timer: 0 as ReturnType<typeof setTimeout> | 0 });

  const block = useCallback((reason: SealBlockReason) => {
    const s = st.current;
    if (s.done) return;
    s.done = true;
    if (s.timer) clearTimeout(s.timer);
    try { s.port?.close(); } catch { /* already closed */ }
    setBlocked(true);
    told.current?.(reason);
  }, []);

  // Before the frame can run anything (a layout effect runs in the same task as the insert; the srcdoc loads later):
  // listen for the tripwire's one message. Only the first message from this frame's window counts, and then the
  // listener goes, so a page posting to CodeWorks finds nothing listening. A first message that isn't the tripwire's
  // means something ran before it: blocked.
  useLayoutEffect(() => {
    const s = st.current;
    s.done = false; // StrictMode runs this twice on mount; the frame is the same one
    const onMessage = (e: MessageEvent) => {
      const win = ref.current?.contentWindow;
      if (!win || e.source !== win) return;
      window.removeEventListener('message', onMessage);
      const port = e.ports?.length === 1 ? e.ports[0] : null;
      if (e.data !== token || !port) { block('navigated'); return; }
      s.port = port;
      port.onmessage = (m: MessageEvent) => {
        if (m.data === SEAL_LOADED) s.loaded = true;
        else if (m.data === SEAL_DOWN) s.downAt = performance.now();
        else if (m.data === SEAL_FRAME) block('frame');
        else if (m.data === SEAL_RESET) block('replaced');
      };
    };
    window.addEventListener('message', onMessage);
    const count = () => {
      try { if ((ref.current?.contentWindow?.length ?? 0) > 0) block('frame'); } catch { /* gone */ }
    };
    const poll = setInterval(count, FRAME_POLL_MS);
    return () => {
      clearInterval(poll);
      window.removeEventListener('message', onMessage);
      if (s.timer) clearTimeout(s.timer);
      s.timer = 0;
      try { s.port?.close(); } catch { /* already closed */ }
      s.port = null;
      s.done = true;
    };
  }, [token, block]);

  // The keyboard stays CodeWorks' unless the user presses in the frame (the tripwire's SEAL_DOWN) or tabs into it.
  // Chrome tells CodeWorks' window 'blur' with the iframe as its active element when the frame takes focus; the press
  // that explains it can arrive a moment before or after that, so: give the keyboard back straight away (next task), and
  // if the press turns up within CLICK_LATE_MS after all, hand it to the frame again (a click). Otherwise it's a strike.
  // A press only counts until the keyboard next lands somewhere in CodeWorks, so clicking back into a terminal ends it.
  // A press can also reach CodeWorks' own document instead of the frame's (Chrome sometimes hit-tests a click on a
  // frame in the parent, and then focuses the iframe element itself): that is a press too. One focus entry is one
  // check, however many events Chrome sends for it (window blur, the iframe's focus, focusin).
  useLayoutEffect(() => {
    const f = ref.current;
    if (!f) return;
    const s = st.current;
    let tabAt = -Infinity;
    let last: HTMLElement | null = document.activeElement instanceof HTMLElement && document.activeElement !== f ? document.activeElement : null;
    const strikes: number[] = [];
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const after = (ms: number, fn: () => void) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
    const pressedSince = (t: number) => s.downAt >= t - PRESS_MS;
    let entered = false; // this entry into the frame has been checked
    // Keys that land on the iframe element itself (only in the moment after a press Chrome gave CodeWorks' page) were
    // typed for the page: their characters go on to it. A shortcut there (Ctrl+C, say) does nothing: it would act on
    // CodeWorks' own page (a copy of nothing there empties the clipboard), and the page itself refuses copies anyway.
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Tab') { tabAt = performance.now(); return; }
      if (!e.isTrusted || e.target !== f) return;
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); return; }
      if (e.key.length === 1 && !e.altKey && pressedSince(performance.now())) {
        e.preventDefault();
        after(0, () => { try { s.port?.postMessage(`${SEAL_TEXT}:${e.key}`); } catch { /* closed */ } });
      }
    };
    // A press or click Chrome gave CodeWorks' page instead of the frame's: it counts as the user's press, and goes on
    // to the page through the tripwire, which focuses or clicks what is at that point (see SEAL_PRESS).
    const pass = (word: string, e: MouseEvent) => {
      const r = f.getBoundingClientRect();
      try { s.port?.postMessage(`${word}:${e.clientX - r.left - f.clientLeft},${e.clientY - r.top - f.clientTop}`); } catch { /* closed */ }
    };
    // Each a task later: by then CodeWorks' own handling of the press (which focuses the iframe element) is done; sent
    // during the press, the frame's taking of focus was undone by it.
    const press = (e: MouseEvent) => {
      if (!e.isTrusted || e.target !== f) return;
      s.downAt = performance.now();
      if (e.type === 'pointerdown') after(0, () => pass(SEAL_PRESS, e));
    };
    const clicked = (e: MouseEvent) => { if (e.isTrusted && e.target === f) after(0, () => pass(SEAL_CLICK, e)); };
    // Focus back in CodeWorks, even on nothing in particular (no focusin then): the next entry is a new one.
    const back = () => { if (document.activeElement !== f) entered = false; };
    const focusIn = (e: FocusEvent) => {
      if (!(e.target instanceof HTMLElement) || e.target === f) return;
      last = e.target;
      s.downAt = -Infinity;
      entered = false;
    };
    // In a later task: in this one the browser is still moving focus into the frame (its own process), and a focus()
    // made now only looks done (the keys still go to the frame).
    const giveBack = (at: number) => {
      if (s.done || document.activeElement !== f || pressedSince(at)) return;
      entered = false;
      if (last && last.isConnected && last !== document.body) last.focus({ preventScroll: true });
      else f.blur();
    };
    const took = () => {
      if (s.done || document.activeElement !== f || entered) return;
      entered = true;
      const at = performance.now();
      if (at - tabAt < TAB_MS || pressedSince(at)) return;
      after(0, () => giveBack(at));
      after(CLICK_LATE_MS, () => {
        if (s.done) return;
        if (pressedSince(at)) { if (document.activeElement !== f) f.focus(); return; }
        giveBack(at);
        strikes.push(at);
        while (strikes.length && at - strikes[0] > FOCUS_WINDOW_MS) strikes.shift();
        if (strikes.length >= FOCUS_STRIKES) block('focus');
      });
    };
    window.addEventListener('blur', took);
    window.addEventListener('focus', back);
    f.addEventListener('focus', took);
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('mousedown', press, true);
    document.addEventListener('click', clicked, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('focusin', focusIn, true);
    return () => {
      for (const t of timers) clearTimeout(t);
      window.removeEventListener('blur', took);
      window.removeEventListener('focus', back);
      f.removeEventListener('focus', took);
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('mousedown', press, true);
      document.removeEventListener('click', clicked, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('focusin', focusIn, true);
    };
  }, [block, blocked]);

  const onLoad = () => {
    const s = st.current;
    if (s.done) return;
    s.loads += 1;
    if (s.loads > 1) { block('navigated'); return; }
    if (s.loaded) return;
    // The tripwire's word can arrive just after the load event; a page that navigated away before it finished loading
    // never sends it.
    s.timer = setTimeout(() => { s.timer = 0; if (!s.loaded) block('navigated'); }, SEAL_GRACE_MS);
  };

  if (blocked) return <div data-testid="sealed-frame-blocked" aria-label={title} style={{ flex: 1, background: 'var(--bg, transparent)', ...style }} />;
  return (
    <iframe
      ref={ref}
      title={title}
      data-testid="sealed-frame"
      sandbox={SEAL_SANDBOX}
      srcDoc={srcDoc}
      referrerPolicy={SEAL_REFERRER}
      allow={SEAL_ALLOW}
      {...FRAME_CSP}
      onLoad={onLoad}
      style={{ flex: 1, border: 0, width: '100%', background: '#fff', ...style }}
    />
  );
}
