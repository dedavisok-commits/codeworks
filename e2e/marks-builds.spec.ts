import { test, expect, type Browser, type Locator, type Page, type Route } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures of the Android builds window for its Help walkthrough (web/src/help/topics/builds.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. The window shows TEST DATA only: the drop folder's routes
// (/api/android/apps…) are answered in the page with two made-up apps of the test project, so no real app (another
// project's) is ever in a picture, and nothing is built, installed or read from a phone. Clicking an error line puts a
// fix request in the test session's message box (never sent). Every picture is a crop of the Android builds window
// only; each badge is the number of the walkthrough step it shows.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `builds marks ${RUN}`;
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

const NOTES = 'com.example.notes';
const TIMER = 'com.example.timer';
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const apk = (variant: string, bytes: number, v: string) => ({ file: `app-${variant}-${v}.apk`, kind: 'apk', variant, bytes });
const summary = (pkg: string, code: number, name: string, min: number, ok: boolean, e = 0, w = 0) => ({
  build: `${code}-${ago(min).slice(0, 16).replace(/[-:T]/g, '')}`, package: pkg, versionCode: code, versionName: name,
  project: `${TEST_PROJECT}/${pkg.split('.').pop()}`, commit: 'a1b2c3d4e5f6a7b8', builtAt: ago(min), ok, tasks: ['assembleDebug'],
  durationMs: 48_000 + code * 1000, artifacts: ok ? [apk('debug', 6_400_000 + code * 10_000, name)] : [], warningCount: w, errorCount: e, hasLog: true,
});
const notesBuilds = [summary(NOTES, 4, '1.0.4', 12, true, 0, 2), summary(NOTES, 3, '1.0.3', 190, true, 0, 1), summary(NOTES, 2, '1.0.2', 1500, false, 1, 0)];
const timerBuilds = [summary(TIMER, 7, '0.7.0', 5, false, 2, 1), summary(TIMER, 6, '0.6.0', 300, true)];
const TIMER_ERRORS = [
  `e: file://${TEST_PROJECT}/timer/app/src/main/java/com/example/timer/MainActivity.kt:42:13 Unresolved reference: startTimer`,
  `e: file://${TEST_PROJECT}/timer/app/src/main/java/com/example/timer/Alarm.kt:17:5 Type mismatch: inferred type is String but Int was expected`,
];
const details: Record<string, unknown> = {
  [NOTES]: {
    package: NOTES, builds: notesBuilds,
    latest: {
      ...notesBuilds[0], warnings: ['w: MainActivity.kt:30:9 Variable \'old\' is never used', 'w: Notes.kt:12:1 This declaration is deprecated'], errors: [],
      badging: [{ file: notesBuilds[0].artifacts[0].file, badging: { package: NOTES, versionCode: 4, versionName: '1.0.4', minSdk: 26, targetSdk: 34, compileSdk: 35, abis: [], permissions: ['android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS'], debuggable: true } }],
    },
    play: { track: 'internal', versionCode: 3, status: 'completed', releaseName: '1.0.3', updatedAt: ago(170) },
  },
  [TIMER]: {
    package: TIMER, builds: timerBuilds,
    latest: { ...timerBuilds[0], warnings: ['w: Alarm.kt:9:5 Parameter \'ctx\' is never used'], errors: TIMER_ERRORS, badging: [] },
    play: null,
  },
};
const list = { apps: [
  { package: NOTES, latest: notesBuilds[0], play: (details[NOTES] as { play: unknown }).play, builds: notesBuilds.length },
  { package: TIMER, latest: timerBuilds[0], play: null, builds: timerBuilds.length },
] };
const LOG = ['> Task :app:preBuild UP-TO-DATE', '> Task :app:compileDebugKotlin', ...TIMER_ERRORS, '', 'FAILURE: Build failed with an exception.', '',
  '* What went wrong:', "Execution failed for task ':app:compileDebugKotlin'.", '> Compilation error. See log for more details', '', 'BUILD FAILED in 48s'].join('\n');

/** The drop folder's routes answer with the test data above; nothing about the drop folder reaches CodeWorks. */
async function useTestData(page: Page) {
  await page.route('**/api/android/apps**', (r: Route) => {
    const p = new URL(r.request().url()).pathname.split('/').slice(4).map(decodeURIComponent); // after /api/android/apps
    if (r.request().method() !== 'GET') return r.fulfill({ status: 403, json: { error: 'test data only' } });
    if (!p.length || !p[0]) return r.fulfill({ json: list });
    if (p.length === 1) return details[p[0]] ? r.fulfill({ json: details[p[0]] }) : r.fulfill({ status: 404, json: { error: 'no such app' } });
    if (p[1] === 'builds' && p[3] === 'log') return r.fulfill({ status: 200, contentType: 'text/plain', body: LOG });
    return r.fulfill({ status: 404, json: { error: 'test data only' } });
  });
}

let tmuxName = '';

async function newPage(browser: Browser): Promise<Page> {
  // No service worker: page.route doesn't see the requests a service worker handles.
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); localStorage.removeItem('cw-android-builds-app'); });
  await useTestData(page);
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('Android builds window, marked for its walkthrough (test data)', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Android builds', exact: true }).click();
  const frame = page.locator('[data-win-id][data-view="builds"]');
  const win = page.getByTestId('android-builds');
  await expect(win.getByTestId('latest-build')).toBeVisible({ timeout: 20_000 });

  // It opens on the app built most recently (the timer, whose build failed): pick the notes app first.
  const appList = win.getByRole('combobox', { name: 'App' });
  await expect(appList).toContainText(TIMER);
  const lookAgain = win.getByRole('button', { name: 'Look again' });
  await appList.click();
  // Walkthrough 1 and 2: Look again, and the app list open with the two apps.
  const options = page.getByRole('listbox');
  await expect(options.getByRole('option')).toHaveCount(2);
  await marked(page, frame, 'v2-builds-step-apps.png', [
    { target: options, n: 2, label: 'pick the app', shape: 'box', at: 'bottom-right' },
    { target: lookAgain, n: 1, label: 'Look again: read the drop folder now' , at: 'bottom-right' },
  ], [appList, lookAgain, win.getByText('Android builds', { exact: true }).first()]);
  await options.getByRole('option', { name: new RegExp(`^${NOTES.replace(/\./g, '\\.')}`) }).click();
  const latest = win.getByTestId('latest-build');
  await expect(latest).toContainText('1.0.4 (4)');
  await expect(win.getByTestId('play-target')).toBeVisible();

  // Walkthrough 3 and 4: the latest build card (✓ Built, the version, when, the files) and the red Targets warning.
  const state = win.getByTestId('build-state');
  await marked(page, frame, 'v2-builds-step-latest.png', [
    { target: state.locator('xpath=..'), n: 3, label: '✓ Built or ✗ Failed, and the version', shape: 'box', at: 'top-right' },
    { target: win.getByTestId('build-files'), n: 3, label: 'the files it made', shape: 'box', at: 'top-right' },
    { target: win.getByTestId('play-target').locator('xpath=..'), n: 4, label: 'below Play\'s minimum', shape: 'box', at: 'top-right' },
  ], [latest]);

  // Walkthrough 8 and 7: the Play Store box and the Build history with its Log buttons.
  const history = win.getByTestId('build-history');
  await marked(page, frame, 'v2-builds-step-history.png', [
    { target: win.getByTestId('play-status'), n: 8, label: 'where the Play release stands', shape: 'box', at: 'top-right', inside: true },
    { target: history, n: 7, label: 'every build, newest first', shape: 'box', at: 'top-right', inside: true },
    { target: history.getByRole('button', { name: 'Log', exact: true }).first(), n: 7, at: 'bottom-right' }, // off the row above's "log below"
  ]);

  // The timer app: its latest build failed. Walkthrough 5: an error line to click; then the note saying where it went.
  await appList.click();
  await page.getByRole('listbox').getByRole('option', { name: new RegExp(`^${TIMER.replace(/\./g, '\\.')}`) }).click();
  await expect(state).toContainText('✗ Failed');
  const problems = win.getByTestId('build-problems');
  const err = problems.getByTestId('build-error').first();
  await expect(err).toBeVisible();
  await marked(page, frame, 'v2-builds-step-errors.png', [
    { target: state, n: 5, label: 'the build failed', at: 'top-left' },
    { target: err, n: 5, label: 'click an error line to send it to Claude', shape: 'box', at: 'bottom-right' },
  ], [problems]);
  await err.click();
  const note = problems.getByText('Added to the message box. Type a note and press Send.');
  await expect(note).toBeVisible();
  await expect(page.locator('[data-view="conversation"]').first().locator('textarea')).toHaveValue(/Fix this Android build error/);

  // Walkthrough 6: the Gradle log line, opened on the end of the build's output.
  const toggle = win.getByTestId('gradle-log-toggle');
  await toggle.click();
  const logText = win.getByTestId('gradle-log-text');
  await expect(logText).toContainText('BUILD FAILED');
  await logText.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await marked(page, frame, 'v2-builds-step-log.png', [
    { target: toggle, n: 6, label: 'click to open or close the log', shape: 'box' },
    { target: logText, label: 'the end of the build\'s output', shape: 'box', at: 'top-right', inside: true },
  ]);
  await page.context().close();
});
