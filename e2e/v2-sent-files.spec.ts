import { test, expect, type Page, type Browser } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { login, shot, apiPost } from './helpers';

// Pictures a session sends with SendUserFile reach only the Claude app; CodeWorks shows them in the Conversation
// window too. The test session's own transcript gets a SendUserFile call, written the way Claude Code writes it.
const VP = { width: 5120, height: 1440 };
const NAME = `sent files ${Date.now().toString(36)}`;
const TRANSCRIPTS = path.join(os.homedir(), '.claude', 'projects', '-srv-www-test');
test.setTimeout(180_000);

let tmuxName = '';
let dir = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** The picture the session sends: a made-up sketch of a test page, drawn in a blank page of its own (no CodeWorks, no
 * sign-in), so it never shows CodeWorks itself or anything of the owner's (committed pictures show the test project only). */
async function sketchPng(browser: Browser): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  try {
    await page.setContent(`<!doctype html><html><body style="margin:0;font:16px system-ui,sans-serif;background:#f8fafc;color:#0f172a">
      <div style="height:56px;background:#0891b2;color:#fff;display:flex;align-items:center;padding:0 20px;font-weight:600">Test project · sketch</div>
      <div style="display:grid;grid-template-columns:180px 1fr;gap:16px;padding:20px">
        <div style="display:grid;gap:10px;align-content:start">${['Home', 'Orders', 'Settings'].map((t) => `<div style="padding:8px 12px;border-radius:6px;background:#e2e8f0">${t}</div>`).join('')}</div>
        <div style="display:grid;gap:12px;align-content:start">
          <div style="font-size:22px;font-weight:600">Hello from the test page</div>
          <div style="height:90px;border:2px dashed #94a3b8;border-radius:8px;display:grid;place-items:center;color:#475569">picture goes here</div>
          <div style="width:140px;padding:10px;border-radius:6px;background:#16a34a;color:#fff;text-align:center">Save</div>
        </div>
      </div></body></html>`);
    return await page.screenshot();
  } finally { await page.context().close(); }
}

test.afterAll(async ({ browser }) => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  if (!tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

test('a picture sent with SendUserFile shows in the Conversation window, and is kept', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  const sessionId: string = r.json.sessionId;

  // A real PNG in a scratch folder (like Claude's), then the SendUserFile call in the session's transcript.
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-e2e-sent-'));
  const png = path.join(dir, 'sketch.png');
  fs.writeFileSync(png, await sketchPng(browser));
  const line = (content: unknown[]) => JSON.stringify({
    type: 'assistant', sessionId, cwd: '/srv/www/test', timestamp: new Date().toISOString(),
    message: { id: 'msg_e2e_sent', role: 'assistant', model: 'claude-haiku-5-5', content },
  }) + '\n';
  fs.mkdirSync(TRANSCRIPTS, { recursive: true });
  fs.appendFileSync(path.join(TRANSCRIPTS, `${sessionId}.jsonl`),
    line([{ type: 'text', text: 'Here is the sketch.' }]) +
    line([{ type: 'tool_use', id: 'toolu_e2e_sent', name: 'SendUserFile', input: { files: [png], caption: 'Sketch: e2e check', display: 'render' } }]));

  // Its worksheet's Conversation window shows the picture with its caption.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-view="conversation"]').first();
  await expect(conv).toBeVisible({ timeout: 20_000 });
  const img = conv.getByRole('img', { name: 'Sketch: e2e check' });
  await expect(img).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(100);
  await expect(conv.getByText('Sent you sketch.png')).toBeVisible();
  await img.scrollIntoViewIfNeeded();
  await conv.screenshot({ path: shot('v2-sent-files.png') });

  // CodeWorks kept a copy: the picture still loads after Claude's scratch file is gone.
  fs.rmSync(png);
  const status = await page.evaluate(async (u) => (await fetch(u)).status, `/api/history/${sessionId}/sent-file?tool=toolu_e2e_sent&i=0`);
  expect(status).toBe(200);
  await page.context().close();
});
