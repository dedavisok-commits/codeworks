import fs from 'node:fs';
import path from 'node:path';
import { validatePort } from './previewProxy.js';

/**
 * Before / after: a picture of the whole window before a change and the same
 * picture after it, so small changes in spacing, colour or alignment can be judged side by side instead of from memory.
 *
 * Pictures are taken by CodeWorks' own browser (services/browser.ts): for a Browser window, exactly what its tab shows
 * (BrowserHub.windowShot, and BrowserHub.afterShot after Claude's turn); for a Preview window, its page opened afresh in a
 * borrowed page of the same browser, the size of the Preview window. Both are saved in the session's uploads folder,
 * so 'Not yet' can hand Claude their paths. The comparing itself happens in the web app (web/src/win/parts/beforeAfter.ts).
 *
 * What is kept here is one comparison per window (`${session}:${window}`), in memory: the newest before picture and the
 * after picture taken since. A restart forgets them; the files stay in the uploads folder.
 *
 * Every Pick takes a whole-window picture, so the files are kept in check: each window keeps its newest KEEP_PER_WINDOW
 * before pictures and newest KEEP_PER_WINDOW after pictures, and older ones are deleted; and each uploads folder keeps
 * at most KEEP_PER_FOLDER of each (for the pictures of windows a restart forgot). A picture a window's comparison still
 * shows is never deleted. Only files CodeWorks named itself (before-/after- and the time, .png) are ever touched.
 */

/** One picture: its file, the page it shows, when, its size in CSS pixels, and (Browser window) where the page was scrolled. */
export interface Snap { path: string; url: string; title: string; at: number; width: number; height: number; scroll: { x: number; y: number } }

/** What a Preview window's pictures open: the port and path it showed, at the size it had. */
export interface PreviewTarget { port: number; path: string; width: number; height: number }

export interface Compare {
  key: string;
  sessionId: string;
  /** 'browser': a Browser window's tab; 'preview': a Preview window's page. */
  kind: 'browser' | 'preview';
  /** 'pick': taken when picks went to Claude; 'snap': the owner pressed Snap before. */
  from: 'pick' | 'snap';
  before: Snap;
  after: Snap | null;
  target?: PreviewTarget;
}

/** What the web app gets: the same, without the window key. */
export type CompareSummary = Omit<Compare, 'key'>;
export const summary = (c: Compare | undefined | null): CompareSummary | null => {
  if (!c) return null;
  const { key: _key, ...rest } = c;
  return rest;
};

/** At most this many windows keep a comparison; the one used longest ago goes first. */
export const MAX_COMPARES = 16;
/** Before pictures, and after pictures, each window keeps on disk: the newest ones (a Pick's older ones go). */
export const KEEP_PER_WINDOW = 3;
/** Before pictures, and after pictures, one uploads folder keeps at most (the newest). */
export const KEEP_PER_FOLDER = 24;

/** A picture's file name as saveShot makes it: before-2026-10-13-14-05-09.png, after-…-1.png. */
const SHOT_NAME = /^(before|after)-\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d(?:-\d{1,6})?\.png$/;
const SHOT_NAME_PARTS = /^(?:before|after)-(\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d)(?:-(\d{1,6}))?\.png$/;

/** Delete a picture CodeWorks saved: only a plain file (never a link) with a name saveShot gives. */
function removeShot(file: string): boolean {
  if (!SHOT_NAME.test(path.basename(file))) return false;
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    fs.unlinkSync(file);
    return true;
  } catch { return false; }
}

export class Compares {
  private m = new Map<string, Compare>();
  /** Each window's pictures on disk, oldest first (kept after its comparison ends, so a later Pick still prunes them). */
  private files = new Map<string, { before: string[]; after: string[] }>();
  constructor(private max = MAX_COMPARES) {}
  get(key: string): Compare | undefined { return this.m.get(key); }
  /** A new before picture: the comparison starts again (any after picture of the old one is dropped). */
  start(c: Omit<Compare, 'after'>): Compare {
    const full: Compare = { ...c, after: null };
    this.m.delete(c.key);
    this.m.set(c.key, full);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
    this.keep(c.key, 'before', c.before.path);
    return full;
  }
  /** The after picture (a newer one replaces it). Null when the window has no before picture. */
  setAfter(key: string, after: Snap): Compare | null {
    const c = this.m.get(key);
    if (!c) return null;
    c.after = after;
    this.m.delete(key);
    this.m.set(key, c);
    this.keep(key, 'after', after.path);
    return c;
  }
  clear(key: string): boolean { return this.m.delete(key); }
  get size() { return this.m.size; }

