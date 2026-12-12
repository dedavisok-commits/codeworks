import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { apiPost, TEST_PROJECT, TMUX_SOCKET } from './helpers';
import { newPage, resetLayout, endSession } from './marks-kit-a';
import { startPlainSession, openSession, classic, spots, frame, headerOf, emptySpot, dragStart, drop, centre, savedLayout } from './groups-kit';

// Window groups: joining and splitting by drag, tabs surviving a reload, old saved
// layouts loading and saving back unchanged, a hidden Terminal tab not taking the tmux size, the ready-made groups in
// Add window, and the first-run tour. Run against a test copy of CodeWorks (CW_URL, its own data folder and tmux socket).
const NAME = `groups e2e ${Date.now().toString(36)}`;
const VPS = { width: 2560, height: 1300 };
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';
let page: Page;
const tmuxSize = (name: string) => execFileSync('tmux', ['-L', TMUX_SOCKET, 'display-message', '-p', '-t', name, '#{window_width} #{window_height}'], { encoding: 'utf8' }).trim();
const later = (p: Page) => p.waitForTimeout(1500); // the worksheet saves its layout shortly after a change

async function fresh(browser: Browser): Promise<Page> {
  const p = await newPage(browser, VPS);
  await openSession(p, NAME);
  return p;
}

