import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';
import { over, overOff } from './marks-kit-a';

// Marked-up pictures for the hearing topic's walkthrough (web/src/help/topics/hearing.md). Against the live service. Two parts of it can be shown
// without anything being wrong (the checks only read): Settings' Claude Code hooks card, cropped to the card (its rows say
// whether each key matches and the port is right; it never shows a key), and a test session's Status & helpers window with
// its Heard line. Nothing is clicked in the hooks card (Reinstall would rewrite Claude Code's settings): its button is
// only marked. The red alert in the top bar (step 1) and the red line under a session's Heard line (step 4) only show while
// something is wrong, which must never be made true on this box: so for those two pictures the browser alone is told it is
// (the e2e hook window.__cwStore for the alert, a made-up reply to the session's heard-times request for the red line), and
// nothing on the server changes. The state kept in the browser for the alert's picture holds only the test session, so no
// real session or other alert can be in the crop (single-window crops of the test project only).
// Each badge is the number of the walkthrough step it shows.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `hearing marks ${RUN}`;
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

/** Keep only these sessions in the browser's copy of the state and make up its hearing state (later updates from the server
 * are filtered the same way, so the picture can't change under the camera). */
async function pin(page: Page, o: { ids: string[]; hearing: unknown }) {
  await page.evaluate((o) => {
    const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const store = w.__cwStore;
    if (!store) throw new Error('the e2e hook window.__cwStore is missing');
    w.__cwPin = o;
    if (!w.__cwOrig) w.__cwOrig = store.getState().onMessage;
    const apply = () => {
      const p = w.__cwPin;
      store.setState((s: any) => ({ sessions: s.sessions.filter((x: any) => p.ids.includes(x.id)), hearing: p.hearing })); // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    store.setState({ onMessage: (m: unknown) => { w.__cwOrig(m); apply(); } });
    apply();
  }, o);
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('the hooks card in Settings', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const card = page.locator('section[data-card="hooks"]');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText('Status', { exact: true }).first()).toBeVisible();
  await expect(card.getByTestId('hooks-settings-key')).toBeVisible({ timeout: 20_000 });
  await card.scrollIntoViewIfNeeded();
  // The Session guard part of this card is the session-guard topic's picture; this one stops above it.
  const own = (t: string) => card.getByTestId(t);
  const reinstall = card.getByRole('button', { name: /^(Reinstall|Install)$/ });
  const status = card.locator('.set-row').first();
  // Walkthrough 2: the card's Status and the rows under it that say which key, port or refused calls is wrong.
  const m = await markUp(page, [
    { target: status, n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: own('hooks-settings-key'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: own('hooks-file-key'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: own('hooks-refused'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: reinstall, n: 3, shape: 'box', at: 'top-right' },
  ], { within: card });
  try {
    const h = await card.locator('[data-part="guard"]').boundingBox();
    const c = (await card.boundingBox())!;
    const rb = (await reinstall.boundingBox())!;
    const bottom = Math.min(h ? h.y - 4 : c.y + c.height, Math.max(rb.y + rb.height + 40, m.extent.y + m.extent.height + 8));
    await page.screenshot({ path: shot('v2-hearing-step-card.png'), clip: { x: c.x, y: c.y, width: c.width, height: bottom - c.y } });
  } finally { await m.clear(); }
  await page.context().close();
});

test('a session\'s Heard line in Status & helpers', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-win-id][data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  let status = page.locator('[data-win-id][data-view="status"]');
  if (!(await status.count())) {
    await page.getByRole('button', { name: /Add window/ }).click();
    await page.getByRole('menuitem', { name: 'Status & helpers' }).click();
    status = page.locator('[data-win-id][data-view="status"]');
  }
  await expect(status).toBeVisible({ timeout: 20_000 });
  const heard = status.getByTestId('heard-line');
  await expect(heard).toBeVisible({ timeout: 20_000 });
  await expect(heard).toContainText(/hooks heard/, { timeout: 30_000 });
  await expect(heard).toContainText(/bridge \d+ s ago/, { timeout: 45_000 }); // the bridge checks in every 15 s while idle
  await page.waitForTimeout(600);
  // Walkthrough 5: check a single session any time: "hooks heard 4 s ago · bridge 12 s ago".
  await marked(page, status, 'v2-hearing-step-heard.png', [
    { target: heard, n: 5, label: 'Heard: when its hooks and bridge were last heard', shape: 'box', at: 'top-right' },
  ], [heard, status.getByText('State', { exact: true })]);
  await page.context().close();
});

test('the red alert in the top bar', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: /^Sessions/ }).click();
  const now = Date.now();
  await pin(page, {
    ids: [sessionId],
    hearing: {
      at: now, ok: false, problems: [{ code: 'hooks-missing', text: '1 hook missing' }], since: now - 4 * 60_000,
      hooks: { found: 5, missing: ['Stop'] }, settingsKey: 'match', fileKey: 'match', keyFile: null, otherPorts: [], port: 7600,
      refused: { hooks: 0, bridge: 0, recent: 0, recentSince: null, lastAt: null, sessions: [] },
    },
  });
  const alert = page.getByTestId('hearing-alert');
  await expect(alert).toBeVisible({ timeout: 20_000 });
  await expect(alert).toContainText("CodeWorks can't hear Claude: 1 hook missing since");
  // Every other alert pill is hidden, and the usage meters' numbers (the owner's live account data) are blanked.
  await page.evaluate(() => {
    const tb = document.querySelector('header [role="toolbar"]');
    for (let el = tb?.nextElementSibling as HTMLElement | null; el && el.getAttribute('data-testid') !== 'usage-meters'; el = el.nextElementSibling as HTMLElement | null) {
      if (!/can't hear Claude/.test(el.textContent ?? '') && (el.getBoundingClientRect().width > 0 || el.textContent?.trim())) el.style.visibility = 'hidden';
    }
    const m = document.querySelector('[data-testid="usage-meters"]');
    if (m) (m as HTMLElement).style.visibility = 'hidden';
  });
  await alert.evaluate((el) => { for (const a of el.getAnimations()) { a.pause(); a.currentTime = 300; } }); // held at its bright moment
  await alert.evaluate((el) => { el.style.maxWidth = 'none'; }); // its own 520 px limit cuts a long text off at both ends; the picture shows it whole
  await page.mouse.move(0, 0);
  const header = page.locator('header').first();
  // Walkthrough 1: the alert.
  const around = await over(page, [alert], 'cw-e2e-alert', { grow: 6 }); // room at its left for the badge, which would cover the first letter
  const m = await markUp(page, [{ target: around, n: 1, shape: 'box', at: 'top-left' }], { within: header, pad: 3 });
  try {
    const a = (await alert.boundingBox())!;
    const e = m.extent;
    const x = Math.max(0, Math.min(a.x, e.x) - 10), y = Math.max(0, Math.min(a.y, e.y) - 10);
    await page.screenshot({ path: shot('v2-hearing-step-alert.png'), clip: { x, y, width: Math.max(a.x + a.width, e.x + e.width) + 10 - x, height: Math.max(a.y + a.height, e.y + e.height) + 10 - y } });
  } finally { await m.clear(); await overOff(page); }
  await page.context().close();
});

