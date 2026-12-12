import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { resetLayout, openWorksheet, addWindow, sizeFloat, marked, regionOf, clearRegions, endSession, apiPost, TEST_PROJECT, login } from './marks-kit-b';
import { bridge as bridgeWith } from './console-kit';

// Marked-up pictures of the Artifacts window for its Help walkthrough (web/src/help/topics/artifacts.md).
// NEVER against the live CodeWorks: only against a test copy (own data folder, port and tmux socket), named to this spec
// with CW_COPY=artifacts and run with CW_URL=http://localhost:<the copy's port>. The copy's session is a stand-in (its
// `claude` on PATH is a script that never starts Claude), so nothing reports to the live CodeWorks. The artifacts are made
// up here and posted to the copy's own /api/mod/artifacts/publish as the codeworks-bridge mod would (the stand-in session's own key,
// the stand-in session's id): they land in the test project's .codeworks/artifacts, which the spec removes again (only the
// ones it made). Every picture is a crop of the Artifacts window; each badge is the number of the walkthrough step it shows.
//
//   CW_COPY=artifacts CW_URL=http://localhost:7741 CODEWORKS_DATA_DIR=~/cw-artifacts-copy/data \
//   CODEWORKS_TMUX_SOCKET=cwartifactscopy npx playwright test -c e2e/playwright.config.ts marks-artifacts
test.skip(process.env.CW_COPY !== 'artifacts' || !/^http:\/\/localhost:\d+/.test(process.env.CW_URL ?? ''),
  'Artifacts pictures are taken only against a test copy (CW_COPY=artifacts, CW_URL=http://localhost:<port>).');
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

const NAME = 'Report helper';
const VP = { width: 2560, height: 1300 };
const ID_SALES = 'Qd4rT7mWk2Lp9XaZ', ID_LIST = 'Rn8vB3cHy6Js1EuF', ID_BOOK = 'Hx5wG2tNq9Ke7MdC';
const URL_OF = (id: string) => `https://claude.ai/artifact/${id}`;
/** Take the spec's own made-up artifacts (only those three) out of the test project again, and the folder when nothing else is in it. */
const sweep = () => {
  const dir = path.join(TEST_PROJECT, '.codeworks', 'artifacts');
  for (const id of [ID_SALES, ID_LIST, ID_BOOK]) fs.rmSync(path.join(dir, id), { recursive: true, force: true });
  try { if (fs.readdirSync(dir).every((f) => f === 'backfill.json')) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* none */ }
};
test.beforeAll(sweep);
let tmux = '';
let sessionId = '';
/** The bridge's calls for this spec's session: its own key goes (console-kit's bridge). */
const bridge = (route: string, body: Record<string, unknown>) => bridgeWith(route, body, tmux);

