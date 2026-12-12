import { execFileSync } from 'node:child_process';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { apiPost, clipAround, login, markUp, shot, TEST_PROJECT, TMUX_SOCKET } from './helpers';

// Windows 11 style windows: a floating window resizes from any
// edge or corner, maximizes and restores (by its button and by a double-click or double-tap on its title bar), minimizes
// to the Minimized bar, and snaps to halves, quarters and the whole worksheet when dragged to an edge; a docked window
// maximizes over the others without a remount. With a mouse on a wide screen at the automatic 120 % text size and at
// 150 %, and with a finger on a tablet-sized page.
//
// NEVER against the live CodeWorks: only a test copy (own port, data folder and tmux socket). Its session is a plain
// tmux session this spec starts on the copy's socket in the test project, shown to the page through the test hooks.
//   cd web && npm run build
//   cd server && CODEWORKS_PORT=<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-win11 \
//     CODEWORKS_TRANSCRIPTS_DIR=$C/projects npx tsx src/index.ts
//   CW_COPY=win11 CW_URL=http://localhost:<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-win11 \
//     npx playwright test -c e2e/playwright.config.ts win11-windows
// CW_SHOTS=1 also saves Help's pictures: single-window crops of the test project (the title bar's buttons, the
// Minimized bar) and a drawn diagram of the snap zones.
test.skip(process.env.CW_COPY !== 'win11', 'Runs only against a test copy; see the comment at the top.');
test.skip(TMUX_SOCKET === 'codeworks', 'Needs the test copy\'s own tmux socket (CODEWORKS_TMUX_SOCKET), never the live one.');
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

const RUN = Date.now().toString(36);
const SHELL = `cw-test-win11-${RUN}`;
type Dev = { vp: { width: number; height: number }; screen: { width: number; height: number }; zoom: number; uiScale: number };
// A wide screen: Text size's automatic zoom is 1.2 there (web/src/win/theme.ts autoScale); a tablet gets none.
const PC: Dev = { vp: { width: 2560, height: 1300 }, screen: { width: 5120, height: 1440 }, zoom: 1.2, uiScale: 0 };
const PC150: Dev = { ...PC, zoom: 1.5, uiScale: 1.5 };
const TABLET: Dev = { vp: { width: 1480, height: 924 }, screen: { width: 1480, height: 924 }, zoom: 1, uiScale: 0 };
const tm = (...a: string[]) => execFileSync('tmux', ['-L', TMUX_SOCKET, ...a], { encoding: 'utf8' }).trim();
const tmuxSize = () => tm('display-message', '-p', '-t', `=${SHELL}:`, '#{window_width} #{window_height}');

test.beforeAll(() => { tm('new-session', '-d', '-s', SHELL, '-x', '120', '-y', '40', '-c', TEST_PROJECT, 'exec bash --norc --noprofile'); });
test.afterAll(async ({ browser }) => {
  try { tm('kill-session', '-t', `=${SHELL}`); } catch { /* gone */ }
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await login(page);
  await apiPost(page, '/api/settings', { uiScale: 0 }, 'PUT');
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null, screen: 2 }, 'PUT');
  await ctx.close();
});

type Box = { x: number; y: number; width: number; height: number };
async function settled(read: () => Promise<string>, times = 3, every = 400, timeout = 25_000) {
  let last = '';
  let same = 0;
  await expect.poll(async () => { const now = await read(); same = now === last ? same + 1 : 0; last = now; return same; }, { intervals: [every], timeout }).toBeGreaterThanOrEqual(times);
}
const near = (a: number, b: number, d = 2) => Math.abs(a - b) <= d;
function expectBox(got: Box, want: Box, d: number, what: string) {
  const ok = near(got.x, want.x, d) && near(got.y, want.y, d) && near(got.width, want.width, d) && near(got.height, want.height, d);
  expect(ok, `${what}: ${JSON.stringify(got)} should be ${JSON.stringify(want)} (within ${d} px)`).toBe(true);
}

/** Show the test session on this page (the server's list doesn't have it: it isn't a Claude session). */
async function showSession(page: Page) {
  await page.waitForFunction(() => !!(window as unknown as { __cwStore?: unknown }).__cwStore);
  await page.evaluate(({ tmux, cwd }) => {
    type S = { sessions: Array<{ tmux?: string }> };
    const w = window as unknown as { __cwStore: { getState(): S; setState(s: unknown): void; subscribe(cb: (s: S) => void): void }; __cwOpenTerminal?(t: string): void };
    const fake = { id: `e2e-${tmux}`, tmux, project: cwd, cwd, name: tmux, status: 'idle', since: Date.now(), activity: '', subagents: [] };
    const keep = (st: S) => { if (!st.sessions.some((x) => x.tmux === tmux)) w.__cwStore.setState({ sessions: [...st.sessions, fake] }); };
    w.__cwStore.subscribe(keep);
    keep(w.__cwStore.getState());
    if (!location.search.includes('screen=')) w.__cwOpenTerminal?.(tmux);
  }, { tmux: SHELL, cwd: TEST_PROJECT });
}

/** A logged-in page on the test session's worksheet in the standard layout (or `keep` the saved one), at `dev`'s text size. */
async function open(browser: Browser, dev: Dev, touch: boolean): Promise<Page> {
  const ctx = await browser.newContext({ viewport: dev.vp, screen: dev.screen, hasTouch: touch, isMobile: false, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await login(page);
  expect((await apiPost(page, '/api/settings', { uiScale: dev.uiScale }, 'PUT')).status).toBe(200);
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
  await page.reload();
  await page.getByRole('button', { name: /New session/ }).first().waitFor();
  await showSession(page);
  await page.locator('[data-dock-id]').first().waitFor({ timeout: 20_000 });
  await expect.poll(async () => Number(await page.evaluate(() => getComputedStyle(document.documentElement).zoom))).toBeCloseTo(dev.zoom, 2);
  await settled(async () => JSON.stringify(await page.locator('[data-dock-id]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().y))));
  return page;
}

/** Reload the page and show the same worksheet again (its saved layout). */
async function reopen(page: Page) {
  await page.waitForTimeout(1300); // the layout's save waits 800 ms
  await page.reload();
  // The page comes back on the Sessions page with its worksheet; the test session is put back in its list.
  await showSession(page);
  await page.getByTestId('sheet-grid').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);
}

/** Add window › `label`: it lands floating, in front. Returns its box. */
async function addFloat(page: Page, label = 'Timeline & notes'): Promise<Locator> {
  const before = await page.getByTestId('float-window').count();
  await page.locator('[data-tour="add-window"]').click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
  await expect(page.getByTestId('float-window')).toHaveCount(before + 1);
  const f = page.getByTestId('float-window').nth(before);
  await settled(async () => JSON.stringify(await f.boundingBox()));
  return f;
}
const grid = async (page: Page) => (await page.getByTestId('sheet-grid').boundingBox())!;
const bb = async (l: Locator) => (await l.boundingBox())!;
/** A spot of the layout as the page has it now (by a window id in it). */
const spotState = (page: Page, winId: string) => page.evaluate((id) => {
  const wb = (window as unknown as { __cwWorkbook: { getState(): { sheets: Array<{ layout: { cols: Array<{ windows: Array<Record<string, unknown>> }>; floats?: Array<Record<string, unknown>> } }>; active: string } } }).__cwWorkbook.getState();
  const l = wb.sheets.find((s) => (s as unknown as { sessionId: string }).sessionId === wb.active)!.layout;
  const all = [...l.cols.flatMap((c) => c.windows), ...(l.floats ?? [])];
  return all.find((w) => w.id === id || (Array.isArray(w.tabs) && (w.tabs as Array<{ id: string }>).some((t) => t.id === id))) ?? null;
}, winId);
/** A mouse drag from (x0, y0) to (x1, y1) in steps, with keys held through it. */
async function drag(page: Page, x0: number, y0: number, x1: number, y1: number, o: { steps?: number; before?: () => Promise<void>; atEnd?: () => Promise<void> } = {}) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  const n = o.steps ?? 8;
  for (let i = 1; i <= n; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n);
  if (o.atEnd) await o.atEnd();
  await page.mouse.up();
}
/** A spot in a header that is not a button: just right of the window's name ▾. */
async function headSpot(win: Locator): Promise<{ x: number; y: number }> {
  const head = win.locator('[data-tab-drop]').first();
  const name = await bb(head.getByRole('button', { name: 'Choose what this window shows' }));
  const h = await bb(head);
  return { x: name.x + name.width + 20, y: h.y + h.height / 2 };
}
/** One finger: down at (x0, y0), moved in steps to (x1, y1), lifted (Chrome's touch events through CDP). */
async function fingerDrag(page: Page, x0: number, y0: number, x1: number, y1: number, steps = 10) {
  const c = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) => c.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: y!, id: 1 }] });
  await send('touchStart', x0, y0);
  for (let i = 1; i <= steps; i++) { await send('touchMove', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps); await page.waitForTimeout(16); }
  await send('touchEnd');
  await c.detach();
}

