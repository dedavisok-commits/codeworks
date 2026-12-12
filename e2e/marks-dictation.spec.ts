import { test, expect, chromium, type Browser, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures for the Dictate and Read aloud topic (web/src/help/topics/dictation.md). Against the live service, in a haiku session of its
// own in the test project: whisper.cpp and Piper run on this server. The test browser's microphone is Chromium's fake
// device playing whisper.cpp's JFK sample (as v2-speech.spec.ts does). Read aloud needs a real reply: haiku is asked for
// one short sentence. Each badge is the number of the walkthrough step it shows (Dictating a message, and Hearing a
// reply, each count from 1: the caption says which). Pictures are crops of the Conversation window only.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `dictation marks ${RUN}`;
const JFK = '/opt/whisper.cpp/samples/jfk.wav';
const REPLY = 'The quick brown fox jumps over the lazy dog.';
test.setTimeout(420_000);
test.describe.configure({ mode: 'serial' });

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

test.beforeAll(async () => {
  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${JFK}`, '--autoplay-policy=no-user-gesture-required'] });
});

test.afterAll(async () => {
  const page = await newPage();
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); await browser?.close(); }
});

test('setup: a haiku session in the test project', async () => {
  test.skip(!fs.existsSync(JFK), 'whisper.cpp sample not installed');
  const page = await newPage();
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('Dictating a message: the button, recording, transcribing, the words in the box', async () => {
  test.skip(!sessionId, 'needs the session from the first test');
  const page = await newPage();
  const conv = await openWorksheet(page);
  const box = conv.getByRole('textbox');
  await box.fill('Quote:');
  await box.focus();
  const mic = conv.getByTestId('mic-button');
  const send = conv.getByRole('button', { name: 'Send', exact: true });

  // 1 and 2: the cursor where the words go, and Dictate (the microphone above Send).
  await marked(page, conv, 'v2-dictation-step-button.png', [
    { target: box, n: 1, label: 'the cursor: the words go here', shape: 'box', at: 'bottom-left', inside: true },
    { target: mic, n: 2, label: 'Dictate', shape: 'box', at: 'top-left' },
  ], [box, send, mic]);

  // 3: recording: a pulsing red dot, a timer and Stop.
  await mic.click();
  await expect(mic).toContainText('Stop');
  await expect(mic).toContainText(/0:0[2-9]/, { timeout: 10_000 });
  await marked(page, conv, 'v2-dictation-step-recording.png', [
    { target: mic, n: 3, label: 'recording: red dot, timer, Stop', shape: 'box', at: 'top-left' },
  ], [box, send, mic]);
  await page.waitForTimeout(9_000); // the sample is 11 s; record most of it

  // 4: Stop, and "Transcribing…" while the words are written out.
  await mic.click();
  await expect(mic).toContainText('Transcribing');
  await marked(page, conv, 'v2-dictation-step-transcribing.png', [
    { target: mic, n: 4, label: 'writing out what you said', shape: 'box', at: 'top-left' },
  ], [box, send, mic]);

  // 5: the words are in the box at the cursor; nothing is sent.
  await expect(box).toHaveValue(/^Quote: .*(fellow Americans|ask not what your country)/i, { timeout: 120_000 });
  await expect(mic).toContainText('Dictate');
  await marked(page, conv, 'v2-dictation-step-words.png', [
    { target: box, n: 5, label: 'your words, to check and fix', shape: 'box', at: 'bottom-left', inside: true },
    { target: send, n: 5, shape: 'box', at: 'bottom-right' },
  ], [box, send, mic]);
  await box.fill('');
  await page.context().close();
});

test('Hearing a reply: Read aloud, then Stop reading', async () => {
  test.skip(!sessionId, 'needs the session from the first test');
  const page = await newPage();
  const conv = await openWorksheet(page);
  await conv.locator('textarea').fill(`Reply with exactly this sentence and nothing else, using no tools: ${REPLY}`);
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conv.locator('textarea')).toHaveValue('');
  const reply = conv.getByText(REPLY, { exact: false }).last();
  await expect(reply).toBeVisible({ timeout: 150_000 });
  const read = conv.getByTestId('read-aloud').last();
  await expect(read).toBeVisible({ timeout: 30_000 });
  await expect(read).toContainText('Read aloud');
  const copy = conv.getByRole('button', { name: 'Copy message' }).last();
  await read.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);

  // 1: under one of Claude's messages, Read aloud (beside Copy message).
  await marked(page, conv, 'v2-dictation-step-readaloud.png', [
    { target: read, n: 1, shape: 'box', at: 'bottom-left' },
  ], [reply, read, copy]);

  // 2 and 3: it reads through this device's speakers, and the button becomes Stop reading.
  const spoken = page.waitForResponse((res) => res.url().endsWith('/api/speak') && res.status() === 200, { timeout: 60_000 });
  await read.click();
  await spoken;
  await expect(read).toContainText('Stop reading', { timeout: 20_000 });
  await marked(page, conv, 'v2-dictation-step-stopreading.png', [
    { target: read, n: 3, shape: 'box', at: 'bottom-left' },
  ], [reply, read, copy]);
  await read.click();
  await expect(read).toContainText('Read aloud');
  await page.context().close();
});
