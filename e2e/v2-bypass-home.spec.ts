import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost, TMUX_SOCKET } from './helpers';

// (1) a session started without Bypass can be restarted from the Mode menu with Bypass allowed and
// on, same conversation; (2) Home's session list has Show and Sort so open sessions are easy to find.
const VP = { width: 5120, height: 1440 };
const NAME = `bypass home ${Date.now().toString(36)}`;
test.setTimeout(240_000);
let tmuxName = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const footer = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' });

test('Show/Sort on Home, then Bypass for a session started without it', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, allowBypass: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  const sessionId = r.json.sessionId as string;
  await expect.poll(footer, { timeout: 40_000 }).toMatch(/─{8,}/);
  // A conversation to keep: one message and its answer.
  await apiPost(page, `/api/sessions/${tmuxName}/input`, { text: 'Reply with only the word KIWI.', submit: true });
  await expect.poll(footer, { timeout: 60_000 }).toMatch(/KIWI/);

  // Home: Show "Open" keeps it, "Ended" hides it; Sort "Open first" puts open sessions at the top.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME });
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await page.getByTestId('home-show').click();
  await page.getByRole('option', { name: /^Ended/ }).click();
  await expect(row).toHaveCount(0);
  await page.getByTestId('home-show').click();
  await page.getByRole('option', { name: /^Open/ }).click();
  await expect(row).toHaveCount(1);
  await expect(page.locator('tbody tr').filter({ hasText: 'Ended' })).toHaveCount(0);
  await page.getByTestId('home-sort').click();
  await page.getByRole('option', { name: 'Open first' }).click();
  // Only the Sessions card, showing only this test's row: the other rows name other projects (the project filter can't
  // do it, since running sessions of every project stay listed). The style applies only while the picture is taken.
  const card = page.locator('div').filter({ has: page.getByTestId('home-show') }).filter({ has: page.locator('table') }).last();
  // "Show: Open (4)": how many sessions the box has is live data of the owner's, so the picture keeps the word and drops the count.
  await page.getByTestId('home-show').evaluate((el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) n.textContent = (n.textContent ?? '').replace(/ \(\d+\)/, '');
    const i = (el.matches('input') ? el : el.querySelector('input')) as HTMLInputElement | null;
    if (i) i.value = i.value.replace(/ \(\d+\)/, '');
  });
  await card.evaluate((el) => el.setAttribute('data-e2e-shot', ''));
  await row.evaluate((el) => el.setAttribute('data-e2e-keep', ''));
  await card.screenshot({ path: shot('v2-home-show-open.png'), style: '[data-e2e-shot] { height: auto !important; align-self: start !important; flex: none !important } [data-e2e-shot] tbody tr:not([data-e2e-keep]) { display: none !important }' });
  await page.getByTestId('home-show').click();
  await page.getByRole('option', { name: /^All/ }).click();
  const states = await page.locator('tbody tr td:nth-child(4)').allInnerTexts();
  const firstEnded = states.findIndex((t) => /Ended/.test(t));
  if (firstEnded >= 0) expect(states.slice(firstEnded).every((t) => /Ended/.test(t))).toBe(true); // nothing open after an ended one

  // The Mode menu offers the restart; after it, the same conversation runs in Bypass.
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-dock-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await conv.getByRole('button', { name: /^Mode:/ }).click();
  const item = page.getByTestId('mode-bypassPermissions');
  await expect(item).toContainText('click to restart it with Bypass allowed');
  await item.click();
  await page.getByTestId('restart-bypass').click();
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch('/api/sessions')).json()).sessions as Array<{ id: string; tmux?: string; bypassAvailable?: boolean; permissionMode?: string }>).find((s) => s.id === id) ?? null, sessionId), { timeout: 30_000 })
    .toMatchObject({ bypassAvailable: true });
  const v = await page.evaluate(async (id) => ((await (await fetch('/api/sessions')).json()).sessions as Array<{ id: string; tmux?: string }>).find((s) => s.id === id), sessionId);
  tmuxName = v!.tmux!;
  await expect.poll(footer, { timeout: 40_000 }).toMatch(/bypass permissions on/);
  // Same conversation: the earlier answer is still there after the restart.
  await expect(conv.getByText('KIWI', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(conv.getByRole('button', { name: /^Mode:/ })).toContainText('Bypass', { timeout: 15_000 });
  await conv.screenshot({ path: shot('v2-bypass-restarted.png') });
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT').catch(() => undefined);
  await page.context().close();
});
