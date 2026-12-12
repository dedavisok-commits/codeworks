import crypto from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Page } from 'playwright-core';
import type { Ctx } from '../../ctx.js';
import { browsers } from '../../services/browser.js';
import { consoleJobs } from '../../services/consoleJobs.js';
import { maskLabel, stripQueries } from '../work-journal/record.js';
import { appendLine, pendingDir, readOwn, writeMeta, writeNew } from './store.js';

/**
 * The Proof packet's recorder. One rule decides what is kept, for the recording and for "Take a picture now" alike:
 *
 *   a frame is kept only when a password check that STARTED AFTER the frame was taken came back clean, and the page is not marked
 *   (a page is marked by a password field seen, or a check that couldn't be sure, until a new document loads and a clean
 *   check that started after that load comes back).
 *
 * So frames wait in memory (a few per window) and are written only once a later check clears them. The check runs on every
 * frame of an open Browser window, at most once a second, whether or not anything is being recorded, so "it has shown one"
 * builds up (a page CodeWorks first sees part-way through its life counts as having shown one until it loads a new document,
 * and an address where one was seen counts again when Back or Forward brings it back from the browser's cache): it looks in every frame of the page (cross-origin ones included) through Playwright's own locators (Playwright's
 * world, which the page can't change; open shadow DOM seen) for an input of type password, or one whose autocomplete names a
 * password or a one-time code. A field seen once marks the page until a new document loads and a later check is clean (a "show password" toggle that
 * turns the field into plain text changes nothing); any navigation, a same-document one (pushState, a hash) included, throws
 * away the frames waiting and the check under way. A check that can't be sure (a frame that fails to answer, a frame that went
 * away during it, no answer in CHECK_TIMEOUT_MS) counts as "may hold a field": the page is
 * marked exactly as a found field is (one function, markPage). A marked page stays marked until a new document loads AND a
 * clean check that started after that load comes back; until then no frame or picture of it is kept. Password fields inside
 * a closed shadow root can't be seen by anything outside the page's own code.
 *
 * Also never kept: a developer console that shows keys,
 * anything that isn't an http(s) page, and a console job's tab (the Browser hub never hands those out). Addresses are written
 * without query, fragment or login, and masked. Pictures can't be masked like text: the packet's "what is inside" list leaves
 * them out, and nothing leaves the server on its own.
 */

export const MAX_FRAMES = 300;
export const MAX_BYTES = 40 * 1024 * 1024;
export const MAX_PICTURES = 50;
export const FRAME_GAP_MS = 500;
export const CHECK_GAP_MS = 1000;
/** A check that hasn't answered in this long can't be sure (the frames before it are dropped). */
export const CHECK_TIMEOUT_MS = 5000;
/** An address longer than this is never looked at, nor kept. */
const URL_MAX = 16 * 1024;
/** Addresses remembered per page as "a field was seen here", at most. */
const MARKED_ADDRESSES = 500;
/** Frames waiting for their check, per window, at most. */
const WAITING = 8;
/** What counts as a password field. */
export const SECRET_FIELDS = 'input[type=password i], input[autocomplete~="current-password" i], input[autocomplete~="new-password" i], input[autocomplete~="one-time-code" i]';
/** Developer consoles that show keys in plain text (besides the console helper's own sites, read from its settings). */
const KEY_CONSOLES = [
  'console.cloud.google.com', 'console.firebase.google.com', 'aistudio.google.com', 'play.google.com', 'console.anthropic.com', 'platform.claude.com',
  'platform.openai.com', 'console.x.ai', 'dash.cloudflare.com', 'console.aws.amazon.com', 'portal.azure.com', 'cloud.digitalocean.com', 'github.com',
];

export interface Recording { on: boolean; frames: number; bytes: number; full?: string; skipped?: string }
interface State extends Recording { lastAt: number; next: number }
/** `at`: when the frame was taken, on the steady clock (every comparison); `wall`: the same moment as a date (written down). */
interface Waiting { key: string; frame: Buffer; at: number; wall: number; url: string; record: boolean }
/**
 * `markedAt`: SHA-256 digests of the addresses (no query or fragment) where a field was seen (or a check couldn't be sure),
 * so a site can't fill memory with long addresses; `full`: that list reached MARKED_ADDRESSES, so every main-frame navigation
 * marks the page (only a new document and a clean check after it clear that); `why`: what marked it; `clearable`: a new
 * document has loaded since the page was marked, so a clean check that started after that load clears it.
 */
