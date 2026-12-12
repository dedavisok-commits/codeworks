/**
 * The sealed frame the Flowchart window's Picture draws in. A diagram file is
 * untrusted text: a repo, a student's project, or something Claude was tricked into writing. Mermaid measures a label by
 * putting it in the page before any sanitiser can see it, so cleaning the text or the finished SVG can't stop a fetch.
 * Mermaid therefore runs inside the frame, text and all, and the seal holds whatever a file spells:
 *
 * - `sandbox="allow-scripts"` and never allow-same-origin: an opaque origin with no cookies, storage or CodeWorks page;
 * - a CSP written first in the document (and on the frame's `csp` attribute): nothing leaves. No connections, no fonts or
 *   styles from elsewhere, images only from `data:`;
 * - scripts only by hash: mermaid's bundle and the small script below. An `onerror` that got past mermaid's own sanitiser
 *   doesn't run;
 * - the page talks to CodeWorks only by postMessage, and CodeWorks takes nothing from it but a status and a message it
 *   shows as text. The SVG never enters CodeWorks' own page.
 */

export const PICTURE_SANDBOX = 'allow-scripts';
export const PICTURE_ALLOW = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; fullscreen 'none'";

export interface DrawJob { type: 'draw'; id: number; text: string; theme: 'dark' | 'light' }
export type FrameMessage =
  | { type: 'ready' }
  | { type: 'drawn'; id: number }
  | { type: 'failed'; id: number; message: string };

/** What the frame accepts from a page: exact shapes only. Everything else from it is dropped. */
export function readFrameMessage(data: unknown): FrameMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.type === 'ready') return { type: 'ready' };
  if (m.type === 'drawn' && typeof m.id === 'number') return { type: 'drawn', id: m.id };
  if (m.type === 'failed' && typeof m.id === 'number' && typeof m.message === 'string') return { type: 'failed', id: m.id, message: m.message.slice(0, 2000) };
  return null;
}

/** The script that runs in the frame beside mermaid's own bundle. Plain JavaScript, kept as text: its hash goes in the CSP. */
export const FRAME_SCRIPT = `(function () {
  var SECURE = ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'themeCSS', 'fontFamily', 'altFontFamily', 'themeVariables', 'dompurifyConfig'];
  var out = document.getElementById('out');
  var theme = null, busy = false, next = null, fit = true, n = 0;
  function post(m) { parent.postMessage(m, '*'); }
  function stop(e) { e.preventDefault(); }
  document.addEventListener('click', stop, true);
  document.addEventListener('submit', stop, true);
  function sweep(id) { [id, 'd' + id].forEach(function (x) { var el = document.getElementById(x); if (el && !out.contains(el)) el.remove(); }); }
  function applyFit() {
    var el = out.querySelector('svg');
    if (!el) return;
    el.style.height = 'auto';
    if (fit) { el.style.maxWidth = '100%'; el.style.width = ''; return; }
    var vb = (el.getAttribute('viewBox') || '').split(/[\\s,]+/).map(Number);
    el.style.maxWidth = 'none';
    el.style.width = vb.length === 4 && vb[2] > 0 ? vb[2] + 'px' : 'auto';
  }
  function words(e) { return String((e && (e.message || e.str)) || e || 'unknown problem').replace(/\\s+$/, ''); }
  function draw(job) {
    if (job.theme !== theme) {
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', maxTextSize: 600000, maxEdges: 3000, secure: SECURE, suppressErrorRendering: true, theme: job.theme === 'dark' ? 'dark' : 'default' });
      theme = job.theme;
    }
    n += 1;
    var id = 'cwfc-' + n;
    return mermaid.render(id, job.text).then(function (r) {
      out.innerHTML = r.svg;
      out.querySelectorAll('a').forEach(function (a) { while (a.firstChild) a.parentNode.insertBefore(a.firstChild, a); a.remove(); });
      applyFit();
      post({ type: 'drawn', id: job.id });
    }, function (e) { post({ type: 'failed', id: job.id, message: words(e) }); }).then(function () { sweep(id); });
  }
  function pump() {
    if (busy || !next) return;
    busy = true;
    var job = next;
    next = null;
    draw(job).then(function () { busy = false; pump(); });
  }
  addEventListener('message', function (e) {
    if (e.source !== parent) return;
    var m = e.data || {};
    if (m.type === 'draw') { next = m; pump(); }
    else if (m.type === 'fit') { fit = !!m.fit; applyFit(); }
    else if (m.type === 'clear') { next = null; out.textContent = ''; }
  });
  post({ type: 'ready' });
})();`;

const FRAME_STYLE = 'html,body{margin:0;padding:0;background:transparent}body{padding:8px;box-sizing:border-box}svg{display:block}';

async function sha256(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('this browser page has no secure connection, which the picture needs');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

/** The policy, from the two scripts' hashes: everything off, then what drawing needs. */
export function pictureCsp(scriptHashes: readonly string[]): string {
  const scripts = scriptHashes.map((h) => `'sha256-${h}'`).join(' ');
  return `default-src 'none'; script-src ${scripts}; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'`;
}

/** The whole frame document. The CSP comes first, before anything a browser could act on. */
export function pictureDocument(mermaidSource: string, csp: string): string {
  const attr = csp.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${attr}"><meta charset="utf-8"><style>${FRAME_STYLE}</style></head>`
    + `<body><div id="out" data-testid="picture-svg"></div><script>${mermaidSource}</script><script>${FRAME_SCRIPT}</script></body></html>`;
}

export interface PictureFrame { srcDoc: string; csp: string }
let built: Promise<PictureFrame> | null = null;

/** The frame document, built once a page (mermaid's bundle is 3.5 MB of text and only the Picture needs it). */
export function pictureFrame(): Promise<PictureFrame> {
  if (!built) {
    const p = (async () => {
      const { default: raw } = await import('mermaid/dist/mermaid.min.js?raw');
      const source = raw.replace(/<\/script/gi, '<\\/script');
      const csp = pictureCsp([await sha256(source), await sha256(FRAME_SCRIPT)]);
      return { srcDoc: pictureDocument(source, csp), csp };
    })();
    p.catch(() => { if (built === p) built = null; });
    built = p;
  }
  return built;
}
