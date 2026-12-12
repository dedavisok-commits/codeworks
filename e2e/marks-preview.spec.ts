import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { RUN, TEST_PROJECT, newPage, startSession, endSession, openWorksheet, win, head, marked, type TestSession } from './marks-kit';
import { TMUX_SOCKET } from './helpers';

// Marked-up pictures of the Preview window for its Help walkthrough (web/src/help/topics/preview.md). Against the live service, in a haiku session
// of its own in the test project. The app it shows is Python's http.server on a free port of this box, run for the test from
// a demo folder in the test project (marks-preview/), which CodeWorks lists in Detected ports as a web server it recognises
// (from its command line, nothing is sent to it until the page is opened). Every picture is a crop of the Preview window;
// each badge is the number of the walkthrough step it shows.
const NAME = `marks preview ${RUN}`;
const DEMO = 'marks-preview';
const DEMO_DIR = path.join(TEST_PROJECT, DEMO);
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;
let server: ChildProcess | null = null;
let port = 0;

const freePort = () => new Promise<number>((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => resolve(p)); });
  srv.on('error', reject);
});

test.afterAll(async ({ browser }) => {
  server?.kill('SIGTERM');
  await endSession(browser, s);
  fs.rmSync(DEMO_DIR, { recursive: true, force: true });
});

test('setup: a small web app on a free port, and a haiku session', async ({ browser }) => {
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  fs.writeFileSync(path.join(DEMO_DIR, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Login demo</title>'
    + '<body style="font:18px system-ui;margin:28px;background:#f4f6fb;color:#1a2233"><h1>Sign in</h1><p>A page Claude is building.</p>'
    + '<label>Name <input></label> <button style="font-size:18px;padding:4px 14px">Sign in</button></body>');
  fs.mkdirSync(path.join(DEMO_DIR, 'admin'), { recursive: true });
  fs.writeFileSync(path.join(DEMO_DIR, 'admin', 'index.html'), '<!doctype html><meta charset="utf-8"><title>Admin</title><body style="font:18px system-ui;margin:28px;background:#f4f6fb;color:#1a2233"><h1>Admin</h1><p>The page at /admin.</p></body>');
  port = await freePort();
  server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: DEMO_DIR, stdio: 'ignore' });
  await expect.poll(async () => { try { return (await fetch(`http://127.0.0.1:${port}/`)).status; } catch { return 0; } }, { timeout: 15_000 }).toBe(200);
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
});

test('the window: the toolbar, a port opened, the page, Reload, Pick, Snap before, a path', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const pv = win(page, 'preview');
  const portBox = pv.getByLabel('Port', { exact: true });
  const detected = pv.getByTestId('preview-detected');
  const pathBox = pv.getByTestId('preview-path');
  const go = pv.getByTestId('preview-go');

  // Walkthrough 2, 3 and 4: Detected ports, the port box with a number typed, the path box, Go. (The list of ports is a
  // browser dropdown, which a picture can't hold open: it is marked closed.)
  await portBox.fill(String(port));
  await marked(page, pv, 'v2-preview-step-toolbar.png', [
    { target: portBox, n: 3, shape: 'box', at: 'bottom-left' },
    { target: detected, n: 2, shape: 'box', at: 'top-left' },
    { target: pathBox, n: 4, shape: 'box', at: 'bottom-left' },
    { target: go, n: 3, shape: 'box', at: 'bottom-right' },
  ], [head(pv)], 20, 3);

  // Walkthrough 2: the port picked in Detected ports loads at once (what it lists is read from what is listening).
  await expect.poll(async () => { await detected.focus(); return (await detected.locator('option').allTextContents()).join('|'); }, { timeout: 30_000, intervals: [1500] }).toContain(`${port} ·`);
  await detected.selectOption(String(port));
  const frame = pv.frameLocator('[data-testid="preview-frame"]');
  await expect(frame.locator('h1')).toHaveText('Sign in', { timeout: 20_000 });

  // Walkthrough 5, 6, 7, 8 and 9: the page in the window, and the buttons that work on it.
  const reload = pv.getByTestId('preview-reload');
  await marked(page, pv, 'v2-preview-step-page.png', [
    { target: pv.getByTestId('preview-frame'), n: 5, label: 'the app, live: click, type, scroll', shape: 'box', at: 'bottom-left', inside: true },
    { target: reload, n: 6, shape: 'box', at: 'bottom-left' },
    { target: pv.getByTestId('preview-pick'), n: 7, shape: 'box', at: 'bottom-left' },
    { target: pv.getByTestId('preview-snap'), n: 8, shape: 'box', at: 'bottom-left' },
    { target: pv.getByTestId('preview-open-new'), n: 9, shape: 'box', at: 'bottom-right' },
  ], [head(pv)], 20, 3);

  // Walkthrough 4: a path typed: the app's other page.
  await pathBox.fill('/admin/');
  await go.click();
  await expect(frame.locator('h1')).toHaveText('Admin', { timeout: 20_000 });
  await marked(page, pv, 'v2-preview-step-path.png', [
    { target: pathBox, n: 4, shape: 'box', at: 'bottom-left' },
    { target: pv.getByTestId('preview-frame'), n: 4, label: 'the page at that path', shape: 'box', at: 'bottom-right', inside: true },
  ], [head(pv)], 20, 3);
  await pathBox.fill('/');
  await go.click();
  await expect(frame.locator('h1')).toHaveText('Sign in', { timeout: 20_000 });

  // Walkthrough 8: Snap before takes the before picture; the bar says when and offers Show, Compare now and Discard.
  await pv.getByTestId('preview-snap').click();
  const bar = pv.getByTestId('preview-compare-bar');
  const took = await expect(bar).toBeVisible({ timeout: 60_000 }).then(() => true, () => false);
  if (took) {
    // The one-line note above the bar ("Before picture taken. Now ask Claude ...") goes by itself after 8 seconds; the
    // picture is of the bar, which is what the walkthrough step describes, so it waits for the note to go.
    await expect(pv.getByTestId('preview-note')).toHaveCount(0, { timeout: 15_000 });
    await marked(page, pv, 'v2-preview-step-snap.png', [
      { target: bar, n: 8, shape: 'box', at: 'bottom-right' },
      { target: pv.getByTestId('preview-compare-now'), n: 8, shape: 'box', at: 'bottom-left' },
    ], [head(pv), bar], 20, 3);
    await pv.getByTestId('preview-compare-discard').click();
  } else {
    console.log('[preview marks] Snap before did not produce a before picture in time: v2-preview-step-snap.png was not taken');
  }
  await page.context().close();
});
