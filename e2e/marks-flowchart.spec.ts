import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { resetLayout, openWorksheet, addWindow, sizeFloat, marked, regionOf, clearRegions, endSession, apiPost, TEST_PROJECT, login } from './marks-kit-b';

// Marked-up pictures of the Flowchart window for its Help walkthrough (web/src/help/topics/flowchart.md).
// NEVER against the live CodeWorks: only against a test copy (own data folder, port and tmux socket), named to this spec
// with CW_COPY=flowchart and run with CW_URL=http://localhost:<the copy's port>. The copy's session is a stand-in (its
// `claude` on PATH is a script that never starts Claude), so nothing reports to the live CodeWorks. The diagrams are made
// up here through the copy's own POST /api/diagrams/create and land in the test project's docs/diagrams, which the spec
// removes again (only the ones it made). Every picture is a crop of the Flowchart window (or of a dialog it opened); each
// badge is the number of the walkthrough step it shows.
//
//   CW_COPY=flowchart CW_URL=http://localhost:7831 CODEWORKS_DATA_DIR=~/cw-flowchart-copy/data \
//   CODEWORKS_TMUX_SOCKET=cwflowchartcopy npx playwright test -c e2e/playwright.config.ts marks-flowchart
test.skip(process.env.CW_COPY !== 'flowchart' || !/^http:\/\/localhost:\d+/.test(process.env.CW_URL ?? ''),
  'Flowchart pictures are taken only against a test copy (CW_COPY=flowchart, CW_URL=http://localhost:<port>).');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

const NAME = 'Flowchart helper';
const VP = { width: 2560, height: 1300 };
const SIGN_IN = 'Sign in';
const SHOP = 'Shop tables';
const SEQ = 'Sign in sequence';
const MADE = [SIGN_IN, SHOP, SEQ];
const DIR = path.join(TEST_PROJECT, 'docs', 'diagrams');
let madeDir = false;

/** Take the spec's own diagrams (and their layouts) out of the test project again, and the folder when nothing else is in it. */
const sweep = () => {
  for (const n of MADE) for (const ext of ['.mmd', '.layout.json']) fs.rmSync(path.join(DIR, n + ext), { force: true });
  try { if (fs.readdirSync(DIR).length === 0 && madeDir) fs.rmdirSync(DIR); } catch { /* none */ }
};
test.beforeAll(() => { madeDir = !fs.existsSync(DIR); sweep(); });
let tmux = '';

