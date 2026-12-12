import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark, keyFor } from './helpers';

// In a haiku session of its own in the test project. Claude's side is played by
// this spec as the codeworks-bridge mod would (POST /api/mod/waiting-on-you/add and /update with the session's own key and the
// session's id); every check reads CodeWorks' own state right after the press, before a real Claude there could act.
// Checked: Check the list sends every open item to the session that added it and shows the session's progress, which
// turns to "reported back" once it closed one item and rewrote the other; a closed one shows under Closed by Claude with
// its reason. Handle it for me hands one task over (badge, the line under the buttons), and once Claude marks it done
// with what it did, it shows under Closed by Claude as done for you. Pictures are single-window crops of the Waiting On
// You window, marked up for web/src/help/topics/waitingonyou.md (each badge is the walkthrough step it shows).
// Runs only when CW_URL is set: against a test copy (CW_URL=http://localhost:<port>, CODEWORKS_DATA_DIR=its data, a
// stand-in claude on its PATH), or the live service named on purpose. A real Claude in the live session would act on
// the check and the hand-over itself, racing the spec's own answers.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `won check ${RUN}`;
const CW = new URL(process.env.CW_URL ?? 'https://serverhost:7443');
/** Where the bridge's calls go: the server itself (the mod calls it on 127.0.0.1, never through Apache). */
const SERVER = CW.protocol === 'http:' ? `http://127.0.0.1:${CW.port || 80}` : 'http://127.0.0.1:7600';
const STALE = `Sign in to the old build box ${RUN}`;
const THIN = `Approve the release ${RUN}`;
const HANDLE = `Turn on the Maps API ${RUN}`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
test.skip(!process.env.CW_URL, 'Set CW_URL (a test copy of CodeWorks) to run this spec.');

interface Task { id: string; title: string; status: 'open' | 'done'; doneBy?: string; want?: { kind: string; sessionId: string }; thread: Array<{ from: string; kind: string; text: string }> }
interface Check { at: number; to: Array<{ sessionId: string; ids: string[]; reportedAt?: number; left: number }>; none: string[]; skipped: string[] }

let tmuxName = '';
let sessionId = '';
const ids: string[] = [];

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
const listOf = (page: Page): Promise<{ tasks: Task[]; check?: Check }> => page.evaluate(async (project) =>
  (await (await fetch(`/api/waiting-on-you?project=${encodeURIComponent(project)}`)).json()), TEST_PROJECT);
const taskOf = async (page: Page, id: string) => (await listOf(page)).tasks.find((t) => t.id === id)!;
async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

