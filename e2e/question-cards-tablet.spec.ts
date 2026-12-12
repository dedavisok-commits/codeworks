import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { apiPost, login, TEST_PROJECT, TMUX_SOCKET } from './helpers';
import { endSession, resetLayout } from './marks-kit-a';

// The question cards on a large tablet (about 1480 x 924 in the page), on-screen touch only: every press here is a tap. With the keyboard up the page is shrunk, as Chrome does for index.html's
// interactive-widget=resizes-content. Each known dead end of the question cards has a test here.
//
// NEVER against the live CodeWorks: only a test copy (own port, data folder, tmux socket and logs folder) whose `claude` is
// server/test/helpers/questionStandIn.ts, which asks when a file tells it to. It writes Claude's log but sends no hooks.
//
//   mkdir -p $C/bin; printf '#!/bin/sh\nexec <repo>/node_modules/.bin/tsx <repo>/server/test/helpers/questionStandIn.ts "$@"\n' > $C/bin/claude; chmod +x $C/bin/claude
//   cd server && PATH=$C/bin:$PATH CW_FAKE_DIR=$C/ask CODEWORKS_PORT=7890 CODEWORKS_PREVIEW_PORT=7891 CODEWORKS_DATA_DIR=$C/data \
//     CODEWORKS_TMUX_SOCKET=cwtest-cards CODEWORKS_TRANSCRIPTS_DIR=$C/projects npx tsx src/index.ts
//   CW_COPY=cards CW_URL=http://localhost:7890 CW_FAKE_DIR=$C/ask CODEWORKS_DATA_DIR=$C/data CODEWORKS_TMUX_SOCKET=cwtest-cards \
//     CODEWORKS_TRANSCRIPTS_DIR=$C/projects npx playwright test -c e2e/playwright.config.ts question-cards-tablet
test.skip(process.env.CW_COPY !== 'cards', 'Runs only against a test copy with the stand-in Claude; see the comment at the top.');
test.setTimeout(120_000);

const FAKE = process.env.CW_FAKE_DIR ?? '';
const TABLET = { width: 1480, height: 924 };
/** An on-screen keyboard takes about 40% of the screen in landscape. */
const KEYBOARD_UP = { width: 1480, height: 554 };
const opts = (...l: string[]) => l.map((label) => ({ label, description: `About ${label}` }));
const COLOR = { question: 'Which color do you prefer?', header: 'Color', options: opts('Red', 'Green', 'Blue') };
const SIDES = { question: 'Which sides do you want?', header: 'Sides', options: opts('Fries', 'Salad', 'Soup'), multiSelect: true };
const NAMES = { question: 'What should the new page be called?', header: 'Name', options: opts('Home', 'Start') };
const MANY = { question: 'Which of these eight options is the right one for the page?', header: 'Pick', options: opts('First option', 'Second option', 'Third option', 'Fourth option', 'Fifth option', 'Sixth option', 'Seventh option', 'Eighth option') };

let n = 0;
const tmuxSize = (name: string) => execFileSync('tmux', ['-L', TMUX_SOCKET, 'display-message', '-p', '-t', `=${name}:`, '#{window_width} #{window_height}'], { encoding: 'utf8' }).trim();
const tmuxScreen = (name: string) => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-t', `=${name}:`], { encoding: 'utf8' });
const resizeTmux = (name: string, cols: number, rows: number) => execFileSync('tmux', ['-L', TMUX_SOCKET, 'resize-window', '-t', `=${name}:`, '-x', String(cols), '-y', String(rows)]);
const askFor = (id: string, what: Record<string, unknown>) => fs.writeFileSync(path.join(FAKE, `${id}.json`), JSON.stringify({ tool: `toolu_${++n}`, ...what }));

async function tablet(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: TABLET, screen: TABLET, deviceScaleFactor: 2, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  // Headless Chrome doesn't always show xterm's WebGL canvas in a picture: the plain renderer draws text this spec can read.
  await page.addInitScript(() => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, t: string, ...a: unknown[]) { return t === 'webgl2' ? null : (real as (...x: unknown[]) => unknown).call(this, t, ...a); } as typeof real; });
  await login(page);
  return page;
}

