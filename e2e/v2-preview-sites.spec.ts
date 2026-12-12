import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { test, expect, type Page, type Browser } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT } from './helpers';

// The design notes, after the deploy: the Preview window lists a page served from the test project by a
// throwaway server, named by its project, and shows it; the empty Browser window lists it in the test project's group of
// its site list (filtered to that one address first), and its Project pages menu shows the test project's own part with
// that server. The throwaway server is a web server CodeWorks recognises from its command line (Python's http.server)
// running in the test project, so it is listed from what `ss` and /proc say; CodeWorks sends it nothing until the test
// opens it in Preview.
// Only the test project's entries are looked at: the other projects' sites in those lists are never read, opened or
// screenshotted here (some of them may be off limits).
// For the same reason this spec saves no screenshot or trace when it fails (playwright.config.ts would save both): a
// full-page screenshot, or a trace's page snapshots and its copies of /api/local/sites and /api/preview/ports, would hold
// every project's sites and ports, and whoever looks into the failure would open them.
test.use({ screenshot: 'off', trace: 'off' });
const VP = { width: 5120, height: 1440 };
const NAME = `sites check ${Date.now().toString(36)}`; // unique per run: ended rows from earlier runs share the old name
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let ended = false;
let server: ChildProcess | null = null;
let port = 0;

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** Home → (Refresh until the row shows) → Open → 4×2 default layout (Preview is in it). */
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

/** A port nothing listens on right now, from 1024 up (the system's pick). */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); });
  });
}

/**
 * A throwaway web server started from the test project's folder (the folder a program runs in names its project):
 * `timeout 600 python3 -m http.server <port> --bind 127.0.0.1`, a web server CodeWorks knows, on 127.0.0.1 only and a
 * free port; it serves the test project's folder listing. Stopped by stopServer() (timeout passes the signal on to it;
 * only this process is ever stopped), and by timeout itself after 10 minutes should the test runner die first.
 */
async function startServer(): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    const p = await freePort();
    const child = spawn('timeout', ['600', 'python3', '-m', 'http.server', String(p), '--bind', '127.0.0.1'], {
      cwd: TEST_PROJECT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });
    server = child;
    try {
      return await new Promise<number>((resolve, reject) => {
        let out = '';
        const t = setTimeout(() => reject(new Error('the throwaway server did not start within 15 s')), 15_000);
        const read = (d: Buffer) => {
          out += String(d);
          if (/Serving HTTP on \S+ port \d+/.test(out)) { clearTimeout(t); resolve(p); }
        };
        child.stdout!.on('data', read);
        child.stderr!.on('data', read);
        child.once('exit', (c) => { clearTimeout(t); reject(new Error(`the throwaway server stopped (exit ${c}): ${out.trim().slice(-300)}`)); });
      });
    } catch (e) {
      stopServer();
      if (attempt >= 3) throw e; // the port was taken between the pick and the start, three times over
    }
  }
}
function stopServer() {
  if (server && server.exitCode === null && server.signalCode === null) server.kill();
  server = null;
}

test('setup: a test session, and a throwaway web server in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  await page.context().close();
  port = await startServer();
  expect(port).toBeGreaterThan(1023);
});

test('Preview: Detected ports lists the page by its project ("port · test · Python http.server"), and picking it shows the page', async ({ browser }) => {
  const page = await newPage(browser);
  await openSheet(page);
  const preview = page.locator('[data-dock-id][data-view="preview"]');
  await expect(preview.getByTestId('preview-empty')).toContainText('The Apache sites on port 80 open in the Browser window');
  const select = preview.getByTestId('preview-detected');
  // The window rescans every 10 s, and on focus; the server lists the port as soon as `ss` shows it (nothing is sent to
  // it to find out what it is).
  const mine = select.locator('option', { hasText: new RegExp(`^${port} · test · Python http\\.server$`) });
  await expect.poll(async () => { await select.focus(); return mine.count(); }, { timeout: 45_000, intervals: [1000, 2000, 5000] }).toBe(1);
  const from = TEST_PROJECT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await expect(mine).toHaveAttribute('title', new RegExp(`^Python http\\.server run from ${from}; recognised from its command line, nothing is sent to it until you open it · `));
  await select.selectOption(String(port));
  const frame = preview.frameLocator('[data-testid="preview-frame"]');
  await expect(frame.locator('h1')).toHaveText('Directory listing for /', { timeout: 20_000 }); // http.server's page of the test project's folder
  await preview.screenshot({ path: shot('v2-preview-sites.png') });
  // A refused port says why, and offers the Browser window for port 80 sites.
  await preview.getByTestId('preview-port').fill('3306');
  await preview.getByTestId('preview-go').click();
  await expect(preview.getByTestId('preview-refused')).toContainText('MariaDB');
  await expect(preview.getByTestId('preview-refused-browser')).toBeVisible();
  await page.context().close();
});

test("Browser window: empty, it lists the throwaway server in the test project's group; Project pages shows the project's own part", async ({ browser }) => {
  const page = await newPage(browser);
  await openSheet(page);
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
  const view = page.getByTestId('browser-view');
  await expect(view).toBeVisible();
  // The empty window's site list, grouped by project: filtered to the throwaway server's address first, so only rows
  // with that address are drawn, then only the test project's group is read.
  const empty = view.getByTestId('browser-empty');
  await expect(empty).toBeVisible({ timeout: 30_000 });
  await empty.getByTestId('browser-sites-filter').fill(`localhost:${port}/`);
  const group = empty.locator('[data-testid="site-group"][data-project="test"]');
  await expect(group).toContainText(`http://localhost:${port}/`, { timeout: 30_000 });
  await expect(group).toContainText(`Python http.server · port ${port}`);
  await expect(group).toContainText('test (this project)');
  await group.screenshot({ path: shot('v2-browser-sites-by-project.png') });
  await view.getByRole('button', { name: /Project pages/ }).click();
  // Only the test project's own part is looked at (never the groups of the other projects below it).
  const own = page.getByTestId('pages-own');
  await expect(own).toHaveAttribute('data-project', TEST_PROJECT, { timeout: 30_000 });
  await expect(own).toContainText(`Project folder: ${TEST_PROJECT}`);
  await expect(own).toContainText('Dev servers running from this project');
  await expect(own).toContainText(`http://localhost:${port}/`);
  await expect(own).toContainText('Pages in this project');
  // The grouped list of everything else is there, after it (not read).
  await expect(page.getByTestId('site-groups')).toBeAttached({ timeout: 30_000 });
  await own.screenshot({ path: shot('v2-browser-own-project.png') });
  await page.keyboard.press('Escape');
  await page.context().close();
});

async function cleanup(browser: Browser) {
  stopServer();
  if (!tmuxName || ended) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  // The Browser window added here floats in the test project's remembered layout: forget it for the next spec.
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
  ended = true;
  await page.context().close();
}

test('cleanup: stop the throwaway server, end the test session', async ({ browser }) => { await cleanup(browser); });
// Serial mode skips the remaining tests (this cleanup too) after a failure; afterAll still cleans up.
test.afterAll(async ({ browser }) => { await cleanup(browser); });
