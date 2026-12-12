import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, TEST_PROJECT, TMUX_SOCKET, markUp, clipAroundMarks, shot } from './helpers';

// Scrolling the Terminal window on a tablet. A one-finger swipe scrolls like a web page, a flick
// glides on, and Page up, Page down and Bottom sit in the touch key strip. None of it takes the session's size or types
// anything: only a tap does what it did before. Real touches (Chrome's own touch events through the DevTools protocol)
// on a tablet-sized page (a large tablet, about 1480 x 924), with the PC's terminal open at the same time.
//
// Two programs: a plain shell (xterm's own history scrolls) and e2e/scroll-stand-in.mjs, which acts like Claude Code's
// full-screen view (the alternate screen and the mouse: the wheel, PgUp, PgDn and Ctrl+End scroll it).
//
// NEVER against the live CodeWorks: only a test copy (own port, data folder and tmux socket). Its sessions are plain tmux
// sessions this spec starts on the copy's socket in the test project; the page is shown them through the test hooks.
//   cd server && CODEWORKS_PORT=<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-scroll \
//     CODEWORKS_TRANSCRIPTS_DIR=$C/projects npx tsx src/index.ts            (after cd web && npm run build)
//   CW_COPY=tablet-scroll CW_URL=http://localhost:<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-scroll \
//     npx playwright test -c e2e/playwright.config.ts terminal-tablet-scroll
// It also takes the Help picture v2-terminal-step-scroll.png (a crop of the test project's Terminal window).
test.skip(process.env.CW_COPY !== 'tablet-scroll', 'Runs only against a test copy; see the comment at the top.');
test.skip(TMUX_SOCKET === 'codeworks', 'Needs the test copy\'s own tmux socket (CODEWORKS_TMUX_SOCKET), never the live one.');
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN = Date.now().toString(36);
const SHELL = `cw-test-scroll-${RUN}`;
const FULL = `cw-test-full-${RUN}`;
const PC = { width: 2300, height: 1300 };
const TABLET = { width: 1480, height: 924 };
const tm = (...a: string[]) => execFileSync('tmux', ['-L', TMUX_SOCKET, ...a], { encoding: 'utf8' }).trim();
const size = (s: string) => tm('display-message', '-p', '-t', `=${s}:`, '#{window_width}x#{window_height}');
const pane = (s: string) => tm('capture-pane', '-p', '-t', `=${s}:`);

test.beforeAll(() => {
  tm('new-session', '-d', '-s', SHELL, '-x', '120', '-y', '40', '-c', TEST_PROJECT, `seq -f 'history line %g' 1 600; exec bash --norc --noprofile`);
  tm('new-session', '-d', '-s', FULL, '-x', '120', '-y', '40', '-c', TEST_PROJECT, `exec node ${path.join(HERE, 'scroll-stand-in.mjs')}`);
});
test.afterAll(() => { for (const s of [SHELL, FULL]) { try { tm('kill-session', '-t', `=${s}`); } catch { /* gone */ } } });