test.beforeAll(async ({ browser }) => {
  page = await newPage(browser, VPS);
  await resetLayout(page);
  tmux = (await startPlainSession(page, NAME)).tmux;
  await openSession(page, NAME);
});
test.afterAll(async () => {
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('drag a window onto another one\'s header: one spot with two tabs; drag a tab out: two spots again', async () => {
  await classic(page);
  await expect(spots(page)).toHaveCount(8);
  const from = headerOf(frame(page, 'changes')), to = headerOf(frame(page, 'activity'));
  await dragStart(page, await emptySpot(from), await centre(to));
  await expect(page.getByTestId('dock-zone')).toContainText('Add as a tab');
  await drop(page);
  await expect(spots(page)).toHaveCount(7);
  const group = page.locator('[data-spot]:has([data-tab-strip])');
  await expect(group).toHaveCount(1);
  await expect(group.getByTestId('group-tab')).toHaveCount(2);

  // Drag the tab that is not in front out of the header, to the worksheet's right edge: a new column, a spot of its own.
  const tab = group.locator('[data-testid="group-tab"][aria-selected="false"]'); // the front tab's name is a menu button: a press there is no drag
  const grid = (await page.getByTestId('sheet-grid').boundingBox())!;
  await dragStart(page, await centre(tab), { x: grid.x + grid.width - 5, y: grid.y + grid.height / 2 });
  await expect(page.getByTestId('dock-zone')).toContainText('New column');
  await drop(page);
  await expect(spots(page)).toHaveCount(8);
  await expect(page.locator('[data-spot]:has([data-tab-strip])')).toHaveCount(0);
});

test('tabs and the front tab come back after a reload', async ({ browser }) => {
  await classic(page);
  await dragStart(page, await emptySpot(headerOf(frame(page, 'changes'))), await centre(headerOf(frame(page, 'activity'))));
  await drop(page);
  const group = page.locator('[data-spot]:has([data-tab-strip])');
  await expect(group.getByTestId('group-tab')).toHaveCount(2);
  // Bring the first tab forward and then the second: a front that is not the first tab is the one saved as "front".
  await group.getByTestId('group-tab').first().click();
  await group.locator('[data-testid="group-tab"][aria-selected="false"]').click();
  await expect(group.getByTestId('group-tab').last()).toHaveAttribute('aria-selected', 'true');
  const frontName = (await group.locator('[data-testid="group-tab"][aria-selected="true"]').innerText()).trim();
  expect(frontName.length).toBeGreaterThan(0);
  await later(page);
  const p2 = await fresh(browser);
  try {
    const g2 = p2.locator('[data-spot]:has([data-tab-strip])');
    await expect(g2).toHaveCount(1);
    await expect(g2.getByTestId('group-tab')).toHaveCount(2);
    expect((await g2.locator('[data-testid="group-tab"][aria-selected="true"]').innerText()).trim()).toBe(frontName);
    const saved = await savedLayout(p2);
    expect(JSON.stringify(saved)).toMatch(/"tabs"/);
    expect(JSON.stringify(saved)).toMatch(/"front"/);
  } finally { await p2.context().close(); }
});

test('old saved layouts (a 1.x rows layout and a plain columns layout) load unchanged and are saved back unchanged', async ({ browser }) => {
  const W = (id: string, view: string, size: number) => ({ id, view, size, scale: 1 });
  const colsLayout = { cols: [
    { id: 'c1', size: 50, windows: [W('a', 'conversation', 60), W('b', 'changes', 40)] },
    { id: 'c2', size: 50, windows: [W('c', 'terminal', 100)] },
  ] };
  const rowsLayout = { rows: [
    { id: 'r1', size: 60, windows: [W('a', 'conversation', 50), W('b', 'terminal', 50)] },
    { id: 'r2', size: 40, windows: [W('c', 'activity', 50), W('d', 'status', 50)] },
  ] };
  for (const [label, layout, expectCols] of [
    ['cols', colsLayout, [['conversation', 'changes'], ['terminal']]],
    ['rows', rowsLayout, null],
  ] as const) {
    const r = await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout }, 'PUT');
    expect(r.status, label).toBe(200);
    const p = await fresh(browser);
    try {
      // Every saved window is there, as a plain window: no tab strip anywhere.
      const views = (label === 'cols' ? ['conversation', 'changes', 'terminal'] : ['conversation', 'terminal', 'activity', 'status']);
      await expect(spots(p)).toHaveCount(views.length);
      for (const v of views) await expect(frame(p, v)).toBeVisible();
      await expect(p.locator('[data-tab-strip]')).toHaveCount(0);
      // Make the worksheet save (a text size up and back), then read what it saved.
      const conv = frame(p, 'conversation');
      await conv.getByRole('button', { name: 'Bigger text in this window' }).click();
      await conv.getByRole('button', { name: 'Smaller text in this window' }).click();
      await later(p);
      const saved = await savedLayout(p);
      const text = JSON.stringify(saved);
      expect(text, label).not.toMatch(/"tabs"|"front"/);
      const cols = (saved!.cols ?? []).map((c) => c.windows.map((w) => w.view));
      if (expectCols) expect(cols).toEqual(expectCols.map((c) => [...c]));
      else expect(cols.flat().sort()).toEqual([...views].sort());
      for (const c of saved!.cols ?? []) for (const w of c.windows) expect(w.scale ?? 1).toBe(1);
    } finally { await p.context().close(); }
  }
  await resetLayout(page);
});

