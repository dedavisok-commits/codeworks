import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost, TEST_PROJECT, TMUX_SOCKET } from './helpers';

// A very wide desktop screen (5120 px) and a
// tablet (about 1480 px) showed one session: the tablet's Terminal window drew the PC's 225-column lines in 49 columns (garbled), and a
// reload or a rotation on either one moved the size to it. Now one terminal is in charge of the size and only real use
// takes it (server/src/services/termBridge.ts TermSizes); a terminal that isn't in charge draws the session at its real
// size, scaled down to fit its window, with a Fit here button (web/src/panels/Terminal/sizing.ts).
// Two browser contexts stand in for the PC and the tablet, on one throwaway session in the test project.
const PC = { width: 5120, height: 1440 };
const TABLET = { width: 1480, height: 900 };
const NAME = `two viewers ${Date.now().toString(36)}`; // unique per run: ended rows from earlier runs share the old name
test.setTimeout(240_000);

let tmuxName = '';
/** The session's real size, as tmux has it (only ever our own session). */
const tmuxSize = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'display-message', '-p', '-t', `=${tmuxName}:`, '#{window_width}x#{window_height}'], { encoding: 'utf8' }).trim();

async function newPage(browser: Browser, vp: { width: number; height: number }): Promise<Page> {
  const ctx = await browser.newContext({ viewport: vp, screen: vp, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  // Start clean, but only on the first load: a reload keeps the tab's worksheets (and its terminal's tab id) as for the owner.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('cw-e2e-tab')) { sessionStorage.clear(); sessionStorage.setItem('cw-e2e-tab', '1'); }
    localStorage.setItem('cw-e2e', '1');
  });
  await login(page);
  return page;
}