test.afterAll(async ({ browser }) => {
  // Left in the list, closed by Claude's session as the bridge would (there is no way to delete a task), before it ends.
  for (const id of ids) if (sessionId) await bridge('/api/mod/waiting-on-you/update', { sessionId, id, done: true }).catch(() => undefined);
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

test('Check the list and Handle it for me', async ({ browser }) => {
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

  // Claude adds three tasks, as the bridge would.
  for (const [title, details] of [[STALE, 'The old build box needs your sign-in.'], [THIN, 'Approve it.'], [HANDLE, 'The Maps API has to be turned on in the console.']]) {
    const added = await bridge('/api/mod/waiting-on-you/add', { sessionId, title, details });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
    ids.push(String(added.json?.id));
  }
  const [stale, thin, handle] = ids;
  const rowOf = (id: string) => win.locator(`[data-testid="won-row"][data-id="${id}"]`);
  await expect(rowOf(handle)).toBeVisible({ timeout: 20_000 });

  // Walkthrough 8: the Check the list button.
  const checkButton = win.getByTestId('won-check-button');
  await expect(checkButton).toHaveText('Check the list');
  await marked(page, frame, 'v2-won-check.png', [{ target: checkButton, n: 8, label: 'Check the list', shape: 'box', at: 'bottom-left' }], [rowOf(stale), rowOf(handle)]);

  await checkButton.click();
  const note = win.getByTestId('won-top-sent');
  await expect(note).toContainText('Check sent:');
  const box = win.getByTestId('won-check');
  await expect(box).toBeVisible();
  await expect(box.getByTestId('won-check-line').first()).toContainText('going through them');
  const sent = await listOf(page);
  const mine = sent.check!.to.find((t) => t.sessionId === sessionId)!;
  for (const id of ids) expect(mine.ids).toContain(id);
  for (const id of ids) expect((await taskOf(page, id)).want).toMatchObject({ kind: 'check', sessionId });
  await expect(rowOf(stale).getByTestId('won-badge')).toHaveText('Being checked by Claude');
  await marked(page, frame, 'v2-won-check-sent.png', [
    { target: note, n: 8, label: 'where it went', shape: 'box', at: 'top-right', inside: true },
    { target: box, n: 8, label: "each session's progress", shape: 'box', at: 'bottom-right' },
  ], [rowOf(stale)], 2);

  // Claude goes through them: one is stale (closed with why), one stays and is made complete, one is left for Handle it for me.
  expect((await bridge('/api/mod/waiting-on-you/update', { sessionId, id: stale, done: true, answer: `Stale: the old build box was retired (${RUN}).` })).status).toBe(200);
  expect((await bridge('/api/mod/waiting-on-you/update', { sessionId, id: thin, details: 'Open the Builds window and click Approve on the release.', steps: ['Open the Builds window.', 'Click Approve.'], answer: 'Still yours: only you can approve a release.' })).status).toBe(200);
  expect((await bridge('/api/mod/waiting-on-you/update', { sessionId, id: handle, answer: 'Still yours for now.' })).status).toBe(200);
  await expect.poll(async () => (await listOf(page)).check!.to.find((t) => t.sessionId === sessionId)!.reportedAt ?? 0).toBeGreaterThan(0);
  await expect(box.getByTestId('won-check-line').first()).toContainText('reported back', { timeout: 20_000 });
  const closed = win.getByTestId('won-closed');
  await expect(closed.locator(`[data-testid="won-row"][data-id="${stale}"]`).getByTestId('won-note')).toContainText(`Stale: the old build box was retired (${RUN}).`, { timeout: 20_000 });

  // Handle it for me on the third task.
  const row = rowOf(handle);
  await row.getByTestId('won-toggle').click();
  const handButton = row.getByRole('button', { name: 'Handle it for me', exact: true });
  await expect(handButton).toBeEnabled();
  await marked(page, frame, 'v2-won-handle.png', [{ target: handButton, n: 9, label: 'Handle it for me', shape: 'box', at: 'bottom-left' }], [row.getByRole('button', { name: 'Done', exact: true })], 3);
  await handButton.click();
  const line = row.getByTestId('won-sent');
  await expect(line).toContainText('Handed to Claude in');
  await expect(row.getByTestId('won-badge')).toHaveText('Handed to Claude · waiting for what it did');
  expect(await taskOf(page, handle)).toMatchObject({ want: { kind: 'handle', sessionId } });
  await marked(page, frame, 'v2-won-handle-sent.png', [
    { target: row.getByTestId('won-badge'), n: 9, label: 'handed to Claude', shape: 'box' },
    { target: line, n: 9, label: 'where it went', shape: 'box', at: 'bottom-left' },
  ]);

  // Claude does it and marks it done with what it did: it shows under Closed by Claude as done for you.
  expect((await bridge('/api/mod/waiting-on-you/update', { sessionId, id: handle, done: true, answer: `Turned on the Maps API and saved the key (${RUN}).` })).status).toBe(200);
  expect(await taskOf(page, handle)).toMatchObject({ status: 'done', doneBy: 'claude' });
  expect((await taskOf(page, handle)).want).toBeUndefined();
  await expect(closed.locator(`[data-testid="won-row"][data-id="${handle}"]`).getByTestId('won-note')).toContainText('Done for you', { timeout: 20_000 });
  await page.context().close();
});
