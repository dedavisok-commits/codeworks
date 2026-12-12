import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import { login, apiPost, shot, markUp, clipAroundMarks, TEST_PROJECT, TMUX_SOCKET } from './helpers';

// Ctrl+V pastes the PC's clipboard in the Terminal window, like Windows Terminal (a login
// code didn't paste at Claude Code's "Paste code here if prompted >"). Settings › Ctrl+V in the Terminal › Send to the
// program sends Ctrl+V as the key instead; Ctrl+Shift+V pastes either way, and pastes once.
//
// The program in the pane is e2e/login-stand-in.mjs, a stand-in for Claude Code's login prompt (it turns on bracketed
// paste, prints "Paste code here if prompted >" and shows, as hex, every byte it gets), so no Claude login runs anywhere.
//
// NEVER against the live CodeWorks: only a test copy (own port in 7900-7909, data folder and tmux socket).
//   cd web && npm run build
//   cd server && CODEWORKS_PORT=<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-ctrlv \
//     CODEWORKS_TRANSCRIPTS_DIR=$C/projects npx tsx src/index.ts
//   CW_COPY=ctrlv CW_URL=http://localhost:<79xx> CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-ctrlv \
//     npx playwright test -c e2e/playwright.config.ts terminal-ctrlv
//
// The sign-in helper test runs too when the copy was started with e2e/stand-in-bin first on its PATH (and the spec with
// CW_STAND_IN=1 and CW_COPY_LOG=<the copy's log file>): Settings › Claude accounts › Sign in then starts the stand-in
// `claude` (signed out; Claude Code's login screen with a made-up address), never Claude Code. Start the copy with
//   PATH=$PWD/../e2e/stand-in-bin:$PATH CODEWORKS_PORT=... (as above) > $C/server.log 2>&1
// It takes the Help picture v2-accounts-signin-helper.png (a crop of the Terminal window).
test.skip(process.env.CW_COPY !== 'ctrlv', 'Runs only against a test copy; see the comment at the top.');
test.skip(TMUX_SOCKET === 'codeworks', "Needs the test copy's own tmux socket (CODEWORKS_TMUX_SOCKET), never the live one.");
test.setTimeout(120_000);
test.describe.configure({ mode: 'serial' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN = Date.now().toString(36);
const PANE = `cw-test-ctrlv-${RUN}`;
const tm = (...a: string[]) => execFileSync('tmux', ['-L', TMUX_SOCKET, ...a], { encoding: 'utf8' }).trim();
/** What the stand-in got since it started, as hex (one line per read, after "GOT "). */
const got = () => tm('capture-pane', '-p', '-J', '-S', '-200', '-t', `=${PANE}:`).split('\n').filter((l) => l.startsWith('GOT ')).map((l) => l.slice(4).trim()).join('');
const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex');
const BP = (s: string) => hex(`\x1b[200~${s}\x1b[201~`);

test.beforeAll(() => {
  tm('new-session', '-d', '-s', PANE, '-x', '120', '-y', '40', '-c', TEST_PROJECT, `exec node ${path.join(HERE, 'login-stand-in.mjs')}`);
});
test.afterAll(() => { try { tm('kill-session', '-t', `=${PANE}`); } catch { /* gone */ } });

async function open(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  await login(page);
  await page.evaluate(({ tmux, cwd }) => {
    type S = { sessions: Array<{ tmux?: string }> };
    const w = window as unknown as { __cwStore: { getState(): S; setState(s: unknown): void; subscribe(cb: (s: S) => void): void }; __cwOpenTerminal(t: string): void };
    const fake = { id: `e2e-${tmux}`, tmux, project: cwd, cwd, name: tmux, status: 'idle', since: Date.now(), activity: '', subagents: [] };
    const keep = (st: S) => { if (!st.sessions.some((x) => x.tmux === tmux)) w.__cwStore.setState({ sessions: [...st.sessions, fake] }); };
    w.__cwStore.subscribe(keep);
    keep(w.__cwStore.getState());
    w.__cwOpenTerminal(tmux);
  }, { tmux: PANE, cwd: TEST_PROJECT });
  const term = page.locator('[data-win-id][data-view="terminal"]').first();
  await term.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  await expect(term.locator('.xterm-rows, canvas').first()).toBeVisible();
  await page.waitForTimeout(1200);
  await term.locator('.xterm').click();
  await page.waitForTimeout(300);
  return page;
}
const setCtrlV = (page: Page, v: 'paste' | 'key') => page.evaluate(async (val) => {
  const r = await fetch('/api/me', { credentials: 'same-origin' });
  const { csrf } = await r.json() as { csrf: string };
  const p = await fetch('/api/settings', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ terminalCtrlV: val }) });
  if (!p.ok) throw new Error(`settings: ${p.status}`);
  const w = window as unknown as { __cwStore: { getState(): { loadSettings?: () => Promise<void>; settings: unknown }; setState(s: unknown): void } };
  w.__cwStore.setState({ settings: await p.json() });
}, v);
const clip = (page: Page, text: string) => page.evaluate((t) => navigator.clipboard.writeText(t), text);

