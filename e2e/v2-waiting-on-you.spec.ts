import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark, SERVER, keyFor } from './helpers';

// the Waiting On You window, "everything in this project that only I can do". Against the live service,
// in a haiku session of its own in the test project. Claude's side is played by this spec as the codeworks-bridge mod
// would (POST /api/mod/waiting-on-you/add and /update with the session's own key and the session's id), so the checks hold
// whatever the real Claude in the session does with the notes CodeWorks hands it: they read only CodeWorks' own state.
// Checked: a task shows as one line; its row folds open to the details, a code block with Copy, real links (new tab, noopener)
// and numbered steps; Explain more (recorded, badge, the line under the buttons), Claude's answer in the thread; Ask…
// (the box, the question recorded); Done (moves to the Done group, done by the owner) and Reopen; a made-up session id is
// refused. Pictures are single-window crops of the Waiting On You window; the v2-won-step-*.png ones are marked up
// (markUp in helpers.ts) for the walkthrough in web/src/help/topics/waitingonyou.md: each badge is the number of the
// walkthrough step it shows.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `waiting on you ${RUN}`;
const TITLE = `Sign in to the example account ${RUN}`;
const INTRO = `Claude can't sign in for you, so this one is yours (run ${RUN}).`;
const CODE = 'echo waiting-on-you-check';
const AFTER = 'Come back here and press Done when it printed.';
const DETAILS = `${INTRO}\n\n\`\`\`\n${CODE}\n\`\`\`\n\n${AFTER}`;
const LINK_LABELED = { url: 'https://example.com/sign-in', label: 'Example sign-in page' };
const LINK_PLAIN = 'https://example.org/docs/steps';
const STEPS = ['Open the sign-in page.', 'Sign in with your own account.', 'Run the command above and check what it prints.'];
const ANSWER = `Here is more detail: the command only prints its own text (${RUN}).`;
const QUESTION = `Does the command change anything on the machine? (${RUN})`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

interface Thread { from: 'owner' | 'claude'; kind: string; text: string; at: number }
interface Task {
  id: string; title: string; details: string; urls: Array<{ url: string; label?: string }>; steps: string[];
  status: 'open' | 'done'; doneBy?: string; doneAt?: number; thread: Thread[];
  want?: { kind: 'explain' | 'ask' | 'done'; text?: string; sessionId: string };
}

let tmuxName = '';
let sessionId = '';
let taskId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

