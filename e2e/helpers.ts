import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
import { expect, type Page, type APIRequestContext, type Locator } from '@playwright/test';
import { recentAfterRun, recentList, type RecentFolder } from './recentFolders';

/**
 * The off-limits names (the private list ~/.config/codeworks/clean-check-offlimits.txt, or the file
 * CODEWORKS_CLEAN_CHECK_OFFLIMITS names), read at run time so no spec writes one, as one pattern that also finds a name
 * written with spaces inside it. No list where the home edition is under test (the home source, not a clean copy): an
 * error, so the spec fails instead of checking nothing. No list on a clean box or against a clean copy: a pattern that
 * matches nothing.
 */
export function offLimitsPattern(): RegExp {
  const file = process.env.CODEWORKS_CLEAN_CHECK_OFFLIMITS || path.join(os.homedir(), '.config', 'codeworks', 'clean-check-offlimits.txt');
  let names: string[] = [];
  try { names = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')); } catch { /* no list here */ }
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  // The source is the home one when its home profile says so (read as text: a kit may carry e2e/ alone, and then, with
  // no clean copy named, it counts as home; in the clean source that file hands over the clean profile).
  const profileFile = path.join(HERE, '..', 'server', 'src', 'profile', 'home.ts');
  const homeSource = !fs.existsSync(profileFile) || /edition:\s*'home'/.test(fs.readFileSync(profileFile, 'utf8'));
  if (!names.length && !CLEAN_COPY && homeSource) {
    throw new Error(`The private off-limits list ${file} is missing or empty, so this spec can't check its pictures; it is needed wherever the home edition is tested.`);
  }
  return names.length ? new RegExp(names.map((n) => [...n].map(esc).join('\\s*')).join('|'), 'i') : /(?!)/;
}

/** Log the page in. This server can never sign in with the password (only the trusted devices can), so
 * the e2e mints its session straight into CodeWorks' database (mintSessionId) and gives the page its cookie. The run's
 * global teardown deletes every session minted this way. */
export async function login(page: Page) {
  await page.addInitScript(() => { localStorage.setItem('cw-e2e', '1'); localStorage.setItem('cw-no-tour', '1'); });
  const base = new URL(process.env.CW_URL ?? 'https://serverhost:7443');
  // A test copy of the clean edition (CW_COPY_KEY) names its login cookie __Host-cw_sid: host-only, so set by address
  // (as https: Chromium refuses a Secure cookie for an http address here, but sends it to http://localhost).
  const cookie = process.env.CW_COPY_KEY
    ? { name: '__Host-cw_sid', value: await mintSessionId(), url: `https://${base.host}/`, httpOnly: true, secure: true, sameSite: 'Strict' as const }
    : { name: 'cw_sid', value: await mintSessionId(), domain: base.hostname, path: '/', httpOnly: true, secure: true, sameSite: 'Strict' as const };
  await page.context().addCookies([cookie]);
  await page.goto('/');
  await page.getByRole('button', { name: /New session/ }).first().waitFor();
}

/**
 * Open a docked window's "Choose what this window shows" menu and check it fits on the screen: every edge inside the
 * page (it once opened off the top for a window in the bottom row, 2026-11-23), then pick `item` from it.
 */
export async function chooseWindowKind(page: Page, view: string, item: string) {
  await page.locator(`[data-dock-id][data-view="${view}"]`).getByRole('button', { name: 'Choose what this window shows' }).click();
  const menu = page.getByTestId('window-menu');
  await expectOnScreen(page, menu, 'the window menu fits on the screen');
  await menu.getByRole('menuitem', { name: item, exact: true }).click();
}

/** Wait for `el` to show with every edge inside the page. */
export async function expectOnScreen(page: Page, el: Locator, message: string) {
  await el.waitFor();
  await expect.poll(async () => {
    const b = await el.boundingBox();
    const vp = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    return !!b && !!vp && b.y >= 0 && b.x >= 0 && b.y + b.height <= vp.height && b.x + b.width <= vp.width;
  }, { message }).toBe(true);
}

/** CSRF token for direct API calls from the logged-in page context. */
export async function csrf(page: Page): Promise<string> {
  return await page.evaluate(async () => (await (await fetch('/api/me')).json()).csrf);
}

export async function apiPost(page: Page, url: string, body: unknown, method = 'POST') {
  const token = await csrf(page);
  return await page.evaluate(async ({ url, body, token, method }) => {
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, { url, body, token, method });
}

export const SHOTS = path.resolve(HERE, '..', 'docs', 'screenshots');
export function shot(name: string) { fs.mkdirSync(SHOTS, { recursive: true }); return path.join(SHOTS, name); }
/** Hide elements for a picture (their text names off-limits places), keeping the layout. Playwright's own masks land
 * beside their targets on these pages (2026-10-14), so a picture taken with them still showed the text. Fails when
 * nothing matches, rather than leaving the text in the picture. */
export async function hideForShot(l: Locator) {
  if (await l.count() === 0) throw new Error('hideForShot: nothing to hide');
  await l.evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.visibility = 'hidden'; }));
}