test('Ctrl+V pastes the clipboard once, bracketed, at the waiting prompt; Ctrl+Shift+V pastes once too', async ({ browser }) => {
  const page = await open(browser);
  await setCtrlV(page, 'paste');
  const before = got();
  await clip(page, 'login-code-ABC_123#x');
  await page.keyboard.press('Control+V');
  await expect.poll(() => got().slice(before.length), { timeout: 10_000 }).toBe(BP('login-code-ABC_123#x'));
  await page.waitForTimeout(800); // a second paste would have come by now
  expect(got().slice(before.length)).toBe(BP('login-code-ABC_123#x'));

  const mid = got();
  await clip(page, 'second');
  await page.keyboard.press('Control+Shift+V');
  await expect.poll(() => got().slice(mid.length), { timeout: 10_000 }).toBe(BP('second'));
  await page.waitForTimeout(800);
  expect(got().slice(mid.length)).toBe(BP('second'));
  await page.context().close();
});

// A picture on the clipboard: uploaded once and its path pasted, with either key. Chrome's own Ctrl+Shift+V is "paste as
// plain text" (its paste event has no picture), so the Terminal window stops it and reads the clipboard itself.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
for (const combo of ['Control+Shift+V', 'Control+V'] as const) {
  test(`${combo.replace('Control', 'Ctrl')} with a picture on the clipboard uploads it once and pastes its path`, async ({ browser }) => {
    const page = await open(browser);
    await setCtrlV(page, 'paste');
    const uploads: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/sessions\/[^/]+\/upload$/.test(r.url())) uploads.push(r.url()); });
    await page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bin], { type: 'image/png' }) })]);
    }, PNG);
    const before = got();
    const answer = page.waitForResponse((r) => /\/upload$/.test(r.url()));
    await page.keyboard.press(combo);
    const res = await answer;
    expect(res.ok()).toBe(true);
    const saved = ((await res.json()) as { path: string }).path;
    expect(saved).toMatch(/\.png$/);
    await expect.poll(() => got().slice(before.length), { timeout: 10_000 }).toBe(BP(`${saved} `));
    await page.waitForTimeout(800); // a second upload or paste would have come by now
    expect(uploads).toHaveLength(1);
    expect(got().slice(before.length)).toBe(BP(`${saved} `));
    await page.context().close();
  });
}

test('Send to the program: Ctrl+V goes to the program as the key (byte 16); Ctrl+Shift+V still pastes', async ({ browser }) => {
  const page = await open(browser);
  await setCtrlV(page, 'key');
  const before = got();
  await clip(page, 'not-pasted');
  await page.keyboard.press('Control+V');
  await expect.poll(() => got().slice(before.length), { timeout: 10_000 }).toBe('16');
  await page.waitForTimeout(800);
  expect(got().slice(before.length)).toBe('16');
  const mid = got();
  await clip(page, 'still-pastes');
  await page.keyboard.press('Control+Shift+V');
  await expect.poll(() => got().slice(mid.length), { timeout: 10_000 }).toBe(BP('still-pastes'));
  await setCtrlV(page, 'paste'); // back to the default for the copy
  await page.context().close();
});

