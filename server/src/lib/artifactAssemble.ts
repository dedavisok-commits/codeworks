import path from 'node:path';
import { scanHtml } from './htmlScan.js';

/**
 * The Artifacts window shows a published page in a sealed frame that cannot load anything from outside it, so the files
 * the page names (its images, style sheets, scripts, fonts) are put into the page itself as data: addresses. Pure: it
 * takes the page text and the version's stored files, and answers the assembled page and the references it could not
 * fill. Untrusted input in both: nothing here runs or fetches anything.
 *
 * What is rewritten: the src, href, poster and data attributes, the entries of srcset, and url(...) in <style> blocks
 * and style="" attributes. A style sheet's own url(...) references are resolved against that sheet's folder and filled
 * before the sheet is encoded. A reference matches when, with a leading ./ and any ?query or #hash dropped, it names a
 * stored file. Absolute addresses, data: addresses and anything that is not stored stay as written. Limits: ES module
 * imports between stored files and @import rules inside a style sheet are not rewritten.
 *
 * The page is hostile input, so everything here runs in time linear in its length: the page is read with the
 * single-pass scanner in lib/htmlScan.ts (the browser's own idea of tags, attributes, comments and raw text), and CSS
 * url(...) with a hand-written scan that never backs up. The result has a size budget (24 MB unless told otherwise):
 * a reference whose data: address would take the page past it is left as written and listed in `missing`, so a page
 * that names one big file hundreds of times never builds a huge string.
 */
export interface AssembleFile { path: string; data: Buffer; contentType?: string }
export interface Assembled { html: string; missing: string[] }
export interface AssembleOptions {
  /** The most bytes (UTF-8) the assembled page may take (default ASSEMBLE_MAX). */
  maxBytes?: number;
}
/** The default size budget of an assembled page. */
export const ASSEMBLE_MAX = 24 * 1024 * 1024;
/** The most references listed in `missing` (the rest are left out of the list, never out of the page). */
export const MAX_MISSING = 500;

const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
  otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', xml: 'application/xml', wasm: 'application/wasm', pdf: 'application/pdf',
};

