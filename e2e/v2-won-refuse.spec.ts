import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark, keyFor } from './helpers';

// The task stays in his list, marked refused, until Claude rewrites
// it the way he asked or closes it with a one-line reason. In a haiku session of its own in the test project. Claude's
// side is played by this spec as the codeworks-bridge mod would (POST /api/mod/waiting-on-you/add and /update with the
// the session's own key and id). Checked: Refuse… opens its box, Send refusal needs words and sends them for that
// task to the session that added it; the row shows "Refused · Claude is reworking it" and the thread "You refused it"
// with his words; an answer alone leaves it refused; Claude's rewrite clears it and the badge says "Claude reworked it".
// Pictures are single-window crops of the Waiting On You window, marked up for web/src/help/topics/waitingonyou.md
// (badge 10 is the walkthrough step). Runs only when CW_URL is set: against a test copy (CW_URL=http://localhost:<port>,
// CODEWORKS_DATA_DIR=its data, a stand-in claude on its PATH), or the live service named on purpose. A real Claude in
// the live session would act on the refusal itself, racing the spec's own answers.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `won refuse ${RUN}`;
const CW = new URL(process.env.CW_URL ?? 'https://serverhost:7443');
/** Where the bridge's calls go: the server itself (the mod calls it on 127.0.0.1, never through Apache). */
const SERVER = CW.protocol === 'http:' ? `http://127.0.0.1:${CW.port || 80}` : 'http://127.0.0.1:7600';
const TITLE = `Sign in to the Play Console ${RUN}`;
const WORDS = 'I already signed in last week. What it really needs is the upload key: make the task about that.';
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
test.skip(!process.env.CW_URL, 'Set CW_URL (a test copy of CodeWorks) to run this spec.');

interface Task { id: string; title: string; details: string; status: 'open' | 'done'; want?: { kind: string; sessionId: string; text?: string }; thread: Array<{ from: string; kind: string; text: string }> }