interface PageState { marked: boolean; why?: string; clearable: boolean; nav: number; checking: boolean; lastCheck: number; waiting: Waiting[]; markedAt: Set<string>; full: boolean }

const sessions = new Map<string, State>();
const pages = new WeakMap<Page, PageState>();
/** The newest frame of each Browser window, for "Take a picture now" (which checks its page when pressed), by window key. */
const newest = new Map<string, { frame: Buffer; url: string; at: number; wall: number; page: Page; nav: number }>();

export const recordingOf = (session: string): Recording => {
  const s = sessions.get(session);
  return s ? { on: s.on, frames: s.frames, bytes: s.bytes, ...(s.full ? { full: s.full } : {}), ...(s.skipped ? { skipped: s.skipped } : {}) } : { on: false, frames: 0, bytes: 0 };
};

/** What a session's recording folder already holds (after a restart): frames, bytes, and the next frame number. */
function counted(session: string): { frames: number; bytes: number; next: number } {
  const raw = readOwn(path.join(pendingDir(session), 'frames.jsonl'), 4 * 1024 * 1024);
  let frames = 0, bytes = 0, max = 0;
  for (const l of (raw?.toString('utf8') ?? '').split('\n')) {
    try {
      const o = JSON.parse(l) as { n?: string; size?: number };
      if (!o.n || !/^\d{6}$/.test(o.n)) continue;
      frames++;
      bytes += Number(o.size) || 0;
      max = Math.max(max, Number(o.n));
    } catch { /* not a line */ }
  }
  return { frames, bytes, next: max + 1 };
}

/** Turn a session's recording on or off; `project` is written beside it (so Delete project finds it). */
export function setRecording(session: string, on: boolean, project?: string): Recording {
  const had = sessions.get(session);
  // Counted from the folder, so a CodeWorks restart neither overwrites frames nor resets the limits.
  const c = counted(session);
  if (on && project) writeMeta(session, project);
  sessions.set(session, { on, frames: c.frames, bytes: c.bytes, next: c.next, lastAt: 0, ...(had?.full && on ? { full: had.full } : {}) });
  return recordingOf(session);
}

/** Tests: forget every recording in memory, as a restart does (the folders stay). */
export function forgetRecordingsForTests(): void { sessions.clear(); }

/** The recording was used for a packet (or thrown away): start again from nothing. */
export function resetRecording(session: string): void {
  if (sessions.has(session)) sessions.set(session, { on: false, frames: 0, bytes: 0, next: 1, lastAt: 0 });
}

/** A page's address, or null when the page is gone. */
const urlOf = (page: Page): string | null => { try { return page.url(); } catch { return null; } };

