import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures of a question card for its Help walkthrough (web/src/help/topics/question-cards.md), the owner
// Against the live service, in a
// haiku session of its own in the test project: haiku is asked to use its question tool, and the card that comes is the
// real one. Each badge is the number of the walkthrough step the picture shows. Pictures are crops of the Conversation
// window only. When Claude doesn't ask in time, the picture is left as it was.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `question marks ${RUN}`;
const TWO = 'Use the AskUserQuestion tool exactly once, with TWO questions in that one call. Question 1: header "Colour", question '
  + '"Which colour do you like?", pick one, options "Red" (description "A warm colour") and "Blue" (description "A cool colour"). '
  + 'Question 2: header "Extras", question "Which extras do you want?", multiSelect true, options "Stripes" (description "Thin lines") '
  + 'and "Dots" (description "Round spots"). Do nothing else.';
const ONE = 'Use the AskUserQuestion tool exactly once to ask me "Which size?" with the two options "Small" and "Large". Do nothing else.';
test.setTimeout(420_000);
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

test('a card with two questions: read it, pick, send; then one to decline', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openWorksheet(page);
  const say = async (text: string) => {
    await conv.locator('textarea').fill(text);
    await conv.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(conv.locator('textarea')).toHaveValue('');
  };
  await say(TWO);
  const card = conv.locator('.fui-Card', { hasText: 'Claude has 2 questions for you' });
  await expect(card).toBeVisible({ timeout: 150_000 });
  const red = card.getByRole('radio', { name: /^Red/ });
  const stripes = card.getByRole('checkbox', { name: /^Stripes/ });
  await expect(red).toBeEnabled({ timeout: 20_000 }); // the terminal really shows the picker
  await card.scrollIntoViewIfNeeded();
  const title = card.getByText('Claude has 2 questions for you');

  // Walkthrough 1: read the card: the title, a question's label, the question, "(pick any)".
  await marked(page, conv, 'v2-question-step-read.png', [
    { target: title, n: 1, shape: 'box', at: 'top-right' },
    { target: card.getByText('Colour', { exact: true }), n: 1 },
    { target: card.getByText('Which colour do you like?'), n: 1, shape: 'box', at: 'top-right' },
    { target: card.getByText('(pick any)'), n: 1, at: 'top-right' },
  ], [card]);

  // Walkthrough 2 and 3: pick (round marks pick one, square marks tick), type your own words, Send answers.
  await red.click();
  await stripes.click();
  const send = card.getByRole('button', { name: 'Send answers' });
  await expect(send).toBeEnabled();
  const other = card.getByRole('textbox').first();
  await marked(page, card, 'v2-question-step-pick.png', [
    { target: red.locator('svg').first(), n: 2, at: 'top-left' }, // the round mark of the picked option, and the square mark of the ticked one: their badges stay clear of the words and of the boxes
    { target: stripes.locator('svg').first(), n: 2, at: 'top-left' },
    { target: other, n: 3, label: 'or your own words', shape: 'box', at: 'bottom-right', inside: true }, // inside the empty end of the box: outside, it sat on the box's lower edge
    { target: send, n: 2, label: 'then send: greyed out until all are answered', at: 'top-right', dx: 535, dy: 33 }, // beside the button, in the empty part of its row: above it the label sat on the box's lower edge
  ], [card], 4);

  // Walkthrough 4 (the "Answered. Waiting for Claude to carry on..." note) is not taken: it shows only once the answers
  // are in, and by then the terminal's picker has closed and the card has stepped aside at once.
  await send.click();
  await expect(card).toHaveCount(0, { timeout: 90_000 });

  // Walkthrough 5: rather not answer. Don't answer, and the amber note over the message box.
  await expect.poll(async () => (await conv.getByText('Working').count()) + (await conv.getByText(/Running|Thinking/).count()), { timeout: 90_000 }).toBeLessThan(1).catch(() => undefined);
  await say(ONE);
  const card1 = conv.locator('.fui-Card', { hasText: 'Claude is asking you' });
  await expect(card1).toBeVisible({ timeout: 150_000 });
  await expect(card1.getByRole('radio', { name: /^Small/ })).toBeEnabled({ timeout: 20_000 });
  const note = conv.getByTestId('composer-dismiss-note');
  await expect(note).toBeVisible({ timeout: 15_000 });
  const dont = card1.getByRole('button', { name: "Don't answer" });
  await dont.scrollIntoViewIfNeeded(); // the note above the message box made the list a little shorter
  await page.waitForTimeout(400);
  await marked(page, conv, 'v2-question-step-decline.png', [
    { target: dont, n: 5, label: "or decline: same as Esc in the terminal", at: 'top-right', dx: 390, dy: 30 }, // beside the button, in the empty part of its row: above it the label sat on the box's lower edge
    { target: note, n: 5, label: 'a message here closes the question too', shape: 'box', at: 'top-right', dx: 340, dy: 26 }, // to the right of the note, in the empty part of its row: below it the label covered the message box's hint
  ], [card1, conv.locator('textarea')]);
  await dont.click();
  await expect(card1).toHaveCount(0, { timeout: 60_000 });
  await page.context().close();
});

// A question whose options carry sketches (AskUserQuestion "preview"): the card has a Notes box instead of the box for your
// own words, and a lone one waits for Send answer (2026-10-26).
const SKETCH = `Testing a UI. Do nothing else: call the AskUserQuestion tool exactly once with exactly this input JSON (keep every preview exactly). Input: ${JSON.stringify({ questions: [{
  question: 'Which layout for the sign-in page?', header: 'Layout', multiSelect: false,
  options: [
    { label: 'Centered', description: 'One box in the middle', preview: '+----------------+\n|                |\n|   [ sign in ]  |\n|                |\n+----------------+' },
    { label: 'Split', description: 'Picture left, box right', preview: '+--------+-------+\n| photo  | [sign |\n|        |  in ] |\n+--------+-------+' },
  ],
}] })}`;

test('a question with sketches: pick, add notes, Send answer', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openWorksheet(page);
  await expect.poll(async () => (await conv.getByText('Working').count()) + (await conv.getByText(/Running|Thinking/).count()), { timeout: 90_000 }).toBeLessThan(1).catch(() => undefined);
  await conv.locator('textarea').fill(SKETCH);
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conv.locator('textarea')).toHaveValue('');
  const card = conv.locator('.fui-Card', { hasText: 'Claude is asking you' });
  await expect(card).toBeVisible({ timeout: 150_000 });
  const split = card.getByRole('radio', { name: /^Split/ });
  await expect(split).toBeEnabled({ timeout: 20_000 });
  await split.click();
  const notes = card.getByRole('textbox', { name: /^Notes \(optional\)/ });
  await notes.fill('Keep the photo small on phones');
  const send = card.getByRole('button', { name: 'Send answer' });
  await expect(send).toBeEnabled();
  await card.scrollIntoViewIfNeeded();
  await marked(page, card, 'v2-question-step-sketch.png', [
    { target: split.locator('svg').first(), n: 1, label: 'pick an option', at: 'top-left' },
    { target: notes, n: 2, label: 'notes on your pick (optional)', shape: 'box', at: 'bottom-right', inside: true },
    { target: send, n: 3, label: 'then Send answer', at: 'top-right', dx: 300, dy: 30 },
  ], [card], 4);
  await send.click();
  await expect(card).toHaveCount(0, { timeout: 90_000 });
  await page.context().close();
});
