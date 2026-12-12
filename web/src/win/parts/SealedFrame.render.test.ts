import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';
import { SEAL_ALLOW, SEAL_DOWN, SEAL_FRAME, SEAL_FRAME_CSP, SEAL_GRACE_MS, SEAL_LOADED, SEAL_RESET, sealHead } from './sealedPage';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/SealedFrame.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const { default: SealedFrame } = await import('./SealedFrame');
afterEach(() => { cleanup(); vi.useRealTimers(); });

const frame = () => screen.getByTestId('sealed-frame') as HTMLIFrameElement;
const tokenOf = (f: HTMLIFrameElement) => /parent\.postMessage\("([0-9a-f]{32})"/.exec(f.getAttribute('srcdoc') ?? '')?.[1] ?? '';

/** A pretend port: what the tripwire's end of the channel looks like from CodeWorks' side. */
function fakePort() {
  return { onmessage: null as null | ((m: { data: unknown }) => void), closed: false, close() { this.closed = true; } };
}
/** A message event as the browser delivers it to CodeWorks' window. */
function post(data: unknown, source: unknown, ports: unknown[] = []) {
  const e = new Event('message');
  Object.defineProperties(e, { data: { value: data }, source: { value: source }, ports: { value: ports } });
  act(() => { window.dispatchEvent(e); });
}
/** A load event on the frame, as React sees it. */
function load(f: HTMLIFrameElement) { act(() => { f.dispatchEvent(new Event('load')); }); }
/** The honest start: the tripwire's message, its 'loaded' word, then the frame's load event. */
function honestStart(f: HTMLIFrameElement) {
  const port = fakePort();
  post(tokenOf(f), f.contentWindow, [port]);
  act(() => { port.onmessage?.({ data: SEAL_LOADED }); });
  load(f);
  return port;
}

describe.skipIf(!reactDevBuild)('Sealed frame', () => {
  it('has exactly the sealed attributes: scripts only, no referrer, every feature off, the CSP attribute, the sealed page', () => {
    render(createElement(SealedFrame, { html: '<!doctype html><p>hello</p>', kind: 'html', title: 'My page' }));
    const f = frame();
    expect(f.getAttribute('sandbox')).toBe('allow-scripts');
    expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(f.getAttribute('allow')).toBe(SEAL_ALLOW);
    expect(f.getAttribute('csp')).toBe(SEAL_FRAME_CSP);
    expect(f.getAttribute('title')).toBe('My page');
    expect(f.hasAttribute('src')).toBe(false);
    expect(f.hasAttribute('name')).toBe(false);
    const doc = f.getAttribute('srcdoc') ?? '';
    const token = tokenOf(f);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(doc).toBe(sealHead(token) + '<p>hello</p>');
  });

  it('a markdown artifact is shown as escaped text', () => {
    render(createElement(SealedFrame, { html: '<b>not bold</b>', kind: 'md', title: 'Notes' }));
    const doc = frame().getAttribute('srcdoc') ?? '';
    expect(doc).toContain('<pre>&lt;b&gt;not bold&lt;/b&gt;</pre>');
    expect(doc).not.toContain('<b>not bold</b>');
  });

  it('an honest page stays: one load, vouched for by the tripwire', () => {
    vi.useFakeTimers();
    const onBlocked = vi.fn();
    render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
    honestStart(frame());
    act(() => { vi.advanceTimersByTime(SEAL_GRACE_MS * 3); });
    expect(onBlocked).not.toHaveBeenCalled();
    expect(screen.getByTestId('sealed-frame')).toBeTruthy();
  });

  it("the tripwire's word may come just after the load event", () => {
    vi.useFakeTimers();
    const onBlocked = vi.fn();
    render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
    const f = frame();
    const port = fakePort();
    post(tokenOf(f), f.contentWindow, [port]);
    load(f);
    act(() => { vi.advanceTimersByTime(SEAL_GRACE_MS / 2); });
    act(() => { port.onmessage?.({ data: SEAL_LOADED }); });
    act(() => { vi.advanceTimersByTime(SEAL_GRACE_MS * 2); });
    expect(onBlocked).not.toHaveBeenCalled();
  });

  it('a second load (the page navigated its own frame) removes the frame and calls onBlocked once', () => {
    const onBlocked = vi.fn();
    render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
    const f = frame();
    const port = honestStart(f);
    load(f);
    expect(onBlocked).toHaveBeenCalledTimes(1);
    expect(onBlocked).toHaveBeenCalledWith('navigated');
    expect(screen.queryByTestId('sealed-frame')).toBeNull();
    expect(screen.getByTestId('sealed-frame-blocked')).toBeTruthy();
    expect(port.closed).toBe(true);
    load(f);
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });

  it('a first load without the tripwire\'s word (the page left before it finished loading) is blocked after the grace time', () => {
    vi.useFakeTimers();
    const onBlocked = vi.fn();
    render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
    const f = frame();
    post(tokenOf(f), f.contentWindow, [fakePort()]);
    load(f);
    act(() => { vi.advanceTimersByTime(SEAL_GRACE_MS - 10); });
    expect(onBlocked).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(20); });
    expect(onBlocked).toHaveBeenCalledTimes(1);
    expect(onBlocked).toHaveBeenCalledWith('navigated');
    expect(screen.queryByTestId('sealed-frame')).toBeNull();
  });

  it("a load with no message at all is blocked too", () => {
    vi.useFakeTimers();
    const onBlocked = vi.fn();
    render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
    load(frame());
    act(() => { vi.advanceTimersByTime(SEAL_GRACE_MS + 10); });
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });

  it("a first message from the frame that isn't the tripwire's (wrong token, or no port) is blocked at once", () => {
    for (const [data, ports] of [['not-the-token', [fakePort()]], ['TOKEN', []]] as const) {
      const onBlocked = vi.fn();
      const { unmount } = render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
      const f = frame();
      post(data === 'TOKEN' ? tokenOf(f) : data, f.contentWindow, [...ports]);
      expect(onBlocked).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it('ignores messages from anything but its own frame, and stops listening after the first one from it', () => {
    vi.useFakeTimers();
    const onBlocked = vi.fn();
    render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
    const f = frame();
    post('junk', window, []);
    post('junk', null, []);
    post('junk', {}, []);
    expect(onBlocked).not.toHaveBeenCalled();
    const port = fakePort();
    post(tokenOf(f), f.contentWindow, [port]);
    // A later message from the page, even one copying the tripwire's, finds nothing listening.
    const stolen = fakePort();
    post(tokenOf(f), f.contentWindow, [stolen]);
    post('anything', f.contentWindow, []);
    expect(stolen.onmessage).toBeNull();
    expect(onBlocked).not.toHaveBeenCalled();
    act(() => { port.onmessage?.({ data: 'something else' }); });
    load(f);
    act(() => { vi.advanceTimersByTime(SEAL_GRACE_MS + 10); });
    expect(onBlocked).toHaveBeenCalledTimes(1); // 'something else' isn't the word
  });

  it("the tripwire's word that the page made a frame inside itself removes it ('frame'); a reset of its document too ('replaced')", () => {
    for (const [word, reason] of [[SEAL_FRAME, 'frame'], [SEAL_RESET, 'replaced']] as const) {
      const onBlocked = vi.fn();
      const { unmount } = render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
      const port = honestStart(frame());
      act(() => { port.onmessage?.({ data: word }); });
      expect(onBlocked).toHaveBeenCalledWith(reason);
      expect(screen.queryByTestId('sealed-frame')).toBeNull();
      unmount();
    }
  });

  it('a frame inside the page that the browser counts (contentWindow.length) removes it, whatever the tripwire says', () => {
    vi.useFakeTimers();
    const onBlocked = vi.fn();
    render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked }));
    const f = frame();
    honestStart(f);
    act(() => { vi.advanceTimersByTime(500); });
    expect(onBlocked).not.toHaveBeenCalled();
    Object.defineProperty(f.contentWindow, 'length', { configurable: true, get: () => 1 });
    act(() => { vi.advanceTimersByTime(150); });
    expect(onBlocked).toHaveBeenCalledWith('frame');
  });

  it('a new page gets a new frame and a new token; the old one is forgotten', () => {
    const onBlocked = vi.fn();
    const { rerender } = render(createElement(SealedFrame, { html: '<p>one</p>', kind: 'html', title: 't', onBlocked }));
    const f1 = frame();
    const t1 = tokenOf(f1);
    honestStart(f1);
    rerender(createElement(SealedFrame, { html: '<p>two</p>', kind: 'html', title: 't', onBlocked }));
    const f2 = frame();
    expect(f2).not.toBe(f1);
    expect(tokenOf(f2)).not.toBe(t1);
    expect(f2.getAttribute('srcdoc')).toContain('<p>two</p>');
    honestStart(f2);
    expect(onBlocked).not.toHaveBeenCalled();
  });

  describe('the keyboard', () => {
    /** CodeWorks' own input, focused, beside a frame whose tripwire has checked in. */
    function setup() {
      vi.useFakeTimers();
      const onBlocked = vi.fn();
      const r = render(createElement('div', null, createElement('input', { 'data-testid': 'term' }), createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't', onBlocked })));
      const term = screen.getByTestId('term') as HTMLInputElement;
      const f = frame();
      const port = honestStart(f);
      act(() => { term.focus(); term.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
      /** The tripwire's word for a real press in the page. */
      const press = () => act(() => { port.onmessage?.({ data: SEAL_DOWN }); });
      return { onBlocked, term, f, press, ...r };
    }
    /** The page moving focus into its frame: the iframe element becomes CodeWorks' active element and CodeWorks' window
     *  gets 'blur', as in Chrome (jsdom moves the focus but sends no event, so the test sends it). */
    const take = (f: HTMLIFrameElement) => act(() => { f.focus(); window.dispatchEvent(new FocusEvent('blur')); });
    const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

    it('focus the page takes without a press goes straight back where it was (in the next task)', () => {
      const { onBlocked, term, f } = setup();
      take(f);
      expect(document.activeElement).toBe(f);
      wait(0);
      expect(document.activeElement).toBe(term);
      wait(500);
      expect(document.activeElement).toBe(term);
      expect(onBlocked).not.toHaveBeenCalled();
    });

    it('a page that keeps taking it is removed, with the reason', () => {
      const { onBlocked, f } = setup();
      take(f); wait(300);
      take(f); wait(300);
      expect(onBlocked).not.toHaveBeenCalled();
      take(f); wait(300);
      expect(onBlocked).toHaveBeenCalledTimes(1);
      expect(onBlocked).toHaveBeenCalledWith('focus');
      expect(screen.queryByTestId('sealed-frame')).toBeNull();
    });

    it('a real press in the frame gives it the keyboard, whether its word comes before or just after the focus', () => {
      const { onBlocked, term, f, press } = setup();
      press();
      take(f);
      wait(500);
      expect(document.activeElement).toBe(f);
      act(() => { term.focus(); term.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
      wait(2000); // the first press is old now
      take(f);
      wait(0);
      expect(document.activeElement).toBe(term); // given back at once...
      wait(50);
      press(); // ...but the press turns up
      wait(200);
      expect(document.activeElement).toBe(f); // so it was a click: the frame has it again
      take(f); wait(300); take(f); wait(300);
      expect(onBlocked).not.toHaveBeenCalled();
    });

    it('a press the page fakes is no press: only the tripwire can send the word, and only for a trusted event', () => {
      // The page can post anything to CodeWorks' window; it can't reach the tripwire's port. A post copying the word:
      const { onBlocked, term, f } = setup();
      post(SEAL_DOWN, f.contentWindow, []);
      take(f); wait(300);
      expect(document.activeElement).toBe(term);
      expect(onBlocked).not.toHaveBeenCalled();
    });

    it('a press stops counting once the keyboard lands back in CodeWorks (clicking a terminal after the page)', () => {
      const { onBlocked, term, f, press } = setup();
      press();
      act(() => { term.focus(); term.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
      take(f); // within PRESS_MS of the press, but the user has moved on
      wait(300);
      expect(document.activeElement).toBe(term);
      expect(onBlocked).not.toHaveBeenCalled();
    });

    it('Tab into the frame gives it the keyboard', () => {
      const { onBlocked, term, f } = setup();
      act(() => { term.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); });
      take(f);
      wait(500);
      expect(document.activeElement).toBe(f);
      expect(onBlocked).not.toHaveBeenCalled();
    });

    it('strikes older than the window are forgotten', () => {
      const { onBlocked, f } = setup();
      take(f); wait(3000);
      take(f); wait(3000);
      take(f); wait(300);
      expect(onBlocked).not.toHaveBeenCalled();
    });
  });

  it('after unmount, no listener is left on the window', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(createElement(SealedFrame, { html: '<p>x</p>', kind: 'html', title: 't' }));
    unmount();
    const added = add.mock.calls.filter((c) => c[0] === 'message').map((c) => c[1]);
    const removed = remove.mock.calls.filter((c) => c[0] === 'message').map((c) => c[1]);
    expect(added.length).toBeGreaterThan(0);
    for (const h of added) expect(removed).toContain(h);
    add.mockRestore();
    remove.mockRestore();
  });
});
