import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { apiPost, TMUX_SOCKET, TEST_PROJECT } from './helpers';
import { RUN, ghostOver, newPage, startSession, endSession, openWorksheet, addWindow, win, head, marked, local, statusOf, type TestSession } from './marks-kit';

// Marked-up pictures of the Ask AI window for its Help walkthrough (web/src/help/topics/askclaude.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. The question is typed in the window; Claude's side is played by this
// spec, as the codeworks-bridge mod would (POST /api/mod/ask-claude/helper and /answer with the session's own key and the
// session's id), straight after the question is asked, so the pictures hold whatever the real Claude in the session does.
// Every picture is a crop of one window of the test project; each badge is the number of the walkthrough step it shows.
const NAME = `marks ask claude ${RUN}`;
const Q = 'Which folder is this session working in?';
const A = `${TEST_PROJECT}, the test project. It is where Claude was started, and every file it reads or writes here is under that folder.`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;

test.afterAll(async ({ browser }) => { await endSession(browser, s); });

test('setup: a haiku session in the test project', async ({ browser }) => {
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
  // One cheap turn, so the Conversation window has a message to put the answer's note after.
  const page = await newPage(browser);
  const sent = await apiPost(page, `/api/sessions/${s.tmux}/input`, { text: 'Reply with only the word: ok', submit: true });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  await expect.poll(() => statusOf(page, s!.sessionId), { timeout: 90_000, intervals: [1000] }).toBe('working');
  await expect.poll(() => statusOf(page, s!.sessionId), { timeout: 90_000, intervals: [1000] }).toBe('idle');
  await page.context().close();
});

test('the window: ask, open, a helper, the answer, its three buttons, Edit & resubmit, Accepted', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const ask = await addWindow(page, 'Ask AI', 'askclaude');
  const card = ask.locator('[data-testid="ask-claude-question"][data-qid="q1"]');
  const input = ask.getByRole('textbox', { name: 'Your question' });
  const askBtn = ask.getByRole('button', { name: 'Ask', exact: true });
  const bridge = (route: string, body: Record<string, unknown>) => local(`/api/mod/ask-claude/${route}`, { sessionId: s!.sessionId, id: 'q1', ...body }, s!.tmux);

  // Walkthrough 1: the question typed in the box, and the Ask button.
  await input.fill(Q);
  await marked(page, ask, 'v2-askclaude-step-box.png', [
    { target: input, n: 1, label: 'type your question', shape: 'box', at: 'top-right', inside: true },
    { target: askBtn, shape: 'box' },
  ], [head(ask)], 20, 3);

  // Walkthrough 2: it is on the list as q1, Open, with the time and where it stands.
  await input.press('Enter');
  await expect(card).toHaveAttribute('data-status', 'open');
  await expect(card.getByTestId('ask-claude-state')).toBeVisible();
  await marked(page, ask, 'v2-askclaude-step-open.png', [
    { target: card.locator('xpath=./div[1]'), n: 2, label: 'q1 · Open · when you asked it', shape: 'box', at: 'top-right' },
    { target: card.getByTestId('ask-claude-state'), n: 2, label: 'where it stands', shape: 'box', at: 'bottom-right', inside: true },
  ], [head(ask), card], 20, 6);

  // Walkthrough 3: Claude hands it to a background helper: the badge says so, with a spinner.
  expect((await bridge('helper', {})).status).toBe(200);
  await expect(card).toHaveAttribute('data-status', 'helper', { timeout: 20_000 });
  await marked(page, ask, 'v2-askclaude-step-helper.png', [
    { target: card.getByText('Being looked into by a helper', { exact: false }).first(), n: 3, shape: 'box', at: 'top-right' },
    { target: card.getByTestId('ask-claude-state'), n: 3, shape: 'box', at: 'bottom-right', inside: true },
  ], [head(ask), card], 20, 6);

  // Walkthrough 4 and 5: the answer with Copy, and the three buttons.
  expect((await bridge('answer', { answer: A })).status).toBe(200);
  await expect(card).toHaveAttribute('data-status', 'answered', { timeout: 20_000 });
  await expect(card.getByTestId('ask-claude-answered-at')).toContainText('found by a helper');
  const copy = card.getByTitle('Copy the answer');
  const accept = card.getByRole('button', { name: 'Accepted', exact: true });
  const deeper = card.getByRole('button', { name: 'Dig deeper', exact: true });
  const edit = card.getByRole('button', { name: 'Edit & resubmit', exact: true });
  await marked(page, ask, 'v2-askclaude-step-answer.png', [
    { target: await ghostOver(page, [card.getByTestId('ask-claude-answer'), card.getByTestId('ask-claude-answered-at'), copy], 'g-answer'), n: 4, shape: 'box', at: 'top-right' },
    { target: accept, n: 5, shape: 'box', at: 'bottom-left' },
    { target: deeper, n: 5, shape: 'box', at: 'bottom-left' },
    { target: edit, n: 5, shape: 'box', at: 'bottom-left' },
  ], [head(ask), card], 20, 6);

  // The one-line note in the Conversation window when the answer came in.
  const conv = win(page, 'conversation');
  const note = conv.getByTestId('ask-claude-note').first();
  await expect(note).toBeVisible({ timeout: 20_000 });
  await marked(page, conv, 'v2-askclaude-step-note.png', [
    { target: note, n: 4, label: 'the note in the Conversation window', shape: 'box', at: 'top-right' },
  ], [note], 20, 3);

  // Walkthrough 5: Edit & resubmit opens a box with the question in it.
  await edit.click();
  const reword = ask.getByRole('textbox', { name: 'Reworded question' });
  await expect(reword).toBeVisible();
  const resubmit = ask.getByRole('button', { name: 'Resubmit', exact: true });
  await marked(page, ask, 'v2-askclaude-step-edit.png', [
    { target: reword, n: 5, label: 'reword it here', shape: 'box', at: 'top-right', inside: true },
    { target: resubmit, n: 5, shape: 'box', at: 'bottom-left' },
  ], [head(ask), card], 20, 3);
  await ask.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Walkthrough 5: Accepted closes it and folds it under "Show accepted".
  await accept.click();
  await expect(card).toHaveCount(0);
  const shown = ask.getByRole('button', { name: /Show accepted \(1\)/ });
  await expect(shown).toBeVisible();
  await marked(page, ask, 'v2-askclaude-step-accepted.png', [
    { target: shown, n: 5, label: 'accepted: click to show it again', shape: 'box', at: 'bottom-right' },
  ], [head(ask), shown], 20, 3);
  await page.context().close();
});