export interface Clip { x: number; y: number; width: number; height: number }
/** A clip box for page.screenshot around these elements, cut to the part `within` shows (a scroller they sit in), so
 * a picture holds one window, dialog or panel and never the page around it (committed pictures are single-window crops
 * of the test project). Fails when one of them isn't on screen. */
export async function clipAround(locs: Locator[], within?: Locator): Promise<Clip> {
  const box = async (l: Locator) => {
    const b = await l.boundingBox();
    if (!b) throw new Error('clipAround: an element to crop to is not on screen');
    return b;
  };
  const bs = await Promise.all(locs.map(box));
  let x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  let right = Math.max(...bs.map((b) => b.x + b.width)), bottom = Math.max(...bs.map((b) => b.y + b.height));
  if (within) {
    const w = await box(within);
    x = Math.max(x, w.x); y = Math.max(y, w.y);
    right = Math.min(right, w.x + w.width); bottom = Math.min(bottom, w.y + w.height);
  }
  if (right - x < 1 || bottom - y < 1) throw new Error('clipAround: nothing of it is on screen');
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Marked-up pictures for Help.
 *
 * markUp draws, on top of the real page, a ring (an ellipse, the default) or a box (a rounded rectangle) around each
 * target, a round numbered badge at its top-left outside the shape, and an optional short label beside the badge. One
 * colour for every mark, a vivid orange-red with a thin white outline and a soft glow, which reads on CodeWorks' dark
 * and light themes alike. It is a single position:fixed, pointer-events:none layer at the highest z-index, so the page's
 * layout never moves, and clicks go through it. `within` (the window being cropped) keeps every mark inside that window.
 * Take the picture with clipAroundMarks (or a clip of your own) after markUp returns: it waits for the layer to be
 * painted. clear() (or unmark(page)) takes the layer away again.
 */
export interface Mark {
  target: Locator;
  /** The badge: the walkthrough step's number, or a short code ("A"). None: no badge (a label alone, if any). */
  n?: number | string;
  /** A few words beside the badge naming the part ("click to fold it open"). */
  label?: string;
  /** 'ring' (default): an ellipse around it; 'box': a rounded rectangle, better for wide or tall parts. */
  shape?: 'ring' | 'box';
  /** Which corner of the shape the badge and label sit at (default 'top-left'), outside the shape unless `inside`
   *  (for a big box whose outside corner would cover the very parts the picture shows). */
  at?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  inside?: boolean;
  /** Nudge the badge and label from where `at`/`inside` put them, in CSS pixels (right and down are positive), to
   *  keep them off the text or control beside the target. Still kept inside `within`. */
  dx?: number;
  dy?: number;
}
export interface MarkOptions {
  /** Keep the marks inside this element's box (the window the picture is a crop of). */
  within?: Locator;
  /** Room between a target and its shape, in CSS pixels (default 6). */
  pad?: number;
}
export interface Marked {
  /** The part of the page the marks cover (shapes, badges and labels), in page coordinates. */
  extent: Clip;
  clear(): Promise<void>;
}
export const MARK_COLOUR = '#ff3b1f';
const MARK_LAYER = 'cw-e2e-marks';

export async function markUp(page: Page, marks: Mark[], o: MarkOptions = {}): Promise<Marked> {
  const pad = o.pad ?? 6;
  const boxes = await Promise.all(marks.map(async (m, i) => {
    const b = await m.target.boundingBox();
    if (!b) throw new Error(`markUp: mark ${i + 1} (${m.label ?? m.n ?? 'no label'}) is not on screen`);
    return b;
  }));
  let within: Clip | null = null;
  if (o.within) {
    within = await o.within.boundingBox();
    if (!within) throw new Error('markUp: the element to keep the marks in is not on screen');
    const w = within;
    boxes.forEach((b, i) => {
      if (b.x >= w.x + w.width || b.y >= w.y + w.height || b.x + b.width <= w.x || b.y + b.height <= w.y) {
        throw new Error(`markUp: mark ${i + 1} (${marks[i].label ?? marks[i].n ?? 'no label'}) is outside the window: scroll it into view first`);
      }
    });
  }
  const spec = marks.map((m, i) => ({ box: boxes[i], n: m.n === undefined ? '' : String(m.n), label: m.label ?? '', shape: m.shape ?? 'ring', at: m.at ?? 'top-left', inside: !!m.inside, dx: m.dx ?? 0, dy: m.dy ?? 0 }));
  // Drawn in the page's own CSS pixels: CodeWorks zooms the whole page (html { zoom } by its text size, Shell.tsx), so
  // the boxes Playwright gives (screen pixels) are divided by that zoom, and the extent multiplied back.
  const extent = await page.evaluate(({ spec, within, pad, colour, id }) => {
    document.getElementById(id)?.remove();
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const css = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x / z, y: b.y / z, width: b.width / z, height: b.height / z });
    const lim = css(within ?? { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
    const inset = 4; // the stroke and its outline stay fully inside `within`
    const L = lim.x + inset, T = lim.y + inset, R = lim.x + lim.width - inset, B = lim.y + lim.height - inset;
    const layer = document.createElement('div');
    layer.id = id;
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:2147483647;';
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '1'); svg.setAttribute('height', '1');
    svg.style.cssText = `position:absolute;left:0;top:0;overflow:visible;filter:drop-shadow(0 0 5px ${colour}aa);`;
    layer.appendChild(svg);
    let ex0 = Infinity, ey0 = Infinity, ex1 = -Infinity, ey1 = -Infinity;
    const cover = (x0: number, y0: number, x1: number, y1: number) => { ex0 = Math.min(ex0, x0); ey0 = Math.min(ey0, y0); ex1 = Math.max(ex1, x1); ey1 = Math.max(ey1, y1); };
    const shape = (tag: string, attrs: Record<string, number | string>) => {
      for (const [stroke, w] of [['#ffffff', 8], [colour, 4]] as const) { // white outline under the colour
        const el = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
        el.setAttribute('fill', 'none'); el.setAttribute('stroke', stroke); el.setAttribute('stroke-width', String(w));
        svg.appendChild(el);
      }
    };
    const pill = (text: string, round: boolean) => {
      const el = document.createElement('div');
      el.textContent = text;
      el.style.cssText = `position:absolute;left:0;top:0;box-sizing:border-box;background:${colour};color:#fff;border:2px solid #fff;`
        + `font:700 ${round ? 15 : 13}px/1 system-ui,'Segoe UI',Roboto,sans-serif;white-space:nowrap;box-shadow:0 0 6px ${colour}aa,0 1px 3px #0008;`
        + (round ? 'min-width:28px;height:28px;border-radius:14px;display:flex;align-items:center;justify-content:center;padding:0 6px;'
          : 'height:24px;border-radius:12px;display:flex;align-items:center;padding:0 9px;');
      layer.appendChild(el);
      return el;
    };
    document.body.appendChild(layer);
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    for (const m of spec) {
      // The shape's box: the target's plus room, cut to `within`.
      const t = css(m.box);
      const ring = m.shape === 'ring';
      const grow = ring ? 0.12 : 0; // an ellipse a little wider than the box, so it rings the corners too
      let x0 = t.x - pad - t.width * grow, x1 = t.x + t.width + pad + t.width * grow;
      let y0 = t.y - pad - t.height * grow, y1 = t.y + t.height + pad + t.height * grow;
      x0 = clamp(x0, L, R); x1 = clamp(x1, L, R); y0 = clamp(y0, T, B); y1 = clamp(y1, T, B);
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.max(4, (x1 - x0) / 2), ry = Math.max(4, (y1 - y0) / 2);
      if (ring) shape('ellipse', { cx, cy, rx, ry });
      else shape('rect', { x: x0, y: y0, width: x1 - x0, height: y1 - y0, rx: 8, ry: 8 });
      cover(cx - rx - 6, cy - ry - 6, cx + rx + 6, cy + ry + 6); // the outline and the glow
      // The badge and its label at one of the shape's corners (top-left unless `at` says otherwise), just outside the
      // shape or just inside it; at a right-hand corner the label comes first, so the badge sits at the corner.
      const right = m.at.endsWith('right'), bottom = m.at.startsWith('bottom');
      const k = ring ? 0.7071 : 1;
      const corner = { x: cx + (right ? 1 : -1) * rx * k, y: cy + (bottom ? 1 : -1) * ry * k };
      const badge = m.n ? pill(m.n, true) : null;
      const label = m.label ? pill(m.label, false) : null;
      const bw = badge?.offsetWidth ?? 0, bh = badge?.offsetHeight ?? 0;
      const lw = label?.offsetWidth ?? 0, lh = label?.offsetHeight ?? 0;
      const gap = badge && label ? 4 : 0;
      const h = Math.max(bh, lh), w = bw + gap + lw;
      const lead = bw ? bw : 10; // how far the group reaches past the corner (the badge, or the label's end)
      let left: number, top: number;
      if (m.inside) {
        left = right ? corner.x - 8 - w : corner.x + 8;
        top = bottom ? corner.y - 8 - h : corner.y + 8;
      } else {
        left = right ? corner.x - w + lead * 0.75 : corner.x - lead * 0.75;
        top = bottom ? corner.y - h * 0.15 : corner.y - h * 0.85;
      }
      left = clamp(left + m.dx, L, R - w); top = clamp(top + m.dy, T, B - h);
      const [first, second] = right ? [label, badge] : [badge, label];
      const fw = right ? lw : bw;
      if (first) { first.style.left = `${left}px`; first.style.top = `${top + (h - first.offsetHeight) / 2}px`; }
      if (second) { second.style.left = `${left + fw + gap}px`; second.style.top = `${top + (h - second.offsetHeight) / 2}px`; }
      cover(left - 6, top - 6, left + w + 6, top + h + 6);
    }
    return { x: ex0 * z, y: ey0 * z, width: (ex1 - ex0) * z, height: (ey1 - ey0) * z };
  }, { spec, within, pad, colour: MARK_COLOUR, id: MARK_LAYER });
  // Two frames: the layer is laid out and painted before any picture is taken.
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  return { extent, clear: () => unmark(page) };
}