test('the sign-in helper: Open sign-in page has the whole address; Send puts the code into the waiting prompt; the code is kept nowhere', async ({ browser }) => {
  test.skip(process.env.CW_STAND_IN !== '1', 'Needs the copy started with e2e/stand-in-bin on its PATH; see the comment at the top.');
  const page = await open(browser);
  // Settings › Claude accounts › Sign in on the first account, as the owner does it: its session opens in its own tab with
  // the Terminal window.
  const signinPost = page.waitForResponse((res) => /\/api\/accounts\/1\/signin$/.test(res.url()));
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const card = page.locator('section[data-card="accounts"]');
  await card.locator('[data-account="1"]').getByRole('button', { name: /^Sign in to / }).click();
  const tmux = ((await (await signinPost).json()) as { tmux: string }).tmux;
  try {
    const screenOf = () => tm('capture-pane', '-p', '-J', '-t', `=${tmux}:`);
    await expect.poll(screenOf, { timeout: 20_000 }).toContain('Paste code here if prompted >');
    const win = page.locator(`[data-win-id][data-view="terminal"]:has(.terminal-panel[data-tmux="${tmux}"])`).first();
    const bar = win.getByTestId('signin-helper');
    await expect(bar).toBeVisible({ timeout: 20_000 });
    const href = await bar.getByTestId('signin-open').getAttribute('href');
    const address = fs.readFileSync(path.join(HERE, 'stand-in-bin', 'claude'), 'utf8').match(/const ADDRESS = '([^']+)'/)![1];
    expect(href).toBe(address); // joined from its screen lines, every piece
    expect(tm('capture-pane', '-p', '-t', `=${tmux}:`).split('\n').some((l) => l.includes(address))).toBe(false); // it really was over several lines
    const code = `TEST-code_${RUN}-x9`;
    await bar.getByTestId('signin-code').fill(code);
    // The picture for Help (accounts topic): a crop of the Terminal window with the bar.
    if (process.env.CW_SHOTS === '1') {
      const m = await markUp(page, [
        { target: bar.getByTestId('signin-open'), n: 1, shape: 'box', at: 'top-right' },
        { target: bar.locator('.term-signin-code'), n: 2, shape: 'box', at: 'bottom-left' }, // the label too: a box round the input alone covered its last letter
        { target: bar.getByTestId('signin-paste'), n: 2, shape: 'box', at: 'bottom-left' },
        { target: bar.getByTestId('signin-send'), n: 3, shape: 'box', at: 'bottom-right' },
      ], { within: win });
      try { await page.screenshot({ path: shot('v2-accounts-signin-helper.png'), clip: await clipAroundMarks(m, win, [win.locator('.term-zoom')], 12) }); } finally { await m.clear(); }
    }
    await bar.getByTestId('signin-send').click();
    await expect.poll(screenOf, { timeout: 15_000 }).toContain(`STAND-IN GOT ${hex(code)}`);
    await expect(win.getByTestId('signin-helper')).toHaveCount(0, { timeout: 10_000 }); // the prompt is gone: so is the bar
    // The code is kept nowhere: not in the copy's data folder (database, logs, state) nor in its log.
    const roots = [process.env.CODEWORKS_DATA_DIR!, `${process.env.CODEWORKS_DATA_DIR}-state`, process.env.CW_COPY_LOG].filter((x): x is string => !!x && fs.existsSync(x));
    const files: string[] = [];
    const walk = (p: string) => { const st = fs.statSync(p); if (st.isDirectory()) { for (const e of fs.readdirSync(p)) if (e !== 'browser-profile') walk(path.join(p, e)); } else if (st.size < 64 * 1024 * 1024) files.push(p); };
    roots.forEach(walk);
    expect(files.length).toBeGreaterThan(2);
    for (const f of files) expect(fs.readFileSync(f).includes(Buffer.from(code)), f).toBe(false);
  } finally { await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE').catch(() => undefined); await page.context().close(); }
});