const SIGN_IN_TEXT = [
  'flowchart TD',
  '    start([Start])',
  '    enter[Enter email and password]',
  '    check{Are they correct?}',
  '    home[Show the home page]',
  '    error[Show an error message]',
  '    done([Finish])',
  '    start --> enter',
  '    enter --> check',
  '    check -->|Yes| home',
  '    check -->|No| error',
  '    error --> enter',
  '    home --> done',
  '',
].join('\n');
// What Claude might write over it: a box added, a box reworded, a box gone.
const SIGN_IN_CHANGED = [
  'flowchart TD',
  '    start([Start])',
  '    enter[Enter email and password]',
  '    check{Are they correct?}',
  '    home[Show the home page]',
  '    error[Show a helpful error]',
  '    reset[Send a reset link]',
  '    start --> enter',
  '    enter --> check',
  '    check -->|Yes| home',
  '    check -->|No| error',
  '    error --> enter',
  '    check -->|Forgot it| reset',
  '',
].join('\n');
const SHOP_TEXT = [
  'erDiagram',
  '    CUSTOMER ||--o{ ORDER : places',
  '    ORDER ||--|{ LINE_ITEM : contains',
  '    PRODUCT ||--o{ LINE_ITEM : "is in"',
  '    CUSTOMER {',
  '        int id PK',
  '        string name',
  '        string email',
  '    }',
  '    ORDER {',
  '        int id PK',
  '        int customer_id FK',
  '        date placed_on',
  '    }',
  '    PRODUCT {',
  '        int id PK',
  '        string title',
  '        decimal price',
  '    }',
  '    LINE_ITEM {',
  '        int order_id FK',
  '        int product_id FK',
  '        int quantity',
  '    }',
  '',
].join('\n');
const SEQ_TEXT = [
  'sequenceDiagram',
  '    actor User',
  '    participant Site as Website',
  '    participant DB as Database',
  '    User->>Site: Enter email and password',
  '    Site->>DB: Look up the account',
  '    DB-->>Site: Account found',
  '    Site-->>User: Show the home page',
  '',
].join('\n');

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test.afterAll(async ({ browser }) => {
  sweep();
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('the Flowchart pictures', async ({ browser }) => {
  const page = await newPage(browser);
  // A fresh copy answers two routes slowly the first time (the history index and the last-used list, up to a minute).
  // Over plain HTTP the browser has only six connections to the copy, and those slow ones would hold them while the
  // window's own requests wait: let them finish first.
  await page.evaluate(() => Promise.all(['/api/history?limit=150', '/api/sessions/last-used?all=1'].map((u) => fetch(u).then((x) => x.text()))));
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmux = String(r.json.tmux);

  // Made-up diagrams, oldest first so the list reads newest first: a sequence diagram, a database layout, a sign-in flowchart.
  const create = async (name: string, text: string) => {
    const c = await apiPost(page, '/api/diagrams/create', { project: TEST_PROJECT, name, text });
    expect(c.status, JSON.stringify(c.json)).toBe(200);
  };
  await create(SEQ, SEQ_TEXT);
  await page.waitForTimeout(1100);
  await create(SHOP, SHOP_TEXT);
  await page.waitForTimeout(1100);
  await create(SIGN_IN, SIGN_IN_TEXT);

  await openWorksheet(page, NAME);
  const win = await addWindow(page, 'Flowchart', 'flowchart');
  await sizeFloat(page, win, 1240, 700, { left: 40, top: 40 });
  const head = win.locator(':scope > div').first(); // the window's coloured header: it says which window the picture is
  const rows = win.getByTestId('diagram-row');
  const row = (t: string) => rows.filter({ hasText: t });
  const away = () => page.mouse.move(2500, 1260);
  await expect(rows).toHaveCount(3, { timeout: 30_000 });
  await away();

  // Walkthrough 1: the list. 2: New diagram.
  await page.waitForTimeout(600);
  await marked(page, win, 'v2-flowchart-step-list.png', [
    { target: win.getByTestId('diagram-rows'), n: 1, shape: 'box', at: 'top-right', inside: true },
    { target: win.getByRole('button', { name: 'New diagram' }), n: 2, shape: 'box', at: 'bottom-left' },
  ], [head, win.getByTestId('diagram-rows')], 4, 4);

  // Walkthrough 2: the New diagram box, the Flowchart starter picked, a name typed.
  await win.getByRole('button', { name: 'New diagram' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId('template-card')).toHaveCount(6, { timeout: 20_000 });
  const starter = dlg.getByTestId('template-card').filter({ hasText: 'Steps and decisions, like a recipe' });
  await starter.click();
  const nameBox = dlg.getByRole('textbox', { name: 'Name' });
  await nameBox.fill('Checkout steps');
  await expect(starter).toHaveAttribute('aria-checked', 'true');
  await dlg.getByText('Pick a starter, then change it however you like.').click(); // takes the cursor out of the name box
  await away();
  await page.waitForTimeout(500);
  await marked(page, dlg, 'v2-flowchart-step-new.png', [
    { target: nameBox, n: 1, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('radiogroup', { name: 'Starter' }), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: dlg.getByRole('button', { name: 'Create' }), n: 3, shape: 'box', at: 'top-right' },
  ], [dlg], 3, 4);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);

  // Walkthrough 3: the canvas with an arrow being drawn from one box's dot to another box.
  await row(SIGN_IN).getByRole('button', { name: `Open ${SIGN_IN}`, exact: true }).click();
  const canvas = win.getByTestId('fc-canvas');
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  const node = (label: string) => win.locator('[data-node-id]').filter({ hasText: label }).first();
  await expect(node('Enter email and password')).toBeVisible({ timeout: 20_000 });
  await expect(win.frameLocator('[data-testid="picture-frame"]').locator('svg').first()).toBeVisible({ timeout: 30_000 });
  await win.getByRole('button', { name: 'Fit view' }).click();
  await page.waitForTimeout(700);
  const tools = win.getByRole('toolbar', { name: 'Diagram tools' });
  {
    const from = node('Show the home page');
    const to = node('Show an error message');
    const dot = from.locator('.fc-dot').nth(1); // the right-hand dot
    await from.hover();
    const d = (await dot.boundingBox())!;
    const t = (await to.boundingBox())!;
    await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2);
    await page.mouse.down();
    await page.mouse.move(d.x + d.width / 2 + 40, d.y + d.height / 2 + 10, { steps: 6 });
    await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 14 });
    await page.waitForTimeout(400);
    await marked(page, win, 'v2-flowchart-step-canvas.png', [
      { target: tools, n: 3, shape: 'box', at: 'bottom-left' },
      { target: from, n: 3, label: 'drag from the dot', shape: 'box', at: 'top-left' },
    ], [win, head], 4, 4);
    await page.mouse.move(t.x + t.width + 120, t.y - 120, { steps: 6 }); // let go on empty space: no arrow is made
    await page.mouse.up();
    await page.waitForTimeout(300);
  }

  // Walkthrough 4: a box selected, the Inspector showing its details.
  await node('Enter email and password').click({ position: { x: 20, y: 10 } });
  const insp = win.getByTestId('fc-inspector');
  await expect(insp).toContainText('Label');
  await away();
  await page.waitForTimeout(500);
  await marked(page, win, 'v2-flowchart-step-inspector.png', [
    { target: insp, n: 4, shape: 'box', at: 'bottom-right', inside: true },
    { target: node('Enter email and password'), label: 'the selected box', shape: 'box', at: 'top-left' },
  ], [win, head], 4, 4);

  // Walkthrough 5: the Text tab, the diagram as Mermaid text, the Picture tab beside it.
  await canvas.locator('.react-flow__pane').click({ position: { x: 470, y: 250 } }); 
  await win.getByRole('tab', { name: 'Text' }).click();
  await expect(win.getByTestId('flowchart-text')).toBeVisible();
  await away();
  await page.waitForTimeout(500);
  await marked(page, win, 'v2-flowchart-step-text.png', [
    { target: win.getByRole('tablist'), n: 5, shape: 'box', at: 'top-right', inside: true },
    { target: win.getByTestId('flowchart-text'), n: 5, label: 'the Mermaid text', shape: 'box', at: 'top-right', inside: true },
  ], [win, head], 4, 4);
  await win.getByRole('tab', { name: 'Picture' }).click();

  // Ask Claude to draw it: the box opened from the list, a request typed, then cancelled (nothing is sent).
  await win.getByRole('button', { name: /All diagrams/ }).click();
  await expect(rows).toHaveCount(3);
  const draw = win.getByRole('button', { name: 'Draw this from the code' });
  await expect(draw).toBeEnabled({ timeout: 20_000 });
  await draw.click();
  const dd = page.getByRole('dialog', { name: 'Draw this from the code' });
  await expect(dd).toBeVisible();
  const what = dd.getByRole('textbox').first();
  await what.fill('how a user signs in');
  await dd.getByRole('radio', { name: /Flowchart/ }).first().click();
  await dd.getByText('Claude reads your project').click(); // takes the cursor out of the text box
  await away();
  await page.waitForTimeout(500);
  await marked(page, dd, 'v2-flowchart-step-draw.png', [
    { target: what, n: 1, shape: 'box', at: 'top-right' },
    { target: dd.getByRole('radiogroup', { name: 'Kind of diagram' }), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: dd.getByRole('textbox', { name: 'Diagram name' }), n: 3, shape: 'box', at: 'top-right' },
    { target: dd.getByRole('button', { name: 'Send to Claude' }), n: 4, shape: 'box', at: 'top-left' },
  ], [dd], 3, 4);
  await dd.getByRole('button', { name: 'Cancel' }).click();
  await expect(dd).toHaveCount(0);

  // "When Claude changes a diagram": the file changes on disk under the open window (as Claude would write it).
  await row(SIGN_IN).getByRole('button', { name: `Open ${SIGN_IN}`, exact: true }).click();
  await expect(node('Enter email and password')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('flowchart-status')).toHaveText('Saved', { timeout: 20_000 });
  // Boxes the user has placed (here by Auto-arrange) are kept in the layout file, so a removed box can stay as a ghost where it was.
  await win.getByRole('button', { name: 'Auto-arrange' }).click();
  await expect(win.getByTestId('flowchart-status')).toHaveText('Saved', { timeout: 20_000 });
  await away(); // its tip would cover the next button
  await page.waitForTimeout(500);
  await win.getByRole('button', { name: 'Fit view' }).click();
  await away();
  await page.waitForTimeout(500);
  fs.writeFileSync(path.join(DIR, `${SIGN_IN}.mmd`), SIGN_IN_CHANGED);
  const banner = win.getByTestId('flowchart-changed');
  await expect(banner).toBeVisible({ timeout: 60_000 });
  await expect(node('Send a reset link')).toHaveAttribute('data-mark', 'added', { timeout: 20_000 });
  await page.waitForTimeout(800);
  await win.getByRole('button', { name: 'Fit view' }).click();
  await away();
  await page.waitForTimeout(900);
  await marked(page, win, 'v2-flowchart-step-changed.png', [
    { target: banner, label: 'what changed', shape: 'box', at: 'bottom-left' },
    { target: win.getByTestId('flowchart-seen'), label: 'Seen', shape: 'box', at: 'bottom-right' },
    { target: node('Send a reset link'), label: 'added (green)', shape: 'box', at: 'top-left' },
    { target: node('Show a helpful error'), label: 'changed (amber)', shape: 'box', at: 'top-left' },
    { target: win.locator('[data-ghost="true"]').first(), label: 'removed (red, dashed)', shape: 'box', at: 'bottom-right' },
  ], [win, head], 4, 4);
  await win.getByTestId('flowchart-seen').click();
  await expect(banner).toHaveCount(0);

  // A sequence diagram: no canvas, a note on top, the picture and the Text.
  await win.getByRole('button', { name: /All diagrams/ }).click();
  await row(SEQ).getByRole('button', { name: `Open ${SEQ}`, exact: true }).click();
  await expect(win.getByTestId('flowchart-readonly')).toBeVisible({ timeout: 20_000 });
  await expect(win.frameLocator('[data-testid="picture-frame"]').locator('svg').first()).toBeVisible({ timeout: 30_000 });
  await away();
  await page.waitForTimeout(700);
  await marked(page, win, 'v2-flowchart-step-readonly.png', [
    { target: win.getByTestId('flowchart-readonly'), label: 'a note on top', shape: 'box', at: 'top-right', inside: true },
    { target: win.getByTestId('mermaid-picture'), label: 'the Picture', shape: 'box', at: 'top-right', inside: true },
    { target: win.getByTestId('flowchart-text'), label: 'the Text', shape: 'box', at: 'top-right', inside: true },
  ], [win, head], 4, 4);
  await clearRegions(page);

  await page.context().close();
});