async function start(page: Page, layout: unknown, convShows = true, touch = true): Promise<{ tmux: string; id: string }> {
  const press = (l: Locator) => (touch ? l.tap() : l.click());
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout }, 'PUT');
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: `cards ${Date.now().toString(36)}` });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const tmux = r.json.tmux as string, id = r.json.sessionId as string;
  await expect.poll(() => tmuxScreen(tmux), { timeout: 20_000 }).toMatch(/manual mode on/);
  await page.reload();
  await press(page.getByRole('button', { name: 'Home', exact: true }));
  const row = page.locator('tr', { hasText: 'cards ' }).first();
  await expect.poll(async () => { await press(page.getByRole('button', { name: 'Refresh', exact: true })); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await press(row.getByRole('button', { name: 'Open', exact: true }));
  if (convShows) await expect(conv(page)).toBeVisible({ timeout: 20_000 });
  else await expect(page.getByTestId('group-tab').first()).toBeVisible({ timeout: 20_000 });
  return { tmux, id };
}

const conv = (page: Page) => page.locator('[data-win-id][data-view="conversation"]').first();
const TWO_COLUMNS = { cols: [
  { id: 'c1', size: 55, windows: [{ id: 'w1', view: 'conversation', size: 100, scale: 1 }] },
  { id: 'c2', size: 45, windows: [{ id: 'w2', view: 'terminal', size: 100, scale: 1 }] },
] };
/** Two windows over each other: the Conversation window gets half the height, as a standard layout's smaller spot does. */
const STACKED = { cols: [
  { id: 'c1', size: 50, windows: [{ id: 'w1', view: 'conversation', size: 55, scale: 1 }, { id: 'w3', view: 'todo', size: 45, scale: 1 }] },
  { id: 'c2', size: 50, windows: [{ id: 'w2', view: 'terminal', size: 100, scale: 1 }] },
] };
const TABBED = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'w2', view: 'terminal', size: 100, scale: 1, tabs: [{ id: 'w1', view: 'conversation', scale: 1 }], front: 'w2' }] }] };

/** Wholly inside the page and inside its window: what the owner can see with the keyboard up. */
async function onScreen(page: Page, what: Locator, within: Locator) {
  const b = (await what.boundingBox())!, w = (await within.boundingBox())!, v = page.viewportSize()!;
  expect(b.y, 'top on the page').toBeGreaterThanOrEqual(0);
  expect(b.y + b.height, 'bottom on the page').toBeLessThanOrEqual(v.height);
  expect(b.y, 'top in its window').toBeGreaterThanOrEqual(w.y - 1);
  expect(b.y + b.height, 'bottom in its window').toBeLessThanOrEqual(w.y + w.height + 1);
}
/** Nothing else covers its middle: a tap there lands on it. */
async function notCovered(what: Locator) {
  expect(await what.evaluate((el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (el === at || el.contains(at)); })).toBe(true);
}

let page: Page;
let s: { tmux: string; id: string };
test.afterEach(async () => {
  if (s) { await endSession(page, s.tmux).catch(() => undefined); }
  if (page) { await resetLayout(page).catch(() => undefined); await page.context().close(); }
});

const card = (p: Page) => conv(p).getByTestId('question-card');
const cardBar = (p: Page) => conv(p).getByTestId('card-bar');
const said = () => { try { return fs.readFileSync(path.join(FAKE, `${s.id}.said`), 'utf8'); } catch { return ''; } };
const answered = (word: RegExp | string) => expect.poll(said, { timeout: 15_000 }).toMatch(word);

