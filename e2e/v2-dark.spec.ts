import { test, expect, type Page, type Browser, type Locator } from '@playwright/test';
import fs from 'node:fs';
import { login, shot, apiPost, helpArticleClip, chooseWindowKind, expectOnScreen } from './helpers';

// Dark mode readability: every visible piece of text must stand out from its own background (contrast >= 3:1).
const VP = { width: 5120, height: 1440 };
const NAME = `dark check ${Date.now().toString(36)}`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
// No failure screenshot or trace (playwright.config.ts would save both): they hold whole pages, and the worksheet's empty
// Browser window lists every Apache site on the box, off-limits ones included.
test.use({ screenshot: 'off', trace: 'off' });
let tmuxName = '';
// Committed pictures are crops of one window, card or dialog of the test project, never whole pages: Home's project list, the Activity list and the top bar can name off-limits places.
const TEST_PAGE = 'http://192.168.200.100/test/index.php'; // the test project's own page, served by Apache

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** Text elements whose contrast against their effective background is below `min`. */
async function lowContrast(page: Page, min = 3): Promise<Array<{ text: string; ratio: number; fg: string; bg: string; where: string }>> {
  return page.evaluate((min) => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? m.map(Number) : [0, 0, 0, 0]; };
    const lum = ([r, g, b]: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const blend = (top: number[], under: number[]) => { const a = top[3] ?? 1; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)); };
    const bgOf = (el: Element | null): number[] | null => {
      const stack: number[][] = [];
      for (let e = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') return null; // gradient/image: can't judge
        const c = parse(cs.backgroundColor);
        if ((c[3] ?? 1) > 0) { stack.push(c); if ((c[3] ?? 1) >= 1) break; }
      }
      let out = [255, 255, 255];
      for (let i = stack.length - 1; i >= 0; i--) out = blend(stack[i], out);
      return out;
    };
    const out: Array<{ text: string; ratio: number; fg: string; bg: string; where: string }> = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || seen.has(el) || !n.textContent?.trim()) continue;
      seen.add(el);
      if (el.closest('canvas, .xterm, .monaco-editor, .excalidraw, iframe, [aria-hidden="true"]')) continue; // drawn by their own engines
      if (el.closest('.cw-tab')) continue; // worksheet tabs: the owner's own colours, orange text on bright blue for the tab he is in
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width < 2 || r.height < 2 || cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) continue;
      if (el.closest('[disabled], [aria-disabled="true"]')) continue; // disabled controls are meant to look faint
      // Text is logged only from the test session's windows and the Help page: Home and Activity list other projects,
      // sessions and process command lines, and the Browser window's site list names every site, off-limits ones included.
      const hide = el.closest('[data-testid="browser-sites"]') ? '(a site in the Browser window list)' : el.closest('[data-win-id], [data-testid="help"]') ? '' : '(text outside the session windows and Help)';
      const bg = bgOf(el);
      if (!bg) continue;
      const fgc = parse(cs.color);
      const fg = blend(fgc, bg);
      const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      if (ratio < min) {
        const path: string[] = [];
        for (let e: Element | null = el; e && path.length < 4; e = e.parentElement) path.unshift(e.tagName.toLowerCase() + (e.getAttribute('data-view') ? `[data-view=${e.getAttribute('data-view')}]` : e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : ''));
        out.push({ text: hide || n.textContent.trim().slice(0, 50), ratio: Math.round(ratio * 100) / 100, fg: cs.color, bg: `rgb(${bg.map(Math.round).join(',')})`, where: path.join(' > ') });
      }
    }
    return out;
  }, min);
}

test('setup: a test session', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  await page.context().close();
});

