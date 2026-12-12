import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { resetLayout, openWorksheet, addWindow, sizeFloat, marked, endSession, apiPost, TEST_PROJECT, login } from './marks-kit-b';
import { CLEAN_COPY } from './helpers';

// The category filter and Work required sort in a real browser: a list of 117 long ideas, the file's bytes
// checked after every pick, moves off in filtered views, what is remembered, narrow windows at the tablet's size, and how
// quick it is; then the Help pictures, on a short made-up list (single-window crops of the test project).
// NEVER against the live CodeWorks: only against a test copy (own data folder, port and tmux socket), with a project folder
// of its own and a stand-in `claude` on PATH (a script that never starts Claude):
//
//   CW_COPY=ideas-filter CW_URL=http://localhost:7900 CODEWORKS_DATA_DIR=~/cw-ideas-test/data CODEWORKS_TMUX_SOCKET=cwideastest \
//   CW_TEST_PROJECT=~/cw-ideas-test/projects/test npx playwright test -c e2e/playwright.config.ts v2-ideas-filter
test.skip(process.env.CW_COPY !== 'ideas-filter' || !/^http:\/\/localhost:\d+/.test(process.env.CW_URL ?? ''),
  'Run only against a test copy (CW_COPY=ideas-filter, CW_URL=http://localhost:<port>).');
// A scratch project: inside the test copy's cw-ideas-test folder, or, on a sealed copy of the clean package (CLEAN_COPY, a
// made-up home of its own), under /home/sam/projects/.
const SCRATCH = TEST_PROJECT.includes('/cw-ideas-test/') || (CLEAN_COPY && TEST_PROJECT.startsWith('/home/sam/projects/'));
test.skip(!SCRATCH, 'CW_TEST_PROJECT must be a scratch folder (inside the test copy\'s cw-ideas-test folder, or, on a sealed clean copy, under /home/sam/projects/): this spec writes and deletes the project\'s ideas.md.');
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

const NAME = 'Ideas filter copy';
const FILE = path.join(TEST_PROJECT, '.codeworks', 'ideas.md');
/** A large tablet held sideways and upright, in CSS pixels. */
const TABLET = { width: 1848, height: 1200 };
const CATS = ['Safety', 'Engineering', 'Education', 'Sessions and cost', 'Server', 'Add-ons', 'Strategy'];
const para = 'What it is: a long entry as long as the real full write-ups, with its pros, cons, steps to build and rule checks, one line after another, so the list is as heavy as the real thing. ';

/** 117 ideas in seven categories, a few with no category or no hours, each about as long as the real list's. */
function bigList(): string {
  const out = ['# Future ideas', ''];
  for (let i = 1; i <= 117; i++) {
    const title = i % 13 === 0 ? `Plain idea ${i}` : `${CATS[i % 7]} · ${i}. Idea number ${i}`;
    const size = i % 11 === 0 ? 'medium' : `about ${(i * 7) % 40 + 1}-${(i * 7) % 40 + 5} hours (Claude)`;
    out.push(`## ${title}`, `_Added 2026-10-31 by the owner · ${size}_`, '', para.repeat(60), '');
  }
  return out.join('\n');
}

const SMALL = [
  '# Future ideas', '',
  '## Safety · 4. Hard fuel stop', '_Added 2026-10-31 by Sam · about 6-10 hours (Claude)_', '', 'Stop a session before it runs out of usage.', '',
  '## Education · 9. Class setup', '_Added 2026-10-31 by Sam · about 12-16 hours (Claude)_', '', 'Set up a class of students in one go.', '',
  '## Safety · 12. Key check', '_Added 2026-10-31 by Sam · about 2 hours_', '', 'Warn before a key lands in a commit.', '',
  '## Engineering · 15. Own-copy sessions', '_Added 2026-10-31 by Sam · about 20-30 hours (Claude)_', '', 'Each session in a copy of its own.', '',
  '## Tidy the old notes', '_Added 2026-10-31 by Sam · small_', '', 'No category and no hours.', '',
  '## Safety · 21. Session limits', '_Added 2026-10-31 by Sam · a day_', '', 'A limit per session.', '',
  '',
].join('\n');

const sha = () => crypto.createHash('sha256').update(fs.readFileSync(FILE)).digest('hex');
const pick = (win: Locator, testid: string, label: string) => win.getByTestId(testid).selectOption({ label });
const titles = (win: Locator, sel: string) => win.locator(sel).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.title ?? ''));

let tmux = '';
let page: Page;

