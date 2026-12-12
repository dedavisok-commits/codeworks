import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures for the Activity page topic's walkthrough (web/src/help/topics/activity-page.md). Against the live service. The page lists every
// session's steps and other things on this box, so the feed is first filtered to this run's own haiku session in the test
// project (a picture of the feed is only ever taken with that filter on, so no other session's line is in it), and the
// right pane is cropped to its Resources and Disks cards (not the processes, which name whatever is running). Haiku is
// asked to run one command and read one file, for lines to open. Each badge is the number of the walkthrough step it shows.
// Step 6 (the divider between the panes) has no picture: it sits between the two panes, so a picture of it would be both.
const VP = { width: 2400, height: 1100 };
const RUN = Date.now().toString(36);
const NAME = `activity marks ${RUN}`;
const PROMPT = `Use the Bash tool to run exactly this command: echo activity-marks-${RUN}. Then use the Read tool on demo/index.html. Then reply with only the word: done`;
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

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project runs a command and reads a file', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'bypassPermissions', allowBypass: true, snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  const say = await apiPost(page, `/api/sessions/${tmuxName}/input`, { text: PROMPT, submit: true });
  expect(say.status).toBe(200);
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=post_tool_use`)).json()).events ?? []).length, sessionId), { timeout: 150_000, intervals: [2000] }).toBeGreaterThan(1);
  await page.context().close();
});

test('the feed, filtered to the test session, and the health cards', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  const feedPanel = page.locator('.panel', { has: page.getByLabel('Filter by session') });
  await expect(feedPanel).toBeVisible({ timeout: 20_000 });
  // Walkthrough 3: follow one session: pick it in All sessions. Everything below is then this session's own lines.
  const sel = feedPanel.getByLabel('Filter by session');
  const label = tmuxName.replace(/^cw-/, ''); // how the feed names a session: its tmux name without the cw-
  await expect.poll(async () => (await sel.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).includes(sessionId), { timeout: 30_000 }).toBe(true);
  await sel.selectOption(sessionId);
  const feed = feedPanel.locator('.feed');
  const frame0 = feedPanel;
  await expect(feed.locator('.frow').first()).toBeVisible({ timeout: 20_000 });
  // Every line in the feed is this session's (a chip with its name): nothing else may be in a picture.
  await expect.poll(async () => { const chips = await feed.locator('.frow .chip[title="Session"]').allTextContents(); return chips.length > 0 && chips.every((c) => c.trim() === label); }, { timeout: 20_000 }).toBe(true);
  await expect(frame0.locator('.panel-toolbar .muted').first()).toContainText(/\d{1,3} events/);
  await expect.poll(async () => Number(((await frame0.locator('.panel-toolbar .muted').first().textContent()) ?? '').match(/\d+/)?.[0] ?? 0), { timeout: 60_000 }).toBeGreaterThanOrEqual(7);
  const bash = feed.locator('.frow').filter({ has: page.locator('.ic', { hasText: '$' }) }).first();
  await expect(bash).toBeVisible({ timeout: 20_000 });
  await bash.scrollIntoViewIfNeeded();
  const frame = feedPanel;
  const count = frame.locator('.panel-toolbar .muted').first();
  await marked(page, frame, 'v2-activity-page-step-filter.png', [
    { target: sel, n: 3, shape: 'box', at: 'top-left', dx: 110 }, // moved right, to the empty middle of the list: at its left end it would cover the 't' of test-2
    { target: frame.getByLabel('Filter by agent'), n: 3, shape: 'box', at: 'bottom-left' },
    { target: frame.getByLabel('Filter by tool'), n: 3, shape: 'box', at: 'bottom-left' },
    { target: frame.getByLabel('Search activity'), n: 3, shape: 'box', at: 'bottom-left' },
    { target: count, shape: 'box', at: 'bottom-right' },
    { target: frame.getByRole('button', { name: /Pause/ }), n: 4, shape: 'box', at: 'bottom-left', dx: 14 }, // Pause sits at the right end of its row: its badge goes below it, over the empty end of the first line (at the row's left end it would cover the count and the line's time)
  ], [feed.locator('.frow').nth(5)]);

  // Walkthrough 2: click a line: what the command was and what it printed. Click it again to close it.
  await bash.locator('.line').click();
  await expect(bash.locator('.detail')).toBeVisible();
  await page.waitForTimeout(400);
  await marked(page, frame, 'v2-activity-page-step-open.png', [
    { target: bash.locator('.line'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: bash.locator('.detail'), n: 2, shape: 'box', at: 'bottom-right', inside: true },
  ], [bash]);
  await bash.locator('.line').click();

  // Walkthrough 4: Pause: new lines are counted, not shown.
  await frame.getByRole('button', { name: /Pause/ }).click();
  await expect(frame.getByRole('button', { name: /Resume/ })).toBeVisible();
  // Let new lines come in while it is paused: the haiku session runs one more command, so the button counts them.
  const more = await apiPost(page, `/api/sessions/${tmuxName}/input`, { text: `Use the Bash tool to run exactly this command: echo paused-${RUN}. Then reply with only the word: done`, submit: true });
  expect(more.status).toBe(200);
  await expect(frame.getByRole('button', { name: /Resume \(\d+ new\)/ })).toBeVisible({ timeout: 120_000 });
  const pill = frame.locator('.newpill');
  await expect(pill).toBeVisible();
  await page.waitForTimeout(600);
  await marked(page, frame, 'v2-activity-page-step-pause.png', [
    { target: frame.getByRole('button', { name: /Resume/ }), n: 4, shape: 'box', at: 'top-right' },
    { target: pill, label: 'jump to latest', shape: 'box', at: 'top-left' },
  ], [frame.getByLabel('Filter by session'), feed.locator('.frow').first(), pill]);
  await frame.getByRole('button', { name: /Resume/ }).click();

  // Walkthrough 5: the right pane: bars turn amber at 70% and red at 90%.
  const sys = page.locator('.panel[aria-label="System"]');
  await expect(sys.locator('[role="progressbar"]').first()).toBeVisible({ timeout: 20_000 });
  const resources = sys.locator('.sys-card', { has: page.getByRole('heading', { name: 'Resources' }) });
  const disks = sys.locator('[data-card="disks"]');
  await resources.scrollIntoViewIfNeeded();
  const m = await markUp(page, [
    { target: resources, n: 5, shape: 'box', at: 'top-right', inside: true },
    { target: disks, n: 5, shape: 'box', at: 'top-right', inside: true },
  ], { within: sys });
  try {
    const rb = (await resources.boundingBox())!, db = (await disks.boundingBox())!;
    const x = Math.min(rb.x, db.x) - 8, y = Math.min(rb.y, db.y) - 8;
    const right = Math.max(rb.x + rb.width, db.x + db.width) + 8, bottom = Math.max(rb.y + rb.height, db.y + db.height) + 8;
    await page.screenshot({ path: shot('v2-activity-page-step-health.png'), clip: { x, y, width: right - x, height: bottom - y } });
  } finally { await m.clear(); }
  await page.context().close();
});
