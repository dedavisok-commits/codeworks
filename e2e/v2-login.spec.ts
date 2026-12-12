import { test, expect, type APIResponse } from '@playwright/test';
import { forgetSessions, mintSessionId, sessionExpires, shot } from './helpers';

/**
 * Who may sign in, checked from this server against the live CodeWorks. Apache lets the
 * box reach the site, but the box is not one of the trusted sign-in devices, so POST /api/login refuses it before the
 * lockout and the password check. The sessions this spec needs are minted straight into the database
 * (helpers.ts mintSessionId), and it deletes only those. It never tries the real password, never calls /api/password,
 * never deletes another session, and never reads the password hash, the credentials file or the proxy secret.
 */

const REFUSED = "This device can't sign in to CodeWorks.";
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** What the spec types as a password. It is never checked: the refusal comes first. */
const NOT_THE_PASSWORD = 'e2e-not-the-password';

const minted: string[] = [];
async function mint(ttlMs: number): Promise<string> {
  const id = await mintSessionId(ttlMs);
  minted.push(id);
  return id;
}
test.afterAll(async () => { await forgetSessions(minted.splice(0)); });

/** The cw_sid cookie a response set, exactly as sent, or null when it set none. */
function sidCookie(r: APIResponse): string | null {
  return r.headersArray().find((h) => h.name.toLowerCase() === 'set-cookie' && h.value.startsWith('cw_sid='))?.value ?? null;
}

test("This server can't sign in: /api/login answers 403 before the lockout and the password check", async ({ request }) => {
  // One try more than the per-address lockout allows (5 in 15 minutes). The refusal comes first, so every answer is the
  // same 403: never 401 (a password was checked) and never 429 (the box ran into the lockout).
  for (let i = 1; i <= 6; i++) {
    const r = await request.post('/api/login', { data: { password: NOT_THE_PASSWORD } });
    expect(r.status(), `try ${i}`).toBe(403);
    expect(await r.json(), `try ${i}`).toEqual({ error: REFUSED });
    expect(sidCookie(r), `try ${i}`).toBeNull();
  }
  // A stamp the client sends itself counts for nothing: Apache removes it, and Node compares the header with the secret.
  const forged = await request.post('/api/login', { headers: { 'x-cw-device': 'e2e-forged-stamp' }, data: { password: NOT_THE_PASSWORD } });
  expect(forged.status()).toBe(403);
  expect(await forged.json()).toEqual({ error: REFUSED });
});

test('the login page shows the refusal after Sign in', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Password').fill(NOT_THE_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(REFUSED)).toBeVisible();
  await expect(page.getByLabel('Password'), 'still on the login page').toBeVisible();
  await page.locator('form[data-cw-signin]').screenshot({ path: shot('v2-login-refused.png') });
});

test('a minted session works, and a fresh one gets no new cookie', async ({ request }) => {
  const id = await mint(DAY_MS);
  const r = await request.get('/api/me', { headers: { cookie: `cw_sid=${id}` } });
  expect(r.status()).toBe(200);
  expect((await r.json()).user).toBe('owner');
  // The login is renewed at most every 5 minutes (RENEW_STEP_MS), so one a moment old is not sent again.
  expect(sidCookie(r)).toBeNull();
});

test('a session with an hour left gets a full day back: its cookie comes again with Max-Age=86400', async ({ request }) => {
  const id = await mint(HOUR_MS);
  const before = Date.now();
  const r = await request.get('/api/me', { headers: { cookie: `cw_sid=${id}` } });
  expect(r.status()).toBe(200);
  const set = sidCookie(r);
  expect(set, 'the renewed cookie is sent again').not.toBeNull();
  expect(set!.split(';')[0]).toBe(`cw_sid=${id}`);
  expect(set!).toMatch(/;\s*Max-Age=86400\s*(;|$)/i);
  // The server moved the login's own expiry with it, to a day after this request.
  const expires = await sessionExpires(id);
  expect(expires).not.toBeNull();
  expect(expires!).toBeGreaterThanOrEqual(before + DAY_MS);
  expect(expires!).toBeLessThanOrEqual(Date.now() + DAY_MS);
});

test('the site gives pages on other sites that open it no handle on its window: one Cross-Origin-Opener-Policy', async ({ request, baseURL }) => {
  // Apache sends it (deploy/apache/codeworks.conf), and deploy.sh never installs that file, so this fails until the file
  // is installed and Apache reloaded. With two copies the browser would ignore it.
  test.skip(new URL(baseURL!).port !== '7443', 'Apache on :7443 sends it: a run straight to Node (CW_URL=http://localhost:7600) or a test copy has none');
  const r = await request.get('/');
  const coop = r.headersArray().filter((x) => x.name.toLowerCase() === 'cross-origin-opener-policy').map((x) => x.value);
  expect(coop).toEqual(['same-origin-allow-popups']);
});
