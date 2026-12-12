import { test, expect, type Locator, type Page } from '@playwright/test';
import { markUp, clipAroundMarks, shot } from './helpers';
import { newPage as newPageVP, startTestSession, endSession, openWorksheet, resetLayout, marked, hideAlerts, blankMeters, over, overOff } from './marks-kit-a';

// Marked-up pictures of the menu bar for its Help walkthrough (web/src/help/topics/top-bar.md). Pictures are
// crops of the bar only: its left part (logo, connection dot, menu tabs and the first ribbon commands, in a 2560 px wide window)
// and its right part (the alerts, the two limit meters and the buttons at the far right, in a 5120 px wide window, wide enough
// for the whole bar to stay on one row, so the meters sit at the right as the text says). The alert pills name real sessions,
// so they are hidden first, and the meters' numbers are the owner's live account data, so they are blanked (blankMeters). For the
// pictures of steps 3 and 5 the alerts are made up in the browser only (the e2e hook window.__cwStore: two test sessions are
// told they need you and may be stuck, and the hearing state says a hook is missing), with every other session taken out of the
// browser's copy of the state; nothing on the server changes. Each badge is the number of the walkthrough step it shows.
const RUN = Date.now().toString(36);
const NAME = `marks topbar ${RUN}`;
const WIDE = { width: 5120, height: 1440 };
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1200 });
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });
let tmuxName = '';
const others: string[] = [];
const ids: string[] = [];

/** Keep only these sessions in the browser's copy of the state, with these fields changed, plus made-up alert states
 * (later updates from the server are filtered the same way, so the picture can't change under the camera). */
async function pin(page: Page, o: { ids: string[]; patch: Record<string, Record<string, unknown>>; stuck: unknown; hearing: unknown }) {
  await page.evaluate((o) => {
    const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const store = w.__cwStore;
    if (!store) throw new Error('the e2e hook window.__cwStore is missing');
    w.__cwPin = o;
    if (!w.__cwOrig) w.__cwOrig = store.getState().onMessage;
    const apply = () => {
      const p = w.__cwPin;
      store.setState((s: any) => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
        sessions: s.sessions.filter((x: any) => p.ids.includes(x.id)).map((x: any) => ({ ...x, ...(p.patch[x.id] ?? {}) })), // eslint-disable-line @typescript-eslint/no-explicit-any
        stuck: p.stuck, hearing: p.hearing,
      }));
    };
    store.setState({ onMessage: (m: unknown) => { w.__cwOrig(m); apply(); } });
    apply();
  }, o);
}
async function lit(l: Locator, ms: number) { await l.evaluate((el, t) => { for (const a of el.getAnimations()) { a.pause(); a.currentTime = t; } }, ms); }

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); for (const t of [tmuxName, ...others]) await endSession(page, t); } finally { await page.context().close(); }
});

test('the left of the bar, and the limits and buttons', async ({ browser }) => {
  const page = await newPage(browser);
  tmuxName = (await startTestSession(page, NAME)).tmux;
  await openWorksheet(page, NAME);
  await hideAlerts(page);
  await page.mouse.move(0, 0);
  const header = page.locator('header').first();
  const nav = header.locator('nav');
  const dot = header.locator(':scope > span').nth(2);
  const ribbon = header.locator('[role="toolbar"]');
  const group = ribbon.locator(':scope > [role="group"]').first();
  await expect(nav.getByRole('button', { name: /^Sessions/ })).toBeVisible();
  // The dot is tiny and sits between the version tag and the menu: a ring around a roomier invisible box keeps its badge off it.
  const dotBox = await over(page, [dot], 'cw-e2e-dot', { grow: 8 });
  await marked(page, header, 'v2-top-bar-step-menu.png', [
    { target: dotBox, n: 1, shape: 'box', at: 'bottom-right' },
    { target: nav, n: 2, shape: 'box', at: 'top-right' },
    { target: group, n: 2, shape: 'box', at: 'top-right' },
  ], [header.locator('svg').first(), dot, nav, group], 4, 10, (c) => ({ ...c, height: Math.min(c.height, 62) }));
  await overOff(page);

  await page.context().close();
});

