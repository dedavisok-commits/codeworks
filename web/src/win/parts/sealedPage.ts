/**
 * The sealed page: a saved copy of a claude.ai artifact page (untrusted HTML that may be hostile), made ready to run in
 * SealedFrame's iframe. Pure: no DOM, no React, so the unit tests and the real-browser spec (e2e/artifacts-frame.spec.ts)
 * use exactly what CodeWorks ships.
 *
 * The seal is two independent layers plus a tripwire:
 * 1. The iframe itself (SealedFrame): sandbox="allow-scripts" and nothing else, so the page runs in an opaque origin
 *    (no cookies, no storage, no reach into CodeWorks), can't open windows, submit forms, show dialogs, download, or
 *    navigate CodeWorks; Chrome's `csp` attribute enforces SEAL_CSP on it whatever the page holds; `allow` turns off every
 *    browser feature an opaque frame would still get.
 * 2. This page's own head: SEAL_CSP as a meta policy, placed before the first byte of the page so nothing in it can act
 *    before the policy does. A later policy in the page can only add limits (policies stack), never lift ours. Before it,
 *    <base href="about:srcdoc">: a srcdoc page otherwise resolves addresses against CodeWorks' own address, so an in-page
 *    link (#section) would load CodeWorks' address into the frame (and trip the wire below), and document.baseURI would
 *    tell the page CodeWorks' address. With it, #links stay in the page; relative and protocol-relative (//host/...)
 *    addresses don't resolve at all (the policy would refuse all but the CDN ones anyway).
 * 3. The tripwire (SEAL_GUARD): a script that runs before any of the page's own and tells SealedFrame, over a private
 *    channel the page can't reach, when this document has finished loading. A frame that loads a second time, or loads
 *    without that word, has navigated itself away, and SealedFrame removes it. Browsers can't stop a sandboxed frame
 *    from navigating itself (there is no CSP or sandbox switch for that, and the Navigation API's navigate event is off
 *    in opaque-origin pages), so this catches it after the fact: the navigation's own request has already gone.
 * SealedFrame also keeps the keyboard: a cross-origin frame can move focus into itself with element.focus(), and then
 * gets what is typed. Focus may enter the frame only by a real press in it (the tripwire reports those) or by Tab;
 * otherwise SealedFrame puts it back, and removes a page that keeps taking it.
 */

/** Why SealedFrame stopped showing a page, and what the window says. */
export type SealBlockReason = 'navigated' | 'focus' | 'frame' | 'replaced';
export const SEAL_BLOCKED_TEXT: Record<SealBlockReason, string> = {
  navigated: 'This page tried to open another address, so CodeWorks stopped showing it.',
  focus: 'This page kept taking the keyboard away from CodeWorks, so CodeWorks stopped showing it.',
  frame: 'This page made a frame of its own inside it, which CodeWorks can\'t seal, so CodeWorks stopped showing it.',
  replaced: 'This page wiped itself and started writing a new one in its place, so CodeWorks stopped showing it.',
};

/** The page's Content Security Policy: scripts and styles only inline or from the CDN hosts claude.ai's artifact pages
 *  may load; images, media and workers only from data:/blob:; nothing else reaches the network. */
export const SEAL_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com https://cdn.tailwindcss.com https://code.jquery.com",
  "style-src 'unsafe-inline' data: https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com",
  'font-src data: https://fonts.gstatic.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com',
  'img-src data: blob:',
  'media-src data: blob:',
  'worker-src blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "manifest-src 'none'",
].join('; ');

/**
 * The policy for the iframe's `csp` attribute: SEAL_CSP, except that a <base> may point at about: addresses. The
 * attribute's policy is in force from the page's first byte, before our own <base href="about:srcdoc"> (see sealHead), so
 * with base-uri 'none' it would refuse ours too. An about: base is harmless: it can only stop addresses resolving. The
 * page's own meta policy (SEAL_CSP, after our <base>) still refuses every <base> the page writes.
 */
export const SEAL_FRAME_CSP = SEAL_CSP.replace("base-uri 'none'", 'base-uri about:');

/** The iframe's sandbox: scripts only. Never add allow-same-origin (with it the page would be CodeWorks itself). */
export const SEAL_SANDBOX = 'allow-scripts';

/** The iframe's referrer policy (an opaque-origin page sends no referrer anyway; this says so twice). */
export const SEAL_REFERRER = 'no-referrer';