for (const dev of [PC, PC150]) {
  test(`mouse at ${Math.round(dev.zoom * 100)} %: resize from every edge and corner, the smallest size, kept on the grid, the cursors, kept after a reload`, async ({ browser }) => {
    const page = await open(browser, dev, false);
    const z = await page.evaluate(() => { const g = document.querySelector<HTMLElement>('[data-testid="sheet-grid"]')!; return g.getBoundingClientRect().width / g.offsetWidth; });
    console.log(`page zoom ${dev.zoom}: grid client px per CSS px = ${z.toFixed(3)}`);
    const f = await addFloat(page);
    const g = await grid(page);
    const cursor: Record<string, string> = {};
    const D = 40;
    const dirs: Record<string, [number, number]> = { n: [0, -D], s: [0, D], e: [D, 0], w: [-D, 0], ne: [D, -D], nw: [-D, -D], se: [D, D], sw: [-D, D] };
    for (const [edge, [dx, dy]] of Object.entries(dirs)) {
      const h = f.locator(`[data-testid="resize-handle"][data-edge="${edge}"]`);
      cursor[edge] = await h.evaluate((e) => getComputedStyle(e).cursor);
      const b0 = await bb(f), hb = await bb(h);
      await drag(page, hb.x + hb.width / 2, hb.y + hb.height / 2, hb.x + hb.width / 2 + dx, hb.y + hb.height / 2 + dy);
      await page.waitForTimeout(150);
      const b1 = await bb(f);
      const want = { x: b0.x + (edge.includes('w') ? dx : 0), y: b0.y + (edge.includes('n') ? dy : 0), width: b0.width + (edge.includes('e') ? dx : edge.includes('w') ? -dx : 0), height: b0.height + (edge.includes('s') ? dy : edge.includes('n') ? -dy : 0) };
      expectBox(b1, want, 2, `after dragging the ${edge} handle`);
    }
    expect(cursor).toEqual({ n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize', sw: 'nesw-resize' });
    // The smallest size: 260 x 160 CSS px, whatever the text size.
    let se = await bb(f.locator('[data-edge="se"]'));
    await drag(page, se.x + se.width / 2, se.y + se.height / 2, g.x + 10, g.y + 10);
    let b = await bb(f);
    expect(near(b.width, 260 * dev.zoom, 2) && near(b.height, 160 * dev.zoom, 2), `smallest ${JSON.stringify(b)}`).toBe(true);
    // Never off the grid: the top-left corner pulled far past it, the bottom-right far past the other way.
    const nw = await bb(f.locator('[data-edge="nw"]'));
    await drag(page, nw.x + nw.width / 2, nw.y + nw.height / 2, g.x - 300, g.y - 300);
    se = await bb(f.locator('[data-edge="se"]'));
    await drag(page, se.x + se.width / 2, se.y + se.height / 2, g.x + g.width + 300, g.y + g.height + 300);
    b = await bb(f);
    expectBox(b, { x: g.x, y: g.y, width: g.width, height: g.height }, 2, 'pulled past every edge, it fills the grid and no more');
    // A size of its own, kept after a reload.
    se = await bb(f.locator('[data-edge="se"]'));
    await drag(page, se.x + se.width / 2, se.y + se.height / 2, g.x + g.width * 0.6, g.y + g.height * 0.55);
    const keep = await bb(f);
    await reopen(page);
    expectBox(await bb(page.getByTestId('float-window').first()), keep, 2, 'after a reload');
    await page.context().close();
  });
}

test('mouse at 120 %: maximize and restore by the button and by a double-click; kept maximized after a reload; a docked Terminal maximized without a remount', async ({ browser }) => {
  const page = await open(browser, PC, false);
  const sockets: string[] = [];
  page.on('websocket', (ws) => { if (ws.url().includes('/ws/term')) sockets.push(ws.url()); });
  const f = await addFloat(page);
  const g = await grid(page);
  const before = await bb(f);
  await f.getByTestId('win-max').click();
  expectBox(await bb(f), g, 1, 'maximized by its button');
  await expect(f.getByTestId('win-max')).toHaveAttribute('aria-label', 'Restore this window');
  await f.getByTestId('win-max').click();
  expectBox(await bb(f), before, 1, 'restored');
  const p = await headSpot(f);
  await page.mouse.dblclick(p.x, p.y);
  expectBox(await bb(f), g, 1, 'maximized by a double-click');
  await reopen(page);
  const again = page.getByTestId('float-window').first();
  expect(await again.getAttribute('data-max')).toBe('1');
  expectBox(await bb(again), await grid(page), 1, 'still maximized after a reload');
  const q = await headSpot(again);
  await page.mouse.dblclick(q.x, q.y);
  expectBox(await bb(again), before, 2, 'restored by a double-click');

  // A docked Terminal: lifted over the grid, nothing remounted (no new terminal connection), the others hidden.
  const term = page.locator('[data-dock-id][data-view="terminal"]').first();
  await term.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1000);
  const opened = sockets.length;
  const size0 = tmuxSize();
  await term.getByTestId('win-max').click();
  expectBox(await bb(term), await grid(page), 1, 'a docked Terminal maximized');
  await expect(page.locator('[data-dock-id]:not([data-max])').first()).toHaveCSS('visibility', 'hidden');
  // A press and drag where a column bar lies under it resizes no column.
  const cols0 = await page.evaluate(() => [...document.querySelectorAll('[data-panel-group-direction="horizontal"] > [data-panel]')].map((e) => Math.round(e.getBoundingClientRect().width)));
  const bar = await bb(page.locator('[data-panel-resize-handle-id]').first());
  await drag(page, bar.x + bar.width / 2, bar.y + 200, bar.x + bar.width / 2 + 150, bar.y + 200);
  await page.waitForTimeout(500);
  const cols1 = await page.evaluate(() => [...document.querySelectorAll('[data-panel-group-direction="horizontal"] > [data-panel]')].map((e) => Math.round(e.getBoundingClientRect().width)));
  expect(cols1, 'no column resized under the maximized window').toEqual(cols0);
  // A file link to the Files window (in the Code group, under the maximized Terminal) brings it into view.
  const filesId = await page.locator('[data-dock-id]').evaluateAll((els) => {
    const wb = (window as unknown as { __cwWorkbook: { getState(): { sheets: Array<{ sessionId: string; layout: { cols: Array<{ windows: Array<{ id: string; view: string; tabs?: Array<{ id: string; view: string }> }> }> } }>; active: string } } }).__cwWorkbook.getState();
    void els;
    const l = wb.sheets.find((s) => s.sessionId === wb.active)!.layout;
    for (const c of l.cols) for (const w of c.windows) { if (w.view === 'files') return w.id; const t = w.tabs?.find((x) => x.view === 'files'); if (t) return t.id; }
    return null;
  });
  expect(filesId).not.toBeNull();
  await page.evaluate((id) => { const wb = (window as unknown as { __cwWorkbook: { getState(): { active: string; setActiveWin(s: string, w: string): void } } }).__cwWorkbook.getState(); wb.setActiveWin(wb.active, id!); }, filesId);
  await expect(term).not.toHaveAttribute('data-max', '1');
  await expect(page.locator(`[data-win-id="${filesId}"]`).first()).toBeVisible();
  await page.waitForTimeout(800);
  expect(sockets.length, 'no new terminal connection: nothing remounted').toBe(opened);
  console.log(`tmux size before maximizing the docked Terminal: ${size0}; after it was restored: ${tmuxSize()}`);
  await page.context().close();
});

test('mouse at 120 %: a minimized floating Terminal keeps its connection and its tmux size, is still minimized after a reload, and its chip brings it back', async ({ browser }) => {
  const page = await open(browser, PC, false);
  const sockets: string[] = [];
  page.on('websocket', (ws) => { if (ws.url().includes('/ws/term')) sockets.push(ws.url()); });
  const f = await addFloat(page, 'Terminal');
  await f.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  const size0 = tmuxSize();
  const opened = sockets.length;
  await f.getByTestId('win-min').click();
  await expect(f).toBeHidden();
  const chip = page.getByTestId('min-chip');
  await expect(chip).toHaveCount(1);
  await expect(chip).toBeFocused();
  await page.waitForTimeout(1500);
  expect(tmuxSize()).toBe(size0);
  expect(sockets.length).toBe(opened);
  if (process.env.CW_SHOTS) await page.screenshot({ path: shot('v2-win11-minimized.png'), clip: await clipAround([page.getByTestId('min-bar')]) });
  await reopen(page);
  await expect(page.getByTestId('min-chip')).toHaveCount(1);
  expect(await page.getByTestId('float-window').first().getAttribute('data-min')).toBe('1');
  await page.getByTestId('min-chip').click();
  await expect(page.getByTestId('float-window').first()).toBeVisible();
  await page.waitForTimeout(1500);
  expect(tmuxSize()).toBe(size0);
  await page.context().close();
});

for (const dev of [PC, PC150]) {
  test(`mouse at ${Math.round(dev.zoom * 100)} %: snap to each half and quarter and the top, with the preview on its target; dragged away it gets its size back; Shift docks; guides sit on their targets`, async ({ browser }) => {
    let page = await open(browser, dev, false);
    // Nothing docked: a floating window dropped over a docked one always docks or swaps (as before this change), so
    // the snapping and dragging away are checked on an empty worksheet, where away from its middle a window floats.
    await page.evaluate(() => {
      const wb = (window as unknown as { __cwWorkbook: { getState(): { active: string; update(s: string, fn: (l: unknown) => unknown): void } } }).__cwWorkbook.getState();
      wb.update(wb.active, () => ({ cols: [] }));
    });
    const f = await addFloat(page);
    const own = await bb(f);
    const g = await grid(page);
    const winId = (await f.locator('[data-win-id]').first().getAttribute('data-win-id'))!;
    const zones: Array<[string, number, number, Box]> = [
      ['Left half', g.x + 4, g.y + g.height / 2, { x: g.x, y: g.y, width: g.width / 2, height: g.height }],
      ['Right half', g.x + g.width - 4, g.y + g.height / 2, { x: g.x + g.width / 2, y: g.y, width: g.width / 2, height: g.height }],
      ['Top-left quarter', g.x + 4, g.y + 30, { x: g.x, y: g.y, width: g.width / 2, height: g.height / 2 }],
      ['Top-right quarter', g.x + g.width - 4, g.y + 30, { x: g.x + g.width / 2, y: g.y, width: g.width / 2, height: g.height / 2 }],
      ['Bottom-left quarter', g.x + 4, g.y + g.height - 20, { x: g.x, y: g.y + g.height / 2, width: g.width / 2, height: g.height / 2 }],
      ['Bottom-right quarter', g.x + g.width - 4, g.y + g.height - 20, { x: g.x + g.width / 2, y: g.y + g.height / 2, width: g.width / 2, height: g.height / 2 }],
      ['Fill the worksheet', g.x + g.width / 2, g.y + 2, g],
    ];
    const inset = 6 * dev.zoom;
    for (const [label, x, y, want] of zones) {
      const p = await headSpot(f);
      await drag(page, p.x, p.y, x, y, { atEnd: async () => {
        await expect(page.getByTestId('snap-label')).toHaveText(label);
        const pv = await bb(page.getByTestId('snap-zone'));
        expectBox(pv, { x: want.x + inset, y: want.y + inset, width: want.width - 2 * inset, height: want.height - 2 * inset }, 2, `the "${label}" preview`);
        expect(await page.getByTestId('dock-zone').count()).toBe(0);
      } });
      await page.waitForTimeout(150);
      expectBox(await bb(f), want, 2, `snapped: ${label}`);
      // Dragged away (not to the middle, which docks on an empty worksheet): its own size back.
      const q = await headSpot(f);
      await drag(page, q.x, q.y, g.x + g.width * 0.2, g.y + g.height * 0.2);
      await page.waitForTimeout(150);
      const back = await bb(f);
      expect(near(back.width, own.width, 2) && near(back.height, own.height, 2), `dragged away after "${label}": ${JSON.stringify(back)} has its own size ${JSON.stringify(own)}`).toBe(true);
      const st = await spotState(page, winId);
      expect(st && 'snapped' in st).toBe(false);
      expect(st && 'max' in st).toBe(false);
    }
    // The guides on a worksheet with docked windows (the standard layout).
    await page.context().close();
    page = await open(browser, dev, false);
    const g2 = await grid(page);
    const f1 = await addFloat(page);
    const id1 = (await f1.locator('[data-win-id]').first().getAttribute('data-win-id'))!;
    // Shift at the edge: a new column there, not a snap.
    const p = await headSpot(f1);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x - 50, p.y + 50, { steps: 3 });
    await page.mouse.move(g2.x + g2.width - 4, g2.y + g2.height / 2, { steps: 6 });
    await page.keyboard.down('Shift');
    await expect(page.getByTestId('dock-zone')).toContainText('New column at the right');
    await expect(page.getByTestId('snap-zone')).toHaveCount(0);
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect(page.locator(`[data-dock-id][data-win-id="${id1}"]`)).toHaveCount(1);

    // A docked window dragged to the edge still docks there; the guide sits on its target.
    const docked = page.locator('[data-dock-id][data-view="terminal"]').first();
    const dp = await headSpot(docked);
    await drag(page, dp.x, dp.y, g2.x + 4, g2.y + g2.height / 2, { atEnd: async () => {
      await expect(page.getByTestId('dock-zone')).toContainText('New column at the left');
      const dz = await bb(page.getByTestId('dock-zone'));
      expectBox(dz, { x: g2.x, y: g2.y, width: Math.min(160, g2.width / 6), height: g2.height }, 2, 'the edge guide');
      await page.keyboard.press('Escape');
    } });
    // A float over a docked window's lower part: Dock below, the guide on that window's lower half.
    const f2 = await addFloat(page);
    const target = page.locator('[data-dock-id]').first();
    const t = await bb(target);
    const fp = await headSpot(f2);
    await drag(page, fp.x, fp.y, t.x + t.width / 2, t.y + t.height * 0.9, { atEnd: async () => {
      await expect(page.getByTestId('dock-zone')).toContainText('Dock below');
      expectBox(await bb(page.getByTestId('dock-zone')), { x: t.x, y: t.y + t.height / 2, width: t.width, height: t.height / 2 }, 2, 'the Dock below guide');
      await page.keyboard.press('Escape');
    } });
    // Over another window's header: Add as a tab, the bar where the tab goes.
    const th = await bb(target.locator('[data-tab-drop]').first());
    const fp2 = await headSpot(f2);
    await drag(page, fp2.x, fp2.y, th.x + th.width * 0.6, th.y + th.height / 2, { atEnd: async () => {
      await expect(page.getByTestId('dock-zone')).toContainText(/Add as a tab|Move tab here/);
      expectBox(await bb(page.getByTestId('dock-zone')), th, 2, 'the header guide');
      const bar = await bb(page.getByTestId('tab-insert'));
      expect(near(bar.y, th.y, 2) && near(bar.height, th.height, 2), `the tab bar ${JSON.stringify(bar)} on the header ${JSON.stringify(th)}`).toBe(true);
      await page.keyboard.press('Escape');
    } });
    await page.context().close();
  });
}

