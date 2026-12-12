import { test, expect, type Browser, type Locator, type Page, type Route, type WebSocketRoute } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures of the Logcat window for its Help walkthrough (web/src/help/topics/logcat.md). Against the live service, in a haiku
// session of its own in the test project, WITHOUT any phone or emulator: the page's /ws goes through the test
// (page.routeWebSocket), which puts one made-up test phone in its "android" messages, and the window's log stream
// (/ws/logcat) is played by the test with made-up lines of a made-up app (com.example.notes) and one crash. Every
// /api/android route is answered in the page; nothing reaches a device. Ticked lines are never sent. Every picture is a
// crop of the Logcat window; each badge is the number of the walkthrough step it shows.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `logcat marks ${RUN}`;
const PKG = 'com.example.notes';
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

interface Dev { serial: string; state: string; model?: string; wireless: boolean; testPhone?: boolean; phoneId?: string }
type Level = 'V' | 'D' | 'I' | 'W' | 'E' | 'F';
const PHONE: Dev = { serial: 'EXAMPLE0002', state: 'device', model: 'Example_Spare', wireless: false, testPhone: true, phoneId: 'EXAMPLE0002' };
let clock = 0;
const ts = () => { clock += 137; const s = 3 + Math.floor(clock / 1000); return `10-16 10:41:${String(s).padStart(2, '0')}.${String(clock % 1000).padStart(3, '0')}`; };
const line = (level: Level, tag: string, msg: string, pid = 4321) => ({ ts: ts(), pid, tid: pid, level, tag, msg });
const LINES = [
  line('I', 'ActivityManager', `Start proc 4321:${PKG}/u0a201 for top-activity {${PKG}/.MainActivity}`, 1203),
  line('D', 'NotesApp', 'onCreate: loading notes from the database'),
  line('V', 'NotesDb', 'query notes: 12 rows in 4 ms'),
  line('I', 'NotesApp', 'Showing 12 notes'),
  line('D', 'OkHttp', '--> GET https://example.com/api/sync'),
  line('W', 'NotesSync', 'Sync is slow: 2400 ms (retrying in 30 s)'),
  line('D', 'OkHttp', '<-- 200 OK https://example.com/api/sync (2391ms)'),
  line('I', 'NotesApp', 'Opened note 7'),
  line('D', 'Choreographer', 'Skipped 3 frames!', 4321),
  line('E', 'NotesApp', 'Could not load the picture of note 7: file not found'),
  line('I', 'NotesApp', 'Saved note 7'),
  line('D', 'NotesDb', 'update note 7: 1 row'),
];
const MORE = Array.from({ length: 4 }, (_, i) => line(i % 3 ? 'D' : 'I', 'NotesApp', `Editing note 7 (${i + 1})`));
const CRASH = {
  id: 'example-crash-1', kind: 'crash', package: PKG, pid: 4321, ts: '10-16 10:41:31.204',
  lines: [
    line('E', 'AndroidRuntime', 'FATAL EXCEPTION: main'),
    line('E', 'AndroidRuntime', `Process: ${PKG}, PID: 4321`),
    line('E', 'AndroidRuntime', 'java.lang.NullPointerException: Attempt to invoke virtual method \'java.lang.String com.example.notes.Note.getTitle()\' on a null object reference'),
    line('E', 'AndroidRuntime', '\tat com.example.notes.NoteActivity.showTitle(NoteActivity.kt:42)'),
    line('E', 'AndroidRuntime', '\tat com.example.notes.NoteActivity.onResume(NoteActivity.kt:30)'),
    line('E', 'AndroidRuntime', '\tat android.app.Activity.performResume(Activity.java:8936)'),
  ],
};