for (const [name, layout] of [['two columns', TWO_COLUMNS], ['a smaller spot', STACKED], ['the standard layout', null], ['Classic 4 × 2', 'classic']] as const) {
  test(`keyboard up, ${name}: the question, its options and Send stay on screen, and a tap answers it`, async ({ browser }) => {
    page = await tablet(browser);
    s = await start(page, layout === 'classic' ? null : layout);
    if (layout === 'classic') {
      await page.getByRole('button', { name: 'Layout', exact: true }).tap();
      await page.getByRole('button', { name: 'Classic 4 × 2' }).tap();
      await expect(page.locator('[data-dock-id]')).toHaveCount(8, { timeout: 20_000 });
      // A narrow Terminal window: every key still in reach, on a second row.
      const b = (await page.getByTestId('term-keyboard').boundingBox())!, w = (await page.locator('[data-win-id][data-view="terminal"]').first().boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(w.x + w.width);
    }
    askFor(s.id, { questions: [COLOR, SIDES, NAMES] });
    await expect(card(page)).toBeVisible({ timeout: 15_000 });
    await expect(card(page).getByRole('radio', { name: /Red/ })).toBeEnabled({ timeout: 10_000 });
    await card(page).getByLabel(`Type something else for: ${COLOR.question}`).tap(); // a keyboard opens for a box
    await page.setViewportSize(KEYBOARD_UP);
    await page.waitForTimeout(500);
    await expect(conv(page).locator('[data-short="true"]')).toHaveCount(1);
    await expect(page.locator('header.cw-titlebar')).toBeHidden(); // the page's own bars step aside
    // The window is short, so it gives its room to the list: no meters, the tools folded, at most one line of message box.
    await expect(conv(page).getByTestId('composer-tools')).toBeHidden();
    // The box being typed in, always; the small spots have no room for its question above it as well, which is a scroll away.
    await onScreen(page, card(page).getByLabel(`Type something else for: ${COLOR.question}`), conv(page));
    await onScreen(page, cardBar(page), conv(page));
    await notCovered(cardBar(page).getByRole('button', { name: 'Send answers' }));
    await card(page).getByRole('radio', { name: /Green/ }).tap();
    await card(page).getByRole('checkbox', { name: /Salad/ }).scrollIntoViewIfNeeded();
    await card(page).getByRole('checkbox', { name: /Salad/ }).tap();
    // Typing in the last box: it is brought to the middle of the list, with Send still under it.
    const box = card(page).getByLabel(`Type something else for: ${NAMES.question}`);
    await box.tap();
    await box.fill('My page');
    await onScreen(page, box, conv(page));
    await onScreen(page, cardBar(page), conv(page));
    await cardBar(page).getByRole('button', { name: 'Send answers' }).tap();
    await answered(/Thanks: Green \/ Salad \/ My page/);
  });
}

test('on a desktop with a mouse: no key strip, and a click on the card answers', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 2560, height: 1300 }, ignoreHTTPSErrors: true });
  page = await ctx.newPage();
  await login(page);
  s = await start(page, TWO_COLUMNS, true, false);
  askFor(s.id, { questions: [COLOR] });
  await expect(card(page).getByRole('radio', { name: /Green/ })).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByTestId('term-keys')).toHaveCount(0);
  await expect(conv(page).locator('[data-short="true"]')).toHaveCount(0);
  await expect(page.locator('header.cw-titlebar')).toBeVisible();
  await card(page).getByRole('radio', { name: /Green/ }).click();
  await answered(/Thanks: Green/);
});

test('keyboard down: the window is back to normal', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  await expect(conv(page).locator('[data-short="true"]')).toHaveCount(0);
  await expect(conv(page).getByTestId('composer-tools')).toBeVisible();
  await page.setViewportSize({ width: 1480, height: 300 });
  await expect(conv(page).locator('[data-short="true"]')).toHaveCount(1);
  await conv(page).getByTestId('composer-tools-toggle').tap();
  await expect(conv(page).getByTestId('composer-tools')).toBeVisible();
  await page.setViewportSize(TABLET);
  await expect(conv(page).locator('[data-short="true"]')).toHaveCount(0);
});

test('dead end, the forgotten question: a reload that lost the event brings the card back with its buttons', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  askFor(s.id, { questions: [COLOR] });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(card(page)).toBeVisible({ timeout: 20_000 });
  await card(page).getByRole('radio', { name: /Blue/ }).tap();
  await answered(/Thanks: Blue/);
});