/** The bridge's calls from this box, as the codeworks-bridge mod sends them: the session's own key for its id, the shared hook token for a made-up one. */
async function bridge(route: string, body: Record<string, unknown>) {
  const r = await fetch(`${SERVER}${route}`, { method: 'POST', headers: { authorization: `Bearer ${keyFor(body.sessionId === sessionId ? tmuxName : undefined)}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) as Record<string, unknown> | null };
}
/** The test project's tasks as the window's own route lists them (the login, as the page has it). */
const tasksOf = (page: Page): Promise<Task[]> => page.evaluate(async (project) =>
  ((await (await fetch(`/api/waiting-on-you?project=${encodeURIComponent(project)}`)).json()) as { tasks: Task[] }).tasks, TEST_PROJECT);
/** A marked-up crop of the Waiting On You window (`frame`) around the marks and `also`, for its Help walkthrough. */
async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}
async function task(page: Page): Promise<Task> {
  const t = (await tasksOf(page)).find((x) => x.id === taskId);
  if (!t) throw new Error(`${taskId} isn't in the test project's Waiting On You list`);
  return t;
}

test.afterAll(async ({ browser }) => {
  // Left in the list, but marked done (by Claude's session, as the bridge would) so it isn't an open task of the test project;
  // there is no way to delete a task. Done before the session ends: only a running session can change the list.
  if (taskId && sessionId) await bridge('/api/mod/waiting-on-you/update', { sessionId, id: taskId, done: true }).catch(() => undefined);
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined); // the Waiting On You window floats in this folder's layout
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'acceptEdits', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('the window: one line, folds open to details, code with Copy, links and steps; Explain more, an answer, Ask…, Done and Reopen', async ({ browser }) => {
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

  // Claude adds a task, as the bridge mod would: a paragraph and a fenced code block, two links (one named), three steps.
  const added = await bridge('/api/mod/waiting-on-you/add', { sessionId, title: TITLE, details: DETAILS, urls: [LINK_LABELED, LINK_PLAIN], steps: STEPS });
  expect(added.status, JSON.stringify(added.json)).toBe(200);
  expect(added.json).toMatchObject({ ok: true });
  taskId = String(added.json?.id);
  expect(taskId).toMatch(/^w\d+$/);
  const listed = await task(page);
  expect(listed).toMatchObject({ title: TITLE, status: 'open', steps: STEPS });
  expect(listed.urls.map((u) => u.url)).toEqual([LINK_LABELED.url, LINK_PLAIN]);

  // Collapsed: one line, its title, nothing else of it.
  const row = win.locator(`[data-testid="won-row"][data-id="${taskId}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row.getByTestId('won-title')).toHaveText(TITLE);
  const toggle = row.getByTestId('won-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(row.getByTestId('won-details')).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Explain more', exact: true })).toHaveCount(0);
  // Walkthrough 2 and 3: the task's one line, and the arrow to click.
  const arrow = toggle.locator('svg').first();
  await marked(page, frame, 'v2-won-step-row.png', [
    { target: row.getByTestId('won-title').locator('xpath=../..'), n: 2, label: 'one line per task', shape: 'box', at: 'bottom-left' },
    { target: arrow, n: 3, label: 'click to fold it open' },
  ], [row]);

  // Opened by a click on the title: the details, the code block with its Copy button, both links, the numbered steps.
  await row.getByTestId('won-title').click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const details = row.getByTestId('won-details');
  await expect(details).toBeVisible();
  await expect(details).toContainText(INTRO);
  await expect(details).toContainText(AFTER);
  const code = details.getByTestId('won-code');
  await expect(code).toHaveCount(1);
  await expect(code.locator('pre')).toHaveText(CODE);
  await expect(code.getByTestId('copy-button')).toHaveCount(1);
  await expect(code.getByTestId('copy-button')).toContainText('Copy');
  const links = row.getByTestId('won-links').getByTestId('won-link');
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveText(LINK_LABELED.label);
  await expect(links.nth(0)).toHaveAttribute('href', LINK_LABELED.url);
  await expect(links.nth(1)).toHaveText(LINK_PLAIN);
  await expect(links.nth(1)).toHaveAttribute('href', LINK_PLAIN);
  for (const i of [0, 1]) {
    await expect(links.nth(i)).toHaveAttribute('target', '_blank');
    await expect(links.nth(i)).toHaveAttribute('rel', /noopener/);
    expect(await links.nth(i).evaluate((a) => a.tagName)).toBe('A');
  }
  const steps = row.getByTestId('won-steps');
  await expect(steps.locator('ol > li')).toHaveCount(3);
  for (const [i, s] of STEPS.entries()) await expect(steps.locator('ol > li').nth(i)).toContainText(s);
  await expect(row.getByTestId('won-ask')).toHaveCount(0);
  // Only the Waiting On You window: a whole page can show other projects' names.
  await frame.screenshot({ path: shot('v2-waiting-on-you.png') });
  // Walkthrough 3 and 4: what folds open, the links and the code block's Copy.
  await marked(page, frame, 'v2-won-step-open.png', [
    { target: arrow, n: 3, label: 'open' },
    { target: details.getByText(INTRO), label: "Claude's explanation", shape: 'box', at: 'top-right' },
    { target: code.getByTestId('copy-button'), n: 4, label: 'Copy' },
    { target: row.getByTestId('won-links'), n: 4, label: 'Links open in a new tab', shape: 'box', at: 'top-right', inside: true },
    { target: steps, label: 'Steps, in order', shape: 'box', at: 'top-right', inside: true },
  ], [row.getByTestId('won-toggle'), steps, row.getByRole('button', { name: 'Done', exact: true })]);
  // Walkthrough 5, 6 and 7: the row's three buttons.
  await marked(page, frame, 'v2-won-step-buttons.png', [
    { target: row.getByRole('button', { name: 'Done', exact: true }), n: 7, shape: 'box', at: 'bottom-left' },
    { target: row.getByRole('button', { name: 'Explain more', exact: true }), n: 5, shape: 'box', at: 'bottom-left' },
    { target: row.getByRole('button', { name: 'Ask…', exact: true }), n: 6, shape: 'box', at: 'bottom-left' },
  ], [steps], 3);

  // Explain more: recorded by the server, the row's waiting badge, the line under the buttons.
  await row.getByRole('button', { name: 'Explain more', exact: true }).click();
  const sent = row.getByTestId('won-sent');
  await expect(sent).toContainText('Asked for a fuller explanation.');
  await expect(sent).toContainText(/Sent to Claude in|Saved for Claude in/);
  await expect(row.getByTestId('won-badge')).toHaveText('Asked for more · waiting for Claude');
  // Walkthrough 5 and 8: the badge while Claude hasn't answered, and the line saying what happened.
  await marked(page, frame, 'v2-won-step-waiting.png', [
    { target: row.getByTestId('won-badge'), n: 5, label: 'waiting for Claude', shape: 'box' },
    { target: sent, n: 8, label: 'what happened', shape: 'box' },
  ]);
  const asked = await task(page);
  expect(asked.want).toMatchObject({ kind: 'explain', sessionId });
  expect(asked.thread.some((e) => e.from === 'owner' && e.kind === 'explain')).toBe(true);

  // Claude answers, as the bridge would: the answer is in the task's thread, and it settles the request.
  const answered = await bridge('/api/mod/waiting-on-you/update', { sessionId, id: taskId, answer: ANSWER });
  expect(answered.status, JSON.stringify(answered.json)).toBe(200);
  expect(answered.json).toMatchObject({ ok: true });
  const after = await task(page);
  expect(after.thread.some((e) => e.from === 'claude' && e.kind === 'answer' && e.text === ANSWER)).toBe(true);
  expect(after.want).toBeUndefined();
  const entry = row.getByTestId('won-entry').filter({ hasText: ANSWER });
  await expect(entry).toHaveCount(1, { timeout: 20_000 });
  await expect(entry).toHaveAttribute('data-from', 'claude');
  await expect(entry).toContainText('Claude answered');

  // Ask…: a box drops open under the buttons; a picture with it open; Send records the question.
  const askButton = row.getByRole('button', { name: 'Ask…', exact: true });
  await expect(askButton).toBeEnabled({ timeout: 20_000 });
  await askButton.click();
  const box = row.getByTestId('won-ask');
  await expect(box).toBeVisible();
  const input = box.getByRole('textbox', { name: 'Your question or details' });
  await input.fill(QUESTION);
  await expect(input).toHaveValue(QUESTION);
  await frame.screenshot({ path: shot('v2-waiting-on-you-ask.png') });
  // Walkthrough 6: the Ask… box, Send and Cancel (the box may open below the window's fold).
  await box.getByRole('button', { name: 'Cancel', exact: true }).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await marked(page, frame, 'v2-won-step-ask.png', [
    { target: input, n: 6, label: 'type your question', shape: 'box', at: 'bottom-right', inside: true },
    { target: box.getByRole('button', { name: 'Send', exact: true }).locator('xpath=..'), n: 6, label: 'Send, or Cancel', shape: 'box', at: 'bottom-right' },
  ], [box], 4);
  await box.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(box).toHaveCount(0);
  await expect(row.getByTestId('won-sent')).toContainText('Question sent.');
  const withQuestion = await task(page);
  expect(withQuestion.want).toMatchObject({ kind: 'ask', text: QUESTION, sessionId });
  expect(withQuestion.thread.some((e) => e.from === 'owner' && e.kind === 'ask' && e.text === QUESTION)).toBe(true);

  // Done: the task moves to the Done group, done by the owner.
  await row.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(win.getByTestId('won-top-sent')).toContainText(`"${TITLE}" moved to Done.`);
  await expect(row).toHaveCount(0); // the Done group is folded shut
  // Walkthrough 7: the note at the top, and the Done group at the bottom.
  await marked(page, frame, 'v2-won-step-done.png', [
    { target: win.getByTestId('won-top-sent'), n: 7, label: 'what happened', shape: 'box' },
    { target: win.getByTestId('won-done-toggle'), n: 7, label: 'the Done group: click to see it' },
  ]);
  const done = await task(page);
  expect(done).toMatchObject({ status: 'done', doneBy: 'owner' });
  const doneGroup = win.getByTestId('won-done');
  await doneGroup.getByTestId('won-done-toggle').click();
  const doneRow = doneGroup.locator(`[data-testid="won-row"][data-id="${taskId}"]`);
  await expect(doneRow).toBeVisible();
  await expect(doneRow.getByTestId('won-note')).toContainText(/Done .* · by you/);

  // Reopen: back in his list.
  await doneRow.getByRole('button', { name: 'Reopen', exact: true }).click();
  await expect(win.locator(`[data-testid="won-row"][data-id="${taskId}"]`)).toBeVisible();
  await expect(win.getByTestId('won-done').locator(`[data-testid="won-row"][data-id="${taskId}"]`)).toHaveCount(0); // earlier runs' done tasks may keep the group
  const reopened = await task(page);
  expect(reopened.status).toBe('open');
  expect(reopened.doneAt).toBeUndefined();
  expect(reopened.doneBy).toBeUndefined();
  expect(reopened.thread.some((e) => e.from === 'owner' && e.kind === 'reopen')).toBe(true);
  await page.context().close();
});

test('the bridge refuses a made-up session id, and nothing is added', async ({ browser }) => {
  const page = await newPage(browser);
  const before = (await tasksOf(page)).length;
  const r = await bridge('/api/mod/waiting-on-you/add', { sessionId: `nosuchsession${RUN}`, title: `Should never exist ${RUN}`, details: 'No session has this id.' });
  expect(r.status, JSON.stringify(r.json)).toBeGreaterThanOrEqual(400);
  expect(r.status).toBeLessThan(500);
  expect((await tasksOf(page)).length).toBe(before);
  const none = await bridge('/api/mod/waiting-on-you/add', { title: `Should never exist either ${RUN}`, details: 'No session id at all.' });
  expect(none.status, JSON.stringify(none.json)).toBeGreaterThanOrEqual(400);
  expect(none.status).toBeLessThan(500);
  expect((await tasksOf(page)).length).toBe(before);
  await page.context().close();
});
