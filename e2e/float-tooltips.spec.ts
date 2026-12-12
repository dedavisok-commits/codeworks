import { execFileSync } from 'node:child_process';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { apiPost, login, TEST_PROJECT, TMUX_SOCKET } from './helpers';

// A window's header buttons with their help showing (reported).
//
// The cause: Text size zooms the whole page (<html> zoom; 1.2 on a very wide screen), and Fluent's pop-ups sit in a
// portal box 0 px tall, from which Floating UI reads the zoom sideways but not up and down. Every tooltip landed
// (zoom - 1) x its distance from the top too low: a tooltip "above" a button far enough down (a floating window from
// Add window lands mid-page) sat right on the button and took its clicks. The fix (web/src/theme/theme.css) gives the
// portal box a plain height (no border: a border's clientTop hid every header tooltip from 140 % text size), the box
// takes no clicks and is transparent (Fluent copies the provider's theme classes, background included, onto every
// portal box, so with a height an opaque box was a solid band over the top bar), and tooltips never take pointer
// events. A tab's × places its help from the whole tab, so it clears
// the tab row (web/src/win/pages/Workbook.tsx › TabClose).
//
// For every header button, docked and floating, mouse and touch, at the automatic text size and at 150 % and 200 %:
// its tooltip shows (not hidden by Floating UI's checks), clears the whole header row, takes no pointer events, what is
// under the button's centre is the button, and the click (or tap) does its job. At rest and with each tooltip up, every
// portal box is see-through (elementFromPoint looks past a box that takes no clicks, so it can't see one drawn over the
// top bar; the computed background can).
//
// The title bar's move button (2026-11-09: a one-click "move to the other screen", beside the text size buttons)
// is checked the same way, and its own case moves a floating window to Screen 2 and back: Playwright's Chromium has the
// BroadcastChannel and Web Locks screens need, and Screen 2 opens as another page of the same context (as in
// v2-screens.spec.ts), never the owner's own browsers. The copy's Screen 2 row for the test project is forgotten after.
//
// NEVER against the live CodeWorks: only a test copy (own port, data folder and tmux socket). Its session is a plain
// tmux session this spec starts on the copy's socket in the test project, shown to the page through the test hooks.
// The 150 % and 200 % cases change the copy's own Text size setting (PUT /api/settings) and put it back to Automatic.
//   cd web && npm run build
//   cd server && CODEWORKS_PORT=<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-floattips \
//     CODEWORKS_TRANSCRIPTS_DIR=$C/projects npx tsx src/index.ts
//   CW_COPY=float-tips CW_URL=http://localhost:<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-floattips \
//     npx playwright test -c e2e/playwright.config.ts float-tooltips
// It saves no pictures (a failure's own screenshot stays in test-results, never committed).
test.skip(process.env.CW_COPY !== 'float-tips', 'Runs only against a test copy; see the comment at the top.');
test.skip(TMUX_SOCKET === 'codeworks', 'Needs the test copy\'s own tmux socket (CODEWORKS_TMUX_SOCKET), never the live one.');
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

const RUN = Date.now().toString(36);
const SHELL = `cw-test-floattip-${RUN}`;
// A PC with a 5120 x 1440 screen: Text size's automatic zoom is 1.2 (web/src/win/theme.ts autoScale); a tablet
// of about 1480 x 924 gets none. Settings' Bigger goes up 10 % a step from there, so 140 % is two clicks.
type Dev = { vp: { width: number; height: number }; screen: { width: number; height: number }; zoom: number; uiScale: number };
const PC: Dev = { vp: { width: 2560, height: 1300 }, screen: { width: 5120, height: 1440 }, zoom: 1.2, uiScale: 0 };
const TABLET: Dev = { vp: { width: 1480, height: 924 }, screen: { width: 1480, height: 924 }, zoom: 1, uiScale: 0 };
const PC150: Dev = { ...PC, zoom: 1.5, uiScale: 1.5 };
const PC200: Dev = { ...PC, zoom: 2, uiScale: 2 };
const tm = (...a: string[]) => execFileSync('tmux', ['-L', TMUX_SOCKET, ...a], { encoding: 'utf8' }).trim();