/** Take markUp's layer away (harmless when there is none). */
export async function unmark(page: Page): Promise<void> {
  await page.evaluate((id) => document.getElementById(id)?.remove(), MARK_LAYER);
}

/**
 * The clip box for a marked picture: the marks (markUp's extent) and these other elements, with `pad` pixels of room
 * around them (default 16), cut to `within` (the window, so the picture stays one window of the test project).
 */
export async function clipAroundMarks(marked: Marked, within: Locator, also: Locator[] = [], pad = 16): Promise<Clip> {
  const w = await within.boundingBox();
  if (!w) throw new Error('clipAroundMarks: the window to crop to is not on screen');
  const bs = [marked.extent];
  for (const l of also) {
    const b = await l.boundingBox();
    if (!b) throw new Error('clipAroundMarks: an element to crop to is not on screen');
    bs.push(b);
  }
  const x = Math.max(w.x, Math.min(...bs.map((b) => b.x)) - pad), y = Math.max(w.y, Math.min(...bs.map((b) => b.y)) - pad);
  const right = Math.min(w.x + w.width, Math.max(...bs.map((b) => b.x + b.width)) + pad);
  const bottom = Math.min(w.y + w.height, Math.max(...bs.map((b) => b.y + b.height)) + pad);
  if (right - x < 1 || bottom - y < 1) throw new Error('clipAroundMarks: nothing of it is inside the window');
  return { x: Math.round(x), y: Math.round(y), width: Math.round(right - x), height: Math.round(bottom - y) };
}