/**
 * The iframe's Permissions Policy: every powerful feature, and every feature Chrome would still give an opaque-origin
 * frame by default (topics, private state tokens, storage access, deferred fetch, picture-in-picture, sync XHR...), set to
 * 'none'. `allow=""` would turn nothing off. Only names Chrome knows (an unknown name logs a console warning); Gamepad
 * and aria-notify stay on: input and screen-reader announcements are harmless and games use them.
 */
export const SEAL_ALLOW = [
  'accelerometer', 'autoplay', 'browsing-topics', 'camera', 'captured-surface-control', 'ch-ua-high-entropy-values',
  'clipboard-read', 'clipboard-write', 'compute-pressure', 'cross-origin-isolated', 'deferred-fetch', 'deferred-fetch-minimal',
  'digital-credentials-create', 'digital-credentials-get', 'display-capture', 'encrypted-media', 'fullscreen', 'geolocation',
  'gyroscope', 'hid', 'identity-credentials-get', 'idle-detection', 'interest-cohort', 'keyboard-map', 'language-detector',
  'language-model', 'local-fonts', 'local-network', 'local-network-access', 'loopback-network', 'magnetometer',
  'media-playback-while-not-visible', 'microphone', 'midi', 'on-device-speech-recognition', 'otp-credentials', 'payment',
  'picture-in-picture', 'private-state-token-issuance', 'private-state-token-redemption', 'publickey-credentials-create',
  'publickey-credentials-get', 'screen-wake-lock', 'serial', 'speaker-selection', 'storage-access', 'summarizer', 'sync-xhr',
  'translator', 'unload', 'usb', 'window-management', 'xr-spatial-tracking',
].map((f) => `${f} 'none'`).join('; ');

/** The word the tripwire sends over its private channel when the sealed document has loaded. */
export const SEAL_LOADED = 'loaded';
/** The word it sends when the user really presses a pointer (mouse, touch, pen) in the page: a trusted pointerdown,
 *  which a page can't fake. CodeWorks can't see presses inside the frame itself (Chrome sends them straight to the
 *  frame's own process), and needs to know them to tell the user's click into the frame from the page taking focus. */
export const SEAL_DOWN = 'down';
/** The word it sends when the page makes a frame inside itself (see sealGuard), and when it replaces its own document
 *  (document.open, which also wipes every event listener, the tripwire's guards included). */
export const SEAL_FRAME = 'frame';
export const SEAL_RESET = 'reset';
/**
 * What SealedFrame sends the tripwire, the other way down the channel: a click that Chrome handed to CodeWorks' page
 * instead of the frame's (it does that for a click that comes very soon after a frame first shows, before the frame
 * can be hit-tested on its own; the bigger the frame, the more often). Then CodeWorks' iframe element gets the press and
 * the focus, but the frame's own document gets neither, so the click is lost and typing goes nowhere. `press:x,y` takes
 * the focus into the frame (window.focus) and onto what is at that point, `click:x,y` clicks it; x and y are in the
 * frame's own coordinates. The page gets the click it would have had (not a trusted one: no user activation).
 */
export const SEAL_PRESS = 'press';
export const SEAL_CLICK = 'click';
/** And the characters typed in the moment before that press reached the page (they land on CodeWorks' iframe element,
 *  not in the page): `text:<characters>`, typed into what has the focus in the page. */
export const SEAL_TEXT = 'text';

/** How long SealedFrame waits, after the frame's first load event, for the tripwire's word (it can arrive just after). */
export const SEAL_GRACE_MS = 2000;

/** The token used when the caller gives none (tests). SealedFrame passes a fresh random one for every page it shows. */
export const DEFAULT_TOKEN = 'sealed';

