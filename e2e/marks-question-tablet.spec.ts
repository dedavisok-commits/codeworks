import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { apiPost, clipAroundMarks, login, markUp, shot, TEST_PROJECT, type Mark } from './helpers';
import { endSession, resetLayout } from './marks-kit-a';

// Marked-up pictures for the Help topics on question cards, the Terminal window and the Conversation window, at tablet size
// with on-screen touch only. Only against the test copy of e2e/question-cards-tablet.spec.ts, whose Claude is a stand-in, so
// each picture is a crop of one window of the test project.
test.skip(process.env.CW_COPY !== 'cards', 'Pictures are taken only against the test copy with the stand-in Claude (see question-cards-tablet.spec.ts).');
test.setTimeout(120_000);

const TABLET = { width: 1480, height: 924 };
const LAYOUT = { cols: [
  { id: 'c1', size: 55, windows: [{ id: 'w1', view: 'conversation', size: 100, scale: 1 }] },
  { id: 'c2', size: 45, windows: [{ id: 'w2', view: 'terminal', size: 100, scale: 1 }] },
] };
const opts = (...l: string[]) => l.map((label) => ({ label, description: `About ${label}` }));
const COLOR = { question: 'Which color do you prefer?', header: 'Color', options: opts('Red', 'Green', 'Blue') };
const SIDES = { question: 'Which sides do you want?', header: 'Sides', options: opts('Fries', 'Salad', 'Soup'), multiSelect: true };
const when = () => new Date().toISOString();

async function marked(page: Page, frame: Locator, name: string, marks: Mark[]) {
  const m = await markUp(page, marks, { within: frame });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, [frame], 0) }); } finally { await m.clear(); }
}

test('a card with the keyboard up, the touch keys, a step opened', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: TABLET, screen: TABLET, deviceScaleFactor: 2, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  // The plain renderer: headless Chrome doesn't always show xterm's WebGL canvas in a picture.
  await page.addInitScript(() => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, t: string, ...a: unknown[]) { return t === 'webgl2' ? null : (real as (...x: unknown[]) => unknown).call(this, t, ...a); } as typeof real; });
  await login(page);
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: LAYOUT }, 'PUT');
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: 'Help pictures' });
  const tmux = r.json.tmux as string, id = r.json.sessionId as string;
  try {
    await page.reload();
    await page.getByRole('button', { name: 'Home', exact: true }).tap();
    const row = page.locator('tr', { hasText: 'Help pictures' }).first();
    await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).tap(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
    await row.getByRole('button', { name: 'Open', exact: true }).tap();
    const conv = page.locator('[data-win-id][data-view="conversation"]').first();
    const term = page.locator('[data-win-id][data-view="terminal"]').first();
    await expect(conv).toBeVisible({ timeout: 20_000 });
    const ask = (what: unknown) => fs.writeFileSync(path.join(process.env.CW_FAKE_DIR!, `${id}.json`), JSON.stringify(what));

    ask({ tool: 'toolu_p1', questions: [COLOR, SIDES], lines: [
      { type: 'assistant', message: { id: 'm1', model: 'claude-test', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bad', name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }] }, timestamp: when() },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bad', content: 'FAIL  src/colors.test.ts\n  3 tests failed', is_error: true }] }, timestamp: when() },
    ] });
    const card = conv.getByTestId('question-card');
    await expect(card.getByRole('radio', { name: /Red/ })).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId('term-keys').waitFor();
    await expect.poll(() => page.locator('[data-win-id][data-view="terminal"] .xterm-screen').count()).toBeGreaterThan(0);
    await page.waitForTimeout(800);
    await marked(page, term, 'v2-terminal-touch-keys.png', [
      { target: page.getByTestId('term-key-1'), n: 1, label: 'pick an answer', shape: 'box' },
      { target: page.getByTestId('term-key-Up'), n: 2, label: 'move and choose', shape: 'box' },
      { target: page.getByTestId('term-keyboard'), n: 3, label: 'opens the keyboard', shape: 'box', at: 'top-right', dy: -44 },
    ]);

    await card.getByRole('radio', { name: /Green/ }).tap();
    await card.getByLabel(`Type something else for: ${SIDES.question}`).tap();
    await page.setViewportSize({ width: TABLET.width, height: 554 });
    await page.waitForTimeout(700);
    await marked(page, conv, 'v2-question-tablet-keyboard.png', [
      { target: card.getByText('Which color do you prefer?'), n: 1, label: 'the question stays in view', shape: 'box' },
      { target: conv.getByTestId('card-bar').getByRole('button', { name: 'Send answers' }), n: 2, label: 'Send stays on screen', shape: 'box', at: 'top-right' },
    ]);
    await page.setViewportSize({ width: TABLET.width, height: 1300 }); // room for the whole row in one picture
    await page.waitForTimeout(500);
    await card.getByRole('checkbox', { name: /Soup/ }).tap();
    await card.getByRole('button', { name: 'Send answers' }).tap();
    await expect(conv.getByTestId('ask-answer').first()).toBeVisible({ timeout: 25_000 });
    const chip = conv.locator('[data-testid="step-chip"][data-failed="true"]');
    await chip.tap();
    await expect(conv.getByTestId('step-output')).toContainText('3 tests failed');
    await marked(page, conv, 'v2-conv-step-open.png', [
      { target: chip, n: 1, label: 'red: this step failed. Tap to open', shape: 'box' },
      { target: conv.getByTestId('step-output'), n: 2, label: 'what came back', shape: 'box', at: 'top-right' },
      { target: conv.getByTestId('ask-row').first(), n: 3, label: 'the question and your answer', shape: 'box' },
    ]);
  } finally {
    await endSession(page, tmux);
    await resetLayout(page);
    await ctx.close();
  }
});
