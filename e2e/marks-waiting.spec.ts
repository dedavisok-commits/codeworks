import { test, expect, type Page } from '@playwright/test';
import { newPage as newPageVP, startTestSession, endSession, resetLayout, marked } from './marks-kit-a';

// Marked-up pictures of Home's Needs you card, for the waiting topic (web/src/help/topics/waiting.md) and step 1 of the home
// topic (home.md). CodeWorks
// leaves its own test project out of the list of what waits on the owner, so the rows are made up for the picture, in the
// browser only: the test browser's answer to /api/waiting is replaced by five made-up rows of every kind (the project is the
// test project and nothing in them is real), and the browser's copy of the app state (the e2e hook window.__cwStore) keeps
// only the test session, which is really waiting on a question (Claude's question tool, asked of a haiku session). So no
// other project's row, session or error can be in the picture, and nothing on the server or in any file changes. The picture
// is a crop of the card only. Each badge is the number of the walkthrough step it shows.
const HOMEVP = { width: 2560, height: 1200 };
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, HOMEVP);
const RUN = Date.now().toString(36);
const NAME = 'Login fix';
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let tmuxName = '';

/** Keep only these sessions in the browser's copy of the state, with these fields changed (later updates from the server are
 * filtered the same way, so the picture can't change under the camera). */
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

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxName); } finally { await page.context().close(); }
});

test('Needs you: a session with a question, and one row of every kind', async ({ browser }) => {
  const page = await newPage(browser);
  const s = await startTestSession(page, `${NAME} ${RUN}`);
  tmuxName = s.tmux;
  // The session really asks a question (its card is what the Needs you card answers with buttons).
  await page.evaluate(async ({ t }) => {
    const csrf = (await (await fetch('/api/me')).json()).csrf;
    await fetch(`/api/sessions/${t}/input`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ text: 'Use the AskUserQuestion tool exactly once to ask me "Which size?" with the two options "Small" and "Large". Do nothing else.', submit: true }) });
  }, { t: tmuxName });
  await expect.poll(() => page.evaluate((id) => (window as unknown as { __cwStore: { getState(): { sessions: Array<{ id: string; status: string }> } } }).__cwStore.getState().sessions.find((x) => x.id === id)?.status, s.sessionId), { timeout: 150_000, intervals: [1000] }).toBe('needs_input');

  const now = Date.now();
  const min = 60_000;
  const items = [
    { key: 'demo-answer', kind: 'answer', text: 'q2: Which size should the buttons be?', project: 'test', sessionId: s.sessionId, qid: 'q2', since: now - 6 * min, basis: 'answered' },
    { key: 'demo-step', kind: 'step', text: 'Step 3: Check the button colours on your phone', project: 'test', sessionId: s.sessionId, n: 3, file: '/srv/www/test/.codeworks/task-demo.md', since: now - 50 * min, basis: 'file', firstSeenAt: now - 45 * min },
    { key: 'demo-plan', kind: 'plan', text: 'Pick the final logo', project: 'test', projectPath: '/srv/www/test', file: '/srv/www/test/PLAN.md', since: now - 190 * min, basis: 'file', firstSeenAt: now - 185 * min },
    { key: 'demo-error', kind: 'error', text: 'PHP Warning: Undefined variable $total in checkout.php on line 41', project: 'test', errorId: 1, since: now - 35 * min, basis: 'came-back' },
    { key: 'demo-task', kind: 'task', text: 'Add the sign-in key to the test settings', project: 'test', sessionId: s.sessionId, projectPath: '/srv/www/test', taskId: 'w1', since: now - 20 * min, basis: 'added' },
  ];
  await page.route('**/api/waiting', (route) => route.fulfill({ json: { items } }));
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await pin(page, { ids: [s.sessionId], patch: { [s.sessionId]: { name: NAME, test: false } } });
  const list = page.getByTestId('waiting-list');
  await expect(list.getByTestId('waiting-row')).toHaveCount(5, { timeout: 30_000 });
  const card = list.locator('xpath=..');
  const count = card.getByTestId('needs-count');
  await expect(count).toHaveText('6');
  const session = card.locator(':scope > div').filter({ has: page.getByTestId('needs-line') }).first();
  await expect(session.getByTestId('needs-line')).toBeVisible();
  const rows = list.getByTestId('waiting-row');
  for (let i = 0; i < 5; i++) await expect(rows.nth(i)).toBeEnabled(); // every row can be opened (none says why it can't)
  await page.mouse.move(0, 0);
  await page.waitForTimeout(500);

  // The waiting topic, walkthrough 1 to 3: the count, the session waiting for an answer, and the rows under it.
  await marked(page, card, 'v2-waiting-step-card.png', [
    { target: count, n: 1, shape: 'ring', at: 'top-right' },
    { target: session, n: 2, shape: 'box', at: 'top-right', inside: true, dy: 44 }, // lower, so it doesn't sit on the session's X
    { target: list, n: 3, shape: 'box', at: 'bottom-right', inside: true },
    { target: rows.first().getByTestId('waiting-time'), shape: 'box' }, // point at it for how it was worked out (3): ringed, no badge of its own
    { target: card.getByTestId('needs-clear-all'), n: 6, shape: 'ring', at: 'top-left' }, // 6: Clear all, and the X that clears one row
    { target: list.getByTestId('waiting-clear').first(), n: 6, shape: 'ring', at: 'top-right' },
  ], [card], 6, 6);

  // The home topic, walkthrough 1: the same card, marked for what Home says about it.
  await marked(page, card, 'v2-home-step-needs.png', [
    { target: session, n: 1, shape: 'box', at: 'top-right', inside: true, dy: 44 },
    { target: list, n: 1, shape: 'box', at: 'bottom-right', inside: true },
    { target: card.getByTestId('needs-clear-all'), n: 1, shape: 'ring', at: 'top-left' },
  ], [card], 6, 6);
  await page.context().close();
});
