import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { newPage, resetLayout, startSession, endSession, openWorksheet, addWindow, sizeFloat, region, regionOf, clearRegions, marked, apiPost, RUN } from './marks-kit-b';
import { hideForShot, SERVER, TEST_PROJECT, TEST_SITE, keyFor } from './helpers';

// Marked-up pictures of Error cleanup for its Help walkthrough (web/src/help/topics/error-cleanup.md). Against the live service, in a haiku session
// of its own in the test project. The button is pressed for real (the request shows in the conversation) and the session is
// stopped at once with Escape, as v2-error-cleanup does, so Claude never gets to the inbox; Claude's side is then played by
// this spec as the codeworks-bridge mod would (POST /api/mod/errors/list and /mark with the session's own key and the session's
// id), on two real PHP warnings of the test project (made on the sandbox site, as marks-errors does). The Error inbox is
// one list for the whole box: each picture of it has the Project menu on "test" and an observer in the page that hides every
// row that is not one of the two (and writes the number of rows shown in the Open tab). The two errors are marked fixed
// by the bridge (that is the step shown) and marked ignored when the spec ends. Every picture is a crop of the Conversation
// window, the Error inbox window or the Timeline window; each badge is the number of the walkthrough step it shows.
const TAG = `cwec${RUN}`;
const NAME = `error cleanup marks ${RUN}`;
const A = `${TEST_PROJECT}/${TAG}a.php`;
const B = `${TEST_PROJECT}/${TAG}b.php`;
const DRAFT = 'a draft that Error cleanup leaves alone';
const PROMPT_START = /CodeWorks › Error cleanup \((?:the owner|Sam|the owner) pressed Error cleanup in CodeWorks\)/; // the owner's name: Sam on the clean copy
const NOTE = 'defined the missing price and total';
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';
let sessionId = '';

