import { test, expect } from '@playwright/test';
import { marked } from './marks-kit-a';
import { cleanPage, freshSetup, mockClaudeLogin, skipUnlessClean, throughPassword } from './marks-clean-kit';

// Marked-up pictures of Settings › Sign in to Claude for the claude-signin topic (web/src/help/topics/claude-signin.md). The card is the clean
// edition's, so this runs only against a TEST COPY of the clean package behind a pretend Cloudflare Access team
// (marks-clean-kit.ts says how to start one and which CW_ variables to set). Setup is walked first (no pictures, made-up
// values), skipping the Claude step with "Do this later"; then the Settings card is shown. The sign-in calls are answered in
// the browser with a made-up link on claude.com and a made-up account, sam@example.com; nothing is sent to Anthropic and no
// code is ever submitted. The Welcome page's own third step is pictured by marks-welcome.spec.ts. Pictures are crops of the
// card, never whole pages.
skipUnlessClean();
test.setTimeout(120_000);

test('the pictures: the Sign in to Claude card in Settings', async ({ browser }) => {
  freshSetup();
  const page = await cleanPage(browser, { width: 2000, height: 1100 });
  mockClaudeLogin(page);
  await throughPassword(page);
  await page.getByRole('button', { name: /Do this later/ }).click();
  await page.getByLabel('First name').fill('Sam');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const card = page.locator('section[data-card="claude-signin"]');
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByTestId('claude-signin-state')).toHaveText('Not signed in', { timeout: 20_000 });
  const head = card.getByRole('heading', { name: 'Sign in to Claude' });

  // Step 1: Not signed in; the button.
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-claude-signin-step-start.png', [
    { target: card.getByTestId('claude-signin-state'), label: 'who is signed in', shape: 'box', at: 'top-right' },
    { target: card.getByTestId('claude-signin-start'), n: 1, shape: 'box', at: 'top-right' },
  ], [head], 4, 12);

  // Steps 2 to 4: the link, the code box, Confirm.
  await card.getByTestId('claude-signin-start').click();
  const link = card.getByTestId('claude-signin-link');
  await expect(link).toBeVisible();
  const code = card.getByLabel('Code from the Claude sign-in page');
  await code.fill('example-code-1234');
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-claude-signin-step-code.png', [
    { target: link, n: 2, shape: 'box', at: 'top-left', dy: 6 },
    { target: code, n: 4, shape: 'box', at: 'bottom-left' },
    { target: card.getByRole('button', { name: 'Confirm', exact: true }), n: 4, shape: 'box', at: 'bottom-right' },
  ], [head, card.getByTestId('claude-signin-state')], 4, 24);

  // Step 5: Signed in as.
  await card.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(card.getByTestId('claude-signin-state')).toContainText('Signed in as sam@example.com', { timeout: 20_000 });
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-claude-signin-step-done.png', [
    { target: card.getByTestId('claude-signin-state'), n: 5, label: 'your email and plan', shape: 'box', at: 'top-right' },
    { target: card.getByTestId('claude-signin-start'), n: 1, shape: 'box', at: 'top-right' },
  ], [head], 4, 24);
  await page.context().close();
});