/** A logged-in page with the Terminal window of `tmux` open (the session shown to the page through the test hooks). */
async function open(browser: Browser, tmux: string, vp: { width: number; height: number }, touch: boolean, domRenderer = false): Promise<{ page: Page; term: Locator }> {
  const ctx = await browser.newContext({ viewport: vp, screen: vp, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  // xterm's DOM renderer, its fallback when WebGL fails or is lost: swiping must work on it as on WebGL.
  if (domRenderer) await page.addInitScript(() => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, t: string, ...a: unknown[]) { return t === 'webgl2' ? null : (real as (...x: unknown[]) => unknown).call(this, t, ...a); } as typeof real; });
  await login(page);
  await page.evaluate(({ tmux, cwd }) => {
    type S = { sessions: Array<{ tmux?: string }> };
    const w = window as unknown as { __cwStore: { getState(): S; setState(s: unknown): void; subscribe(cb: (s: S) => void): void }; __cwOpenTerminal(t: string): void };
    const fake = { id: `e2e-${tmux}`, tmux, project: cwd, cwd, name: tmux, status: 'idle', since: Date.now(), activity: '', subagents: [] };
    // The server's session list doesn't have it (it isn't a Claude session): put it back each time the list comes.
    const keep = (st: S) => { if (!st.sessions.some((x) => x.tmux === tmux)) w.__cwStore.setState({ sessions: [...st.sessions, fake] }); };
    w.__cwStore.subscribe(keep);
    keep(w.__cwStore.getState());
    w.__cwOpenTerminal(tmux);
  }, { tmux, cwd: TEST_PROJECT });
  const term = page.locator('[data-win-id][data-view="terminal"]').first();
  await term.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  return { page, term };
}
/**
 * One finger down at y0, moved to y1 in `steps` moves `ms` apart, lifted. With ms 0 it is a flick: every move and the
 * lift are sent at once, so a busy box can't put a pause before the lift (a finger that rests before it lifts doesn't
 * glide, on a web page or here).
 */
async function swipe(page: Page, x: number, y0: number, y1: number, steps = 12, ms = 60) {
  const c = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) => c.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x, y, id: 1 }] });
  await send('touchStart', y0);
  if (ms) {
    for (let i = 1; i <= steps; i++) { await send('touchMove', y0 + (y1 - y0) * i / steps); await page.waitForTimeout(ms); }
    await send('touchEnd');
  } else {
    await Promise.all([...Array.from({ length: steps }, (_, i) => send('touchMove', y0 + (y1 - y0) * (i + 1) / steps)), send('touchEnd')]);
  }
  await c.detach();
}
const view = (page: Page) => page.evaluate(() => { const b = (window as unknown as { __cwTerm: { buffer: { active: { viewportY: number; baseY: number } } } }).__cwTerm.buffer.active; return { y: b.viewportY, base: b.baseY }; });
const settle = (page: Page) => page.waitForTimeout(1200); // a flick's glide ends well inside this
const area = async (term: Locator) => (await term.locator('.term-zoom').boundingBox())!;