/** The picture of a Help page: the part of its article (the topic, Glossary or Index) that is on screen, without the
 * contents list beside it or the menu bar above. Pictures inside the article are hidden first: they are other
 * screenshots, and a whole-page one would be repeated here. */
export async function helpArticleClip(page: Page): Promise<Clip> {
  const article = page.getByTestId('help-article');
  const pics = article.locator('img');
  if (await pics.count()) await hideForShot(pics);
  return clipAround([article], article.locator('xpath=..'));
}

/** The throwaway project the e2e sessions work in (never one of the owner's). A test copy of CodeWorks names its own
 *  (CW_TEST_PROJECT, e.g. /home/dev/projects/test on the clean copy the Help pictures are taken on). */
export const TEST_PROJECT = process.env.CW_TEST_PROJECT ?? '/srv/www/test';
/** Matches the test project's line in the New session dialog's folder list (its path, at the end). */
export const TEST_PROJECT_OPTION = new RegExp(`${TEST_PROJECT.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`);
/** The test project as a web site served by Apache with PHP (a test copy names its own: CW_TEST_SITE). The sandbox site
 *  only lets the LAN in, so the box's LAN address. */
export const TEST_SITE = process.env.CW_TEST_SITE ?? 'http://192.168.200.100/test';
/** The run is against a test copy of the clean edition (marks-clean-kit.ts): parts only the home edition has are not
 *  there, so the specs leave their pictures alone (each keeps the one taken at home). */
