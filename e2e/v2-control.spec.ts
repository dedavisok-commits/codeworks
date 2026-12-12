import { test, expect, type Page, type Browser } from '@playwright/test';
import { login, shot } from './helpers';

// The Control tab, read-only: its live routes are checked through the API, and the page shows all three columns with
// test data in every card but Plugins and OpenClaw's status. This test never presses Apply, takes no snapshot and
// restarts nothing (the owner: no changes unless he applies them himself).
const VP = { width: 5120, height: 1440 };
test.setTimeout(180_000);
// No trace, even on failure: it would keep the real bodies the API checks below fetch (cron, certificates, projects).
test.use({ trace: 'off' });

// Cards that list what is on the box or in the projects (cron files, Apache sites and certificates, services, Tailscale
// devices, connectors, skills, agents, settings, OpenClaw's config, pairings and log) get this test data in the page, so
// neither a picture nor a failure screenshot can show them; the real routes are only checked for an answer.
// Plugins and OpenClaw's status stay live: the previews need the real plugins, and neither lists sites or projects.
const TEST_DATA: Record<string, unknown> = {
  '/api/control/box/overview': {
    host: 'This server', os: 'Ubuntu (test data)', uptime: 86_400, load: [0.4, 0.3, 0.2], cpu: { cores: 8, model: 'Test CPU' },
    mem: { total: 16e9, used: 6e9, avail: 10e9 },
    disks: [{ mount: '/', fs: 'ext4', size: 100e9, used: 40e9, pct: 40 }, { mount: '/data', fs: 'ext4', size: 500e9, used: 100e9, pct: 20 }],
    snapshots: { available: true, items: [{ name: 'snap-test', size: 15e9, pct: 3, createdAt: Date.now() - 3_600_000, vg: 'test' }] },
    tailscale: { available: true, self: { name: 'This server', ip: '100.64.0.1' }, peers: [{ name: 'test-peer', ip: '100.64.0.2', os: 'linux', online: true, lastSeen: null }] },
    firewall: { available: true, active: true, summary: 'Status: active (test data)' },
    // apache2 as the real overview reports it (restartable, reloadable): its Reload preview below is the real one.
    services: [{ unit: 'apache2.service', description: 'The Apache HTTP Server', active: 'active', sub: 'running', since: null, restartable: true, reloadable: true }],
    certs: [{ name: 'test.example', file: '/etc/ssl/test-data.pem', notAfter: '2027-01-01T00:00:00Z', daysLeft: 79 }],
    cron: [{ source: '/etc/cron.d/test-data', schedule: '0 3 * * *', command: 'true' }],
  },
  '/api/control/claude/mcp': { servers: [{ name: 'test-connector', scope: 'user', type: 'stdio', command: 'true', args: [], envNames: [], headerNames: [] }] },
  '/api/control/claude/skills': { skills: [{ name: 'test-skill', source: 'user', description: 'Test data', editable: false }] },
  '/api/control/claude/agents': { agents: [{ name: 'test-agent', source: 'user', description: 'Test data', editable: false }] },
  '/api/control/claude/settings': { model: 'opus', effortLevel: 'high', permissions: { defaultMode: 'default', allow: ['Bash(git status)'], deny: [] }, hooks: [{ event: 'PreToolUse', count: 1 }], envNames: [], statusLine: null },
  '/api/control/openclaw/config': { available: true, config: { gateway: { mode: 'test' } }, secretPaths: [] },
  '/api/control/openclaw/pairings': { available: true, devices: [], nodes: [] },
  '/api/control/openclaw/logs': { available: true, lines: ['test log line'] },
};

