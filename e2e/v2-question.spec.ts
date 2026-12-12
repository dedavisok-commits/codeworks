import { execFileSync } from 'node:child_process';
import { test, expect, type Page, type Browser } from '@playwright/test';
import { login, shot, apiPost, TMUX_SOCKET, TEST_PROJECT_OPTION, noSnapshot } from './helpers';

/** Claude's input line is empty (the box between the last two rules holds only the ❯, or the "Try …" hint). */
function inputBoxEmpty(scr: string): boolean {
  const lines = scr.split('\n');
  const rules = lines.map((l, i) => (/^\s*─{8,}/.test(l) ? i : -1)).filter((i) => i >= 0);
  if (rules.length < 2) return false;
  const inside = lines.slice(rules[rules.length - 2] + 1, rules[rules.length - 1]).join(' ').replace(/❯/g, '').trim();
  return inside === '' || /^(?:Try "[^"]*"|Press up to edit queued messages)$/.test(inside);
}

// in a long conversation, "Claude is asking you" showed only its title: the card (a Fluent Card,
// overflow hidden) was squashed by the message list's flex column, hiding the answer buttons. A real haiku session
// writes a reply taller than the window, then asks with AskUserQuestion; the answers must be on screen and clickable.
const VP = { width: 5120, height: 1440 };
const NAME = `question check ${Date.now().toString(36)}`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let ended = false;
const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' });

type Live = { id: string; tmux?: string; name?: string };
const findLive = (page: Page) => page.evaluate(async (name) => {
  const r = await (await fetch('/api/sessions')).json() as { sessions: Live[] };
  return r.sessions.find((s) => s.name === name && s.tmux) ?? null;
}, NAME);

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** Take every "waiting for Claude to read it" bubble off the Conversation window's list (this test's own prompts), for a picture. */
async function dropWaiting(conv: import('@playwright/test').Locator) {
  const remove = conv.getByTestId('sent-remove');
  for (let i = 0; i < 10 && await remove.count() > 0; i++) await remove.first().click();
  await expect(conv.getByTestId('sent-waiting')).toHaveCount(0);
}

