import { test, expect, type Locator } from '@playwright/test';
import { tmux, hideForShot } from './helpers';
import { newPage as newPageVP, resetLayout, startTestSession, endSession, homeRow, marked, keepOnly } from './marks-kit-a';

// Marked-up pictures of the Home page for its Help walkthrough (web/src/help/topics/home.md).
// Home lists every project and session on the box, so each picture is ONE card with only the test project's rows left
// in it (the other rows are hidden while the picture is taken): the Sessions card and the Projects card. Each badge is
// the number of the walkthrough step it shows.
const HOMEVP = { width: 2560, height: 1200 };
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, HOMEVP);
const RUN = Date.now().toString(36);
const NAME = `marks home ${RUN}`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let tmuxName = '';

async function blankCounts(show: import('@playwright/test').Locator) {
  // "Show: All (153)": how many sessions the box has is live data of the owner's, so the picture keeps the word and drops the count.
  await show.evaluate((el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) n.textContent = (n.textContent ?? '').replace(/ \(\d+\)/, '');
    const i = (el.matches('input') ? el : el.querySelector('input')) as HTMLInputElement | null;
    if (i) i.value = i.value.replace(/ \(\d+\)/, '');
  });
}

const sessionsCard = (page: import('@playwright/test').Page) => page.locator('div').filter({ has: page.getByTestId('home-show') }).filter({ has: page.locator('table') }).last();
const capture = () => tmux('capture-pane', '-p', '-J', '-t', `=${tmuxName}:`);

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxName); } finally { await page.context().close(); }
});

test('Sessions card: find, open, rename, end; then Resume on the ended one', async ({ browser }) => {
  const page = await newPage(browser);
  const s = await startTestSession(page, NAME);
  tmuxName = s.tmux;
  // A conversation to keep, so the session still has a row once it has ended.
  await expect.poll(capture, { timeout: 40_000 }).toMatch(/─{8,}/);
  await page.evaluate(async ({ t }) => {
    const csrf = (await (await fetch('/api/me')).json()).csrf;
    await fetch(`/api/sessions/${t}/input`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ text: 'Reply with only the word KIWI.', submit: true }) });
  }, { t: tmuxName });
  await expect.poll(capture, { timeout: 90_000 }).toMatch(/KIWI/);

  const row = await homeRow(page, NAME);
  const card = sessionsCard(page);
  await page.getByTestId('home-show').click(); await page.getByRole('option', { name: /^All/ }).click();
  await page.getByTestId('home-sort').click(); await page.getByRole('option', { name: 'Open first' }).click();
  const undo = await keepOnly(card, 'tbody tr', NAME);
  const head = card.getByTestId('home-show').locator('xpath=..');
  await hideForShot(card.getByRole('button', { name: 'Show more' }).or(card.locator('button', { hasText: /^Show more$/ })).first()).catch(() => undefined);
  await blankCounts(card.getByTestId('home-show'));
  await page.mouse.move(0, 0);

  // Walkthrough 2: the five ways to find a session.
  await marked(page, card, 'v2-home-step-find.png', [
    { target: card.getByPlaceholder('Search everything that was said…'), n: 2, label: 'search', shape: 'box' },
    { target: card.getByTestId('home-show'), n: 2, label: 'Show', shape: 'box' },
    { target: card.getByTestId('home-sort'), n: 2, label: 'Sort', shape: 'box' },
    { target: card.getByRole('combobox').nth(2), n: 2, label: 'project', shape: 'box' },
    { target: card.getByTestId('home-show-tests'), n: 2, label: 'tests', shape: 'box' },
  ], [head, row]);

  // Walkthrough 3, 9 and 10: Open, the pencil (rename) and End on a running session's row.
  await marked(page, card, 'v2-home-step-row.png', [
    { target: row.getByRole('button', { name: 'Open', exact: true }), n: 3, shape: 'box' },
    { target: row.getByRole('button', { name: 'End', exact: true }), n: 10, at: 'top-right', shape: 'box' },
    { target: row.locator('button').first(), n: 9, label: 'rename', shape: 'box' },
  ], [row, head], 3);
  await undo();

  // Walkthrough 4: End it (the conversation is kept), then Resume shows on its row.
  await row.getByRole('button', { name: 'End', exact: true }).click();
  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByTestId('home-show-tests').click();
  const ended = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return ended.getByRole('button', { name: 'Resume' }).count(); }, { timeout: 60_000, intervals: [2000] }).toBeGreaterThan(0);
  const undo2 = await keepOnly(card, 'tbody tr', NAME);
  await marked(page, card, 'v2-home-step-resume.png', [
    { target: ended.getByRole('button', { name: 'Resume' }), n: 4, shape: 'box' },
  ], [ended, head]);
  await undo2();
  await page.context().close();
});

test('Projects card: New project, Interview me, From handoff, New session; Continue last', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const card = page.getByTestId('new-project').locator('xpath=../..');
  await expect(card.getByRole('button', { name: 'Continue last' }).first()).toBeVisible({ timeout: 20_000 });
  const undo = await keepOnly(card, ':scope > div + div', 'test', 'span');
  const head = page.getByTestId('new-project').locator('xpath=..');
  const row: Locator = card.locator(':scope > div + div:not([data-e2e-hidden])').first();
  await expect(row.getByRole('button', { name: 'Continue last' })).toBeVisible();
  // 8: the header's four buttons and the project's own New session and Interview me; 6: Continue last (its badge below the
  // button, so it doesn't cover the project's name above it).
  await marked(page, card, 'v2-home-step-projects.png', [
    { target: page.getByTestId('new-project'), n: 8, shape: 'box' },
    { target: head.getByRole('button', { name: 'Interview me' }), n: 8, shape: 'box', at: 'top-right' },
    { target: page.getByTestId('from-handoff'), n: 8, shape: 'box' },
    { target: head.getByRole('button', { name: 'New session' }), n: 8, shape: 'box', at: 'top-right' },
    { target: row.getByRole('button', { name: 'Continue last' }), n: 6, shape: 'box', at: 'bottom-left' },
    { target: row.getByRole('button', { name: 'New session' }), n: 8, shape: 'box', at: 'bottom-right' },
    { target: row.getByRole('button', { name: 'Interview me' }), n: 8, shape: 'box', at: 'bottom-right' },
  ], [head, row], 3);
  await undo();
  await page.context().close();
});
