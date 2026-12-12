import { cleanPreviewOrigin } from './edition';

/** Port Apache serves the dev-server preview proxy on. */
export const PREVIEW_PORT = 7444;

/** The preview door's address: on a clean server its own one (GET /api/edition previewOrigin), else https://<host>:7444. */
export function previewOriginFor(host: string): string { return cleanPreviewOrigin() ?? `https://${host}:${PREVIEW_PORT}`; }

/** CodeWorks' own address on a clean server: this page's origin when it is `host`'s (a private door has a port, and behind
 *  an SSH tunnel it is http://localhost:<port>), else https://<host> (the Cloudflare door). */
export function appOriginFor(host: string): string {
  const loc = typeof location !== 'undefined' ? location : null;
  return loc && loc.hostname === host && /^https?:$/.test(loc.protocol) ? loc.origin : `https://${host}`;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1']);

/**
 * Rewrite URLs that point at this machine's loopback (dev servers Claude starts) so they work from a desktop.
 * http://localhost:5173/foo → https://<host>:7444/__cw/port/5173?to=%2Ffoo (the preview proxy sets a cookie and redirects).
 * Other URLs are returned unchanged.
 */
export function rewriteLocalUrl(raw: string, host: string, previewOrigin = previewOriginFor(host)): string {
  let u: URL;
  try { u = new URL(raw); } catch { return raw; }
  if (!LOCAL_HOSTS.has(u.hostname) || !/^https?:$/.test(u.protocol)) return raw;
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  const to = `${u.pathname}${u.search}${u.hash}` || '/';
  // A clean server: the door is a site of its own and takes its port only from a one-time token that CodeWorks' own page
  // asks for (server routes/setup.ts GET /api/preview-open), so the link goes there first, on CodeWorks' own address.
  if (cleanPreviewOrigin()) return `${appOriginFor(host)}/api/preview-open?port=${encodeURIComponent(port)}&to=${encodeURIComponent(to)}`;
  return `${previewOrigin}/__cw/port/${port}?to=${encodeURIComponent(to)}`;
}

/** Open a URL the way Settings says: a new Chrome window (popup features) or a new tab. Always noopener. */
export function openExternal(url: string, mode: 'window' | 'tab') {
  if (mode === 'window') {
    const w = Math.min(1400, screen.availWidth - 80);
    const h = Math.min(1000, screen.availHeight - 80);
    window.open(url, '_blank', `noopener,noreferrer,popup,width=${w},height=${h},left=40,top=40`);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/**
 * The last page any Preview window showed (localStorage, one for the whole browser; web/src/panels/Preview/index.tsx
 * keeps it): its port and path, and `win`, the id of the Preview window it was opened in. Only that window reopens its
 * own page by itself.
 */
export const LAST_PREVIEW = 'cw-preview';

/** Does this address set the preview proxy's port (/__cw/port/<n>, or a clean server's /api/preview-open), which every preview request of the browser then goes to? */
export function switchesPreviewPort(url: string): boolean {
  try { const p = new URL(url).pathname; return /^\/__cw\/port\/[^/]+\/?$/.test(p) || p === '/api/preview-open'; } catch { return false; }
}

/**
 * A page opened through the preview outside a Preview window (a local link clicked in a terminal) moves the browser's one
 * preview cookie (cw_preview_port) to its port, and names no Preview window. So no Preview window may reopen its own page
 * by itself any more: it would move the cookie back to its port, and this page's later requests would go there. The last
 * page shown forgets its window until the owner opens a page in one; the page itself stays, to fill a window's boxes.
 */
export function forgetPreviewWindow(): void {
  try {
    const last = JSON.parse(localStorage.getItem(LAST_PREVIEW) ?? 'null') as Record<string, unknown> | null;
    if (!last || typeof last !== 'object' || !('win' in last)) return;
    delete last.win;
    try { localStorage.setItem(LAST_PREVIEW, JSON.stringify(last)); } catch { localStorage.removeItem(LAST_PREVIEW); }
  } catch { /* unreadable or storage blocked: the Preview window reads no window from it either */ }
}

/**
 * Open a link from outside the Preview window (a terminal) the way Settings says: a local address through the preview
 * proxy (rewriteLocalUrl), and one that sets the preview's port forgets which Preview window opened the last page first.
 */
export function openLink(uri: string, host: string, mode: 'window' | 'tab') {
  const url = rewriteLocalUrl(uri, host);
  if (switchesPreviewPort(url)) forgetPreviewWindow();
  openExternal(url, mode);
}

/**
 * Find file paths in a terminal line. Matches absolute paths (~/projects/x/y.ts) and relative paths with a
 * directory or extension (src/app.ts, ./foo/bar, README.md), with an optional :line[:col] suffix.
 */
export const PATH_RE = /(?<![\w/.:@-])((?:\/|\.{1,2}\/)?(?:[\w@.-]+\/)*[\w@-][\w@.-]*\.[A-Za-z0-9]{1,8}|(?:\/|\.{1,2}\/)(?:[\w@.-]+\/)*[\w@.-]+)(?::(\d+))?(?::\d+)?(?![\w/])/g;

export interface PathHit { text: string; path: string; line?: number; start: number; end: number }

export function findPaths(line: string): PathHit[] {
  const hits: PathHit[] = [];
  PATH_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PATH_RE.exec(line))) {
    const p = m[1];
    // Skip URLs (handled by the web-links addon), version numbers, and bare words like "e.g".
    const before = line.slice(Math.max(0, m.index - 3), m.index);
    if (before.endsWith('://') || /^\d+(\.\d+)+$/.test(p) || /^[\w-]+\.(?:e\.g|i\.e|com|org|net|io|dev)$/i.test(p)) continue;
    if (!p.includes('/') && !/\.(?:[jt]sx?|mjs|cjs|json|md|php|py|css|scss|html|sql|sh|ya?ml|toml|txt|excalidraw|png|jpe?g|svg|go|rs|java|c|h|cpp|vue|svelte|env|lock|ini|conf|log)$/i.test(p)) continue;
    hits.push({ text: m[0], path: p, line: m[2] ? Number(m[2]) : undefined, start: m.index, end: m.index + m[0].length });
  }
  return hits;
}
