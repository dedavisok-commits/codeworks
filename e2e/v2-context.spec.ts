import { test, expect, type Browser, type Page } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';
import { login, shot, apiPost, SERVER, keyFor } from './helpers';

// Context gauge on the live service. The test session gets the reports the codeworks-bridge mod sends after each turn
// (POST /api/mod/usage, local + the session's own key) and a PostCompact hook, so every zone can be checked without filling a
// real million-token window.
const VP = { width: 5120, height: 1440 };
const NAME = `context ${Date.now().toString(36)}`;
test.setTimeout(180_000);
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
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT');

async function local(route: string, body: unknown) {
  const r = await fetch(`${SERVER}${route}`, { method: 'POST', headers: { authorization: `Bearer ${keyFor(tmuxName)}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(r.status).toBe(200);
}
const report = (contextTokens: number) => local('/api/mod/usage', {
  sessionId, model: 'e2e-test-model', inputTokens: 5, outputTokens: 300, cacheRead: contextTokens - 5, cacheCreate: 0,
  contextTokens, contextWindow: 1_000_000, compactThreshold: 967_000, autoCompact: true,
  breakdown: [
    { name: 'System prompt', kind: 'used', tokens: 3_000 }, { name: 'System tools', kind: 'used', tokens: 17_000 }, { name: 'Memory files', kind: 'used', tokens: 4_000 },
    { name: 'Messages', kind: 'used', tokens: contextTokens - 24_000 }, { name: 'Free space', kind: 'free', tokens: 967_000 - contextTokens }, { name: 'Autocompact buffer', kind: 'buffer', tokens: 33_000 },
  ],
});

/** Forget what the fake reports taught CodeWorks (the test model's window, the test session's breakdown). */
async function forgetTestData() {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(path.join(process.env.CODEWORKS_DATA_DIR ?? path.join(os.homedir(), '.codeworks'), 'codeworks.db'));
  try {
    db.pragma('busy_timeout = 5000');
    for (const [k, drop] of [['contextWindows', 'e2e-test-model'], ['contextBreakdowns', sessionId]] as const) {
      const row = db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as { v: string } | undefined;
      if (!row || !drop) continue;
      const v = JSON.parse(row.v) as Record<string, unknown>;
      delete v[drop];
      db.prepare('UPDATE kv SET v = ? WHERE k = ?').run(JSON.stringify(v), k);
    }
  } finally { db.close(); }
}

test.afterAll(async ({ browser }) => {
  await forgetTestData().catch(() => undefined);
  const page = await newPage(browser);
  await resetLayout(page).catch(() => undefined);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

test('tab gauge, Context meter and details follow the reports; red raises the title-bar alert', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 30_000 }).toBeGreaterThan(0);

  // Three turns' worth of growth, then nearly full.
  const t0 = Date.now();
  for (const [i, tokens] of [200_000, 400_000, 600_000].entries()) {
    await local('/api/hooks', { hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: '/srv/www/test', prompt: `turn ${i}` });
    await report(tokens);
  }
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-view="conversation"]').first();
  await expect(conv).toBeVisible({ timeout: 20_000 });

  const meter = conv.getByTestId('context-meter');
  await expect(meter).toContainText('600K of 967K · 62%');
  const tab = page.locator('button', { hasText: NAME }).getByTestId('tab-gauge');
  await expect(tab).toHaveAttribute('data-zone', 'green');
  // The title-bar alert covers every live session on the box (the session running this suite, any others…), so look only at
  // this session's line in its title ("<name>: Context: …" for each session in the red).
  const alert = page.locator(`[data-testid="context-alert"][title*="${NAME}: Context:"]`);
  await expect(alert).toHaveCount(0);

  await local('/api/hooks', { hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: '/srv/www/test', prompt: 'turn 3' });
  await report(900_000);
  await expect(tab).toHaveAttribute('data-zone', 'red');
  await expect(meter).toContainText('900K of 967K · 93%');
  await expect(alert).toHaveAttribute('title', new RegExp(`${NAME}: Context: 900K of 967K before auto-compact · 93%`));
  await expect(alert).toContainText(/context 93% full|\d+ sessions nearly full/);

  // Details: gauge, turns left (median 200K a turn → 0 more), history, breakdown.
  await meter.click();
  const detail = page.getByTestId('context-detail');
  await expect(detail).toContainText('900,000 tokens in use');
  await expect(detail).toContainText('Auto-compacts at 967,000 (window 1,000,000)');
  await expect(detail).toContainText('It may auto-compact on the next turn');
  await expect(detail.getByTestId('context-history')).toBeVisible();
  await detail.getByRole('button', { name: 'Show breakdown' }).click();
  const b = detail.getByTestId('context-breakdown');
  await expect(b).toContainText('The conversation itself');
  await expect(b).toContainText('Instructions (system prompt, CLAUDE.md, memory)');
  await page.screenshot({ path: shot('v2-context-gauge.png'), clip: await detail.boundingBox().then((x) => ({ x: x!.x - 20, y: x!.y - 20, width: x!.width + 40, height: x!.height + 40 })) });
  expect(Date.now() - t0).toBeLessThan(120_000);

  // A compaction: "measuring" until the next reply, a mark on the history, the alert goes away.
  await page.keyboard.press('Escape');
  await local('/api/hooks', { hook_event_name: 'PostCompact', session_id: sessionId, cwd: '/srv/www/test', trigger: 'auto', compact_summary: 'x' });
  await expect(meter).toContainText('measuring');
  await expect(alert).toHaveCount(0);
  await report(80_000);
  await expect(meter).toContainText('80K of 967K · 8%');
  await expect(tab).toHaveAttribute('data-zone', 'green');
  await meter.click();
  await expect(detail.getByTestId('context-history')).toContainText('compacted');
  await page.keyboard.press('Escape');
  await page.context().close();
});

test('Compact now types /compact with the "keep" note into the idle session', async ({ browser }) => {
  test.skip(!tmuxName, 'needs the session from the first test');
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-view="conversation"]').first();
  await conv.getByTestId('context-meter').click();
  const detail = page.getByTestId('context-detail');
  await detail.getByRole('button', { name: 'Compact now' }).click();
  await detail.getByPlaceholder(/What the summary should keep/).fill('the open bugs');
  const sent = page.waitForResponse((res) => res.url().endsWith(`/api/sessions/${tmuxName}/compact`));
  await detail.getByRole('button', { name: 'Compact', exact: true }).click();
  expect((await sent).status()).toBe(200);
  await expect(detail).toBeHidden();
  // Claude Code got the command (an empty test session has nothing to summarize, so it may just say so).
  await expect.poll(async () => page.evaluate(async (t) => (await (await fetch(`/api/sessions/${t}/screen`)).json()).text as string, tmuxName), { timeout: 15_000 })
    .toMatch(/compact/i);
  await page.context().close();
});