const TOKEN_OK = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The tripwire, the first script in the sealed page, so it runs before any of the page's own. Everything it uses it
 * takes before the page can replace it (functions bound to their originals, getters read off the prototypes), and its
 * listeners are the first in the capture phase, so a page that patches prototypes, defines Symbol.hasInstance, or stops
 * events can't silence it or steal its port. (A page can't get the originals back from another realm either: every
 * frame inside a sandboxed frame has an opaque origin of its own, so it can't reach into it.) What it does:
 * - Sends the parent one message: the token and one end of a fresh MessageChannel. The other end stays in its closure,
 *   where the page can't get it; everything below talks over it.
 * - SEAL_LOADED when this document's load event fires (SealedFrame's navigation tripwire).
 * - SEAL_DOWN on each trusted pointerdown (isTrusted is unforgeable), so SealedFrame can tell a click into the frame
 *   from the page taking focus.
 * - The clipboard: stops every copy, cut and dragstart event before any of the page's listeners, and cancels it. In
 *   Chromium a cancelled copy writes the event's clipboardData, which the page never got to fill, so nothing is written
 *   and the clipboard keeps what it had; not cancelling would copy the selection, which the page chooses. So the page
 *   can't put anything on the clipboard (execCommand copy/cut, a copy handler, a selection), nor hand chosen text to a
 *   drag into a terminal; the cost is that copying or dragging text out of the saved page doesn't work.
 * - Frames inside the page: a frame the page makes (an <iframe srcdoc>, say) runs its own scripts without this tripwire,
 *   so it could do all of the above. A MutationObserver on the document, and on every shadow root (attachShadow is
 *   wrapped to make each root open and watched; declarative shadow roots are stripped by sealPage and refused in
 *   document.write and setHTMLUnsafe/parseHTMLUnsafe), removes any frame element the moment it appears and sends
 *   SEAL_FRAME; SealedFrame then removes the page. SealedFrame also counts the frame's child frames itself
 *   (contentWindow.length, which the page can't fake), for the frames in the document tree.
 * - SEAL_RESET when the document's root element is removed (document.open): that wipes the page's listeners and ours,
 *   so SealedFrame removes the page. A MutationObserver survives it.
 */
export function sealGuard(token: string = DEFAULT_TOKEN): string {
  const t = TOKEN_OK.test(token) ? token : DEFAULT_TOKEN;
  const q = JSON.stringify;
  const js = [
    'var w=window,d=document,c=Function.prototype.call,ap=Reflect.apply,str=String,',
    'G=function(o,k){return c.bind(Object.getOwnPropertyDescriptor(o,k).get)},',
    'send=c.bind(MessagePort.prototype.postMessage),on=c.bind(EventTarget.prototype.addEventListener),',
    'stop=c.bind(Event.prototype.stopImmediatePropagation),cancel=c.bind(Event.prototype.preventDefault),',
    'qsa=c.bind(Element.prototype.querySelectorAll),fqsa=c.bind(DocumentFragment.prototype.querySelectorAll),',
    'matches=c.bind(Element.prototype.matches),remove=c.bind(Element.prototype.remove),',
    "shadow=G(Element.prototype,'shadowRoot'),ntype=G(Node.prototype,'nodeType'),",
    "nlen=G(NodeList.prototype,'length'),nitem=c.bind(NodeList.prototype.item),",
    "added=G(MutationRecord.prototype,'addedNodes'),removed=G(MutationRecord.prototype,'removedNodes'),",
    "target=G(MutationRecord.prototype,'target'),observe=c.bind(MutationObserver.prototype.observe),",
    'lower=c.bind(String.prototype.toLowerCase),find=c.bind(String.prototype.indexOf),',
    "FR='iframe,frame,fencedframe,object,embed',OPT={childList:true,subtree:true},",
    'ch=new MessageChannel(),port=ch.port1,toldFrame=false,toldReset=false;',
    `try{parent.postMessage(${q(t)},'*',[ch.port2])}catch(e){}`,
    `on(w,'load',function(){send(port,${q(SEAL_LOADED)})},true);`,
    `on(w,'pointerdown',function(e){if(e.isTrusted)send(port,${q(SEAL_DOWN)})},true);`,
    'var efp=c.bind(Document.prototype.elementFromPoint),hfocus=c.bind(HTMLElement.prototype.focus),hclick=c.bind(HTMLElement.prototype.click),',
    'slice=c.bind(String.prototype.slice),num=Number,wfocus=c.bind(w.focus);',
    'var exec=c.bind(Document.prototype.execCommand);',
    `port.onmessage=function(m){var v=m.data;if(typeof v!=='string')return;var at=find(v,':');if(at<0)return;`,
    `if(slice(v,0,at)===${q(SEAL_TEXT)}){try{exec(d,'insertText',false,slice(v,at+1))}catch(e){}return}`,
    "var cm=find(v,',');if(cm<at)return;",
    'var k=slice(v,0,at),x=num(slice(v,at+1,cm)),y=num(slice(v,cm+1)),el;try{el=efp(d,x,y)}catch(e){return}',
    `if(!el||ntype(el)!==1)return;try{if(k===${q(SEAL_PRESS)}){wfocus(w);hfocus(el)}else if(k===${q(SEAL_CLICK)})hclick(el)}catch(e){}};`,
    "function keep(e){stop(e);cancel(e)}on(w,'copy',keep,true);on(w,'cut',keep,true);on(w,'dragstart',keep,true);",
    `function found(el){try{remove(el)}catch(e){}if(!toldFrame){toldFrame=true;send(port,${q(SEAL_FRAME)})}}`,
    'function isEl(n){try{return ntype(n)===1}catch(e){return false}}',
    'function list(l,f){var i,n=nlen(l),a=[];for(i=0;i<n;i++)a[i]=nitem(l,i);for(i=0;i<n;i++)f(a[i])}',
    'function root(r){observe(mo,r,OPT);list(fqsa(r,FR),found);list(fqsa(r,"*"),host)}',
    'function host(el){var r=shadow(el);if(r)root(r)}',
    'function scan(n){if(!isEl(n))return;if(matches(n,FR)){found(n);return}list(qsa(n,FR),found);host(n);list(qsa(n,"*"),host)}',
    'var mo=new MutationObserver(function(rs){var i;for(i=0;i<rs.length;i++){var r=rs[i];',
    `if(target(r)===d&&nlen(removed(r))>0&&!toldReset){toldReset=true;send(port,${q(SEAL_RESET)})}`,
    'list(added(r),scan)}});observe(mo,d,OPT);',
    'var EP=Element.prototype,attach=EP.attachShadow;',
    "if(typeof attach==='function')EP.attachShadow=function(init){var o={},k;for(k in init)o[k]=init[k];o.mode='open';var r=ap(attach,this,[o]);root(r);return r};",
    "function dsd(s){return find(lower(s),'shadowrootmode')>=0}",
    'function guard(o,k,all){var f=o&&o[k];if(typeof f!=="function")return;o[k]=function(){var a=[],i,n=arguments.length;',
    "for(i=0;i<n;i++){a[i]=(all||i===0)?str(arguments[i]):arguments[i];if((all||i===0)&&dsd(a[i]))throw new TypeError('Declarative shadow roots are off in a sealed page.')}",
    'return ap(f,this,a)}}',
    "guard(Document.prototype,'write',true);guard(Document.prototype,'writeln',true);guard(EP,'setHTMLUnsafe');",
    "if(w.ShadowRoot)guard(ShadowRoot.prototype,'setHTMLUnsafe');guard(Document,'parseHTMLUnsafe');",
  ].join('');
  return `<script>(function(){${js}})();</script>`;
}

/** Everything the seal puts in front of the page: our doctype and base, then the policies, then the tripwire. */
export function sealHead(token: string = DEFAULT_TOKEN): string {
  return '<!doctype html><base href="about:srcdoc">'
    + `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(SEAL_CSP)}">`
    + `<meta name="referrer" content="${SEAL_REFERRER}">`
    + '<meta http-equiv="x-dns-prefetch-control" content="off">'
    + sealGuard(token);
}

/** Text made safe for HTML text and attribute values. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** A Markdown artifact: its text, escaped, in a <pre> on a minimal page (never rendered as HTML). */
export function markdownPage(text: string): string {
  return '<html><head><style>:root{color-scheme:light dark}body{margin:0;padding:16px;background:Canvas;color:CanvasText}'
    + 'pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}'
    + `</style></head><body><pre>${escapeHtml(text)}</pre></body></html>`;
}

/** A leading byte-order mark, whitespace and doctype: the only things the page loses (ours replaces its doctype). */
const LEAD = /^(?:\uFEFF|[\t\n\f\r ])*(?:<!doctype[^>]*>)?/i;

/**
 * The page, sealed. Our doctype and head go at the very start, before every byte of the page, so the policy is in force
 * before the parser meets anything the page wrote: a leading comment the parser ends earlier than a scanner would think
 * (`<!-->`, `--!>`), a byte-order mark or text (either would push a later meta into <body>, where a CSP meta is ignored), a
 * <base>, a meta refresh or a script. The page's own doctype, if it starts with one, is dropped (a doctype ends at its first
 * `>` for the parser too) and ours (standards mode, as claude.ai's own page skeleton gives) takes its place; one after a
 * leading comment stays and the parser ignores it. The page's <html>/<head> tags then merge into ours, as parsers do.
 */
export function sealPage(html: string, kind: 'html' | 'md', opts: { token?: string } = {}): string {
  const page = kind === 'md' ? markdownPage(html) : noDeclarativeShadow(html.replace(LEAD, ''));
  return sealHead(opts.token) + page;
}

/**
 * Declarative shadow roots off: `shadowrootmode` renamed wherever it appears. A closed one (<template
 * shadowrootmode="closed">) would hide a frame inside it from the tripwire. An attribute name can't be escaped or
 * encoded, so this catches every one the parser could see; the template then stays an ordinary, inert template.
 */
export function noDeclarativeShadow(html: string): string {
  return html.replace(/shadowrootmode/gi, 'data-sealed-shadowrootmode');
}

/** A fresh random token for one shown page. */
export function newSealToken(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
