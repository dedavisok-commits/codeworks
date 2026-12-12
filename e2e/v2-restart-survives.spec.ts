import { execFileSync } from 'node:child_process';
import { test, expect, type Page, type Browser } from '@playwright/test';
import { login, apiPost, TEST_PROJECT, TMUX_SOCKET } from './helpers';

// A session survives a CodeWorks service restart (the 1.x terminal.spec's last test, which 33dc04f dropped; its 2.0
// placeholder is the empty test.skip at the end of v2-terminal-features.spec.ts). deploy/systemd/codeworks.service has
// KillMode=process: `systemctl restart codeworks` stops only node, so tmux and the Claude Code running in it live on,
// and the open Terminal window's connection closes and opens again by itself. (A worksheet's Terminal window shows no
// "Reconnecting…" text, unlike the 1.x panel; the title bar's dot turns red meanwhile. So the spec watches the
// terminal's own WebSocket: every one the page opens to /ws/term is logged by an init script.)
//
// It restarts the LIVE CodeWorks service (the owner's view drops for a few seconds), so it never runs by default:
//   CW_RESTART_OK=1 npx playwright test -c e2e/playwright.config.ts e2e/v2-restart-survives.spec.ts
// It restarts only the service (sudo systemctl restart codeworks), never its sockets, and takes no pictures. Its one
// haiku session in the test project is ended at the end, pass or fail.
test.skip(!process.env.CW_RESTART_OK, 'restarts the live CodeWorks: run only when the owner says');
// No failure screenshot or trace (playwright.config.ts would save both): they hold whole pages, and this spec starts on Home's project list.
test.use({ screenshot: 'off', trace: 'off' });

const VP = { width: 1920, height: 1080 };
const NAME = `restart check ${Date.now().toString(36)}`; // unique per run: ended rows from earlier runs share the old name
// The answer appears nowhere in the question, so seeing it in the pane means Claude replied after the restart.
const A = 1000 + Math.floor(Math.random() * 8000);
let B = 1000 + Math.floor(Math.random() * 8000);
while (`${A}${B}`.includes(String(A + B))) B++;
const SUM = A + B;
const PROMPT = `What is ${A} + ${B}? Reply with only the number. Do not use any tools.`;
const ANSWER = new RegExp(`\\b${String(SUM).replace(/\B(?=(\d{3})+$)/g, ',?')}\\b`);
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';
let ended = false;
const tmuxOut = (...a: string[]) => execFileSync('tmux', ['-L', TMUX_SOCKET, ...a], { encoding: 'utf8' });
/** What our session's pane shows now (only ever our own session). */
const screen = () => tmuxOut('capture-pane', '-p', '-J', '-t', `=${tmuxName}:`);
/** The process running in our session's pane (Claude Code), by its pid. */
const panePid = () => tmuxOut('display-message', '-p', '-t', `=${tmuxName}:`, '#{pane_pid}').trim();

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('cw-e2e-tab')) { sessionStorage.clear(); sessionStorage.setItem('cw-e2e-tab', '1'); }
    localStorage.setItem('cw-e2e', '1');
    // Log the terminal connections: [url, 'open' | 'close'] in order.
    const w = window as unknown as { __cwTermWs: Array<[string, string]> };
    w.__cwTermWs = [];
    const Real = window.WebSocket;
    window.WebSocket = class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const u = String(url);
        if (u.includes('/ws/term')) {
          this.addEventListener('open', () => w.__cwTermWs.push([u, 'open']));
          this.addEventListener('close', () => w.__cwTermWs.push([u, 'close']));
        }
      }
    } as typeof WebSocket;
  });
  await login(page);
  return page;
}

type Live = { id: string; tmux?: string; status?: string };
const findLive = (page: Page) => page.evaluate(async (id) => {
  const r = await fetch('/api/sessions').catch(() => null);
  if (!r?.ok) return null;
  return ((await r.json()) as { sessions: Live[] }).sessions.find((s) => s.id === id) ?? null;
}, sessionId);

test('a session keeps running through a CodeWorks service restart, and its Terminal window reconnects by itself', async ({ browser, baseURL }) => {
  // The restart below is of the live service: pointed at anything else (a test copy, Node on :7600), it would restart a
  // server the page isn't using and check the wrong one.
  test.skip(new URL(baseURL!).port !== '7443', 'restarts the live CodeWorks on :7443 only');
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  sessionId = r.json.sessionId;
  await expect.poll(screen, { timeout: 30_000 }).toMatch(/─{8,}/); // Claude's input box is up

  // Open its worksheet from Home and wait for the Terminal window to attach.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => {
    await page.getByRole('button', { name: 'Refresh', exact: true }).click().catch(() => undefined);
    return row.getByRole('button', { name: 'Open', exact: true }).count();
  }, { timeout: 60_000, intervals: [1000, 2000] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  const term = page.locator('[data-dock-id][data-view="terminal"]');
  await term.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  // Our session's terminal connection events, in order.
  const termEvents = () => page.evaluate((id) => (window as unknown as { __cwTermWs: Array<[string, string]> }).__cwTermWs
    .filter(([u]) => new URL(u).searchParams.get('id') === id).map(([, e]) => e), tmuxName);
  await expect.poll(async () => (await termEvents()).at(-1), { timeout: 20_000 }).toBe('open');
  const before = (await termEvents()).length;
  const pid = panePid();

  // Restart the service only (never its sockets).
  execFileSync('sudo', ['-n', 'systemctl', 'restart', 'codeworks'], { stdio: 'inherit' });

  // CodeWorks is back, and the same session is still there: same tmux pane, same Claude process, still listed.
  await expect.poll(async () => (await page.request.get('/api/health').catch(() => null))?.status(), { timeout: 60_000, intervals: [500, 1000] }).toBe(200);
  expect(tmuxOut('has-session', '-t', `=${tmuxName}`)).toBe('');
  expect(panePid()).toBe(pid);
  await expect.poll(async () => (await findLive(page))?.tmux, { timeout: 30_000 }).toBe(tmuxName);

  // The Terminal window's connection closed with the restart, then opened again by itself (no reload).
  await expect.poll(async () => (await termEvents()).slice(before), { timeout: 60_000, intervals: [500, 1000] }).toEqual(expect.arrayContaining(['close', 'open']));
  const after = (await termEvents()).slice(before);
  expect(after.indexOf('close')).toBeLessThan(after.lastIndexOf('open'));
  expect(after.at(-1)).toBe('open');

  // And the same Claude still answers what is typed in that Terminal window.
  await term.locator('.xterm').click();
  await page.keyboard.type(PROMPT);
  await page.keyboard.press('Enter');
  await expect.poll(() => ANSWER.test(screen().split(PROMPT).at(-1) ?? ''), { timeout: 90_000, intervals: [1000] }).toBe(true);
  expect(panePid()).toBe(pid);
  await page.context().close();
});

async function endSession(browser: Browser) {
  if (ended || !tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  ended = true;
  await page.context().close();
}

test('cleanup: end the test session', async ({ browser }) => { await endSession(browser); });
// Serial mode skips the remaining tests (this cleanup too) after a failure; afterAll still ends the session.
test.afterAll(async ({ browser }) => { await endSession(browser); });