test('a plain shell: swipes and the keys move the history; a swipe never takes the size or opens the keyboard; a tap still takes the size', async ({ browser }) => {
  const pc = await open(browser, SHELL, PC, false);
  await pc.term.locator('.xterm').click(); // the PC is in charge of the size
  await pc.page.waitForTimeout(800);
  // The desktop's wheel scrolls as before.
  const w0 = await view(pc.page);
  const pbox = (await pc.term.locator('.xterm-screen').boundingBox())!;
  await pc.page.mouse.move(pbox.x + 200, pbox.y + 100);
  await pc.page.mouse.wheel(0, -600);
  await expect.poll(async () => (await view(pc.page)).y).toBeLessThan(w0.y);
  await expect(pc.term.getByTestId('term-keys')).toHaveCount(0); // no touch strip with a mouse
  const pcSize = size(SHELL);
  const screen0 = pane(SHELL);

  const { page, term } = await open(browser, SHELL, TABLET, true, true); // the DOM renderer here; WebGL in the next test
  expect(await term.locator('.xterm-rows').count()).toBe(1); // the DOM renderer draws its rows as elements
  await expect(term.getByText('Sized for another screen')).toBeVisible();
  const box = await area(term);
  const x = box.x + box.width / 2;
  const v0 = await view(page);
  await swipe(page, x, box.y + 20, box.y + box.height - 20); // finger down: older lines
  await settle(page);
  const v1 = await view(page);
  expect(v1.y).toBeLessThan(v0.y);
  expect(await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return !a || a.tagName !== 'TEXTAREA' || a.getAttribute('inputmode') === 'none'; })).toBe(true);
  await swipe(page, x, box.y + box.height - 20, box.y + 20); // finger up: newer lines
  await settle(page);
  expect((await view(page)).y).toBeGreaterThan(v1.y);
  // A flick keeps gliding after the finger leaves.
  // The finger's own travel moves (travel / a row's height on screen) lines; the glide takes it further than that. Chrome
  // waits for the page between touches it is sent here, so on a busy box a pause can still come before the lift (and a
  // finger that rests before lifting doesn't glide): up to three tries for one flick that glides.
  const rowPx = await page.evaluate(() => { const t = (window as unknown as { __cwTerm: { element: HTMLElement; rows: number } }).__cwTerm; return t.element.getBoundingClientRect().height / t.rows; });
  let moved = 0;
  for (let i = 0; i < 3 && moved <= (box.height - 40) / rowPx + 3; i++) {
    await page.evaluate(() => (window as unknown as { __cwTerm: { scrollToBottom(): void } }).__cwTerm.scrollToBottom());
    const f0 = await view(page);
    await swipe(page, x, box.y + 20, box.y + box.height - 20, 6, 0);
    await settle(page);
    moved = f0.y - (await view(page)).y;
  }
  expect(moved).toBeGreaterThan((box.height - 40) / rowPx + 3);
  expect(size(SHELL)).toBe(pcSize);

  // The keys. Bottom pressed while a flick still glides goes to the bottom and stays there (the press stops the glide,
  // and the browser has no fling of its own to swallow the tap with).
  const key = (k: string) => term.getByTestId(`term-view-${k}`);
  await swipe(page, x, box.y + 20, box.y + box.height - 20, 6, 0);
  await key('Bottom').tap();
  await expect.poll(async () => { const v = await view(page); return v.y === v.base; }).toBe(true);
  await page.waitForTimeout(800);
  expect(await view(page).then((v) => v.y === v.base)).toBe(true);
  await expect(key('Bottom')).not.toHaveClass(/primary/);
  const k0 = await view(page);
  await key('PageUp').tap();
  await key('PageUp').tap();
  await expect.poll(async () => (await view(page)).y).toBeLessThan(k0.y);
  await expect(key('Bottom')).toHaveClass(/primary/); // lit while scrolled back
  const k1 = await view(page);
  await key('PageDown').tap();
  await expect.poll(async () => (await view(page)).y).toBeGreaterThan(k1.y);
  await key('PageUp').tap();

  await key('Bottom').tap();
  await expect.poll(async () => { const v = await view(page); return v.y === v.base; }).toBe(true);
  expect(size(SHELL)).toBe(pcSize); // nothing above took the size
  expect(pane(SHELL)).toBe(screen0); // and nothing was typed

  // A tap is still use: it takes the size, and brings no keyboard.
  await page.touchscreen.tap(x, box.y + box.height / 2);
  await expect.poll(() => size(SHELL)).not.toBe(pcSize);
  expect(await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return !!a && a.tagName === 'TEXTAREA' && a.getAttribute('inputmode') === 'none'; })).toBe(true);

  // In charge, nothing covers the terminal: the finger lands on the terminal itself. The swipe goes the whole way.
  await expect(term.getByText('Sized for another screen')).toHaveCount(0);
  const d0 = await view(page);
  const dRow = await page.evaluate(() => { const t = (window as unknown as { __cwTerm: { element: HTMLElement; rows: number } }).__cwTerm; return t.element.querySelector('.xterm-screen')!.getBoundingClientRect().height / t.rows; });
  await swipe(page, x, box.y + 20, box.y + box.height - 20);
  await settle(page);
  expect(d0.y - (await view(page)).y, 'lines a swipe over the drawn rows moved').toBeGreaterThanOrEqual(Math.floor((box.height - 50) / dRow));
  expect(await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return !!a && a.tagName === 'TEXTAREA' && a.getAttribute('inputmode') === 'none'; })).toBe(true);
  await key('Bottom').tap();

  // The Help picture, with the tablet in charge (drawn full size): scrolled back a page, Bottom lit.
  await expect(term.getByText('Sized for another screen')).toHaveCount(0);
  await key('PageUp').tap();
  await expect(key('Bottom')).toHaveClass(/primary/);
  await page.waitForTimeout(400);
  const m = await markUp(page, [
    { target: term.locator('.term-zoom'), n: 3, label: 'swipe up or down with one finger', shape: 'box', inside: true, at: 'top-right' },
    { target: term.getByTestId('term-view-keys'), n: 3, label: 'scroll keys', shape: 'box', at: 'bottom-right', dx: 135, dy: -30 },
  ], { within: term });
  try { await page.screenshot({ path: shot('v2-terminal-step-scroll.png'), clip: await clipAroundMarks(m, term, [term], 0) }); } finally { await m.clear(); }
  await page.context().close();
  await pc.page.context().close();
});