test('the red line under a session\'s Heard line', async ({ browser }) => {
  const page = await newPage(browser);
  // The session's heard times, as the server would send them while its bridge has gone quiet (made up for the picture).
  await page.route('**/api/hearing/sessions/**', (route) => {
    const t = Date.now();
    return route.fulfill({
      json: {
        hookAt: t - 3_000, bridgeAt: t - 5 * 60_000, hookRefusedAt: null, bridgeRefusedAt: null,
        flag: { which: 'bridge', why: 'silent', text: 'The bridge has been quiet for 5 min while hooks keep coming. If the title bar says calls are refused for a wrong key, restart this session: its bridge keeps the key it started with.' },
      },
    });
  });
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-win-id][data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  let status = page.locator('[data-win-id][data-view="status"]');
  if (!(await status.count())) {
    await page.getByRole('button', { name: /Add window/ }).click();
    await page.getByRole('menuitem', { name: 'Status & helpers' }).click();
    status = page.locator('[data-win-id][data-view="status"]');
  }
  await expect(status).toBeVisible({ timeout: 20_000 });
  const flag = status.getByTestId('heard-flag');
  await expect(flag).toBeVisible({ timeout: 20_000 });
  await expect(flag).toContainText('The bridge has been quiet for 5 min');
  await page.waitForTimeout(600);
  await page.mouse.move(0, 0);
  // Walkthrough 4: its Heard line says in red which of the two has gone quiet and to restart the session.
  await marked(page, status, 'v2-hearing-step-flag.png', [
    { target: status.getByTestId('heard-line'), n: 4, shape: 'box', at: 'top-right' },
  ], [flag, status.getByTestId('heard-line'), status.getByText('State', { exact: true })]);
  await page.context().close();
});
