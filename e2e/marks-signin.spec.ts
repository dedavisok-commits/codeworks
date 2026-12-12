import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures for Help's Signing in topic (web/src/help/topics/signin.md). Against the live service. It never presses Sign in,
// Sign out or Change password and never tries a password: what it types is a made-up word that is never sent (this box
// can't sign in anyway, and the run logs in with a session minted for it, helpers.ts login). The sign-in box over the
// app is brought up in the page only (the event the app fires when the login runs out). Pictures: the sign-in card, the
// box over the app, the right end of the menu bar with everything else in the bar hidden (its alerts can name sessions),
// and the Change password card. Each badge is the number of the walkthrough step it shows.
const VP = { width: 1920, height: 1080 };
const NOT_THE_PASSWORD = 'e2e-not-the-password';
test.setTimeout(120_000);

async function newPage(browser: Browser, signedIn: boolean): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  if (signedIn) await login(page);
  return page;
}

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

/** Hide every part of the menu bar except the ones holding `keep` (the bar's alerts and meters can name sessions). */
async function onlyInBar(bar: Locator, keep: Locator[]) {
  const handles = await Promise.all(keep.map((k) => k.elementHandle()));
  await bar.evaluate((el, ks) => {
    for (const c of Array.from(el.children) as HTMLElement[]) {
      if (!ks.some((k) => k && c.contains(k as Node))) c.style.visibility = 'hidden';
    }
  }, handles);
}

test('the sign-in page: the password box and Sign in (nothing is sent)', async ({ browser }) => {
  const page = await newPage(browser, false);
  await page.goto('/');
  const form = page.locator('form[data-cw-signin]');
  const pw = page.getByLabel('Password');
  await expect(pw).toBeVisible({ timeout: 20_000 });
  const signIn = page.getByRole('button', { name: 'Sign in' });
  await expect(signIn).toBeDisabled();
  await pw.fill(NOT_THE_PASSWORD);
  await expect(signIn).toBeEnabled();
  // Walkthrough 2 and 3: the sign-in page, the password typed, Sign in (or Enter).
  await marked(page, form, 'v2-signin-step-page.png', [
    { target: form.locator('img').first(), n: 2, at: 'top-left' },
    { target: pw, n: 3, label: 'type the password', shape: 'box', at: 'top-right', inside: true },
    { target: signIn, n: 3, shape: 'box', at: 'top-right', inside: true },
  ], [form]);
  await page.context().close();
});

test('the sign-in box over the app, the Sign out button, and the Change password card (nothing pressed)', async ({ browser }) => {
  const page = await newPage(browser, true);
  // Walkthrough 7: Sign out, at the far right of the menu bar.
  const bar = page.locator('header.cw-titlebar');
  const signOut = bar.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeVisible();
  const reload = bar.getByRole('button', { name: 'Reload CodeWorks (same as Ctrl+R)' });
  await onlyInBar(bar, [signOut, reload]);
  // The page under the bar is hidden too (Home lists every project), leaving room under the bar for the badge.
  await page.locator('main').evaluate((el) => { (el as HTMLElement).style.visibility = 'hidden'; });
  const root = bar.locator('xpath=..');
  await marked(page, root, 'v2-signin-step-signout.png', [{ target: signOut, n: 7, label: 'Sign out', at: 'bottom-left' }], [reload, signOut], 4);
  await page.reload();
  await page.getByRole('button', { name: /New session/ }).first().waitFor();

  // Walkthrough 8: Settings › Change password, filled with made-up words that don't match (never sent).
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Settings', exact: true }).click();
  const card = page.locator('section.set-card', { has: page.getByRole('heading', { name: 'Change password' }) });
  await card.scrollIntoViewIfNeeded();
  await card.getByLabel('Current password').fill('made-up-current');
  await card.getByLabel('New password', { exact: true }).fill('made-up-new-password');
  await card.getByLabel('Confirm new password').fill('made-up-new-passwor');
  await expect(card.getByRole('alert')).toHaveText('Passwords do not match');
  const change = card.getByRole('button', { name: 'Change password' });
  await expect(change).toBeDisabled();
  await marked(page, card, 'v2-signin-step-password.png', [
    { target: card.getByLabel('Current password'), n: 8, label: 'Current password', shape: 'box', at: 'top-right', inside: true },
    { target: card.getByLabel('New password', { exact: true }), n: 8, label: 'New password', shape: 'box', at: 'top-right', inside: true },
    { target: card.getByLabel('Confirm new password'), n: 8, label: 'Confirm it', shape: 'box', at: 'top-right', inside: true },
    { target: card.getByRole('alert'), label: 'it warns as you type', shape: 'box', at: 'top-right' },
    { target: change, n: 8, at: 'top-right' },
  ], [card.getByRole('heading', { name: 'Change password' })]);

  // Walkthrough 6: the login ran out while CodeWorks was open (the event the app fires then): the box over the app.
  await page.evaluate(() => window.dispatchEvent(new Event('cw-logged-out')));
  const lapsed = page.getByTestId('login-lapsed');
  await expect(lapsed).toBeVisible();
  await expect(lapsed).toContainText('You were signed out. Sign in to carry on where you left off.');
  // The dialog grows in: wait for its entrance to finish, or the marks land where its parts were a moment before.
  await lapsed.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await marked(page, lapsed, 'v2-signin-step-lapsed.png', [
    { target: lapsed.getByText('You were signed out. Sign in to carry on where you left off.'), n: 6, label: 'the login ran out', shape: 'box', at: 'bottom-right' },
    { target: lapsed.getByLabel('Password'), n: 6, label: 'type the password', shape: 'box', at: 'top-right', inside: true },
  ], [lapsed]);
  await page.context().close();
});