export const CLEAN_COPY = !!process.env.CW_COPY_KEY;
/** The New session box's "Take a snapshot at start" (home only), clicked to say no snapshot: test sessions skip the
 *  snapshot. The clean edition has no snapshots, so there is nothing to click. */
export async function noSnapshot(dlg: Locator): Promise<void> {
  const box = dlg.getByRole('checkbox', { name: /Take a snapshot at start/ });
  if (await box.count()) await box.click();
}
/** The tmux socket CodeWorks' sessions run on (a test copy has its own: CODEWORKS_TMUX_SOCKET). */
export const TMUX_SOCKET = process.env.CODEWORKS_TMUX_SOCKET ?? 'codeworks';

/** The shared hook key (DATA_DIR/hook-token): speaks for calls that name no session, or a session no CodeWorks pane runs. */
export const sharedKey = (): string => fs.readFileSync(path.join(process.env.CODEWORKS_DATA_DIR ?? path.join(os.homedir(), '.codeworks'), 'hook-token'), 'utf8').trim();
/** A CodeWorks pane's own key: read from the 0600 file named by CODEWORKS_KEY_FILE in the pane's
 * tmux environment ("Authorization: Bearer <key>"). Needed for bridge/hook calls that name a session a pane runs. Never log it. */
export function sessionKey(tmuxName: string): string {
  let line = '';
  // A copy on another port than 7600 names it CODEWORKS_COPY_KEY_FILE (server/src/services/sessionKeys.ts PANE_KEY_ENV).
  for (const name of ['CODEWORKS_KEY_FILE', 'CODEWORKS_COPY_KEY_FILE']) {
    try { line = execFileSync('tmux', ['-L', TMUX_SOCKET, 'show-environment', '-t', `=${tmuxName}`, name], { encoding: 'utf8' }).trim(); } catch { /* none */ }
    // A copy's pane has CODEWORKS_KEY_FILE blanked (sessionKeys.ts paneKeyEnv): "CODEWORKS_KEY_FILE=" names no file, so read on.
    if (/=./.test(line)) break;
  }
  const file = /^CODEWORKS_(?:COPY_)?KEY_FILE=(.+)$/.exec(line)?.[1];
  if (!file) throw new Error(`The pane ${tmuxName} has no CODEWORKS_KEY_FILE in its tmux environment (socket ${TMUX_SOCKET})`);
  const key = /^Authorization:\s*Bearer\s+(\S+)/m.exec(fs.readFileSync(file, 'utf8'))?.[1];
  if (!key) throw new Error(`The key file of pane ${tmuxName} has no "Authorization: Bearer" line`);
  return key;
}
/** The key a call should carry: the pane's own when it speaks for that session, else the shared one. */
export const keyFor = (tmuxName?: string): string => (tmuxName ? sessionKey(tmuxName) : sharedKey());
/** CodeWorks itself on this box, as the bridge mod and the hooks call it (never through Apache): a test copy at
 *  CW_URL=http://localhost:<port> is 127.0.0.1:<port>; the live service is 127.0.0.1:7600. */
