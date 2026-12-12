import { test, expect, type Locator, type Page } from '@playwright/test';
import { newPage, resetLayout, startSession, endSession, openWorksheet, region, regionOf, clearRegions, marked, apiPost, RUN } from './marks-kit-b';

// Marked-up pictures of the Clipboard history list for its Help walkthrough (web/src/help/topics/clipboard.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. The list is the owner's real copy history: this spec adds four items of its
// own, takes every other row out of the picture (an observer in the page hides each row that isn't one of the four, and
// a group label with none of them under it), and removes its four afterwards. Nothing here needs Claude. Every picture is
// a crop of the Conversation window (the message box, its toolbar and the list that opens above it); each badge is the
// number of the walkthrough step it shows.
const NAME = `clipboard marks ${RUN}`;
const BUILD = 'npm run build:rules';
const COMMIT = 'git commit -m "Add the Rules tab"';
const NOTE = 'Call the supplier about the late delivery';
const SECRET = 'DB_PASSWORD=Sup3rS3cret-example1';
const MINE = [BUILD, COMMIT, NOTE, SECRET];
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';

/** Remove the four items this spec copied (found by their text). */
async function cleanHistory(page: Page) {
  const items = await page.evaluate(async () => (await (await fetch('/api/clipboard')).json()).items as Array<{ id: number }>);
  for (const it of items) {
    const text = await page.evaluate(async (id) => (await (await fetch(`/api/clipboard/${id}`)).json()).text as string, it.id);
    if (MINE.includes(text)) await apiPost(page, `/api/clipboard/${it.id}`, {}, 'DELETE');
  }
}

/** Keep only this spec's rows in the open list (and only the group labels that have one under them). */
async function onlyMine(page: Page) {
  await page.evaluate((mine) => {
    const keepText = (t: string) => mine.some((m) => t.includes(m)) || /Hidden: looks like a password or key \(32 characters\)/.test(t);
    const sweep = () => {
      const list = document.querySelector('[data-cw-clipboard] [role="listbox"]');
      if (!list) return;
      const kids = Array.from(list.children) as HTMLElement[];
      kids.forEach((k, i) => {
        const isItem = k.getAttribute('data-testid') === 'clip-item';
        if (isItem) { k.style.display = keepText(k.textContent ?? '') ? '' : 'none'; return; }
        // A group label: shown when an item of ours follows it before the next label.
        let show = false;
        for (let j = i + 1; j < kids.length && kids[j].getAttribute('data-testid') === 'clip-item'; j++) if (keepText(kids[j].textContent ?? '')) show = true;
        k.style.display = show ? '' : 'none';
      });
    };
    (window as unknown as { __mineObserver?: MutationObserver }).__mineObserver?.disconnect();
    const ob = new MutationObserver(sweep);
    ob.observe(document.body, { subtree: true, childList: true, characterData: true });
    (window as unknown as { __mineObserver?: MutationObserver }).__mineObserver = ob;
    sweep();
  }, MINE);
  await page.waitForTimeout(300);
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await cleanHistory(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  tmux = (await startSession(page, NAME)).tmux;
  await page.context().close();
});