/** Nothing sticks out of the window, sideways. */
async function fits(win: Locator, what: string) {
  const r = await win.evaluate((el) => {
    const box = (el.closest('[data-win-id]') ?? el).getBoundingClientRect(); // the window's own edges, not its content's
    const out = [...el.querySelectorAll<HTMLElement>('select, button, [data-testid="ideas-count"]')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > box.right + 1 || b.left < box.left - 1); }).map((e) => e.getAttribute('aria-label') ?? e.textContent);
    return { over: Math.max(0, Math.round(el.getBoundingClientRect().right - box.right)), out };
  });
  expect(r, what).toEqual({ over: 0, out: [] });
}

test.beforeAll(() => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, bigList()); });
test.afterAll(async () => {
  if (page) { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); await page.context().close(); }
  fs.rmSync(FILE, { force: true });
  fs.rmSync(path.join(TEST_PROJECT, '.codeworks', 'ideas-history'), { recursive: true, force: true });
});

test('setup: a stand-in session in the copy\'s project', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: TABLET, screen: TABLET, ignoreHTTPSErrors: true, baseURL: process.env.CW_URL });
  page = await ctx.newPage();
  await login(page);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmux = String(r.json.tmux);
  await openWorksheet(page, NAME);
});

test('Future ideas: 117 long ideas, filtered and sorted, leave the file alone and block moves', async () => {
  const frame = await addWindow(page, 'Future ideas', 'ideas');
  await sizeFloat(page, frame, 760, 900, { left: 200, top: 60 });
  const win = page.getByTestId('future-ideas');
  const rows = win.locator('[data-testid="idea"][data-group="mine"]');
  await expect(rows).toHaveCount(117);
  const before = sha();
  const writes: string[] = [];
  const onReq = (r: { method(): string; url(): string }) => { if (r.method() !== 'GET' && /\/api\/ideas/.test(r.url())) writes.push(r.url()); };
  page.on('request', onReq);

  const options = await win.getByTestId('ideas-category').locator('option').allTextContents();
  expect(options[0]).toBe('All categories (117)');
  expect(options).toHaveLength(9);
  expect(options[8]).toBe('No category (9)');
  expect(options.slice(1, 8).map((o) => o.replace(/ \(\d+\)$/, '')).sort()).toEqual([...CATS].sort());

  // Moves are there in the plain view, and gone in every other one, with the reason.
  await expect(win.locator('button[data-move]')).toHaveCount(234);
  await pick(win, 'ideas-category', options[1]);
  const safety = Number(/\((\d+)\)/.exec(options[1])![1]);
  await expect(rows).toHaveCount(safety);
  await expect(win.locator('button[data-move]')).toHaveCount(0);
  await expect(win.getByTestId('ideas-moves-off')).toContainText('Move up and Move down are off in this view');

  await pick(win, 'ideas-sort', 'Work required, smallest first');
  const hours = await rows.locator('[data-testid="idea-note"]').allTextContents();
  const nums = hours.map((n) => /about (\d+)-(\d+) hours/.exec(n)).map((m) => (m ? (Number(m[1]) + Number(m[2])) / 2 : Infinity));
  expect(nums).toEqual([...nums].sort((a, b) => a - b));
  expect(nums[nums.length - 1]).toBe(Infinity); // those with no hours are last

  await pick(win, 'ideas-category', 'No category (9)');
  await expect(rows).toHaveCount(9);
  await win.getByRole('button', { name: 'Show My order' }).click();
  await expect(rows).toHaveCount(117);
  await expect(win.locator('button[data-move]')).toHaveCount(234);

  await page.waitForTimeout(5500); // past the window's own file check
  expect(sha()).toBe(before);
  expect(writes).toEqual([]);
  page.off('request', onReq);
});