test('the two new buttons: their help shows, clears the header, and a click goes to the button (mouse at 120 %)', async ({ browser }) => {
  const page = await open(browser, PC, false);
  const f = await addFloat(page);
  const head = f.locator('[data-tab-drop]').first();
  for (const [id, text] of [['win-min', 'Minimize: it waits in the Minimized bar at the bottom'], ['win-max', 'Maximize: fill the worksheet (or double-click the title bar)']] as const) {
    const btn = f.getByTestId(id);
    const b = await bb(btn);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    const tip = page.getByRole('tooltip').filter({ hasText: text }).filter({ visible: true });
    await expect(tip).toHaveCount(1);
    await settled(async () => JSON.stringify(await tip.boundingBox()), 2, 150);
    const t = await bb(tip);
    const h = await bb(head);
    expect(t.y + t.height <= h.y + 1 || t.y >= h.y + h.height - 1, `the "${text}" help ${JSON.stringify(t)} clears the header ${JSON.stringify(h)}`).toBe(true);
    expect(await tip.evaluate((e) => getComputedStyle(e).pointerEvents)).toBe('none');
    const hit = await btn.evaluate((el, p) => { const at = document.elementFromPoint(p.x, p.y); return !!at && el.contains(at); }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    expect(hit).toBe(true);
    await page.mouse.move(0, 0);
  }
  if (process.env.CW_SHOTS) {
    // Help's picture of the title bar: the floating window alone (its header and the top of its body), its two new
    // buttons marked with their walkthrough step numbers.
    const marked = await markUp(page, [{ target: f.getByTestId('win-min'), n: 11, label: 'Minimize', at: 'bottom-left', dx: -150, dy: 6 }, { target: f.getByTestId('win-max'), n: 10, label: 'Maximize', at: 'bottom-left', dx: -20, dy: 44 }], { within: f });
    const fb = await bb(f);
    const hb = await bb(head);
    await page.screenshot({ path: shot('v2-win11-header.png'), clip: { x: fb.x + fb.width * 0.4, y: fb.y, width: fb.width * 0.6, height: Math.min(fb.height, hb.height + 110) } });
    await marked.clear();
  }
  await page.context().close();
});

test('mouse at 120 %: at its smallest a floating window and a floating group keep every header button inside one header row; its window menu is not clipped by the worksheet', async ({ browser }) => {
  const page = await open(browser, PC, false);
  const g = await grid(page);
  const fits = async (win: Locator, what: string) => {
    const se = await bb(win.locator('[data-edge="se"]'));
    await drag(page, se.x + se.width / 2, se.y + se.height / 2, g.x + 10, g.y + 10);
    await page.waitForTimeout(300);
    const w = await bb(win);
    expect(near(w.width, 260 * PC.zoom, 2), `${what} at its smallest: ${JSON.stringify(w)}`).toBe(true);
    const head = win.locator('[data-tab-drop]').first();
    const h = await bb(head);
    const btns = await head.locator('button').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { name: e.getAttribute('aria-label') ?? e.textContent ?? '', x: r.x, y: r.y, w: r.width, h: r.height }; }).filter((r) => r.w > 0));
    for (const n of ['win-min', 'win-max']) await expect(win.getByTestId(n), `${what}: ${n} shows`).toBeVisible();
    for (const b of btns) {
      expect(b.x + b.w <= h.x + h.width + 1 && b.x >= h.x - 1, `${what}: "${b.name}" ${JSON.stringify(b)} inside the header ${JSON.stringify(h)}`).toBe(true);
      expect(b.y >= h.y - 1 && b.y + b.h <= h.y + h.height + 1, `${what}: "${b.name}" on the header's one row`).toBe(true);
    }
  };
  await fits(await addFloat(page), 'a floating window');
  await page.locator('[data-tour="add-window"]').click();
  await page.locator('[role="menuitem"][data-group="inbox"]').click();
  const grp = page.getByTestId('float-window').last();
  await settled(async () => JSON.stringify(await grp.boundingBox()));
  await fits(grp, 'a floating group');
  // A window menu (a portal) opened from the small floating group shows whole, on top, not clipped by the worksheet.
  await grp.getByRole('button', { name: 'Choose what this window shows' }).click();
  const menu = page.getByTestId('window-menu');
  await expect(menu).toBeVisible();
  const mb = await bb(menu);
  const hit = await page.evaluate((p) => !!document.elementFromPoint(p.x, p.y)?.closest('[data-testid="window-menu"]'), { x: mb.x + mb.width / 2, y: mb.y + Math.min(mb.height / 2, 40) });
  expect(hit, 'the window menu is on top and not clipped').toBe(true);
  await expect(page.getByTestId('menu-snap')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.context().close();
});