export const SERVER = (() => {
  const u = new URL(process.env.CW_URL ?? 'https://serverhost:7443');
  return u.protocol === 'http:' ? `http://127.0.0.1:${u.port || 80}` : 'http://127.0.0.1:7600';
})();

/** CodeWorks' database on this box (the e2e runs on this server, beside the service it tests). */
export const dbFile = () => path.join(process.env.CODEWORKS_DATA_DIR ?? path.join(os.homedir(), '.codeworks'), 'codeworks.db');

export type { RecentFolder } from './recentFolders';
/** global-setup.ts leaves the recent folders it read here for global-teardown.ts (both run in Playwright's main process). */
export const RECENT_SAVED = 'CW_E2E_RECENT_FOLDERS';


/** Open CodeWorks' database for a quick read or change. It must exist already: the e2e never makes one. */
async function openDb(file: string) {
  const { default: Database } = await import('better-sqlite3');
  return new Database(file, { fileMustExist: true });
}

/**
 * A browser session minted straight into CodeWorks' database, the way POST /api/login makes one (server/src/lib/auth.ts
 * createSession): how the e2e logs in, because this server can never sign in with the password. `ttlMs`: how long until it
 * lapses; the server slides it to a day on a later request. Returns its id, the value of the cw_sid cookie.
 * Its id goes into the run's list first (recordMinted), so global-teardown.ts deletes it after the run: left alone it
 * would last a day after its last use. It is not a login CodeWorks' own sign-in made (real_login = 0), so the server takes
 * the run for a test run and tells nothing outside CodeWorks about what it makes (server/src/lib/testRuns.ts isTestRun; a
 * new project starts no rules index refresh). A server too old to know the column refuses the insert: nothing is made.
 */
export async function mintSessionId(ttlMs = 30 * 60_000, file = dbFile()): Promise<string> {
  const id = randomBytes(32).toString('base64url');
  recordMinted(id);
  const now = Date.now();
  const db = await openDb(file);
  try {
    db.prepare('INSERT INTO auth_sessions (id, csrf, created, expires, real_login) VALUES (?,?,?,?,0)').run(id, randomBytes(24).toString('base64url'), now, now + ttlMs);
  } finally { db.close(); }
  return id;
}

/** When a session the e2e minted lapses (ms since the epoch), or null once it is gone. Reads that one row only. */
export async function sessionExpires(id: string, file = dbFile()): Promise<number | null> {
  const db = await openDb(file);
  try {
    return (db.prepare('SELECT expires FROM auth_sessions WHERE id = ?').get(id) as { expires: number } | undefined)?.expires ?? null;
  } finally { db.close(); }
}