async function bridge(route: string, body: Record<string, unknown>) {
  const r = await fetch(`${SERVER}${route}`, { method: 'POST', headers: { authorization: `Bearer ${keyFor(body.sessionId === sessionId ? tmux : undefined)}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) as Record<string, unknown> | null };
}
const hit = async (f: string) => { const r = await fetch(`${TEST_SITE}/${path.basename(f)}`); expect(r.status).toBe(200); };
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
  const s = await startSession(page, NAME);
  tmux = s.tmux; sessionId = s.sessionId;
  for (let i = 0; i < 3; i++) await hit(A);
  for (let i = 0; i < 2; i++) await hit(B);
  await expect.poll(async () => (await find(page, `${TAG}a`))?.count ?? 0, { timeout: 40_000, intervals: [1000] }).toBe(3);
  await expect.poll(async () => (await find(page, `$total_${RUN}`))?.count ?? 0, { timeout: 20_000, intervals: [1000] }).toBe(2);
  await page.context().close();
});

test('the Error cleanup pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, NAME);
  const box = conv.locator('textarea');
  await box.fill(DRAFT);

  // Walkthrough 1: the button, right after Handoff; pressed, the request goes in as a message and the draft stays.
  const handoff = conv.getByTestId('composer-handoff');
  const cleanup = conv.getByTestId('composer-error-cleanup');
  await expect(cleanup).toBeEnabled({ timeout: 30_000 });
  await page.mouse.move(2600, 1300);
  await marked(page, conv, 'v2-errorcleanup-step-button.png', [
    { target: handoff, label: 'Handoff', shape: 'box', at: 'top-left' },
    { target: cleanup, n: 1, shape: 'box', at: 'top-right' },
  ], [handoff, cleanup, box], 6);
  await cleanup.click();
  await expect(conv.getByTestId('conversation-list')).toContainText(PROMPT_START, { timeout: 60_000 });
  await apiPost(page, `/api/sessions/${tmux}/keys`, { keys: ['Escape'] }).catch(() => undefined); // the session never gets to the inbox
  await expect(box).toHaveValue(DRAFT);
  await page.mouse.move(2600, 1300);
  const sent = conv.getByTestId('conversation-list').getByText(PROMPT_START).first();
  await marked(page, conv, 'v2-errorcleanup-step-sent.png', [
    // The ring takes in the "Sent … · waiting for Claude" line under the request too, rather than running through it.
    { target: await regionOf(page, [sent, conv.getByTestId('sent-waiting-line')], 2), n: 1, label: 'the request, sent for you', shape: 'box', at: 'top-left' },
    { target: box, n: 1, label: 'your half-typed message stays', shape: 'box', at: 'top-right', inside: true },
  ], [sent, box, conv.getByRole('button', { name: 'Send', exact: true })], 6); // Send whole, at the right of the box
  await box.fill('');

  // The Error inbox on the test project, only the two warnings in view.
  const frame = await addWindow(page, 'Error inbox', 'errors');
  await sizeFloat(page, frame, 1500, 620, { left: 1300, top: 90 });
  const inbox = page.getByTestId('error-inbox');
  await expect(inbox).toBeVisible({ timeout: 20_000 });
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
        const inner = tab.querySelector('span') ?? tab;
        if (inner.textContent !== want) inner.textContent = want;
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
  await expect(rowB).toBeVisible();
  await page.mouse.move(2600, 1300);
  await page.waitForTimeout(400);
  // The pictures of the inbox stop under the buttons: below them the raw log lines name the box's LAN address.
  const fixBtn = inbox.getByTestId('fix-with-claude');
  const upper = async (pad: number) => {
    const fb = (await frame.boundingBox())!; const bb = (await fixBtn.boundingBox())!;
    return region(page, frame, 0, { x: 0, y: 0, w: fb.width, h: bb.y + bb.height + pad - fb.y });
  };
  await expect(fixBtn).toBeVisible();
  // The header's "floating · drag me to dock" hint is hidden (the tabs' badges sit on the header), and in the first
  // picture the window's name moves a little to the right, so the Open tab's badge at the window's left edge doesn't
  // cover it.
  await hideForShot(frame.getByText('floating · drag me to dock', { exact: true }));
  const title = frame.getByRole('button', { name: 'Choose what this window shows' });
  await title.evaluate((el) => { (el as HTMLElement).style.marginLeft = '30px'; });
  await marked(page, await upper(10), 'v2-errorcleanup-step-open.png', [
    { target: inbox.getByRole('tab', { name: /^Open/ }), n: 2, shape: 'box', at: 'top-left' },
    { target: await regionOf(page, [rowA, rowB], 0), n: 2, label: 'this project\'s open errors', shape: 'box', at: 'bottom-left' },
  ], [frame], 4);
  await title.evaluate((el) => { (el as HTMLElement).style.marginLeft = ''; });
  await clearRegions(page);

  // Walkthrough 2: Claude lists the errors (the bridge's call); the text starts with CodeWorks' own header and fences each error.
  const list = await bridge('/api/mod/errors/list', { sessionId });
  expect(list.status, JSON.stringify(list.json)).toBe(200);
  expect(String(list.json?.text).startsWith('CodeWorks › Error inbox: the open errors of the project ')).toBe(true);
  expect(String(list.json?.text)).toMatch(/\[LOG DATA [0-9a-f]+ START\]/);

  // Walkthrough 4: Claude marks them fixed with a note: they leave Open at once, show under Fixed, and the Timeline says so.
  const a = await find(page, `${TAG}a`); const b = await find(page, `$total_${RUN}`);
  const mark = await bridge('/api/mod/errors/mark', { sessionId, ids: [a!.id, b!.id], note: NOTE });
  expect(mark.status, JSON.stringify(mark.json)).toBe(200);
  expect(mark.json).toMatchObject({ ok: true });
  expect((mark.json?.changed as number[]).length).toBe(2);
  await expect(rowA).toHaveCount(0, { timeout: 15_000 });
  await inbox.getByRole('tab', { name: 'Fixed' }).click();
  await expect(rowA).toBeVisible();
  await rowA.click();
  await page.mouse.move(2600, 1300);
  await page.waitForTimeout(400);
  await marked(page, await upper(10), 'v2-errorcleanup-step-fixed.png', [
    { target: inbox.getByRole('tab', { name: 'Fixed' }), n: 4, shape: 'box', at: 'top-right' },
    { target: await regionOf(page, [rowA, rowB], 0), n: 4, label: 'both are here now', shape: 'box', at: 'bottom-left' },
    { target: inbox.getByText('fixed', { exact: true }).first(), n: 4, shape: 'box', at: 'top-right' },
  ], [frame], 4);
  await clearRegions(page);

  // The Timeline: the green line, one per batch it marks.
  const tl = await addWindow(page, 'Timeline & notes', 'timeline');
  await sizeFloat(page, tl, 1100, 560, { left: 1300, top: 160 });
  const line = tl.getByText(/Marked 2 errors fixed in the Error inbox/).first();
  await expect(line).toBeVisible({ timeout: 20_000 });
  await page.mouse.move(2600, 1300);
  // The ring has a little room each side of the line's words (tight on them it runs through the first and last letters).
  const lb = (await line.boundingBox())!;
  const lineRing = await region(page, line, 0, { x: -6, y: 1, w: lb.width + 12, h: lb.height - 2 });
  await marked(page, tl, 'v2-errorcleanup-step-timeline.png', [
    { target: lineRing, n: 4, shape: 'box', at: 'top-right' },
  ], [tl], 4);
  await page.context().close();
});