test('touch on a tablet: resize from a corner, double-tap to maximize, snap by dragging, a chip tap brings a window back; a float at the bottom never takes a tap meant for the worksheet tabs', async ({ browser }) => {
  const page = await open(browser, TABLET, true);
  const f = await addFloat(page);
  const g = await grid(page);
  // A corner with a finger.
  const b0 = await bb(f);
  const se = await bb(f.locator('[data-edge="se"]'));
  await fingerDrag(page, se.x + se.width / 2, se.y + se.height / 2, se.x + se.width / 2 + 60, se.y + se.height / 2 + 40);
  await page.waitForTimeout(200);
  const b1 = await bb(f);
  expectBox(b1, { ...b0, width: b0.width + 60, height: b0.height + 40 }, 3, 'resized with a finger');
  // Double-tap the title bar.
  const p = await headSpot(f);
  await page.touchscreen.tap(p.x, p.y);
  await page.waitForTimeout(120);
  await page.touchscreen.tap(p.x + 4, p.y);
  await expect(f).toHaveAttribute('data-max', '1');
  const q = await headSpot(f);
  await page.touchscreen.tap(q.x, q.y);
  await page.waitForTimeout(120);
  await page.touchscreen.tap(q.x, q.y);
  await expect(f).not.toHaveAttribute('data-max', '1');
  // Snap with a finger to the left edge.
  const r = await headSpot(f);
  await fingerDrag(page, r.x, r.y, g.x + 3, g.y + g.height / 2, 14);
  await page.waitForTimeout(200);
  expectBox(await bb(f), { x: g.x, y: g.y, width: g.width / 2, height: g.height }, 3, 'snapped with a finger');
  // Minimize, then a tap on its chip. Chrome swallows a tap that comes right after the finger drag above (no click is
  // made from it), so the finger waits a moment first, as a real one would.
  await page.waitForTimeout(1000);
  await f.getByTestId('win-min').tap();
  await expect(f).toBeHidden();
  await page.getByTestId('min-chip').tap();
  await expect(f).toBeVisible();
  // A float right at the bottom of the grid: its bottom handles are clipped there, so the tabs bar gets the tap.
  await page.evaluate(() => {
    const wb = (window as unknown as { __cwWorkbook: { getState(): { active: string; update(s: string, fn: (l: { floats?: Array<Record<string, unknown>> }) => unknown): void } } }).__cwWorkbook.getState();
    wb.update(wb.active, (l) => ({ ...l, floats: (l.floats ?? []).map((x) => ({ ...x, x: 0.1, y: 0.5, w: 0.5, h: 0.5, snapped: undefined })) }));
  });
  await page.waitForTimeout(300);
  const tabs = await bb(page.getByTestId('sheet-tabs'));
  const fb = await bb(f);
  expect(near(fb.y + fb.height, g.y + g.height, 3)).toBe(true);
  const what = await page.evaluate((pt) => { const e = document.elementFromPoint(pt.x, pt.y); return e?.closest('footer') ? 'footer' : e?.getAttribute('data-testid') ?? e?.tagName ?? ''; }, { x: fb.x + fb.width / 2, y: tabs.y + 3 });
  expect(what, 'what a tap at the top of the worksheet tabs lands on').toBe('footer');
  await page.context().close();
});