test.beforeAll(() => { tm('new-session', '-d', '-s', SHELL, '-x', '120', '-y', '40', '-c', TEST_PROJECT, 'exec bash --norc --noprofile'); });
test.afterAll(() => { try { tm('kill-session', '-t', `=${SHELL}`); } catch { /* gone */ } });

/**
 * Every Fluent portal box on <body> draws nothing: its background is transparent. `min` is how many there must be (one
 * at least while a tooltip is up).
 */
async function portalsClear(page: Page, why: string, min = 0) {
  const boxes = await page.locator('body > [data-portal-node]').evaluateAll((els) => els.map((e) => {
    const cs = getComputedStyle(e);
    return { bg: cs.backgroundColor, image: cs.backgroundImage, height: e.getBoundingClientRect().height };
  }));
  expect(boxes.length, `portal boxes ${why}`).toBeGreaterThanOrEqual(min);
  for (const b of boxes) expect({ bg: b.bg, image: b.image }, `a portal box ${why} (${b.height} px tall) is see-through`).toEqual({ bg: 'rgba(0, 0, 0, 0)', image: 'none' });
}

/** Wait until `read` gives the same answer `times` samples in a row (the page's bars settle as their data comes). */
async function settled(read: () => Promise<string>, times = 3, every = 500, timeout = 25_000) {
  let last = '';
  let same = 0;
  await expect.poll(async () => { const now = await read(); same = now === last ? same + 1 : 0; last = now; return same; }, { intervals: [every], timeout }).toBeGreaterThanOrEqual(times);
}