test('dead end, nothing but the screen: no event and no log, the card reads the question off the terminal', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  askFor(s.id, { questions: [COLOR], noLog: true });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  await card(page).getByRole('radio', { name: /Green/ }).tap();
  await answered(/Thanks: Green/);
});

test('dead end, the short terminal: a scrolled list keeps its buttons, the answer goes, and the size comes back', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  askFor(s.id, { questions: [MANY] });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('term-key-Up').tap(); // this terminal is in charge of the size: it is what the size goes back to
  await page.waitForTimeout(500);
  const before = tmuxSize(s.tmux);
  resizeTmux(s.tmux, 90, 14);
  await expect(conv(page).getByTestId('card-cutoff')).toBeVisible({ timeout: 8000 });
  const option = card(page).getByRole('radio', { name: /Sixth option/ });
  await expect(option).toBeEnabled();
  await option.tap();
  await answered(/Thanks: Sixth option/);
  await expect.poll(() => tmuxSize(s.tmux)).toBe(before);
});

test('dead end, the picker too tall for the terminal: its top gone, the card still answers', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  resizeTmux(s.tmux, 120, 9);
  askFor(s.id, { questions: [{ ...MANY, question: `${'A very long question that wraps over several rows of the terminal. '.repeat(6)}Which one?` }] });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  await card(page).getByRole('radio', { name: /Second option/ }).tap();
  await answered(/Thanks: Second option/);
});

test('dead end, a highlight moved in the Terminal window: the answer on the card still lands', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  askFor(s.id, { questions: [COLOR] });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  for (let k = 0; k < 3; k++) await page.getByTestId('term-key-Down').tap();
  await card(page).getByRole('radio', { name: /Green/ }).tap();
  await answered(/Thanks: Green/);
});

test('dead end, a question part-answered in the Terminal window: the card takes over from the step it is on, through the review', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  askFor(s.id, { questions: [COLOR, SIDES] });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('term-key-2').tap(); // Green, from the keys under the terminal
  await expect(conv(page).getByTestId('card-step')).toBeVisible({ timeout: 8000 });
  await card(page).getByRole('checkbox', { name: /Soup/ }).tap();
  await card(page).getByRole('button', { name: 'Send answer' }).tap();
  await expect(conv(page).getByTestId('card-review')).toContainText('Green', { timeout: 8000 });
  await conv(page).getByTestId('submit-review').tap();
  await answered(/Thanks: Green \/ Soup/);
});

test('dead end, a question nothing can read: what the terminal shows, and a Cancel that works', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  askFor(s.id, { garbled: true });
  await expect(conv(page).getByTestId('approval-deadend')).toBeVisible({ timeout: 15_000 });
  await expect(conv(page).getByTestId('approval-screen')).toContainText('Chat about this');
  await conv(page).getByTestId('cancel-question').tap();
  await answered(/You declined/);
  await expect(conv(page).getByTestId('approval-deadend')).toHaveCount(0, { timeout: 8000 });
});

test('the Terminal window on touch: keys answer, a tap brings up no keyboard, the Keyboard button does', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  const term = page.locator('[data-win-id][data-view="terminal"]').first();
  await expect(page.getByTestId('term-keys')).toBeVisible({ timeout: 15_000 });
  await onScreen(page, page.getByTestId('term-keyboard'), term); // the whole strip fits a window this size
  const b = (await page.getByTestId('term-keyboard').boundingBox())!, w = (await term.boundingBox())!;
  expect(b.x + b.width).toBeLessThanOrEqual(w.x + w.width);
  const ta = term.locator('textarea.xterm-helper-textarea');
  await expect(ta).toHaveAttribute('inputmode', 'none');
  await term.locator('.term-host').tap();
  await expect(ta).toHaveAttribute('inputmode', 'none');
  await page.getByTestId('term-keyboard').tap();
  await expect(ta).toHaveAttribute('inputmode', 'text');
  await expect(ta).toBeFocused();
  await page.getByTestId('term-keyboard').tap();
  await expect(ta).toHaveAttribute('inputmode', 'none');
  askFor(s.id, { questions: [COLOR] });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('term-key-3').tap();
  await answered(/Thanks: Blue/);
});