test('mouse at 120 %: a maximized float moved to Screen 2 lands maximized; on the empty screen a float moves and snaps, and its middle docks it', async ({ browser }) => {
  const page = await open(browser, PC, false);
  try {
    const f = await addFloat(page);
    const winId = (await f.locator('[data-win-id]').first().getAttribute('data-win-id'))!;
    await f.getByTestId('win-max').click();
    const opened = page.context().waitForEvent('page');
    await f.getByTestId('move-button').click();
    const s2 = await opened;
    await s2.waitForURL(/[?&]screen=2(&|$)/);
    await showSession(s2);
    const there = s2.getByTestId('float-window').filter({ has: s2.locator(`[data-win-id="${winId}"]`) });
    await expect(there).toHaveCount(1, { timeout: 20_000 });
    await expect(there).toHaveAttribute('data-max', '1');
    await settled(async () => JSON.stringify(await there.boundingBox()));
    const g2 = await grid(s2);
    expectBox(await bb(there), g2, 1, 'maximized on Screen 2');
    // Restore it, then drag it on the empty screen: it moves (doesn't dock), snaps at the edge, and docks in the middle.
    await there.getByTestId('win-max').click();
    const p = await headSpot(there);
    await drag(s2, p.x, p.y, g2.x + g2.width * 0.15, g2.y + g2.height * 0.15, { atEnd: async () => {
      await expect(s2.getByTestId('dock-hint')).toBeVisible();
      await expect(s2.getByTestId('dock-zone')).toHaveCount(0);
    } });
    await expect(s2.locator(`[data-dock-id="${winId}"]`)).toHaveCount(0);
    const q = await headSpot(there);
    await drag(s2, q.x, q.y, g2.x + g2.width - 3, g2.y + g2.height / 2);
    await s2.waitForTimeout(150);
    expectBox(await bb(there), { x: g2.x + g2.width / 2, y: g2.y, width: g2.width / 2, height: g2.height }, 2, 'snapped on Screen 2');
    const r = await headSpot(there);
    await drag(s2, r.x, r.y, g2.x + g2.width / 2, g2.y + g2.height / 2, { atEnd: async () => { await expect(s2.getByTestId('dock-zone')).toContainText('Dock here'); } });
    await expect(s2.locator(`[data-dock-id="${winId}"]`)).toHaveCount(1);
    await s2.close();
  } finally {
    await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null, screen: 2 }, 'PUT');
    await page.context().close();
  }
});

/** Change the active worksheet's layout on the page (the test hook), as a project's saved layout would have it. */
async function setLayout(page: Page, fn: string) {
  await page.evaluate((src) => {
    const wb = (window as unknown as { __cwWorkbook: { getState(): { active: string; update(s: string, fn: (l: unknown) => unknown): void } } }).__cwWorkbook.getState();
    wb.update(wb.active, new Function('l', `return (${src})(l)`) as (l: unknown) => unknown);
  }, fn);
  await page.waitForTimeout(300);
}

test('tablet: many minimized windows leave the session tabs room and scroll; a float saved smaller than the smallest resizes from where it shows', async ({ browser }) => {
  const page = await open(browser, TABLET, false);
  // Sixteen minimized floats (as a wider screen could have left them in the shared layout).
  await setLayout(page, `(l) => ({ ...l, floats: [...(l.floats ?? []), ...Array.from({ length: 16 }, (_, i) => ({ id: 'e2emin' + i, view: ['notepad', 'todo', 'timeline', 'activity'][i % 4], size: 33, scale: 1, x: 0.2, y: 0.2, w: 0.3, h: 0.3, min: true }))] })`);
  await expect(page.getByTestId('min-chip')).toHaveCount(16);
  const vp = page.viewportSize()!;
  const bar = await bb(page.getByTestId('min-bar'));
  const tabs = await bb(page.getByTestId('sheet-tabs'));
  expect(bar.x + bar.width, 'the Minimized bar ends on the page').toBeLessThanOrEqual(vp.width + 1);
  expect(bar.width, 'the Minimized bar takes at most about 40 % of the footer').toBeLessThanOrEqual(vp.width * 0.4 + 2);
  expect(tabs.width, 'the session tabs keep their room').toBeGreaterThanOrEqual(vp.width * 0.5);
  const chips = page.getByTestId('min-chips');
  expect(await chips.evaluate((e) => e.scrollWidth > e.clientWidth), 'the chips scroll sideways').toBe(true);
  const last = page.getByTestId('min-chip').last();
  await last.scrollIntoViewIfNeeded();
  const lb = await bb(last);
  expect(lb.x + lb.width).toBeLessThanOrEqual(bar.x + bar.width + 1);
  await last.click();
  await expect(page.getByTestId('min-chip')).toHaveCount(15);
  await setLayout(page, `(l) => ({ ...l, floats: (l.floats ?? []).filter((f) => !String(f.id).startsWith('e2emin')) })`);
  await expect(page.getByTestId('min-bar')).toHaveCount(0);

  // A float 0.06 of the grid wide (small on the 5120 px PC) shows 260 px wide here; its west edge moved 2 px keeps its
  // east edge where it is.
  const f = await addFloat(page);
  await setLayout(page, `(l) => ({ ...l, floats: (l.floats ?? []).map((x) => ({ ...x, x: 0.3, y: 0.2, w: 0.06, h: 0.1, snapped: undefined, max: undefined })) })`);
  const b0 = await bb(f);
  expect(near(b0.width, 260, 2), `shown at its smallest: ${b0.width}`).toBe(true);
  const w = await bb(f.locator('[data-edge="w"]'));
  await drag(page, w.x + w.width / 2, w.y + w.height / 2, w.x + w.width / 2 - 2, w.y + w.height / 2, { steps: 2 });
  await page.waitForTimeout(300);
  const b1 = await bb(f);
  expect(near(b1.x + b1.width, b0.x + b0.width, 2), `east edge ${b1.x + b1.width} stays at ${b0.x + b0.width}`).toBe(true);
  expect(near(b1.x, b0.x - 2, 2), `west edge ${b1.x} moved to ${b0.x - 2}`).toBe(true);
  await page.context().close();
});

