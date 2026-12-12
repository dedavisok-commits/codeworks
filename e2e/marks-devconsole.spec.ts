import { test, expect, type Page } from '@playwright/test';
import { TEST_PROJECT } from './helpers';
import { newPage as newPageVP, startTestSession, endSession, resetLayout, openWorksheet, marked, over, overOff } from './marks-kit-a';
import { bridge as bridgeWith, textOf, refOf, startFakeConsole, type FakeConsole } from './console-kit';

// Marked-up pictures of the console helper for the devconsole topic (web/src/help/topics/devconsole.md). Everything is the test project's own: a haiku
// session of its own, whose side of the bridge this spec plays (as v2-console.spec.ts does), working in a small fake
// developer console served by this spec. Pictures are single-window crops (the Conversation window's card, Home's Needs you
// card, the Dev Console window, the Settings card), never whole pages. Nothing is saved to Settings: the login boxes are only
// typed into for the picture (made-up values) and the page is closed. Each badge is the number of the walkthrough step it shows.
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1300 });
const RUN = Date.now().toString(36);
const NAME = `Console helper ${RUN}`;
const SITE = 'Example Console';
const TITLE_A = 'Make an API key for the weather app';
const TITLE_B = 'Turn on the Maps API';
const STEPS_A = ['Open APIs & Services', 'Go to Credentials', 'Create a key and keep it'];
test.setTimeout(420_000);
test.describe.configure({ mode: 'serial' });
let tmuxName = '';
let sessionId = '';
/** The bridge's calls for this spec's session: its own key goes (console-kit's bridge). */
const bridge = (route: string, body: Record<string, unknown>) => bridgeWith(route, body, tmuxName);
let fake: FakeConsole;
let openJob = '';
let only = ''; // when set, the browser's History lists just this job (for the picture of one job opened)

test.beforeAll(async () => { fake = await startFakeConsole(RUN); });
test.afterAll(async ({ browser }) => {
  if (openJob && sessionId) await bridge('/api/mod/console/finish', { sessionId, id: openJob, summary: 'Picture run over.' }).catch(() => undefined);
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxName); } finally { await page.context().close(); await fake.close(); }
});

