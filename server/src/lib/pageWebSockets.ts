import type { Page } from 'playwright-core';

/**
 * WebSocket rules for one borrowed page of the shared server browser (BrowserHub.withPage: a design board's page import, the
 * accessibility check, a flow replay), set by a script in that page only.
 *
 * Not page.routeWebSocket: Playwright routes WebSockets through a binding it exposes on the whole browser context and never
 * takes out again, so from its first use on every page of that browser (console jobs and Browser windows included) carries
 * Playwright's globals (__playwright__binding__, __playwright__binding__controller__, __pwWebSocketBinding). Sites' bot
 * checks look for them, and one blocked CodeWorks' browser for exactly that. Chrome's request
 * blocking (CDP Network.setBlockedURLs) does not cover WebSockets, so the rule is kept by the page's own WebSocket.
 *
 * - none: no WebSocket connects; each fails the way a refused one does (an error, then close 1006), with no exception.
 * - origin: only WebSockets to the page's own origin (ws: for http:, wss: for https:; an http(s) or relative address counts
 *   as Chrome reads it) connect; the others fail as above.
 * - listen: every WebSocket connects, but nothing the page sends over one goes out: heldMessages counts what was held back
 *   (in the frames still open at the end). A WebSocketStream doesn't connect at all under it.
 * CodeWorks' own ports are refused by the browser's proxy whatever the rule (services/browserProxy.ts).
 *
 * What it holds and what it doesn't (security review, 2026-11-22). The rule is there so a page's own ordinary scripts can't
 * change anything on the site while CodeWorks reads it; it is not a wall against a page that sets out to get round it (these
 * pages may still send GETs anywhere, which can carry data too). Inside the page it holds: the native constructor is not
 * reachable (WebSocket.prototype.constructor is the guarded one, fixed), under 'listen' send is replaced on the prototype
 * itself (WebSocket.prototype.send.call can't reach the native one), WebSocketStream keeps the same rule, and a frame the
 * page creates, a fresh about:blank iframe included, gets the rule before its own scripts (test/pageWebSockets.test.ts tries
 * each). A Worker's WebSocket is
 * not covered, exactly as it was not by Playwright's routeWebSocket (its stand-in is also put into frames only; tried side by
 * side on 2026-11-22). Enforcing it outside the page isn't possible here: Chrome's request blocking and the Fetch domain don't
 * see WebSockets, and the proxy sees one CONNECT per host and port with no page attached.
 */
export type WsRule = { allow: 'none' } | { allow: 'origin'; origin: string } | { allow: 'listen' };

/** Where the page keeps its count of held messages: a symbol, so it is not among the window's names. */
const HELD_KEY = 'codeworks.wsHeld';

/**
 * The script, run in every frame of the page before the page's own scripts. It is plain JavaScript text, not a function
 * handed to Playwright: a dev server run through tsx (esbuild's keepNames) would wrap its inner functions in a __name()
 * helper the page doesn't have, and the rule would never be set. If anything in it fails, it fails closed: WebSocket and
 * WebSocketStream then refuse every address.
 */
const SCRIPT = String.raw`((rule, key) => {
  const w = window;
  const sym = Symbol.for(key);
  if (sym in w) return;
  let held = 0;
  try { Object.defineProperty(w, sym, { get: () => held }); } catch { /* the count can't be kept; the rule still is */ }
  const fixed = (o, k, value) => Object.defineProperty(o, k, { value, writable: false, configurable: false, enumerable: false });
  // Port 1 is one Chrome never connects to: the socket fails at once (error, close 1006) and nothing leaves the machine.
  const NOWHERE = 'ws://127.0.0.1:1/';
  const allowed = (url) => {
    if (rule.allow === 'listen') return true;
    if (rule.allow === 'none') return false;
    try {
      // Chrome takes http(s) and relative addresses for a WebSocket too: they mean ws(s) on that host.
      const u = new URL(String(url), location.href);
      const scheme = { 'ws:': 'http:', 'wss:': 'https:', 'http:': 'http:', 'https:': 'https:' }[u.protocol];
      return !!scheme && scheme + '//' + u.host === rule.origin;
    } catch { return false; }
  };
  try {
    const Native = w.WebSocket;
    if (Native) {
      const proto = Native.prototype;
      const Guarded = function WebSocket(url, protocols) {
        if (!new.target) throw new TypeError("Failed to construct 'WebSocket': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
        const args = allowed(url) ? (protocols === undefined ? [url] : [url, protocols]) : [NOWHERE];
        return Reflect.construct(Native, args, new.target); // a page's own subclass of WebSocket keeps its methods
      };
      fixed(Guarded, 'prototype', proto);
      for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) fixed(Guarded, k, Native[k]);
      // The native constructor is not left reachable from the page: WebSocket.prototype.constructor and
      // Object.getPrototypeOf(socket).constructor are the guarded one, and can't be put back.
      fixed(proto, 'constructor', Guarded);
      // listen: send is replaced on the prototype itself (WebSocket.prototype.send.call(socket, ...) can't reach the native
      // one, which is kept only inside this script).
      if (rule.allow === 'listen') fixed(proto, 'send', function send() { held++; });
      w.WebSocket = Guarded;
    }
    // WebSocketStream (Chrome's newer streaming WebSocket) obeys the same addresses; under 'listen' it never connects, as
    // what it writes can't be held back.
    const Stream = w.WebSocketStream;
    if (Stream) {
      const GuardedStream = function WebSocketStream(url, options) {
        if (!new.target) throw new TypeError("Failed to construct 'WebSocketStream': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
        const ok = rule.allow !== 'listen' && allowed(url);
        return Reflect.construct(Stream, ok ? (options === undefined ? [url] : [url, options]) : [NOWHERE], new.target);
      };
      fixed(GuardedStream, 'prototype', Stream.prototype);
      fixed(Stream.prototype, 'constructor', GuardedStream);
      w.WebSocketStream = GuardedStream;
    }
  } catch {
    // Fail closed: nothing connects.
    const refuse = function () { throw new DOMException('WebSocket refused by CodeWorks', 'SecurityError'); };
    try { w.WebSocket = refuse; } catch { /* nothing more to do */ }
    try { if (w.WebSocketStream) w.WebSocketStream = refuse; } catch { /* nothing more to do */ }
  }
})`;

/** Sets the rule for every page the borrowed page loads from now on (call before it opens anything). */
export async function guardWebSockets(page: Page, rule: WsRule): Promise<void> {
  await page.addInitScript({ content: `${SCRIPT}(${JSON.stringify(rule)}, ${JSON.stringify(HELD_KEY)});` });
}

/** How many messages the page (all its frames) tried to send and were held back under 'listen'. */
export async function heldMessages(page: Page): Promise<number> {
  let n = 0;
  for (const f of page.frames()) {
    n += await f.evaluate(`Number(window[Symbol.for(${JSON.stringify(HELD_KEY)})] ?? 0)`).then(Number).catch(() => 0);
  }
  return n;
}