/** `n` more worksheet tabs in the footer: stand-in sessions this page alone knows (never started), each with a worksheet. */
async function manyTabs(page: Page, n: number) {
  await page.evaluate((count) => {
    type S = { sessions: Array<{ id: string }> };
    const w = window as unknown as { __cwStore: { getState(): S; setState(s: unknown): void; subscribe(cb: (s: S) => void): void }; __cwWorkbook: { getState(): { sheets: unknown[] }; setState(s: unknown): void } };
    const fakes = Array.from({ length: count }, (_, i) => ({ id: `e2e-tab-${i}`, tmux: `e2e-tab-${i}`, project: '/nowhere', cwd: '/nowhere', name: `stand-in session ${i + 1}`, status: 'idle', since: Date.now(), activity: '', subagents: [] }));
    const keep = (st: S) => { const missing = fakes.filter((f) => !st.sessions.some((x) => x.id === f.id)); if (missing.length) w.__cwStore.setState({ sessions: [...st.sessions, ...missing] }); };
    w.__cwStore.subscribe(keep);
    keep(w.__cwStore.getState());
    const sheets = w.__cwWorkbook.getState().sheets;
    w.__cwWorkbook.setState({ sheets: [...sheets, ...fakes.map((f) => ({ sessionId: f.id, tmux: f.tmux, cwd: f.cwd, layout: { cols: [] } }))] });
  }, n);
  await expect.poll(() => page.getByTestId('sheet-tab').count()).toBeGreaterThanOrEqual(n + 1);
}

for (const [dev, tabs] of [[TABLET, 15], [PC, 30]] as const) {
  test(`${dev === TABLET ? 'tablet' : 'mouse at 120 %'}: ${tabs} session tabs never squeeze one or two minimized windows' chips out of reach`, async ({ browser }) => {
    const page = await open(browser, dev, dev === TABLET);
    await manyTabs(page, tabs);
    const scroll = page.getByTestId('sheet-tabs');
    expect(await scroll.evaluate((e) => e.scrollWidth > e.clientWidth), 'the session tabs are more than fit (they scroll)').toBe(true);
    for (const n of [1, 2]) {
      await setLayout(page, `(l) => ({ ...l, floats: [...(l.floats ?? []).filter((f) => !String(f.id).startsWith('e2emin')), ...Array.from({ length: ${n} }, (_, i) => ({ id: 'e2emin' + i, view: ['notepad', 'todo'][i], size: 33, scale: 1, x: 0.2, y: 0.2, w: 0.3, h: 0.3, min: true }))] })`);
      await expect(page.getByTestId('min-chip')).toHaveCount(n);
      const chips = page.getByTestId('min-chips');
      expect(await chips.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), `${n} chip(s) show whole, nothing scrolled out of the bar`).toBe(true);
      const vp = page.viewportSize()!;
      for (const c of await page.getByTestId('min-chip').all()) {
        const b = await bb(c);
        expect(b.width, 'a chip keeps its width').toBeGreaterThan(40);
        expect(b.x + b.width, 'a chip ends on the page').toBeLessThanOrEqual(vp.width + 1);
      }
    }
    await page.getByTestId('min-chip').first().click();
    await expect(page.getByTestId('min-chip')).toHaveCount(1);
    await setLayout(page, `(l) => ({ ...l, floats: (l.floats ?? []).filter((f) => !String(f.id).startsWith('e2emin')) })`);
    await page.context().close();
  });
}

test('mouse at 120 %: text put into the message box uncovers a docked Conversation under a maximized docked window', async ({ browser }) => {
  const page = await open(browser, PC, false);
  const conv = page.locator('[data-dock-id][data-view="conversation"]').first();
  const term = page.locator('[data-dock-id][data-view="terminal"]').first();
  await term.getByTestId('win-max').click();
  await expect(conv).toHaveCSS('visibility', 'hidden');
  await page.evaluate((tmux) => {
    const st = (window as unknown as { __cwStore: { getState(): { sessions: Array<{ id: string; tmux?: string }> } } }).__cwStore.getState();
    const id = st.sessions.find((x) => x.tmux === tmux)!.id;
    window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: id, text: 'e2e-inserted ' } }));
  }, SHELL);
  await expect(conv).toHaveCSS('visibility', 'visible');
  await expect(term).not.toHaveAttribute('data-max', '1');
  await expect(conv.locator('textarea').first()).toHaveValue(/e2e-inserted/);
  await page.context().close();
});

// Third review: the must-fixes in a real browser, with the browser's own hit tests.
/** Put a layout on the test session's worksheet (ids of its own, so the steps can find each window). */
async function putLayout(page: Page, layout: unknown) {
  await page.evaluate((l) => {
    const wb = (window as unknown as { __cwWorkbook: { getState(): { active: string; update(s: string, fn: (x: unknown) => unknown): void } } }).__cwWorkbook.getState();
    wb.update(wb.active, () => l);
  }, layout);
  await page.waitForTimeout(400);
}
/** The window shown at a point (the top one the browser hits there), by its window id. */
const topAt = (page: Page, x: number, y: number) => page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('[data-win-id]')?.getAttribute('data-win-id') ?? null, [x, y]);
const zOf = (page: Page, id: string) => page.locator(`[data-spot="${id}"]`).evaluate((e) => Number(getComputedStyle(e.closest('[data-testid="float-window"]')!).zIndex));
const T3 = (id: string, view: string) => ({ id, view, scale: 1 });
const W3 = (id: string, view: string, extra: Record<string, unknown> = {}) => ({ id, view, size: 50, scale: 1, ...extra });
const F3 = (id: string, view: string, extra: Record<string, unknown> = {}) => ({ ...W3(id, view), size: 33, x: 0.3, y: 0.2, w: 0.4, h: 0.5, ...extra });
const DOCKED3 = [{ id: 'r3c1', size: 50, windows: [W3('r3a', 'activity', { size: 100 })] }, { id: 'r3c2', size: 50, windows: [W3('r3b', 'changes', { size: 100 })] }];