/** Delete sessions the e2e minted, by their ids; never any other. Returns how many rows went. */
export async function forgetSessions(ids: string[], file = dbFile()): Promise<number> {
  if (!ids.length) return 0;
  const db = await openDb(file);
  try {
    const del = db.prepare('DELETE FROM auth_sessions WHERE id = ?');
    return db.transaction(() => ids.reduce((n, id) => n + del.run(id).changes, 0))();
  } finally { db.close(); }
}

/**
 * The run's list of the sessions it minted: global-setup.ts makes the file and names it in this environment variable,
 * which the test workers inherit; mintSessionId adds each id to it; global-teardown.ts deletes exactly those sessions.
 * The file holds live cookies, so it is 0600 in a folder of its own that is 0700, both made fresh for each run.
 */
export const MINTED_LIST = 'CW_E2E_MINTED_LIST';
const MINTED_DIR_PREFIX = 'cw-e2e-logins-';
const MINTED_FILE = 'minted-ids';
/** A session id as mintSessionId makes it: 32 random bytes in base64url. */
const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;

/** Before a run: make the list (a new 0700 folder in the temp directory, the file 0600) and name it in MINTED_LIST. */
export function startMintedList(): string {
  const dir = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), MINTED_DIR_PREFIX));
  fs.chmodSync(dir, 0o700);
  const list = path.join(dir, MINTED_FILE);
  fs.writeFileSync(list, '', { mode: 0o600, flag: 'wx' });
  fs.chmodSync(list, 0o600);
  process.env[MINTED_LIST] = list;
  return list;
}

/** Add a minted session's id to the run's list. It throws when the run has no list, and then the session is never
 *  made: nothing would delete it. */
function recordMinted(id: string): void {
  const list = process.env[MINTED_LIST];
  if (!list) throw new Error(`No list for minted sessions (${MINTED_LIST} is not set): run the e2e with e2e/playwright.config.ts, whose global setup makes it.`);
  fs.appendFileSync(list, `${id}\n`, { mode: 0o600 });
}

/** The list MINTED_LIST names, or null when it isn't one startMintedList made (then nothing is read or removed). */
function mintedList(): { list: string; dir: string } | null {
  const list = process.env[MINTED_LIST];
  if (!list) return null;
  const dir = path.dirname(list);
  const ours = path.basename(list) === MINTED_FILE && path.basename(dir).startsWith(MINTED_DIR_PREFIX) && path.resolve(path.dirname(dir)) === path.resolve(os.tmpdir());
  return ours ? { list, dir } : null;
}

/**
 * After a run: delete exactly the sessions it minted (by id; no other session is touched), then remove the list and
 * its folder. Returns how many ids the list held and how many of those sessions were still there, or null when the run
 * has no list. If the database can't be changed, it throws and the list stays where it was (still private).
 */
export async function forgetMinted(file = dbFile()): Promise<{ minted: number; deleted: number } | null> {
  const found = mintedList();
  delete process.env[MINTED_LIST];
  if (!found) return null;
  const ids = [...new Set(fs.readFileSync(found.list, 'utf8').split('\n').filter((s) => SESSION_ID.test(s)))];
  let deleted: number;
  try { deleted = await forgetSessions(ids, file); } catch (e) {
    throw new Error(`${(e as Error).message}; their ids are still in ${found.list}`, { cause: e });
  }
  fs.rmSync(found.dir, { recursive: true, force: true });
  return { minted: ids.length, deleted };
}

/** Where the e2e writes its results (playwright.config.ts: outputDir and the json report). */
export const TEST_RESULTS = path.resolve(HERE, '..', 'test-results');

/** Before a run: make these folders private to the account running the e2e (0700; made when missing). Failed tests
 *  leave traces there that hold the run's cookies, and other accounts on the box (www-data, openclaw) must not read them. */