test('a question at the end of a long conversation shows its answer buttons in full', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'New session' }).first().click();
  const dlg = page.getByRole('dialog', { name: /new Claude session/i });
  await dlg.getByRole('combobox').first().click();
  await page.getByRole('option').filter({ hasText: TEST_PROJECT_OPTION }).click();
  await dlg.getByLabel(/^Name/).fill(NAME);
  await dlg.getByRole('radio', { name: /^Haiku/ }).check();
  await dlg.getByRole('radio', { name: 'Ask me first', exact: true }).check();
  const low = dlg.getByRole('radio', { name: 'Low', exact: true });
  if (await low.count()) await low.check();
  await noSnapshot(dlg);
  await dlg.getByRole('checkbox', { name: /Remote Control/ }).setChecked(false);
  await dlg.getByRole('button', { name: 'Start session' }).click();
  await expect(dlg).toHaveCount(0);

  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => findLive(page), { timeout: 20_000 }).not.toBeNull();
  tmuxName = (await findLive(page))!.tmux!;
  await expect.poll(screen, { timeout: 30_000 }).toMatch(/─{8,}/);
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();

  const conv = page.locator('[data-dock-id][data-view="conversation"]');
  const say = async (text: string) => {
    await conv.locator('textarea').fill(text);
    await conv.getByRole('button', { name: 'Send' }).click();
    await expect(conv.locator('textarea')).toHaveValue('');
  };
  // a message carrying a screenshot path was typed into Claude's input line but
  // never sent; Claude Code swallowed the Enter while it turned the path into "[Image #1]". It must send by itself.
  // A picture of its own (this window, cropped), never another spec's screenshot, which may be an old whole page.
  const img = test.info().outputPath('conversation.png');
  await conv.screenshot({ path: img });
  await say(`What colour is the background of this screenshot? Reply with one word. Do not use any tools or agents. ${img}`);
  // Sent: the input line is empty and the message sits in the conversation above it, either as "[Image #1]" (Claude Code
  // up to 2.1.3xx turned the path into an attached picture) or with the path as typed (2.1.330 keeps the text, 2026-11-23).
  await expect.poll(() => { const s = screen(); return /\[Image #1\]|What colour is the background/.test(s) && inputBoxEmpty(s) === true; }, { timeout: 30_000 }).toBe(true);
  // A reply taller than the window, so the list scrolls. Sent at once, while Claude may still be busy with the first:
  // a queued message counts as sent (no "didn't send" warning).
  await say('Then reply with the words "line 1" to "line 60", each on its own line, and nothing else. Do not use any tools.');
  await expect(conv.getByText(/didn't send/)).toHaveCount(0);
  // Claude's reply itself ("line 59" then "line 60"), not the message asking for it, which also names "line 60".
  await expect(conv.getByText(/line 59\W+line 60/)).toBeVisible({ timeout: 120_000 });
  // The message shows once: never again in the row that says what Claude is doing ("Prompt: …", 2026-10-16).
  await expect(conv.getByText(/to "line 60"/)).toHaveCount(1);
  // Then a question.
  await say('Use the AskUserQuestion tool exactly once to ask me "Which colour do you like?" with the two options "Red" and "Blue". Do nothing else.');
  const card = conv.getByText('Claude is asking you');
  await expect(card).toBeVisible({ timeout: 120_000 });
  const red = conv.getByRole('radio', { name: /^Red/ });
  const blue = conv.getByRole('radio', { name: /^Blue/ });
  await expect(red).toBeInViewport({ ratio: 1, timeout: 15_000 });
  await expect(blue).toBeInViewport({ ratio: 1 });
  await expect(conv.getByRole('button', { name: "Don't answer" })).toBeInViewport({ ratio: 1 });
  await expect(red).toBeEnabled({ timeout: 15_000 }); // the terminal really shows the picker
  await expect(conv.getByText(/didn't send/)).toHaveCount(0);
  // Only the Conversation window: a whole page can show other projects' names.
  // The screenshot-path message sent first is still shown as waiting (Claude is busy with the question): this test's own
  // prompt, not part of the picture, so its waiting bubble is taken off the list first ("Stop showing this waiting
  // message here": it doesn't take the message back from Claude).
  await dropWaiting(conv);
  await conv.screenshot({ path: shot('v2-question-long-conversation.png') });
  // One click answers it in the terminal.
  await red.click();
  await expect(conv.getByText(/Answered\. Waiting for Claude|Claude is asking you/).first()).toBeVisible();
  await expect.poll(screen, { timeout: 60_000 }).not.toMatch(/Which colour do you like\?[\s\S]*Blue[\s\S]*Esc/);

  // he typed a message in the Conversation box instead of answering an open
  // question; Send typed it into the question (its Enter picked an answer) and the message was lost. Since 2026-10-26
  // (services/pickerReply.ts) Send types it into the question's "Type something" box as his answer, and says so.
  await expect.poll(() => inputBoxEmpty(screen()), { timeout: 60_000 }).toBe(true); // Claude finished with the first one
  await say('Use the AskUserQuestion tool exactly once to ask me "Which size?" with the two options "Small" and "Large". Do nothing else.');
  await expect(conv.getByRole('radio', { name: /^Small/ })).toBeVisible({ timeout: 120_000 });
  // The note under the tools shows only while the window has room: with a question open, a short window folds the tools
  // (and the note) behind one Tools button (conversation.tsx SHORT_WITH_QUESTION).
  if (await conv.locator('[data-short="true"]').count() === 0) await expect(conv.getByTestId('composer-dismiss-note')).toBeVisible({ timeout: 15_000 });
  await say('Skip that question. Reply with only the word PINEAPPLE.');
  await expect(conv.getByTestId('composer-picker-note')).toContainText('went in as your answer', { timeout: 30_000 });
  await expect.poll(screen, { timeout: 30_000 }).toMatch(/Which size\?[\s\S]*→\s*Skip that question\. Reply with only the word PINEAPPLE\./);
  await expect(conv.getByText('PINEAPPLE', { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect.poll(screen).not.toMatch(/Which size\?[\s\S]*Large[\s\S]*Esc to cancel/);
  await expect(conv.getByText(/Not sent|didn't send/)).toHaveCount(0);
  await dropWaiting(conv);
  await conv.screenshot({ path: shot('v2-question-message-instead.png') });
  await page.context().close();
});

async function endSession(browser: Browser) {
  if (ended) return;
  const page = await newPage(browser);
  const tmux = tmuxName || (await findLive(page))?.tmux;
  if (tmux) await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE');
  ended = true;
  await page.context().close();
}

test('cleanup: end the test session', async ({ browser }) => { await endSession(browser); });
test.afterAll(async ({ browser }) => { await endSession(browser); });