test('mouse at 120 %: a tab out of a maximized floating group floats in front of it; tabs reorder in a maximized docked group; a group whose first tab closes stays in front', async ({ browser }) => {
  const page = await open(browser, PC, false);
  const g = await grid(page);
  // 1. A tab dragged out of a maximized floating group onto the group's body: it floats in front, never docked under it.
  await putLayout(page, { cols: DOCKED3, floats: [F3('r3g', 'notepad', { max: true, tabs: [T3('r3t', 'todo')] })] });
  let tab = await bb(page.locator('[data-tab-id="r3t"]'));
  await drag(page, tab.x + tab.width / 2, tab.y + tab.height / 2, g.x + g.width * 0.7, g.y + g.height * 0.6, {
    atEnd: async () => { await expect(page.getByTestId('dock-zone')).toHaveCount(0); },
  });
  await page.waitForTimeout(300);
  expect((await spotState(page, 'r3t'))?.x, 'the tab floats').toBeDefined();
  expect((await spotState(page, 'r3g'))?.max).toBe(true);
  let t = await bb(page.locator('[data-spot="r3t"]'));
  expect(await topAt(page, t.x + t.width / 2, t.y + t.height / 2), 'the torn-out tab is in view').toBe('r3t');
  // ...and at the left edge too.
  await putLayout(page, { cols: DOCKED3, floats: [F3('r3g', 'notepad', { max: true, tabs: [T3('r3t', 'todo')] })] });
  tab = await bb(page.locator('[data-tab-id="r3t"]'));
  await drag(page, tab.x + tab.width / 2, tab.y + tab.height / 2, g.x + 8, g.y + g.height * 0.5);
  await page.waitForTimeout(300);
  expect((await spotState(page, 'r3t'))?.x, 'the tab floats, not docked at the edge').toBeDefined();
  t = await bb(page.locator('[data-spot="r3t"]'));
  expect(await topAt(page, t.x + t.width / 2, t.y + t.height / 2)).toBe('r3t');

  // 2. A maximized docked group of 3 tabs: the third dragged onto the second reorders them; the group stays maximized and
  // never jumps back into its column while the tab is dragged.
  await putLayout(page, { cols: [DOCKED3[0], { id: 'r3c2', size: 50, windows: [W3('r3b', 'changes', { size: 100, max: true, tabs: [T3('r3s', 'status'), T3('r3u', 'timeline')] })] }] });
  const group = page.locator('[data-spot="r3b"]');
  expectBox(await bb(group), g, 1, 'the maximized docked group fills the grid');
  const second = await bb(page.locator('[data-tab-id="r3s"]'));
  const third = await bb(page.locator('[data-tab-id="r3u"]'));
  await drag(page, third.x + third.width / 2, third.y + third.height / 2, second.x + 6, second.y + second.height / 2, {
    atEnd: async () => {
      expectBox(await bb(group), g, 1, 'still lifted over the grid mid-drag');
      await expect(page.getByTestId('dock-zone')).toHaveText('Move tab here');
    },
  });
  await page.waitForTimeout(300);
  const st = await spotState(page, 'r3b');
  expect(st?.max).toBe(true);
  expect((st?.tabs as Array<{ id: string }>).map((x) => x.id)).toEqual(['r3u', 'r3s']);
  // A tab of it dropped on its body floats in front; the group stays maximized.
  const s2 = await bb(page.locator('[data-tab-id="r3s"]'));
  await drag(page, s2.x + s2.width / 2, s2.y + s2.height / 2, g.x + g.width * 0.4, g.y + g.height * 0.5, {
    atEnd: async () => { await expect(page.getByTestId('dock-zone')).toHaveCount(0); },
  });
  await page.waitForTimeout(300);
  expect((await spotState(page, 'r3s'))?.x).toBeDefined();
  expect((await spotState(page, 'r3b'))?.max).toBe(true);
  t = await bb(page.locator('[data-spot="r3s"]'));
  expect(await topAt(page, t.x + t.width / 2, t.y + t.height / 2)).toBe('r3s');

  // 3. A floating group in front of a maximized float: closing its first tab keeps it in front.
  await putLayout(page, { cols: DOCKED3, floats: [F3('r3m', 'notepad', { max: true }), F3('r3h', 'todo', { tabs: [T3('r3k', 'timeline')] })] });
  await page.locator('[data-spot="r3m"]').click({ position: { x: 300, y: 300 } });
  // The group brought in front again the way a link does it (it is under the maximized float now, out of reach).
  await page.evaluate(() => {
    const wb = (window as unknown as { __cwWorkbook: { getState(): { active: string; setActiveWin(s: string, w: string): void } } }).__cwWorkbook.getState();
    wb.setActiveWin(wb.active, 'r3h');
  });
  expect(await zOf(page, 'r3h')).toBeGreaterThan(await zOf(page, 'r3m'));
  await page.locator('[data-tab-id="r3h"]').getByRole('button', { name: /^Close/ }).click();
  await expect(page.locator('[data-spot="r3k"]')).toHaveCount(1);
  expect(await zOf(page, 'r3k')).toBeGreaterThan(await zOf(page, 'r3m'));
  t = await bb(page.locator('[data-spot="r3k"]'));
  expect(await topAt(page, t.x + t.width / 2, t.y + t.height / 2)).toBe('r3k');
  await page.context().close();
});

// Fourth review: the reviewers' browser cases.
const bringIn = (page: Page, id: string) => page.evaluate((w) => {
  const wb = (window as unknown as { __cwWorkbook: { getState(): { active: string; setActiveWin(s: string, w: string): void } } }).__cwWorkbook.getState();
  wb.setActiveWin(wb.active, w);
}, id);

test("mouse at 120 %: a group's first tab added at index 0 to an earlier float keeps the group's rest in view over a maximized float; Shift never docks under one", async ({ browser }) => {
  const page = await open(browser, PC, false);
  const g = await grid(page);
  // Floats [m maximized, c, a = [a, b]], all three brought in front in that order (m 30, c 31, a 32).
  await putLayout(page, { cols: DOCKED3, floats: [
    F3('r4m', 'notepad', { max: true }),
    F3('r4c', 'todo', { x: 0.55, y: 0.05, w: 0.4, h: 0.4 }),
    F3('r4a', 'timeline', { x: 0.05, y: 0.5, w: 0.4, h: 0.4, tabs: [T3('r4b', 'status')] }),
  ] });
  await bringIn(page, 'r4m');
  await bringIn(page, 'r4c');
  await bringIn(page, 'r4a');
  const tab = await bb(page.locator('[data-tab-id="r4a"]'));
  const head = await bb(page.locator('[data-tab-drop="r4c"]'));
  await drag(page, tab.x + 20, tab.y + tab.height / 2, head.x + 12, head.y + head.height / 2, {
    atEnd: async () => { await expect(page.getByTestId('dock-zone')).toHaveText('Add as a tab'); },
  });
  await page.waitForTimeout(300);
  const joined = await spotState(page, 'r4c');
  expect(joined?.id).toBe('r4a');
  expect((joined?.tabs as Array<{ id: string }>).map((x) => x.id)).toEqual(['r4c']);
  let t = await bb(page.locator('[data-spot="r4b"]'));
  expect(await topAt(page, t.x + t.width / 2, t.y + t.height / 2), "the group's rest is in view, not under the maximized float").toBe('r4b');
  expect(await zOf(page, 'r4b')).toBeGreaterThan(await zOf(page, 'r4m'));
  expect(await zOf(page, 'r4a')).toBeGreaterThan(await zOf(page, 'r4m'));

  // Shift held at the left edge while a float is maximized: the float only snaps there, in front.
  await putLayout(page, { cols: DOCKED3, floats: [F3('r4m', 'notepad', { max: true }), F3('r4f', 'todo')] });
  await bringIn(page, 'r4f');
  const p = await headSpot(page.getByTestId('float-window').filter({ has: page.locator('[data-spot="r4f"]') }));
  await drag(page, p.x, p.y, g.x + 5, g.y + g.height / 2, {
    atEnd: async () => {
      await page.keyboard.down('Shift');
      await expect(page.getByTestId('snap-zone')).toBeVisible();
      await expect(page.getByTestId('dock-zone')).toHaveCount(0);
    },
  });
  await page.keyboard.up('Shift');
  await page.waitForTimeout(300);
  expect((await spotState(page, 'r4f'))?.x, 'still floating').toBeDefined();
  expect((await spotState(page, 'r4m'))?.max).toBe(true);
  t = await bb(page.locator('[data-spot="r4f"]'));
  expectBox(t, { x: g.x, y: g.y, width: g.width / 2, height: g.height }, 2, 'snapped to the left half');
  expect(await topAt(page, t.x + t.width / 2, t.y + t.height / 2)).toBe('r4f');
  await page.context().close();
});

