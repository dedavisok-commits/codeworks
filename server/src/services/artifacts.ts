import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';
import { mimeOf, type AssembleFile } from '../lib/artifactAssemble.js';
import { scanHtml } from '../lib/htmlScan.js';

/**
 * The Artifacts window's store: every artifact a project's sessions published (the codeworks-bridge mod posts each
 * publish to /api/mod/artifacts/publish; services/artifactBackfill.ts adds the older ones from the transcripts), kept
 * per project in <project>/.codeworks/artifacts/<id>/:
 *
 *   artifact.json          the record (ArtifactRecord below)
 *   v<n>/page.html|page.md the page of version n, when that version brought one
 *   v<n>/files/<path>      the supporting files that version brought
 *
 * claude.ai keeps the files a publish leaves out, so a version's page and files carry forward from the version before:
 * the record points at the version that holds the bytes (`from`), and bytes are never copied. Page text, titles,
 * labels and file names come from Claude and are untrusted: they are only ever stored, never run, and a file name is
 * checked as a path before it is used. Nothing here follows a link: every folder made or entered is looked at with
 * lstat first, files are opened without following links and written to a temp file renamed into place, with
 * artifact.json last, so a half-written version is never listed.
 */

export const LIMITS = {
  /** The page of one publish. */
  page: 4 * 1024 * 1024,
  /** Supporting files in one publish. */
  files: 100,
  /** One supporting file. */
  file: 4 * 1024 * 1024,
  /** Everything one publish brings (page and files, decoded). */
  publish: 12 * 1024 * 1024,
  /** Everything one project keeps. */
  project: 2 * 1024 * 1024 * 1024,
  /** The most bytes one assembled view reads from the store (files past it show as missing). */
  read: 64 * 1024 * 1024,
  /** Versions one artifact keeps (a publish past it is refused). */
  versions: 500,
  /** Skipped-file notes one version keeps. */
  skipped: 50,
  /** One artifact's record (artifact.json); a version that would take it past this is refused. */
  record: 16 * 1024 * 1024,
};
/** The highest version number a record may hold (anything higher is read as damage). */
const MAX_VERSION_N = 1_000_000;
const MAX_PATH_CHARS = 200;
const MAX_PATH_SEGMENTS = 8;

export class StoreError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}

export interface VersionPage { kind: 'html' | 'md'; from: number; bytes: number }
export interface VersionFile { path: string; from: number; bytes: number; contentType: string }
export interface Version {
  n: number;
  at: number;
  sessionId: string;
  sessionName: string;
  toolUseId: string;
  version?: number | string;
  label?: string;
  title?: string;
  source: 'publish' | 'transcript';
  linkOnly: boolean;
  /** Made from one of claude.ai's ready-made types (its page is the type's, so only the link is kept). */
  typed?: boolean;
  page: VersionPage | null;
  files: VersionFile[];
  skipped: Array<{ path: string; why: string }>;
}
export interface ArtifactRecord {
  id: string;
  url: string;
  title: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  seenAt: number;
  versions: Version[];
}
export interface Summary {
  id: string;
  url: string;
  title: string;
  description: string;
  versions: number;
  updatedAt: number;
  createdAt: number;
  isNew: boolean;
  latest: { n: number; at: number; sessionName: string; version?: number | string; linkOnly: boolean; source: 'publish' | 'transcript' };
}