test('the Clipboard history pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, NAME);
  const box = conv.locator('textarea');
  const button = conv.getByRole('button', { name: 'Clipboard', exact: true });
  const panel = page.getByRole('dialog', { name: 'Clipboard history' });
  // Oldest first, so the newest copy is at the top of Recent: the note, the secret, the commit, then the build line.
  for (const [text, source] of [[NOTE, 'notepad'], [SECRET, 'notepad'], [COMMIT, 'terminal'], [BUILD, 'conversation']]) {
    await apiPost(page, '/api/clipboard', { text, source });
    await page.waitForTimeout(30);
  }
  const row = (text: string): Locator => panel.getByTestId('clip-item').filter({ hasText: text });
  /** A marked crop of the message box, the toolbar and the open list. */
  const shot = async (name: string, marks: Parameters<typeof marked>[3], extra: Locator[] = []) => {
    // The message box, the toolbar and the open list, grown a little but never past the Conversation window's own edges.
    const bs = await Promise.all([panel, box, button, ...extra].map(async (l) => (await l.boundingBox())!));
    const cb = (await conv.boundingBox())!;
    const x0 = Math.max(cb.x + 2, Math.min(...bs.map((b) => b.x)) - 14), y0 = Math.max(cb.y + 2, Math.min(...bs.map((b) => b.y)) - 14);
    const x1 = Math.min(cb.x + cb.width - 2, Math.max(...bs.map((b) => b.x + b.width)) + 14), y1 = Math.min(cb.y + cb.height - 2, Math.max(...bs.map((b) => b.y + b.height)) + 14);
    const r = await region(page, conv, 0, { x: x0 - cb.x, y: y0 - cb.y, w: x1 - x0, h: y1 - y0 });
    try { await marked(page, r, name, marks, [panel, box, button], 4, 0); } finally { await clearRegions(page); }
  };

  // Walkthrough 2 and 3: the cursor in a half-typed message, then the list opens right above the Clipboard button.
  await box.fill('First:  then commit');
  await box.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(7, 7); });
  await button.click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('paste it into the message box');
  await onlyMine(page);
  await expect(row(BUILD)).toBeVisible();
  await page.mouse.move(2600, 1300);
  await shot('v2-clipboard-step-open.png', [
    { target: box, n: 2, label: 'your cursor stays here', shape: 'box', at: 'bottom-left', inside: true },
    { target: button, n: 3, shape: 'box', at: 'bottom-left' },
    { target: panel.getByText(/Click an item to paste it into/), n: 3, label: 'where a pick will go', shape: 'box', at: 'top-right' },
  ]);

  // Walkthrough 4: search.
  const search = panel.getByPlaceholder('Search what you copied…');
  await search.fill('git');
  await expect(row(COMMIT)).toBeVisible();
  await expect(row(BUILD)).toBeHidden();
  await onlyMine(page);
  await shot('v2-clipboard-step-search.png', [
    { target: search, n: 4, label: 'type to narrow the list', shape: 'box', at: 'top-right' },
    { target: row(COMMIT), n: 4, shape: 'box', at: 'top-left' },
  ]);
  await search.fill('');
  await onlyMine(page);

  // Walkthrough 6: pin. The pinned item goes to the top under Pinned.
  await row(NOTE).getByRole('button', { name: 'Pin' }).click();
  await expect(panel.getByText('Pinned', { exact: true })).toBeVisible();
  await onlyMine(page);
  await shot('v2-clipboard-step-pin.png', [
    { target: panel.getByText('Pinned', { exact: true }), n: 6, label: 'stays at the top, never drops off', shape: 'box', at: 'top-right' },
    { target: row(NOTE).getByRole('button', { name: 'Unpin' }), n: 6, label: 'the pin', shape: 'box', at: 'top-right' },
    { target: row(BUILD).getByRole('button', { name: 'Pin' }), n: 6, shape: 'box', at: 'bottom-right' },
  ]);

  // What each part does: the buttons on a row, and a hidden item.
  const secret = panel.getByTestId('clip-item').filter({ hasText: 'Hidden: looks like a password or key' }).first();
  await expect(secret).toBeVisible();
  await shot('v2-clipboard-step-hidden.png', [
    { target: secret.getByText(/Hidden: looks like a password or key/), label: 'hidden: shown only when you ask', shape: 'box', at: 'top-left' },
    { target: secret.getByRole('button', { name: 'Show' }), n: 'A', shape: 'box', at: 'top-right' },
    { target: secret.getByRole('button', { name: 'Copy' }), n: 'B', shape: 'box', at: 'bottom-left' },
    { target: secret.getByRole('button', { name: 'Remove' }), n: 'C', shape: 'box', at: 'bottom-right' },
  ]);

  // Walkthrough 5: click an item: it is pasted where the cursor was, the list closes.
  await row(COMMIT).click();
  await expect(panel).toBeHidden();
  await expect(box).toHaveValue(`First: ${COMMIT} then commit`);
  const pasted = await region(page, box, 0);
  await marked(page, conv, 'v2-clipboard-step-pasted.png', [
    { target: box, n: 5, label: 'pasted where your cursor was; not sent', shape: 'box', at: 'top-right', inside: true },
    { target: conv.getByRole('button', { name: 'Send', exact: true }), n: 5, shape: 'box', at: 'top-left' },
  ], [box], 4);
  void pasted;
  await clearRegions(page);
  await box.fill('');
  await page.context().close();
});
