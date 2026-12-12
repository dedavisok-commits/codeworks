import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures of the Conversation window for its Help walkthrough (web/src/help/topics/conversation.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. The message box, Send, the meters and the toolbar are the window's own
// UI and need nothing from Claude. The folded steps need one cheap turn (two file reads in the test project): when
// Claude doesn't fold them in time, that picture is left as it was and the test says so, rather than failing on what
// Claude chose to do. Every picture is a crop of the Conversation window only; each badge
// is the number of the walkthrough step it shows, or of the part in the topic's list it names.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `conversation marks ${RUN}`;
// The second read depends on the first (the page names its stylesheet), so they come one after the other, as two steps.
const PROMPT = 'Use the Read tool on demo/index.html. The page links one stylesheet: after that read, use the Read tool on '
  + 'that stylesheet (it is in the demo folder too). Write no text at all and use no other tool before both reads are done. '
  + 'Then reply with only the word: done';
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

/** A marked-up crop of the Conversation window (`frame`) around the marks and `also`. */
async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

/** Open the test session's worksheet from Home, in the standard 4×2 layout; returns its Conversation window. */
async function openWorksheet(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-win-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(conv.locator('textarea')).toBeVisible({ timeout: 20_000 });
  return conv;
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('the window\'s own parts: message box and Send, the meters, the toolbar', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openWorksheet(page);
  const box = conv.locator('textarea');
  const send = conv.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeVisible();

  // Walkthrough 2 and 3: the message box and Send.
  await marked(page, conv, 'v2-conv-step-box.png', [
    { target: box, n: 2, label: 'type your message here', shape: 'box', at: 'bottom-left', inside: true },
    { target: send, n: 3, label: 'Send (or Enter)' },
  ], [box, send, conv.getByRole('button', { name: /^Mode:/ }).first()]);

  // Walkthrough 8: the three meters at the top.
  const meter = conv.getByTestId('context-meter');
  await expect(meter).toBeVisible();
  // Each meter's block: its name, the bar and the line under it.
  const block = (title: string) => conv.getByText(title, { exact: true }).first().locator('xpath=../..');
  await marked(page, conv, 'v2-conv-step-meters.png', [
    { target: block('Current task'), n: 8, shape: 'box' },
    { target: block('Whole plan'), n: 8, shape: 'box' },
    { target: meter, n: 8, label: 'Context: click it for the details', shape: 'box' },
  ], [meter, conv.getByText('Conversation', { exact: true }).first()]);

  // The toolbar, numbered in the order the topic's list names its buttons.
  const tool = (name: RegExp) => conv.getByRole('button', { name }).first();
  const buttons = [/^Mode:/, /^Effort:/, /^Agent:/, /^Commands/, /^Snippets/, /^History/, /^Clipboard$/, /^Upload$/, /^Handoff$/, /^Error cleanup$/].map(tool);
  for (const b of buttons) await expect(b).toBeVisible();
  await marked(page, conv, 'v2-conv-toolbar.png', buttons.map((target, i) => ({ target, n: i + 1, shape: 'box' as const })), [box], 3);
  await page.context().close();
});

test('folded steps: two reads in a row fold into one row', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openWorksheet(page);
  await conv.locator('textarea').fill(PROMPT);
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conv.locator('textarea')).toHaveValue('');
  const fold = conv.getByTestId('step-fold').first();
  const reply = conv.getByRole('button', { name: 'Copy message' }).last();
  const folded = await expect.poll(async () => (await fold.count()) > 0 && (await reply.count()) > 0, { timeout: 150_000, intervals: [2000] }).toBe(true).then(() => true, () => false);
  if (!folded) {
    // What Claude did instead, for whoever reads the run: each message's role and its tools, no text.
    const shape = await page.evaluate(async (id) => {
      const r = await fetch(`/api/history/${id}`);
      const ms = r.ok ? ((await r.json()).messages ?? []) as Array<Record<string, unknown>> : [];
      return ms.slice(-8).map((m) => `${String(m.role)}: ${JSON.stringify(m.tools ?? m.toolUses ?? '').slice(0, 160)}`);
    }, sessionId);
    console.log(`[conversation marks] no folded row; the last messages:\n${shape.join('\n')}`);
  }
  test.skip(!folded, 'Claude did not do two steps in a row without words this time: v2-conv-step-fold.png is left as it was');
  const toggle = fold.getByTestId('step-fold-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(fold.getByTestId('step-fold-label')).toContainText(/\d+ steps:/);
  // Walkthrough 4 and 7: the folded row to click, Copy under your message and Copy message under Claude's reply.
  const mine = conv.getByTitle('Copy what you wrote').last();
  await marked(page, conv, 'v2-conv-step-fold.png', [
    { target: mine, n: 7, label: 'Copy' },
    { target: toggle, n: 4, label: 'click to see every step', shape: 'box' },
    { target: reply, n: 7, label: 'Copy message' },
  ], [fold, reply, conv.getByText(PROMPT.slice(0, 30)).last()]);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(fold.getByTestId('step-fold-body')).toBeVisible();
  await page.context().close();
});