/** What one publish brings. `page` and `files` carry text and bytes; the rest is what the mod saw. */
export interface PublishInput {
  url: string;
  sessionId?: string;
  sessionName?: string;
  toolUseId?: string;
  version?: number | string;
  /** The tool's result title: wins over the page's <title>. */
  title?: string;
  /** The title the tool was called with: only a fallback, after the page's <title> (claude.ai's own order). */
  inputTitle?: string;
  label?: string;
  description?: string;
  page?: { name?: string; text: string } | null;
  files?: Array<{ path: string; data: Buffer; contentType?: string }>;
  removed?: string[];
  skipped?: Array<{ path: string; why: string }>;
  linkOnly?: boolean;
  /** The mod named a page but couldn't read it (over 4 MiB, outside its folders): this version has no page of its own. */
  pageSkipped?: boolean;
  typed?: boolean;
  source?: 'publish' | 'transcript';
  /** claude.ai said nothing changed: no new version is made and the latest one stands. */
  unchanged?: boolean;
  /** When it was published (default now). */
  at?: number;
  /** The page's file name, for the title when nothing better is known (the transcript pass has no page text). */
  fileName?: string;
}
export interface PublishResult { ok: true; id: string; n: number; title: string; duplicate?: boolean; unchanged?: boolean }

// ---------------------------------------------------------------------------------------------------------------------
// Names and text

const URL_RE = /^https:\/\/claude\.ai\/(artifact|code\/artifact)\/([A-Za-z0-9_-]{6,64})\/?$/;
export const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