test('the alerts, and the limits and buttons at the right', async ({ browser }) => {
  const page = await newPageVP(browser, WIDE);
  const a = await startTestSession(page, `Login fix ${RUN}`); others.push(a.tmux);
  const b = await startTestSession(page, `Build check ${RUN}`); others.push(b.tmux);
  ids.push(a.sessionId, b.sessionId);
  await page.getByRole('button', { name: /^Sessions/ }).click();
  const now = Date.now();
  await pin(page, {
    ids,
    patch: {
      [a.sessionId]: { name: 'Login fix', status: 'needs_input', since: now - 130 * 60_000, needs: { kind: 'question', message: 'Which layout?', at: now - 130 * 60_000 } },
      [b.sessionId]: { name: 'Build check', status: 'working' },
    },
    stuck: { at: now, sessions: { [b.sessionId]: [{ kind: 'quiet', text: 'Nothing from Claude for 17 min, and no command running', since: now - 17 * 60_000, key: 'quiet:1' }] } },
    hearing: {
      at: now, ok: false, problems: [{ code: 'hooks-missing', text: '1 hook missing' }], since: now - 4 * 60_000,
      hooks: { found: 5, missing: ['Stop'] }, settingsKey: 'match', fileKey: 'match', keyFile: null, otherPorts: [], port: 7600,
      refused: { hooks: 0, bridge: 0, recent: 0, recentSince: null, lastAt: null, sessions: [] },
    },
  });
  const header = page.locator('header').first();
  const needs = page.getByTestId('needs-you');
  const hear = page.getByTestId('hearing-alert');
  const stuck = page.getByTestId('stuck-alert');
  await expect(needs).toBeVisible({ timeout: 20_000 });
  await expect(needs).toContainText('Login fix needs you');
  await expect(hear).toBeVisible();
  await expect(stuck).toBeVisible();
  // Every other alert pill (they would name real things) is hidden; the meters' numbers are blanked.
  await page.evaluate(() => {
    const keep = /needs you|can't hear Claude|may be stuck/;
    const tb = document.querySelector('header [role="toolbar"]');
    for (let el = tb?.nextElementSibling as HTMLElement | null; el && el.getAttribute('data-testid') !== 'usage-meters'; el = el.nextElementSibling as HTMLElement | null) {
      if (!keep.test(el.textContent ?? '') && (el.getBoundingClientRect().width > 0 || el.textContent?.trim())) el.style.visibility = 'hidden';
    }
  });
  await blankMeters(page);
  await lit(needs, 450); await lit(hear, 300); await lit(stuck, 300);
  // The alert's own width limit (520 px) cuts a long text off at both ends; the picture shows it whole, as the text says it.
  await hear.evaluate((el) => { el.style.maxWidth = 'none'; });
  await page.mouse.move(0, 0);

  // Walkthrough 3 and 5: the amber needs you button, and the red pills.
  {
    const amber = await over(page, [needs], 'cw-e2e-amber', { grow: 6 });
    const reds = await over(page, [hear, stuck], 'cw-e2e-reds', { grow: 6 });
    const m = await markUp(page, [
      { target: amber, n: 3, shape: 'box', at: 'top-left' },
      { target: reds, n: 5, shape: 'box', at: 'top-left' },
    ], { within: header, pad: 3 });
    try { await page.screenshot({ path: shot('v2-top-bar-step-alerts.png'), clip: await clipAroundMarks(m, header, [needs, hear, stuck], 8) }); } finally { await m.clear(); await overOff(page); }
  }

  // Walkthrough 4 and 6: the meters (numbers blanked) and the buttons at the far right, with the alerts hidden.
  await page.evaluate(() => {
    const tb = document.querySelector('header [role="toolbar"]');
    for (let el = tb?.nextElementSibling as HTMLElement | null; el && el.getAttribute('data-testid') !== 'usage-meters'; el = el.nextElementSibling as HTMLElement | null) {
      if (el.getBoundingClientRect().width > 0 || el.textContent?.trim()) el.style.visibility = 'hidden';
    }
  });
  const meters = page.getByTestId('usage-meters');
  const buttons = header.locator('[data-testid="usage-meters"] ~ button');
  await expect(meters).toBeVisible();
  const count = await buttons.count();
  expect(count).toBeGreaterThanOrEqual(4);
  const marks = Array.from({ length: count }, (_, i) => ({ target: buttons.nth(i), n: i === 0 ? 6 : undefined, shape: 'box' as const, at: 'bottom-left' as const }));
  const around = await over(page, [meters], 'cw-e2e-meters', { grow: 8, growLeft: 36 }); // room to its left for the badge, which would cover the '5' of '5-hour limit'
  const m = await markUp(page, [{ target: around, n: 4, shape: 'box', at: 'top-left' }, ...marks], { within: header, pad: 3 });
  try { await page.screenshot({ path: shot('v2-top-bar-step-limits.png'), clip: await clipAroundMarks(m, header, [meters, buttons.first(), buttons.last()], 10) }); } finally { await m.clear(); await overOff(page); }
  await page.context().close();
});
