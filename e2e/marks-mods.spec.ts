import { test, expect, type Page } from '@playwright/test';
import { newPage, resetLayout, openWorksheet, addWindow, sizeFloat, region, regionOf, clearRegions, marked, apiPost, TEST_PROJECT } from './marks-kit-b';

// Marked-up pictures of the Mods window for its Help walkthrough (web/src/help/topics/mods.md).
//
// The Mods window installs real mods from GitHub and has a real Opus read them (several minutes, on the subscription),
// so this spec NEVER runs against the live CodeWorks. It runs only against a TEST COPY of the server (own data folder,
// own mods folder, own tmux socket, own port): CW_COPY=mods, CW_URL=<the copy>, CODEWORKS_DATA_DIR=<the copy's data
// folder>. The copy needs, in the test project, the mod "flightdeck" already approved and turned on, and a running
// session named "mods test copy" that loaded it (the spec uses that session and neither starts nor ends one). Run it
// with:
//
//   cd <the repo> && CW_COPY=mods CW_URL=http://127.0.0.1:7785 CODEWORKS_DATA_DIR=/srv/cw-mods-test/data CW_TEST_PROJECT=/srv/www/test npx playwright test -c e2e/playwright.config.ts marks-mods
//
// One community mod is installed for the walkthrough pictures (CW_MOD_ID names it; otherwise the best-starred one that
// only draws, passed the listing's own check and isn't installed yet), read by Opus, and then thrown away with Don't
// add, so nothing new stays on. Pictures are single-window crops (the Mods window, its Read the check dialog, the
// Terminal window), never whole pages; each badge is the number of the walkthrough step it shows.
test.skip(process.env.CW_COPY !== 'mods', 'Pictures of the Mods window are taken against a test copy (CW_COPY=mods); see the comment at the top.');
test.setTimeout(1_800_000);
test.describe.configure({ mode: 'serial' });

const SESSION = 'mods test copy';
const MOD = 'flightdeck';

type Row = { id: string; name: string; author: string | null; stars: number | null; reach: { level: number | null } | null; check: string; community: boolean; anthropic: unknown; installable: boolean; installedKey: string | null; archived: boolean; pin: { repo: string } | null };

/** The community mods that only draw, passed the listing's own check, can be installed and aren't yet, best-starred first. */
async function candidates(page: Page): Promise<Row[]> {
  const j = await page.evaluate(async () => (await fetch('/api/mods/catalogue?reach=0&sort=stars&dir=desc&limit=50')).json());
  return (j.rows as Row[]).filter((r) => r.community && !r.anthropic && r.reach?.level === 0 && r.check === 'passed' && r.installable && !r.installedKey && !r.archived);
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  await page.context().close();
});

test('the mod to install: the candidates', async ({ browser }) => {
  const page = await newPage(browser);
  const list = await candidates(page);
  console.log(`[mods] candidates (community, draws only, passed, not installed), best-starred first:\n${list.slice(0, 12).map((r) => `  ${r.id}  ${r.name}  by ${r.author}  ${r.stars} stars  ${r.pin?.repo}`).join('\n')}`);
  expect(list.length).toBeGreaterThan(0);
  await page.context().close();
});

