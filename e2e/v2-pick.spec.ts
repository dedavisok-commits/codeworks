import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { login, shot, apiPost } from './helpers';

// Pick (feature #2), against the real service and a real haiku session: the Preview window's Pick opens the page in a
// Browser window with Pick on; two clicks pick two elements (the page never gets the clicks); each gets a note; Send
// puts one message in the message box with a screenshot of each, its selector and where it is made in the project.
// Sent, Claude changes the page, and when Claude's turn ends the page reloads by itself and the Before / after view
// compares it with the whole-window picture taken when the picks went.
const VP = { width: 5120, height: 1440 };
const PROJECT = '/srv/www/test';
const DIR = path.join(PROJECT, 'pick-e2e');
const PORT = 5199;
const RUN = Date.now().toString(36);
const NAME = `pick check ${RUN}`;
const HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Parts ${RUN}</title>
<style>body{margin:0;font:16px sans-serif;background:#fff}#save{position:absolute;left:40px;top:60px;width:200px;height:50px;background:#dc2626;color:#fff;border:0}
h1{position:absolute;left:40px;top:160px;margin:0;font-size:24px;width:400px;height:40px}</style></head>
<body>
<button id="save" class="btn primary" onclick="location.hash='clicked'">Save order ${RUN}</button>
<h1 class="page-title">Parts on hand ${RUN}</h1>
</body></html>
`;
test.setTimeout(600_000);
test.describe.configure({ mode: 'serial' });

let server: http.Server;
let tmuxName = '';
let sessionId = '';
const shots: string[] = [];
const START = Date.now();

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: PROJECT, layout: null }, 'PUT');

test.beforeAll(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'index.html'), HTML);
  server = http.createServer((req, res) => {
    const f = path.join(DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(f));
  });
  await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', () => r()));
});

test('Pick from Preview: two elements with notes go to Claude, and the page reloads after the change', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: PROJECT, model: 'haiku', permissionMode: 'acceptEdits', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-dock-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });

  // Preview › port 5199 › Pick: the page opens in a Browser window, Pick on.
  await page.getByTestId('preview-port').fill(String(PORT));
  await page.getByTestId('preview-go').click();
  await page.getByTestId('preview-pick').click();
  const bw = page.getByTestId('browser-view');
  await expect(bw).toBeVisible({ timeout: 20_000 });
  await expect(bw.getByTestId('pick-toggle')).toHaveText('Picking…', { timeout: 30_000 });
  await expect(bw.getByLabel('Address')).toHaveValue(`http://localhost:${PORT}/`, { timeout: 30_000 });
  const canvas = bw.locator('canvas');
  // The page inside is laid out in the canvas's unzoomed CSS px; CodeWorks's page zoom scales what is on screen.
  await page.waitForTimeout(1500);
  const k = await canvas.evaluate((c: HTMLCanvasElement) => c.getBoundingClientRect().width / c.clientWidth);
  const at = (x: number, y: number) => ({ position: { x: x * k, y: y * k } });
  await canvas.click(at(140, 85));
  const note = bw.getByTestId('pick-note');
  await expect(note).toBeVisible({ timeout: 15_000 });
  await expect(note).toContainText(`<button> "Save order ${RUN}"`);
  await note.getByRole('textbox').fill('make this button green');
  await note.getByRole('button', { name: 'Done' }).click();
  await canvas.click(at(140, 180));
  await expect(note).toBeVisible({ timeout: 15_000 });
  await expect(note).toContainText(`<h1> "Parts on hand ${RUN}"`);
  await note.getByRole('textbox').fill('make this heading say "Parts in stock"');
  await note.getByRole('button', { name: 'Done' }).click();
  await expect(bw.getByTestId('pick-badge-1')).toBeVisible();
  await expect(bw.getByTestId('pick-badge-2')).toBeVisible();
  await expect(bw.getByTestId('pick-bar')).toContainText('2 picked');
  await bw.screenshot({ path: shot('v2-pick-browser.png') });

  // Send: one message in the message box, not sent.
  await bw.getByTestId('pick-send').click();
  const textbox = conv.locator('textarea');
  await expect(textbox).toHaveValue(/I picked 2 elements on http:\/\/localhost:5199\//, { timeout: 30_000 });
  const text = await textbox.inputValue();
  expect(text).toContain('1. make this button green');
  expect(text).toContain(`Element: <button id="save" class="btn primary"> "Save order ${RUN}"`);
  expect(text).toContain('Selector: #save');
  expect(text).toMatch(/Made in: pick-e2e\/index\.html:6 \(its id "save" is here\)/);
  expect(text).toContain('2. make this heading say "Parts in stock"');
  expect(text).toMatch(/Made in: pick-e2e\/index\.html:7 \(its text "Parts on hand [a-z0-9]+" is here\)/);
  for (const m of text.matchAll(/Screenshot: (\S+\.png)/g)) shots.push(m[1]);
  expect(shots).toHaveLength(2);
  // The whole window as it is now, the before picture for the Before / after view.
  const whole = /The whole window before the change: (\S+\.png)/.exec(text)?.[1] ?? '';
  expect(whole.startsWith(`${PROJECT}/.codeworks/uploads/before-`)).toBe(true);
  for (const f of shots) { expect(f.startsWith(`${PROJECT}/.codeworks/uploads/pick-`)).toBe(true); expect(fs.statSync(f).size).toBeGreaterThan(200); }
  await expect(bw.getByTestId('pick-bar')).toHaveCount(0);
  await expect(bw.getByTestId('pick-toggle')).toHaveText('Pick');
  // The page itself never got the clicks (its click handler would have added #clicked to the address).
  expect(await bw.getByLabel('Address').inputValue()).toBe(`http://localhost:${PORT}/`);

  // Send it: Claude edits the page; when its turn ends the Browser window reloads by itself.
  await conv.getByRole('button', { name: 'Send' }).click();
  // In Accept edits mode the live model sometimes asks before a command (a look at the file, a check after the edit):
  // this is the test's own session in the throwaway project, so its permission prompts get "Yes" while waiting.
  const yes = conv.getByTestId('approval').locator('[data-testid="approval-choice"][data-label="Yes"]');
  await expect.poll(async () => {
    if (await yes.isVisible()) await yes.click().catch(() => {});
    return fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
  }, { timeout: 240_000, intervals: [1000] }).toMatch(/Parts in stock/);
  // Sending the picks also took a picture of the whole window (Before and after view, 2026-10-16), so when the turn ends
  // the server reloads the page, photographs it again, and the Before / after view opens over it with the changes
  // outlined. (Without a before picture the page only reloads, with "the page was reloaded so you can see the change".)
  // In Accept edits mode Claude may stop to ask before running a check command (the live model sometimes does): this is
  // the test's own session in the throwaway project, so its permission prompts get "Yes" here while waiting.
  const compareView = bw.getByTestId('before-after');
  const afterFailed = bw.getByText(/The after picture couldn't be taken/);
  await expect.poll(async () => {
    if (await compareView.isVisible()) return 'compared';
    if (await afterFailed.isVisible()) return `failed: ${await afterFailed.innerText()}`;
    if (await yes.isVisible()) await yes.click().catch(() => {});
    return 'waiting';
  }, { timeout: 240_000, intervals: [1000] }).toBe('compared');
  await expect(bw.getByText('Claude finished: the page was reloaded and photographed again, so you can compare it with how it looked before.')).toBeVisible();
  // The after picture is of the reloaded page, so it shows Claude's change: the two pictures differ.
  await expect(compareView.getByTestId('ba-status')).toHaveText(/^\d+ changed parts?/, { timeout: 30_000 });
  // Looks right: the view closes and the reloaded page itself shows, still at the same address.
  await compareView.getByTestId('ba-ok').click();
  await expect(compareView).toHaveCount(0);
  await expect(bw.getByTestId('compare-bar')).toHaveCount(0);
  expect(await bw.getByLabel('Address').inputValue()).toBe(`http://localhost:${PORT}/`);
  await page.waitForTimeout(1500);
  await bw.screenshot({ path: shot('v2-pick-after.png') });
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await resetLayout(page).catch(() => undefined);
  await page.context().close();
  await new Promise((r) => server?.close(r));
  fs.rmSync(DIR, { recursive: true, force: true });
  for (const f of shots) fs.rmSync(f, { force: true });
  // This test's before and after pictures (the Before / after view saves them in the session's uploads).
  const up = path.join(PROJECT, '.codeworks', 'uploads');
  for (const f of fs.existsSync(up) ? fs.readdirSync(up) : []) {
    const full = path.join(up, f);
    if (/^(before|after)-[\w-]+\.png$/.test(f) && fs.statSync(full).mtimeMs >= START) fs.rmSync(full, { force: true });
  }
  void sessionId;
});
