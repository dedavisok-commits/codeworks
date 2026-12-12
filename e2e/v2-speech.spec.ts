import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT } from './helpers';

// Dictation (mic above Send) and Read aloud (beside Copy message), against the live service: whisper.cpp and Piper
// on this server. The test browser's microphone is Chromium's fake device playing whisper.cpp's JFK sample.
const VP = { width: 2560, height: 1300 };
const NAME = `speech ${Date.now().toString(36)}`;
const TRANSCRIPTS = path.join(os.homedir(), '.claude', 'projects', TEST_PROJECT.replace(/[^a-zA-Z0-9]/g, '-'));
const JFK = '/opt/whisper.cpp/samples/jfk.wav';
test.setTimeout(240_000);

let browser: Browser;
let tmuxName = '';
let sessionId = '';

async function newPage(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, permissions: ['microphone'] });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test.beforeAll(async () => {
  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${JFK}`, '--autoplay-policy=no-user-gesture-required'] });
});

test.afterAll(async () => {
  if (tmuxName) {
    const page = await newPage();
    await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
    await page.context().close();
  }
  await browser?.close();
});

async function openSheet(page: Page) {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-view="conversation"]').first();
  await expect(conv).toBeVisible({ timeout: 20_000 });
  return conv;
}

test('Dictate: the mic above Send puts the spoken words in the message box, unsent', async () => {
  test.skip(!fs.existsSync(JFK), 'whisper.cpp sample not installed');
  const page = await newPage();
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  sessionId = r.json.sessionId;
  const conv = await openSheet(page);

  const box = conv.getByRole('textbox');
  await box.fill('Quote:');
  const mic = conv.getByTestId('mic-button');
  const send = conv.getByRole('button', { name: 'Send' });
  // The mic sits directly above Send.
  const [mb, sb] = [await mic.boundingBox(), await send.boundingBox()];
  expect(mb && sb && mb.y + mb.height <= sb.y).toBeTruthy();

  await mic.click();
  await expect(mic).toContainText('Stop');
  await expect(mic).toContainText(/0:0[2-9]/, { timeout: 10_000 }); // the timer runs
  await conv.screenshot({ path: shot('v2-dictation-recording.png') });
  await page.waitForTimeout(9_000); // the sample is 11 s; record most of it
  await mic.click();
  await expect(mic).toContainText('Transcribing');
  await expect(box).toHaveValue(/^Quote: .*(fellow Americans|ask not what your country)/i, { timeout: 120_000 });
  await expect(mic).toContainText('Dictate');
  await conv.screenshot({ path: shot('v2-dictation-done.png') });

  // Nothing was sent: the box still holds the text and the session got no prompt.
  await page.waitForTimeout(1500);
  await expect(box).not.toHaveValue('');
  const evs = await page.evaluate(async (id) => (await (await fetch(`/api/events?session=${id}&kind=prompt`)).json()), sessionId);
  expect((evs.events ?? evs).length).toBe(0);
  await box.fill('');
  await page.context().close();
});

test('Read aloud: beside Copy message, reads the message with Piper and can be stopped', async () => {
  test.skip(!sessionId, 'needs the session from the first test');
  const page = await newPage();
  const line = (text: string) => JSON.stringify({
    type: 'assistant', sessionId, cwd: TEST_PROJECT, timestamp: new Date().toISOString(),
    message: { id: `msg_e2e_speech_${Date.now()}`, role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text }] },
  }) + '\n';
  fs.mkdirSync(TRANSCRIPTS, { recursive: true });
  const long = Array.from({ length: 12 }, (_, i) => `This is sentence ${i + 1} of the speech test, read aloud by Piper on this server.`).join(' ');
  fs.appendFileSync(path.join(TRANSCRIPTS, `${sessionId}.jsonl`), line(`## Speech test\n\n${long}\n\n\`\`\`ts\nconst skipped = true;\n\`\`\``));
  const conv = await openSheet(page);

  const msg = conv.getByText('This is sentence 1 of the speech test', { exact: false }).first();
  await expect(msg).toBeVisible({ timeout: 20_000 });
  const read = conv.getByTestId('read-aloud').last();
  const copy = conv.getByRole('button', { name: 'Copy message' }).last();
  const [rb, cb] = [await read.boundingBox(), await copy.boundingBox()];
  expect(rb && cb && Math.abs(rb.y - cb.y) < 4 && rb.x < cb.x).toBeTruthy(); // same row, right next to it

  const spoken = page.waitForResponse((res) => res.url().endsWith('/api/speak') && res.status() === 200);
  await read.click();
  const res = await spoken;
  expect(res.headers()['content-type']).toBe('audio/wav');
  expect((await res.request().postDataJSON()).text).toMatch(/^Speech test\. This is sentence 1/);
  await expect(read).toContainText('Stop reading', { timeout: 20_000 });
  await conv.screenshot({ path: shot('v2-read-aloud.png') });
  await read.click();
  await expect(read).toContainText('Read aloud');
  await page.context().close();
});
