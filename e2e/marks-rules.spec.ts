import { test, expect, type Locator, type Page } from '@playwright/test';
import { offLimitsPattern } from './helpers';
import { newPage, resetLayout, startSession, endSession, openWorksheet, addWindow, sizeFloat, marked, RUN } from './marks-kit-b';

// Marked-up pictures of the Rules & memory window for its Help walkthrough (web/src/help/topics/rules.md). Against the
// live service, in a haiku session of its own in the test project. Nothing is saved: the window's Save and Save to memory are never pressed
// (the test project's real CLAUDE.md and its Claude memory folder stay as they are).
//
// The test project's real CLAUDE.md and memory name places that no picture may show (the off-limits list), so the
// pictures are staged, in the page only: the CLAUDE.md box is given a made-up "Orders project" text on top (the real text is
// kept far below, out of the visible lines, so the window's own checks see its required sections and show no warning),
// and each memory entry shown is given made-up words. The spec refuses to take a picture if any of those places' names is in
// the window's text. Pictures of the Add from main CLAUDE.md list and of the "Missing what every folder must carry" warning
// would show the same names, so there are none. Every picture is a crop of the Rules & memory window; each badge is the
// number of the walkthrough step it shows.
const NAME = `rules marks ${RUN}`;
// The names are never written out in this file: they are read from their private list at run time (e2e/helpers.ts).
const OFF = offLimitsPattern();
const SAMPLE = [
  '# Orders project', '',
  'Notes for Claude, read at the start of every session here.', '',
  '## How we work',
  '- Run ./scripts/check.sh before every commit.',
  '- Ask before adding a dependency or changing the database.',
  '- Show dates as 2026-10-16 and money as $1,250.00.', '',
  '## Where things are',
  '- Pages: web/src/pages',
  '- Database changes: migrations/', '',
].join('\n');
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  tmux = (await startSession(page, NAME)).tmux;
  await page.context().close();
});

test('the Rules & memory pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Rules & memory', 'rules');
  await sizeFloat(page, frame, 1500, 760, { left: 1300, top: 90 });
  const win = page.getByTestId('rules-memory');
  await expect(win).toBeVisible({ timeout: 20_000 });
  const box = win.getByTestId('claude-md-text');
  await expect(box).toBeVisible();

  // The CLAUDE.md box: made-up text on top, the real text far below (as typing a few lines at the top would leave it).
  await box.evaluate((el, sample) => {
    const ta = el as HTMLTextAreaElement;
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(ta, `${sample}${'\n'.repeat(90)}${ta.value}`);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.scrollTop = 0;
  }, SAMPLE);
  // The memory entries: made-up words in each (the real ones name the places).
  const entries = win.getByTestId('memory-entry');
  const staged: Array<[string, string, string, string]> = [
    ['Customers are billed monthly', 'About the project', 'Invoices go out on the 1st; never bill mid-month.', 'Invoices go out on the 1st of each month.\nNever bill in the middle of a month.'],
    ['Run the checks first', 'How to work', 'scripts/check.sh before every commit.', 'Run ./scripts/check.sh and fix what it reports before committing.'],
  ];
  const n = await entries.count();
  expect(n).toBeGreaterThan(0);
  await page.evaluate(({ staged }) => {
    const list = Array.from(document.querySelectorAll('[data-testid="memory-entry"]')) as HTMLElement[];
    list.forEach((d, i) => {
      const s = staged[i];
      if (!s) { d.style.display = 'none'; return; }
      const sum = d.querySelector('summary') as HTMLElement;
      sum.removeAttribute('title');
      (sum.querySelector('b') as HTMLElement).textContent = s[0];
      const badge = sum.querySelector('[class*="fui-Badge"]') as HTMLElement | null;
      if (badge) badge.textContent = s[1];
      const desc = sum.querySelector('span[class*="fui-Text"]') as HTMLElement | null;
      if (desc) desc.textContent = s[2];
      const pre = d.querySelector('pre') as HTMLElement | null;
      if (pre) pre.textContent = s[3];
    });
  }, { staged });
  // Only the made-up entries are in the picture (a real one beyond them is hidden), and the first is opened.
  await entries.first().locator('summary').click();
  const safe = async () => {
    const text = await frame.innerText();
    expect(OFF.test(text), 'the window shows the name of an off-limits place').toBe(false);
    const visible = await box.evaluate((el) => (el as HTMLTextAreaElement).value.split('\n').slice(0, 45).join('\n'));
    expect(OFF.test(visible)).toBe(false);
  };
  await page.mouse.move(2600, 1300);
  await expect(win.getByText('Not saved yet.')).toBeVisible();
  await safe();

  const title = win.getByText(/CLAUDE\.md$/).first();
  const path = win.getByText(/\/CLAUDE\.md/).first();
  const notSaved = win.getByText('Not saved yet.');
  const addFrom = win.getByRole('button', { name: /Add from main CLAUDE\.md/ });
  const save = win.getByTestId('claude-md-save');

  // Walkthrough 1 to 3, 5: the file's place, the box, the line under it, the buttons.
  await marked(page, frame, 'v2-rules-step-claudemd.png', [
    { target: path, n: 1, shape: 'box', at: 'bottom-left' },
    { target: box, n: 2, label: 'type here', shape: 'box', at: 'bottom-right', inside: true },
    { target: notSaved, n: 2, shape: 'box', at: 'top-right' },
    { target: addFrom, n: 3, shape: 'box', at: 'bottom-left' },
    { target: save, n: 5, shape: 'box', at: 'bottom-right' },
  ], [frame], 4);
  void title;

  // Walkthrough 6: the memory entries, one opened.
  await safe();
  await marked(page, frame, 'v2-rules-step-memory.png', [
    { target: entries.first(), n: 6, shape: 'box', at: 'top-left' },
  ], [frame], 4);

  // Walkthrough 7 and 8: Add a memory entry (a row: title, kind, text, Dictate, the bin), and Save to memory (not pressed).
  await win.getByRole('button', { name: 'Add a memory entry' }).click();
  const titleBox = win.getByPlaceholder(/Title, e\.g\./);
  await expect(titleBox).toBeVisible();
  await titleBox.fill('Support replies go out in English');
  const row = titleBox.locator('xpath=ancestor::*[.//textarea][1]');
  const rowText = row.locator('textarea').first();
  await rowText.fill('Reply to customers in plain English, even when they write in another language.');
  await entries.first().locator('summary').click(); // fold the first note shut: room for the new row
  await page.mouse.move(2600, 1300);
  await safe();
  await marked(page, frame, 'v2-rules-step-add.png', [
    { target: titleBox, n: 7, shape: 'box', at: 'top-left' },
    { target: win.getByRole('button', { name: 'Dictate' }).first(), n: 7, shape: 'box', at: 'top-right' },
    { target: rowText, n: 7, shape: 'box', at: 'bottom-left' },
    { target: row.locator('select, [role="combobox"]').first(), n: 7, shape: 'box', at: 'top-right' },
    { target: win.getByTestId('memory-save'), n: 8, shape: 'box', at: 'bottom-right' },
  ], [frame], 4);
  void (null as unknown as Locator);
  await page.context().close();
});