test('Future ideas: quick with 117 long ideas, and remembered after a reload', async () => {
  const win = page.getByTestId('future-ideas');
  const rows = win.locator('[data-testid="idea"][data-group="mine"]');
  // From the pick to the list drawn, in the browser.
  const timed = (label: string, count: number) => win.evaluate(async (el, a) => {
    const sel = el.querySelector<HTMLSelectElement>('[data-testid="ideas-category"]')!;
    const opt = [...sel.options].find((o) => o.textContent === a.label)!;
    const t0 = performance.now();
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    while (el.querySelectorAll('[data-testid="idea"][data-group="mine"]').length !== a.count) await new Promise((r) => setTimeout(r, 1));
    await new Promise((r) => requestAnimationFrame(r));
    return performance.now() - t0;
  }, { label, count });
  const options = await win.getByTestId('ideas-category').locator('option').allTextContents();
  const n = Number(/\((\d+)\)/.exec(options[2])![1]);
  const narrow = await timed(options[2], n);
  const wide = await timed(options[0], 117);
  console.log(`[ideas-filter] to ${n} ideas: ${narrow.toFixed(0)} ms; back to 117: ${wide.toFixed(0)} ms`);
  expect(narrow).toBeLessThan(400);
  expect(wide).toBeLessThan(800);

  await pick(win, 'ideas-category', options[2]);
  await pick(win, 'ideas-sort', 'Work required, smallest first');
  await expect(rows).toHaveCount(n);
  await page.waitForTimeout(1200); // the layout saves itself 800 ms after a change
  await page.reload();
  const again = page.getByTestId('future-ideas');
  await expect(again.locator('[data-testid="idea"][data-group="mine"]')).toHaveCount(n, { timeout: 20_000 });
  await expect(again.getByTestId('ideas-sort')).toHaveValue('work');
  await again.getByRole('button', { name: 'Show My order' }).click();
});

test('Future ideas fits at every window width the tablet can give it', async () => {
  const frame = page.locator('[data-win-id][data-view="ideas"]');
  const win = page.getByTestId('future-ideas');
  await pick(win, 'ideas-category', (await win.getByTestId('ideas-category').locator('option').allTextContents())[1]);
  for (const w of [1000, 760, 560, 420, 360]) { // below about 353 px the window's own header sets the width of every kind of window
    await sizeFloat(page, frame, w, 800, { left: 100, top: 60 });
    await fits(win, `${w} px wide`);
    await expect(win.getByTestId('ideas-category')).toBeVisible();
    await expect(win.getByTestId('ideas-sort')).toBeVisible();
    // The top of the window doesn't eat the list: at this height an idea still shows.
    await expect(win.locator('[data-testid="idea"]').first()).toBeInViewport();
  }
  await pick(win, 'ideas-category', (await win.getByTestId('ideas-category').locator('option').allTextContents())[0]);
});

test('Plan window: the Idea column filters and sorts 117 ideas, moves are off, the file stays, and it fits', async () => {
  const fi = page.locator('[data-win-id][data-view="ideas"]');
  await sizeFloat(page, fi, 400, 200, { left: 1400, top: 800 });
  const frame = await addWindow(page, 'Plan', 'plan');
  await sizeFloat(page, frame, 1500, 1000, { left: 40, top: 40 });
  const win = page.getByTestId('plan-window');
  const col = win.locator('[data-testid="plan-column"][data-column="idea"]');
  const cards = col.locator('[data-testid="plan-card"]');
  await expect(cards).toHaveCount(117);
  const before = sha();
  // The two lists stay a small row above the cards, not a block that pushes them down.
  expect((await col.getByTestId('ideas-picks').boundingBox())!.height).toBeLessThan(90);
  const options = await col.getByTestId('ideas-category').locator('option').allTextContents();
  const n = Number(/\((\d+)\)/.exec(options[1])![1]);

  const t0 = await col.evaluate(async (el, a) => {
    const sel = el.querySelector<HTMLSelectElement>('[data-testid="ideas-category"]')!;
    const opt = [...sel.options].find((o) => o.textContent === a.label)!;
    const t = performance.now();
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    while (el.querySelectorAll('[data-testid="plan-card"]').length !== a.n) await new Promise((r) => setTimeout(r, 1));
    await new Promise((r) => requestAnimationFrame(r));
    return performance.now() - t;
  }, { label: options[1], n });
  console.log(`[ideas-filter] Plan, to ${n} cards: ${t0.toFixed(0)} ms`);
  expect(t0).toBeLessThan(800);
  await expect(col.getByTestId('plan-moves-off')).toBeVisible();

  // Move up and Move down are off in the card's menu, and dragging within the column sends nothing.
  await cards.first().getByTestId('plan-card-menu').click();
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('menuitem', { name: 'Move down' })).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  const first = await titles(col, '[data-testid="plan-card"]');
  await cards.nth(0).dragTo(cards.nth(2));
  await page.waitForTimeout(500);
  expect(await titles(col, '[data-testid="plan-card"]')).toEqual(first);
  expect(sha()).toBe(before);

  await pick(col, 'ideas-sort', 'Work required, smallest first');
  await expect(cards).toHaveCount(n);
  for (const w of [1500, 1000, 760, 500, 360]) {
    await sizeFloat(page, frame, w, 900, { left: 40, top: 40 });
    await fits(win, `Plan ${w} px wide`);
    await expect(col.getByTestId('ideas-category')).toBeVisible();
  }
  await sizeFloat(page, frame, 1500, 1000, { left: 40, top: 40 });
  await pick(col, 'ideas-category', options[0]);
  await pick(col, 'ideas-sort', 'My order');
  await expect(cards).toHaveCount(117);
  expect(sha()).toBe(before);
});

