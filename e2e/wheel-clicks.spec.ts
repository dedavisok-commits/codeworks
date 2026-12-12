import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { TEST_PROJECT, apiPost, login, sessionKey } from './helpers';
import { endSession, resetLayout, openWorksheet } from './marks-kit-a';
import { local } from './marks-kit';
import { bridge as bridgeWith } from './console-kit';

// Take the wheel, clicked for real, on a tablet. The Dev
// Console window floats at 90 % text size (a CSS zoom on the window's body), the wheel is taken for a job of a haiku test
// session, and a tap (touch) and a click (mouse) on a spot of the wheel's picture must reach the plain Chrome's page at
// the matching spot of its screen: the page records each click's screen position (in its own CSS px; the plain Chrome runs
// 1920 x 1080 at scale 2 on a 3840 x 2160 screen) and the spec compares it with where on the picture it pressed.
//
// It starts a plain Chrome, x11vnc and a screen, so it runs only against a TEST COPY (its own port, data folder, tmux socket
// and therefore its own screen, never the live CodeWorks' wheel):
//   cd web && npm run build
//   cd server && CODEWORKS_PORT=<79xx> CODEWORKS_PREVIEW_PORT=<79yy> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwwheelclicks \
//     npx tsx src/index.ts
//   CW_COPY=wheel-clicks CW_URL=http://localhost:<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwwheelclicks \
//     npx playwright test -c e2e/playwright.config.ts wheel-clicks
// ($C a short folder: the wheel's socket path must stay under 100 bytes.) It saves no pictures.
test.skip(process.env.CW_COPY !== 'wheel-clicks' || !/^http:\/\/localhost:\d+/.test(process.env.CW_URL ?? ''),
  'Runs only against a test copy (CW_COPY=wheel-clicks, CW_URL=http://localhost:<port>); see the comment at the top.');
test.skip((process.env.CODEWORKS_TMUX_SOCKET ?? 'codeworks') === 'codeworks', 'Needs the test copy\'s own tmux socket (CODEWORKS_TMUX_SOCKET), never the live one.');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

const RUN = Date.now().toString(36);
const NAME = `Wheel clicks ${RUN}`;
/** The plain Chrome's screen in its own CSS px (services/wheel.ts WINDOW: 3840 x 2160 at scale 2). */
const SCREEN_CSS = { w: 1920, h: 1080 };
/** A tablet: its Chrome shows CodeWorks about 1480 x 924 CSS px (no page zoom there). */
const TABLET = { width: 1480, height: 924 };

interface Hit { kind: string; sx: number; sy: number }
const hits: Hit[] = [];
let site: http.Server;
let siteUrl = '';
let tmuxName = '';
let sessionId = '';
let jobId = '';