test("tablet: a finger drags a group's tabs: reorders them and tears one out, in a plain and in a maximized docked group", async ({ browser }) => {
  const page = await open(browser, TABLET, true);
  const g = await grid(page);
  const tabsOf = async (id: string) => ((await spotState(page, id))?.tabs as Array<{ id: string }>).map((x) => x.id);
  for (const max of [false, true]) {
    await putLayout(page, { cols: [DOCKED3[0], { id: 'r4c2', size: 50, windows: [W3('r4g', 'changes', { size: 100, ...(max ? { max: true } : {}), tabs: [T3('r4s', 'status'), T3('r4u', 'timeline')] })] }] });
    const second = await bb(page.locator('[data-tab-id="r4s"]'));
    const third = await bb(page.locator('[data-tab-id="r4u"]'));
    await fingerDrag(page, third.x + third.width / 2, third.y + third.height / 2, second.x + 6, second.y + second.height / 2, 12);
    await page.waitForTimeout(300);
    expect(await tabsOf('r4g'), `reordered by finger (${max ? 'maximized' : 'plain'})`).toEqual(['r4u', 'r4s']);
    expect((await spotState(page, 'r4g'))?.max).toBe(max ? true : undefined);
    // Torn out to the left edge: a new column there.
    await page.waitForTimeout(1000);
    const s2 = await bb(page.locator('[data-tab-id="r4s"]'));
    await fingerDrag(page, s2.x + s2.width / 2, s2.y + s2.height / 2, g.x + 8, g.y + g.height / 2, 14);
    await page.waitForTimeout(300);
    await expect(page.locator('[data-dock-id="r4s"]'), `torn out by finger (${max ? 'maximized' : 'plain'})`).toHaveCount(1);
    expect(await tabsOf('r4g')).toEqual(['r4u']);
    await page.waitForTimeout(1000);
  }
  await page.context().close();
});

test('Help picture: a window header (walkthrough step 5), with Maximize', async ({ browser }) => {
  test.skip(!process.env.CW_SHOTS, 'Only when making Help pictures (CW_SHOTS=1).');
  const page = await open(browser, PC, false);
  const conv = page.locator('[data-dock-id][data-view="conversation"]').first();
  const head = conv.locator('[data-tab-drop]').first();
  const moveBtn = conv.getByTestId('move-button');
  await expect(moveBtn).toHaveAttribute('aria-label', 'Move this window to Screen 2 (opens it)'); // the main window, no screen open
  await page.mouse.move(0, 0);
  const marked = await markUp(page, [
    { target: conv.getByRole('button', { name: 'Choose what this window shows' }), n: 6, shape: 'box', at: 'bottom-left' },
    { target: moveBtn, n: 8, shape: 'box', at: 'top-left' },
    { target: conv.getByRole('button', { name: 'Smaller text in this window' }), n: 5, shape: 'box', at: 'bottom-left' },
    { target: conv.getByRole('button', { name: 'Bigger text in this window' }), shape: 'box' },
    { target: conv.getByTestId('win-max'), n: 10, shape: 'box', at: 'bottom-left', dx: 16 }, // under its own box, clear of the + beside it
    { target: conv.getByRole('button', { name: /^Close this window/ }), n: 9, shape: 'box', at: 'bottom-right' },
  ], { within: conv, pad: 4 });
  try {
    const hb = await bb(head);
    const cb = await bb(conv);
    const x = Math.max(cb.x, hb.x + hb.width - 760);
    await page.screenshot({ path: shot('v2-windows-step-header.png'), clip: { x, y: hb.y, width: hb.x + hb.width - x, height: hb.height + 48 } });
  } finally { await marked.clear(); }
  await page.context().close();
});

test('Help picture: the snap zones, drawn', async ({ browser }) => {
  test.skip(!process.env.CW_SHOTS, 'Only when making Help pictures (CW_SHOTS=1).');
  const ctx = await browser.newContext({ viewport: { width: 760, height: 460 } });
  const page = await ctx.newPage();
  // A drawn diagram, not a page screenshot: the worksheet as a box, each zone named where it is.
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#f1f5f9;font:600 14px Segoe UI,Arial,sans-serif;color:#0f172a">
  <div style="position:absolute;left:30px;top:30px;width:700px;height:400px;border:3px solid #334155;border-radius:10px;background:#fff">
    <div style="position:absolute;left:0;top:0;right:0;height:26px;background:rgba(124,58,237,.28);border-bottom:2px dashed #7c3aed;display:grid;place-items:center">Top edge: Fill the worksheet</div>
    <div style="position:absolute;left:0;top:26px;width:46px;height:90px;background:rgba(37,99,235,.35);border-right:2px dashed #2563eb"></div>
    <div style="position:absolute;left:0;top:116px;width:46px;bottom:90px;background:rgba(14,165,233,.35);border-right:2px dashed #0ea5e9"></div>
    <div style="position:absolute;left:0;bottom:0;width:46px;height:90px;background:rgba(37,99,235,.35);border-right:2px dashed #2563eb"></div>
    <div style="position:absolute;right:0;top:26px;width:46px;height:90px;background:rgba(37,99,235,.35);border-left:2px dashed #2563eb"></div>
    <div style="position:absolute;right:0;top:116px;width:46px;bottom:90px;background:rgba(14,165,233,.35);border-left:2px dashed #0ea5e9"></div>
    <div style="position:absolute;right:0;bottom:0;width:46px;height:90px;background:rgba(37,99,235,.35);border-left:2px dashed #2563eb"></div>
    <div style="position:absolute;left:56px;top:50px">Top-left quarter</div>
    <div style="position:absolute;left:56px;top:195px">Left half</div>
    <div style="position:absolute;left:56px;bottom:40px">Bottom-left quarter</div>
    <div style="position:absolute;right:56px;top:50px;text-align:right">Top-right quarter</div>
    <div style="position:absolute;right:56px;top:195px;text-align:right">Right half</div>
    <div style="position:absolute;right:56px;bottom:40px;text-align:right">Bottom-right quarter</div>
    <div style="position:absolute;left:0;right:0;bottom:8px;text-align:center;color:#64748b;font-weight:400">The bottom edge snaps nothing</div>
    <div style="position:absolute;left:250px;top:150px;width:200px;height:100px;border:2px solid #94a3b8;border-radius:8px;display:grid;place-items:center;text-align:center;color:#475569;font-weight:400;background:#f8fafc">Away from the edges:<br>no snap</div>
  </div></body></html>`);
  await page.screenshot({ path: shot('v2-win11-snap-zones.png') });
  await ctx.close();
});
