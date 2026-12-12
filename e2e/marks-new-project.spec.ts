import { test, expect } from '@playwright/test';
import { CLEAN_COPY } from './helpers';
import { newPage as newPageVP, marked } from './marks-kit-a';

// Marked-up pictures of New project for its Help walkthrough (web/src/help/topics/new-project.md).
// The dialog is only filled in, never created. Pictures are crops of the dialog.
// Each badge is the number of the walkthrough step it shows (the Android steps in the Android picture).
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 1920, height: 1080 });
test.setTimeout(120_000);

async function openDialog(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByTestId('new-project').click();
  const dlg = page.getByRole('dialog', { name: 'New project' });
  await expect(dlg.getByTestId('claude-md-preview')).toBeVisible({ timeout: 15_000 });
  return dlg;
}

test('plain project: the form, then notes, memory, model and Create and start', async ({ browser }) => {
  const page = await newPage(browser);
  const dlg = await openDialog(page);
  await dlg.getByLabel('Folder name').fill('partsapp');
  await dlg.locator('input[data-testid^="section-"]').first().check(); // whichever section the main CLAUDE.md has first
  await page.mouse.move(0, 0);
  const body = dlg.getByTestId('new-project-body');
  const scrollTo = (top: number | 'end') => body.evaluate((el, t) => { el.scrollTop = t === 'end' ? el.scrollHeight : t; }, top);
  await scrollTo(0);
  await dlg.getByLabel('Project folder').scrollIntoViewIfNeeded(); // ticking a section can scroll the dialog itself
  const type = dlg.getByRole('radiogroup', { name: 'Type' });
  const sections = dlg.getByText('From your main CLAUDE.md', { exact: false }).first().locator('xpath=ancestor::div[.//input[starts-with(@data-testid,"section-")]][1]');
  // Step 2, Type, is home only (the clean edition makes plain projects only, so its walkthrough has no step 2).
  await marked(page, dlg, 'v2-new-project-step-form.png', [
    ...(CLEAN_COPY ? [] : [{ target: type, n: 2, shape: 'box' as const, at: 'top-right' as const }]),
    { target: dlg.getByLabel('Project folder'), n: 3, shape: 'box', at: 'top-right' },
    { target: dlg.getByLabel('Folder name'), n: 4, shape: 'box', at: 'top-right' },
    { target: sections, n: 5, shape: 'box', at: 'top-right' },
  ], [CLEAN_COPY ? dlg.getByLabel('Project folder') : type, sections, dlg.getByTestId('claude-md-preview')], 4);
  const notes = dlg.getByLabel('Project notes');
  await notes.fill('A parts-lookup app for the shop counter. Keep it simple.');
  await dlg.getByRole('button', { name: 'Add a memory entry' }).click();
  await dlg.getByLabel('Memory 1 title').fill('Customers are billed monthly');
  await dlg.getByLabel('Memory 1 text').fill('Invoices go out on the first of each month.');
  await dlg.getByRole('radio', { name: 'Haiku' }).check();
  await dlg.getByRole('radio', { name: 'Ask me first' }).check();
  await scrollTo('end');
  await page.mouse.move(0, 0);
  await marked(page, dlg, 'v2-new-project-step-memory.png', [
    { target: notes, n: 6, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('button', { name: 'Add a memory entry' }), n: 7, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('radiogroup', { name: 'Model' }), n: 8, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('radiogroup', { name: 'How much should Claude ask you' }), n: 8, shape: 'box', at: 'top-right' },
    { target: dlg.getByTestId('np-coordinator').locator('xpath=../..'), n: 8, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('button', { name: 'Create and start' }), n: 9, shape: 'box' },
  ], [notes, dlg.getByRole('button', { name: 'Create and start' })], 4);
  await page.keyboard.press('Escape');
  await page.context().close();
});

test('Android app: the fields', async ({ browser }) => {
  test.skip(CLEAN_COPY, 'Android apps are home only.');
  const page = await newPage(browser);
  const dlg = await openDialog(page);
  await dlg.getByRole('radio', { name: 'Android app' }).check();
  await expect(dlg.getByTestId('android-fields')).toBeVisible();
  await dlg.getByLabel('Folder name').fill('partsapp');
  await dlg.getByLabel('Package id').fill('com.sam.partsapp');
  await dlg.getByRole('radio', { name: 'Haiku' }).check();
  await page.mouse.move(0, 0);
  await expect(dlg.getByLabel('App name')).toHaveValue('Partsapp');
  await dlg.getByRole('radiogroup', { name: 'Type' }).evaluate((el) => { for (let p: Element | null = el; p; p = p.parentElement) p.scrollTop = 0; });
  await marked(page, dlg, 'v2-new-project-step-android.png', [
    { target: dlg.getByRole('radiogroup', { name: 'Type' }), n: 1, shape: 'box', at: 'top-right' },
    { target: dlg.getByLabel('Folder name'), n: 2, shape: 'box', at: 'top-right' },
    { target: dlg.getByLabel('App name'), n: 3, shape: 'box', at: 'top-right' },
    { target: dlg.getByLabel('Package id'), n: 4, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('checkbox', { name: 'Start with an interview about the app' }), n: 5, shape: 'box', at: 'top-right' },
    { target: dlg.getByTestId('android-instructions'), n: 6, shape: 'box', at: 'top-right' },
  ], [dlg.getByRole('radiogroup', { name: 'Type' }), dlg.getByTestId('android-instructions'), dlg.getByRole('checkbox', { name: 'Start with an interview about the app' })], 4);
  await page.keyboard.press('Escape');
  await page.context().close();
});