test('the keyboard opening over an open question does not shrink the session', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  await page.getByTestId('term-key-Esc').tap(); // real use: this terminal is in charge of the size
  await page.waitForTimeout(600);
  const before = tmuxSize(s.tmux);
  askFor(s.id, { questions: [COLOR] });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  await card(page).getByLabel(`Type something else for: ${COLOR.question}`).tap();
  await page.setViewportSize(KEYBOARD_UP);
  await page.waitForTimeout(1200);
  expect(tmuxSize(s.tmux)).toBe(before);
  // Drawn scaled to fit: the bottom of the question is in the window, not under the keyboard.
  const term = page.locator('[data-win-id][data-view="terminal"]').first();
  await expect(term.locator('.xterm-rows')).toContainText('Chat about this');
  await onScreen(page, term.locator('.xterm-rows').getByText('Chat about this'), term);
  await card(page).getByRole('radio', { name: /Red/ }).scrollIntoViewIfNeeded();
  await card(page).getByRole('radio', { name: /Red/ }).tap();
  await answered(/Thanks: Red/);
  // The question is gone with the keyboard still up: the session follows the window, as any refit does.
  await conv(page).locator('textarea').tap();
  await expect.poll(() => tmuxSize(s.tmux), { timeout: 8000 }).not.toBe(before);
  await page.setViewportSize(TABLET);
  await expect.poll(() => tmuxSize(s.tmux), { timeout: 8000 }).toBe(before);
});

test('a Conversation window in a tab behind the Terminal: a question lands on its card when the tab is shown', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TABBED, false);
  askFor(s.id, { questions: [MANY, COLOR, SIDES, NAMES] });
  await page.waitForTimeout(4000); // the hidden window's card has come, at height zero
  await page.setViewportSize(KEYBOARD_UP); // a short page, whatever made it short
  await page.getByTestId('group-tab').filter({ hasText: 'Conversation' }).tap();
  const c = page.locator('[data-view="conversation"]').first();
  const title = c.getByText('Claude has 4 questions for you');
  await expect(title).toBeVisible({ timeout: 8000 });
  await onScreen(page, title, c);
});

test('what the Conversation window keeps: the question and its answer, a failed step you can open, notices and compactions', async ({ browser }) => {
  page = await tablet(browser);
  s = await start(page, TWO_COLUMNS);
  const key = 'sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ';
  const when = () => new Date().toISOString();
  askFor(s.id, { questions: [COLOR], lines: [
    { type: 'assistant', message: { id: 'm1', model: 'claude-test', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bad', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }] }, timestamp: when() },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bad', content: `FAIL 3 tests\nAPI_KEY=${key}`, is_error: true }] }, timestamp: when() },
    { type: 'user', message: { role: 'user', content: '<task-notification>\n<status>completed</status>\n<summary>Agent "Fix the tests" finished</summary>\n<result>All fixed</result>\n</task-notification>' }, timestamp: when() },
    { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' }, timestamp: when() },
  ] });
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  await card(page).getByRole('radio', { name: /Red/ }).tap();
  await answered(/Thanks: Red/);
  await expect(conv(page).getByTestId('ask-answer')).toHaveText('You answered: Red', { timeout: 20_000 }); // no hooks here: the window's slow read of the log
  const failed = conv(page).locator('[data-testid="step-chip"][data-failed="true"]');
  await expect(failed).toContainText('Failed: Running: Run the tests');
  await failed.tap();
  await expect(conv(page).getByTestId('step-output')).toContainText('FAIL 3 tests');
  await expect(conv(page).getByTestId('step-output')).not.toContainText(key);
  await expect(conv(page).getByTestId('step-detail')).toContainText('npm test');
  await expect(conv(page).locator('[data-testid="notice-row"][data-kind="helper"]')).toContainText('Agent "Fix the tests" finished');
  await conv(page).getByTestId('notice-toggle').tap();
  await expect(conv(page).locator('[data-testid="notice-row"][data-kind="helper"]')).toContainText('All fixed');
  await expect(conv(page).locator('[data-testid="notice-row"][data-kind="compact"]')).toContainText('compacted the conversation here');
});

