import { test, expect, type Browser, type Locator, type Page, type Route } from '@playwright/test';
import { login, shot, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures of Settings › Other boxes for its Help walkthrough (web/src/help/topics/other-boxes.md), the owner
// Against the live service, but
// the card shows TEST DATA only: every /api/boxes route is answered in the page (a made-up box "Lamp two" at a made-up
// address), so Save boxes and Prepare box never reach CodeWorks: nothing is saved, no box is contacted, and no real box
// is ever in a picture. Every picture is a crop of the Other boxes card only; each badge is the number of the step it
// shows (the walkthrough's, or "Preparing a box"'s where the caption says so).
const VP = { width: 2560, height: 1440 };
test.setTimeout(120_000);

// The made-up addresses come from the range kept for examples (192.0.2.x, RFC 5737), and the server's name and its owner's are
// the ones the running CodeWorks words its own steps with (read from the card and /api/edition at the start of the test), so
// the same data serves both editions.
const BOX = { id: 'lamp2', label: 'Lamp two', address: '192.0.2.50', user: 'dev', sshPort: 22, projectRoots: ['/home/dev/projects'], hasSnap: false };
// A made-up key, and a made-up address in its from="…" (not CodeWorks' own).
const FROM = '192.0.2.10';
const KEY = `restrict,from="${FROM}" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyForTheHelpPictureOnlyNotARealKey00000 codeworks@example-server`;
const NOW = Date.now();
const possessive = (n: string) => (n.endsWith('s') ? `${n}'` : `${n}'s`);
/** Prepare box's steps as server/src/services/remote/prepare.ts words them on this server. */
const prepareSteps = (server: string, rules: string) => [
  { id: 'connect', title: 'Connect to the box', state: 'passed', detail: 'Signed in as dev; learned the host key.' },
  { id: 'not-root', title: "The account isn't root", state: 'passed', detail: 'dev (uid 1000).' },
  { id: 'shell', title: 'The login shell is a POSIX shell', state: 'passed', detail: '/bin/bash' },
  { id: 'tmux', title: 'tmux 3.2 or newer', state: 'passed', detail: 'tmux 3.4' },
  { id: 'claude', title: 'Claude Code is installed', state: 'passed', detail: '/home/dev/.local/bin/claude' },
  { id: 'clock', title: `The clock matches ${possessive(server)}`, state: 'passed', detail: '1 s apart.' },
  { id: 'linger', title: 'Sessions keep running with nobody signed in (linger)', state: 'failed', detail: 'Linger is off. On the box, run once: sudo loginctl enable-linger dev' },
  { id: 'rules', title: `${rules} standing rules copied to the box`, state: 'passed', detail: 'Written to /home/dev/.claude/CLAUDE.md.' },
];
let STEPS: ReturnType<typeof prepareSteps> = [];

/** Every /api/boxes route answers with the test data; nothing about boxes reaches CodeWorks. */
async function useTestData(page: Page) {
  const st = { saved: [] as typeof BOX[], prepared: false };
  await page.route('**/api/boxes**', (r: Route) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    if (p === '/api/boxes' && req.method() === 'GET') return r.fulfill({ json: { boxes: st.saved } });
    if (p === '/api/boxes' && req.method() === 'PUT') {
      const body = req.postDataJSON() as { boxes: typeof BOX[] };
      st.saved = body.boxes;
      return r.fulfill({ json: { boxes: st.saved } });
    }
    if (p === '/api/boxes/status') {
      return r.fulfill({ json: { boxes: st.saved.map((b) => ({
        id: b.id, connected: st.prepared, lastError: null, since: st.prepared ? NOW : null, prepared: st.prepared,
        hostKey: st.prepared ? 'ED25519 SHA256:Ex4mpleHostKeyFingerprintForHelpOnly0000000' : null,
        prepare: st.prepared ? { running: false, prepared: true, at: NOW, steps: STEPS } : null, preparedTarget: null,
      })) } });
    }
    if (p === `/api/boxes/${BOX.id}/key-line`) return r.fulfill({ json: { line: KEY, from: FROM, note: null } });
    if (p === `/api/boxes/${BOX.id}/prepare` && req.method() === 'POST') {
      st.prepared = true;
      return r.fulfill({ json: { prepared: true, at: NOW, steps: STEPS } });
    }
    return r.fulfill({ status: 404, json: { error: 'test data only' } });
  });
}