test('the Help pictures, on a short list', async () => {
  fs.writeFileSync(FILE, SMALL);
  const planFrame = page.locator('[data-win-id][data-view="plan"]');
  // Run on its own (--grep), the Plan window the test before opens isn't there yet.
  if (!(await planFrame.count())) await sizeFloat(page, await addWindow(page, 'Plan', 'plan'), 1500, 1000, { left: 40, top: 40 });
  const plan = page.getByTestId('plan-window');
  const col = plan.locator('[data-testid="plan-column"][data-column="idea"]');
  await expect(col.locator('[data-testid="plan-card"]')).toHaveCount(6, { timeout: 15_000 });
  await pick(col, 'ideas-category', 'Safety (3)');
  await pick(col, 'ideas-sort', 'Work required, smallest first');
  await expect(col.getByTestId('plan-moves-off')).toBeVisible();
  await page.mouse.move(5, 5);
  await marked(page, planFrame, 'v2-plan-step-idea-filter.png', [
    { target: col.getByTestId('ideas-picks'), n: 1, label: 'category and sort', shape: 'box', at: 'top-right' },
    { target: col.getByTestId('plan-moves-off'), n: 2, label: 'why moves are off', shape: 'box', at: 'bottom-right' },
  ], [col], 4);
  await pick(col, 'ideas-category', 'All categories (6)');
  await pick(col, 'ideas-sort', 'My order');
  await planFrame.evaluate((el) => { (el.closest('[data-testid="float-window"]') as HTMLElement).style.display = 'none'; });

  const frame = page.locator('[data-win-id][data-view="ideas"]');
  await sizeFloat(page, frame, 760, 560, { left: 300, top: 100 });
  const win = page.getByTestId('future-ideas');
  await expect(win.locator('[data-testid="idea"]')).toHaveCount(6, { timeout: 15_000 });
  await win.getByTestId('ideas-message').getByRole('button', { name: 'Dismiss' }).click();
  await pick(win, 'ideas-category', 'Safety (3)');
  await expect(win.locator('[data-testid="idea"]')).toHaveCount(3);
  await marked(page, frame, 'v2-ideas-step-filter.png', [
    { target: win.getByTestId('ideas-category'), n: 9, shape: 'box', at: 'bottom-right' },
    { target: win.locator('[data-testid="idea"]').first(), n: 9, label: 'only that category, numbered by place', shape: 'box', at: 'top-right', inside: true },
    { target: win.getByTestId('ideas-moves-off'), n: 9, shape: 'box', at: 'top-right', inside: true },
  ], [frame], 4);
  await pick(win, 'ideas-category', 'All categories (6)');
  await pick(win, 'ideas-sort', 'Work required, smallest first');
  await expect(win.locator('[data-testid="idea"]').first()).toHaveAttribute('data-title', 'Safety · 12. Key check');
  await marked(page, frame, 'v2-ideas-step-sort.png', [
    { target: win.getByTestId('ideas-sort'), n: 10, shape: 'box', at: 'bottom-right' },
    { target: win.locator('[data-testid="idea"]').first(), n: 10, label: 'smallest first, read from its size', shape: 'box', at: 'top-right', inside: true },
  ], [frame], 4);
  await win.getByRole('button', { name: 'Show My order' }).click();
  await win.getByRole('button', { name: 'Add idea' }).click();
  const d = page.getByRole('dialog', { name: 'Add idea' });
  await d.getByRole('textbox', { name: 'Idea title' }).fill('Backup check');
  await d.getByTestId('idea-category').selectOption({ label: 'Safety' });
  await page.waitForTimeout(700); // the dialog's opening animation
  await marked(page, page.locator('body'), 'v2-ideas-step-category.png', [
    { target: d.getByRole('textbox', { name: 'Idea title' }), n: 11, label: 'written into the title', shape: 'box', at: 'top-right' },
    { target: d.getByTestId('idea-category'), n: 11, label: 'Category', shape: 'box', at: 'bottom-right' },
  ], [d], 4, 0);
  await d.getByRole('button', { name: 'Cancel' }).click();
});
