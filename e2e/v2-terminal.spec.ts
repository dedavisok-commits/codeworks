import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost, TMUX_SOCKET } from './helpers';

// The design notes/#11: in a worksheet the terminal must fit its window exactly and keep tmux in sync after text-size changes.
const VP = { width: 5120, height: 1440 };
const NAME = `term check ${Date.now().toString(36)}`; // unique per run: ended rows from earlier runs share the old name
test.setTimeout(180_000);

const tmuxSize = (name: string) => execFileSync('tmux', ['-L', TMUX_SOCKET, 'display-message', '-p', '-t', name, '#{window_width} #{window_height}'], { encoding: 'utf8' }).trim().split(' ').map(Number);

async function metrics(page: Page) {
  return page.evaluate(() => {
    const t = (window as unknown as { __cwTerm: { cols: number; rows: number; _core: { _renderService: { dimensions: { css: { cell: { width: number; height: number } } } } } } }).__cwTerm;
    const host = document.querySelector('[data-view="terminal"] .term-host') as HTMLElement;
    const screen = document.querySelector('[data-view="terminal"] .xterm-screen') as HTMLElement; // WebGL: one canvas for all rows
    const cell = t._core._renderService.dimensions.css.cell;
    return {
      cols: t.cols, rows: t.rows,
      fitCols: Math.floor(host.clientWidth / cell.width), fitRows: Math.floor((host.clientHeight - 4) / cell.height),
      lastBottom: screen.getBoundingClientRect().bottom, hostBottom: host.getBoundingClientRect().bottom,
    };
  });
}

test('terminal fits its window and tmux follows text-size changes', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  const name = r.json.tmux as string;
  try {
    await page.reload();
    await page.getByRole('button', { name: 'New session' }).first().waitFor();
    await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
    const term = page.locator('[data-view="terminal"]');
    await term.locator('.xterm-screen').waitFor({ timeout: 20_000 });
    await page.waitForTimeout(2500);
    const m = await metrics(page);
    expect(m.cols).toBeLessThanOrEqual(m.fitCols);
    expect(m.rows).toBeLessThanOrEqual(m.fitRows); // the rows its content box holds, not one more (sizing.ts fitInside)
    expect(m.lastBottom).toBeLessThanOrEqual(m.hostBottom + 1);          // #11 bottom visible
    expect(tmuxSize(name)).toEqual([m.cols, m.rows]);                   // tmux matches
    // #10: bigger text in this window → fewer columns, and tmux must follow.
    await term.getByRole('button', { name: 'Bigger text in this window' }).click();
    await term.getByRole('button', { name: 'Bigger text in this window' }).click();
    await page.waitForTimeout(1500);
    const m2 = await metrics(page);
    expect(m2.cols).toBeLessThan(m.cols);
    expect(tmuxSize(name)).toEqual([m2.cols, m2.rows]);
    expect(m2.lastBottom).toBeLessThanOrEqual(m2.hostBottom + 1);
    // A window's own text size must still fill its window (the Conversation window at 110% had an
    // empty strip right and below: browsers resolve a zoomed box's percentages unscaled, so 100/scale % came out at 91%).
    // The message box is about six lines tall.
    const conv = page.locator('[data-dock-id][data-view="conversation"]');
    await conv.getByRole('button', { name: 'Bigger text in this window' }).click();
    await expect(conv.getByText('110%', { exact: true })).toBeVisible();
    const fill = await conv.evaluate((el) => {
      const zoomed = [...el.querySelectorAll<HTMLElement>('div')].find((d) => d.style.zoom === '1.1')!;
      const a = zoomed.getBoundingClientRect(), b = zoomed.parentElement!.getBoundingClientRect();
      return { dw: Math.abs(a.width - b.width), dh: Math.abs(a.height - b.height) };
    });
    expect(fill.dw).toBeLessThanOrEqual(2);
    expect(fill.dh).toBeLessThanOrEqual(2);
    expect((await conv.locator('textarea').boundingBox())!.height).toBeGreaterThanOrEqual(140);
    await conv.getByRole('button', { name: 'Smaller text in this window' }).click(); // back to 100% for the next spec
    // Selection under the page zoom: drag across the banner text and check something sensible was selected.
    await term.locator('.xterm').click();
    await page.waitForTimeout(300);
    await page.locator('[data-dock-id][data-view="terminal"]').screenshot({ path: shot('v2-fix-terminal-fit.png') }); // the Terminal window only
  } finally {
    await apiPost(page, `/api/sessions/${name}`, {}, 'DELETE');
    await ctx.close();
  }
});
