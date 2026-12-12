import { test, expect, type Browser, type Locator, type Page, type Route } from '@playwright/test';
import { login, shot, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures of the phone page (/phone.html) for Help's "Sending files from the phone"
// (web/src/help/topics/phone-page.md). Against the live service, in a phone-sized browser on this server (no phone is used). The page shows TEST
// DATA only: its session list (GET /api/sessions) is answered in the page with two made-up sessions of the test
// project, and Send (POST /api/phone/send) is answered in the page, so nothing is saved or typed anywhere. The files are
// made in the test (a drawn "screenshot" and a small PDF). The sign-in picture answers /api/me with "Not logged in" in
// the page and puts two made-up shares where Android's Share leaves them; Sign in is never pressed. Each badge is the
// number of the walkthrough step it shows.
const VP = { width: 412, height: 915 };
test.setTimeout(120_000);

const NOW = Date.now();
const SESSIONS = { sessions: [
  { id: 'e2e-phone-1', tmux: 'cw-test-91', name: 'phone page example', title: 'phone page example', project: 'test', status: 'idle', lastEventAt: NOW, test: true },
  { id: 'e2e-phone-2', tmux: 'cw-test-92', name: 'second example', title: 'second example', project: 'test', status: 'working', lastEventAt: NOW - 60_000, test: true },
] };

async function newPage(browser: Browser, signedIn: boolean): Promise<Page> {
  // Signed in at a desktop size (the main page held upright on a phone is the older phone layout), then phone-sized.
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true, serviceWorkers: 'block', colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); localStorage.removeItem('cw-phone-session'); });
  if (signedIn) await login(page);
  await page.setViewportSize(VP);
  await page.route('**/api/sessions', (r: Route) => (r.request().method() === 'GET' ? r.fulfill({ json: SESSIONS }) : r.abort()));
  await page.route('**/api/phone/send', (r: Route) => r.fulfill({ json: { files: ['phone-example.png', 'notes.pdf'], where: 'conversation' } }));
  return page;
}

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 12) }); } finally { await m.clear(); }
}

/** A made-up phone screenshot, drawn in the page. */
async function fakeScreenshot(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 360; c.height = 640;
    const g = c.getContext('2d')!;
    g.fillStyle = '#f8fafc'; g.fillRect(0, 0, 360, 640);
    g.fillStyle = '#2563eb'; g.fillRect(0, 0, 360, 72);
    g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.fillText('Example app', 20, 46);
    g.fillStyle = '#0f172a'; g.font = '20px sans-serif'; g.fillText('Sign in', 20, 130);
    g.fillStyle = '#e2e8f0'; g.fillRect(20, 150, 320, 48); g.fillRect(20, 214, 320, 48);
    g.fillStyle = '#f97316'; g.fillRect(200, 280, 140, 52);
    return c.toDataURL('image/png');
  });
  return Buffer.from(url.split(',')[1], 'base64');
}

test('the phone page: the session, files, a note, the two Send buttons, and what happened (test data)', async ({ browser }) => {
  const page = await newPage(browser, true);
  await page.goto('/phone.html');
  const main = page.locator('#main');
  await expect(page.locator('#sessions .sess')).toHaveCount(2, { timeout: 20_000 });
  await page.locator('#file').setInputFiles([
    { name: 'phone-example.png', mimeType: 'image/png', buffer: await fakeScreenshot(page) },
    { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% test data\n%%EOF\n') },
  ]);
  await expect(page.locator('#shots img')).toHaveCount(1);
  await page.locator('#note').fill('The login button overlaps the logo on my phone');
  await expect(page.locator('#sendNow')).toBeEnabled();

  // Walkthrough 2: the session cards, the picked one outlined in blue.
  await marked(page, main, 'v2-phonepage-step-session.png', [
    { target: page.locator('#sessions .sess.on'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: page.locator('#sessions .sess:not(.on)'), label: 'tap to pick another', shape: 'box', at: 'bottom-right', inside: true },
  ], [page.locator('#main section').first()], 4);

  // Walkthrough 3, 4 and 5: the files (a thumbnail and a file by name), the note, the two ways to send.
  await page.locator('label.pick').scrollIntoViewIfNeeded();
  await marked(page, main, 'v2-phonepage-step-files.png', [
    { target: page.locator('#shots'), label: 'what you added', shape: 'box', at: 'top-right', inside: true },
    { target: page.locator('label.pick'), n: 3, shape: 'box', at: 'top-right' },
  ], [page.locator('#main section').nth(1)], 4);
  await page.locator('#addOnly').scrollIntoViewIfNeeded();
  await marked(page, main, 'v2-phonepage-step-send.png', [
    { target: page.locator('#note'), n: 4, label: 'your note (optional)', shape: 'box', at: 'bottom-right', inside: true },
    { target: page.locator('#sendNow'), n: 5, shape: 'box', at: 'top-right' },
    { target: page.locator('#addOnly'), n: 5, shape: 'box', at: 'top-right' },
  ], [page.locator('#main section').nth(2)], 4);

  // Walkthrough 6: the green message (the send is answered in the page; nothing is saved).
  await page.locator('#addOnly').click();
  const msg = page.locator('#msg');
  await expect(msg).toHaveText('Added 2 file(s) to the message box on the PC. Press Send there.');
  await msg.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400); // the message scrolls into view smoothly
  await marked(page, page.locator('body'), 'v2-phonepage-step-done.png', [
    { target: msg, n: 6, shape: 'box', at: 'bottom-right' },
  ], [page.locator('header'), page.locator('#main section').first()], 4);
  await page.context().close();
});

test('the phone page asks for the password, with shared files waiting (test data; Sign in never pressed)', async ({ browser }) => {
  const page = await newPage(browser, false);
  await page.route('**/api/me', (r: Route) => r.fulfill({ status: 401, json: { error: 'Not logged in' } }));
  // Two shares parked where Android's Share → CodeWorks leaves them (the page's own cache, in this test browser only).
  await page.goto('/phone.html');
  await page.evaluate(async () => {
    const c = await caches.open('cw-share');
    await c.put('/shared/1', new Response(new Blob(['x'], { type: 'image/png' }), { headers: { 'x-name': 'screenshot.png' } }));
    await c.put('/shared/2', new Response(new Blob(['y'], { type: 'application/pdf' }), { headers: { 'x-name': 'report.pdf' } }));
  });
  await page.reload();
  const login = page.locator('#login');
  await expect(page.locator('#waiting')).toHaveText('📎 2 files waiting. Sign in to send them.', { timeout: 20_000 });
  await page.locator('#pw').fill('e2e-not-the-password');
  await marked(page, page.locator('body'), 'v2-phonepage-signin.png', [
    { target: page.locator('#waiting'), label: 'shared files wait here', shape: 'box', at: 'top-right' },
    { target: page.locator('#pw'), n: 5, shape: 'box', at: 'top-right', inside: true },
    { target: page.locator('#signIn'), n: 5, shape: 'box', at: 'bottom-right', inside: true },
  ], [page.locator('header'), login], 4);
  await page.context().close();
});