const SEEN_HERE = 'a password field was seen at this address';
const SHOWN = 'the page has shown a password field';
const UNSURE = 'the page could not be checked for a password field, so it counts as having shown one';
const NEW_DOC = 'the page has loaded a new document and is being checked';
const TOO_LONG = 'the page\'s address is too long to check';
const TOO_MANY = 'password fields were seen at too many addresses on this page: each change of address needs a new page load and a check';
/** An address without its query or fragment, as a SHA-256 digest; null when it is too long to look at (never kept anyway). */
const addressKey = (url: string): string | null => {
  if (url.length > URL_MAX) return null;
  const i = url.search(/[?#]/);
  return crypto.createHash('sha256').update(i < 0 ? url : url.slice(0, i)).digest('base64');
};

/**
 * The page's state, watching it for navigations the first time it is seen. `fresh`: the Browser hub has just made the page
 * (nothing shown yet); a page first seen part-way through its life counts as marked until it loads a new document.
 */
function stateOf(page: Page, fresh = false): PageState {
  let st = pages.get(page);
  if (st) return st;
  st = fresh ? { marked: false, clearable: false, nav: 0, checking: false, lastCheck: 0, waiting: [], markedAt: new Set(), full: false }
    : { marked: true, why: 'the page was open before CodeWorks watched it: reload it to record it', clearable: false, nav: 0, checking: false, lastCheck: 0, waiting: [], markedAt: new Set(), full: false };
  pages.set(page, st);
  const s = st;
  try {
    // Any navigation of the main frame (same-document ones, and Back or Forward from the browser's cache, which loads no new
    // document): the waiting frames and the check under way are void, and an address where a field was seen is marked again.
    page.on('framenavigated', (f) => {
      try {
        if (f !== page.mainFrame()) return;
        s.nav++;
        s.waiting = [];
        // With the list full, any navigation counts as one to a marked address (a new document's own load then makes it
        // clearable; a Back or Forward from the cache, with no load, stays marked).
        // Every address a marked page goes to (before a new document's load makes it clearable) is remembered too: a field
        // shown there may come back from the cache.
        const u = urlOf(page);
        const held = s.marked && !s.clearable; // still marked: it stays so, for its own reason
        if (held) remember(s, u);
        const k = u === null ? null : addressKey(u);
        if (s.full || k === null || s.markedAt.has(k)) {
          if (!held) s.why = s.full ? TOO_MANY : k === null ? TOO_LONG : SEEN_HERE;
          s.marked = true;
          s.clearable = false;
        }
      } catch { /* gone */ }
    });
    // A new document: only that lets "it has shown a password field" be cleared, by the next clean check (one that starts
    // after this load: the nav count voids any check under way).
    page.on('domcontentloaded', () => { s.nav++; s.waiting = []; if (s.marked) { s.clearable = true; s.why = NEW_DOC; } });
  } catch { s.marked = true; s.why = 'the page can\'t be watched'; } // never trusted
  return st;
}

/** The Browser hub made a page: watched from its start. */
export const watchPage = (page: Page): void => { stateOf(page, true); };

/**
 * Ask the page, in every frame, through Playwright's locators: a field seen, none anywhere, or not sure. Not sure: a frame's
 * count failed (a frame that went away during the check included: it may have shown a field until then), or no answer in
 * CHECK_TIMEOUT_MS.
 */
type Answer = 'field' | 'clean' | 'unsure';
async function askPage(page: Page): Promise<Answer> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Answer>((resolve) => { timer = setTimeout(() => resolve('unsure'), CHECK_TIMEOUT_MS); timer.unref?.(); });
  try {
    const asked = Promise.all(page.frames().map((f) => f.locator(SECRET_FIELDS).count().catch(() => -1)))
      .then((counts): Answer => (counts.some((n) => n > 0) ? 'field' : counts.some((n) => n < 0) ? 'unsure' : 'clean'), (): Answer => 'unsure');
    return await Promise.race([asked, late]);
  } catch { return 'unsure'; } finally { clearTimeout(timer); }
}

/**
 * A field was found, or a check couldn't be sure (the same thing): the page is marked until a new document and a clean check
 * after it, and so is the address it is at; the frames waiting and the page's newest pictures go.
 */
function markPage(page: Page, st: PageState, why: string, url: string | null = urlOf(page)): void {
  // The address the check started at, and the one the page is at now (a route change while it was out).
  remember(st, url);
  remember(st, urlOf(page));
  st.marked = true;
  st.why = why;
  st.clearable = false;
  st.waiting = [];
  for (const [k, n] of newest) if (n.page === page) newest.delete(k);
}

/** Remember an address as one where the page was marked; past MARKED_ADDRESSES the page is flagged full instead. */
function remember(st: PageState, url: string | null): void {
  const k = url === null ? null : addressKey(url);
  if (k !== null && !st.markedAt.has(k)) { if (st.markedAt.size < MARKED_ADDRESSES) st.markedAt.add(k); else st.full = true; }
}

/** Is this host a developer console that shows keys (the console helper's sites, and the known ones)? */
const consoleHosts = new WeakMap<Ctx, { at: number; hosts: string[] }>();
export function keyConsole(ctx: Ctx, host: string): boolean {
  const h = host.toLowerCase().replace(/\.+$/, '');
  // The console helper's sites, read from its settings at most every few seconds.
  let c = consoleHosts.get(ctx);
  const now = performance.now();
  if (!c || now - c.at > 5000) {
    let hosts = KEY_CONSOLES;
    try { hosts = [...KEY_CONSOLES, ...consoleJobs(ctx).sites().map((s) => { try { return new URL(s.url).hostname.toLowerCase().replace(/\.+$/, ''); } catch { return ''; } }).filter(Boolean)]; } catch { /* the known ones */ }
    c = { at: now, hosts };
    consoleHosts.set(ctx, c);
  }
  return c.hosts.some((x) => h === x || h.endsWith(`.${x}`));
}

/** Why no frame of this address is kept, or null. */
export function addressRefusal(ctx: Ctx, url: string | null): string | null {
  if (url === null) return 'the page is gone';
  if (url.length > URL_MAX) return TOO_LONG;
  if (!/^https?:\/\//i.test(url)) return 'not a web page';
  const host = ((): string | null => { try { return new URL(url).hostname; } catch { return null; } })();
  if (host === null) return 'not a web page';
  if (keyConsole(ctx, host)) return 'the page is a developer console, which can show keys';
  return null;
}

/** A page's address as it is written down: no query, fragment or login, masked, one line. */
export const shownUrl = (url: string) => maskLabel(stripQueries(url), 300);

/** A frame a check cleared: written to the recording. */
function cleared(w: Waiting): void {
  const session = w.key.split(':')[0];
  const s = sessions.get(session);
  if (!s?.on) return;
  if (s.frames >= MAX_FRAMES || s.bytes + w.frame.length > MAX_BYTES) { s.on = false; s.full = 'The recording reached its limit and stopped.'; return; }
  const n = String(s.next).padStart(6, '0');
  try {
    writeNew(path.join(pendingDir(session, 'frames'), `${n}.jpg`), w.frame);
    appendLine(path.join(pendingDir(session), 'frames.jsonl'), JSON.stringify({ n, at: w.wall, url: shownUrl(w.url), size: w.frame.length }));
    s.frames++;
    s.next++;
    s.bytes += w.frame.length;
  } catch { s.on = false; s.full = 'The recording could not be written and stopped.'; }
}

/** Start a check when one is due; when it comes back clean, the frames taken before it started are cleared. */
function maybeCheck(page: Page, st: PageState, now: number): Promise<void> | null {
  if (st.checking || now - st.lastCheck < CHECK_GAP_MS) return null;
  st.checking = true;
  st.lastCheck = now;
  const nav = st.nav;
  const startedAt = now;
  const url = urlOf(page);
  return askPage(page).then((answer) => {
    st.checking = false;
    // A field seen, or not sure: the page is marked whatever navigated meanwhile (a route change in the same document keeps
    // the field; a new document that loaded meanwhile then needs another), and the address the check started at with it.
    if (answer !== 'clean') { markPage(page, st, answer === 'field' ? SHOWN : UNSURE, url); return; }
    if (st.nav !== nav) return; // clean, but a navigation came in between: it says nothing about the page now
    if (st.marked) {
      // Clean, and started after the new document (else nav would differ): the mark goes. Nothing waits while marked.
      if (st.clearable) { st.marked = false; st.why = undefined; st.clearable = false; }
      return;
    }
    const ready = st.waiting.filter((w) => w.at <= startedAt);
    st.waiting = st.waiting.filter((w) => w.at > startedAt);
    for (const w of ready) cleared(w);
  });
}

/**
 * One frame from the Browser hub. Returns the check it started, if it started one (tests wait for it). `now`: the steady clock
 * (performance.now) every comparison uses; `wall`: the same moment as a date, written beside the frame.
 */
export function onFrame(ctx: Ctx, key: string, frame: Buffer, page: Page, now = performance.now(), wall = Date.now()): Promise<void> | null {
  const session = key.split(':')[0];
  for (const [k, n] of newest) if (closed(n.page)) newest.delete(k);
  const url = urlOf(page);
  const why = addressRefusal(ctx, url);
  const s = sessions.get(session);
  if (why) { newest.delete(key); if (s?.on) s.skipped = why; return null; }
  const st = stateOf(page);
  if (st.marked) {
    newest.delete(key);
    if (s?.on) s.skipped = st.why ?? SHOWN;
    // After a new document, a check is what can clear the mark; this frame is never kept.
    return st.clearable ? maybeCheck(page, st, now) : null;
  }
  if (s?.on) s.skipped = undefined;
  newest.set(key, { frame, url: url as string, at: now, wall, page, nav: st.nav });
  // Waits for a later check when the recording's gap allows.
  if (s?.on && now - s.lastAt >= FRAME_GAP_MS) {
    s.lastAt = now;
    st.waiting = [...st.waiting, { key, frame, at: now, wall, url: url as string, record: true }].slice(-WAITING);
  }
  return maybeCheck(page, st, now);
}

const closed = (page: Page) => { try { return page.isClosed(); } catch { return true; } };

/**
 * Keep the newest frame of each of the session's open Browser windows as a picture. Its page is checked when the button is
 * pressed (a check that starts after the frame was taken); the picture is kept only when that check finds no field and the
 * page hasn't navigated, nor shown a field, since the frame. Returns how many were kept, and why the others weren't.
 */
export async function takePictures(ctx: Ctx, session: string, project: string, wall = Date.now()): Promise<{ taken: number; refused: string[] }> {
  let taken = 0;
  const refused: string[] = [];
  const had = gathered(session).pictures.length;
  for (const [key, n] of [...newest]) {
    if (!key.startsWith(`${session}:`)) continue;
    const st = stateOf(n.page);
    let why = (closed(n.page) ? 'the page is gone' : null) ?? addressRefusal(ctx, urlOf(n.page)) ?? (st.marked ? st.why ?? SHOWN : null)
      ?? (st.nav !== n.nav ? 'the page changed since: try again' : null) ?? (had + taken >= MAX_PICTURES ? `a packet holds at most ${MAX_PICTURES} pictures` : null);
    if (!why) {
      const nav = st.nav;
      const url = urlOf(n.page);
      const answer = await askPage(n.page);
      if (answer !== 'clean') { const w = answer === 'field' ? SHOWN : UNSURE; markPage(n.page, st, w, url); why = w; }
      else if (st.nav !== nav || st.marked) why = 'the page changed during the check: try again';
    }
    if (why) { refused.push(why); continue; }
    writeMeta(session, project);
    const name = `${wall}-${taken}.jpg`;
    writeNew(path.join(pendingDir(session, 'pictures'), name), n.frame);
    appendLine(path.join(pendingDir(session), 'pictures.jsonl'), JSON.stringify({ name, at: n.wall, url: shownUrl(n.url) }));
    taken++;
  }
  return { taken, refused };
}

/** The pictures and frames gathered for a session, with their addresses. */
export function gathered(session: string): { pictures: Array<{ file: string; at: number; url: string }>; frames: Array<{ file: string; at: number; url: string }> } {
  const read = (name: string, part: 'pictures' | 'frames') => {
    const dir = pendingDir(session, part);
    const raw = readOwn(path.join(pendingDir(session), name), 4 * 1024 * 1024);
    if (!raw) return [];
    return raw.toString('utf8').split('\n').filter(Boolean).flatMap((l) => {
      try {
        const o = JSON.parse(l) as { name?: string; n?: string; at?: number; url?: string };
        const base = part === 'frames' ? `${o.n}.jpg` : String(o.name);
        const file = path.join(dir, base);
        // Only a plain name in the expected folder.
        return /^[\w.-]+$/.test(base) && path.dirname(file) === dir ? [{ file, at: Number(o.at) || 0, url: String(o.url ?? '') }] : [];
      } catch { return []; }
    });
  };
  return { pictures: read('pictures.jsonl', 'pictures'), frames: read('frames.jsonl', 'frames') };
}

/** Stop the recordings of these sessions (their project is being deleted). */
export function stopRecordings(sessionsToStop: string[]): void {
  for (const id of sessionsToStop) { const s = sessions.get(id); if (s) s.on = false; }
  for (const k of [...newest.keys()]) if (sessionsToStop.some((id) => k.startsWith(`${id}:`))) newest.delete(k);
}

/** The recorder: listens to the Browser hub while the feature is on; the function it returns stops it. */
export function startRecorder(ctx: Ctx): () => void {
  const offPages = browsers.onPages(watchPage);
  const off = browsers.onFrames((key, frame, page) => { void onFrame(ctx, key, frame, page)?.catch(() => undefined); });
  return () => { offPages(); off(); for (const s of sessions.values()) s.on = false; newest.clear(); };
}
