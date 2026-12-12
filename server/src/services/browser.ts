import Database from 'better-sqlite3';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { chromium, type BrowserContext, type CDPSession, type Dialog, type Download, type Frame, type Locator, type Page } from 'playwright-core';
import { WebSocket } from 'ws';
import { isLocalHost, ourServerFor, type OurServer } from './localSites.js';
import { startBrowserProxy } from './browserProxy.js';
import { browserNote } from '../lib/headroom.js';
import { cleanPickInfo, PICK_INFO_FN, type PickInfo } from './pick.js';
import { displayAuth, ensureDisplay, SCREEN, stopDisplay } from './xvfb.js';
import { chromeProgram, chromePrograms, gpuUsable, hubSwitches, LEFT_OUT_DEFAULTS } from './chromeProgram.js';
import { boxName, owner } from '../lib/owner.js';
import { BROWSER_PROFILE_DIR } from '../config.js';
import { PlainError } from '../lib/plainError.js';
import { findProcs, realProcs, type ProcSource } from '../lib/procs.js';

/**
 * The Browser window: a real Chrome on this server, one tab per worksheet window, streamed to the browser
 * as JPEG frames (CDP screencast) with mouse and keyboard forwarded back. Running it on the server is what lets it
 * open the dev sites Claude starts on localhost, and any site at all (no iframe/X-Frame-Options limits), and take
 * lossless screenshots straight into the project for Claude.
 *
 * One persistent profile (~/.codeworks/browser-profile; config.ts BROWSER_PROFILE_DIR) so logins survive. Tabs close 15 minutes after their last
 * viewer leaves; Chromium exits a minute after the last tab.
 *
 * It is Google Chrome (services/chromeProgram.ts) with real windows on an invisible X screen (services/xvfb.ts), WebGL on
 * the box's graphics chip where this account may use it, and never says it is automated, so sites that refuse robots (Google's sign-in, Cloudflare's
 * bot checks) treat it like the owner's own browser. Every tab has a window of its own; a console tab's window is the size of
 * its page (no emulated page size inside a bigger window, which a page can see), and so is a Browser window tab's whenever
 * it fits on the screen (a device scale other than 1 is then emulated on its own). Console tabs (the
 * console helper's jobs) are held open for the whole job, let popups stay (sign-in windows), answer dialogs and save
 * downloads; the helper reads them with look() and drives them with act().
 *
 * Every project can use every part of CodeWorks, so this browser has no block of its own for any
 * project's places. CodeWorks' own ports stay refused on every connection.
 */

interface Tab {
  key: string;
  page: Page;
  cdp: CDPSession;
  viewers: Set<WebSocket>;
  size: { w: number; h: number; dpr: number };
  idle?: ReturnType<typeof setTimeout>;
  casting: boolean;
  /** 'ours' (default): this server and the servers we manage only; 'world': any site. */
  reach: 'ours' | 'world';
  /** Pick mode is on: Chromium's inspect mode outlines and selects elements (services/pick.ts). */
  picking: boolean;
  picks: Map<string, PickItem>;
  /** Elements being picked right now (their reads and screenshot are still running): the second press of a
   *  double-click must not pick the same element again, and they count towards MAX_PICKS. */
  pending: Set<number>;
  pickSeq: number;
  pickTimer?: ReturnType<typeof setInterval>;
  /** A followPicks run is in flight (a busy page answers slowly: runs must not pile up behind it). */
  following?: boolean;
  lastRects?: string;
  /** Input and pick commands, one after another in the order they came: a press and its release must reach Chromium in
   *  that order (in pick mode a press first waits for its move, and a release that overtook it would reach the page). */
  input: Promise<unknown>;
  /** A mouse move queued on `input` that has not started yet (a newer move replaces its position). */
  waitingMove?: { m: Record<string, unknown> };
  /** Never closed for lack of viewers (a console job's tab, until the job ends). */
  held?: boolean;
  /** When this tab was opened (ms): Mark up tells whether the browser restarted after its picture was taken. */
  created?: number;
  /** Counts the opens of an address in this tab (the address bar's, Mark up's): a load cut short while a newer open was made was taken over by it. */
  goSeq?: number;
  /** Opens of an address in this tab that are still loading. */
  opening?: number;
  /** Set on a console job's tab only. */
  con?: ConsoleState;
}

/** What a console tab has beyond a Browser window's tab. `page` and `cdp` of the tab are the current page (a popup while one is open). */
interface ConsoleState {
  /** The page the tab opened with, then the popups it opened, oldest first; the newest open one is the current page. */
  stack: Page[];
  cdps: Map<Page, CDPSession>;
  downloadDir: string;
  downloads: string[];
  /** A dialog waiting for do: 'dialog'. */
  dialog: { d: Dialog; timer: ReturnType<typeof setTimeout> } | null;
  /** Actions waiting to hear a dialog opened (it freezes the page, so the action they started cannot finish). */
  dialogWaiters: Array<() => void>;
  /** The newest snapshot look() gave: a reference in it is what an action's history line names ("button "Next""). Asking the page
   *  for a second snapshot would make the references of the first stop working. */
  lastSnapshot: string;
  /** Moves the screencast and viewer input to the current page after a popup opens or closes. */
  switching: Promise<void>;
}

/** One look at a console tab (BrowserHub.look): the page as text with references to act on, and what is waiting. */
export interface ConsoleLook {
  url: string; title: string; snapshot: string; dialog: string | null; downloads: string[]; shot?: string; shotSkipped?: string;
  /** The job's windows when a popup is open: its own tab first, then the popups it opened, oldest first; `current` is the one shown. */
  windows?: Array<{ title: string; url: string; current: boolean }>;
}
export type ConsoleAction = { do: 'click' | 'fill' | 'type' | 'press' | 'select' | 'check' | 'uncheck' | 'hover' | 'go' | 'back' | 'forward' | 'reload' | 'wait' | 'dialog' | 'scroll' | 'signin' | 'close';
  ref?: string; text?: string; url?: string; key?: string; values?: string[]; accept?: boolean; ms?: number };
export type ConsoleActionName = ConsoleAction['do'];
/** One plain line for the history, e.g. 'Clicked button "Create credentials"'. */
export interface ActResult { did: string }
/** What an action may be given: the saved Google login (for a sign-in) and the secrets to hide in everything it says back. */
export interface ActOptions { googleLogin?: () => { email: string; password: string } | null; secrets?: () => string[] }

export type PickRect = { x: number; y: number; w: number; h: number };
/** One picked element: what it is, a PNG of exactly what the owner saw, and where it is now on screen (null: gone). */
export interface PickItem { id: string; n: number; backendNodeId: number; info: PickInfo; png: Buffer | null; pageUrl: string; title: string; rect: PickRect | null }
const MAX_PICKS = 12;
/** What a Browser window tab shows an input tap (addInputTap). */
export interface InputTapTab { key: string; page: Page; cdp: CDPSession }
const TAPPED = new Set(['mouse', 'key', 'text', 'go']);
export const TAP_MS = 1500;
/** Commands that run one after another per tab (Tab.input); navigation is left out so a slow page load never holds up input. */
const QUEUED = new Set(['mouse', 'wheel', 'key', 'text', 'pick', 'unpick', 'clearPicks']);
/** Commands that load a page: never waited for, not even for the messages sent before the tab existed (attach). */
const NAVIGATION = new Set(['go', 'back', 'forward', 'reload']);
/** Chromium's own hover outline in pick mode (the DevTools colours). */
const HIGHLIGHT = {
  showInfo: true, showAccessibilityInfo: false, showExtensionLines: false,
  contentColor: { r: 111, g: 168, b: 220, a: 0.55 }, paddingColor: { r: 147, g: 196, b: 125, a: 0.45 },
  borderColor: { r: 255, g: 229, b: 153, a: 0.6 }, marginColor: { r: 246, g: 178, b: 107, a: 0.45 },
};

/** A picture of what a Browser window's tab shows (windowShot, afterShot): size in CSS pixels, scroll position in the page. */
export interface WindowShot { png: Buffer; url: string; title: string; scroll: { x: number; y: number }; width: number; height: number }
/** After a reload for the after picture: how long the page gets to settle once it is quiet (fonts, animations). */
const AFTER_SETTLE_MS = 800;

const MAX_TABS = 8;
/** Console tabs count apart from MAX_TABS and are never closed to make room. */
const MAX_CONSOLE_TABS = 4;
/** The page size of every console tab, whoever watches (the Dev Console window scales the picture to fit). */
const CONSOLE_SIZE = { w: 1440, h: 900, dpr: 1 };
const SNAPSHOT_CAP = 60_000;
const ACT_TIMEOUT = 10_000;
const DIALOG_WAIT_MS = 60_000;
const TAB_IDLE_MS = 15 * 60_000;
const BROWSER_IDLE_MS = 60_000;

/** CodeWorks's own ports: the API/app (7600-7699, also behind Apache on 7443) and the preview proxy (7444). */
const CW_PORT = (p: number) => (p >= 7600 && p <= 7699) || p === 7443 || p === 7444;
const portOf = (u: URL) => Number(u.port || (u.protocol === 'https:' || u.protocol === 'wss:' ? 443 : 80));

/**
 * Requests the server-side browser may never make: anything to a CodeWorks port, on ANY host. Deciding by host name
 * can be fooled (DNS rebinding: a name that looks outside to us and resolves to 127.0.0.1 for Chromium a moment
 * later), so the port alone decides. An outside site on one of these ports won't open; that is the price.
 */
export function isCodeWorksAddress(u: URL): boolean {
  return CW_PORT(portOf(u));
}
export async function isCodeWorksTarget(u: URL): Promise<boolean> {
  return isCodeWorksAddress(u);
}

/** Two addresses of one page (a #hash that the page moves itself, as pdf.js does while scrolling, doesn't make another page). */
export function sameAddress(a: string, b: string): boolean {
  try { const x = new URL(a), y = new URL(b); x.hash = ''; y.hash = ''; return x.href === y.href; } catch { return a === b; }
}

/** A load cut short because another navigation took its place (two things opened the same tab): not a failure of the page. */
const INTERRUPTED = /interrupted by another navigation|ERR_ABORTED/;
/** A load that ended because a newer open of the same tab took over (Playwright says "interrupted by another navigation", or just ERR_ABORTED): said nothing about. A link that turns into a download also ends in ERR_ABORTED with no newer open, and that one is still reported. */
const supersededBy = (t: { goSeq?: number }, mine: number, others: number, why: string) => /interrupted by another navigation/.test(why) || (/ERR_ABORTED/.test(why) && (t.goSeq !== mine || others > 0));

/** What the owner typed in the address bar → a URL. Only http(s); bare hosts get a scheme; anything else is a search. */
export function normalizeUrl(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^(localhost|[\w.-]+):\d+/i.test(s)) {
    try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; } catch { return null; }
  }
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(s)) return 'http://' + s;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(s)) return 'https://' + s;
  if (/^[\w-]+:\d+(\/|$)/.test(s)) return 'http://' + s; // e.g. This server:8080
  return 'https://www.google.com/search?q=' + encodeURIComponent(s);
}

