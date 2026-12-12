import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { test, expect, type Page, type Browser, type Locator } from '@playwright/test';
import { login, shot, apiPost, TMUX_SOCKET, TEST_PROJECT, CLEAN_COPY } from './helpers';

// The 1.x terminal.spec, ported to the 2.0 worksheet: the Terminal window ([data-view="terminal"]) of a haiku
// session running Claude Code in tmux. Shell output comes from Claude Code's "!" bash mode (Claude answers each
// "!" command with a short model turn, so tests wait for it to finish before pointing the mouse at the screen).
const VP = { width: 5120, height: 1440 };
// Mouse tests run at 1920×1080, where the page zoom is 1.0: at 5120 px the shell zooms the page to 1.2 and the
// terminal's mouse mapping is off (see the fixme test 'at 5120 px a link is hit where it is drawn').
const SMALL = { width: 1920, height: 1080 };
const NAME = `term features ${Date.now().toString(36)}`; // unique per run: ended rows from earlier runs share the old name
const PROJECT = TEST_PROJECT;
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let ended = false;
const tmuxOut = (...a: string[]) => execFileSync('tmux', ['-L', TMUX_SOCKET, ...a], { encoding: 'utf8' });
/** What the session's pane shows now (only ever our own session). */
const screen = () => tmuxOut('capture-pane', '-p', '-J', '-t', `=${tmuxName}:`);
const tmuxSize = () => tmuxOut('display-message', '-p', '-t', `=${tmuxName}:`, '#{window_width}x#{window_height}').trim();
/** Empty Claude's input line, two lines deep (our own session only). */
const clearInput = () => tmuxOut('send-keys', '-t', `=${tmuxName}:`, 'C-u', 'BSpace', 'C-u');

type Term = { cols: number; rows: number; getSelection(): string; buffer: { active: { length: number; viewportY: number; getLine(i: number): { translateToString(trim?: boolean): string } | undefined } } };

async function newPage(browser: Browser, vp = VP): Promise<Page> {
  const ctx = await browser.newContext({ viewport: vp, screen: vp, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  // Start clean, but only on the first load: a reload must keep this tab's open worksheets like it does for the owner.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('cw-e2e-tab')) { sessionStorage.clear(); sessionStorage.setItem('cw-e2e-tab', '1'); }
    localStorage.setItem('cw-e2e', '1');
  });
  await login(page);
  return page;
}

/** Home → (Refresh until the row shows) → Open → 4×2 default layout; returns the Terminal window. */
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
  await page.waitForTimeout(1000); // attached and fitted
  return term;
}

/** Everything in the browser terminal's buffer (scrollback + screen). */
const termText = (page: Page) => page.evaluate(() => {
  const t = (window as unknown as { __cwTerm: Term }).__cwTerm;
  const b = t.buffer.active; let s = '';
  for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? '') + '\n';
  return s;
});

/** Claude Code answers every "!" command with a short model turn; wait for it to start, then for it to end. */
async function waitIdle() {
  const busy = () => /esc to interrupt/.test(screen());
  await expect.poll(busy, { timeout: 5000, intervals: [250] }).toBe(true).catch(() => undefined); // may be over already
  await expect.poll(busy, { timeout: 60_000, intervals: [500] }).toBe(false);
}

/** Run a shell command through Claude Code's "!" bash mode, typed into the browser terminal. */
async function bang(page: Page, term: Locator, cmd: string) {
  await term.locator('.xterm').click();
  await page.keyboard.type('!');
  await page.waitForTimeout(300); // Claude switches the input line to bash mode
  await page.keyboard.type(` ${cmd}`);
  await page.keyboard.press('Enter');
}

/** A paste exactly like Ctrl+V: a ClipboardEvent on xterm's textarea. */
const paste = (page: Page, text: string) => page.evaluate((text) => {
  const dt = new DataTransfer();
  dt.setData('text/plain', text);
  document.querySelector('[data-view="terminal"] .xterm textarea')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
}, text);