/** The page the plain Chrome opens: it fills its window and reports every click's screen position (CSS px) and pointer kind. */
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Click recorder</title>
<style>html,body{margin:0;height:100%;background:#0b6e6e;color:#fff;font:28px system-ui,sans-serif;cursor:crosshair}</style></head>
<body><p style="margin:24px">Click recorder</p><script>
addEventListener('click', function (e) {
  fetch('/hit?kind=' + encodeURIComponent(e.pointerType || 'mouse') + '&sx=' + e.screenX + '&sy=' + e.screenY);
});
</script></body></html>`;

test.beforeAll(async () => {
  site = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/hit') { hits.push({ kind: u.searchParams.get('kind') ?? '', sx: Number(u.searchParams.get('sx')), sy: Number(u.searchParams.get('sy')) }); res.writeHead(204).end(); return; }
    if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE); return; }
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok));
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
});

test.afterAll(async ({ browser }) => {
  const page = await tabletPage(browser).catch(() => null);
  try {
    if (page && jobId) await apiPost(page, `/api/console/jobs/${jobId}/wheel/return`, { project: TEST_PROJECT }).catch(() => undefined);
    if (jobId && sessionId) await bridgeWith('/api/mod/console/finish', { sessionId, id: jobId, summary: 'Wheel click test over.' }, tmuxName).catch(() => undefined);
    if (page) { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxName); }
  } finally {
    await page?.context().close();
    site.closeAllConnections();
    await new Promise((r) => site.close(r));
  }
});

async function tabletPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: TABLET, screen: TABLET, hasTouch: true, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await login(page);
  return page;
}

/** Where on the plain Chrome's screen (its CSS px) a point of the wheel's picture is: the picture shows the whole screen. */
async function screenSpot(canvas: Locator, fx: number, fy: number): Promise<{ x: number; y: number; want: { sx: number; sy: number } }> {
  const b = (await canvas.boundingBox())!;
  return { x: b.x + b.width * fx, y: b.y + b.height * fy, want: { sx: Math.round(SCREEN_CSS.w * fx), sy: Math.round(SCREEN_CSS.h * fy) } };
}

/** The next click the page records after `before` of them, and how far it is from `want` (CSS px of the plain Chrome's screen). */
async function nextHit(before: number): Promise<Hit> {
  await expect.poll(() => hits.length, { timeout: 20_000, message: 'the plain Chrome\'s page got no click' }).toBeGreaterThan(before);
  return hits[before];
}

test('a tap and a click on the wheel\'s picture reach the plain Chrome at the same spot (floating Dev Console at 90 %)', async ({ browser }) => {
  const page = await tabletPage(browser);
  await resetLayout(page);
  // A haiku session of the copy. Its Claude's own hooks report to the CodeWorks on the usual port (sessionKeys.ts
  // PANE_KEY_ENV), never to this copy, so the copy hears its start the way the hooks would say it, with the pane's own key.
  const started = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(started.status, JSON.stringify(started.json)).toBe(200);
  tmuxName = String(started.json.tmux); sessionId = String(started.json.sessionId);
  await expect.poll(() => { try { return sessionKey(tmuxName).length; } catch { return 0; } }, { timeout: 20_000, message: 'the pane\'s own key' }).toBeGreaterThan(0);
  const heard = await local('/api/hooks', { hook_event_name: 'SessionStart', session_id: sessionId, cwd: TEST_PROJECT, source: 'startup', model: 'haiku' }, tmuxName);
  expect(heard.status).toBe(200);
  await openWorksheet(page, NAME);

  // A console job on the click recorder, approved, and the wheel taken for it.
  const asked = await bridgeWith('/api/mod/console/request', { sessionId, site: 'Click recorder', url: siteUrl, title: 'Wheel click test', steps: ['Open the click recorder'] }, tmuxName);
  expect(asked.status, JSON.stringify(asked.json)).toBe(200);
  jobId = String(asked.json?.id);
  const ok = await apiPost(page, `/api/console/jobs/${jobId}/approve`, { project: TEST_PROJECT });
  expect(ok.status, JSON.stringify(ok.json)).toBe(200);
  const took = await apiPost(page, `/api/console/jobs/${jobId}/wheel`, { project: TEST_PROJECT });
  expect(took.status, JSON.stringify(took.json)).toBe(200);

  // The Dev Console window, floating (Add window puts a new window on top, floating), at 90 % text size.
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Dev Console', exact: true }).click();
  const float = page.getByTestId('float-window').filter({ has: page.getByTestId('devconsole-window') });
  await expect(float).toHaveCount(1, { timeout: 20_000 });
  await float.getByRole('button', { name: 'Smaller text in this window' }).click();
  await expect(float).toContainText('90%');
  // Maximized, as on the tablet (it stays a floating window: "floating · drag me to dock").
  await float.getByRole('button', { name: 'Maximize this window' }).click();
  await expect(float).toHaveAttribute('data-max', '1');
  const win = float.getByTestId('devconsole-window');
  await expect(win.getByTestId('devconsole-wheel')).toHaveAttribute('data-phase', 'held', { timeout: 60_000 });
  const screen = win.getByTestId('devconsole-wheel-screen');
  await expect(win.getByTestId('devconsole-wheel-status')).toHaveCount(0, { timeout: 30_000 });
  const canvas = screen.locator('canvas');
  await expect(canvas).toBeVisible();
  // The page has drawn (noVNC sizes the canvas once the first picture comes) and the click recorder is open.
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0, { timeout: 30_000 }).toBeGreaterThan(200);
  await page.waitForTimeout(2500);

  // The picture shows the whole screen, as big as the window lets it, centred: never drawn smaller than the room it has.
  const room = (await screen.boundingBox())!;
  const pic = (await canvas.boundingBox())!;
  const fits = Math.min(room.width / SCREEN_CSS.w, room.height / SCREEN_CSS.h);
  expect.soft(Math.max(Math.abs(pic.width - SCREEN_CSS.w * fits), Math.abs(pic.height - SCREEN_CSS.h * fits)), `the picture is ${pic.width} x ${pic.height} in a ${room.width} x ${room.height} room`).toBeLessThanOrEqual(2);

  // A tap (touch, the tablet) on a spot of the picture: the page gets a click there.
  let before = hits.length;
  const tapAt = await screenSpot(canvas, 0.72, 0.62);
  await page.touchscreen.tap(tapAt.x, tapAt.y);
  const tapped = await nextHit(before);
  console.log('tap: wanted', JSON.stringify(tapAt.want), 'got', JSON.stringify(tapped));
  expect.soft(Math.abs(tapped.sx - tapAt.want.sx), `tap x: wanted ${tapAt.want.sx}, got ${tapped.sx}`).toBeLessThanOrEqual(6);
  expect.soft(Math.abs(tapped.sy - tapAt.want.sy), `tap y: wanted ${tapAt.want.sy}, got ${tapped.sy}`).toBeLessThanOrEqual(6);

  // A mouse click on another spot.
  await page.waitForTimeout(800); // past noVNC's double-tap wait
  before = hits.length;
  const clickAt = await screenSpot(canvas, 0.3, 0.8);
  await page.mouse.click(clickAt.x, clickAt.y);
  const clicked = await nextHit(before);
  console.log('click: wanted', JSON.stringify(clickAt.want), 'got', JSON.stringify(clicked));
  expect.soft(Math.abs(clicked.sx - clickAt.want.sx), `click x: wanted ${clickAt.want.sx}, got ${clicked.sx}`).toBeLessThanOrEqual(6);
  expect.soft(Math.abs(clicked.sy - clickAt.want.sy), `click y: wanted ${clickAt.want.sy}, got ${clicked.sy}`).toBeLessThanOrEqual(6);

  // The text size changed while the wheel is up (90 % to 110 %): the picture fills its room again and a click still lands.
  await float.getByRole('button', { name: 'Bigger text in this window' }).click();
  await float.getByRole('button', { name: 'Bigger text in this window' }).click();
  await expect(float).toContainText('110%');
  await page.waitForTimeout(1000);
  const room2 = (await screen.boundingBox())!;
  const pic2 = (await canvas.boundingBox())!;
  const fits2 = Math.min(room2.width / SCREEN_CSS.w, room2.height / SCREEN_CSS.h);
  expect.soft(Math.max(Math.abs(pic2.width - SCREEN_CSS.w * fits2), Math.abs(pic2.height - SCREEN_CSS.h * fits2)), `at 110 % the picture is ${pic2.width} x ${pic2.height} in a ${room2.width} x ${room2.height} room`).toBeLessThanOrEqual(2);
  before = hits.length;
  const againAt = await screenSpot(canvas, 0.55, 0.45);
  await page.mouse.click(againAt.x, againAt.y);
  const again = await nextHit(before);
  console.log('click at 110 %: wanted', JSON.stringify(againAt.want), 'got', JSON.stringify(again));
  expect.soft(Math.abs(again.sx - againAt.want.sx), `110 % click x: wanted ${againAt.want.sx}, got ${again.sx}`).toBeLessThanOrEqual(6);
  expect.soft(Math.abs(again.sy - againAt.want.sy), `110 % click y: wanted ${againAt.want.sy}, got ${again.sy}`).toBeLessThanOrEqual(6);
  await page.context().close();
});