async function newPage(browser: Browser): Promise<Page> {
  // No service worker: page.route doesn't see the requests a service worker handles.
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** From here on the page's GETs of the routes in TEST_DATA get the test data; everything else goes to CodeWorks. */
async function useTestData(page: Page) {
  await page.route('**/api/control/**', (r) => {
    const body = TEST_DATA[new URL(r.request().url()).pathname];
    return r.request().method() === 'GET' && body !== undefined ? r.fulfill({ json: body }) : r.continue();
  });
}

test('Control tab shows Claude Code, OpenClaw and this server (routes live, cards on test data)', async ({ browser }) => {
  const page = await newPage(browser);
  // The APIs answer (read-only routes only).
  const get = (u: string) => page.evaluate(async (url) => { const r = await fetch(url); return { status: r.status, body: await r.json().catch(() => null) }; }, u);
  const plugins = await get('/api/control/claude/plugins');
  expect(plugins.status).toBe(200);
  expect(plugins.body.plugins.length).toBeGreaterThan(0);
  const oc = await get('/api/control/openclaw/status');
  expect(oc.status).toBe(200);
  expect(oc.body.pinnedVersion).toMatch(/^\d+\.\d+\.\d+$/); // the shape only: the release held is the box's own
  const box = await get('/api/control/box/overview');
  expect(box.status).toBe(200);
  expect(box.body.disks.some((d: { mount: string }) => d.mount === '/')).toBe(true);
  // Secrets never reach the page: the OpenClaw config view is masked.
  const cfg = await get('/api/control/openclaw/config');
  if (cfg.body?.available) expect(JSON.stringify(cfg.body.config)).not.toMatch(/sk-ant-|sk-proj-|xoxb-|ghp_[A-Za-z0-9]{20}/);
  // Every route the page gets test data for answers for real too (only the status is compared).
  for (const u of Object.keys(TEST_DATA)) expect((await get(u)).status, u).toBe(200);

  await useTestData(page);
  await page.getByRole('button', { name: 'Control', exact: true }).click();
  await expect(page.getByText(/claude code/i).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/openclaw/i).first()).toBeVisible();
  await expect(page.getByText(/This server/i).first()).toBeVisible();
  await page.waitForTimeout(4000); // let every card load
  // No card is stuck on "Not available yet" for routes that exist.
  const notAvail = await page.getByText('Not available yet').count();
  expect(notAvail).toBe(0);
  // The Cron and Certificates cards show command lines, web addresses and file names: never in a committed picture
  // (2026-10-18). This crop is the Plugins card, so they should not be in it
  // at all; the mask covers the case where the layout puts one inside.
  await page.getByTestId('card-plugins').screenshot({
    path: shot('v2-control.png'),
    mask: [page.getByTestId('card-box-cron'), page.getByTestId('card-box-certs')],
  });
  await page.context().close();
});

test('Control tab choices (2026-10-10), previews only, nothing applied', async ({ browser }) => {
  const page = await newPage(browser);
  await useTestData(page);
  await page.getByRole('button', { name: 'Control', exact: true }).click();
  // Uninstall keeps a plugin's data unless "Also delete its saved data" is ticked: the exact command follows the box.
  const more = page.getByRole('button', { name: /^More for / }).first();
  await expect(more).toBeVisible({ timeout: 20_000 });
  await more.click();
  await page.getByRole('menuitem', { name: 'Uninstall…' }).click();
  const dlg = page.getByTestId('apply-dialog');
  await expect(dlg.getByTestId('apply-command')).toContainText('--keep-data', { timeout: 20_000 });
  await dlg.getByTestId('apply-option').click();
  await expect(dlg.getByTestId('apply-command')).not.toContainText('--keep-data', { timeout: 20_000 });
  await expect(dlg.getByTestId('apply-effect')).toContainText('deletes its saved data');
  await dlg.screenshot({ path: shot('v2-control-choices.png') });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();
  // Apache: a graceful Reload next to Restart (its preview checks the config; Cancel, nothing reloads). No picture of
  // this preview: its config check can name the box's sites.
  await page.getByRole('button', { name: 'Reload apache2.service' }).click();
  await expect(dlg.getByTestId('apply-command')).toHaveText('sudo -n /usr/bin/systemctl reload apache2.service', { timeout: 20_000 });
  await expect(dlg.getByTestId('apply-effect')).toContainText('Every site stays up');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  // The TLS pin is checked against the full recorded fingerprint.
  await expect(page.getByText("matches the phone's pin ✓ (every byte)")).toBeVisible();
  await page.context().close();
});