/**
 * Viewport point of the cell `dx` cells into the newest on-screen occurrence of `needle` on a line containing `must`.
 * Cells are mapped from the drawn .xterm-screen box, i.e. where the owner sees them.
 */
async function cellOf(page: Page, term: Locator, needle: string, o: { dx?: number; must?: string } = {}): Promise<{ x: number; y: number } | null> {
  const box = (await term.locator('.xterm-screen').boundingBox())!;
  const hit = await page.evaluate(({ needle, must }) => {
    const t = (window as unknown as { __cwTerm: Term }).__cwTerm;
    const b = t.buffer.active;
    for (let y = t.rows - 1; y >= 0; y--) {
      const s = b.getLine(b.viewportY + y)?.translateToString(true) ?? '';
      const x = s.indexOf(needle);
      if (x >= 0 && (!must || s.includes(must))) return { x, y, cols: t.cols, rows: t.rows };
    }
    return null;
  }, { needle, must: o.must ?? '' });
  if (!hit) return null;
  return { x: box.x + (hit.x + (o.dx ?? 3) + 0.5) * (box.width / hit.cols), y: box.y + (hit.y + 0.5) * (box.height / hit.rows) };
}

type Point = { x: number; y: number };

/** Hover a point and report whether xterm shows the link pointer there. */
async function hoverLink(page: Page, term: Locator, pos: Point) {
  await page.mouse.move(pos.x - 2, pos.y);
  await page.mouse.move(pos.x, pos.y);
  await page.waitForTimeout(300); // link providers answer asynchronously
  return /xterm-cursor-pointer/.test((await term.locator('.xterm-screen').getAttribute('class')) ?? '');
}

/** Hover the link `locate()` finds (looked up again on every try: Claude's UI can move lines, e.g. when a hint appears). */
async function hoverFound(page: Page, term: Locator, locate: () => Promise<Point | null>) {
  await expect.poll(async () => {
    const p = await locate();
    return p ? hoverLink(page, term, p) : false;
  }, { timeout: 10_000 }).toBe(true);
}

/**
 * Click the link `locate()` finds until `done()` says it was handled. Claude's full-screen UI repaints whenever its
 * status line changes (it counts every CodeWorks event); xterm drops the link under the mouse on each repaint of that
 * row and looks it up again, so a click that lands in that gap does nothing. Only a click that did nothing is repeated.
 */
async function clickLink(page: Page, term: Locator, locate: () => Promise<Point | null>, done: () => Promise<boolean>) {
  for (let i = 0; i < 5; i++) {
    await hoverFound(page, term, locate);
    await page.mouse.down();
    await page.mouse.up();
    try { await expect.poll(done, { timeout: 1500 }).toBe(true); return; } catch { /* repainted mid-click */ }
  }
  throw new Error('the link click never registered');
}

/** Record window.open calls instead of opening windows. */
async function recordOpens(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __opened: string[] };
    w.__opened = [];
    window.open = ((u: string, _t: string, f: string) => { w.__opened.push(`${u} | ${f}`); return null; }) as typeof window.open;
  });
  return () => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
}

/** Where a localhost URL must open: the preview proxy, as a window or tab per Settings. */
async function expectedOpen(page: Page, port: number, to: string) {
  const st = await page.evaluate(async () => (await (await fetch('/api/settings')).json()) as { hostname: string; linkTarget: string });
  const host = st.hostname || new URL(page.url()).hostname;
  // A clean server opens it through its own address (Cloudflare's https), which hands over to the preview door.
  const url = CLEAN_COPY ? `https://${host}/api/preview-open?port=${port}&to=${encodeURIComponent(to)}` : `https://${host}:7444/__cw/port/${port}?to=${encodeURIComponent(to)}`;
  return { url, features: st.linkTarget === 'tab' ? /^noopener,noreferrer$/ : /noopener.*popup/ };
}

