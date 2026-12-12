import { test, expect } from '@playwright/test';
import { marked } from './marks-kit-a';
import { cleanPage, freshSetup, mockClaudeLogin, skipUnlessClean, OWN_PASSWORD, TEMP_PASSWORD, TEMP_USER } from './marks-clean-kit';

// Marked-up pictures of the Welcome page for the welcome topic (web/src/help/topics/welcome.md). The Welcome page is the clean edition's, so
// this runs only against a TEST COPY of the clean package behind a pretend Cloudflare Access team (marks-clean-kit.ts says
// how to start one and which CW_ variables to set). The steps are walked for real (temporary login, own password, first
// name) with made-up values; only Sign in to Claude is answered in the browser, with a made-up link and a made-up email,
// and nothing is ever sent to Anthropic. Pictures are crops of the Welcome card (with its footer line, Third-party notices), never whole pages. Cloudflare's own sign-in
// page (Sign in with Google, which comes before it) is Cloudflare's, not CodeWorks', and has no picture.
skipUnlessClean();
test.setTimeout(120_000);

test('the pictures: the four Welcome steps (temporary login, own password, Sign in to Claude, first name)', async ({ browser }) => {
  freshSetup();
  const page = await cleanPage(browser);
  mockClaudeLogin(page);
  await page.goto('/');
  const card = page.getByTestId('welcome');
  await expect(card.getByText('Step 1: your temporary login')).toBeVisible({ timeout: 20_000 });
  const steps = card.getByRole('list', { name: 'Setup steps' });
  // The footer line under every step ("CodeWorks is built with open-source software: Third-party notices"): in every crop, so
  // a picture shows the page as it is (the line is not one of the steps and carries no mark).
  const foot = card.getByTestId('welcome-notices').locator('xpath=..');
  await expect(foot).toContainText('built with open-source software');

  // Step 1: the temporary user name and password.
  await card.getByLabel('User name').fill(TEMP_USER);
  await card.getByLabel('Temporary password').fill(TEMP_PASSWORD);
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-welcome-step-temp.png', [
    { target: steps, n: 1, label: 'where you are', shape: 'box', at: 'top-right' },
    { target: card.getByLabel('User name'), n: 1, shape: 'box', at: 'top-right' },
    { target: card.getByLabel('Temporary password'), n: 1, shape: 'box', at: 'top-right' },
    { target: card.getByRole('button', { name: 'Next', exact: true }), n: 1, shape: 'box', at: 'top-right' },
  ], [card.getByText('Welcome to CodeWorks'), foot], 4, 12);
  await card.getByRole('button', { name: 'Next', exact: true }).click();

  // Step 2: the owner's own password.
  await expect(card.getByText('Step 2: pick your own password')).toBeVisible({ timeout: 20_000 });
  await card.getByLabel('Your new password').fill(OWN_PASSWORD);
  await card.getByLabel('Type it again').fill(OWN_PASSWORD);
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-welcome-step-password.png', [
    { target: card.getByLabel('Your new password'), n: 2, shape: 'box', at: 'top-right' },
    { target: card.getByLabel('Type it again'), n: 2, shape: 'box', at: 'top-right' },
    { target: card.getByRole('button', { name: 'Save my password' }), n: 2, shape: 'box', at: 'top-right' },
  ], [card.getByText('Welcome to CodeWorks'), foot], 4, 12);
  await card.getByRole('button', { name: 'Save my password' }).click();

  // Step 3: Sign in to Claude (answered with made-up data), then the link and the code box, then "Signed in as".
  await expect(card.getByText('Step 3: sign in to Claude')).toBeVisible({ timeout: 20_000 });
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-welcome-step-claude.png', [
    { target: card.getByRole('button', { name: 'Sign in to Claude', exact: true }), n: 3, shape: 'box', at: 'top-right' },
    { target: card.getByRole('button', { name: /Do this later/ }), n: 3, label: 'or do it later', shape: 'box', at: 'top-right' },
  ], [card.getByText('Welcome to CodeWorks'), foot], 4, 12);
  await card.getByRole('button', { name: 'Sign in to Claude', exact: true }).click();
  const link = card.getByRole('link', { name: /Open the Claude sign-in page/ });
  await expect(link).toBeVisible();
  await card.getByLabel('Code from the sign-in page').fill('example-code-1234');
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-welcome-step-claude-code.png', [
    { target: link, n: 3, shape: 'box', at: 'top-right' },
    { target: card.getByLabel('Code from the sign-in page'), n: 3, label: 'paste the code', shape: 'box', at: 'top-right' },
    { target: card.getByRole('button', { name: 'Confirm', exact: true }), n: 3, shape: 'box', at: 'top-right' },
  ], [card.getByText('Step 3: sign in to Claude'), foot], 4, 12);
  await card.getByRole('button', { name: 'Confirm', exact: true }).click();
  const signed = card.getByTestId('welcome-claude-signed-in');
  await expect(signed).toContainText('Signed in as sam@example.com');
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-welcome-step-claude-done.png', [
    { target: signed.locator('xpath=..'), n: 3, label: 'your email, your plan', shape: 'box', at: 'top-right' },
    { target: card.getByRole('button', { name: 'Next', exact: true }), n: 3, shape: 'box', at: 'top-right' },
  ], [card.getByText('Step 3: sign in to Claude'), foot], 4, 12);
  await card.getByRole('button', { name: 'Next', exact: true }).click();

  // Step 4: the first name.
  await expect(card.getByText('Step 4: your first name')).toBeVisible({ timeout: 20_000 });
  await card.getByLabel('First name').fill('Sam');
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-welcome-step-name.png', [
    { target: card.getByLabel('First name'), n: 4, shape: 'box', at: 'top-right' },
    { target: card.getByRole('button', { name: 'Done', exact: true }), n: 4, shape: 'box', at: 'top-right' },
  ], [card.getByText('Welcome to CodeWorks'), foot], 4, 12);
  await card.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(card).toBeHidden({ timeout: 20_000 });
  await page.context().close();
});