test('the Mods pictures: Find more, the check running and done, This project, My mods, Read the check, the side pane', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const mine = async () => page.evaluate(async () => (await (await fetch('/api/mods/mine')).json()).mods.map((m: { name: string; onIn: string[] }) => `${m.name}:${m.onIn.length}`));
  // A card left over from an earlier run is cancelled and cleared first (the same calls as Cancel and Don't add/Dismiss).
  const left = await page.evaluate(async (project) => (await (await fetch(`/api/mods/project?project=${encodeURIComponent(project)}`)).json()).jobs as Array<{ id: string; stage: string }>, TEST_PROJECT);
  for (const j of left) {
    if (['queued', 'downloading', 'checking', 'reviewing'].includes(j.stage)) await apiPost(page, '/api/mods/jobs/cancel', { id: j.id });
    await apiPost(page, '/api/mods/decline', { jobId: j.id });
  }
  const before = await mine();
  expect(before).toContain(`${MOD}:1`);

  // Which mod the walkthrough installs.
  const cands = await candidates(page);
  const pick = process.env.CW_MOD_ID ? cands.find((r) => r.id === process.env.CW_MOD_ID) : cands[0];
  expect(pick, 'a mod to install').toBeTruthy();
  console.log(`[mods] picked ${pick!.id} (${pick!.name} by ${pick!.author}, ${pick!.stars} stars, ${pick!.pin?.repo})`);

  const conv = await openWorksheet(page, SESSION);
  await expect(conv).toBeVisible();
  const frame = await addWindow(page, 'Mods', 'mods');
  await sizeFloat(page, frame, 1100, 800, { left: 1500, top: 60 });
  const win = frame.getByTestId('mods-window');
  await expect(win).toBeVisible();
  const tab = (name: string) => win.getByRole('tab', { name, exact: true });
  const total = win.getByTestId('mods-total');

  // Walkthrough 1 and 2: Find more.
  await tab('Find more').click();
  await expect(win.getByTestId('mods-row').first()).toBeVisible({ timeout: 60_000 });
  await expect(total).toContainText(/mods?$/);
  const firstInstall = win.getByTestId('mods-row').filter({ has: page.getByRole('button', { name: /^Install / }) }).first().getByRole('button', { name: /^Install / });
  await page.mouse.move(5, 5); await page.waitForTimeout(400);
  await marked(page, frame, 'v2-mods-step-find.png', [
    { target: win.getByRole('textbox', { name: 'Search the mods' }), n: 1, label: 'Search', shape: 'box', at: 'top-left' },
    { target: win.getByTestId('mods-sort-stars'), n: 1, label: 'click to sort', shape: 'box', at: 'top-right' },
    { target: win.getByTestId('mods-sort-reach'), n: 1, shape: 'box', at: 'top-right' },
    { target: firstInstall, n: 2, label: 'Install', shape: 'box', at: 'top-left' },
  ], [frame], 4);

  // Walkthrough 2 and 3: Install on one mod, and its card while Opus reads it.
  await win.getByRole('textbox', { name: 'Search the mods' }).fill(pick!.name);
  const row = win.locator(`[data-testid="mods-row"][data-id="${pick!.id}"]`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole('button', { name: `Install ${pick!.name}` }).click();
  const card = win.getByRole('group', { name: `Install: ${pick!.name}` });
  await expect(card).toBeVisible({ timeout: 30_000 });
  const started = Date.now();
  let last = '';
  await expect.poll(async () => {
    const stage = (await card.getAttribute('data-stage')) ?? '';
    if (['queued', 'downloading', 'checking', 'reviewing'].includes(stage) && stage !== last) {
      last = stage;
      await page.mouse.move(5, 5);
      await marked(page, frame, 'v2-mods-step-checking.png', [
        { target: card.getByTestId('mods-stage'), n: 3, shape: 'box', at: 'bottom-right' },
        { target: card.getByRole('button', { name: 'Cancel', exact: true }), n: 3, shape: 'box', at: 'bottom-right' },
      ], [card, row], 4, 2);
    }
    return stage;
  }, { timeout: 15 * 60_000, intervals: [1000], message: 'the check reaches ready (or fails)' }).toMatch(/^(ready|failed|cancelled)$/);
  const minutes = ((Date.now() - started) / 60_000).toFixed(1);
  const stage = await card.getAttribute('data-stage');
  console.log(`[mods] ${pick!.name}: stage ${stage} after ${minutes} minutes (last running stage pictured: ${last})`);

  // Walkthrough 3 and 4: the finished card, with its verdict and the two buttons (or, if the check failed, what it says).
  await page.mouse.move(5, 5); await page.waitForTimeout(500);
  if (stage === 'ready' && await card.getByTestId('mods-verdict').count()) {
    // The cards above the tabs scroll after 60% of the window and this check is longer than that: scrolled to its end, the
    // picture shows the end of the check, the yellow box that lists the reasons for care, and the two buttons.
    const cards = win.getByTestId('mods-cards');
    await cards.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.mouse.move(5, 5); await page.waitForTimeout(500);
    const turnOn = card.getByRole('button', { name: 'Turn on for this project', exact: true });
    const dont = card.getByRole('button', { name: "Don't add", exact: true });
    const care = card.getByTestId('mods-warning');
    console.log(`[mods] ready: yellow box ${await care.count()}, red box ${await card.getByTestId('mods-notallowed').count()}, Turn on ${await turnOn.count()}; verdict: ${await card.getByTestId('mods-verdict-summary').innerText()}`);
    await marked(page, frame, 'v2-mods-step-ready.png', [
      ...(await care.count() ? [{ target: care, n: 3, shape: 'box' as const, at: 'top-right' as const }] : [{ target: card.getByTestId('mods-concerns'), n: 3, label: 'concerns', shape: 'box' as const, at: 'top-right' as const, inside: true }]),
      ...(await turnOn.count() ? [{ target: turnOn, n: 4, shape: 'box' as const, at: 'bottom-left' as const }] : []),
      { target: dont, n: 4, shape: 'box', at: 'bottom-right' },
    ], [cards], 4, 2);
    await dont.click(); // nothing new stays on
  } else {
    console.log(`[mods] the check did not finish (${stage}): ${await card.innerText()}`);
    await marked(page, frame, 'v2-mods-step-ready.png', [{ target: card, n: 3, shape: 'box', at: 'top-right', inside: true }], [frame], 4);
    await card.getByRole('button', { name: /Dismiss|Don't add/ }).click();
  }
  await expect(win.getByTestId('mods-job')).toHaveCount(0, { timeout: 15_000 });
  expect(await mine()).toEqual(before); // flightdeck is as it was; the picked mod is gone
  await win.getByRole('textbox', { name: 'Search the mods' }).fill('');

  // Walkthrough 5 and 6: This project.
  await tab('This project').click();
  const item = win.locator(`[data-testid="mods-on-item"]`, { hasText: MOD });
  await expect(item).toBeVisible({ timeout: 20_000 });
  await expect(item.getByTestId('mods-loaded')).toContainText(`Loaded in: ${SESSION}`);
  await expect(win.getByTestId('mods-history-item').first()).toBeVisible();
  await page.mouse.move(5, 5); await page.waitForTimeout(400);
  const historyBox = await regionOf(page, [win.getByText('History', { exact: true }), win.getByTestId('mods-history-item').nth(0), win.getByTestId('mods-history-item').nth(1)], 0);
  await marked(page, frame, 'v2-mods-step-project.png', [
    { target: item.getByText(`Loaded in: ${SESSION}`), n: 6, shape: 'box', at: 'bottom-right', dx: 50, dy: -6 },
    { target: item.getByRole('button', { name: `Turn off ${MOD}` }), n: 6, shape: 'box', at: 'bottom-left' },
    { target: item.getByRole('button', { name: `Emergency off ${MOD}` }), n: 6, shape: 'box', at: 'bottom-right', dx: 16 },
    { target: historyBox, n: 6, shape: 'box', at: 'top-right', inside: true },
  ], [item, historyBox], 4, 0);
  await clearRegions(page);

  // My mods, and Read the check.
  await tab('My mods').click();
  const mineItem = win.locator('[data-testid="mods-mine-item"]', { hasText: MOD });
  await expect(mineItem).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('mods-mine-item')).toHaveCount(1);
  await page.mouse.move(5, 5); await page.waitForTimeout(400);
  await marked(page, frame, 'v2-mods-mine.png', [
    { target: mineItem.getByRole('button', { name: `Read the check of ${MOD}` }), n: 1, shape: 'box', at: 'bottom-left' },
    { target: mineItem.getByRole('button', { name: `Check for updates of ${MOD}` }), n: 2, shape: 'box', at: 'bottom-right' },
  ], [mineItem], 4, 6);
  await mineItem.getByRole('button', { name: `Read the check of ${MOD}` }).click();
  const dlg = page.getByRole('dialog', { name: `The check of ${MOD}` });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId('mods-raw')).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(700); // the dialog's opening animation
  // The top of the box: the check as it reads on the card, and where the scan of the files disagreed with it.
  const top = await region(page, dlg, 0, { x: 0, y: 0, w: (await dlg.boundingBox())!.width, h: 905 });
  await marked(page, top, 'v2-mods-check.png', [
    { target: dlg.getByTestId('mods-verdict'), n: 1, shape: 'box', at: 'top-right', inside: true },
    ...(await dlg.getByTestId('mods-disagreements').count() ? [{ target: dlg.getByTestId('mods-disagreements'), n: 2, shape: 'box' as const, at: 'bottom-right' as const, inside: true }] : []),
  ], [top], 4, 0);
  await clearRegions(page);
  await dlg.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dlg).toHaveCount(0);

  await page.context().close();
});