const fake = { ws: null as WebSocketRoute | null, log: null as WebSocketRoute | null };
const snapshot = () => ({ devices: [PHONE], at: Date.now() });
async function useFakeAndroid(page: Page) {
  await page.routeWebSocket((u) => u.pathname === '/ws', (route) => {
    const server = route.connectToServer();
    server.onMessage((m) => {
      if (typeof m === 'string') {
        try {
          const j = JSON.parse(m) as { t?: string; android?: unknown };
          if (j.t === 'hello' || j.t === 'android') { j.android = snapshot(); route.send(JSON.stringify(j)); return; }
        } catch { /* not JSON: pass it on */ }
      }
      route.send(m);
    });
    fake.ws = route;
  });
  // The phone's log, played by the test (never CodeWorks' own logcat).
  await page.routeWebSocket((u) => u.pathname === '/ws/logcat', (route) => {
    fake.log = route;
    route.onMessage(() => undefined); // the window's "package" note: nothing to do
    setTimeout(() => route.send(JSON.stringify({ t: 'lines', lines: LINES })), 300);
  });
  await page.routeWebSocket((u) => u.pathname === '/ws/mirror', (route) => { void route.close(); });
  await page.route('**/api/android**', (r: Route) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    if (req.method() !== 'GET') return r.abort();
    if (p === '/api/android') return r.fulfill({ json: { devices: [PHONE], adb: { path: 'adb', ok: true, version: 'test' }, mdns: true } });
    if (p === '/api/android/emulators') return r.fulfill({ json: [] });
    if (p === '/api/android/apps') return r.fulfill({ json: { apps: [] } });
    if (p === `/api/android/devices/${PHONE.serial}`) return r.fulfill({ json: { model: PHONE.model, manufacturer: 'Example', release: '16', sdk: '36', battery: { level: 82, charging: true } } });
    if (p === `/api/android/devices/${PHONE.serial}/packages`) return r.fulfill({ json: { packages: [PKG] } });
    return r.fulfill({ status: 404, json: { error: 'test data only' } });
  });
}

let tmuxName = '';
async function newPage(browser: Browser, withFakes = true): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  if (withFakes) await useFakeAndroid(page);
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

/** As marked, but each group of marks with its own room around its targets (markUp takes one pad per call): a box that
 * hugs a log line needs less room than one round a word. markUp clears its layer (id 'cw-e2e-marks', helpers.ts) on
 * each call, so each group's layer is renamed before the next is drawn, and all of them are removed after the picture. */
