import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, type Mark } from './helpers';

// Marked-up pictures of the may-be-stuck alert for its Help walkthrough (web/src/help/topics/stuck.md). CodeWorks' own stuck check never looks at a
// test session (and a haiku session that is only waiting for a message is not stuck), so the sign is made up for the picture:
// the browser's copy of the app state (the e2e hook window.__cwStore) is told that the test session is working and shows two
// signs, and nothing on the server changes. Only the test session is left in that state, so no real session's name, or any
// other alert, can be in a picture. Each picture is a crop of the alert itself, or of the box it opens (never the whole bar).
// Each badge is the number of the walkthrough step it shows.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = 'Login fix';
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

/** Keep only these sessions in the browser's copy of the state, with these fields changed, and the made-up alert states;
 * the server's later updates are filtered the same way, so the picture can't change under the camera. */
async function pin(page: Page, o: { ids: string[]; patch?: Record<string, Record<string, unknown>>; stuck?: unknown; hearing?: unknown }) {
  await page.evaluate((o) => {
    const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const store = w.__cwStore;
    if (!store) throw new Error('the e2e hook window.__cwStore is missing');
    w.__cwPin = o;
    if (!w.__cwOrig) w.__cwOrig = store.getState().onMessage;
    const apply = () => {
      const p = w.__cwPin;
      store.setState((s: any) => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
        sessions: s.sessions.filter((x: any) => p.ids.includes(x.id)).map((x: any) => ({ ...x, ...(p.patch?.[x.id] ?? {}) })), // eslint-disable-line @typescript-eslint/no-explicit-any
        ...('stuck' in p ? { stuck: p.stuck } : {}),
        ...('hearing' in p ? { hearing: p.hearing } : {}),
      }));
    };
    store.setState({ onMessage: (m: unknown) => { w.__cwOrig(m); apply(); } });
    apply();
  }, o);
}

/** Hold a flashing element at its bright moment, so a picture doesn't depend on when it was taken. */
async function lit(l: Locator, ms: number) {
  await l.evaluate((el, t) => { for (const a of el.getAnimations()) { a.pause(); a.currentTime = t; } }, ms);
}

/** Hide every alert pill in the bar except those whose text matches `keep`. */
async function hideOtherAlerts(page: Page, keep: RegExp) {
  await page.evaluate((src) => {
    const re = new RegExp(src);
    const tb = document.querySelector('header [role="toolbar"]');
    for (let el = tb?.nextElementSibling as HTMLElement | null; el && el.getAttribute('data-testid') !== 'usage-meters'; el = el.nextElementSibling as HTMLElement | null) {
      if (!re.test(el.textContent ?? '') && (el.getBoundingClientRect().width > 0 || el.textContent?.trim())) el.style.visibility = 'hidden';
    }
    const m = document.querySelector('[data-testid="usage-meters"]');
    m?.querySelectorAll<HTMLElement>('b').forEach((b) => { b.style.visibility = 'hidden'; });
    m?.querySelectorAll<HTMLElement>('[data-testid="meter-5h"], [data-testid="meter-week"]').forEach((d) => {
      const kids = Array.from(d.children) as HTMLElement[];
      if (kids[2]) kids[2].style.visibility = 'hidden';
      const fill = kids[1]?.firstElementChild as HTMLElement | undefined;
      if (fill) fill.style.width = '0';
    });
  }, keep.source);
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: `${NAME} ${RUN}` });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('the alert, and the box it opens', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: /^Sessions/ }).click();
  const now = Date.now();
  const stuck = {
    at: now,
    sessions: {
      [sessionId]: [
        { kind: 'quiet', text: 'Nothing from Claude for 17 min, and no command running', since: now - 17 * 60_000, key: 'quiet:1' },
        { kind: 'over', text: 'Step 2 has had 14 min of work, 3 times its estimate of 4 min: Add the nightly cleanup script', since: now - 6 * 60_000, key: 'over:1' },
      ],
    },
  };
  // The name is what the picture should say; the run's tag only keeps this session apart from a parallel run's.
  await pin(page, { ids: [sessionId], patch: { [sessionId]: { status: 'working', name: NAME, test: false } }, stuck });
  const alert = page.getByTestId('stuck-alert');
  await expect(alert).toBeVisible({ timeout: 20_000 });
  await expect(alert).toHaveText(`${NAME}: may be stuck`);
  await hideOtherAlerts(page, /may be stuck/);
  await lit(alert, 350);
  await page.mouse.move(0, 0);
  const header = page.locator('header').first();

  // Walkthrough 1: the alert, "Login fix: may be stuck".
  {
    const m = await markUp(page, [{ target: alert, n: 1, shape: 'box', at: 'top-left' }], { within: header, pad: 5 });
    try {
      const a = (await alert.boundingBox())!;
      const e = m.extent;
      const x = Math.min(a.x, e.x) - 10, y = Math.min(a.y, e.y) - 10;
      await page.screenshot({ path: shot('v2-stuck-step-alert.png'), clip: { x: Math.max(0, x), y: Math.max(0, y), width: Math.max(a.x + a.width, e.x + e.width) + 3 - Math.max(0, x), height: Math.max(a.y + a.height, e.y + e.height) + 10 - Math.max(0, y) } });
    } finally { await m.clear(); }
  }

  // Walkthrough 2 to 5: the box. Click it open; Open and Stop Claude are not clicked (Not stuck would change the made-up state only).
  await alert.click();
  const box = page.getByTestId('stuck-details');
  await expect(box).toBeVisible({ timeout: 10_000 });
  const row = box.getByTestId('stuck-row');
  await expect(row).toHaveCount(1);
  // Room under the buttons for their badges (the footnote moves down; nothing is hidden).
  await box.getByText('CodeWorks only shows what it saw: it never stops or changes a session by itself.').evaluate((el) => { (el as HTMLElement).style.marginTop = '28px'; });
  await page.waitForTimeout(500);
  await page.mouse.move(0, 0);
  const marks: Mark[] = [
    { target: row.locator('ul'), n: 2, shape: 'box', at: 'bottom-right' }, // outside the list's lower-right corner, in the empty space right of the buttons: inside it the badge covered the end of the text,
    { target: row.getByRole('button', { name: 'Open', exact: true }), n: 3, shape: 'box', at: 'bottom-left' },
    { target: row.getByRole('button', { name: 'Stop Claude', exact: true }), n: 4, shape: 'box', at: 'bottom-left' },
    { target: row.getByRole('button', { name: 'Not stuck', exact: true }), n: 5, shape: 'box', at: 'bottom-right' },
  ];
  const m = await markUp(page, marks, { within: box, pad: 4 });
  try {
    const b = (await box.boundingBox())!;
    await page.screenshot({ path: shot('v2-stuck-step-box.png'), clip: b });
  } finally { await m.clear(); }
  await page.context().close();
});