test('dark mode: Home, Activity, Settings, Help and every window kind are readable', async ({ browser }) => {
  const page = await newPage(browser);
  const report: Record<string, Awaited<ReturnType<typeof lowContrast>>> = {};
  const crops: Record<string, Locator> = {
    // The test project's own row in Home's Projects card (the deepest block holding its name and an Interview me button).
    Home: page.locator('div', { has: page.getByText('test', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Interview me' }) }).last(),
    Activity: page.locator('.sys-card', { has: page.getByRole('heading', { name: 'Resources', exact: true }) }), // CPU and RAM only
    Settings: page.locator('section', { has: page.getByRole('heading', { name: 'Appearance and terminal' }) }),
  };
  for (const tab of ['Home', 'Activity', 'Settings']) {
    await page.getByRole('button', { name: tab, exact: true }).first().click();
    await page.waitForTimeout(2500);
    await expect(crops[tab]).toBeVisible({ timeout: 20_000 });
    await crops[tab].screenshot({ path: shot(`v2-dark-${tab.toLowerCase()}.png`) });
    report[tab] = await lowContrast(page);
  }
  // Help: a topic, the Glossary, the Index and a search.
  await page.getByRole('button', { name: 'Help', exact: true }).first().click();
  const help = page.getByTestId('help');
  await expect(help).toBeVisible({ timeout: 20_000 });
  // Each picture is one panel of Help: the search box and its results, or the part of the topic, Glossary or Index on screen.
  const helpViews: Array<[string, () => Promise<unknown>]> = [
    // A topic with no pictures: Start here (the first) shows two whole-page screenshots inline, Home's project list among them.
    ['help-topic', () => help.getByTestId('help-nav').filter({ hasText: /^Keyboard shortcuts$/ }).click()],
    ['help-glossary', () => help.getByRole('button', { name: 'Glossary', exact: true }).click()],
    ['help-index', () => help.getByRole('button', { name: 'Index', exact: true }).click()],
    ['help-search', () => help.getByRole('searchbox', { name: 'Search help' }).fill('window')],
  ];
  for (const [name, show] of helpViews) {
    await show();
    await page.waitForTimeout(1000);
    report[name] = await lowContrast(page); // before the picture, which hides any pictures in the article
    if (name === 'help-search') await help.getByRole('navigation', { name: 'Help contents' }).screenshot({ path: shot(`v2-dark-${name}.png`) });
    else await page.screenshot({ path: shot(`v2-dark-${name}.png`), clip: await helpArticleClip(page) });
  }
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  for (const v of ['Design board', 'Timeline & notes', 'Future ideas', 'Browser']) { // Browser last: it floats in front
    await page.getByRole('button', { name: /Add window/ }).click();
    // Every kind and the window groups: it fits on the screen (2026-11-23); "Browser" alone also names a group.
    await expectOnScreen(page, page.getByTestId('add-window-menu'), 'the Add window menu fits on the screen');
    await page.getByRole('menuitem', { name: v, exact: true }).click();
  }
  await page.waitForTimeout(4000);
  report.Worksheet = await lowContrast(page); // the empty Browser window's site list included, its text left out
  // The picture: the Browser window (floating in front of the other three added windows) on the test page, so its site
  // list is gone.
  const browserWin = page.locator('[data-float][data-view="browser"]');
  const browserView = browserWin.getByTestId('browser-view');
  const address = browserView.getByRole('textbox', { name: 'Address' });
  await address.click(); await address.fill(TEST_PAGE); await address.press('Enter');
  await expect(address).toHaveValue(/^http:\/\/192\.168\.200\.100\/test\/index\.php/, { timeout: 30_000 });
  await expect(browserView.getByTestId('browser-empty')).toHaveCount(0);
  await page.waitForTimeout(2000); // the page's first frame
  const floats = page.locator('[data-float]');
  await expect(floats).toHaveCount(4);
  await browserWin.screenshot({ path: shot('v2-dark-worksheet.png') });
  await expect(page.locator('[data-view="status"]')).toContainText('Ask me first'); // not Claude Code's raw "default"/"manual"
  console.log(JSON.stringify(report, null, 1));
  const total = Object.values(report).reduce((n, l) => n + l.length, 0);
  expect(total, 'low-contrast text found (see the report above)').toBe(0);
  await page.context().close();
});

test('Design board: New board starts Blank, the choice is visible, and Blank really is empty', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  // Turn the docked Files window into a Design board.
  await chooseWindowKind(page, 'files', 'Design board');
  const board = page.locator('[data-dock-id][data-view="design"]').first();
  await board.getByRole('button', { name: '+ New board' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'New board' });
  await expect(dlg.locator('[data-template="blank"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(dlg.getByTestId('board-dialog-ok')).toContainText('Blank board');
  await dlg.locator('[data-template="wireframe"]').click();
  await expect(dlg.getByTestId('board-dialog-ok')).toContainText('Web app wireframe');
  await dlg.locator('[data-template="blank"]').click();
  const name = `blank check ${Date.now().toString(36)}`;
  await dlg.locator('#bd-name').fill(name);
  await dlg.screenshot({ path: shot('v2-board-new-dialog.png') });
  await dlg.getByTestId('board-dialog-ok').click();
  await page.waitForTimeout(12_000); // past the autosave: an unedited new board must still be empty
  const file = `/srv/www/test/docs/design/${name}.excalidraw`;
  const elements = JSON.parse(fs.readFileSync(file, 'utf8')).elements as unknown[];
  expect(elements).toHaveLength(0);
  fs.rmSync(file, { force: true });
  await page.context().close();
});

test('cleanup', async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  await page.context().close();
});

// Serial mode skips the cleanup test after a failure: always end the test session here too (ending it twice is harmless).
test.afterAll(async ({ browser }) => {
  if (!tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});