async function newPage(browser: Browser): Promise<Page> {
  // No service worker: page.route doesn't see the requests a service worker handles.
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await useTestData(page);
  await login(page);
  return page;
}

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

/** As marked, in groups drawn one after another, each with its own room round its targets; noShape keeps a group's
 * badges and labels and drops its rings and boxes. markUp clears its layer (id 'cw-e2e-marks', helpers.ts) on each
 * call, so each group's layer is renamed before the next is drawn, and all of them are removed after the picture. */
async function markedGroups(page: Page, frame: Locator, name: string, groups: { marks: Mark[]; pad: number; noShape?: boolean }[], also: Locator[] = []) {
  const kept = 'cw-e2e-marks-kept';
  try {
    const extents = [];
    for (const g of groups) {
      extents.push((await markUp(page, g.marks, { within: frame, pad: g.pad })).extent);
      await page.evaluate(({ k, noShape }) => {
        const l = document.getElementById('cw-e2e-marks');
        if (!l) return;
        if (noShape) l.querySelector('svg')?.remove();
        l.id = ''; l.classList.add(k);
      }, { k: kept, noShape: !!g.noShape });
    }
    const x = Math.min(...extents.map((e) => e.x)), y = Math.min(...extents.map((e) => e.y));
    const extent = { x, y, width: Math.max(...extents.map((e) => e.x + e.width)) - x, height: Math.max(...extents.map((e) => e.y + e.height)) - y };
    await page.screenshot({ path: shot(name), clip: await clipAroundMarks({ extent, clear: async () => undefined }, frame, also, 20) });
  } finally {
    await page.evaluate((k) => document.querySelectorAll(`.${k}`).forEach((l) => l.remove()), kept);
  }
}