let tmuxName = '';
let sessionId = '';
let tid = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
async function bridge(route: string, body: Record<string, unknown>) {
  const r = await fetch(`${SERVER}${route}`, { method: 'POST', headers: { authorization: `Bearer ${keyFor(body.sessionId === sessionId ? tmuxName : undefined)}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) as Record<string, unknown> | null };
}
const taskOf = async (page: Page, id: string): Promise<Task> => (await page.evaluate(async (project) =>
  (await (await fetch(`/api/waiting-on-you?project=${encodeURIComponent(project)}`)).json()), TEST_PROJECT) as { tasks: Task[] }).tasks.find((t) => t.id === id)!;
async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

test.afterAll(async ({ browser }) => {
  // Left in the list, closed by Claude's session as the bridge would (there is no way to delete a task), before it ends.
  if (tid && sessionId) await bridge('/api/mod/waiting-on-you/update', { sessionId, id: tid, done: true, answer: 'Test over.' }).catch(() => undefined);
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'acceptEdits', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await page.context().close();
});

test('Refuse…: why, or what to change; the task stays, marked refused, until Claude rewrites it', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Waiting On You', exact: true }).click();
  const frame = page.locator('[data-win-id][data-view="waitingonyou"]');
  const win = page.getByTestId('waiting-on-you');
  await expect(win).toBeVisible({ timeout: 20_000 });

  // Claude adds a task, as the bridge would.
  const added = await bridge('/api/mod/waiting-on-you/add', {
    sessionId, title: TITLE, details: 'The Play Console needs you to sign in yourself before the upload.', steps: ['Open the Play Console.', 'Sign in with your Google account.'],
  });
  expect(added.status, JSON.stringify(added.json)).toBe(200);
  tid = String(added.json?.id);
  const row = win.locator(`[data-testid="won-row"][data-id="${tid}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.getByTestId('won-toggle').click();

  // Walkthrough 10: the Refuse… button.
  const refuse = row.getByRole('button', { name: 'Refuse…', exact: true });
  await expect(refuse).toBeEnabled();
  await marked(page, frame, 'v2-won-refuse.png', [{ target: refuse, n: 10, label: 'Refuse…', shape: 'box', at: 'bottom-left' }], [row.getByRole('button', { name: 'Done', exact: true })], 3);

  // Its box: Send refusal waits for words.
  await refuse.click();
  const box = row.getByTestId('won-refuse');
  const text = box.getByRole('textbox', { name: 'Why you refuse it, or what to change' });
  const send = box.getByRole('button', { name: 'Send refusal', exact: true });
  await expect(send).toBeDisabled();
  await text.fill(WORDS);
  await expect(send).toBeEnabled();
  await marked(page, frame, 'v2-won-refuse-box.png', [
    { target: text, n: 10, label: 'why, or what to change', shape: 'box', at: 'top-right' },
    { target: send, n: 10, label: 'Send refusal', shape: 'box', at: 'bottom-left' },
  ], [], 3);

  await send.click();
  const line = row.getByTestId('won-sent');
  await expect(line).toContainText('Claude rewrites the task the way you asked, or closes it with a one-line reason.');
  await expect(row.getByTestId('won-badge')).toHaveText('Refused · Claude is reworking it');
  await expect(row.getByTestId('won-refuse')).toHaveCount(0);
  expect(await taskOf(page, tid)).toMatchObject({ status: 'open', want: { kind: 'refuse', sessionId, text: WORDS } });
  const entry = row.locator('[data-testid="won-entry"][data-kind="refuse"]');
  await expect(entry).toContainText('You refused it');
  await expect(entry).toContainText(`«${WORDS}»`);
  await expect(row.getByRole('button', { name: 'Explain more', exact: true })).toBeDisabled();
  await marked(page, frame, 'v2-won-refuse-sent.png', [
    { target: row.getByTestId('won-badge'), n: 10, label: 'refused', shape: 'box' },
    { target: entry, n: 10, label: 'your words', shape: 'box', at: 'top-right' },
    { target: line, n: 10, label: 'where it went', shape: 'box', at: 'bottom-left' },
  ], [], 3);

  // Claude's next step, as the bridge asks for it after each tool call: the refusal is handed over with his words.
  const step = await bridge('/api/mod/ask-claude/next', { sessionId, at: 'tool' });
  expect(step.status).toBe(200);
  expect(String(step.json?.context)).toContain(`refused ${tid} "${TITLE}"`);
  expect(String(step.json?.context)).toContain(`«${WORDS}»`);
  // An answer alone leaves it refused; the rewrite settles it.
  const only = await bridge('/api/mod/waiting-on-you/update', { sessionId, id: tid, answer: 'Reworking it now.' });
  expect(String(only.json?.text)).toContain('it stays marked refused until you rewrite it');
  expect((await taskOf(page, tid)).want).toMatchObject({ kind: 'refuse' });
  // Folded shut first, so the rewrite's "Claude reworked it" badge shows (an open row has Claude's words in front of him).
  await expect(row.getByTestId('won-details')).toHaveCount(1);
  await page.waitForTimeout(1000);
  await row.getByTestId('won-toggle').click();
  await expect(row.getByTestId('won-details')).toHaveCount(0);
  const rewritten = await bridge('/api/mod/waiting-on-you/update', {
    sessionId, id: tid, title: `Make the upload key ${RUN}`, details: 'Make the upload key in the Play Console: it signs every build you upload.',
    steps: ['Open the Play Console and pick the app.', 'Go to Test and release › App integrity.', 'Click Create upload key.'], answer: 'Rewrote it for the upload key.',
  });
  expect(rewritten.status).toBe(200);
  const now = await taskOf(page, tid);
  expect(now).toMatchObject({ status: 'open', title: `Make the upload key ${RUN}` });
  expect(now.want).toBeUndefined();
  await expect(row.getByTestId('won-badge')).toHaveText('Claude reworked it', { timeout: 20_000 });
  await expect(row.getByTestId('won-title')).toHaveText(`Make the upload key ${RUN}`);
  await marked(page, frame, 'v2-won-refuse-reworked.png', [
    { target: row.getByTestId('won-badge'), n: 10, label: 'Claude reworked it', shape: 'box' },
  ], [row], 3);
  await page.context().close();
});