/** Keep only these sessions in the browser's copy of the state, with these fields changed (later updates are filtered the same way). */
async function pin(page: Page, o: { ids: string[]; patch: Record<string, Record<string, unknown>> }) {
  await page.evaluate((o) => {
    const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const store = w.__cwStore;
    if (!store) throw new Error('the e2e hook window.__cwStore is missing');
    w.__cwPin = o;
    if (!w.__cwOrig) w.__cwOrig = store.getState().onMessage;
    const apply = () => {
      const p = w.__cwPin;
      store.setState((s: any) => ({ sessions: s.sessions.filter((x: any) => p.ids.includes(x.id)).map((x: any) => ({ ...x, ...(p.patch[x.id] ?? {}) })) })); // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    store.setState({ onMessage: (m: unknown) => { w.__cwOrig(m); apply(); } });
    apply();
  }, o);
}

test('the pictures: Needs you row, approval card, working card, Dev Console window and its history, Settings', async ({ browser }) => {
  const page = await newPage(browser);
  const s = await startTestSession(page, NAME);
  tmuxName = s.tmux; sessionId = s.sessionId;
  // The test project's History holds every earlier run's jobs (a history is kept for good): the browser is shown only this run's.
  await page.route((u) => u.pathname === '/api/console/jobs' && u.searchParams.has('project'), async (route) => {
    const r = await route.fetch();
    const body = (await r.json()) as { jobs: Array<{ id: string; sessionId: string }> };
    await route.fulfill({ response: r, json: { ...body, jobs: body.jobs.filter((j) => j.sessionId === sessionId && (!only || j.id === only)) } });
  });
  const conv = await openWorksheet(page, NAME);
  const card = conv.getByTestId('console-card');

  // Job A: asked for, waiting for the owner.
  const asked = await bridge('/api/mod/console/request', { sessionId, site: SITE, url: fake.url, title: TITLE_A, steps: STEPS_A });
  expect(asked.status, JSON.stringify(asked.json)).toBe(200);
  const idA = String(asked.json?.id);
  await expect(card).toHaveAttribute('data-status', 'waiting', { timeout: 30_000 });
  await expect(card.getByTestId('console-steps').locator('li')).toHaveCount(3);
  await page.mouse.move(0, 0);

  // Step 3: the approval card, Approve and Decline.
  const buttons = await over(page, [card.getByTestId('console-approve'), card.getByTestId('console-decline')], 'cw-e2e-buttons', { grow: 2 });
  await marked(page, conv, 'v2-devconsole-step-card.png', [
    { target: card.getByTestId('console-steps'), label: 'the plan', shape: 'box', at: 'top-right', inside: true },
    { target: buttons, n: 3, shape: 'box', at: 'top-right' },
  ], [card], 6, 12);
  await overOff(page);

  // Step 2: Home's Needs you card, with only this job in it: the other rows of the page (other projects') are left out of the
  // browser's copy of the lists, so the picture is the test project's alone; nothing on the server changes.
  await page.route('**/api/waiting', (route) => route.fulfill({ json: { items: [] } }));
  await page.route((u) => u.pathname === '/api/console/jobs' && !u.search, async (route) => {
    const r = await route.fetch();
    const body = (await r.json()) as { jobs: Array<{ project: string }> };
    await route.fulfill({ response: r, json: { ...body, jobs: body.jobs.filter((j) => j.project === TEST_PROJECT) } });
  });
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await pin(page, { ids: [sessionId], patch: { [sessionId]: { name: NAME, test: false } } });
  const list = page.getByTestId('waiting-list');
  const row = list.getByTestId('waiting-row');
  await expect(row).toHaveCount(1, { timeout: 40_000 });
  await expect(row).toHaveAttribute('data-kind', 'console');
  await expect(row).toBeEnabled();
  const needs = list.locator('xpath=..');
  const count = needs.getByTestId('needs-count');
  await expect(count).toHaveText('1');
  await page.mouse.move(0, 0);
  await page.waitForTimeout(500);
  await marked(page, needs, 'v2-devconsole-step-needs.png', [
    { target: count, n: 2, shape: 'ring', at: 'top-right' },
    { target: row, n: 2, shape: 'box', at: 'bottom-right' },
  ], [needs.getByText('Needs you', { exact: true })], 6, 6);

  // The row opens the session's Conversation window; Approve, and the job runs.
  await row.click();
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await card.getByTestId('console-approve').click();
  await expect(card).toHaveAttribute('data-status', 'approved', { timeout: 30_000 });
  let look = await bridge('/api/mod/console/look', { sessionId, id: idA });
  expect(look.status, JSON.stringify(look.json)).toBe(200);
  let r = await bridge('/api/mod/console/do', { sessionId, id: idA, action: { do: 'click', ref: refOf(textOf(look), 'button', 'APIs & Services') } });
  r = await bridge('/api/mod/console/do', { sessionId, id: idA, action: { do: 'click', ref: refOf(textOf(r), 'link', 'Credentials') } });
  await bridge('/api/mod/console/change', { sessionId, id: idA, text: `Opened APIs & Services > Credentials on ${SITE}`, step: 2 });
  r = await bridge('/api/mod/console/do', { sessionId, id: idA, action: { do: 'click', ref: refOf(textOf(r), 'button', 'Create key') } });
  expect(textOf(r)).toContain(fake.key);
  await bridge('/api/mod/console/change', { sessionId, id: idA, text: `Created a key on ${SITE} project weather-app; saved it to the project's .env as WEATHER_KEY`, step: 3 });
  await expect(card.getByTestId('console-progress')).toHaveText('Working · Step 3 of 3', { timeout: 30_000 });
  await expect(card.getByTestId('console-newest')).toContainText('saved it');
  await page.mouse.move(0, 0);
  // Step 4: the card while it works.
  await marked(page, conv, 'v2-devconsole-step-working.png', [
    { target: card.getByTestId('console-progress'), n: 4, shape: 'box', at: 'top-right' },
    { target: card.getByTestId('console-newest'), label: 'newest change', shape: 'box', at: 'bottom-right', inside: true },
  ], [card], 6, 20);
  const done = await bridge('/api/mod/console/finish', { sessionId, id: idA, summary: `Made a key for the weather app on ${SITE} and saved it to the project's .env as WEATHER_KEY.` });
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  // A finished job leaves the card at once; what it did is in the Dev
  // Console's History. console_finish sends console_job, so the card goes within moments, not at the next 5 s poll.
  await expect(card).toHaveCount(0, { timeout: 4_000 });

  // Job B is approved and running, so the Dev Console window has a live picture beside the History (A, done; B, working).
  const askedB = await bridge('/api/mod/console/request', { sessionId, site: SITE, url: fake.url, title: TITLE_B, steps: ['Open APIs & Services', 'Turn on Maps'] });
  expect(askedB.status, JSON.stringify(askedB.json)).toBe(200);
  const idB = String(askedB.json?.id);
  openJob = idB;
  await expect(card).toHaveAttribute('data-job', idB, { timeout: 30_000 });
  await card.getByTestId('console-approve').click();
  await expect(card).toHaveAttribute('data-status', 'approved', { timeout: 30_000 });
  look = await bridge('/api/mod/console/look', { sessionId, id: idB });
  expect(look.status, JSON.stringify(look.json)).toBe(200);
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Dev Console', exact: true }).click();
  const frame = page.locator('[data-win-id][data-view="devconsole"]');
  const win = frame.getByTestId('devconsole-window');
  await expect(win).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('devconsole-page')).toContainText('Fake Developer Console', { timeout: 40_000 });
  const canvas = win.getByTestId('devconsole-canvas');
  await expect.poll(() => canvas.evaluate((cv: HTMLCanvasElement) => {
    if (!cv.width || !cv.height) return false;
    const d = cv.getContext('2d')!.getImageData(Math.floor(cv.width * 0.9), Math.floor(cv.height * 0.9), 1, 1).data;
    return [11, 110, 110].every((v, i) => Math.abs(d[i] - v) <= 8);
  }), { timeout: 40_000, intervals: [1000] }).toBe(true);
  const history = win.getByTestId('devconsole-history');
  await expect(history.getByTestId('devconsole-job')).toHaveCount(2, { timeout: 30_000 });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(600);
  // Steps 4 and 5: the live picture (watch only) with its Take the wheel button, and the History beside it.
  await expect(win.getByTestId('devconsole-take')).toBeVisible();
  await marked(page, frame, 'v2-devconsole-step-window.png', [
    { target: canvas, n: 4, label: 'the job live (watch only)', shape: 'box', at: 'bottom-right', inside: true },
    { target: win.getByTestId('devconsole-take'), n: 4, label: 'Take the wheel: a plain Chrome you click yourself', shape: 'box', at: 'bottom-left', dx: -220, dy: 40 },
    { target: history, n: 5, label: 'History, newest first', shape: 'box', at: 'top-right', inside: true },
  ], [win.getByTestId('devconsole-page')], 6, 10);

  // Step 5: a finished job opened: its changes first, then every step it took (folded; opened here).
  only = idA; // the History lists just this job, so it is at the top of the picture
  const jobA = history.locator(`[data-testid="devconsole-job"][data-id="${idA}"]`);
  await expect(history.getByTestId('devconsole-job')).toHaveCount(1, { timeout: 30_000 });
  await jobA.getByTestId('devconsole-job-toggle').click();
  const details = jobA.getByTestId('devconsole-details');
  await expect(details.getByTestId('devconsole-changes').locator('li')).toHaveCount(2);
  await details.getByTestId('devconsole-steps-toggle').click();
  await expect(details.getByTestId('devconsole-steps').locator('li')).not.toHaveCount(0);
  await jobA.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await marked(page, frame, 'v2-devconsole-step-history.png', [
    { target: jobA.getByTestId('devconsole-job-toggle'), n: 5, label: 'a job: click to open', shape: 'box', at: 'top-right' },
    { target: details.getByTestId('devconsole-changes'), n: 5, label: 'what it changed', shape: 'box', at: 'top-right', inside: true },
    { target: details.getByTestId('devconsole-steps-toggle'), n: 5, label: 'every step it took', shape: 'box', at: 'bottom-right' },
  ], [jobA], 6, 12);

  // Step 1: Settings › Console helper: the login boxes (made-up values typed for the picture, never saved) and the Sites list.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const sec = page.locator('section[data-card="console-helper"]');
  await sec.scrollIntoViewIfNeeded();
  await expect(sec.getByRole('heading', { name: 'Console helper' })).toBeVisible({ timeout: 20_000 });
  const sites = sec.locator('[data-part="console-sites"]');
  await expect(sites.locator('[data-part="console-site"]')).not.toHaveCount(0, { timeout: 20_000 });
  const mail = sec.getByLabel('Google email');
  const pw = sec.getByLabel('Google password');
  await mail.fill('name@example.com');
  await pw.fill('placeholder-only');
  await page.mouse.move(0, 0);
  await marked(page, sec, 'v2-devconsole-step-settings.png', [
    { target: mail.locator('xpath=..'), n: 1, shape: 'box', at: 'top-right' },
    { target: pw.locator('xpath=..'), n: 1, shape: 'box', at: 'top-right' },
    { target: sec.locator('[data-part="console-save"]'), n: 1, shape: 'box', at: 'top-left' },
    { target: sec.locator('[data-part="console-signin"]'), n: 1, shape: 'box', at: 'top-right', dy: 4 },
    { target: sites, label: 'Sites', shape: 'box', at: 'top-right', inside: true },
  ], [sec.getByRole('heading', { name: 'Console helper' }), sites, sec.getByRole('button', { name: '+ Add' })], 6, 14);
  await page.context().close();
});
