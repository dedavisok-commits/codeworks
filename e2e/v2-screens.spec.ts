import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { login, apiPost, shot, TEST_PROJECT } from './helpers';

// Extra screens. Screen 2 is another CodeWorks window: it follows the main window's session tab, shows its own windows of that
// session, and saves them per project in its own row (`layout@2:<folder>`), never in main's (`layout:<folder>`).
//
// The owner's own windows and sessions are never touched. This runs in Playwright's own Chromium, so its BroadcastChannel,
// Web Locks and storage can't reach his browsers; screens open only as pages of this run's context. It works only in the
// test project, with two sessions of its own that end afterwards. It opens no Browser, Phone, Logcat or Android builds
// window (the server's 8 Browser tabs are shared with his windows), never uses Layout › Apply or the startup default,
// and resets the test project's three rows (main, Screen 2, Screen 3) before and after: the other specs expect main's
// 4×2 with a Conversation window there.
// Not testable here: placement on monitors and a blocked pop-up (Playwright has no window-management permission and never
// blocks pop-ups). Those are checked by hand.
const RUN = Date.now().toString(36);
const NAME_A = `screens-a-${RUN}`;
const NAME_B = `screens-b-${RUN}`;
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let ctx: BrowserContext | undefined;
let main: Page;
let s2: Page;
const started: Array<{ tmux: string; sessionId: string }> = [];

/** Forget the test project's rows for main, Screen 2 and Screen 3 (`layout: null`). */
async function resetRows(page: Page) {
  for (const screen of [undefined, 2, 3]) {
    const r = await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null, ...(screen ? { screen } : {}) }, 'PUT');
    expect(r.status).toBe(200);
  }
}

/** The windows of one kind that a CodeWorks window shows (its active session's). */
const wins = (page: Page, view: 'conversation' | 'activity') => page.locator(`[data-win-id][data-view="${view}"]`);

interface Counts { conversation: number; activity: number; total: number }
/** The windows a CodeWorks window shows for its active session, by kind. */
async function shown(page: Page): Promise<Counts> {
  return { conversation: await wins(page, 'conversation').count(), activity: await wins(page, 'activity').count(), total: await page.locator('[data-win-id]').count() };
}
/** The test project's saved row for main (no screen) or Screen 2/3, counted the same way; `row: false` when there is none. */
function saved(page: Page, screen?: 2 | 3): Promise<Counts & { row: boolean }> {
  return page.evaluate(async ({ folder, screen }) => {
    const r = await (await fetch(`/api/layouts?folder=${encodeURIComponent(folder)}${screen ? `&screen=${screen}` : ''}`)).json();
    const l = r.layout as { cols?: Array<{ windows: Array<{ view: string }> }>; floats?: Array<{ view: string }> } | null;
    const views = l ? [...(l.cols ?? []).flatMap((c) => c.windows), ...(l.floats ?? [])].map((w) => w.view) : [];
    return { row: !!l, conversation: views.filter((v) => v === 'conversation').length, activity: views.filter((v) => v === 'activity').length, total: views.length };
  }, { folder: TEST_PROJECT, screen });
}
/** Does the startup default template have a part for Screen 2? A new screen then starts with it instead of empty. */
const defaultHasScreen2 = (page: Page) => page.evaluate(async () => {
  const r = await (await fetch('/api/layouts')).json();
  return !!(r.defaultName && r.templates?.[r.defaultName]?.screens?.['2']);
});

/** Click something in main that opens Screen 2, and return the screen: a new page of this context, at /?screen=2. */
async function openScreen2(trigger: Locator): Promise<Page> {
  const opened = ctx!.waitForEvent('page');
  await trigger.click();
  const p = await opened;
  await p.waitForURL(/[?&]screen=2(&|$)/);
  await expect(p.getByTestId('screen-bar')).toBeVisible();
  await expect(p.getByTestId('screen-name')).toHaveText('Screen 2');
  return p;
}

/** A page of main's menu bar (Home, Sessions …). */
const menuTab = (name: string | RegExp) => main.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name, exact: typeof name === 'string' });

