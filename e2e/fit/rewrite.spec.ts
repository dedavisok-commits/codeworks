import { test, expect, type Page } from '@playwright/test';
import { markUp, clipAroundMarks, shot } from '../helpers';

// Rewrite and Revert in the message box, end to end in a real Chromium: the real Conversation message box
// (web/fit/main.tsx ?show=composer) for a pretend session of the test project. Every /api request is answered here, so the
// rewrite comes from a stand-in, never from Claude, and nothing reaches a CodeWorks, a session or a project. It also takes the
// Conversation and Rewrite help topics' pictures (crops of the message box only): docs/screenshots/v2-conv-rewrite.png and
// v2-rewrite-working.png.

/** Every /api request answered here; the rewrites asked for and the messages sent are counted. */
async function answerApi(page: Page, o: { holdRewrite?: boolean } = {}) {
  const seen = { rewrites: [] as string[], sent: [] as string[] };
  let release: (() => void) | null = null;
  await page.route('**/api/**', async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.endsWith('/rewrite')) {
      const text = (route.request().postDataJSON() as { text: string }).text;
      seen.rewrites.push(text);
      if (o.holdRewrite) await new Promise<void>((r) => { release = r; });
      return route.fulfill({ json: { text: 'Add a notes column to the parts table, then run the tests.' } });
    }
    if (u.pathname.endsWith('/input')) { seen.sent.push(String((route.request().postDataJSON() as { text: string }).text)); return route.fulfill({ json: { sent: true } }); }
    if (u.pathname === '/api/me') return route.fulfill({ json: { csrf: 'fit' } });
    if (u.pathname === '/api/exam-mode') return route.fulfill({ json: { exam: null } });
    return route.fulfill({ json: {} });
  });
  return { seen, release: () => release?.() };
}

test('Rewrite replaces the text without sending it, and Revert brings his words back', async ({ page }) => {
  const api = await answerApi(page);
  await page.setViewportSize({ width: 1000, height: 500 });
  await page.goto('/index.html?show=composer&win=900x400');
  const w = page.getByTestId('fit-window');
  const box = w.locator('textarea');
  const rewrite = w.getByTestId('composer-rewrite');
  await expect(rewrite).toBeDisabled();
  await box.fill('add notes colum to parts table and run tests');
  await expect(rewrite).toBeEnabled();
  // Rewrite sits right above Dictate.
  const rb = (await rewrite.boundingBox())!, mb = (await w.getByTestId('mic-button').boundingBox())!;
  expect(rb.y + rb.height).toBeLessThanOrEqual(mb.y + 1);

  await rewrite.click();
  await expect(box).toHaveValue('Add a notes column to the parts table, then run the tests.');
  expect(api.seen.rewrites).toEqual(['add notes colum to parts table and run tests']);
  expect(api.seen.sent).toEqual([]);
  // The cursor stayed in the box (a tablet's keyboard stays up).
  await expect(box).toBeFocused();

  const revert = w.getByTestId('composer-revert');
  await expect(revert).toBeVisible();
  const m = await markUp(page, [{ target: rewrite, n: 1, label: 'Rewrite', shape: 'box' }, { target: revert, n: 2, label: 'Revert', shape: 'box' }], { within: w });
  try { await page.screenshot({ path: shot('v2-conv-rewrite.png'), clip: await clipAroundMarks(m, w, [w.getByTestId('composer-tools'), box, w.getByRole('button', { name: 'Send', exact: true })], 16) }); } finally { await m.clear(); }

  // A reload keeps the rewrite and his original.
  await page.reload();
  await expect(box).toHaveValue('Add a notes column to the parts table, then run the tests.');
  await w.getByTestId('composer-revert').click();
  await expect(box).toHaveValue('add notes colum to parts table and run tests');
  await expect(w.getByTestId('composer-revert')).toHaveCount(0);
  expect(api.seen.sent).toEqual([]);
});

test('typing while it rewrites keeps his text, with a note', async ({ page }) => {
  const api = await answerApi(page, { holdRewrite: true });
  await page.goto('/index.html?show=composer&win=900x400');
  const w = page.getByTestId('fit-window');
  const box = w.locator('textarea');
  await box.fill('first words');
  await w.getByTestId('composer-rewrite').click();
  await expect(w.getByTestId('composer-rewrite')).toContainText('Rewriting');
  // The Rewrite help topic's picture of a rewrite under way (a crop of the message box only).
  const m = await markUp(page, [{ target: w.getByTestId('composer-rewrite'), n: 2, label: 'Rewriting…', shape: 'box' }], { within: w });
  try { await page.screenshot({ path: shot('v2-rewrite-working.png'), clip: await clipAroundMarks(m, w, [box, w.getByRole('button', { name: 'Send', exact: true })], 16) }); } finally { await m.clear(); }
  await box.pressSequentially(' and more');
  api.release();
  await expect(w.getByText('Your text changed while it was being rewritten, so it was left as is. Press Rewrite again.')).toBeVisible();
  await expect(box).toHaveValue('first words and more');
});

test('a short window keeps Rewrite, Dictate and Send in one row inside the window', async ({ page }) => {
  await answerApi(page);
  await page.goto('/index.html?show=composer&short=1&win=420x200');
  const w = page.getByTestId('fit-window');
  const row = w.getByTestId('composer-send-row');
  const parts = [w.getByTestId('composer-rewrite'), w.getByTestId('mic-button'), w.getByRole('button', { name: 'Send', exact: true })];
  const boxes = await Promise.all(parts.map(async (p) => (await p.boundingBox())!));
  const wb = (await w.boundingBox())!;
  for (const b of boxes) {
    expect(Math.abs(b.y - boxes[0].y)).toBeLessThan(4); // one row
    expect(b.x + b.width).toBeLessThanOrEqual(wb.x + wb.width + 1); // inside the window
  }
  expect(boxes[0].x).toBeLessThan(boxes[1].x);
  await expect(row).toBeVisible();
});