  /** Every picture a comparison shows now: these are never deleted. */
  inUse(): Set<string> {
    const out = new Set<string>();
    for (const c of this.m.values()) { out.add(c.before.path); if (c.after) out.add(c.after.path); }
    return out;
  }

  /** A window saved a picture: past its newest KEEP_PER_WINDOW of that kind, the oldest files go. */
  private keep(key: string, which: 'before' | 'after', file: string) {
    const f = this.files.get(key) ?? { before: [], after: [] };
    this.files.delete(key);
    this.files.set(key, f);
    const list = f[which].filter((p) => p !== file);
    list.push(file);
    const used = this.inUse();
    while (list.length > KEEP_PER_WINDOW) {
      const i = list.findIndex((p) => !used.has(p));
      if (i < 0 || i >= list.length - 1) break;
      removeShot(list[i]);
      list.splice(i, 1);
    }
    f[which] = list;
    // Windows not heard from in a long while: forgotten here (the folder's own limit still covers their files).
    while (this.files.size > this.max * 4) this.files.delete(this.files.keys().next().value as string);
  }
}

/** The one store of this process. */
export const compares = new Compares();

/** A PNG's size from its header (IHDR), or null when it isn't a PNG. */
export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** World time (UTC) for file names, like the Browser window's other pictures: 2026-10-13-14-05-09. */
export const fileStamp = (at = Date.now()) => new Date(at).toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');

/**
 * Save a picture in `dir` (the session's uploads) as before-<time>.png or after-<time>.png, never over another file and
 * never through a link someone left there ('wx'). Then the folder keeps only its newest KEEP_PER_FOLDER pictures of
 * that kind (pruneFolder).
 */
export function saveShot(dir: string, which: 'before' | 'after', png: Buffer, at = Date.now(), store: Compares = compares): string {
  const base = `${which}-${fileStamp(at)}`;
  let dest = path.join(dir, `${base}.png`);
  for (let n = 1; fs.existsSync(dest); n++) dest = path.join(dir, `${base}-${n}.png`);
  fs.writeFileSync(dest, png, { flag: 'wx', mode: 0o644 });
  pruneFolder(dir, which, new Set([dest, ...store.inUse()]));
  return dest;
}

/**
 * The folder's before (or after) pictures past its newest KEEP_PER_FOLDER are deleted, newest by the time in their name;
 * `keep` (the one just saved, and every picture a comparison shows) never is. Returns how many went.
 */
export function pruneFolder(dir: string, which: 'before' | 'after', keep: ReadonlySet<string>, limit = KEEP_PER_FOLDER): number {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  // Newest first: the time in the name sorts as text; then "-2" (a third picture in the same second) before "-1" before none.
  const parts = (n: string) => { const m = SHOT_NAME_PARTS.exec(n); return m ? { at: m[1], n: Number(m[2] ?? 0) } : { at: '', n: 0 }; };
  const mine = names.filter((n) => SHOT_NAME.test(n) && n.startsWith(`${which}-`)).sort((a, b) => {
    const x = parts(a); const y = parts(b);
    return x.at === y.at ? y.n - x.n : x.at < y.at ? 1 : -1;
  });
  let gone = 0;
  for (const n of mine.slice(limit)) {
    const file = path.join(dir, n);
    if (!keep.has(file) && removeShot(file)) gone++;
  }
  return gone;
}

/** CodeWorks' own ports (the Browser window refuses them too: services/browser.ts isCodeWorksAddress). */
const CW_PORT = (p: number) => (p >= 7600 && p <= 7699) || p === 7443 || p === 7444;

/**
 * What a Preview window's Snap before asks for, checked: a port the Preview itself would show (previewProxy's
 * validatePort: from 1024 up, not 7600-7699, not a service on its deny list such as MariaDB's 3306 or OpenClaw's
 * gateway on 18789) and not CodeWorks' own 7443/7444, so Snap before refuses exactly what the Preview refuses; a path
 * that starts with "/" and has no control characters; and a size within the Browser window's own limits (200 to 8000
 * by 150 to 4000 CSS pixels). Null otherwise.
 */
export function previewTarget(b: { port?: unknown; path?: unknown; width?: unknown; height?: unknown }): PreviewTarget | null {
  const port = validatePort(b.port);
  if (port === null || CW_PORT(port)) return null;
  const p = typeof b.path === 'string' && b.path ? b.path : '/';
  if (!p.startsWith('/') || p.startsWith('//') || p.length > 2000 || /[\u0000-\u001f\u007f\s]/.test(p)) return null;
  const size = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v))) : d);
  return { port, path: p, width: size(b.width, 200, 8000, 1280), height: size(b.height, 150, 4000, 800) };
}

export const previewAddress = (t: PreviewTarget) => `http://localhost:${t.port}${t.path}`;