test('Settings › Other boxes, marked for its walkthrough (test data, nothing saved or contacted)', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Settings', exact: true }).click();
  const card = page.locator('section[data-card="boxes"]');
  await card.scrollIntoViewIfNeeded();
  const none = card.getByText(/^No other boxes: sessions run on .+ only\.$/);
  await expect(none).toBeVisible({ timeout: 20_000 });
  const server = /^No other boxes: sessions run on (.+) only\.$/.exec((await none.textContent()) ?? '')![1];
  const ed = await page.evaluate(async () => (await (await fetch('/api/edition')).json()) as { edition: string; owner: string });
  STEPS = prepareSteps(server, ed.edition === 'clean' ? 'Your' : possessive(ed.owner));
  const heading = card.getByRole('heading', { name: 'Other boxes' });

  // Walkthrough 1: Add box. A box round the button only (a ring grew over "No other boxes" above it), and its badge
  // beside it, on its right: drawn on a stand-in just right of the button, added for this picture only (no badge corner
  // of the box is clear: above is that line, below is Save boxes).
  const add = card.getByRole('button', { name: 'Add box', exact: true });
  await add.evaluate((b) => {
    (b as HTMLElement).style.position = 'relative';
    const a = document.createElement('span');
    a.dataset.testid = 'e2e-beside';
    a.style.cssText = 'position:absolute;left:100%;top:0;width:40px;height:100%;pointer-events:none;';
    b.appendChild(a);
  });
  await markedGroups(page, card, 'v2-boxes-step-add.png', [
    { marks: [{ target: add, shape: 'box' }], pad: 3 },
    { marks: [{ target: add.getByTestId('e2e-beside'), n: 1, shape: 'box', at: 'top-left', inside: true }], pad: 0, noShape: true },
  ], [heading, card.getByRole('button', { name: 'Save boxes' })]);
  await add.evaluate((b) => { b.querySelector('[data-testid="e2e-beside"]')?.remove(); (b as HTMLElement).style.position = ''; });
  await add.click();

  // Walkthrough 2 to 6: the form, filled in.
  const form = card.getByRole('group', { name: 'New box' });
  await form.locator('#box-label').fill(BOX.label);
  await form.locator('#box-id').fill(BOX.id);
  await form.locator('#box-address').fill(BOX.address);
  await form.locator('#box-user').fill(BOX.user);
  await form.locator('#box-roots').fill(BOX.projectRoots.join('\n'));
  const addToList = form.getByRole('button', { name: 'Add to list', exact: true });
  await expect(addToList).toBeEnabled();
  const row = (id: string) => form.locator(`#${id}`).locator('xpath=ancestor::div[contains(@class,"set-row")][1]');
  await form.scrollIntoViewIfNeeded();
  await marked(page, card, 'v2-boxes-step-form.png', [
    { target: form.locator('#box-label'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: form.locator('#box-id'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: form.locator('#box-address'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: form.locator('#box-user'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: form.locator('#box-ssh-port'), n: 3, shape: 'box', at: 'top-right', inside: true },
    { target: form.locator('#box-roots'), n: 4, label: 'one folder per line', shape: 'box', at: 'top-right' },
    { target: form.locator('#box-snap'), n: 5, at: 'top-right' },
    { target: addToList, n: 6, at: 'top-right' },
  ], [row('box-label'), addToList], 4);
  await addToList.click();

  // Walkthrough 6 and 7: on the list, "Not saved yet", and Save boxes.
  const listed = card.locator(`[data-box="${BOX.id}"]`);
  await expect(listed).toContainText('Not saved yet');
  const save = card.getByRole('button', { name: 'Save boxes', exact: true });
  await expect(save).toBeEnabled();
  await marked(page, card, 'v2-boxes-step-save.png', [
    { target: listed.getByText('Not saved yet'), n: 6, at: 'bottom-right' },
    { target: save, n: 7, at: 'top-right' },
  ], [listed, heading]);
  await save.click();

  // Preparing a box, 1 and 3: the key line with Copy, then Prepare box.
  const setup = card.locator(`[data-box-setup="${BOX.id}"]`);
  const keyLine = setup.locator('[data-part="key-line"]');
  await expect(keyLine).toHaveText(KEY, { timeout: 15_000 });
  const copy = setup.getByRole('button', { name: `Copy the key line for ${BOX.label}` });
  const prepare = setup.getByRole('button', { name: `Prepare box ${BOX.label}` });
  await expect(prepare).toBeEnabled();
  await markedGroups(page, card, 'v2-boxes-prepare-key.png', [
    // The key line's box just inside its own border (the card's description sits just above it), its label under it;
    // Copy's badge above Copy.
    { marks: [{ target: keyLine, n: 1, label: 'the key line for the box', shape: 'box', at: 'bottom-right' }], pad: -3 },
    { marks: [
      { target: copy, n: 1, at: 'top-right' },
      { target: prepare, n: 3, label: 'Prepare box', at: 'bottom-right' },
    ], pad: 3 },
  ], [listed, setup]);
  await prepare.click();

  // Preparing a box, 3: the steps, each ✓ passed, ✗ failed, – skipped or i (a note), and the result line.
  const result = setup.locator('[data-part="prepare-result"]');
  await expect(result).toHaveText('Prepared: CodeWorks connects to this box by itself from now on.');
  const steps = setup.getByRole('list', { name: 'Prepare box steps' });
  await expect(steps.locator('li')).toHaveCount(STEPS.length);
  const failed = steps.locator('li').nth(6);
  await failed.evaluate((li) => {
    (li as HTMLElement).style.position = 'relative';
    const a = document.createElement('span');
    a.dataset.testid = 'e2e-wider';
    a.style.cssText = 'position:absolute;left:-6px;right:-6px;top:0;bottom:0;pointer-events:none;';
    li.appendChild(a);
  });
  await markedGroups(page, card, 'v2-boxes-prepare-steps.png', [
    { marks: [
      { target: result, n: 3, label: 'how it ended', shape: 'box', at: 'top-right' },
      { target: steps, label: 'each step, with what it found', shape: 'box', at: 'top-right', inside: true },
    ], pad: 6 },
    // The failed step: little room above and below (the steps sit close together) but more at the sides (its ✗ sits at
    // the row's very left), so the box goes round a stand-in 6px wider each side, added for this picture only. Its label
    // over the empty end of the row above.
    { marks: [{ target: failed.getByTestId('e2e-wider'), label: 'a failed step says how to fix it', shape: 'box', at: 'top-right' }], pad: 2 },
  ], [listed, setup]);
  await failed.evaluate((li) => { li.querySelector('[data-testid="e2e-wider"]')?.remove(); (li as HTMLElement).style.position = ''; });
  await page.context().close();
});
