import { test, expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { ghost, ghostsOff } from './marks-kit';
import { newPage, resetLayout, startSession, endSession, openWorksheet, addWindow, sizeFloat, region, clearRegions, marked, apiPost, TEST_PROJECT, RUN } from './marks-kit-b';
import { shot, clipAround, hideForShot, TEST_SITE } from './helpers';

// Marked-up pictures of the Error inbox for its Help walkthrough (web/src/help/topics/errors.md). Against the live service, in a haiku session of
// its own in the test project. Two real PHP warnings are made on the sandbox site by two small pages in the test project
// (hit with fetch, as v2-errors does); CodeWorks reads them from the Apache log. The inbox is one list for the whole box:
// every picture has the Project menu on "test" and an observer in the page that hides each row that is not one of the two
// (and writes the number of rows shown in the Open tab instead of the box's real count), so no other error is in a
// picture. The two errors are marked ignored when the spec ends (CodeWorks deletes them 30 days later); the box's error
// table is not written to by this spec otherwise. Every picture is a crop of the Error inbox window or of the Conversation
// window's message box, except the "Error came back" alert, which is a crop of that one alert in the top bar (its list
// in the page is cut to this spec's error, so it names that one; never the meters beside it); each badge is the number of
// the walkthrough step it shows. v2-error-inbox.png, the unmarked picture above the walkthrough, is taken here too, on the
// same filtered list (v2-errors used to take it of the whole box's inbox).
const TAG = `cwmk${RUN}`;
const NAME = `errors marks ${RUN}`;
const A = `${TEST_PROJECT}/${TAG}a.php`;
const B = `${TEST_PROJECT}/${TAG}b.php`;
const PAGE = (f: string) => `${TEST_SITE}/${path.basename(f)}`; // the sandbox site only lets the LAN in
test.setTimeout(420_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';

const hit = async (f: string) => { const r = await fetch(PAGE(f)); expect(r.status).toBe(200); };
const find = (page: Page, needle: string) => page.evaluate(async (tag) => ((await (await fetch('/api/errors?status=all')).json()).items as Array<{ id: number; message: string; count: number; status: string }>).find((x) => x.message.includes(tag)), needle);

test.afterAll(async ({ browser }) => {
  fs.rmSync(A, { force: true }); fs.rmSync(B, { force: true });
  const page = await newPage(browser);
  try {
    for (const t of [`${TAG}a`, `$total_${RUN}`]) { const e = await find(page, t); if (e) await apiPost(page, `/api/errors/${e.id}/status`, { status: 'ignored' }); }
    await resetLayout(page).catch(() => undefined); await endSession(page, tmux);
  } finally { await page.context().close(); }
});

test('setup: two warnings on the sandbox site, and a haiku session', async ({ browser }) => {
  fs.writeFileSync(A, `<?php\n$prices = [];\n$total = $prices['${TAG}a'];\necho "ok";\n`);
  fs.writeFileSync(B, `<?php\n$items = [1, 2];\n$count = count($items);\n$each = $total_${RUN} / $count;\necho "ok";\n`);
  const page = await newPage(browser);
  await resetLayout(page);
  tmux = (await startSession(page, NAME)).tmux;
  for (let i = 0; i < 3; i++) await hit(A);
  for (let i = 0; i < 2; i++) await hit(B);
  await expect.poll(async () => (await find(page, `${TAG}a`))?.count ?? 0, { timeout: 40_000, intervals: [1000] }).toBe(3);
  await expect.poll(async () => (await find(page, `Undefined variable $total_${RUN}`))?.count ?? 0, { timeout: 5_000 }).toBeGreaterThan(0).catch(() => undefined);
  await page.context().close();
});

test('the Error inbox pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Error inbox', 'errors');
  await sizeFloat(page, frame, 1500, 760, { left: 1300, top: 90 });
  const inbox = page.getByTestId('error-inbox');
  await expect(inbox).toBeVisible({ timeout: 20_000 });

  // The Project menu on "test" (its list is never in a picture), then the observer that keeps only this spec's rows.
  await inbox.getByRole('combobox', { name: 'Project' }).click();
  await page.locator('div[role="option"]').filter({ hasText: /^test$/ }).click();
  const MINE = [`${TAG}a`, `Undefined variable $total_${RUN}`];
  await page.evaluate((mine) => {
    const sweep = () => {
      const rows = Array.from(document.querySelectorAll('[data-testid="error-inbox"] [data-testid="error-row"]')) as HTMLElement[];
      let shown = 0;
      for (const r of rows) {
        const ok = mine.some((m) => (r.textContent ?? '').includes(m));
        const want = ok ? '' : 'none';
        if (r.style.display !== want) r.style.display = want;
        if (ok) shown++;
      }
      const tab = document.querySelector('[data-testid="error-inbox"] [role="tab"]') as HTMLElement | null;
      if (tab && /^Open/.test(tab.textContent ?? '')) {
        const want = tab.getAttribute('aria-selected') === 'true' && shown ? `Open (${shown})` : 'Open';
        // Shown over React's own words, which are left alone: replacing them (textContent) breaks React the moment it
        // next removes one of its text nodes ("removeChild" on an empty Open tab).
        const inner = (tab.querySelector('span') ?? tab) as HTMLElement;
        let cover = inner.querySelector(':scope > [data-e2e-tab-cover]') as HTMLElement | null;
        const own = Array.from(inner.childNodes).filter((n) => n !== cover).map((n) => n.textContent).join('');
        if (own === want) { if (cover) { cover.remove(); inner.style.color = ''; } }
        else {
          if (!cover) {
            cover = document.createElement('span');
            cover.setAttribute('data-e2e-tab-cover', '1');
            cover.style.cssText = `position:absolute;left:0;top:0;white-space:nowrap;color:${getComputedStyle(inner).color};`;
            inner.style.position = 'relative';
            inner.appendChild(cover);
          }
          inner.style.color = 'transparent';
          if (cover.textContent !== want) cover.textContent = want;
        }
      }
    };
    (window as unknown as { __mineObs?: MutationObserver }).__mineObs?.disconnect();
    const ob = new MutationObserver(sweep);
    ob.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-selected'] });
    (window as unknown as { __mineObs?: MutationObserver }).__mineObs = ob;
    sweep();
  }, MINE);
  const rowA = inbox.getByTestId('error-row').filter({ hasText: `${TAG}a` });
  const rowB = inbox.getByTestId('error-row').filter({ hasText: `Undefined variable $total_${RUN}` });
  await expect(rowA).toBeVisible({ timeout: 20_000 });
  await rowA.click();
  await expect(inbox.getByTestId('error-message')).toContainText(`${TAG}a`);
  const tabOpen = inbox.getByRole('tab', { name: /^Open/ });
  const where = inbox.getByRole('combobox', { name: 'Where from' });
  const proj = inbox.getByRole('combobox', { name: 'Project' });
  const code = inbox.getByTestId('error-code');
  const fixBtn = inbox.getByTestId('fix-with-claude');
  await page.mouse.move(2600, 1300);
  await page.waitForTimeout(400);
  // Every picture stops under the buttons: below them the raw log lines name the box's LAN address, which stays out of
  // the Help pictures. `pad` is how far under the buttons it reaches (more where a note line is part of the picture).
  const upper = async (pad: number) => {
    const fb = (await frame.boundingBox())!; const bb = (await fixBtn.boundingBox())!;
    return region(page, frame, 0, { x: 0, y: 0, w: fb.width, h: bb.y + bb.height + pad - fb.y });
  };
  /** The note under the buttons belongs to an error picked earlier ("Marked fixed." after another row was picked): hidden. */
  const hideHeading = async () => { await inbox.getByText('Latest occurrences', { exact: true }).evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.visibility = 'hidden'; })); };
  /** A box with room around the words of a one-line note, to ring it (a ring tight on them would run through the letters). */
  const textRing = async (l: Locator, id: string) => {
    const nb = await l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; }); // as ghostOver's textOnly
    return ghost(page, { x: nb.x - 8, y: nb.y - 6, width: nb.width + 16, height: nb.height + 12 }, id);
  };
  const hideStaleNote = async () => { await inbox.getByText(/^(Marked fixed\.|Ignored:|Back in the open list)/).evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.visibility = 'hidden'; })); };

  // The picture above the walkthrough: the inbox with the first warning picked, no marks.
  await hideHeading();
  await page.screenshot({ path: shot('v2-error-inbox.png'), clip: await clipAround([await upper(10)], frame) });
  await clearRegions(page);

  // The header's "floating · drag me to dock" hint is hidden in the marked pictures: the badges of the tabs sit on the
  // header, where they would cover it. In the first picture the window's name moves a little to the right too, so the
  // badge of the Open tab (at the window's left edge) doesn't cover it.
  await hideForShot(frame.getByText('floating · drag me to dock', { exact: true }));
  const title = frame.getByRole('button', { name: 'Choose what this window shows' });

  // Walkthrough 1, 2 and 3: the Open tab, the two menus, a row, and its details with the code.
  await title.evaluate((el) => { (el as HTMLElement).style.marginLeft = '30px'; });
  await marked(page, await upper(10), 'v2-errors-step-list.png', [
    { target: tabOpen, n: 1, shape: 'box', at: 'top-left' },
    { target: where, n: 2, shape: 'box', at: 'top-left' },
    { target: proj, n: 2, shape: 'box', at: 'top-right' },
    { target: rowA, n: 3, shape: 'box', at: 'bottom-right' },
    { target: code, n: 3, shape: 'box', at: 'top-right' },
  ], [frame], 4);
  await title.evaluate((el) => { (el as HTMLElement).style.marginLeft = ''; });
  await clearRegions(page);

  // Walkthrough 4 and 5: the session menu and Fix with Claude; the report lands in the message box, not sent.
  const sessionMenu = inbox.getByRole('combobox', { name: 'Session to send it to' });
  await fixBtn.click();
  const note = inbox.getByText(/message box\. Add anything you want and press Send\./);
  await expect(note).toBeVisible();
  const msg = conv.locator('textarea');
  await expect(msg).toHaveValue(/Fix this error from CodeWorks' error inbox/);
  await page.mouse.move(2600, 1300);
  await hideHeading();
  await marked(page, await upper(62), 'v2-errors-step-fix.png', [
    { target: sessionMenu, n: 4, shape: 'box', at: 'top-left' },
    { target: fixBtn, n: 5, shape: 'box', at: 'top-left' },
    { target: await textRing(note, 'cw-fix-note'), n: 5, shape: 'box', at: 'bottom-right' },
  ], [frame], 4);
  await ghostsOff(page);
  await clearRegions(page);
  await marked(page, conv, 'v2-errors-step-fix-box.png', [
    { target: msg, n: 5, shape: 'box', at: 'top-right', inside: true },
    { target: conv.getByRole('button', { name: 'Send', exact: true }), n: 5, shape: 'box', at: 'top-left' },
  ], [msg, conv.getByTestId('composer-handoff')], 4); // the toolbar above the box whole, not cut through
  await msg.fill('');

  // Walkthrough 6: Mark fixed; the error moves to Fixed.
  await inbox.getByRole('button', { name: 'Mark fixed' }).click();
  await expect(rowA).toHaveCount(0);
  const fixedAt = Date.now();
  await inbox.getByRole('tab', { name: 'Fixed' }).click();
  await expect(rowA).toBeVisible();
  await rowA.click();
  await expect(inbox.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await page.mouse.move(2600, 1300);
  await hideHeading();
  await marked(page, await upper(56), 'v2-errors-step-fixed.png', [
    { target: inbox.getByRole('tab', { name: 'Fixed' }), n: 6, shape: 'box', at: 'top-right' },
    { target: inbox.getByRole('button', { name: 'Reopen' }), n: 8, shape: 'box', at: 'bottom-left' },
    { target: inbox.getByText('fixed', { exact: true }).first(), n: 6, shape: 'box', at: 'top-right' },
  ], [frame], 4);
  await clearRegions(page);

  // Walkthrough 8: Ignore (the second warning), under Ignored.
  await inbox.getByRole('tab', { name: /^Open/ }).click();
  await expect(rowB).toBeVisible();
  await rowB.click();
  const ignoreBtn = inbox.getByRole('button', { name: 'Ignore' });
  await expect(ignoreBtn).toBeVisible();
  await page.mouse.move(2600, 1300);
  await hideStaleNote(); await hideHeading();
  await marked(page, await upper(30), 'v2-errors-step-ignore.png', [
    { target: inbox.getByRole('button', { name: 'Mark fixed' }), n: 6, shape: 'box', at: 'bottom-left' },
    { target: ignoreBtn, n: 8, shape: 'box', at: 'bottom-right' },
  ], [frame], 4);
  await clearRegions(page);
  await ignoreBtn.click();
  await inbox.getByRole('tab', { name: 'Ignored' }).click();
  await expect(rowB).toBeVisible();
  await rowB.click();
  await expect(inbox.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await page.mouse.move(2600, 1300);
  await page.waitForTimeout(400);
  // The result of Ignore: the Ignored tab, the error in it with its ignored badge, and Reopen to bring it back. The note
  // under the buttons is the one hideStaleNote hid before Ignore was clicked (the same element, with Ignore's words now):
  // shown again.
  await hideHeading();
  const ignoredNote = inbox.getByText('Ignored: it keeps counting quietly.');
  await ignoredNote.evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.visibility = 'visible'; }));
  await expect(ignoredNote).toBeVisible();
  const noteRing = await textRing(ignoredNote, 'cw-ignored-note');
  await marked(page, await upper(76), 'v2-errors-step-ignored.png', [
    { target: inbox.getByRole('tab', { name: 'Ignored' }), n: 8, shape: 'box', at: 'top-right' },
    { target: inbox.getByText('ignored', { exact: true }).first(), n: 8, shape: 'box', at: 'top-right' },
    { target: inbox.getByRole('button', { name: 'Reopen' }), n: 8, shape: 'box', at: 'top-right' },
    { target: noteRing, n: 8, label: 'what Ignore did', shape: 'box', at: 'bottom-right' },
  ], [frame], 4);
  await clearRegions(page); await ghostsOff(page);

  // Walkthrough 7: more than a minute after Mark fixed, the same error happens again: it comes back, at the top of Open.
  await page.waitForTimeout(Math.max(0, 63_000 - (Date.now() - fixedAt)));
  // The top bar's alert lists every error on the box that came back: in this page, its list (GET /api/errors/summary)
  // keeps only this spec's error, as the observer keeps only this spec's rows, so the alert names it.
  await page.route('**/api/errors/summary', async (route) => {
    const r = await route.fetch();
    const j = await r.json() as { cameBack?: Array<{ message: string }> };
    j.cameBack = (j.cameBack ?? []).filter((x) => x.message.includes(`${TAG}a`));
    await route.fulfill({ response: r, json: j });
  });
  await hit(A);
  await inbox.getByRole('tab', { name: /^Open/ }).click();
  await expect(rowA).toContainText('came back', { timeout: 30_000 });
  await rowA.click();
  await page.mouse.move(2600, 1300);
  await page.waitForTimeout(600);
  const badge = rowA.getByText('came back');
  await hideStaleNote(); await hideHeading();
  // The came back badge is ringed without a number of its own (its number would cover the Fixed tab or the message).
  await marked(page, await upper(30), 'v2-errors-step-cameback.png', [
    { target: badge, shape: 'box' },
    { target: rowA, n: 7, shape: 'box', at: 'bottom-left' },
  ], [frame], 4);
  await clearRegions(page);

  // The "Error came back" alert in the top bar: a crop of that one alert (never the meters beside it), naming this spec's
  // error (the route above).
  const alert = page.getByTestId('error-alert');
  await expect(alert).toHaveCount(1, { timeout: 30_000 });
  await expect(alert).toHaveAttribute('title', new RegExp(`${TAG}a`));
  await expect(alert).toContainText('Error came back');
  // The alert centres its text, so a long one loses its start ("e back: …") as well as its end; the picture shows it from
  // the start, cut at the right (CodeWorks' own fix for this is due in ErrorAlerts.tsx).
  await alert.evaluate((el) => { (el as HTMLElement).style.justifyContent = 'flex-start'; });
  const b = (await alert.boundingBox())!;
  await page.screenshot({ path: shot('v2-errors-came-back-alert.png'), clip: { x: Math.round(b.x - 6), y: Math.round(b.y - 6), width: Math.round(b.width + 12), height: Math.round(b.height + 12) } });
  await page.unroute('**/api/errors/summary');
  void (null as unknown as Locator); void TEST_PROJECT;
  await page.context().close();
});