/** An artifact's id and canonical address from a claude.ai link (query and hash dropped), or null for anything else. */
export function parseArtifactUrl(raw: unknown): { id: string; url: string } | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  const m = URL_RE.exec(raw.trim().replace(/[?#].*$/s, ''));
  return m ? { id: m[2], url: `https://claude.ai/${m[1]}/${m[2]}` } : null;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * A published path as it is stored (relative, '/'-separated, trimmed of nothing), or null when it is unsafe: empty or
 * absolute, an empty, '.' or '..' segment, a backslash, NUL or control character, over 8 segments or 200 characters.
 */
export function cleanPublishedPath(p: unknown): string | null {
  if (typeof p !== 'string' || !p || p.length > MAX_PATH_CHARS) return null;
  if (p.startsWith('/') || p.includes('\\') || CONTROL.test(p)) return null;
  const segs = p.split('/');
  if (segs.length > MAX_PATH_SEGMENTS) return null;
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return null;
  return p;
}

/** A published path as sent: leading `./` (repeated) dropped, then cleanPublishedPath's checks; null when unsafe. */
export function normalisePublishedPath(p: unknown): string | null {
  if (typeof p !== 'string') return null;
  let s = p;
  while (s.startsWith('./')) s = s.slice(2);
  return cleanPublishedPath(s);
}

/** One line of text: control characters and runs of space become one space, cut to `max`. */
export function oneLine(s: unknown, max: number): string {
  if (typeof s !== 'string') return '';
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g, ' ').trim().slice(0, max);
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
/** Most of a <title> looked at (the title kept is 200 characters). */
const TITLE_SCAN = 64 * 1024;

/**
 * The text of a page's <title>, tags dropped and spaces collapsed, or '' when it has none. The page is hostile, so it is
 * read with the single-pass scanner (lib/htmlScan.ts): linear in the page's length, and a <title> inside a comment or a
 * script is not the page's title.
 */
export function pageTitle(html: string): string {
  let text: string | null = null;
  scanHtml(html, {
    onRawText(name, start, end) {
      if (name !== 'title') return;
      text = html.slice(start, Math.min(end, start + TITLE_SCAN));
      return false;
    },
  });
  if (text === null) return '';
  return oneLine(dropTags(text).replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, (e) => ENTITIES[e] ?? e), 200);
}

/** Text with every <...> replaced by a space, in one pass (a '<' with no '>' after it stays as written). */
function dropTags(s: string): string {
  const out: string[] = [];
  let pos = 0;
  for (;;) {
    const lt = s.indexOf('<', pos);
    if (lt < 0) break;
    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) break; // no '>' after this '<', so none after any later one either
    out.push(s.slice(pos, lt), ' ');
    pos = gt + 1;
  }
  out.push(s.slice(pos));
  return out.join('');
}

// ---------------------------------------------------------------------------------------------------------------------
// Folders and files (never through a link)

const lstatOrNull = (p: string): fs.Stats | null => { try { return fs.lstatSync(p); } catch { return null; } };
const refuse = (what: string) => new StoreError(409, `The folder "${what}" in the artifact store is a link or not a folder, so the artifact was not saved.`);

/** `parent/name` as a folder: made (0700) when missing and `create`, null when missing otherwise; a link or file is refused. */
function ensureDir(parent: string, name: string, create: boolean): string | null {
  const dir = path.join(parent, name);
  let st = lstatOrNull(dir);
  if (!st) {
    if (!create) return null;
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    st = lstatOrNull(dir);
  }
  if (!st || st.isSymbolicLink() || !st.isDirectory()) throw refuse(name);
  return dir;
}

/** Write `data` to `file` through a temp file renamed into place (never through a link). */
export function writeAtomic(file: string, data: Buffer | string, mode = 0o600): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
  try { fs.writeFileSync(fd, data); } catch (e) { fs.closeSync(fd); fs.rmSync(tmp, { force: true }); throw e; }
  fs.closeSync(fd);
  try {
    const st = lstatOrNull(file);
    if (st && !st.isFile()) throw new StoreError(409, 'A name in the artifact store is taken by a folder or link.');
    fs.renameSync(tmp, file);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/** A file read from the store without following a link, every folder on the way looked at first; null when it can't be read. */
function readStored(base: string, rel: string[], max: number): Buffer | null {
  try {
    let cur = base;
    for (const seg of rel.slice(0, -1)) {
      cur = path.join(cur, seg);
      const st = lstatOrNull(cur);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
    }
    const file = path.join(cur, rel[rel.length - 1]);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > max) return null;
      const buf = Buffer.alloc(st.size);
      let got = 0;
      while (got < st.size) { const n = fs.readSync(fd, buf, got, st.size - got, got); if (!n) break; got += n; }
      return got === st.size ? buf : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

/**
 * <project>/.codeworks/artifacts, made when `create`; null when it isn't there. A link anywhere on the way is refused.
 * When `create`, the store also gets a .gitignore holding `*` (when it has none), so saved pages and their files are
 * never committed in a project whose .codeworks folder git doesn't ignore.
 */
function storeDir(project: string, create: boolean): string | null {
  const codeworks = ensureDir(project, '.codeworks', create);
  if (!codeworks) return null;
  const dir = ensureDir(codeworks, 'artifacts', create);
  if (dir && create) {
    keepCodeworksPrivate(codeworks, ['artifacts']);
    const ignore = path.join(dir, '.gitignore');
    // Anything already there (a file of the project's own, or a link) is left as it is.
    if (!lstatOrNull(ignore)) { try { writeAtomic(ignore, '*\n'); } catch { /* a convenience: the store works without it */ } }
  }
  return dir;
}

/** The project's artifact store folder, made when missing (a link anywhere on the way is refused). */
export function ensureStore(project: string): string {
  const store = storeDir(project, true)!;
  return store;
}

// ---------------------------------------------------------------------------------------------------------------------
// Records

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const txt = (v: unknown) => (typeof v === 'string' ? v : '');
const okN = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_VERSION_N;

/**
 * The record read from JSON, plus whether anything in it was malformed (a version entry that isn't one, a bad page, file
 * or skipped note). Reading shows what is valid; writing refuses a damaged record, so a save never drops an entry silently.
 */
function asRecord(raw: unknown, id: string): { rec: ArtifactRecord; damaged: boolean } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.id !== id || !Array.isArray(r.versions)) return null;
  let damaged = false;
  const versions: Version[] = [];
  for (const x of r.versions) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) { damaged = true; continue; }
    const v = x as Record<string, unknown>;
    if (!okN(v.n)) { damaged = true; continue; }
    const rawPage = v.page && typeof v.page === 'object' ? v.page as Record<string, unknown> : null;
    const page: VersionPage | null = rawPage && (rawPage.kind === 'html' || rawPage.kind === 'md') && okN(rawPage.from) ? { kind: rawPage.kind, from: rawPage.from as number, bytes: num(rawPage.bytes) } : null;
    if (v.page != null && !page) damaged = true;
    const list = (a: unknown): unknown[] => { if (Array.isArray(a)) return a; damaged = true; return []; };
    const files = list(v.files).flatMap((f: unknown) => {
      const o = (f ?? {}) as Record<string, unknown>;
      const p = cleanPublishedPath(o.path);
      if (!p || !okN(o.from)) { damaged = true; return []; }
      return [{ path: p, from: o.from as number, bytes: num(o.bytes), contentType: txt(o.contentType) || mimeOf(p) }];
    });
    const skipped = list(v.skipped).flatMap((s: unknown) => {
      const o = (s ?? {}) as Record<string, unknown>;
      if (typeof o.path !== 'string' || typeof o.why !== 'string') { damaged = true; return []; }
      return [{ path: o.path, why: o.why }];
    });
    versions.push({
      n: v.n as number, at: num(v.at), sessionId: txt(v.sessionId), sessionName: txt(v.sessionName), toolUseId: txt(v.toolUseId),
      ...(typeof v.version === 'number' || typeof v.version === 'string' ? { version: v.version } : {}),
      ...(typeof v.label === 'string' ? { label: v.label } : {}),
      ...(typeof v.title === 'string' ? { title: v.title } : {}),
      source: v.source === 'transcript' ? 'transcript' : 'publish', linkOnly: v.linkOnly === true,
      ...(v.typed === true ? { typed: true } : {}),
      page, files, skipped,
    });
  }
  return {
    rec: {
      id, url: txt(r.url), title: txt(r.title) || id, description: txt(r.description),
      createdAt: num(r.createdAt), updatedAt: num(r.updatedAt), seenAt: num(r.seenAt), versions,
    },
    damaged,
  };
}

