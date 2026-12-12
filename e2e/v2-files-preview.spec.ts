import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import { test, expect, type Page, type Browser } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, CLEAN_COPY } from './helpers';

// The 1.x files-preview.spec, ported to the 2.0 worksheet: the Files, Changes and Preview windows of a test session.
// Its pictures are crops of one window each, never the whole page (the top bar can name off-limits places).
const VP = { width: 5120, height: 1440 };
const NAME = `files check ${Date.now().toString(36)}`; // unique per run: ended rows from earlier runs share the old name
const PROJ = TEST_PROJECT;
const FILE = path.join(PROJ, 'index.php');
const GIT_DIR = path.join(PROJ, '.git');
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });
// No failure screenshot or trace (playwright.config.ts would save both): they hold whole pages, top bar included.
test.use({ screenshot: 'off', trace: 'off' });

let tmuxName = '';
let ended = false;
let original: string | null = null;
let createdGit = false;
const git = (...a: string[]) => execFileSync('git', ['-C', PROJ, '-c', 'user.name=E2E', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { encoding: 'utf8' });

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** Home → (Refresh until the row shows) → Open → 4×2 default layout (Changes, Preview and Files are in it). */
async function openSheet(page: Page) {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => {
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    return row.getByRole('button', { name: 'Open', exact: true }).count();
  }, { timeout: 60_000, intervals: [1000, 2000] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(page.locator('[data-dock-id]')).toHaveCount(8);
}

test('setup: a test session, and a git baseline for index.php', async ({ browser }) => {
  original = fs.readFileSync(FILE, 'utf8');
  // The diff needs a repository. ~/projects/test has none, so (as the 1.x spec did) a throwaway one is made here and
  // removed again in afterAll; an existing repository is left alone.
  if (!fs.existsSync(GIT_DIR)) {
    createdGit = true;
    git('init', '-q', '-b', 'main');
    git('add', 'index.php');
    git('commit', '-q', '-m', 'e2e baseline');
  }
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: PROJ, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  await page.context().close();
});

test('Files window: view a file; change it on disk; the Changes window shows the diff', async ({ browser }) => {
  const page = await newPage(browser);
  await openSheet(page);
  const files = page.locator('[data-dock-id][data-view="files"]');
  const changes = page.locator('[data-dock-id][data-view="changes"]');
  // View: the Files window follows the session's project; pick the file in the tree.
  await expect(files.getByTestId('project-select')).toHaveValue(PROJ);
  await files.getByTestId('file-index.php').click();
  await expect(files.getByTestId('editor').locator('.view-lines')).toContainText('It works');
  await files.screenshot({ path: shot('v2-files.png') });
  // Change it on disk (as Claude would), then Refresh: the Files window shows the new text.
  fs.writeFileSync(FILE, original + '\n<?php // changed by e2e ?>\n');
  await files.getByRole('button', { name: /Refresh/ }).click();
  await expect(files.getByTestId('editor').locator('.view-lines')).toContainText('changed by e2e');
  // Diff: the Changes window lists it as modified, and a click shows the side-by-side diff.
  await changes.getByRole('button', { name: /Refresh/ }).click();
  const row = changes.getByTestId('change-index.php');
  await expect(row).toBeVisible();
  await expect(row.locator('.st')).toHaveText('M');
  await row.click();
  const diff = changes.getByTestId('diff-editor');
  await expect(diff.locator('.view-lines').first()).toContainText('It works'); // original side
  await expect(diff.locator('.view-lines').last()).toContainText('changed by e2e'); // modified side
  await expect(diff.locator('.view-lines').first()).not.toContainText('changed by e2e');
  await changes.screenshot({ path: shot('v2-files-diff.png') });
  fs.writeFileSync(FILE, original!);
  await page.context().close();
});

test('Preview window: a local port + path loads through the preview proxy', async ({ browser }) => {
  // A clean server's preview door is its own Cloudflare address (access.json), which a test copy has no way to open.
  test.skip(CLEAN_COPY, 'The clean edition previews through its Cloudflare preview address.');
  // A throwaway web server inside this test process (127.0.0.1 only), so nothing has to be started or killed.
  const marker = `preview-ok-${Date.now().toString(36)}`;
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>e2e preview</title><h1>${marker}</h1><p id="url">${req.url}</p>`);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  try {
    const page = await newPage(browser);
    await openSheet(page);
    const preview = page.locator('[data-dock-id][data-view="preview"]');
    await preview.getByTestId('preview-port').fill(String(port));
    await preview.getByTestId('preview-path').fill('/e2e/page?x=1');
    await preview.getByTestId('preview-go').click();
    const iframe = preview.getByTestId('preview-frame');
    const host = new URL(page.url()).hostname;
    await expect(iframe).toHaveAttribute('src', `https://${host}:7444/__cw/port/${port}?to=${encodeURIComponent('/e2e/page?x=1')}`);
    const frame = preview.frameLocator('[data-testid="preview-frame"]');
    await expect(frame.locator('h1')).toHaveText(marker, { timeout: 20_000 });
    await expect(frame.locator('#url')).toHaveText('/e2e/page?x=1'); // the app got the path and query
    await preview.screenshot({ path: shot('v2-preview.png') });
    await page.context().close();
  } finally {
    srv.close();
  }
});

async function cleanup(browser: Browser) {
  if (original !== null && fs.readFileSync(FILE, 'utf8') !== original) fs.writeFileSync(FILE, original);
  if (createdGit) { fs.rmSync(GIT_DIR, { recursive: true, force: true }); createdGit = false; }
  if (!tmuxName || ended) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  ended = true;
  await page.context().close();
}

test('cleanup: end the test session, restore index.php, remove the throwaway repository', async ({ browser }) => { await cleanup(browser); });
// Serial mode skips the remaining tests (this cleanup too) after a failure; afterAll still cleans up.
test.afterAll(async ({ browser }) => { await cleanup(browser); });
