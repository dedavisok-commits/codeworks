import { test, expect, type Page, type Browser } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT } from './helpers';

// Claude's replies show formatted in the Conversation window: a Markdown table is a real <table>, lists and bold show
// without their marks, and a wide table scrolls in its own box instead of pushing the bubble wider. The test session's
// own transcript gets an assistant message, written the way Claude Code writes it (like v2-sent-files). The picture is a
// crop of the Conversation window only, in the test project (committed pictures never show a whole page).
const VP = { width: 5120, height: 1440 };
const NAME = `markdown ${Date.now().toString(36)}`;
const TRANSCRIPTS = path.join(os.homedir(), '.claude', 'projects', '-srv-www-test');
test.setTimeout(180_000);

let tmuxName = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test.afterAll(async ({ browser }) => {
  if (!tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

const WIDE = 'x'.repeat(260);
const TEXT = [
  '## Results',
  '',
  'Here is the **summary**, with `code` and a [link](https://example.com/docs):',
  '',
  '| File | Lines | Status |',
  '|---|---|---|',
  '| `a.ts` | 120 | **ok** |',
  '| `b.ts` | 45 | needs work |',
  '',
  '- first point',
  '  - nested point',
  '- second point',
  '',
  'Two lines',
  'kept apart.',
  '',
  `| Wide | Other |\n|-|-|\n| ${WIDE} | tail |`,
].join('\n');

test('a Markdown table and lists in Claude\'s reply show formatted in the Conversation window', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  const sessionId: string = r.json.sessionId;
  fs.mkdirSync(TRANSCRIPTS, { recursive: true });
  fs.appendFileSync(path.join(TRANSCRIPTS, `${sessionId}.jsonl`), JSON.stringify({
    type: 'assistant', sessionId, cwd: TEST_PROJECT, timestamp: new Date().toISOString(),
    message: { id: 'msg_e2e_md', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: TEXT }] },
  }) + '\n');

  // Home lists the new session; Open shows its worksheet with the Conversation window.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-win-id][data-view="conversation"]').first();
  await expect(conv).toBeVisible({ timeout: 20_000 });
  const table = conv.locator('table').first();
  await expect(table).toBeVisible({ timeout: 20_000 });
  const rows = await table.locator('tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
  expect(rows).toEqual([['File', 'Lines', 'Status'], ['a.ts', '120', 'ok'], ['b.ts', '45', 'needs work']]);
  await expect(conv.locator('table td b', { hasText: 'ok' })).toBeVisible();
  await expect(conv.locator('ul ul li', { hasText: 'nested point' })).toBeVisible();
  await expect(conv.getByRole('heading', { name: 'Results' })).toBeVisible();
  await expect(conv.getByText('| File | Lines')).toHaveCount(0);
  await expect(conv.getByText('**summary**')).toHaveCount(0);
  await expect(conv.locator('a[href="https://example.com/docs"]')).toHaveAttribute('target', '_blank');

  // The wide table scrolls inside its own box; the bubble keeps its width.
  const box = conv.locator('[data-testid="rich-table"]').nth(1);
  await box.scrollIntoViewIfNeeded();
  const m = await box.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, bubble: el.parentElement!.getBoundingClientRect().right, own: el.getBoundingClientRect().right }));
  expect(m.scroll).toBeGreaterThan(m.client);
  expect(m.own).toBeLessThanOrEqual(m.bubble + 1);

  await conv.getByRole('heading', { name: 'Results' }).scrollIntoViewIfNeeded();
  await conv.screenshot({ path: shot('v2-conv-markdown.png') });
  await page.context().close();
});