type Loaded = { state: 'none' } | { state: 'bad' } | { state: 'ok'; rec: ArtifactRecord; damaged: boolean };

/** The record in an artifact's folder: none there, there but unreadable (a link, too big, not JSON, not a record), or read (`damaged` when part of it was malformed). */
function loadRecord(dir: string, id: string): Loaded {
  if (!lstatOrNull(path.join(dir, 'artifact.json'))) return { state: 'none' };
  const buf = readStored(dir, ['artifact.json'], LIMITS.record);
  if (!buf) return { state: 'bad' };
  try {
    const rec = asRecord(JSON.parse(buf.toString('utf8')), id);
    return rec ? { state: 'ok', ...rec } : { state: 'bad' };
  } catch { return { state: 'bad' }; }
}

/** One artifact's record, or null when there is none (or it can't be read). */
export function readRecord(project: string, id: string): ArtifactRecord | null {
  if (!ID_RE.test(id)) return null;
  try {
    const store = storeDir(project, false);
    if (!store) return null;
    const dir = path.join(store, id);
    const st = lstatOrNull(dir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
    const r = loadRecord(dir, id);
    return r.state === 'ok' ? r.rec : null;
  } catch { return null; }
}

/** The highest v<n> folder (or anything else so named) in an artifact's folder, 0 when there is none. */
function highestOnDisk(dir: string): number {
  let max = 0;
  for (const name of fs.readdirSync(dir)) {
    const m = /^v([1-9]\d{0,8})$/.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

const summaryOf = (r: ArtifactRecord): Summary | null => {
  let latest: Version | undefined;
  for (const v of r.versions) if (!latest || v.at > latest.at || (v.at === latest.at && v.n > latest.n)) latest = v;
  if (!latest) return null;
  return {
    id: r.id, url: r.url, title: r.title, description: r.description, versions: r.versions.length, updatedAt: r.updatedAt, createdAt: r.createdAt,
    isNew: r.versions.some((v) => v.source === 'publish' && v.at > r.seenAt),
    latest: { n: latest.n, at: latest.at, sessionName: latest.sessionName, ...(latest.version !== undefined ? { version: latest.version } : {}), linkOnly: latest.linkOnly, source: latest.source },
  };
};

function ids(project: string): string[] {
  try {
    const store = storeDir(project, false);
    if (!store) return [];
    return fs.readdirSync(store, { withFileTypes: true }).filter((e) => e.isDirectory() && ID_RE.test(e.name)).map((e) => e.name);
  } catch { return []; }
}

/** Every artifact of the project, newest first. */
export function listArtifacts(project: string): Summary[] {
  const out: Summary[] = [];
  for (const id of ids(project)) {
    const r = readRecord(project, id);
    const s = r && summaryOf(r);
    if (s) out.push(s);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

/** The record with its versions newest first (the window's item view). */
export function itemOf(project: string, id: string): ArtifactRecord | null {
  const r = readRecord(project, id);
  return r ? { ...r, versions: [...r.versions].sort((a, b) => b.at - a.at || b.n - a.n) } : null;
}

/** What the project's artifacts take on disk, by their records (a page or file counts once, in the version that holds it). */
function storedBytes(project: string): number {
  let total = 0;
  for (const id of ids(project)) {
    const r = readRecord(project, id);
    if (!r) continue;
    for (const v of r.versions) {
      if (v.page && v.page.from === v.n) total += v.page.bytes;
      for (const f of v.files) if (f.from === v.n) total += f.bytes;
    }
  }
  return total;
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing

/**
 * One job at a time per key (a project's artifact): a job starts when the one before has finished, so two publishes never
 * interleave. The store's own work is synchronous today; the queue keeps it right for any step that awaits, and holds the
 * order jobs arrived in.
 */
const queues = new Map<string, Promise<unknown>>();
export function queued<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(() => fn());
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

const pageName = (kind: 'html' | 'md') => (kind === 'md' ? 'page.md' : 'page.html');

/**
 * Save one publish as the artifact's next version. A file that is unsafe, over its cap or past the total, or a page over its
 * cap, is left out with a reason in the version's `skipped` and the rest is saved (at least the link and title always are).
 * Throws StoreError in plain words, nothing kept, only for: a bad address (400), an unreadable or damaged record (409), the
 * version cap or the record's size (413).
 */
export function recordPublish(project: string, input: PublishInput): Promise<PublishResult> {
  const parsed = parseArtifactUrl(input.url);
  if (!parsed) return Promise.reject(new StoreError(400, 'The address is not a claude.ai artifact link, so nothing was saved.'));
  return queued(`${project}\0${parsed.id}`, () => write(project, parsed, input));
}

function write(project: string, parsed: { id: string; url: string }, input: PublishInput): PublishResult {
  const { id, url } = parsed;
  const source = input.source === 'transcript' ? 'transcript' : 'publish';

  const store = storeDir(project, true)!;
  const dir = ensureDir(store, id, true)!;
  keepCodeworksPrivate(path.dirname(store), ['artifacts', id]);

  const now = Date.now();
  const at = Number.isFinite(input.at) && input.at! > 0 ? input.at! : now;
  // A record that is there but can't be read is never taken for a new artifact: that would start again at version 1
  // over the versions already kept. A record with a damaged version entry is refused too: saving it would drop the entry.
  const loaded = loadRecord(dir, id);
  if (loaded.state === 'bad') throw new StoreError(409, "This artifact's saved record can't be read, so the new version was not saved and nothing was changed.");
  if (loaded.state === 'ok' && loaded.damaged) throw new StoreError(409, "This artifact's saved record has a damaged version in it, so the new version was not saved and nothing was changed.");
  const old = loaded.state === 'ok' ? loaded.rec : null;
  const toolUseId = oneLine(input.toolUseId, 100);
  if (toolUseId && old) {
    const dup = old.versions.find((v) => v.toolUseId === toolUseId);
    if (dup) return { ok: true, id, n: dup.n, title: old.title, duplicate: true };
  }
  // The publish changed nothing (claude.ai says so): no new version, the latest one stands.
  if (input.unchanged === true && old && old.versions.length) {
    return { ok: true, id, n: Math.max(...old.versions.map((v) => v.n)), title: old.title, unchanged: true };
  }
  if (old && old.versions.length >= LIMITS.versions) throw new StoreError(413, `This artifact already has ${LIMITS.versions} versions, the most CodeWorks keeps for one, so the new version was not saved.`);

  // The next number is past every version the record knows and every version folder on disk, so no folder is reused.
  const n = Math.max(0, ...(old?.versions ?? []).map((v) => v.n), highestOnDisk(dir)) + 1;
  if (n > MAX_VERSION_N) throw new StoreError(413, 'This artifact has run out of version numbers, so the new version was not saved.');

  // What the version keeps. Whatever is unsafe, over a cap or past the total is left out with a plain reason in
  // `skipped`, and the rest is saved: a publish is never refused whole for one bad thing.
  const skipped = (input.skipped ?? []).map((s) => ({ path: oneLine(s.path, MAX_PATH_CHARS), why: oneLine(s.why, 200) })).filter((s) => s.path);
  const note = (p: unknown, why: string) => { skipped.push({ path: oneLine(p, MAX_PATH_CHARS) || '(no name)', why }); };

  let pageText = input.page && typeof input.page.text === 'string' ? input.page.text : null;
  // A page the mod named but couldn't read counts as sent and not kept: this version has no page of its own, never the one before.
  const pageSent = pageText !== null || input.pageSkipped === true;
  let pageBytes = pageText === null ? 0 : Buffer.byteLength(pageText, 'utf8');
  if (pageText !== null && (pageBytes > LIMITS.page || pageBytes > LIMITS.publish)) {
    note(oneLine(input.page?.name, 200).split('/').pop() || 'page', pageBytes > LIMITS.page ? 'the page is over 4 MB, so it was not kept' : 'the page is over 12 MB, so it was not kept');
    pageText = null;
    pageBytes = 0;
  }

  const removed = new Set((input.removed ?? []).map((p) => normalisePublishedPath(p)).filter((p): p is string => !!p));
  const incoming = new Map<string, { data: Buffer; contentType: string }>();
  const folders = new Set<string>(); // the folders the accepted files need
  const refused = new Set<string>(); // safe paths whose new bytes were not kept (the file carried under the name is not this version's either)
  let total = pageBytes;
  (input.files ?? []).forEach((f, i) => {
    const p = normalisePublishedPath(f.path);
    if (!p) { note(f.path, 'not a safe relative file name, so it was not kept'); return; }
    const skip = (why: string) => { note(p, why); refused.add(p); };
    if (i >= LIMITS.files) return skip(`past the ${LIMITS.files} files one publish keeps, so it was not kept`);
    if (f.data.length > LIMITS.file) return skip('over 4 MB, so it was not kept');
    const prev = incoming.get(p);
    const next = total - (prev?.data.length ?? 0) + f.data.length;
    if (next > LIMITS.publish) return skip('the page and files would pass 12 MB, so it was not kept');
    if (!prev) {
      const segs = p.split('/');
      if (folders.has(p) || segs.slice(0, -1).some((_, k) => incoming.has(segs.slice(0, k + 1).join('/')))) return skip('its name clashes with another file (one is a file where the other needs a folder), so it was not kept');
      segs.slice(0, -1).forEach((_, k) => folders.add(segs.slice(0, k + 1).join('/')));
    }
    const ct = typeof f.contentType === 'string' && /^[A-Za-z0-9][\w.+-]*\/[A-Za-z0-9][\w.+-]*(?:\s*;\s*[\w.-]+=[\w.-]+)*$/.test(f.contentType) && f.contentType.length <= 100 ? f.contentType : mimeOf(p);
    incoming.set(p, { data: f.data, contentType: ct }); // the same path twice: the later one stands
    total = next;
  });

  // What carries forward: the last version that is not a link-only copy from the transcripts.
  const base = source === 'transcript' ? undefined : [...(old?.versions ?? [])].reverse().find((v) => v.source !== 'transcript');
  const files = new Map<string, VersionFile>();
  for (const f of base?.files ?? []) if (!removed.has(f.path) && (!refused.has(f.path) || incoming.has(f.path))) files.set(f.path, f);
  let writeFiles = new Map<string, { data: Buffer; contentType: string }>();
  for (const [p, f] of incoming) {
    if (!files.has(p) && files.size >= LIMITS.files) { note(p, `with the files carried from the version before, past the ${LIMITS.files} files one version keeps, so it was not kept`); continue; }
    writeFiles.set(p, f);
    files.set(p, { path: p, from: n, bytes: f.data.length, contentType: f.contentType });
  }
  const kind: 'html' | 'md' = /\.md$/i.test(input.page?.name ?? '') ? 'md' : 'html';
  let writePage = pageText !== null;
  let linkOnly = input.linkOnly === true || (pageSent && !writePage);

  // The project's space: a version that would pass the cap is kept as a link only, saying so (nothing carried either:
  // the page it would carry is not this version's).
  const bytes = pageBytes + [...writeFiles.values()].reduce((s, f) => s + f.data.length, 0);
  let spaceFull = false;
  if (bytes > 0 && storedBytes(project) + bytes > LIMITS.project) {
    spaceFull = true;
    writePage = false;
    writeFiles = new Map();
    files.clear();
    linkOnly = true;
    skipped.splice(LIMITS.skipped - 1);
    skipped.push({ path: '*', why: 'project artifact space full' });
  } else skipped.splice(LIMITS.skipped);

  // A page that was sent but not kept leaves this version without one, not with the one before.
  const page: VersionPage | null = writePage ? { kind, from: n, bytes: pageBytes } : (pageSent || spaceFull ? null : (base?.page ?? null));

  const given = oneLine(input.title, 200);
  const fromPage = writePage && kind === 'html' ? pageTitle(pageText!) : '';
  const named = given || fromPage || oneLine(input.inputTitle, 200);
  const fileName = oneLine(input.page?.name ?? input.fileName, 200).split('/').pop() ?? '';
  const version: Version = {
    n, at, sessionId: oneLine(input.sessionId, 64), sessionName: oneLine(input.sessionName, 200), toolUseId,
    ...(typeof input.version === 'number' && Number.isFinite(input.version) ? { version: input.version } : typeof input.version === 'string' && oneLine(input.version, 40) ? { version: oneLine(input.version, 40) } : {}),
    ...(oneLine(input.label, 200) ? { label: oneLine(input.label, 200) } : {}),
    ...(named ? { title: named } : {}),
    source, linkOnly, ...(input.typed === true ? { typed: true } : {}), page, files: [...files.values()], skipped,
  };

  const versions = [...(old?.versions ?? []), version];
  const sorted = versions.map((v) => v.at);
  // A title that was given stays until a newer publish gives another; a copy from the transcripts never replaces one.
  const keepOld = old && old.title !== id && (!named || (source === 'transcript' && old.versions.some((v) => v.source === 'publish')));
  const record: ArtifactRecord = {
    id, url,
    title: keepOld ? old!.title : (named || old?.title || fileName || id),
    description: oneLine(input.description, 1000) || old?.description || '',
    createdAt: Math.min(...sorted), updatedAt: Math.max(...sorted),
    seenAt: old ? old.seenAt : (source === 'transcript' ? now : 0),
    versions,
  };

  const json = JSON.stringify(record);
  if (Buffer.byteLength(json, 'utf8') > LIMITS.record) throw new StoreError(413, "This artifact's record would be too big with the new version, so the new version was not saved.");

  // v<n> is past every folder on disk, so it is made new here; only a folder this write made is ever removed.
  const vdir = path.join(dir, `v${n}`);
  let made = false;
  try {
    if (writePage || writeFiles.size) {
      try { fs.mkdirSync(vdir, { mode: 0o700 }); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new StoreError(409, 'Another write made this version at the same moment, so nothing was saved.');
        throw e;
      }
      made = true;
      if (writePage) writeAtomic(path.join(vdir, pageName(kind)), pageText!);
      for (const [p, f] of writeFiles) {
        const segs = p.split('/');
        let cur = ensureDir(vdir, 'files', true)!;
        try { for (const seg of segs.slice(0, -1)) cur = ensureDir(cur, seg, true)!; } catch (e) {
          if (e instanceof StoreError) throw new StoreError(400, `The file names clash ("${p}" needs a folder where another file is), so nothing was saved.`);
          throw e;
        }
        const target = path.join(cur, segs[segs.length - 1]);
        if (path.relative(path.join(vdir, 'files'), target).startsWith('..')) throw new StoreError(400, 'A file name leaves the artifact folder, so nothing was saved.');
        writeAtomic(target, f.data);
      }
    }
    writeAtomic(path.join(dir, 'artifact.json'), json);
  } catch (e) {
    if (made) fs.rmSync(vdir, { recursive: true, force: true });
    if (e instanceof StoreError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    // A file and a folder with the same name in one version (a/b and a/b/c), and the like.
    if (code === 'ENOTDIR' || code === 'EEXIST' || code === 'EISDIR') throw new StoreError(400, 'Two of the file names clash (one is a file where another needs a folder), so nothing was saved.');
    throw e;
  }
  return { ok: true, id, n, title: record.title };
}

/** The window has shown the artifact's new versions: nothing is new until another publish arrives. */
export function markSeen(project: string, id: string): Promise<boolean> {
  return queued(`${project}\0${id}`, () => {
    if (!ID_RE.test(id)) return false;
    const store = storeDir(project, false);
    if (!store) return false;
    const dir = path.join(store, id);
    const st = lstatOrNull(dir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
    const loaded = loadRecord(dir, id);
    if (loaded.state !== 'ok') return false;
    // Saving a record with a damaged version would drop it silently.
    if (loaded.damaged) throw new StoreError(409, "This artifact's saved record has a damaged version in it, so it was not changed.");
    writeAtomic(path.join(dir, 'artifact.json'), JSON.stringify({ ...loaded.rec, seenAt: Date.now() }));
    return true;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading a version

export interface VersionView { kind: 'html' | 'md' | 'none'; text: string; files: AssembleFile[] }

/**
 * Version n as it was: its page text and its files (carried ones included) read from the store. A page or file that
 * can't be read is left out (the page then shows it as missing). Null when the artifact or version isn't there.
 */
export function readVersion(project: string, id: string, n: number): VersionView | null {
  const r = readRecord(project, id);
  const v = r?.versions.find((x) => x.n === n);
  if (!r || !v) return null;
  const dir = path.join(storeDir(project, false)!, id);
  let left = LIMITS.read;
  let text = '';
  let kind: VersionView['kind'] = 'none';
  if (v.page) {
    const buf = readStored(dir, [`v${v.page.from}`, pageName(v.page.kind)], LIMITS.page);
    if (buf) { kind = v.page.kind; text = buf.toString('utf8'); left -= buf.length; }
  }
  const files: AssembleFile[] = [];
  if (kind === 'html') {
    for (const f of v.files) {
      if (f.bytes > left) continue;
      const buf = readStored(dir, [`v${f.from}`, 'files', ...f.path.split('/')], LIMITS.file);
      if (!buf) continue;
      left -= buf.length;
      files.push({ path: f.path, data: buf, contentType: f.contentType });
    }
  }
  return { kind, text, files };
}
