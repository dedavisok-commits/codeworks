import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { expect, test, type Browser, type Page } from '@playwright/test';

// What the marks-welcome and marks-claude-signin specs share: they take pictures of the CLEAN edition (the Welcome page, and
// Settings › Sign in to Claude), which only a clean server shows. Like marks-clients, they NEVER run against a live
// CodeWorks: they run against a TEST COPY of the clean package (own data folder, own HOME with no Claude account, own
// port), set up as a client's server is: behind a pretend Cloudflare Access team whose keys the copy reads from a file
// (CODEWORKS_ACCESS_TEST_KEYS=1, CODEWORKS_ACCESS_CERTS_FILE), so every request carries a pass this kit signs itself.
// Nothing here reaches Cloudflare or Anthropic: the Sign in to Claude calls are answered in the browser with made-up data.
//
// The copy is told to the specs with:
//   CW_COPY=clean            the guard that makes the specs run at all
//   CW_URL                   the copy's address, as http://localhost:<port> (Chromium keeps Secure cookies from localhost)
//   CW_COPY_KEY              the PEM private key whose public half is in the copy's keys file (kid CW_COPY_KID, default pics-1)
//   CW_COPY_SETUP            a script that, run with the argument `setup`, makes a fresh temporary login (user sam, password
//                            TEMP_PASSWORD below) with the copy's own environment: `node server/dist/cli/setup.js new-temp --user sam`
//   CODEWORKS_DATA_DIR       the copy's data folder (for the e2e's minted logins)
// and access.json in that data folder names the pretend team (example.cloudflareaccess.com), the email sam@example.com and
// the application tag AUD_APP below.

export const TEMP_USER = 'sam';
export const TEMP_PASSWORD = 'Temp-Pass-For-Pics-1';
export const OWN_PASSWORD = 'Sam-Picks-A-Long-One-1';
export const AUD_APP = 'a'.repeat(64);
export const SIGN_IN_URL = 'https://claude.com/cai/oauth/authorize?code=true&client_id=example&response_type=code';

export const skipUnlessClean = () => test.skip(process.env.CW_COPY !== 'clean', 'Pictures of the clean edition are taken against a test copy of the clean package (CW_COPY=clean); see marks-clean-kit.ts.');

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** A pass as Cloudflare Access would sign it for the pretend team: RS256, this copy's key, an hour long (or `hours`). */
export function signPass(hours = 1): string {
  const key = crypto.createPrivateKey(fs.readFileSync(process.env.CW_COPY_KEY ?? '', 'utf8'));
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', kid: process.env.CW_COPY_KID ?? 'pics-1', typ: 'JWT' });
  const claims = b64({ aud: [AUD_APP], email: 'sam@example.com', exp: now + Math.round(hours * 3600), iat: now, nbf: now - 5, iss: 'https://example.cloudflareaccess.com', type: 'app', sub: 'pics' });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${claims}`), key).toString('base64url');
  return `${head}.${claims}.${sig}`;
}

/** A fresh temporary login on the copy (the setup starts again at the Welcome page; every login ends). */
export function freshSetup(): void {
  const script = process.env.CW_COPY_SETUP;
  if (!script) throw new Error('CW_COPY_SETUP must name the copy\'s setup script');
  execFileSync(script, ['setup'], { encoding: 'utf8' });
}

/** A browser page with the pass on every request, at the picture size. */
export async function cleanPage(browser: Browser, vp = { width: 1100, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport: vp, screen: vp, extraHTTPHeaders: { 'Cf-Access-Jwt-Assertion': signPass() }, colorScheme: 'light', deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  return page;
}

/** Sign in to Claude, answered in the browser with made-up data: a sign-in link on claude.com, then "Signed in as sam@example.com". Never reaches Anthropic. */
export function mockClaudeLogin(page: Page) {
  const st = { running: false, signedIn: false };
  void page.route((u) => u.pathname.startsWith('/api/claude-login/'), async (route) => {
    const p = new URL(route.request().url()).pathname.replace('/api/claude-login/', '');
    const json = (j: unknown) => route.fulfill({ json: j });
    if (p === 'status') return json(st.signedIn ? { running: false, signedIn: true, email: 'sam@example.com', plan: 'max' } : st.running ? { running: true, url: SIGN_IN_URL, signedIn: false } : { running: false, signedIn: false });
    if (p === 'start') { st.running = true; return json({ url: SIGN_IN_URL }); }
    if (p === 'code') { st.running = false; st.signedIn = true; return json({ ok: true }); }
    if (p === 'logout') { st.running = false; st.signedIn = false; return json({ ok: true }); }
    return route.fulfill({ status: 404, json: { error: 'Not mocked' } });
  });
  return st;
}

/** Walk setup's first two steps through the real routes (no pictures): the temporary login, then the owner's own password. */
export async function throughPassword(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('User name').fill(TEMP_USER);
  await page.getByLabel('Temporary password').fill(TEMP_PASSWORD);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByLabel('Your new password').fill(OWN_PASSWORD);
  await page.getByLabel('Type it again').fill(OWN_PASSWORD);
  await page.getByRole('button', { name: 'Save my password' }).click();
  await expect(page.getByText('Step 3: sign in to Claude')).toBeVisible();
}