test('the side pane in the Terminal window', async ({ browser }) => {
  const page: Page = await newPage(browser);
  await openWorksheet(page, SESSION);
  // A second Terminal window of the session, floating and wide enough for the pane (flightdeck's pane needs 200 columns).
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Terminal', exact: true }).click();
  const frame = page.getByTestId('float-window').locator('[data-win-id][data-view="terminal"]');
  await expect(frame).toBeVisible({ timeout: 20_000 });
  await sizeFloat(page, frame, 1700, 700, { left: 300, top: 100 });
  await page.waitForTimeout(2000);
  // The session was sized for another screen: Fit here (a button of CodeWorks' own) sizes it to this window, wide enough for the pane.
  const fit = frame.getByRole('button', { name: 'Fit here' });
  if (await fit.count()) await fit.click();
  await expect(fit).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(3000); // the pane draws itself
  const b = (await frame.boundingBox())!;
  const pane = await region(page, frame, 0, { x: b.width * 0.66, y: 36, w: b.width * 0.34 - 12, h: b.height * 0.83 });
  await page.mouse.move(5, 5);
  await marked(page, frame, 'v2-mods-terminal-pane.png', [
    { target: pane, n: 1, label: "flightdeck's side pane", shape: 'box', at: 'bottom-left', inside: true },
  ], [frame], 4);
  await clearRegions(page);
  await page.context().close();
});