test('switching to a Terminal tab in a group does not resize tmux', async ({ browser }) => {
  await resetLayout(page);
  await page.reload();
  await openSession(page, NAME);
  await classic(page);
  await expect(frame(page, 'terminal').locator('.xterm-screen')).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2000);
  // Put the Terminal in a group with Changes, then bring Changes to the front: the Terminal is hidden.
  await dragStart(page, await emptySpot(headerOf(frame(page, 'terminal'))), await centre(headerOf(frame(page, 'changes'))));
  await drop(page);
  const group = page.locator('[data-spot]:has([data-tab-strip])');
  const tabs = group.getByTestId('group-tab');
  await expect(tabs).toHaveCount(2);
  const tabOf = (view: string) => group.locator(`[data-tab-id]`).filter({ hasText: view === 'terminal' ? 'Terminal' : 'Changes' }).first();
  await tabOf('changes').click();
  await expect(group.locator('[data-testid="group-tab"][aria-selected="true"]')).toContainText('Changes');
  await page.waitForTimeout(1500);
  const ours = tmuxSize(tmux);
  // Another viewer, in a smaller browser, takes charge of the session's size by real use of its own Terminal. A tab
  // click here that counted as use would take it back to this page's size, so the check below could then fail.
  const other = await newPage(browser, { width: 1100, height: 760 });
  try {
    await openSession(other, NAME);
    await classic(other);
    // Its Terminal draws the session at this page's size and offers Fit here: pressing it is real use (a claim).
    const theirTerm = frame(other, 'terminal');
    await expect(theirTerm.locator('.xterm-screen')).toBeVisible({ timeout: 20_000 });
    await theirTerm.getByRole('button', { name: 'Fit here' }).click();
    await expect.poll(() => tmuxSize(tmux), { timeout: 15_000 }).not.toBe(ours);
    const theirs = tmuxSize(tmux);
    await tabOf('terminal').click();
    await expect(group.locator('[data-testid="group-tab"][aria-selected="true"]')).toContainText('Terminal');
    // This page's Terminal is not in charge and measures a size of its own: it offers Fit here, and tmux keeps theirs.
    await expect(group.getByRole('button', { name: 'Fit here' })).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(2500);
    expect(tmuxSize(tmux)).toBe(theirs);
    await tabOf('changes').click();
    await tabOf('terminal').click();
    await page.waitForTimeout(1500);
    expect(tmuxSize(tmux)).toBe(theirs);
  } finally { await other.context().close(); }
});

test('Add window > a ready-made group adds one spot with its tabs', async () => {
  await resetLayout(page);
  await page.reload();
  await openSession(page, NAME);
  await classic(page);
  const n = await spots(page).count();
  await page.getByRole('button', { name: /Add window/ }).click();
  await expect(page.getByText('Window groups', { exact: true })).toBeVisible();
  await page.locator('[data-group="inbox"]').click();
  await expect(spots(page)).toHaveCount(n + 1);
  const group = page.locator('[data-spot]:has([data-tab-strip])');
  await expect(group).toHaveCount(1);
  expect(await group.getByTestId('group-tab').count()).toBeGreaterThanOrEqual(2);
  await expect(group.getByTestId('group-tab').first()).toContainText('Waiting On You');
});

test.describe('the first-run tour', () => {
  const settings = (p: Page, body: object) => apiPost(p, '/api/settings', body, 'PUT');
  const tourPage = async (browser: Browser) => {
    const p = await newPage(browser, VPS);
    await p.addInitScript(() => localStorage.removeItem('cw-no-tour')); // runs before the app on every load, after login()'s own
    return p;
  };

  test('shows on first run only: Skip, reload, not shown again; Help > Take the tour plays it again', async ({ browser }) => {
    const p = await tourPage(browser);
    try {
      await resetLayout(p);
      expect((await settings(p, { tourDone: false })).status).toBe(200);
      await p.reload();
      await openSession(p, NAME);
      const card = p.getByTestId('tour');
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect(card).toContainText(/Step 1 of \d/);
      await card.getByRole('button', { name: 'Next' }).click();
      await expect(card).toContainText(/Step 2 of \d/);
      await card.getByRole('button', { name: 'Skip tour' }).click();
      await expect(card).toHaveCount(0);
      await expect.poll(async () => p.evaluate(async () => (await (await fetch('/api/settings')).json()).tourDone), { timeout: 10_000 }).toBe(true);

      await p.reload();
      await openSession(p, NAME);
      await p.waitForTimeout(3000);
      await expect(p.getByTestId('tour')).toHaveCount(0);

      // Replay from Help: it plays, and leaves tourDone as it was.
      await p.getByRole('button', { name: 'Help', exact: true }).first().click();
      await p.getByRole('button', { name: 'Take the tour' }).first().click();
      await expect(p.getByTestId('tour')).toBeVisible({ timeout: 15_000 });
      await expect(p.getByTestId('tour')).toContainText('Step 1 of');
      await p.keyboard.press('Escape');
      await expect(p.getByTestId('tour')).toHaveCount(0);
      expect(await p.evaluate(async () => (await (await fetch('/api/settings')).json()).tourDone)).toBe(true);
    } finally { await p.context().close(); }
  });
});