export function keepResultsPrivate(dirs: string[]): void {
  for (const d of new Set(dirs.map((x) => path.resolve(x)))) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    fs.chmodSync(d, 0o700);
  }
}

/** The 'recentFolders' row as it is now (its raw text), or null when there is none. */
export async function readRecentRow(file = dbFile()): Promise<string | null> {
  const db = await openDb(file);
  try {
    return (db.prepare("SELECT v FROM kv WHERE k = 'recentFolders'").get() as { v: string } | undefined)?.v ?? null;
  } finally { db.close(); }
}

/** Take these folders out of the server's recent folders (the kv row 'recentFolders'; nothing else changes). */
export async function forgetRecent(paths: string[], file = dbFile()): Promise<void> {
  const db = await openDb(file);
  try {
    // One write transaction from read to write, so a session starting meanwhile can't be lost.
    db.transaction(() => {
      const row = db.prepare("SELECT v FROM kv WHERE k = 'recentFolders'").get() as { v: string } | undefined;
      const list = row ? (JSON.parse(row.v) as unknown) : null;
      if (!Array.isArray(list)) return;
      const kept = list.filter((r) => !(r && typeof r === 'object' && paths.includes((r as { path?: string }).path ?? '')));
      if (kept.length !== list.length) db.prepare("UPDATE kv SET v = ? WHERE k = 'recentFolders'").run(JSON.stringify(kept));
    }).immediate();
  } finally { db.close(); }
}

export { recentAfterRun } from './recentFolders';

/**
 * After an e2e run (global-teardown.ts): set the recent folders to recentAfterRun of the row global-setup.ts read before
 * it (`beforeRow`; null when there was none) and the row now. Returns what changed, or null when either row isn't a list
 * the server could read (then nothing is touched).
 */
export async function tidyRecent(beforeRow: string | null, file = dbFile()): Promise<{ changed: boolean; removed: string[]; restored: string[] } | null> {
  const before = beforeRow === null ? [] : recentList(beforeRow);
  if (!before) return null;
  const testRoots = [TEST_PROJECT];
  try { testRoots.push(fs.realpathSync(TEST_PROJECT)); } catch { /* not on this box */ }
  const isTest = (p: string) => testRoots.some((t) => p === t || p.startsWith(t + '/'));
  const exists = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const db = await openDb(file);
  try {
    return db.transaction(() => {
      const row = db.prepare("SELECT v FROM kv WHERE k = 'recentFolders'").get() as { v: string } | undefined;
      const now = row ? recentList(row.v) : [];
      if (!now) return null;
      const after = recentAfterRun(before, now, { exists, isTest });
      const changed = JSON.stringify(after) !== JSON.stringify(now);
      if (changed && !after.length && beforeRow === null) db.prepare("DELETE FROM kv WHERE k = 'recentFolders'").run();
      else if (changed) db.prepare("INSERT INTO kv (k, v) VALUES ('recentFolders', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(after));
      return {
        changed,
        removed: now.filter((r) => !after.some((a) => a.path === r.path)).map((r) => r.path),
        restored: after.filter((a) => !now.some((r) => r.path === a.path)).map((a) => a.path),
      };
    }).immediate();
  } finally { db.close(); }
}

export function tmux(...args: string[]): string {
  return execFileSync('tmux', ['-L', TMUX_SOCKET, ...args], { encoding: 'utf8' });
}

/** A throwaway tmux session running bash, registered under the cw- prefix so the UI can attach to it. */
export function bashSession(name: string, cwd = TEST_PROJECT) {
  try { tmux('kill-session', '-t', `=${name}`); } catch { /* none */ }
  tmux('new-session', '-d', '-s', name, '-x', '160', '-y', '40', '-c', cwd, 'bash', '--noprofile', '--norc');
  tmux('set-option', '-t', name, 'mouse', 'off');
  tmux('set-option', '-t', name, 'window-size', 'latest');
}

export function unusedRequest(_r: APIRequestContext) { void _r; }