/** A logged-in page on the test session's worksheet, in its starting layout, at `dev`'s text size. */
async function open(browser: Browser, dev: Dev, touch: boolean): Promise<Page> {
  const ctx = await browser.newContext({ viewport: dev.vp, screen: dev.screen, hasTouch: touch, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await login(page);
  expect((await apiPost(page, '/api/settings', { uiScale: dev.uiScale }, 'PUT')).status).toBe(200);
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
  await page.reload();
  await page.getByRole('button', { name: /New session/ }).first().waitFor();
  await page.evaluate(({ tmux, cwd }) => {
    type S = { sessions: Array<{ tmux?: string }> };
    const w = window as unknown as { __cwStore: { getState(): S; setState(s: unknown): void; subscribe(cb: (s: S) => void): void }; __cwOpenTerminal(t: string): void };
    const fake = { id: `e2e-${tmux}`, tmux, project: cwd, cwd, name: tmux, status: 'idle', since: Date.now(), activity: '', subagents: [] };
    // The server's session list doesn't have it (it isn't a Claude session): put it back each time the list comes.
    const keep = (st: S) => { if (!st.sessions.some((x) => x.tmux === tmux)) w.__cwStore.setState({ sessions: [...st.sessions, fake] }); };
    w.__cwStore.subscribe(keep);
    keep(w.__cwStore.getState());
    w.__cwOpenTerminal(tmux);
  }, { tmux: SHELL, cwd: TEST_PROJECT });
  await page.locator('[data-dock-id]').first().waitFor({ timeout: 20_000 });
  await expect.poll(async () => Number(await page.evaluate(() => getComputedStyle(document.documentElement).zoom))).toBeCloseTo(dev.zoom, 2);
  // The bars above the worksheet fill in as their data comes (alerts, meters) and push the windows down: wait for it.
  await settled(async () => JSON.stringify(await page.locator('[data-dock-id]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().y))));
  await portalsClear(page, 'at rest');
  return page;
}

/** Add window › Timeline & notes: it lands floating. */
async function addFloat(page: Page): Promise<Locator> {
  await page.locator('[data-tour="add-window"]').click();
  await page.getByRole('menuitem', { name: 'Timeline & notes', exact: true }).click();
  const float = page.getByTestId('float-window');
  await expect(float).toHaveCount(1);
  await settled(async () => JSON.stringify(await float.boundingBox()));
  return float;
}

const SMALLER = 'Smaller text in this window';
const BIGGER = 'Bigger text in this window';
const CLOSE = 'Close this window (the session keeps running)';
// No screen is open in a fresh browser context, so from Main the button opens Screen 2.
const MOVE_OPENS = 'Move this window to Screen 2 (opens it)';
const MOVE_TO_2 = 'Move this window to Screen 2';
const MOVE_TO_MAIN = 'Move this window to Main';
type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) => a.y < b.y + b.height && a.y + a.height > b.y && a.x < b.x + b.width && a.x + a.width > b.x;

/**
 * Show `btn`'s tooltip and check it: shown (not hidden by Floating UI's checks), clear of the window's whole header row,
 * taking no pointer events, and the button itself is what is under its centre. A mouse rests on the button; a touch
 * page has no hover, so there the tooltip comes from a keyboard focus (its other way in), the case where it is still up
 * when the finger comes down.
 */
async function tipClear(page: Page, frame: Locator, btn: Locator, text: string, touch: boolean) {
  // At 200 % the page is wider than the browser window and the floating window lands partly past its right edge: bring
  // the button into view first, as the owner would by scrolling (a mouse moved to a point outside the window hovers nothing).
  await btn.scrollIntoViewIfNeeded();
  await settled(async () => JSON.stringify(await btn.boundingBox()), 2, 250);
  const b0 = (await btn.boundingBox())!;
  if (touch) await btn.focus();
  else await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2);
  const tip = page.getByRole('tooltip').filter({ hasText: text }).filter({ visible: true });
  await expect(tip).toHaveCount(1);
  await expect(tip).toBeVisible();
  await settled(async () => JSON.stringify(await tip.boundingBox()), 2, 150); // let it settle where it is placed
  // (data-popper-escaped only says it reaches outside the window's own box, as it should for a tooltip above the header.)
  const state = await tip.evaluate((e) => ({ hidden: e.hasAttribute('data-popper-reference-hidden'), visibility: getComputedStyle(e).visibility, pe: getComputedStyle(e).pointerEvents }));
  expect(state, `the "${text}" tooltip is shown`).toEqual({ hidden: false, visibility: 'visible', pe: 'none' });
  await portalsClear(page, `with the "${text}" tooltip up`, 1);
  const t = (await tip.boundingBox())!;
  const b = (await btn.boundingBox())!; // measured now, with the tooltip up
  expect(overlaps(t, b), `the "${text}" tooltip ${JSON.stringify(t)} sits on its button ${JSON.stringify(b)}`).toBe(false);
  // Every control in the header (its buttons, tabs, the window menu, the text size): none may be under the tooltip.
  const controls = await frame.locator(':scope > div').first().locator('button, [role="tab"], [role="button"], input, span').evaluateAll((els) =>
    els.map((e) => { const r = e.getBoundingClientRect(); return { name: e.getAttribute('aria-label') ?? e.textContent ?? '', x: r.x, y: r.y, width: r.width, height: r.height }; }).filter((r) => r.width > 0 && r.height > 0));
  expect(controls.length).toBeGreaterThan(2);
  const under = controls.filter((c) => overlaps(t, c));
  expect(under, `the "${text}" tooltip ${JSON.stringify(t)} sits on header controls`).toEqual([]);
  const hit = await btn.evaluate((el, p) => { const at = document.elementFromPoint(p.x, p.y); return !!at && el.contains(at) ? '' : `${at?.tagName}.${at?.className} ${at?.getAttribute('role')} ${at?.textContent?.slice(0, 60)}`; }, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
  expect(hit, `what is under the centre of "${text}" ${JSON.stringify(b)} is the button`).toBe('');
}

/** Put a tooltip away (the mouse off it, the focus gone) and wait until no tooltip shows. */
async function tipAway(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(page.getByRole('tooltip').filter({ visible: true })).toHaveCount(0);
}

const pct = async (frame: Locator) => Number((await frame.getByText(/^\d+%$/).first().textContent())!.replace('%', ''));

const CASES: Array<[string, Dev, boolean]> = [
  ['mouse, PC', PC, false],
  ['touch, tablet', TABLET, true],
  ['touch, PC-sized screen', PC, true],
  ['mouse, PC at 150 %', PC150, false],
  ['mouse, PC at 200 %', PC200, false],
  ['touch, PC-sized screen at 150 %', PC150, true],
];

test.afterAll(async ({ browser }) => {
  // Back to Automatic text size on the copy, whatever the last case left.
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await login(page);
  await apiPost(page, '/api/settings', { uiScale: 0 }, 'PUT');
  await ctx.close();
});

for (const [name, dev, touch] of CASES) {
  test(`${name}: a floating window's −, + and × work while their help shows; docked windows' help clears their headers`, async ({ browser }) => {
    const page = await open(browser, dev, touch);
    const press = async (l: Locator) => { if (touch) await l.tap(); else await l.click(); };

    // The floating window from Add window (the report).
    const float = await addFloat(page);
    const frame = float.locator('[data-win-id]').first();
    const p0 = await pct(frame);
    // Menus are placed by the same code: the window menu opens attached to the window's name (right under it, or right
    // above it when there is more room there), not somewhere lower down.
    const winName = float.getByRole('button', { name: 'Choose what this window shows' });
    const nb = (await winName.boundingBox())!;
    await press(winName);
    const menu = page.getByTestId('window-menu');
    await expect(menu).toBeVisible();
    await settled(async () => JSON.stringify(await menu.boundingBox()), 2, 150);
    const mb = (await menu.boundingBox())!;
    const below = mb.y - (nb.y + nb.height);
    const above = nb.y - (mb.y + mb.height);
    expect(Math.min(Math.abs(below - 6), Math.abs(above - 6)), `the window menu ${JSON.stringify(mb)} is attached to its name ${JSON.stringify(nb)}`).toBeLessThan(8);
    await press(winName); // the name closes its own menu again
    await expect(menu).toHaveCount(0);
    await tipAway(page);

    // The move button: its help clears the header too (its click is the Screen 2 case below).
    await tipClear(page, frame, float.getByRole('button', { name: MOVE_OPENS }), MOVE_OPENS, touch);
    await tipAway(page);
    await tipClear(page, frame, float.getByRole('button', { name: BIGGER }), BIGGER, touch);
    await press(float.getByRole('button', { name: BIGGER }));
    await expect.poll(() => pct(frame)).toBe(p0 + 10);
    await tipClear(page, frame, float.getByRole('button', { name: SMALLER }), SMALLER, touch);
    await press(float.getByRole('button', { name: SMALLER }));
    await expect.poll(() => pct(frame)).toBe(p0);
    await tipClear(page, frame, float.getByRole('button', { name: CLOSE }), CLOSE, touch);
    await press(float.getByRole('button', { name: CLOSE }));
    await expect(float).toHaveCount(0);
    await tipAway(page);

    // Every docked window (the lower ones are where the old placement went furthest wrong): its + and, in a group, each
    // tab's ×, whose help must clear the tab row too.
    const docked = page.locator('[data-dock-id]');
    const n = await docked.count();
    expect(n).toBeGreaterThan(1);
    const vp = page.viewportSize()!;
    const onPage = (bb: Box | null) => !!bb && bb.x >= 0 && bb.y >= 0 && bb.x + bb.width <= vp.width && bb.y + bb.height <= vp.height;
    let tabXs = 0;
    for (let i = 0; i < n; i++) {
      const w = docked.nth(i);
      const plus = w.getByRole('button', { name: BIGGER });
      if (onPage(await plus.boundingBox())) { // not a window running off the page's edge
        await tipClear(page, w, plus, BIGGER, touch);
        await tipAway(page);
      }
      const move = w.getByTestId('move-button');
      await expect(move, 'every docked window (and group) has its move button').toHaveCount(1);
      if (onPage(await move.boundingBox())) {
        const name = (await move.getAttribute('aria-label'))!;
        expect(name).toMatch(/^Move .+ to Screen 2 \(opens it\)$/); // "this window", or a group's front tab by name
        await tipClear(page, w, move, name, touch);
        await tipAway(page);
      }
      const xs = w.locator('[role="tab"] button[aria-label^="Close "]');
      for (let j = 0; j < await xs.count(); j++) {
        const x = xs.nth(j);
        if (!onPage(await x.boundingBox())) continue;
        await tipClear(page, w, x, CLOSE, touch);
        await tipAway(page);
        tabXs++;
      }
    }
    expect(tabXs, 'the starting layout has window groups with tabs').toBeGreaterThan(0);

    await page.context().close();
  });
}

test("mouse, PC: the title bar's move button takes a floating window to Screen 2 in one click, and back to Main", async ({ browser }) => {
  const page = await open(browser, PC, false);
  try {
    const float = await addFloat(page);
    const winId = (await float.locator('[data-win-id]').first().getAttribute('data-win-id'))!;
    const btn = float.getByRole('button', { name: MOVE_OPENS });
    await tipClear(page, float.locator('[data-win-id]').first(), btn, MOVE_OPENS, false);
    // One click: Screen 2 opens (a page of this context) and the window lands there, floating.
    const opened = page.context().waitForEvent('page');
    await btn.click();
    const s2 = await opened;
    await s2.waitForURL(/[?&]screen=2(&|$)/);
    await expect(s2.getByTestId('screen-name')).toHaveText('Screen 2');
    // Screen 2 knows the test's tmux session only once it is in its store too (the server's list doesn't have it).
    await s2.waitForFunction(() => !!(window as unknown as { __cwStore?: unknown }).__cwStore);
    await s2.evaluate(({ tmux, cwd }) => {
      type S = { sessions: Array<{ tmux?: string }> };
      const w = window as unknown as { __cwStore: { getState(): S; setState(s: unknown): void; subscribe(cb: (s: S) => void): void } };
      const fake = { id: `e2e-${tmux}`, tmux, project: cwd, cwd, name: tmux, status: 'idle', since: Date.now(), activity: '', subagents: [] };
      const keep = (st: S) => { if (!st.sessions.some((x) => x.tmux === tmux)) w.__cwStore.setState({ sessions: [...st.sessions, fake] }); };
      w.__cwStore.subscribe(keep);
      keep(w.__cwStore.getState());
    }, { tmux: SHELL, cwd: TEST_PROJECT });
    const there = s2.getByTestId('float-window').filter({ has: s2.locator(`[data-win-id="${winId}"]`) });
    await expect(there).toHaveCount(1, { timeout: 20_000 });
    await expect(page.locator(`[data-win-id="${winId}"]`)).toHaveCount(0);
    // Main now has Screen 2 open: the button says so, and opens nothing more.
    await expect(page.getByTestId('move-button').first()).toHaveAttribute('aria-label', /^Move .+ to Screen 2$/);
    expect(await page.getByRole('button', { name: MOVE_TO_2 }).count()).toBeGreaterThan(0);

    // On Screen 2 the button goes back to Main; its help clears the header there too.
    await settled(async () => JSON.stringify(await there.boundingBox()));
    const back = there.getByRole('button', { name: MOVE_TO_MAIN });
    await tipClear(s2, there.locator('[data-win-id]').first(), back, MOVE_TO_MAIN, false);
    await back.click();
    await expect(there).toHaveCount(0);
    await expect(page.getByTestId('float-window').filter({ has: page.locator(`[data-win-id="${winId}"]`) })).toHaveCount(1, { timeout: 10_000 });
    await s2.close();
  } finally {
    await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null, screen: 2 }, 'PUT');
    await page.context().close();
  }
});