/** Home → (Refresh until the row shows) → Open → 4×2 default layout; returns the Terminal window, attached. */
async function openTerminal(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => {
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    return row.getByRole('button', { name: 'Open', exact: true }).count();
  }, { timeout: 60_000, intervals: [1000, 2000] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  const term = page.locator('[data-dock-id][data-view="terminal"]');
  await term.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  return term;
}

type Term = { cols: number; rows: number; element: HTMLElement };
/** How a page's terminal draws: its xterm size, whether it is scaled down, and whether it stays inside its window. */
const drawn = (page: Page) => page.evaluate(() => {
  const t = (window as unknown as { __cwTerm: Term }).__cwTerm;
  const host = document.querySelector('[data-dock-id][data-view="terminal"] .term-host') as HTMLElement;
  const h = host.getBoundingClientRect();
  const s = (host.querySelector('.xterm-screen') as HTMLElement).getBoundingClientRect();
  return {
    size: `${t.cols}x${t.rows}`,
    scaled: getComputedStyle(t.element).transform !== 'none',
    // 1 px for sub-pixel rounding. The fit took the host's 4 px top padding for room and ran the last row up to 4 px past
    // the bottom (in portrait at 900 x 1480: 919 vs 917); it now asks only for the rows the content box holds (sizing.ts
    // fitInside).
    inside: s.left >= h.left - 1 && s.top >= h.top - 1 && s.right <= h.right + 1 && s.bottom <= h.bottom + 1,
  };
});
/** The page's terminal draws exactly tmux's size (a garbled one draws its own, narrower size). */
const showsTmuxSize = async (page: Page) => (await drawn(page)).size === tmuxSize();
const fitHere = (term: Locator) => term.getByRole('button', { name: 'Fit here' });

test('two screens on one session: the one not in charge never garbles, and only real use moves the size', async ({ browser }) => {
  const pc = await newPage(browser, PC);
  const r = await apiPost(pc, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux as string;
  let tablet: Page | undefined;
  try {
    // The PC opens the session first: it is in charge, and tmux has its size.
    const pcTerm = await openTerminal(pc);
    await pc.waitForTimeout(1500); // the worksheet settles
    await expect.poll(() => showsTmuxSize(pc), { timeout: 20_000 }).toBe(true);
    await expect(fitHere(pcTerm)).toHaveCount(0);
    const pcSize = tmuxSize();

    // The tablet opens it too. It is not in charge: it draws the PC's size scaled down into its window (not 225-column
    // lines in 49 columns), offers Fit here, and the session keeps the PC's size.
    tablet = await newPage(browser, TABLET);
    let tabTerm = await openTerminal(tablet);
    await expect(fitHere(tabTerm)).toBeVisible({ timeout: 20_000 });
    await expect.poll(async () => (await drawn(tablet!)).size, { timeout: 15_000 }).toBe(pcSize);
    expect(await drawn(tablet)).toEqual({ size: pcSize, scaled: true, inside: true });
    expect(tmuxSize()).toBe(pcSize);
    await tabTerm.screenshot({ path: shot('v2-terminal-two-viewers-tablet.png') });

    // Passive changes on the tablet take nothing: it rotates (another viewport), reloads, then wakes up (its window
    // comes to the front: only typing or a tap takes the size).
    await tablet.setViewportSize({ width: TABLET.height, height: TABLET.width });
    await tablet.waitForTimeout(1500);
    expect(tmuxSize()).toBe(pcSize);
    await tablet.reload();
    tabTerm = tablet.locator('[data-dock-id][data-view="terminal"]');
    await tabTerm.locator('.xterm-screen').waitFor({ timeout: 20_000 });
    await expect(fitHere(tabTerm)).toBeVisible({ timeout: 20_000 });
    await expect.poll(async () => (await drawn(tablet!)).size, { timeout: 15_000 }).toBe(pcSize);
    expect(tmuxSize()).toBe(pcSize);
    expect((await drawn(pc)).size).toBe(pcSize);
    await tablet.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await tablet.waitForTimeout(1500);
    expect(tmuxSize()).toBe(pcSize);
    await expect(fitHere(tabTerm)).toBeVisible();

    // Fit here on the tablet: it takes the size. The PC is told it is not in charge any more: it draws the tablet's
    // smaller size unscaled, and offers Fit here.
    await fitHere(tabTerm).click();
    await expect.poll(tmuxSize, { timeout: 15_000 }).not.toBe(pcSize);
    await expect.poll(() => showsTmuxSize(tablet!), { timeout: 15_000 }).toBe(true);
    await expect(fitHere(tabTerm)).toHaveCount(0);
    expect(await drawn(tablet)).toMatchObject({ scaled: false, inside: true });
    await expect(fitHere(pcTerm)).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => showsTmuxSize(pc), { timeout: 15_000 }).toBe(true);
    // The tablet is in portrait by now (43 columns but 46 rows): taller than the PC's window, so the PC scales it down to
    // fit by height. What matters: it draws tmux's size (above) and stays inside its window, never garbled.
    expect(await drawn(pc)).toMatchObject({ inside: true });
    await pcTerm.screenshot({ path: shot('v2-terminal-two-viewers-pc.png') });
    const rotated = tmuxSize();

    // The one in charge keeps it through its own reload: after it, its window changing still sizes the session.
    await tablet.reload();
    tabTerm = tablet.locator('[data-dock-id][data-view="terminal"]');
    await tabTerm.locator('.xterm-screen').waitFor({ timeout: 20_000 });
    await expect.poll(() => showsTmuxSize(tablet!), { timeout: 15_000 }).toBe(true);
    await expect(fitHere(tabTerm)).toHaveCount(0);
    await tablet.setViewportSize(TABLET); // rotated back
    await expect.poll(tmuxSize, { timeout: 15_000 }).not.toBe(rotated);
    await expect.poll(() => showsTmuxSize(tablet!), { timeout: 15_000 }).toBe(true);
    await expect(fitHere(pcTerm)).toBeVisible();
    const tabletSize = tmuxSize();

    // The PC's window changes, then comes to the front (passive): the session keeps the tablet's size. A key typed in
    // the PC's terminal takes it back.
    await pc.setViewportSize({ width: 4000, height: 1400 });
    await pc.waitForTimeout(1500);
    expect(tmuxSize()).toBe(tabletSize);
    await pc.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await pc.waitForTimeout(1500);
    expect(tmuxSize()).toBe(tabletSize);
    await pcTerm.locator('.xterm-helper-textarea').focus();
    await pc.keyboard.press('Shift'); // a key, and nothing typed into Claude's input
    await expect.poll(tmuxSize, { timeout: 15_000 }).not.toBe(tabletSize);
    await expect.poll(() => showsTmuxSize(pc), { timeout: 15_000 }).toBe(true);
    await expect(fitHere(pcTerm)).toHaveCount(0);
    await expect(fitHere(tabTerm)).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => showsTmuxSize(tablet!), { timeout: 15_000 }).toBe(true);
    expect((await drawn(tablet)).inside).toBe(true);
  } finally {
    await apiPost(pc, `/api/sessions/${tmuxName}`, {}, 'DELETE');
    await tablet?.context().close();
    await pc.context().close();
  }
});