const bars = (rows: Array<[string, number]>, colour: string) => {
  const max = Math.max(...rows.map((r) => r[1]));
  return rows.map(([q, v], i) => {
    const h = Math.round((v / max) * 170);
    const x = 40 + i * 90;
    return `<rect x="${x}" y="${200 - h}" width="60" height="${h}" rx="4" fill="${colour}"/><text x="${x + 30}" y="${194 - h}" text-anchor="middle" font-size="13" fill="#1f2937">${v}</text><text x="${x + 30}" y="220" text-anchor="middle" font-size="13" fill="#6b7280">${q}</text>`;
  }).join('');
};
const salesPage = (rows: Array<[string, number]>, colour: string, note: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>Quarterly sales</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:22px 26px;background:#fff;color:#1f2937}h1{font-size:22px;margin:0 0 4px}p{margin:0 0 14px;color:#6b7280}.card{border:1px solid #e5e7eb;border-radius:10px;padding:14px 16px;max-width:460px}.tag{display:inline-block;background:#ecfdf5;color:#047857;border-radius:999px;padding:1px 10px;font-size:12px}</style></head>
<body><h1>Quarterly sales</h1><p>Units sold per quarter, in thousands. <span class="tag">${note}</span></p>
<div class="card"><svg viewBox="0 0 400 235" width="100%" role="img" aria-label="Units sold per quarter"><line x1="30" y1="200" x2="390" y2="200" stroke="#d1d5db"/>${bars(rows, colour)}</svg></div></body></html>`;
const checklistPage = `<!doctype html>
<html><head><meta charset="utf-8"><title>Release checklist</title>
<style>body{font:15px/1.6 system-ui,sans-serif;margin:0;padding:22px 26px;background:#fff;color:#1f2937}h1{font-size:22px;display:flex;align-items:center;gap:10px;margin:0 0 12px}h1 img{width:34px;height:34px}ul{list-style:none;padding:0;margin:0}li{padding:6px 0;border-bottom:1px solid #f3f4f6}li:before{content:"\\2713";color:#059669;margin-right:10px}</style></head>
<body><h1><img src="logo.svg" alt="">Release checklist</h1><ul><li>Update the version number</li><li>Run the test suite</li><li>Write the release notes</li><li>Tag the release</li><li>Tell the team</li></ul></body></html>`;
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><rect width="34" height="34" rx="8" fill="#0f766e"/><path d="M9 18l5 5 11-12" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const publish = async (b: Record<string, unknown>) => {
  const r = await bridge('/api/mod/artifacts/publish', { sessionId, ...b });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
};

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test.afterAll(async ({ browser }) => {
  sweep();
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('the Artifacts pictures', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmux = String(r.json.tmux);
  sessionId = String(r.json.sessionId);

  // Made-up publishes, oldest first so the list reads newest first: a link-only one, a checklist with a picture, and sales with two versions.
  await publish({ url: URL_OF(ID_BOOK), toolUseId: 'toolu_pic_book', title: 'Team handbook', linkOnly: true });
  await publish({ url: URL_OF(ID_LIST), toolUseId: 'toolu_pic_list', title: 'Release checklist', version: 1, page: { name: 'checklist.html', text: checklistPage }, files: [{ path: 'logo.svg', base64: Buffer.from(LOGO).toString('base64'), contentType: 'image/svg+xml' }] });
  await publish({ url: URL_OF(ID_SALES), toolUseId: 'toolu_pic_sales1', title: 'Quarterly sales', version: 1, label: 'First draft', page: { name: 'sales.html', text: salesPage([['Q1', 48], ['Q2', 55], ['Q3', 51], ['Q4', 62]], '#94a3b8', 'First draft') } });
  await page.waitForTimeout(1500);
  await publish({ url: URL_OF(ID_SALES), toolUseId: 'toolu_pic_sales2', title: 'Quarterly sales', version: 2, label: 'Q3 numbers in', page: { name: 'sales.html', text: salesPage([['Q1', 48], ['Q2', 55], ['Q3', 64], ['Q4', 71]], '#0f766e', 'Q3 numbers in') } });

  await openWorksheet(page, NAME);
  const win = await addWindow(page, 'Artifacts', 'artifacts');
  await sizeFloat(page, win, 1180, 640, { left: 60, top: 60 });
  const rows = win.getByTestId('artifacts-row');
  await expect(rows).toHaveCount(3, { timeout: 30_000 });
  await expect(win.getByTestId('artifacts-new')).toHaveCount(3);
  const row = (t: string) => rows.filter({ hasText: t });
  const frame = () => win.locator('iframe').first();
  const pageText = (t: RegExp) => frame().contentFrame().getByText(t).first();
  await page.mouse.move(2400, 1200);

  // Walkthrough 2-6: the list (newest first, versions, the "new" mark, "link only"), search and sort, the saved page, the buttons.
  await row('Quarterly sales').click();
  await expect(win.getByTestId('artifacts-title')).toHaveText('Quarterly sales');
  await expect(pageText(/Q3 numbers in/)).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('artifacts-new')).toHaveCount(2); // opening one clears its mark
  await page.mouse.move(2400, 1200);
  await page.waitForTimeout(600);
  const head = win.getByTestId('artifacts-head');
  const tools = await regionOf(page, [win.getByTestId('artifacts-search'), win.getByTestId('artifacts-sort')], 5);
  const buttons = await regionOf(page, [win.getByTestId('artifacts-open'), win.getByRole('button', { name: 'Copy link' })], 4);
  await marked(page, win, 'v2-artifacts-step-window.png', [
    { target: win.getByTestId('artifacts-list'), n: 2, shape: 'box', at: 'bottom-right', inside: true },
    { target: row('Release checklist').getByTestId('artifacts-new'), label: 'new', shape: 'ring', at: 'top-right', dx: 6 },
    { target: tools, n: 3, shape: 'box', at: 'top-right', inside: true },
    { target: win.getByTestId('artifacts-stage'), n: 4, shape: 'box', at: 'top-right', inside: true },
    { target: win.getByTestId('artifacts-earlier-toggle'), n: 5, shape: 'box', at: 'top-right' },
    { target: buttons, n: 6, shape: 'box', at: 'bottom-left' },
    { target: win.getByTestId('artifacts-copy-note'), label: 'saved-copy note', shape: 'box', at: 'bottom-right', inside: true },
  ], [win], 4, 4);
  await clearRegions(page);

  // Walkthrough 5: Earlier versions open, version 1 picked and shown.
  await win.getByTestId('artifacts-earlier-toggle').click();
  await expect(win.getByTestId('artifacts-version')).toHaveCount(2);
  await win.getByTestId('artifacts-version').filter({ hasText: 'Version 1' }).click();
  await expect(win.getByTestId('artifacts-meta')).toContainText('Version 1 of 2');
  await expect(pageText(/First draft/)).toBeVisible({ timeout: 20_000 });
  await page.mouse.move(2400, 1200);
  await page.waitForTimeout(600);
  await marked(page, win, 'v2-artifacts-step-earlier.png', [
    { target: win.getByTestId('artifacts-earlier-toggle'), n: 5, shape: 'box', at: 'top-right' },
    { target: win.getByTestId('artifacts-versions'), n: 5, label: 'click one to see it', shape: 'box', at: 'top-right', inside: true },
    { target: win.getByTestId('artifacts-meta'), n: 4, shape: 'box', at: 'top-right' },
  ], [win], 4, 4);

  // A link-only one: no saved page, the message and Open on claude.ai.
  await win.getByTestId('artifacts-earlier-toggle').click();
  await expect(win.getByTestId('artifacts-versions')).toHaveCount(0);
  await row('Team handbook').click();
  await expect(win.getByTestId('artifacts-linkonly')).toBeVisible();
  await page.mouse.move(2400, 1200);
  await page.waitForTimeout(600);
  await marked(page, win, 'v2-artifacts-step-linkonly.png', [
    { target: row('Team handbook').getByTestId('artifacts-row-note'), n: 2, label: 'link only', shape: 'box', at: 'bottom-right' },
    { target: win.getByTestId('artifacts-linkonly').locator('p, span').first(), n: 2, shape: 'box', at: 'top-left' },
    { target: win.getByTestId('artifacts-open-link'), n: 6, shape: 'box', at: 'bottom-right' },
  ], [win], 2, 4);

  // Not a picture: a page with a file of its own (the logo) shows it, so the frame did put the file into the page.
  await row('Release checklist').click();
  const logo = frame().contentFrame().locator('img');
  await expect(logo).toBeVisible({ timeout: 20_000 });
  expect(await logo.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await page.context().close();
});