/** The user agent a normal Chrome of this version sends (the headless one says "HeadlessChrome"). */
function realUserAgent(program: string): string | undefined {
  try {
    const v = /(\d+)\.\d+\.\d+\.\d+/.exec(execFileSync(program, ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[1];
    return v ? `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36` : undefined;
  } catch { return undefined; }
}

/** What Playwright's text shows of a value: as it is, and with backslashes and double quotes escaped the way its snapshot (and JSON) writes them. */
function shownForms(secret: string): string[] {
  const out = new Set<string>();
  for (const base of [secret, secret.replace(/\s+/g, ' ').trim()]) {
    if (!base) continue;
    out.add(base);
    out.add(base.replace(/[\\"]/g, (c) => '\\' + c));
    out.add(JSON.stringify(base).slice(1, -1));
  }
  return [...out];
}

/** `text` with every secret, in every form the page text can show it, hidden. Longest first, so a secret holding another is hidden whole. */
export function maskSecrets(text: string, secrets: string[]): string {
  const forms = [...new Set(secrets.filter(Boolean).flatMap(shownForms))].sort((a, b) => b.length - a.length);
  let out = text;
  for (const f of forms) out = out.split(f).join('••••');
  return out;
}

/** A textbox line of the snapshot that shows a value: everything up to the value, its ref, and the value. */
const TEXTBOX_VALUE = /^(\s*-\s+textbox\b.*?\[ref=((?:f\d+)?e\d+)\](?:\s\[[^\]]*\])*): ?(.+)$/;
const MAX_BOX_CHECKS = 40;

/**
 * The snapshot with the value of every password box (the page's frames included) hidden: the helper never sees a
 * password, not even the one the server typed for it a moment ago (the page's accessibility tree shows an input's text).
 * It fails closed: a box that can't be checked in time has its value hidden, and so does any box past the checking cap.
 */
async function hidePasswords(page: Page, snapshot: string): Promise<string> {
  const lines = snapshot.split('\n');
  const boxes: Array<{ at: number; head: string; ref: string }> = [];
  lines.forEach((line, at) => {
    const m = TEXTBOX_VALUE.exec(line);
    if (m) boxes.push({ at, head: m[1], ref: m[2] });
  });
  await Promise.all(boxes.map(async (b, i) => {
    const secret = i >= MAX_BOX_CHECKS || await page.locator(`aria-ref=${b.ref}`).evaluate((el) => el instanceof HTMLInputElement && el.type === 'password', undefined, { timeout: 1500 }).catch(() => true);
    if (secret) lines[b.at] = b.head + ': ••••';
  }));
  return lines.join('\n');
}

/** What the wheel needs to start a plain Chrome on the profile (BrowserHub.startWheel): the job tab's address, the profile, the proxy, whether Chrome's sandbox works here, the invisible screen with its key file, and whether WebGL is drawn on the graphics chip. */
export interface WheelStart { url: string | null; profileDir: string; proxyUrl: string; sandboxed: boolean; display: string; auth: string; gpu?: boolean }
export const wheelHeldText = () => `${owner()} has the wheel in the Dev Console (a human check). Wait, then try again once they hand it back.`;

export interface BrowserError { pageUrl: string; reach: string; text: string; stack?: string; location?: { url?: string; lineNumber?: number; columnNumber?: number } }

/** A memory sentence from a Chrome start is shown to a window that opens within this long after it. */
const HEADROOM_NOTE_MS = 2 * 60_000;

export class BrowserHub {
  private context: BrowserContext | null = null;
  private launching: Promise<BrowserContext> | null = null;
  private tabs = new Map<string, Tab>();
  private creating = new Map<string, Promise<Tab>>();
  private browserIdle?: ReturnType<typeof setTimeout>;
  sandboxed = true;
  private proxy: { url: string; close: () => void } | null = null;
  private ourServers: () => OurServer[] = () => [];
  setOurServers(fn: () => OurServer[]) { this.ourServers = fn; }
  /** Console errors and uncaught exceptions of the pages in Browser windows (the error inbox listens). */
  private errorSink: ((e: BrowserError) => void) | null = null;
  setErrorSink(fn: (e: BrowserError) => void) { this.errorSink = fn; }
  private noDisplayLogged = false;
  /**
   * Listeners on the frames a Browser window shows (the Proof packet's recorder, features/proof-packet/recorder.ts): each
   * frame of an ordinary tab (never a console job's) while a window watches it, as the window gets it. A listener that
   * throws changes nothing here.
   */
  private frameTaps = new Set<(key: string, frame: Buffer, page: Page) => void>();
  onFrames(fn: (key: string, frame: Buffer, page: Page) => void): () => void { this.frameTaps.add(fn); return () => { this.frameTaps.delete(fn); }; }
  /** Listeners told of each page the moment the browser makes it (before it loads anything). */
  private pageTaps = new Set<(page: Page) => void>();
  onPages(fn: (page: Page) => void): () => void { this.pageTaps.add(fn); return () => { this.pageTaps.delete(fn); }; }

  constructor(private profileDir = BROWSER_PROFILE_DIR) {}

  /** What the memory check said when Chrome last started, for the first window that opens within HEADROOM_NOTE_MS. */
  private headroomNote: { text: string | null; at: number; forWindow: boolean } | null = null;

  /** `forWindow`: a Browser window (not a console job or a design-board import) is what starts Chrome, so its warning is for windows. */
  private async ctx(forWindow = false): Promise<BrowserContext> {
    if (this.wheelOn) throw new PlainError(wheelHeldText());
    if (this.context) return this.context;
    if (!this.launching) {
      // The memory headroom check: a sentence for the first Browser window to show, when Chrome is about to start with
      // little room. It warns and never blocks; null while the feature is off or when there is room.
      this.headroomNote = { text: browserNote(), at: Date.now(), forWindow };
      fs.mkdirSync(this.profileDir, { recursive: true, mode: 0o700 });
      // Chrome's own sandbox first. Ubuntu blocks the user namespaces it needs unless an AppArmor profile allows
      // them for this binary (then Chromium starts and dies at once); in that case fall back to no sandbox and say
      // so in every Browser window. A launch only counts once a page really opens and the guards are in place.
      const open = async (sandbox: boolean) => {
        // All traffic, loopback included, goes through our proxy, which refuses CodeWorks's ports on every
        // connection (redirects, popups, WebSockets, service workers included).
        await this.proxyUp();
        // A real Chrome window on an invisible screen, not "headless", and without the automation flags: sites that
        // turn robots away (Google's sign-in, Cloudflare) see the normal browser (services/chromeProgram.ts says what
        // was left out and why). With no Xvfb it is the same Chrome in its new headless mode with the user agent a normal one has.
        const display = await ensureDisplay();
        const program = chromeProgram(this.profileDir);
        const args = hubSwitches({ screen: SCREEN });
        if (!display && !this.noDisplayLogged) { this.noDisplayLogged = true; console.warn('Browser: no Xvfb (/usr/bin/Xvfb), so Chrome runs headless.'); }
        const c = await chromium.launchPersistentContext(this.profileDir, {
          headless: false, viewport: null, acceptDownloads: true, chromiumSandbox: sandbox, executablePath: program,
          proxy: { server: this.proxy!.url, bypass: '<-loopback>' },
          ignoreDefaultArgs: LEFT_OUT_DEFAULTS,
          ...(display ? { env: { ...process.env, DISPLAY: display, ...(displayAuth() ? { XAUTHORITY: displayAuth()! } : {}) } as Record<string, string>, args } : { args: [...args, '--headless=new'], userAgent: realUserAgent(program) }),
        });
        // Downloads: a console tab keeps them for its job, any other tab's are cancelled.
        c.on('page', (p) => {
          for (const tap of this.pageTaps) { try { tap(p); } catch { /* a listener's failure is its own */ } }
          p.on('download', (d) => void this.onDownload(p, d));
        });
        try {
          // Pages in this browser must never reach CodeWorks itself (its API, terminals, preview proxy) on this machine.
          // Every request passes this gate: CodeWorks's own ports are always refused (by address or by any name that
          // points here), and a tab set to "This machine only" may only load pages from this server.
          await c.route('**/*', async (route) => {
            try {
              const req = route.request();
              const u = new URL(req.url());
              if (u.protocol !== 'http:' && u.protocol !== 'https:') return await route.fallback();
              if (await isCodeWorksTarget(u)) return await route.abort('blockedbyclient');
              // The frame of a page's first request is not there yet when that page is a popup.
              const frame = (() => { try { return req.frame(); } catch { return null; } })();
              const top = req.isNavigationRequest() && (!frame || !frame.parentFrame());
              if (top && !frame) { // a popup's first request: it stays only when a console tab's page opened it
                if (await this.popupIsConsoles()) return await route.fallback();
                return await route.abort('blockedbyclient');
              }
              if (top && frame) { // the page itself; embedded frames load as usual
                const page = frame.page();
                const tab = this.tabOfPage(page);
                const capture = this.capturePages.get(page);
                // A console tab's popup (a sign-in window) stays open and loads as the tab does; any other popup is re-opened through adoptPopup.
                const consoleOwner = !tab && !capture ? this.tabOfPage(await page.opener().catch(() => null)) : undefined;
                if (!tab && !capture && !consoleOwner?.con) { this.popupTarget.set(page, u.href); return await route.abort('blockedbyclient'); }
                if (((tab ?? consoleOwner)?.reach ?? capture) === 'ours' && !(await this.isOurs(u.hostname))) {
                  if (!tab) return await route.abort('blockedbyclient');
                  this.notice(tab, `"Our sites" is on, so ${u.hostname} (not ${boxName()} or one of our servers) was not opened. Switch to "Open to the world" to open it.`);
                  return await route.abort('blockedbyclient');
                }
              }
              await route.fallback();
            } catch { await route.abort('blockedbyclient').catch(() => undefined); }
          });
          // No context.routeWebSocket here: to route WebSockets Playwright puts a stand-in
          // WebSocket class and its own globals (__pwWebSocketBinding, __playwright__binding__, ...) into every page, where
          // any site can see them. A site's bot check once did on the first page and blocked the browser from the next request on
          // ("Sorry, you have been blocked"). A page's WebSockets to CodeWorks' ports are refused by the proxy all the same:
          // every connection, ws:// and wss:// included, goes through it (services/browserProxy.ts, blockedPort).
          const probe = await c.newPage();
          await probe.close();
        } catch (err) { await c.close().catch(() => undefined); throw err; }
        this.sandboxed = sandbox;
        return c;
      };
      const launch = () => open(true).catch(() => open(false));
      this.launching = launch().catch(async () => { this.reapOrphans(); await new Promise((r) => setTimeout(r, 1000)); return launch(); }).then((c) => {
        this.context = c;
        // Links that open a new window (target=_blank) open in the tab they came from instead.
        c.on('page', (p) => void this.adoptPopup(p).catch(() => undefined));
        c.on('close', () => { this.context = null; this.launching = null; for (const t of [...this.tabs.values()]) this.dropTab(t, 'Chromium closed'); if (!this.wheelOn) stopDisplay(); });
        // The blank startup tab stays: in a Chrome window, closing the last tab closes the window and Chrome with it, and a
        // tab closed just before another opens would find it gone. (Any other page there is closed.)
        for (const p of c.pages().slice(1)) void p.close().catch(() => undefined);
        return c;
      }).catch((err) => { this.launching = null; if (!this.wheelOn) stopDisplay(); throw err; });
    }
    return this.launching;
  }

  /** Where the running processes are read from (tests give their own). */
  procs: ProcSource = realProcs;
  /**
   * The Chrome processes of this profile, found exactly: this user's processes whose first argument is the Chrome program and that
   * have the argument `--user-data-dir=<this profile>` word for word. A shell or a grep that only mentions the path, a Chrome on a
   * profile whose path merely starts the same, and another instance's Chrome do not match. Helpers that carry the argument count;
   * the ones that don't end with their parent.
   */
  profilePids(): number[] {
    const mine = (argv: string[]) => argv.includes(`--user-data-dir=${this.profileDir}`);
    return [...new Set(chromePrograms().flatMap((program) => findProcs(program, mine, this.procs)))];
  }

  private reapOrphans() {
    for (const pid of this.profilePids()) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) fs.rmSync(path.join(this.profileDir, f), { force: true });
  }

  /** The browser's proxy (it refuses CodeWorks' ports on every connection), started when it isn't running. */
  private async proxyUp(): Promise<{ url: string; close: () => void }> {
    this.proxy ??= await startBrowserProxy();
    return this.proxy;
  }

  /* ------------------------------------------------ the wheel (services/wheel.ts) ------------------------------------------------ */

  /** The owner has the wheel: a plain Chrome of his runs on the profile, so this hub starts none of its own. */
  private wheelOn = false;
  wheelHeld(): boolean { return this.wheelOn; }

  /**
   * Chrome is closed so a plain one can use the profile for a check only a person can do (services/wheel.ts). Everything else
   * stays: the invisible screen (the plain Chrome's window lives there) and the proxy (the gate for CodeWorks' own
   * ports). Until endWheel this hub launches nothing. `key`: the console job's tab, whose address is handed back.
   */
  async startWheel(key: string): Promise<WheelStart> {
    if (this.wheelOn) throw new PlainError(wheelHeldText());
    this.wheelOn = true;
    try {
      await this.launching?.catch(() => undefined);
      const t = this.tabs.get(key);
      const url = t?.con ? t.page.url() : null;
      const proxy = await this.proxyUp();
      const display = await ensureDisplay();
      const auth = displayAuth();
      if (!display || !auth) throw new PlainError("The invisible screen isn't running (it needs Xvfb).", 503);
      clearTimeout(this.browserIdle);
      await this.context?.close().catch(() => undefined);
      await this.chromeGone();
      return { url, profileDir: this.profileDir, proxyUrl: proxy.url, sandboxed: this.sandboxed, display, auth, gpu: gpuUsable() };
    } catch (e) { this.wheelOn = false; throw e; }
  }

  /** The wheel is handed back: this hub may launch Chrome again. */
  endWheel() { this.wheelOn = false; }

  /** After a wheel: when no Chrome came up again, the invisible screen is not needed any more. */
  releaseDisplay() { if (!this.wheelOn && !this.context && !this.launching) stopDisplay(); }

  /** Waits until no Chrome of this profile runs (a clean exit takes a moment); what is left after that is killed. */
  async chromeGone(timeoutMs = 8000): Promise<void> {
    const running = () => this.profilePids().length > 0;
    const end = Date.now() + timeoutMs;
    while (running() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    if (running()) { this.reapOrphans(); await new Promise((r) => setTimeout(r, 500)); }
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) fs.rmSync(path.join(this.profileDir, f), { force: true });
  }

  /**
   * Listeners on what a Browser window sends to its page, before it reaches Chromium (the Flows feature's recorder). Each is
   * given the tab and the message and is waited for at most TAP_MS, so input never stalls; one that throws or is slow is skipped.
   * Console tabs are never tapped. A tap only reads: it must not change the page.
   */
  private taps = new Set<{ fn: (tab: InputTapTab, m: Record<string, unknown>) => Promise<void>; wants: (key: string) => boolean }>();
  /** `wants(key)` answers at once whether a window is of interest: only then is the tap called (and a timer set). */
  addInputTap(fn: (tab: InputTapTab, m: Record<string, unknown>) => Promise<void>, wants: (key: string) => boolean = () => true): () => void {
    const tap = { fn, wants };
    this.taps.add(tap);
    return () => { this.taps.delete(tap); };
  }
  /** Is this a Browser window tab of that key (not a console job's)? */
  hasTab(key: string): boolean { const t = this.tabs.get(key); return !!t && !t.con; }
  private async tap(t: Tab, m: Record<string, unknown>) {
    if (!this.taps.size || t.con || !TAPPED.has(String(m.t)) || (m.t === 'mouse' && m.type === 'move')) return;
    const tab: InputTapTab = { key: t.key, page: t.page, cdp: t.cdp };
    for (const tap of [...this.taps]) {
      let wanted: boolean;
      try { wanted = tap.wants(t.key); } catch { wanted = false; }
      if (!wanted) continue;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([tap.fn(tab, m).catch(() => undefined), new Promise<void>((r) => { timer = setTimeout(r, TAP_MS); })]);
      clearTimeout(timer);
    }
  }

  private popupTarget = new WeakMap<Page, string>();
  /** Pages borrowed by withPage (board imports): same gate as tabs, with their own reach. */
  private capturePages = new Map<Page, 'ours' | 'world'>();
  private expecting = 0; // pages we are creating ourselves (newPage fires 'page' before it resolves)
  private lastTab: Tab | null = null;
  async isOurs(host: string) { return (await isLocalHost(host)) || !!(await ourServerFor(host, this.ourServers())); }

  /**
   * Borrow a fresh page in the shared browser (same profile, so it is logged in wherever the Browser window is), run
   * `fn`, and close it. It goes through the same request gate as Browser windows: CodeWorks ports always blocked, and
   * with reach 'ours' only this server and our servers. Used by the Design board's "Import page".
   */
  async withPage<T>(o: { reach: 'ours' | 'world'; width: number; height: number }, fn: (page: Page) => Promise<T>): Promise<T> {
    clearTimeout(this.browserIdle);
    const c = await this.ctx();
    this.expecting++;
    const page = await this.pageInOwnWindow(c).catch((e) => { this.expecting = Math.max(0, this.expecting - 1); throw e; });
    this.capturePages.set(page, o.reach);
    try {
      await page.setViewportSize({ width: Math.round(o.width), height: Math.round(o.height) });
      return await fn(page);
    } finally {
      this.capturePages.delete(page);
      await page.close().catch(() => undefined);
      this.maybeQuit();
    }
  }

  /**
   * Any page we didn't create (target=_blank, window.open, noopener ones too) is closed at once: nothing runs hidden.
   * Where it wanted to go is opened in the tab it came from (or the last one used), through the normal gate.
   */
  private async adoptPopup(p: Page) {
    const opener = await p.opener().catch(() => null);
    // A page being imported to a board never opens anything in the owner's windows.
    if (opener && this.capturePages.has(opener)) { await p.close().catch(() => undefined); return; }
    if (!opener && this.expecting > 0) { this.expecting--; return; } // a page CodeWorks itself opened (a tab or an import)
    const openerTab = this.tabOfPage(opener);
    if (openerTab?.con) { this.consolePopup(openerTab, p); return; } // a console tab keeps its popups (sign-in windows)
    // No opener (a noopener popup) while an import runs: it may be the import's, so don't steer a Browser window with it.
    if (!openerTab && this.capturePages.size > 0) { await p.close().catch(() => undefined); return; }
    const tab = openerTab ?? this.lastTab ?? undefined;
    const url = await new Promise<string>((resolve) => {
      const done = () => resolve(this.popupTarget.get(p) ?? (p.url() !== 'about:blank' ? p.url() : ''));
      if (this.popupTarget.has(p) || p.url() !== 'about:blank') return done();
      p.once('request', () => setTimeout(done, 50));
      setTimeout(done, 3000);
    });
    await p.close().catch(() => undefined);
    if (tab && this.tabs.get(tab.key) === tab && /^https?:/i.test(url)) await tab.page.goto(url).catch(() => undefined);
  }

  /**
   * A popup's first request says nothing about who opened it (its page is not there yet, and a link with rel=noreferrer or a
   * page with Referrer-Policy: no-referrer sends no Referer), but Chromium knows: its list of targets gives a page that has not
   * loaded anything yet (empty address) the page that opened it. The popup stays only when every such page was opened by a
   * page of a console tab; where the browser can't say, it doesn't stay. What other tabs show makes no difference.
   */
  private async popupIsConsoles(): Promise<boolean> {
    const tabs = [...this.tabs.values()].filter((t) => t.con);
    if (!tabs.length) return false;
    try {
      const { targetInfos } = await tabs[0].cdp.send('Target.getTargets');
      const waiting = targetInfos.filter((i) => i.type === 'page' && i.url === '');
      if (!waiting.length) return false;
      const ours = new Set<string>();
      for (const t of tabs) for (const p of t.con!.stack) { const id = await this.targetIdOf(p); if (id) ours.add(id); }
      return waiting.every((i) => !!i.openerId && ours.has(i.openerId));
    } catch { return false; }
  }

  private targetIds = new WeakMap<Page, string>();
  private async targetIdOf(page: Page): Promise<string | undefined> {
    const have = this.targetIds.get(page);
    if (have || !this.context || page.isClosed()) return have;
    const cdp = await this.context.newCDPSession(page).catch(() => null);
    if (!cdp) return undefined;
    try {
      const id = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
      this.targetIds.set(page, id);
      return id;
    } catch { return undefined; } finally { await cdp.detach().catch(() => undefined); }
  }

  /** The tab a page belongs to: its page, or (console tabs) the page it opened with or one of its popups. */
  private tabOfPage(page: Page | null | undefined): Tab | undefined {
    if (!page) return undefined;
    for (const t of this.tabs.values()) if (t.page === page || t.con?.stack.includes(page)) return t;
    return undefined;
  }

  private async tab(key: string, con?: { downloadDir: string }): Promise<Tab> {
    const have = this.tabs.get(key);
    if (have) return have;
    const pending = this.creating.get(key);
    if (pending) return pending;
    const p = (async () => {
      if (con) {
        // Only tabs of jobs still running count (held): a finished job's tab stays up to 15 minutes before it closes, and must not use up a place.
        if ([...this.tabs.values()].filter((t) => t.con && t.held).length >= MAX_CONSOLE_TABS) throw new Error(`At most ${MAX_CONSOLE_TABS} console jobs can run at once.`);
      } else if ([...this.tabs.values()].filter((t) => !t.con).length >= MAX_TABS) {
        const spare = [...this.tabs.values()].find((t) => !t.con && t.viewers.size === 0);
        if (!spare) throw new Error(`At most ${MAX_TABS} browser windows can be open at once.`);
        await this.closeTab(spare);
      }
      clearTimeout(this.browserIdle);
      const c = await this.ctx(!con);
      this.expecting++;
      const page = await this.pageInOwnWindow(c).catch((e) => { this.expecting = Math.max(0, this.expecting - 1); throw e; });
      const cdp = await c.newCDPSession(page);
      const t: Tab = { key, page, cdp, viewers: new Set(), size: con ? { ...CONSOLE_SIZE } : { w: 1280, h: 800, dpr: 1 }, casting: false, reach: 'ours', picking: false, picks: new Map(), pending: new Set(), pickSeq: 0, input: Promise.resolve(), created: Date.now() };
      if (con) {
        t.reach = 'world'; t.held = true;
        t.con = { stack: [page], cdps: new Map([[page, cdp]]), downloadDir: con.downloadDir, downloads: [], dialog: null, dialogWaiters: [], lastSnapshot: '', switching: Promise.resolve() };
        // Nobody may be watching: lay the page out at its fixed size all the same (its window made that size).
        await this.sizePage(t, page, cdp);
      }
      this.wireCdp(t, cdp);
      this.wirePage(t, page);
      this.tabs.set(key, t);
      return t;
    })();
    this.creating.set(key, p);
    try { return await p; } finally { this.creating.delete(key); }
  }

  /**
   * A new page in a window of its own (Target.createTarget with newWindow). Chrome puts a plain new tab into the window used
   * last, where it would cover another tab: a console job's page would turn into a hidden background tab (document.hidden,
   * timers slowed) while the helper works in it, and a window can only be the size of one page. Falls back to a plain new
   * tab when Chrome can't open a window.
   */
  private async pageInOwnWindow(c: BrowserContext): Promise<Page> {
    const anchor = c.pages().find((p) => !p.isClosed());
    const s = anchor ? await c.newCDPSession(anchor).catch(() => null) : null;
    if (!s) return c.newPage();
    let targetId: string;
    try { ({ targetId } = await s.send('Target.createTarget', { url: 'about:blank', newWindow: true }) as { targetId: string }); }
    catch { return c.newPage(); }
    finally { void s.detach().catch(() => undefined); }
    const checked = new Set<Page>();
    const end = Date.now() + 10_000;
    while (Date.now() < end) {
      for (const p of c.pages()) {
        if (checked.has(p)) continue;
        const id = await this.targetIdOf(p);
        if (id === targetId) return p;
        if (id) checked.add(p);
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    // Not found in time: the window Chrome made (if any) goes, so nothing is left open that no tab owns.
    const s2 = anchor && !anchor.isClosed() ? await c.newCDPSession(anchor).catch(() => null) : null;
    await s2?.send('Target.closeTarget', { targetId }).catch(() => undefined);
    await s2?.detach().catch(() => undefined);
    throw new Error("The browser's new window did not open.");
  }

  /** The size each page was last laid out at ("w x h @ dpr"), so a new viewer of the same size changes nothing. */
  private laidOut = new WeakMap<Page, string>();

  /**
   * Lay a tab's page out at the tab's size. Where it fits on the screen, the page's own window is made that size inside, and
   * only a device scale other than 1 is emulated: the page then sees an ordinary window (its inner size inside its outer size,
   * on the screen). Where it doesn't fit (or the window can't be sized), the size is emulated inside the window as before.
   */
  private sizing = new WeakMap<Page, Promise<void>>();
  private sizePage(t: Tab, page: Page, cdp: CDPSession): Promise<void> {
    // One at a time per page, each reading the tab's size when its turn comes: a burst of size messages (a window being
    // dragged bigger) ends at the last size, never at an older one that finished late.
    const run = (this.sizing.get(page) ?? Promise.resolve()).then(() => this.sizeNow(t, page, cdp));
    this.sizing.set(page, run.catch(() => undefined));
    return run;
  }

  private async sizeNow(t: Tab, page: Page, cdp: CDPSession) {
    const { w, h, dpr } = t.size;
    const want = `${w}x${h}@${dpr}`;
    if (this.laidOut.get(page) === want) return;
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    if (await this.fitWindow(page, cdp, w, h)) {
      if (dpr !== 1) await cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: dpr, mobile: false }).catch(() => undefined);
    } else {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false }).catch(() => undefined);
    }
    this.laidOut.set(page, want);
  }

  /**
   * Make the page's window exactly w x h CSS pixels inside (its address bar above), at the top left of the screen. False when
   * it would not fit on the screen, the window can't be read or sized, or the page didn't come out at that size in time.
   */
  private async fitWindow(page: Page, cdp: CDPSession, w: number, h: number): Promise<boolean> {
    // The page's inner size, read in a world of CodeWorks' own inside the page (Page.createIsolatedWorld): the page's
    // scripts can't see the read or change what it says. A page held by a dialog, or half way through loading, gives up: the
    // size is then emulated.
    let world: number | null = null;
    const inner = async (): Promise<[number, number]> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const read = async (): Promise<[number, number]> => {
        if (world === null) {
          const { frameTree } = await cdp.send('Page.getFrameTree') as { frameTree: { frame: { id: string } } };
          ({ executionContextId: world } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'codeworks-size' }) as { executionContextId: number });
        }
        const r = await cdp.send('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', contextId: world, returnByValue: true }) as { result: { value?: unknown } };
        const v = r.result.value;
        if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => typeof x === 'number')) throw new Error('no size');
        return v as [number, number];
      };
      try {
        return await Promise.race([read(), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('slow')), 2000); })]);
      } finally { clearTimeout(timer); }
    };
    try {
      type Bounds = { left?: number; top?: number; width?: number; height?: number; windowState?: string };
      const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget') as { windowId: number; bounds: Bounds };
      if (bounds.windowState && bounds.windowState !== 'normal') await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      const now = bounds.windowState && bounds.windowState !== 'normal' ? (await cdp.send('Browser.getWindowBounds', { windowId }) as { bounds: Bounds }).bounds : bounds;
      const [iw, ih] = await inner();
      const dw = (now.width ?? iw) - iw, dh = (now.height ?? ih) - ih;
      if (dw < 0 || dh < 0 || w + dw > SCREEN.w || h + dh > SCREEN.h) return false;
      if (now.left !== 0 || now.top !== 0 || now.width !== w + dw || now.height !== h + dh) {
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 0, top: 0, width: w + dw, height: h + dh } });
      }
      for (let i = 0; i < 40; i++) {
        const [a, b] = await inner();
        if (a === w && b === h) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    } catch { return false; }
  }

  /** Pick and screencast events of one page's CDP session; frames only go out while it is the tab's current page. */
  private wireCdp(t: Tab, cdp: CDPSession) {
    cdp.on('Overlay.inspectNodeRequested', (e: { backendNodeId: number }) => void this.onPicked(t, e.backendNodeId).catch((err) => this.notice(t, `Couldn't pick that: ${(err as Error).message.split('\n')[0]}`)));
    cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number }) => {
      void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
      if (t.cdp !== cdp) return;
      const buf = Buffer.from(f.data, 'base64');
      for (const ws of t.viewers) if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 8 * 1024 * 1024) ws.send(buf);
      if (!t.con) for (const tap of this.frameTaps) { try { tap(t.key, buf, t.page); } catch { /* a listener's failure is its own */ } }
    });
  }

  /** What a tab's page tells the window (address, title), where redirects are checked, and what dialogs and errors do. */
  private wirePage(t: Tab, page: Page) {
    const nav = () => { if (t.page === page) void this.sendNav(t).catch(() => undefined); };
    page.on('framenavigated', (f) => {
      if (f !== page.mainFrame()) return;
      nav();
      // A redirect can land somewhere the request gate never saw: check where the page actually ended up.
      void (async () => {
        try {
          const u = new URL(f.url());
          if ((u.protocol === 'http:' || u.protocol === 'https:') && t.reach === 'ours' && !(await this.isOurs(u.hostname))) {
            this.notice(t, `"Our sites" is on, and a redirect went to ${u.hostname} (not ${boxName()} or one of our servers), so it was closed. Switch to "Open to the world" to allow it.`);
            await page.goto('about:blank').catch(() => undefined);
          }
        } catch { /* about:blank, chrome-error */ }
      })();
    });
    page.on('load', () => { nav(); if (t.picking && t.page === page) void this.setPicking(t, true).catch(() => undefined); }); // a new page starts without inspect mode
    page.on('close', () => {
      if (t.con && page !== t.con.stack[0]) return void this.popupClosed(t, page);
      if (this.tabs.get(t.key) === t) this.dropTab(t, 'This browser tab closed.');
    });
    page.on('dialog', (d) => {
      if (!t.con) return void d.dismiss().catch(() => undefined); // alert/confirm would freeze the page with nobody to answer
      if (d.type() === 'beforeunload') return void d.accept().catch(() => undefined);
      // A console job answers it with do: 'dialog'; one nobody answers is dismissed after a minute.
      if (t.con.dialog) clearTimeout(t.con.dialog.timer);
      const timer = setTimeout(() => { if (t.con?.dialog?.d === d) void this.endDialog(t, false); }, DIALOG_WAIT_MS);
      timer.unref();
      t.con.dialog = { d, timer };
      for (const w of t.con.dialogWaiters.splice(0)) w();
    });
    if (!t.con) { // a console job's own errors are not CodeWorks's
      page.on('pageerror', (err) => this.errorSink?.({ pageUrl: page.url(), reach: t.reach, text: String(err.message ?? err).slice(0, 2000), stack: err.stack?.slice(0, 4000) }));
      page.on('console', (m) => { if (m.type() === 'error') this.errorSink?.({ pageUrl: page.url(), reach: t.reach, text: m.text().slice(0, 2000), location: m.location() }); });
    } else {
      page.on('popup', (p) => this.consolePopup(t, p));
    }
  }

  private async sendNav(t: Tab) {
    const title = await t.page.title().catch(() => '');
    let production: string | undefined;
    try { const s = await ourServerFor(new URL(t.page.url()).hostname, this.ourServers()); if (s?.production) production = `${s.name}${s.project ? ` (${s.project})` : ''}`; } catch { /* about:blank */ }
    const msg = JSON.stringify({ t: 'nav', url: t.page.url(), title, production });
    for (const ws of t.viewers) if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }

  private async cast(t: Tab) {
    if (t.casting) await t.cdp.send('Page.stopScreencast').catch(() => undefined);
    const { w, h, dpr } = t.size;
    await t.page.bringToFront().catch(() => undefined); // in a window with several tabs only the front one is painted, so only it sends frames
    await this.sizePage(t, t.page, t.cdp);
    await t.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: Math.round(w * dpr), maxHeight: Math.round(h * dpr), everyNthFrame: 1 }).catch(() => undefined);
    t.casting = true;
  }

  private dropTab(t: Tab, why: string) {
    clearTimeout(t.idle);
    clearInterval(t.pickTimer);
    if (t.con?.dialog) clearTimeout(t.con.dialog.timer);
    this.tabs.delete(t.key);
    for (const ws of t.viewers) { try { ws.close(4410, why.slice(0, 100)); } catch { /* gone */ } }
    t.viewers.clear();
    this.maybeQuit();
  }

  private async closeTab(t: Tab) {
    this.dropTab(t, 'Closed to make room');
    for (const p of t.con ? [...t.con.stack].reverse() : [t.page]) await p.close().catch(() => undefined);
  }

  private maybeQuit() {
    if (this.tabs.size || !this.context) return;
    clearTimeout(this.browserIdle);
    this.browserIdle = setTimeout(() => { if (!this.tabs.size) void this.context?.close().catch(() => undefined); }, BROWSER_IDLE_MS);
    this.browserIdle.unref();
  }

  /** A Browser window connected. Text frames are JSON commands; frames back are JPEG (binary) or JSON nav updates. */
  async attach(ws: WebSocket, key: string) {
    // Listen before the tab exists: the window sends its size the moment it connects, and that must not be lost.
    const early: string[] = [];
    let ready: Tab | null = null, draining = false;
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      if (ready) void this.dispatch(ready, String(raw));
      else if (draining || early.length < 50) early.push(String(raw)); // capped only while there is no tab yet
    });
    ws.on('error', () => ws.terminate());
    let t: Tab;
    // A console job's key names a tab that only exists while its job does; a window for a finished one must not make a blank browser tab.
    if (/:console-[^:]+$/.test(key) && !this.tabs.has(key)) { try { ws.close(4404, 'No console job running'); } catch { /* gone */ } return; }
    try { t = await this.tab(key); } catch (err) { try { ws.close(4500, String((err as Error).message).slice(0, 100)); } catch { /* gone */ } return; }
    if (ws.readyState !== WebSocket.OPEN) return;
    clearTimeout(t.idle);
    t.viewers.add(ws);
    ws.on('close', () => {
      t.viewers.delete(ws);
      if (!t.viewers.size && this.tabs.get(key) === t && !t.held) {
        t.idle = setTimeout(() => void this.closeTab(t).catch(() => undefined), TAB_IDLE_MS);
        t.idle.unref();
      }
    });
    this.attachNotices(t, key);
    // What came before the tab, in order; anything arriving meanwhile joins the end of `early`, so nothing overtakes it.
    draining = true;
    while (early.length) await this.dispatch(t, early.shift()!);
    ready = t;
    if (!t.casting || t.con) await this.cast(t); // no size message yet: start with the default size (a console tab never gets one, so a new viewer restarts the picture to get its first frame)
    void this.sendNav(t).catch(() => undefined);
    if (t.picking || t.picks.size) { // a window opened again shows its picks and pick mode as they are
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'pickMode', on: t.picking }));
      this.sendPicks(t);
    }
  }

  /**
   * What a window that has just connected is told: the memory warning from the Chrome start (only a Browser window's start, only a
   * window of the owner's, not a console job's tab, and only within HEADROOM_NOTE_MS) and the no-sandbox notice. A window keeps one
   * message, so when both apply they are sent as one notice (error level) and neither hides the other.
   */
  private attachNotices(t: Tab, key: string): void {
    const note = this.headroomNote;
    let memory: string | null = null;
    if (note?.text && note.forWindow && !/:console-[^:]+$/.test(key) && Date.now() - note.at < HEADROOM_NOTE_MS) { memory = note.text; this.headroomNote = null; }
    const sandbox = this.sandboxed ? null : "Running without Chrome's sandbox (Ubuntu needs an AppArmor rule for it). Only open sites you trust.";
    if (memory && sandbox) this.notice(t, `${memory} ${sandbox}`);
    else if (memory) this.notice(t, memory, 'warning');
    else if (sandbox) this.notice(t, sandbox);
  }

  /** A command from a Browser window. Input and pick commands queue per tab, so they reach Chromium in the order sent. */
  private dispatch(t: Tab, raw: string): Promise<unknown> {
    let m: Record<string, unknown>;
    try { m = JSON.parse(raw) as Record<string, unknown>; } catch { return Promise.resolve(); }
    if (!QUEUED.has(String(m.t))) {
      const done = this.command(t, m).catch(() => undefined);
      return NAVIGATION.has(String(m.t)) ? Promise.resolve() : done; // a slow load must not hold up what came after it
    }
    // Each command waits for Chromium's answer to the one before, so moves still waiting are merged: only the latest
    // position matters. Anything else queued ends the merging, so a move never jumps ahead of a press or release.
    if (m.t === 'mouse' && m.type === 'move') {
      if (t.waitingMove) { t.waitingMove.m = m; return t.input; }
      const slot = { m };
      t.waitingMove = slot;
      t.input = t.input.then(() => { if (t.waitingMove === slot) t.waitingMove = undefined; return this.command(t, slot.m); }).catch(() => undefined);
      return t.input;
    }
    t.waitingMove = undefined;
    t.input = t.input.then(() => this.command(t, m)).catch(() => undefined);
    return t.input;
  }

  private async command(t: Tab, m: Record<string, unknown>) {
    this.lastTab = t;
    const n = (v: unknown, lo: number, hi: number, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
    const mods = n(m.mods, 0, 15);
    await this.tap(t, m);
    switch (m.t) {
      case 'size': {
        // A console tab keeps its fixed page size (CONSOLE_SIZE): a window that watches it never resizes the page the job works on.
        if (t.con) return;
        const size = { w: Math.round(n(m.w, 200, 8000, 1280)), h: Math.round(n(m.h, 150, 4000, 800)), dpr: n(m.dpr, 0.5, 4, 1) };
        if (t.casting && size.w === t.size.w && size.h === t.size.h && size.dpr === t.size.dpr) return void this.cast(t).catch(() => undefined); // a new viewer: force a frame
        t.size = size;
        return this.cast(t);
      }
      case 'go': {
        const url = normalizeUrl(String(m.url ?? ''));
        if (!url) return;
        if (await isCodeWorksTarget(new URL(url))) return this.notice(t, 'CodeWorks itself can\'t be opened inside its own browser window.');
        const mine = t.goSeq = (t.goSeq ?? 0) + 1, others = t.opening ?? 0;
        t.opening = others + 1;
        await t.page.goto(url, { timeout: 30_000 }).catch((err) => {
          const why = (err as Error).message.split('\n')[0];
          if (!/ERR_BLOCKED_BY_CLIENT/.test(why) && !supersededBy(t, mine, others, why)) this.notice(t, `Couldn't open ${url}: ${why}`); // blocked: the gate already said why; superseded: another open took its place
        }).finally(() => { t.opening = Math.max(0, (t.opening ?? 1) - 1); });
        return;
      }
      case 'reach': t.reach = m.reach === 'world' ? 'world' : 'ours'; return;
      case 'back': await t.page.goBack({ timeout: 15_000 }).catch(() => undefined); return;
      case 'forward': await t.page.goForward({ timeout: 15_000 }).catch(() => undefined); return;
      case 'reload': await t.page.reload({ timeout: 30_000 }).catch(() => undefined); return;
      case 'mouse': {
        const type = ({ down: 'mousePressed', up: 'mouseReleased', move: 'mouseMoved' } as Record<string, string>)[String(m.type)];
        if (!type) return;
        const button = ['left', 'middle', 'right'].includes(String(m.button)) ? String(m.button) : (type === 'mouseMoved' ? 'none' : 'left');
        // Pick's inspect mode selects only what is hovered: a press that arrives before its move would reach the page.
        if (t.picking && type === 'mousePressed') await t.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: n(m.x, 0, 8000), y: n(m.y, 0, 8000), button: 'none', modifiers: mods } as never);
        await t.cdp.send('Input.dispatchMouseEvent', { type, x: n(m.x, 0, 8000), y: n(m.y, 0, 8000), button, clickCount: n(m.clicks, 0, 3, type === 'mouseMoved' ? 0 : 1), modifiers: mods } as never);
        return;
      }
      case 'wheel':
        await t.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: n(m.x, 0, 8000), y: n(m.y, 0, 8000), deltaX: n(m.dx, -5000, 5000), deltaY: n(m.dy, -5000, 5000), modifiers: mods } as never);
        return;
      case 'key': {
        const down = m.type === 'down';
        const text = typeof m.text === 'string' && m.text.length <= 4 ? m.text : '';
        await t.cdp.send('Input.dispatchKeyEvent', {
          type: down ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp', key: String(m.key ?? '').slice(0, 32), code: String(m.code ?? '').slice(0, 32),
          text: down ? text : undefined, unmodifiedText: down ? text : undefined, windowsVirtualKeyCode: n(m.keyCode, 0, 255), modifiers: mods,
        } as never);
        return;
      }
      case 'text':
        if (typeof m.text === 'string' && m.text.length <= 100_000) await t.cdp.send('Input.insertText', { text: m.text });
        return;
      case 'pick': return this.setPicking(t, m.on === true);
      case 'unpick': if (typeof m.id === 'string') t.picks.delete(m.id); this.sendPicks(t); return;
      case 'clearPicks': t.picks.clear(); this.sendPicks(t); return;
      case 'picksDone': if (Array.isArray(m.ids)) await this.donePicking(t.key, m.ids.filter((x): x is string => typeof x === 'string').slice(0, 50)); return;
    }
  }

  /** Pick mode on or off: Chromium's inspect mode (hover outlines, a click selects; the page never sees that click). */
  private async setPicking(t: Tab, on: boolean) {
    t.picking = on;
    if (on) {
      await t.cdp.send('DOM.enable');
      await t.cdp.send('Overlay.enable');
      await t.cdp.send('Overlay.setInspectMode', { mode: 'searchForNode', highlightConfig: HIGHLIGHT } as never);
    } else {
      await t.cdp.send('Overlay.setInspectMode', { mode: 'none', highlightConfig: {} } as never).catch(() => undefined);
      await t.cdp.send('Overlay.hideHighlight').catch(() => undefined);
    }
    const msg = JSON.stringify({ t: 'pickMode', on });
    for (const ws of t.viewers) if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }

  private async rectOf(t: Tab, backendNodeId: number): Promise<PickRect | null> {
    const bm = await t.cdp.send('DOM.getBoxModel', { backendNodeId }).catch(() => null) as { model?: { border: number[] } } | null;
    const q = bm?.model?.border;
    if (!q || q.length < 8) return null;
    const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  /** A click in pick mode: read the element in the page, and keep a PNG of it as it looks right now. */
  private async onPicked(t: Tab, backendNodeId: number) {
    // Checked and reserved before the first await: both presses of a double-click send this event for the same element.
    if (t.pending.has(backendNodeId) || [...t.picks.values()].some((p) => p.backendNodeId === backendNodeId)) return; // picked already
    if (t.picks.size + t.pending.size >= MAX_PICKS) return this.notice(t, `At most ${MAX_PICKS} picks at once: send these to Claude or remove some first.`);
    t.pending.add(backendNodeId);
    try { await this.readPick(t, backendNodeId); } finally { t.pending.delete(backendNodeId); }
  }

  private async readPick(t: Tab, backendNodeId: number) {
    const { object } = await t.cdp.send('DOM.resolveNode', { backendNodeId }) as { object: { objectId?: string } };
    if (!object.objectId) throw new Error('that element is gone');
    let info: PickInfo;
    try {
      const r = await t.cdp.send('Runtime.callFunctionOn', { functionDeclaration: PICK_INFO_FN, objectId: object.objectId, returnByValue: true }) as { result: { value?: unknown }; exceptionDetails?: unknown };
      // It ran in the page's own world, so its answer is the page's: only well-formed fields are kept.
      const clean = r.exceptionDetails ? null : cleanPickInfo(r.result.value);
      if (!clean) throw new Error('the page would not say what it is');
      info = clean;
    } finally { await t.cdp.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => undefined); }
    const rect = await this.rectOf(t, backendNodeId);
    let png: Buffer | null = null;
    if (rect && rect.w >= 1 && rect.h >= 1) {
      // What the owner sees: the part of the element inside the window, with a little room around it. The clip is in page
      // coordinates, so the scroll position is added to the on-screen box.
      await t.cdp.send('Overlay.hideHighlight').catch(() => undefined);
      const lm = await t.cdp.send('Page.getLayoutMetrics') as { cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } };
      const v = lm.cssVisualViewport, pad = 8;
      const x0 = Math.max(0, rect.x - pad), y0 = Math.max(0, rect.y - pad);
      const x1 = Math.min(v.clientWidth, rect.x + rect.w + pad), y1 = Math.min(v.clientHeight, rect.y + rect.h + pad);
      if (x1 - x0 >= 2 && y1 - y0 >= 2) {
        const shot = await t.cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: x0 + v.pageX, y: y0 + v.pageY, width: x1 - x0, height: y1 - y0, scale: 1 } }) as { data: string };
        png = Buffer.from(shot.data, 'base64');
      }
    }
    const id = `p${++t.pickSeq}`;
    t.picks.set(id, { id, n: 0, backendNodeId, info, png, pageUrl: t.page.url(), title: await t.page.title().catch(() => ''), rect });
    this.sendPicks(t, id);
  }

  /** The picks to every viewer (numbered in order), and keep their outlines following the page while there are any. */
  private sendPicks(t: Tab, picked?: string) {
    let n = 0;
    for (const p of t.picks.values()) p.n = ++n;
    const list = [...t.picks.values()].map((p) => ({ id: p.id, n: p.n, rect: p.rect, pageUrl: p.pageUrl, tag: p.info.tag, text: p.info.text, selector: p.info.selector, hasShot: !!p.png }));
    const msg = JSON.stringify({ t: 'picks', picks: list, picked });
    for (const ws of t.viewers) if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    t.lastRects = JSON.stringify(list.map((p) => p.rect));
    if (t.picks.size && !t.pickTimer) {
      t.pickTimer = setInterval(() => void this.followPicks(t).catch(() => undefined), 400);
      t.pickTimer.unref();
    } else if (!t.picks.size) { clearInterval(t.pickTimer); t.pickTimer = undefined; }
  }

  /** Scrolling, resizing or a page change moves (or removes) picked elements: their outlines follow. */
  private async followPicks(t: Tab) {
    if (t.following || !t.viewers.size || !t.picks.size) return; // one run at a time: a busy page answers late
    t.following = true;
    try {
      for (const p of t.picks.values()) p.rect = await this.rectOf(t, p.backendNodeId);
      const rects = JSON.stringify([...t.picks.values()].map((p) => p.rect));
      if (rects === t.lastRects) return;
      t.lastRects = rects;
      const msg = JSON.stringify({ t: 'pickRects', rects: Object.fromEntries([...t.picks.values()].map((p) => [p.id, p.rect])) });
      for (const ws of t.viewers) if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    } finally { t.following = false; }
  }

  /** The picks of a Browser window, for sending to Claude (route /api/browser/pick). */
  picksOf(key: string, ids: string[]): PickItem[] | null {
    const t = this.tabs.get(key);
    if (!t) return null;
    return ids.map((id) => t.picks.get(id)).filter((p): p is PickItem => !!p);
  }
  /** After their message reached the message box (the window says so): the picks are cleared and pick mode ends. */
  async donePicking(key: string, ids: string[]) {
    const t = this.tabs.get(key);
    if (!t) return;
    for (const id of ids) t.picks.delete(id);
    this.sendPicks(t);
    if (!t.picks.size) await this.setPicking(t, false).catch(() => undefined);
  }

  private notice(t: Tab, text: string, level?: 'warning') {
    const msg = JSON.stringify({ t: 'notice', text, ...(level ? { level } : {}) });
    for (const ws of t.viewers) if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }

  /** A PNG of what this window's tab shows (or the whole page), plus where it is. */
  /** Run `fn` on what a Browser window shows right now (no reload, same login, dialogs as open): "To Design board". */
  async withTab<T>(key: string, fn: (page: Page) => Promise<T>): Promise<T | null> {
    const t = this.tabs.get(key);
    if (!t || !t.page.url() || t.page.url() === 'about:blank') return null;
    return await fn(t.page);
  }

  /** What a window's tab shows now: its address ('' while blank) and when the tab was opened; null when the window has no tab. */
  tabInfo(key: string): { url: string; created: number } | null {
    const t = this.tabs.get(key);
    if (!t) return null;
    const url = t.page.url();
    return { url: url === 'about:blank' ? '' : url, created: t.created ?? 0 };
  }

  /**
   * Open `url` again in a window's tab (Mark up, after the browser restarted and the tab came back blank), and wait for it
   * to load (`timeoutMs`, 25 s unless told otherwise). The same checks as the address bar's 'go', and then the request gate
   * every page goes through (CodeWorks's own ports, "Our sites"): 'refused' when the address is one
   * of those, 'failed' when the page didn't load, null when the window has no tab. When the window itself opened the same
   * address a moment ago (it does, after a dropped connection comes back blank), that load is waited for instead of
   * starting another; and a load cut short by such an open counts as loaded when the tab ends on the address.
   */
  async reopen(key: string, rawUrl: string, timeoutMs = 25_000): Promise<'opened' | 'refused' | 'failed' | null> {
    const t = this.tabs.get(key);
    if (!t) return null;
    const href = normalizeUrl(rawUrl);
    if (!href || !/^https?:/i.test(href)) return 'refused';
    const u = new URL(href);
    if (await isCodeWorksTarget(u)) return 'refused';
    const settled = () => /^https?:/i.test(t.page.url()) && sameAddress(t.page.url(), href);
    // Everything below together takes `timeoutMs` at most: each wait gets what is left of it.
    const until = Date.now() + timeoutMs;
    const left = () => Math.max(1, until - Date.now());
    const waitLoaded = () => t.page.waitForLoadState('load', { timeout: left() }).then(() => true, () => false);
    // Another open of the same address took the tab over: wait for it to commit and load (a different page taking it is no help).
    const takenOver = async () => {
      const stop = Math.min(until, Date.now() + 10_000);
      while (Date.now() < stop) {
        if (settled()) return (await waitLoaded()) && settled();
        if (/^https?:/i.test(t.page.url())) return false; // some other page is there
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    };
    if (settled()) return (await waitLoaded()) && settled() ? 'opened' : 'failed';
    const mine = t.goSeq = (t.goSeq ?? 0) + 1, others = t.opening ?? 0;
    t.opening = others + 1;
    const loaded = await t.page.goto(href, { waitUntil: 'load', timeout: left() }).then(() => true, async (err: Error) => {
      const why = err.message.split('\n')[0];
      if (INTERRUPTED.test(why) && supersededBy(t, mine, others, why)) return await takenOver(); // another open took over: wait for that one, and it must be this page
      if (!/ERR_BLOCKED_BY_CLIENT/.test(why)) this.notice(t, `Couldn't open ${href}: ${why}`);
      return false;
    }).finally(() => { t.opening = Math.max(0, (t.opening ?? 1) - 1); });
    if (!loaded || !/^https?:/i.test(t.page.url())) return 'failed';
    return 'opened';
  }

  async screenshot(key: string, fullPage: boolean): Promise<{ png: Buffer; url: string; title: string } | null> {
    const t = this.tabs.get(key);
    if (!t) return null;
    const png = await t.page.screenshot({ type: 'png', fullPage, timeout: 30_000 });
    return { png, url: t.page.url(), title: await t.page.title().catch(() => '') };
  }

  /**
   * Before / after (services/beforeAfter.ts): a PNG of exactly what this window's tab shows (the visible part of the
   * page, without Pick's hover outline), with where the page is scrolled to and its size in CSS pixels. Null when the
   * window has no tab or nothing open.
   */
  async windowShot(key: string): Promise<WindowShot | null> {
    const t = this.tabs.get(key);
    if (!t || !/^https?:/i.test(t.page.url())) return null;
    return this.shoot(t);
  }

  /**
   * The after picture: the page of the before picture loaded again (a reload when the tab still shows it, else it is
   * opened again, through the same gate as everything else), given time to settle, scrolled back to where the before
   * picture was, and photographed the same way. Null when the window has no tab.
   */
  async afterShot(key: string, before: { url: string; scroll: { x: number; y: number } }, settleMs = AFTER_SETTLE_MS): Promise<WindowShot | null> {
    const t = this.tabs.get(key);
    if (!t || !/^https?:/i.test(before.url)) return null;
    if (t.page.url() === before.url) await t.page.reload({ waitUntil: 'load', timeout: 30_000 }).catch(() => undefined);
    else await t.page.goto(before.url, { waitUntil: 'load', timeout: 30_000 }).catch(() => undefined);
    await t.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, settleMs));
    const x = Math.max(0, Math.round(before.scroll.x)), y = Math.max(0, Math.round(before.scroll.y));
    if (x || y) {
      await t.cdp.send('Runtime.evaluate', { expression: `window.scrollTo(${x}, ${y})` }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!/^https?:/i.test(t.page.url())) return null;
    return this.shoot(t);
  }

  private async shoot(t: Tab): Promise<WindowShot> {
    if (t.picking) await t.cdp.send('Overlay.hideHighlight').catch(() => undefined);
    const lm = await t.cdp.send('Page.getLayoutMetrics').catch(() => null) as { cssVisualViewport?: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } } | null;
    const v = lm?.cssVisualViewport;
    const png = await t.page.screenshot({ type: 'png', timeout: 30_000 });
    return {
      png, url: t.page.url(), title: await t.page.title().catch(() => ''),
      scroll: { x: v?.pageX ?? 0, y: v?.pageY ?? 0 }, width: Math.round(v?.clientWidth ?? t.size.w), height: Math.round(v?.clientHeight ?? t.size.h),
    };
  }

  /* ------------------------------------------------ console tabs (the console helper's jobs) ------------------------------------------------ */

  /** A tab for a console job: no window watches it, it is held open until releaseConsoleTab, and it opens any site (not "our sites" only). */
  async openConsoleTab(key: string, url: string, o: { downloadDir: string }): Promise<void> {
    const href = normalizeUrl(url);
    if (!href || !/^https?:/i.test(href)) throw new Error('Only http(s) addresses open in the console browser.');
    const u = new URL(href);
    if (isCodeWorksAddress(u)) throw new Error("CodeWorks itself can't be opened inside its own browser.");
    const existing = this.tabs.get(key);
    if (existing?.con) { existing.held = true; return; }
    fs.mkdirSync(o.downloadDir, { recursive: true, mode: 0o700 });
    const t = await this.tab(key, { downloadDir: o.downloadDir });
    await t.page.goto(href, { timeout: 30_000 }).catch(() => undefined); // a page that won't load shows as the browser's error page: look() tells the helper
  }

  /** The job is over: the tab closes like any other 15 minutes after its last viewer leaves. */
  releaseConsoleTab(key: string): void {
    const t = this.tabs.get(key);
    if (!t?.con) return;
    t.held = false;
    if (!t.viewers.size && !t.idle) {
      t.idle = setTimeout(() => void this.closeTab(t).catch(() => undefined), TAB_IDLE_MS);
      t.idle.unref();
    }
  }

  hasConsoleTab(key: string): boolean { return !!this.tabs.get(key)?.con; }

  /** A popup of a console tab (Sign in with Google, an OAuth consent window) stays open and becomes the page the tab shows. */
  private consolePopup(t: Tab, p: Page) {
    const con = t.con;
    if (!con || con.stack.includes(p) || this.tabs.get(t.key) !== t) return;
    con.stack.push(p);
    this.wirePage(t, p);
    this.switchTo(t, p);
  }

  private popupClosed(t: Tab, p: Page) {
    const con = t.con;
    if (!con) return;
    con.stack = con.stack.filter((x) => x !== p);
    con.cdps.delete(p);
    if (con.dialog?.d.page() === p) this.clearDialog(t);
    if (t.page === p) this.switchTo(t, con.stack[con.stack.length - 1]); // back to the newest page still open: the opener when no other popup is
  }

  /** Make `page` the tab's current page now (reads and actions use it at once); the screencast and viewer input follow. */
  private switchTo(t: Tab, page: Page) {
    const con = t.con;
    if (!con) return;
    t.page = page;
    con.switching = con.switching.then(async () => {
      const target = t.page;
      if (t.cdp === con.cdps.get(target) || !this.context) return;
      if (t.casting) await t.cdp.send('Page.stopScreencast').catch(() => undefined);
      t.casting = false;
      let cdp = con.cdps.get(target);
      if (!cdp) {
        cdp = await this.context.newCDPSession(target);
        this.wireCdp(t, cdp);
        con.cdps.set(target, cdp);
        await this.sizePage(t, target, cdp);
      }
      t.cdp = cdp;
      if (t.viewers.size) await this.cast(t);
      void this.sendNav(t).catch(() => undefined);
    }).catch(() => undefined);
  }

  private clearDialog(t: Tab) {
    if (t.con?.dialog) clearTimeout(t.con.dialog.timer);
    if (t.con) t.con.dialog = null;
  }

  private async endDialog(t: Tab, accept: boolean, text?: string) {
    const slot = t.con?.dialog;
    if (!slot) return;
    this.clearDialog(t);
    await (accept ? slot.d.accept(text) : slot.d.dismiss()).catch(() => undefined);
  }

  /** A download: a console tab's goes into its job's folder (owner-only), any other tab's is cancelled. */
  private async onDownload(p: Page, d: Download) {
    const t = this.tabOfPage(p);
    if (!t?.con) return void d.cancel().catch(() => undefined);
    try {
      fs.mkdirSync(t.con.downloadDir, { recursive: true, mode: 0o700 });
      const base = path.basename(d.suggestedFilename()).replace(/[^\w.@+()-]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'download';
      let name = base, n = 1;
      while (fs.existsSync(path.join(t.con.downloadDir, name))) name = `${++n}-${base}`;
      const file = path.join(t.con.downloadDir, name);
      await d.saveAs(file);
      fs.chmodSync(file, 0o600);
      t.con.downloads.push(file);
    } catch { /* a download that fails is simply not listed */ }
  }

  /** The page of a console tab as text with a reference (e12) on each thing that can be acted on, plus what is waiting. */
  async look(key: string, o: { shotPath?: string; secrets?: () => string[] } = {}): Promise<ConsoleLook> {
    const t = this.consoleTab(key);
    // After the tab's other work (an action still under way), not alongside it: a read of a page half way through a click is no use.
    const run = t.input.then(() => this.readPage(t, o));
    t.input = run.catch(() => undefined);
    return run;
  }

  private async readPage(t: Tab, o: { shotPath?: string; secrets?: () => string[] }): Promise<ConsoleLook> {
    await t.con!.switching;
    const page = t.page;
    // Nothing the helper reads may hold a secret (the saved Google password): hidden in every text, whatever the page did with it.
    const mask = (s: string) => maskSecrets(s, o.secrets?.() ?? []);
    const dialog = t.con!.dialog?.d.message() ?? null;
    let snapshot: string;
    let title = '';
    if (dialog !== null) snapshot = '(A dialog is waiting and freezes the page: answer it with do: "dialog" first.)';
    else {
      title = mask(await page.title().catch(() => ''));
      snapshot = await page.ariaSnapshot({ mode: 'ai', timeout: 15_000 }).catch((e: Error) => `(The page could not be read: ${e.message.split('\n')[0]})`);
      snapshot = mask(await hidePasswords(page, snapshot));
      t.con!.lastSnapshot = snapshot;
      if (snapshot.length > SNAPSHOT_CAP) snapshot = snapshot.slice(0, SNAPSHOT_CAP) + '…cut';
    }
    const look: ConsoleLook = { url: mask(page.url()), title, snapshot, dialog: dialog === null ? null : mask(dialog), downloads: t.con!.downloads.map(mask) };
    // A popup is open (a sign-in window, say): the helper is told which windows the job has, so it knows it can close the popup.
    if (t.con!.stack.length > 1) {
      // A page with a dialog waiting answers nothing until the dialog goes: its title is left out (its address is enough).
      const frozen = (p: Page) => t.con!.dialog?.d.page() === p;
      look.windows = await Promise.all(t.con!.stack.map(async (p) => ({ title: frozen(p) ? '' : mask(await p.title().catch(() => '')), url: mask(p.url()), current: p === page })));
    }
    if (o.shotPath && dialog === null) {
      const skipped = await this.shootPage(page, o.shotPath, o.secrets?.() ?? []);
      if (skipped) look.shotSkipped = skipped;
      else look.shot = o.shotPath;
    }
    return look;
  }

  /**
   * The screenshot of a page, with every password box and every box holding the saved password covered over (the picture is
   * the one place the page's own pixels reach the helper). It is not taken at all when the saved password can be read on the
   * page: in its visible text, or inside a box that is not covered (a text box saying "password: ...", say), in any frame; or
   * when that can't be checked. Returns why it was skipped, or null when the file was written.
   */
  private async shootPage(page: Page, file: string, secrets: string[]): Promise<string | null> {
    const forms = [...new Set(secrets.filter(Boolean).flatMap((x) => [x, x.replace(/\s+/g, ' ').trim()]).filter(Boolean))];
    const TAG = 'data-cw-secret';
    const frames = page.frames();
    // In each frame: cover the boxes that equal a secret, and say whether a secret still shows (text, or inside an uncovered box).
    const check = (f: Frame) => f.evaluate(({ forms, tag }) => {
      const flat = (v: string) => v.replace(/\s+/g, ' ').trim();
      let shows = false;
      for (const el of Array.from(document.querySelectorAll('input, textarea'))) {
        const box = el as HTMLInputElement;
        if (box.type === 'password') continue; // covered whatever it holds
        const v = box.value ?? '';
        if (forms.some((x) => v === x || flat(v) === x)) el.setAttribute(tag, ''); // equal: covered
        else if (forms.some((x) => v.includes(x) || flat(v).includes(x))) shows = true;
      }
      const text = document.body?.innerText ?? '';
      if (forms.some((x) => text.includes(x) || flat(text).includes(x))) shows = true;
      return shows;
    }, { forms, tag: TAG }).catch(() => (f.isDetached() ? false : null));
    const clear = () => Promise.all(frames.map((f) => f.evaluate((tag) => document.querySelectorAll(`[${tag}]`).forEach((el) => el.removeAttribute(tag)), TAG).catch(() => undefined)));
    try {
      const results = await Promise.all(frames.map(check));
      if (results.some((r) => r === true)) return 'screenshot skipped: the saved password is visible on the page';
      if (results.some((r) => r === null)) return 'screenshot skipped: the page could not be checked for the saved password';
      const covers = frames.flatMap((f) => [f.locator('input[type=password]'), f.locator(`[${TAG}]`)]);
      await page.screenshot({ path: file, type: 'png', timeout: 15_000, mask: covers });
    } catch (e) {
      fs.rmSync(file, { force: true });
      throw e;
    } finally { await clear(); }
    fs.chmodSync(file, 0o600);
    return null;
  }

  private consoleTab(key: string): Tab {
    const t = this.tabs.get(key);
    if (!t?.con) throw new Error('This console job has no browser tab open.');
    return t;
  }

  /** What a reference is, as `role "name"` in the accessibility tree's words, for the history. */
  private describe(t: Tab, ref: string | undefined): string {
    const m = ref && new RegExp(`^\\s*-\\s+([\\w-]+)(?: "((?:[^"\\\\]|\\\\.)*)")?[^\\n]*\\[ref=${ref}\\]`, 'm').exec(t.con?.lastSnapshot ?? '');
    if (!m) return 'element';
    return m[2] ? `${m[1]} "${m[2].replace(/\\"/g, '"').slice(0, 80)}"` : m[1];
  }

  /** One action in a console tab, one after another with the tab's other input. Throws a plain sentence when it can't be done. What it says
   *  back (the history line and any error) never holds a secret (`secrets`: the saved Google password). */
  async act(key: string, a: ConsoleAction, o: ActOptions = {}): Promise<ActResult> {
    const t = this.consoleTab(key);
    const mask = (s: string) => maskSecrets(s, o.secrets?.() ?? []);
    const run = t.input.then(() => this.runAct(t, a, o)).then((r) => ({ did: mask(r.did) }), (e: unknown) => { throw new Error(mask(e instanceof Error ? e.message : String(e))); });
    t.input = run.catch(() => undefined);
    return run;
  }

  private async runAct(t: Tab, a: ConsoleAction, o: ActOptions): Promise<ActResult> {
    const con = t.con!;
    await con.switching;
    const page = t.page;
    const gone = () => new Error('That reference is no longer on the page: use console_look again for the current ones.');
    const need = (): Locator => {
      if (!a.ref || !/^(?:f\d+)?e\d+$/.test(a.ref)) throw new Error(`"${a.do}" needs a ref from console_look (like e12).`);
      return page.locator(`aria-ref=${a.ref}`);
    };
    if (con.dialog && a.do !== 'dialog' && a.do !== 'wait' && a.do !== 'close') throw new Error(`A dialog is waiting ("${con.dialog.d.message().slice(0, 100)}"): answer it with do: "dialog" first.`);
    const text = a.text ?? '';
    const shown = (s: string) => (s.length > 80 ? s.slice(0, 80) + '…' : s);
    // A dialog freezes the page and its action never ends: the action then stops being waited for, and the dialog is shown.
    const guard = <T>(work: Promise<T>): Promise<T | 'dialog'> => {
      work.catch(() => undefined);
      let wake = () => undefined as void;
      const woke = new Promise<'dialog'>((resolve) => { wake = () => resolve('dialog'); con.dialogWaiters.push(wake); });
      return Promise.race([work, woke]).finally(() => { const i = con.dialogWaiters.indexOf(wake); if (i >= 0) con.dialogWaiters.splice(i, 1); });
    };
    const settle = async (pause = false) => {
      if (pause) await new Promise((r) => setTimeout(r, 250)); // a click may open a popup
      await con.switching;
      await t.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
    };
    const opened = (r: unknown, line: string) => (r === 'dialog' ? `${line} (a dialog opened)` : line);
    // A click or key that closes its own window (a sign-in popup's Close button) ends with the window gone: that worked.
    const closing = <T>(work: Promise<T | 'dialog'>) => work.catch((e) => { if (page.isClosed()) return undefined; throw e; });
    const asPlain = (e: unknown): Error => {
      const msg = e instanceof Error ? e.message : String(e);
      if (/Timeout .* exceeded|waiting for locator/i.test(msg)) {
        // The call log says why it kept waiting: an element that is there but can't be used that way is not a missing one.
        const why = /(element is not [^\n]*|[^\n]*intercepts pointer events|[^\n]*not an <input>[^\n]*)/i.exec(msg)?.[1]?.replace(/^\s*-\s*/, '').trim();
        if (why && a.ref) return new Error(`Couldn't ${a.do} that: ${why.slice(0, 160)}`);
        return a.ref ? gone() : new Error(`Timed out: ${msg.split('\n')[0]}`);
      }
      return new Error(msg.split('\n')[0]);
    };
    try {
      let did: string;
      switch (a.do) {
        case 'click': {
          const loc = need(), what = this.describe(t, a.ref);
          did = opened(await closing(guard(loc.click({ timeout: ACT_TIMEOUT }))), `Clicked ${what}`);
          await settle(true);
          break;
        }
        case 'hover': {
          const loc = need(), what = this.describe(t, a.ref);
          await loc.hover({ timeout: ACT_TIMEOUT });
          did = `Hovered ${what}`;
          break;
        }
        case 'fill': case 'type': {
          const loc = need(), what = this.describe(t, a.ref);
          const secret = await loc.evaluate((el) => el instanceof HTMLInputElement && el.type === 'password', undefined, { timeout: ACT_TIMEOUT });
          if (a.do === 'fill') await loc.fill(text, { timeout: ACT_TIMEOUT }); else await loc.pressSequentially(text, { timeout: ACT_TIMEOUT });
          did = `${a.do === 'fill' ? 'Filled' : 'Typed into'} ${what}${a.do === 'fill' ? ' with' : ':'} "${secret ? '••••' : shown(text)}"`;
          await settle();
          break;
        }
        case 'press': {
          if (!a.key) throw new Error('"press" needs a key (like Enter).');
          const loc = a.ref ? need() : null;
          const what = loc ? ` on ${this.describe(t, a.ref)}` : '';
          const r = await closing(guard(loc ? loc.press(a.key, { timeout: ACT_TIMEOUT }) : page.keyboard.press(a.key)));
          did = opened(r, `Pressed ${a.key}${what}`);
          await settle(true);
          break;
        }
        case 'select': {
          const loc = need(), what = this.describe(t, a.ref);
          const values = (a.values ?? []).slice(0, 50);
          await loc.selectOption(values, { timeout: ACT_TIMEOUT });
          did = `Selected ${shown(values.map((v) => `"${v}"`).join(', '))} in ${what}`;
          await settle();
          break;
        }
        case 'check': case 'uncheck': {
          const loc = need(), what = this.describe(t, a.ref);
          if (a.do === 'check') await loc.check({ timeout: ACT_TIMEOUT }); else await loc.uncheck({ timeout: ACT_TIMEOUT });
          did = `${a.do === 'check' ? 'Checked' : 'Unchecked'} ${what}`;
          await settle();
          break;
        }
        case 'go': {
          const href = normalizeUrl(a.url ?? '');
          if (!href || !/^https?:/i.test(href)) throw new Error('"go" needs an http(s) address in url.');
          const u = new URL(href);
          if (await isCodeWorksTarget(u)) throw new Error("CodeWorks itself can't be opened inside its own browser.");
          await page.goto(href, { timeout: 30_000 }).catch((e: Error) => { if (!/ERR_BLOCKED_BY_CLIENT/.test(e.message)) throw e; throw new Error(`${u.host} was blocked by CodeWorks.`); });
          did = `Went to ${href}`;
          break;
        }
        case 'back': await page.goBack({ timeout: 15_000 }); did = 'Went back'; await settle(); break;
        case 'forward': await page.goForward({ timeout: 15_000 }); did = 'Went forward'; await settle(); break;
        case 'reload': await page.reload({ timeout: 30_000 }); did = 'Reloaded the page'; break;
        case 'wait': {
          const ms = Math.min(10_000, Math.max(0, Math.round(a.ms ?? 0)));
          if (ms) await new Promise((r) => setTimeout(r, ms)); else await page.waitForLoadState('load', { timeout: 10_000 }).catch(() => undefined);
          did = ms ? `Waited ${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)} s` : 'Waited for the page to load';
          break;
        }
        case 'dialog': {
          const slot = con.dialog;
          if (!slot) throw new Error('No dialog is waiting.');
          const kind = slot.d.type();
          await this.endDialog(t, a.accept !== false, a.text);
          did = `${a.accept === false ? 'Dismissed' : 'Accepted'} the ${kind} dialog`;
          await settle();
          break;
        }
        case 'scroll': {
          if (a.ref) { const loc = need(), what = this.describe(t, a.ref); await loc.scrollIntoViewIfNeeded({ timeout: ACT_TIMEOUT }); did = `Scrolled to ${what}`; }
          else { await page.evaluate(() => window.scrollBy(0, Math.round(window.innerHeight * 0.8))); did = 'Scrolled down'; }
          break;
        }
        case 'close': {
          // Only a popup window the job's own tab opened (a sign-in window, say): the job's tab itself stays until the job finishes.
          if (page === con.stack[0] || !con.stack.includes(page)) throw new Error("This is the job's own tab, which stays open until the job finishes; only a popup window it opened can be closed.");
          // A page with a dialog waiting answers nothing until the dialog goes, so its address names it instead of its title.
          const name = async (p: Page) => shown((con.dialog?.d.page() === p ? '' : await p.title().catch(() => '')) || p.url());
          const was = await name(page);
          await page.close({ runBeforeUnload: false });
          await settle();
          const now = await name(t.page);
          did = `Closed the popup window "${was}"; back on "${now}"`;
          break;
        }
        case 'signin': {
          const login = o.googleLogin?.();
          if (!login) throw new Error('No Google login saved in Settings › Console helper');
          await this.signIn(page, login);
          did = 'Signed in with the Google login saved in Settings (password not shown)';
          await settle();
          break;
        }
        default: throw new Error(`Unknown action "${String((a as { do?: unknown }).do)}".`);
      }
      return { did };
    } catch (e) { throw asPlain(e); }
  }

  /** Google's sign-in, typed by the server so the password never passes through the helper or the history. Typed only while the page is https://accounts.google.com. */
  private async signIn(page: Page, login: { email: string; password: string }) {
    // The saved login is typed only on Google's own sign-in page: https and exactly accounts.google.com, checked before the email and again before the password.
    const onGoogle = () => {
      let u: URL | null = null;
      try { u = new URL(page.url()); } catch { /* about:blank */ }
      if (!u || u.protocol !== 'https:' || u.hostname !== 'accounts.google.com') throw new Error(`The saved Google login is only typed on https://accounts.google.com pages; this page is ${u?.hostname || 'not a web page'}. Go to the Google sign-in page first.`);
    };
    onGoogle();
    const email = page.locator('input[type=email], input[name=identifier], input[autocomplete=username]').locator('visible=true').first();
    const password = page.locator('input[type=password]').locator('visible=true').first();
    if (await email.count()) {
      await email.fill(login.email, { timeout: ACT_TIMEOUT });
      await email.press('Enter', { timeout: ACT_TIMEOUT });
    } else if (!(await password.count())) throw new Error('There is no sign-in form on this page.');
    await password.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => { throw new Error('The password box did not appear (Google may be asking for something else: use console_look).'); });
    onGoogle();
    await password.fill(login.password, { timeout: ACT_TIMEOUT });
    await password.press('Enter', { timeout: ACT_TIMEOUT });
  }

  /** True when the profile holds a Google session (its SID cookie; only the names are looked at, never the values). It never starts the
   *  browser: asked while Chrome runs it reads the live cookies; otherwise it reads the profile's cookie file, which Chrome has
   *  closed, and when that can't be read (Chrome is starting up and holds it) the last answer stands. */
  async googleSignedIn(): Promise<boolean> {
    const isSession = (r: { domain: string; name: string }) => /(^|\.)google\.com$/.test(r.domain.replace(/^\./, '')) && (r.name === 'SID' || r.name === '__Secure-1PSID');
    if (this.context) {
      try { return (this.googleSeen = (await this.context.cookies()).some(isSession)); } catch { /* closing: read the file */ }
    }
    for (const rel of ['Default/Network/Cookies', 'Default/Cookies']) {
      const file = path.join(this.profileDir, rel);
      if (!fs.existsSync(file)) continue;
      let db: Database.Database | undefined;
      try {
        db = new Database(file, { readonly: true, fileMustExist: true });
        return (this.googleSeen = (db.prepare("SELECT host_key AS domain, name FROM cookies WHERE host_key LIKE '%google.com'").all() as Array<{ domain: string; name: string }>).some(isSession));
      } catch { return this.googleSeen ?? false; } finally { try { db?.close(); } catch { /* closed */ } }
    }
    return this.googleSeen ?? false;
  }
  private googleSeen: boolean | null = null;

  async close() { await this.context?.close().catch(() => undefined); this.proxy?.close(); stopDisplay(); }
}

/** The one browser hub of this process. */
export const browsers = new BrowserHub();