/** A file's content type from its name's extension (application/octet-stream when unknown). */
export function mimeOf(file: string): string {
  return TYPES[path.posix.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
}

const TYPE_OK = /^[A-Za-z0-9][\w.+-]*\/[A-Za-z0-9][\w.+-]*(?:\s*;\s*[\w.-]+=[\w.-]+)*$/;
const typeOf = (f: AssembleFile) => (f.contentType && f.contentType.length <= 100 && TYPE_OK.test(f.contentType) ? f.contentType : mimeOf(f.path));

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
/** Segments of letters, digits, _ . - not starting with a dot, joined by single slashes (each '/' ends a segment: linear). */
const PLAIN = /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/;
/** Is this a CSS file (by its content type, else its name)? */
const isCss = (f: AssembleFile) => /^text\/css\b/i.test(typeOf(f)) || /\.css$/i.test(f.path);

/**
 * A reference as a path relative to the folder `base` ('' for the page's own), or null when it is not a local reference
 * (empty, an anchor, an absolute address, a scheme such as data: or https:, a root-absolute path) or climbs out of the
 * version's files.
 */
export function localPath(ref: string, base = ''): string | null {
  // The common case, a plain relative path (no space, query, escape, scheme or dot segment), needs no more work.
  if (PLAIN.test(ref)) return base ? `${base}/${ref}` : ref;
  let r = ref.trim();
  if (!r || r.startsWith('#') || r.startsWith('/') || r.startsWith('\\') || SCHEME.test(r)) return null;
  const cut = r.search(/[?#]/);
  if (cut >= 0) r = r.slice(0, cut);
  if (!r) return null;
  try { r = decodeURIComponent(r); } catch { /* stays as written */ }
  const parts = base ? base.split('/') : [];
  for (const seg of r.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); continue; }
    parts.push(seg);
  }
  return parts.length ? parts.join('/') : null;
}

/** What may still be added to the output, in bytes. */
interface Budget { left: number }

const isWsCode = (c: number) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
const URL_ATTRS = new Set(['src', 'href', 'poster', 'data']);
const WANTED = new Set([...URL_ATTRS, 'srcset', 'imagesrcset', 'style']);
/** The length of a data: address for `n` bytes of type `type`. */
const uriLength = (type: string, n: number) => 5 + type.length + 8 + 4 * Math.ceil(n / 3);
const dirOf = (p: string) => { const d = path.posix.dirname(p); return d === '.' ? '' : d; };

export function assemble(html: string, files: AssembleFile[], opt: AssembleOptions = {}): Assembled {
  const byPath = new Map<string, AssembleFile>();
  for (const f of files) byPath.set(f.path, f);
  const missing: string[] = [];
  const missed = new Set<string>();
  const miss = (p: string) => { if (missing.length >= MAX_MISSING || missed.has(p)) return; missed.add(p); missing.push(p); };
  const encoded = new Map<string, string>();
  const busy = new Set<string>(); // style sheets being encoded now (a sheet that names itself, or two that name each other)

  /**
   * The data: address of a stored file when it is at most `room` characters ('' to leave the reference as written,
   * null when it doesn't fit); a style sheet has its own references filled first, within that room.
   */
  const dataUri = (f: AssembleFile, room: number): string | null => {
    const cached = encoded.get(f.path);
    if (cached !== undefined) return cached.length <= room ? cached : null;
    const type = typeOf(f);
    let bytes = f.data;
    if (isCss(f)) {
      if (busy.has(f.path)) return '';
      const sheetRoom = Math.floor((room - uriLength(type, 0)) / 4) * 3;
      if (f.data.length > sheetRoom) return null;
      busy.add(f.path);
      try {
        bytes = Buffer.from(inlineCss(f.data.toString('utf8'), dirOf(f.path), { left: sheetRoom - f.data.length }), 'utf8');
      } finally { busy.delete(f.path); }
    }
    if (uriLength(type, bytes.length) > room) return null;
    const uri = `data:${type};base64,${bytes.toString('base64')}`;
    encoded.set(f.path, uri);
    return uri;
  };

  /** One reference: its replacement (charged to the budget), or null to leave it as written. */
  const fill = (ref: string, base: string, budget: Budget): string | null => {
    const p = localPath(ref, base);
    if (!p) return null;
    const f = byPath.get(p);
    if (!f) { miss(p); return null; }
    const own = Buffer.byteLength(ref, 'utf8');
    const uri = dataUri(f, budget.left + own);
    if (uri === null) { miss(p); return null; } // past the size budget
    if (!uri) return null;
    budget.left -= uri.length - own;
    return uri;
  };

  /** url(...) in CSS text, quoted or not, filled; one pass that never backs up. */
  function inlineCss(css: string, base: string, budget: Budget): string {
    const n = css.length;
    // The next index of a character at or after `at`, remembered: the scan only moves forward, so a search is never repeated.
    const found = new Map<string, { from: number; at: number }>();
    const nextOf = (ch: string, at: number): number => {
      const m = found.get(ch);
      if (m && m.from <= at && (m.at < 0 || at <= m.at)) return m.at;
      const r = css.indexOf(ch, at);
      found.set(ch, { from: at, at: r });
      return r;
    };
    let wsFrom = -1, wsTo = -1;
    const skipWs = (at: number): number => {
      if (at >= wsFrom && at <= wsTo) return wsTo;
      let k = at;
      while (k < n && isWsCode(css.charCodeAt(k))) k++;
      wsFrom = at; wsTo = k;
      return k;
    };
    const out: string[] = [];
    let pos = 0;
    let from = 0;
    for (;;) {
      const paren = css.indexOf('(', from);
      if (paren < 0) break;
      from = paren + 1;
      if (paren < 3) continue;
      const u = css.charCodeAt(paren - 3) | 32, r = css.charCodeAt(paren - 2) | 32, l = css.charCodeAt(paren - 1) | 32;
      if (u !== 117 || r !== 114 || l !== 108) continue; // 'url', any case
      let j = skipWs(paren + 1);
      let ref: string;
      const q = css[j];
      if (q === '"' || q === "'") {
        const e = nextOf(q, j + 1);
        if (e < 0) continue;
        ref = css.slice(j + 1, e);
        j = skipWs(e + 1);
      } else {
        let k = j;
        while (k < n) {
          const c = css.charCodeAt(k);
          if (c === 41 || c === 40 || c === 34 || c === 39 || isWsCode(c)) break; // ) ( " '
          k++;
        }
        ref = css.slice(j, k);
        j = skipWs(k);
      }
      if (css.charCodeAt(j) !== 41) continue;
      const close = j + 1;
      from = close;
      const uri = fill(ref, base, budget);
      if (!uri) continue;
      out.push(css.slice(pos, paren - 3), `url(${uri})`);
      pos = close;
    }
    if (!out.length) return css;
    out.push(css.slice(pos));
    return out.join('');
  }

  /** The entries of a srcset filled; a descriptor (1x, 640w) is not a reference: only a token that starts an entry is. */
  const inlineSrcset = (value: string, budget: Budget): string => {
    const n = value.length;
    const out: string[] = [];
    let pos = 0;
    let i = 0;
    let entry = true;
    while (i < n) {
      const c = value.charCodeAt(i);
      if (isWsCode(c)) { i++; continue; }
      if (c === 44) { entry = true; i++; continue; } // ','
      let k = i;
      const dataUrl = value.startsWith('data:', i);
      while (k < n) {
        const d = value.charCodeAt(k);
        if (isWsCode(d) || (!dataUrl && d === 44)) break;
        k++;
      }
      if (entry) {
        const uri = fill(value.slice(i, k), '', budget);
        if (uri) { out.push(value.slice(pos, i), uri); pos = k; }
      }
      entry = false;
      i = k;
    }
    if (!out.length) return value;
    out.push(value.slice(pos));
    return out.join('');
  };

  const budget: Budget = { left: (opt.maxBytes ?? ASSEMBLE_MAX) - Buffer.byteLength(html, 'utf8') };
  const out: string[] = [];
  let pos = 0;
  const put = (start: number, end: number, text: string) => { out.push(html.slice(pos, start), text); pos = end; };
  scanHtml(html, {
    attrs: WANTED,
    onTag(_name, _start, _end, attrs) {
      for (const a of attrs) {
        const value = html.slice(a.valueStart, a.valueEnd);
        let next: string;
        if (URL_ATTRS.has(a.name)) next = fill(value, '', budget) ?? value;
        else if (a.name === 'srcset' || a.name === 'imagesrcset') next = inlineSrcset(value, budget);
        else next = inlineCss(value, '', budget);
        if (next === value) continue;
        if (a.quote) { put(a.valueStart, a.valueEnd, next); continue; }
        // An unquoted value is quoted now (a data: address is long); the quote it doesn't hold.
        const q = !next.includes('"') ? '"' : !next.includes("'") ? "'" : '';
        if (!q || budget.left < 2) continue;
        budget.left -= 2;
        put(a.valueStart, a.valueEnd, `${q}${next}${q}`);
      }
    },
    onRawText(name, start, end) {
      if (name !== 'style') return;
      const css = html.slice(start, end);
      const next = inlineCss(css, '', budget);
      if (next !== css) put(start, end, next);
    },
  });
  if (!out.length) return { html, missing };
  out.push(html.slice(pos));
  return { html: out.join(''), missing };
}