/** Home › Open on a session's row: main then shows its worksheet. */
async function openFromHome(name: string) {
  await menuTab('Home').click();
  const row = main.locator('tr', { hasText: name }).first();
  await expect.poll(async () => { await main.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(main.getByTestId('sheet-tab').filter({ hasText: name })).toBeVisible();
}

/** A window's title menu › Move to › Main or Screen 2, in the CodeWorks window that shows it. */
async function moveTo(page: Page, view: 'conversation' | 'activity', target: 'Main' | 'Screen 2') {
  await wins(page, view).first().getByRole('button', { name: 'Choose what this window shows' }).click();
  await page.getByRole('menuitem', { name: 'Move to', exact: true }).click();
  // An open screen's item is its bare name ("Screen 2 (opens it)" would mean main thinks it is closed).
  await page.getByRole('menuitem', { name: target, exact: true }).click();
}

test.afterAll(async ({ browser }) => {
  // Every window of the run closes first (main and its screens), so no save of theirs can land after the reset.
  await ctx?.close().catch(() => undefined);
  const c = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await c.newPage();
  await login(page);
  await page.waitForTimeout(1000); // a save sent while a window closed (keepalive) is in before the rows are reset
  for (const s of started) await apiPost(page, `/api/sessions/${s.tmux}`, {}, 'DELETE').catch(() => undefined);
  await resetRows(page).catch(() => undefined);
  await c.close();
});

test('Add screen opens Screen 2, and it follows the main window', async ({ browser }) => {
  ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true });
  // For every page of the context, so the screens get the e2e hooks too (a new window's first blank page may refuse
  // storage). Nothing here clears a screen's sessionStorage.
  await ctx.addInitScript(() => { try { localStorage.setItem('cw-e2e', '1'); } catch { /* about:blank */ } });
  main = await ctx.newPage();
  await login(main);
  await resetRows(main);
  for (const name of [NAME_A, NAME_B]) {
    const r = await apiPost(main, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name });
    expect(r.status).toBe(200);
    started.push({ tmux: r.json.tmux, sessionId: r.json.sessionId });
  }
  for (const s of started) {
    await expect.poll(async () => main.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, s.sessionId), { timeout: 30_000 }).toBeGreaterThan(0);
  }

  // No session open in main yet: Sessions › Add screen still opens Screen 2, which says so.
  await menuTab(/^Sessions/).click();
  s2 = await openScreen2(main.getByTestId('add-screen'));
  await expect(s2.getByTestId('screen-empty')).toContainText('No session open in the main window');
  await expect(s2).toHaveTitle('CodeWorks · Screen 2');

  // Main opens A: the screen follows. With nothing saved for it, it starts empty (the owner's answer Q1), unless the startup
  // default template has a part for Screen 2.
  await openFromHome(NAME_A);
  await expect(s2.getByTestId('screen-session')).toContainText(NAME_A);
  await expect(s2).toHaveTitle(`CodeWorks · Screen 2 · ${NAME_A}`);
  if (!(await defaultHasScreen2(main))) await expect(s2.getByTestId('screen-empty')).toContainText(`Nothing on Screen 2 for ${NAME_A} yet`);

  // Main opens B, then goes back to A's tab: the screen follows each change.
  await openFromHome(NAME_B);
  await expect(s2.getByTestId('screen-session')).toContainText(NAME_B);
  await main.getByTestId('sheet-tab').filter({ hasText: NAME_A }).click();
  await expect(s2.getByTestId('screen-session')).toContainText(NAME_A);
});

test('Move to sends windows to Screen 2 and back, and each CodeWorks window saves only its own row', async () => {
  // Main in Classic 4 × 2: plain windows, no groups. The starting layout has window groups, whose tabs behind the front
  // one aren't drawn (so not counted here), and whose menu reads "Move this window to".
  await main.getByRole('button', { name: 'Layout', exact: true }).click();
  await main.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(main.locator('[data-dock-id]')).toHaveCount(8, { timeout: 20_000 });
  const m0 = await shown(main), s0 = await shown(s2);
  expect(m0.conversation).toBeGreaterThan(0);
  expect(m0.activity).toBeGreaterThan(0);

  // Conversation, then Activity, from main to Screen 2: the same windows leave main and land there. Each move is waited
  // for: a docked window leaving remounts main's other docked windows.
  await moveTo(main, 'conversation', 'Screen 2');
  await expect(wins(main, 'conversation')).toHaveCount(m0.conversation - 1);
  await expect(wins(s2, 'conversation')).toHaveCount(s0.conversation + 1);
  await moveTo(main, 'activity', 'Screen 2');
  const m1 = { conversation: m0.conversation - 1, activity: m0.activity - 1, total: m0.total - 2 };
  const s1 = { conversation: s0.conversation + 1, activity: s0.activity + 1, total: s0.total + 2 };
  await expect.poll(() => shown(main)).toEqual(m1);
  await expect.poll(() => shown(s2)).toEqual(s1);
  // Main's row no longer holds them, Screen 2's row holds them, and Screen 3's row was never written.
  await expect.poll(() => saved(main)).toEqual({ row: true, ...m1 });
  await expect.poll(() => saved(main, 2)).toEqual({ row: true, ...s1 });
  expect((await saved(main, 3)).row).toBe(false);
  // The pictures: main's Screens buttons (Add screen and the Screen 2 · open chip), and the Activity window that moved
  // to Screen 2. Never the whole page: the top bar and the tab bar can name other projects and sessions.
  await expect(main.getByTestId('screen-chip-2')).toContainText('Screen 2 · open');
  await main.getByRole('group', { name: 'Screens', exact: true }).screenshot({ path: shot('v2-screens-main.png') });
  await wins(s2, 'activity').first().screenshot({ path: shot('v2-screens-screen2.png') });

  // And back: Activity from Screen 2 to Main.
  await moveTo(s2, 'activity', 'Main');
  const m2 = { ...m1, activity: m0.activity, total: m1.total + 1 };
  const s2Left = { ...s1, activity: s0.activity, total: s1.total - 1 };
  await expect.poll(() => shown(main)).toEqual(m2);
  await expect.poll(() => shown(s2)).toEqual(s2Left);
  await expect.poll(() => saved(main)).toEqual({ row: true, ...m2 });
  await expect.poll(() => saved(main, 2)).toEqual({ row: true, ...s2Left });
});

test('Close screen keeps its windows in its row; the chip brings Screen 2 back with them', async () => {
  const left = await shown(s2);
  const closed = s2.waitForEvent('close');
  await s2.getByRole('button', { name: 'Close screen', exact: true }).click().catch(() => undefined); // the window may close under the click
  await closed;
  // Main offers it back, with how many windows its row holds for this project.
  const chip = main.getByTestId('screen-chip-2');
  await expect(chip).toContainText(new RegExp(`Screen 2 · ${left.total} windows?`));
  s2 = await openScreen2(chip);
  await expect(s2.getByTestId('screen-session')).toContainText(NAME_A);
  await expect.poll(() => shown(s2)).toEqual(left);
});