test('a full-screen program (as Claude Code runs): a swipe turns its wheel, the keys send PgUp, PgDn and Ctrl+End; nothing typed, no size taken', async ({ browser }) => {
  const topRow = () => Number(/^top=(\d+)/m.exec(pane(FULL))?.[1] ?? NaN);
  const typed = () => Number(/typed=(\d+)/.exec(pane(FULL))?.[1] ?? NaN);
  const clicks = () => Number(/clicks=(\d+)/.exec(pane(FULL))?.[1] ?? NaN);
  const pc = await open(browser, FULL, PC, false);
  await pc.term.locator('.xterm').click({ position: { x: 5, y: 5 } }); // takes the size (a click the stand-in ignores)
  await pc.page.waitForTimeout(800);
  for (const fit of [false, true]) {
    const { page, term } = await open(browser, FULL, TABLET, true);
    if (fit) {
      const before = size(FULL);
      await term.getByRole('button', { name: 'Fit here' }).tap();
      await expect.poll(() => size(FULL)).not.toBe(before);
      await page.waitForTimeout(800); // the stand-in draws again at the new size
    }
    const sz = size(FULL);
    const t0 = typed();
    const c0 = clicks();
    const box = await area(term);
    const x = box.x + box.width / 2;
    const r0 = topRow();
    await swipe(page, x, box.y + 20, box.y + box.height - 20);
    await settle(page);
    const r1 = topRow();
    expect(r1, `swipe down (${fit ? 'in charge' : 'scaled down'})`).toBeLessThan(r0);
    await swipe(page, x, box.y + box.height - 20, box.y + 20);
    await settle(page);
    expect(topRow()).toBeGreaterThan(r1);
    const key = (k: string) => term.getByTestId(`term-view-${k}`);
    const r2 = topRow();
    await key('PageUp').tap();
    await expect.poll(topRow).toBeLessThan(r2);
    const r3 = topRow();
    await key('PageDown').tap();
    await expect.poll(topRow).toBeGreaterThan(r3);
    await key('PageUp').tap();
    await key('PageUp').tap();
    await key('Bottom').tap();
    // The bottom: its last row at the foot of the screen (the stand-in keeps two lines for its own notes).
    await expect.poll(topRow).toBe(300 - (Number(tm('display-message', '-p', '-t', `=${FULL}:`, '#{pane_height}')) - 2) + 1);
    // A flick, and a touch that stops its glide: that touch is no click for the program.
    // Only a touch while it still glides is tested: up to three flicks for one that is still moving when the touch comes.
    let gliding = false;
    for (let i = 0; i < 3 && !gliding; i++) {
      await swipe(page, x, box.y + 20, box.y + box.height - 20, 6, 0);
      const g1 = topRow();
      await page.waitForTimeout(120);
      gliding = topRow() !== g1;
    }
    expect(gliding, 'a flick that still glides').toBe(true);
    await swipe(page, x, box.y + box.height / 2, box.y + box.height / 2, 1, 0);
    await settle(page);
    expect(clicks(), 'no click from a swipe or the touch that stops a glide').toBe(c0);
    expect(typed()).toBe(t0);
    expect(size(FULL)).toBe(sz);
    await page.context().close();
  }
  await pc.page.context().close();
});