async function markedGroups(page: Page, frame: Locator, name: string, groups: { marks: Mark[]; pad: number; noShape?: boolean }[], also: Locator[] = []) {
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const kept = 'cw-e2e-marks-kept';
  try {
    const extents = [];
    for (const g of groups) {
      extents.push((await markUp(page, g.marks, { within: frame, pad: g.pad })).extent);
      // noShape: the badges and labels only (the layer's svg holds the rings and boxes).
      await page.evaluate(({ k, noShape }) => {
        const l = document.getElementById('cw-e2e-marks');
        if (!l) return;
        if (noShape) l.querySelector('svg')?.remove();
        l.id = ''; l.classList.add(k);
      }, { k: kept, noShape: !!g.noShape });
    }
    const x = Math.min(...extents.map((e) => e.x)), y = Math.min(...extents.map((e) => e.y));
    const extent = { x, y, width: Math.max(...extents.map((e) => e.x + e.width)) - x, height: Math.max(...extents.map((e) => e.y + e.height)) - y };
    await page.screenshot({ path: shot(name), clip: await clipAroundMarks({ extent, clear: async () => undefined }, frame, also, 20) });
  } finally {
    await page.evaluate((k) => document.querySelectorAll(`.${k}`).forEach((l) => l.remove()), kept);
  }
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser, false);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('Logcat window, marked for its walkthrough (a made-up phone and log)', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Logcat', exact: true }).click();
  const frame = page.locator('[data-win-id][data-view="logcat"]');
  const log = page.getByTestId('logcat-view');
  const lines = log.getByTestId('logcat-line');
  await expect(lines).toHaveCount(LINES.length, { timeout: 20_000 });
  const list = log.getByTestId('logcat-list');
  const count = log.getByTestId('logcat-count');

  // Walkthrough 1: the lines, newest at the bottom, and the count. The level letters are not ringed: the gaps beside
  // them (6px) are narrower than a ring's stroke, so a ring covered the letter or the time before it; the caption names
  // them and their colours instead. Lines are 18px apart, too close for any box round one of them (its stroke crossed
  // that line's letters or the line above's), so the newest line gets its badge and label alone, just under it: they
  // sit at the bottom-left of a stand-in a little taller than the line, added to it for this picture only. The count
  // gets a box, its label in the title bar.
  await lines.last().evaluate((row) => {
    const a = document.createElement('div');
    a.dataset.testid = 'e2e-newest';
    a.style.cssText = 'position:absolute;left:0;right:0;top:0;height:calc(100% + 3px);pointer-events:none;';
    row.appendChild(a);
  });
  await markedGroups(page, frame, 'v2-logcat-step-lines.png', [
    { marks: [{ target: lines.last().getByTestId('e2e-newest'), n: 1, label: 'the newest line, at the bottom', shape: 'box', at: 'bottom-left' }], pad: 0, noShape: true },
    { marks: [{ target: count, label: 'how many lines', shape: 'box', at: 'top-right' }], pad: 6 },
  ], [count, lines.first()]);
  await lines.last().getByTestId('e2e-newest').evaluate((a) => a.remove());

  // Walkthrough 2 and 3: the app list, the level list, Crashes only and Search (nothing picked). The log under the
  // toolbar is hidden for this picture (layout kept), so the badges under the lists cover none of its lines.
  const listEl = await list.elementHandle();
  if (!listEl) throw new Error('the log list is not on screen');
  await listEl.evaluate((e) => { (e as HTMLElement).style.visibility = 'hidden'; });
  try {
    await marked(page, frame, 'v2-logcat-step-filters.png', [
      { target: log.getByRole('combobox', { name: 'App' }), n: 2, shape: 'box', at: 'bottom-left' },
      { target: log.getByRole('combobox', { name: 'Minimum level' }), n: 3, shape: 'box', at: 'bottom-left' },
      { target: log.getByText('Crashes only', { exact: true }), n: 3, shape: 'box', at: 'bottom-right' },
      { target: log.getByRole('textbox', { name: 'Search the log' }), n: 3, shape: 'box', at: 'bottom-right' },
    ], [], 3);
  } finally { await listEl.evaluate((e) => { (e as HTMLElement).style.visibility = ''; }); }

  // Walkthrough 4: Pause, then new lines wait and the button shows Resume with how many.
  const pause = log.getByTestId('logcat-pause');
  await pause.click();
  fake.log!.send(JSON.stringify({ t: 'lines', lines: MORE }));
  await expect(pause).toHaveText(`Resume (${MORE.length} new)`);
  await marked(page, frame, 'v2-logcat-step-pause.png', [
    { target: pause, n: 4, label: 'new lines wait: click to add them', shape: 'box', at: 'top-right' }, // in the title bar, clear of the log
  ], [log.getByRole('combobox', { name: 'App' }), count]);
  await pause.click();
  await expect(lines).toHaveCount(LINES.length + MORE.length);

  // Walkthrough 5 and 6: a crash as a red block; open, it shows every line and Send to Claude.
  fake.log!.send(JSON.stringify({ t: 'crash', crash: CRASH }));
  const crash = log.getByTestId('logcat-crash');
  await expect(crash).toHaveCount(1);
  const head = crash.locator('[aria-expanded]');
  await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(crash.getByTestId('crash-send')).toBeVisible();
  await marked(page, frame, 'v2-logcat-step-crash.png', [
    { target: head.locator('span').first(), n: 5, shape: 'box', at: 'top-right' },
    { target: crash.getByTestId('crash-send'), n: 6, shape: 'box', at: 'bottom-left' },
  ], [crash], 2);

  // Walkthrough 6 and 7: three lines ticked, Send 3 to Claude (never pressed), Untick, and Clear.
  for (const i of [3, 5, 9]) await lines.nth(i).getByRole('checkbox', { name: 'Tick this line' }).check();
  const send = log.getByTestId('logcat-send');
  await expect(send).toHaveText(/Send 3 to Claude/);
  await marked(page, frame, 'v2-logcat-step-tick.png', [
    ...[3, 5, 9].map((i) => ({ target: lines.nth(i).getByRole('checkbox', { name: 'Tick this line' }), shape: 'box' as const })),
    { target: send, n: 6, shape: 'box', at: 'bottom-right' },
    { target: log.getByRole('button', { name: 'Untick', exact: true }), shape: 'box' },
    { target: log.getByRole('button', { name: 'Clear', exact: true }), n: 7, shape: 'box', at: 'top-right' }, // in the title bar, clear of the log
  ], [lines.nth(3), lines.nth(10)]);
  await page.context().close();
});