test('setup: an idle haiku session', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  await expect.poll(screen, { timeout: 30_000 }).toMatch(/─{8,}/); // Claude's input box is up
  await page.context().close();
});

test('typing in the Terminal window reaches the session and the output appears', async ({ browser }) => {
  const page = await newPage(browser);
  const term = await openTerminal(page);
  await bang(page, term, 'echo hello-from-browser-$((6*7))');
  await expect.poll(screen, { timeout: 20_000 }).toContain('hello-from-browser-42'); // only the shell computes 42
  await expect.poll(() => termText(page)).toContain('hello-from-browser-42');
  await waitIdle();
  await term.screenshot({ path: shot('v2-terminal-typing.png') });
  await page.context().close();
});

test('the session survives a browser refresh', async ({ browser }) => {
  const page = await newPage(browser);
  const term = await openTerminal(page);
  const pid = tmuxOut('display-message', '-p', '-t', `=${tmuxName}:`, '#{pane_pid}').trim();
  const mark = `unsent-${Date.now().toString(36)}`;
  await term.locator('.xterm').click();
  await page.keyboard.type(mark); // left in Claude's input line, not sent
  await expect.poll(screen).toContain(mark);
  await page.reload();
  // The worksheet tab is still open after the reload and its terminal re-attaches to the same, still running Claude
  // (same process, and the half-typed input is still there).
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  const again = page.locator('[data-dock-id][data-view="terminal"]');
  await again.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  await expect.poll(() => termText(page), { timeout: 20_000 }).toContain(mark);
  expect(tmuxOut('display-message', '-p', '-t', `=${tmuxName}:`, '#{pane_pid}').trim()).toBe(pid);
  clearInput();
  await expect.poll(screen).not.toContain(mark);
  await bang(page, again, 'echo after-refresh-$((40+2))');
  await expect.poll(screen, { timeout: 20_000 }).toContain('after-refresh-42');
  await waitIdle();
  await page.context().close();
});

test('bracketed and large paste through the tmux buffer', async ({ browser }) => {
  const page = await newPage(browser);
  const term = await openTerminal(page);
  // > 256 KB: the Terminal window hands the paste to the server, which pastes it through a tmux buffer as ONE bracketed
  // paste (paste-buffer -p). Claude Code shows it as one "[Pasted text #1 +N lines]" block instead of 6000 prompts.
  const big = Array.from({ length: 6000 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n');
  const t0 = Date.now();
  await term.locator('.xterm').click();
  await paste(page, big);
  await expect(term.getByRole('status')).toContainText(/Pasting \d+ KB/);
  await expect.poll(screen, { timeout: 20_000 }).toMatch(/\[Pasted text #\d+ \+\d+ lines\]/);
  const lines = Number(/\[Pasted text #\d+ \+(\d+) lines\]/.exec(screen())![1]);
  expect(lines).toBeGreaterThanOrEqual(5999); // Claude counts the line breaks
  expect(Date.now() - t0).toBeLessThan(20_000);
  expect(screen()).not.toMatch(/esc to interrupt/); // nothing was submitted
  clearInput();
  await expect.poll(screen).not.toMatch(/\[Pasted text #\d+ \+\d+ lines\]/);
  await page.context().close();
});

// BUG (found while porting; the 1.x test only covered the large paste above): a small multi-line paste in the
// Terminal window is NOT bracketed, so every line break submits a separate prompt to Claude. The terminal bridge
// (server/src/services/termBridge.ts) seeds a newly attached xterm from capture-pane, which carries no terminal modes;
// the modes Claude Code switched on at its start (bracketed paste 2004, alternate screen 1049, mouse 1003/1006) were
// sent before the browser attached, so xterm never sees them. Measured on a session opened from Home:
// tmux alternate_on=1 mouse_any_flag=1 mouse_sgr_flag=1, xterm modes bracketedPasteMode=false mouseTrackingMode=none
// buffer=normal. (The same paste through the server, paste-buffer -p, stays in the input box as expected.)
test('a small multi-line paste stays in Claude\'s input box (bracketed paste)', async ({ browser }) => {
  const page = await newPage(browser);
  const term = await openTerminal(page);
  await term.locator('.xterm').click();
  await paste(page, 'paste-line-one\npaste-line-two');
  // Claude Code puts a non-breaking space after its ❯ prompt: match any space there.
  await expect.poll(screen).toMatch(/❯\s*paste-line-one\s*\n\s*paste-line-two/);
  await page.waitForTimeout(1500);
  expect(screen()).not.toMatch(/esc to interrupt/); // nothing was sent to Claude
  clearInput();
  await page.context().close();
});

test('image paste saves into .codeworks/uploads and inserts the path', async ({ browser }) => {
  const page = await newPage(browser);
  const term = await openTerminal(page);
  await term.locator('.xterm').click();
  const upload = page.waitForResponse((r) => r.url().endsWith(`/api/sessions/${tmuxName}/upload`) && r.request().method() === 'POST');
  // A 1×1 PNG pasted through a synthetic ClipboardEvent, exactly like Ctrl+V with an image on the clipboard.
  await page.evaluate(() => {
    const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bin], 'shot.png', { type: 'image/png' }));
    document.querySelector('[data-view="terminal"] .xterm textarea')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  const r = await upload;
  expect(r.status()).toBe(200);
  const file = (await r.json()).path as string;
  try {
    expect(file.startsWith(`${PROJECT}/.codeworks/uploads/`) && /\/paste-[\w-]+\.png$/.test(file), file).toBe(true);
    expect(fs.statSync(file).size).toBeGreaterThan(50);
    await expect(term.getByRole('status')).toContainText(/Image saved: paste-/);
    // The path lands in Claude's input line (Claude Code turns it into "[Image #1]" when the paste arrives bracketed).
    await expect.poll(screen, { timeout: 15_000 }).toMatch(/\[Image #\d+\]|\.codeworks\/uploads\/paste-[\w-]+\.png/);
  } finally {
    clearInput();
    fs.rmSync(file, { force: true });
  }
  await page.context().close();
});

test('URL click opens a new window; localhost URLs go through the preview proxy', async ({ browser }) => {
  const page = await newPage(browser, SMALL);
  const term = await openTerminal(page);
  await bang(page, term, 'echo "  dev at http://localhost:5173/app  "');
  await expect.poll(screen, { timeout: 20_000 }).toMatch(/^\s*⎿?\s*dev at http:\/\/localhost:5173\/app/m);
  await waitIdle();
  const opened = await recordOpens(page);
  // The URL as plain terminal text, found by the web-links addon: the command line in Claude's transcript. (In the
  // command's output Claude prints it as an OSC 8 hyperlink, which xterm handles itself: see the fixme below.)
  await clickLink(page, term, () => cellOf(page, term, 'http://localhost:5173/app', { dx: 5, must: 'echo' }), async () => (await opened()).length > 0);
  expect(await opened()).toHaveLength(1);
  const want = await expectedOpen(page, 5173, '/app');
  const [url, features] = (await opened())[0].split(' | ');
  expect(url).toBe(want.url);
  expect(features).toMatch(want.features);
  await page.context().close();
});

// BUG (found while porting): Claude Code prints URLs in command output as OSC 8 hyperlinks (drawn with a dashed
// underline). xterm handles those with its own link provider, which wins over the web-links addon, and the Terminal sets
// no `linkHandler`, so xterm's default runs: confirm("Do you want to navigate to http://localhost:5173/app? WARNING: This
// link could potentially be dangerous"), then window.open() of the raw localhost URL, bypassing CodeWorks' preview-proxy
// rewrite and its window/tab setting. Fix: a Terminal `linkHandler` that calls openExternal(rewriteLocalUrl(...)).
test('URLs Claude prints as hyperlinks (OSC 8) also open through the preview proxy', async ({ browser }) => {
  const page = await newPage(browser, SMALL);
  const term = await openTerminal(page);
  await bang(page, term, 'echo "  dev at http://localhost:5173/app  "');
  await expect.poll(screen, { timeout: 20_000 }).toMatch(/^\s*⎿?\s*dev at http:\/\/localhost:5173\/app/m);
  await waitIdle();
  const opened = await recordOpens(page);
  const dialogs: string[] = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); void d.dismiss(); });
  // The command's output line.
  await clickLink(page, term, () => cellOf(page, term, 'http://localhost:5173/app', { dx: 5, must: '⎿' }), async () => (await opened()).length > 0 || dialogs.length > 0);
  expect(dialogs).toEqual([]);
  const want = await expectedOpen(page, 5173, '/app');
  expect((await opened())[0]?.split(' | ')[0]).toBe(want.url);
  await page.context().close();
});

// BUG (found while porting): at a 5120 px screen the shell zooms the page to 1.2 (autoScale), but xterm maps
// the mouse with getBoundingClientRect (zoomed px) divided by its unzoomed cell size, so the mouse lands 1.2× further
// right and down than where the cell is drawn. Measured: pointing at drawn cell col 29 / row 10 gave xterm col 35 /
// row 12. Hovering, clicking links and mouse selection hit the wrong text. The tests above run at 1920 px (zoom 1.0).
test('at 5120 px a link is hit where it is drawn (terminal mouse mapping under the page zoom)', async ({ browser }) => {
  const page = await newPage(browser);
  const term = await openTerminal(page);
  await bang(page, term, 'echo "  dev at http://localhost:5173/app  "');
  await expect.poll(screen, { timeout: 20_000 }).toMatch(/^\s*⎿?\s*dev at http:\/\/localhost:5173\/app/m);
  await waitIdle();
  await hoverFound(page, term, () => cellOf(page, term, 'http://localhost:5173/app', { dx: 5, must: 'echo' }));
  await page.context().close();
});

test('file paths in output are links: a click asks for that file at that line', async ({ browser }) => {
  const page = await newPage(browser, SMALL);
  const term = await openTerminal(page);
  await bang(page, term, 'echo "  edited demo/style.css:3 ok"');
  await expect.poll(screen, { timeout: 20_000 }).toMatch(/^\s*⎿?\s*edited demo\/style\.css:3 ok/m);
  await waitIdle();
  // The click publishes an open-file request on the app's BroadcastChannel; listen on a second channel object.
  await page.evaluate(() => {
    const w = window as unknown as { __msgs: unknown[]; __ch: BroadcastChannel };
    w.__msgs = [];
    w.__ch = new BroadcastChannel('codeworks');
    w.__ch.onmessage = (e) => w.__msgs.push(e.data);
  });
  const msgs = () => page.evaluate(() => (window as unknown as { __msgs: unknown[] }).__msgs);
  await clickLink(page, term, () => cellOf(page, term, 'demo/style.css', { dx: 3, must: '⎿' }), async () => (await msgs()).length > 0);
  expect(await msgs()).toContainEqual({ t: 'open-file', project: PROJECT, path: 'demo/style.css', line: 3 });
  await page.context().close();
});

// NOT IN 2.0 (a gap, not a design decision): in 1.x the click opened the Files panel at that line. In the 2.0 shell
// the link still publishes 'open-file' (checked above) and calls openPanel('files'), but nothing in web/src/win listens
// for 'open-file', openPanel('files') only switches to the session's worksheet (web/src/layout/dock.ts), and the
// worksheet's Files window is created with just { cwd } (web/src/win/views.tsx), so the file is never opened. The
// Files window's own help text still promises it ("Click a file path in the terminal to open it here at the right line").
test('file paths in output are links that open the file in the Files window', async ({ browser }) => {
  const page = await newPage(browser, SMALL);
  const term = await openTerminal(page);
  await bang(page, term, 'echo "  edited demo/style.css:3 ok"');
  await expect.poll(screen, { timeout: 20_000 }).toMatch(/^\s*⎿?\s*edited demo\/style\.css:3 ok/m);
  await waitIdle();
  await page.evaluate(() => {
    const w = window as unknown as { __msgs: unknown[]; __ch: BroadcastChannel };
    w.__msgs = [];
    w.__ch = new BroadcastChannel('codeworks');
    w.__ch.onmessage = (e) => w.__msgs.push(e.data);
  });
  await clickLink(page, term, () => cellOf(page, term, 'demo/style.css', { dx: 3, must: '⎿' }), async () => (await page.evaluate(() => (window as unknown as { __msgs: unknown[] }).__msgs.length)) > 0);
  const files = page.locator('[data-dock-id][data-view="files"]');
  await expect(files.getByTestId('editor').locator('.view-lines')).toContainText('margin: 0');
  await page.context().close();
});

// Claude Code 2.1 draws a full-screen UI on the alternate screen (tmux alternate_on=1, history 0) and scrolls its own
// transcript (PgUp/PgDn), so nothing scrolls off into xterm's scrollback any more: the browser terminal's buffer is
// exactly one screen. Search therefore finds what is on screen; "in scrollback" as in 1.x (a bash session) can't happen.
test('search finds text in the terminal; resizing reaches tmux', async ({ browser }) => {
  const page = await newPage(browser);
  const term = await openTerminal(page);
  await bang(page, term, "echo NEEDLE-$((7*6))-XYZ; seq -f 'after-%g' 1 5");
  await expect.poll(screen, { timeout: 20_000 }).toContain('NEEDLE-42-XYZ');
  await waitIdle();
  await expect.poll(() => termText(page)).toContain('NEEDLE-42-XYZ');
  const xt = () => page.evaluate(() => { const t = (window as unknown as { __cwTerm: Term }).__cwTerm; return `${t.cols}x${t.rows}`; });
  const selection = () => page.evaluate(() => (window as unknown as { __cwTerm: Term }).__cwTerm.getSelection());
  await term.locator('.xterm').click();
  await page.keyboard.press('Control+Shift+F');
  const find = term.getByPlaceholder('Find in scrollback');
  await expect(find).toBeVisible();
  // The search bar takes room from the terminal, and xterm drops its selection whenever its row count changes: let
  // that refit (and Claude's repaint at the new size) settle, and search again if a late one wiped the match.
  await page.waitForTimeout(1000);
  await expect.poll(async () => (await xt()) === tmuxSize(), { timeout: 15_000 }).toBe(true);
  await find.fill('NEEDLE-42-XYZ');
  await expect.poll(async () => { await find.press('Enter'); return selection(); }, { timeout: 15_000, intervals: [500, 1000] }).toBe('NEEDLE-42-XYZ');
  await term.screenshot({ path: shot('v2-terminal-search.png') });
  await find.press('Escape');
  await expect(find).toHaveCount(0);
  // A smaller browser window → a smaller Terminal window → tmux follows, to exactly what xterm shows.
  const before = tmuxSize();
  await page.setViewportSize({ width: 3200, height: 1100 });
  await expect.poll(tmuxSize, { timeout: 15_000 }).not.toBe(before);
  await expect.poll(async () => (await xt()) === tmuxSize(), { timeout: 15_000 }).toBe(true);
  await page.context().close();
});

// run manually by the lead: restarts the service. The 1.x test typed into a session, restarted the CodeWorks service,
// waited for /api/health, and checked that the page re-attached by itself and the same session answered (KillMode=process
// keeps tmux and Claude alive). Body intentionally left out of the automated suite.
test.skip('the session survives a CodeWorks service restart', async () => {});

async function endSession(browser: Browser) {
  if (!tmuxName || ended) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  ended = true;
  await page.context().close();
}

test('cleanup: end the test session', async ({ browser }) => { await endSession(browser); });
// Serial mode skips the remaining tests (this cleanup too) after a failure; afterAll still ends the session.
test.afterAll(async ({ browser }) => { await endSession(browser); });
