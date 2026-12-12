import { test, expect, type Browser, type Locator, type Page, type Route } from '@playwright/test';
import { login, shot, markUp, clipAroundMarks, type Mark, CLEAN_COPY } from './helpers';

// Marked-up pictures of the Control page for its Help walkthrough (web/src/help/topics/control.md). Against the live service, read-only, as
// e2e/v2-control.spec.ts: every card that lists what is on the box or in the projects gets TEST DATA in the page, so no
// picture can show them; so do the installed plugins (made-up ones, not the owner's list) and the previews of a plugin
// switch and of Take snapshot (made-up numbers, not the box's free space). Only Add plugin's marketplace search stays
// live: it lists the public marketplaces' plugins. Nothing is applied: every Control route but GETs and the previews is
// refused in the page before it leaves, every preview is answered in the page with test data, and each preview box is
// closed with Cancel. Every picture is
// a crop of one card, one column's top, one dialog, or the menu bar's Control commands with the rest of the bar hidden.
// Each badge is the number of the walkthrough step it shows.
const VP = { width: 2560, height: 1440 };
test.setTimeout(180_000);
// No trace, even on failure: it would keep the bodies of the live routes.
test.use({ trace: 'off' });

// The example snapshot is named after the minute it was taken, as the real ones are (snap-YYYYMMDD-HHMM), so its name
// and the date the card shows for it agree: it was taken an hour before the run.
const stamp = (t: number) => { const d = new Date(t), z = (n: number) => String(n).padStart(2, '0'); return `snap-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };
const LIST_SNAP_AT = Date.now() - 3_600_000;
const LIST_SNAP = stamp(LIST_SNAP_AT);

const TEST_DATA: Record<string, unknown> = {
  '/api/control/box/overview': {
    host: 'This server', os: 'Ubuntu (test data)', uptime: 86_400, load: [0.4, 0.3, 0.2], cpu: { cores: 8, model: 'Test CPU' },
    mem: { total: 16e9, used: 6e9, avail: 10e9 },
    disks: [{ mount: '/', fs: 'ext4', size: 100e9, used: 40e9, pct: 40 }, { mount: '/data', fs: 'ext4', size: 500e9, used: 100e9, pct: 20 }],
    snapshots: { available: true, items: [{ name: LIST_SNAP, size: 15e9, pct: 4, createdAt: LIST_SNAP_AT, vg: 'test' }] },
    tailscale: { available: true, self: { name: 'This server', ip: '100.64.0.1' }, peers: [{ name: 'test-peer', ip: '100.64.0.2', os: 'linux', online: true, lastSeen: null }] },
    firewall: { available: true, active: true, summary: 'Status: active (test data)' },
    services: [
      { unit: 'apache2.service', description: 'The Apache HTTP Server', active: 'active', sub: 'running', since: null, restartable: true, reloadable: true },
      { unit: 'mariadb.service', description: 'MariaDB database server', active: 'active', sub: 'running', since: null, restartable: true, reloadable: false },
      { unit: 'ssh.service', description: 'OpenBSD Secure Shell server', active: 'active', sub: 'running', since: null, restartable: false, reloadable: false },
    ],
    certs: [{ name: 'test.example', file: '/etc/ssl/test-data.pem', notAfter: '2027-01-01T00:00:00Z', daysLeft: 79 }],
    cron: [{ source: '/etc/cron.d/test-data', schedule: '0 3 * * *', command: 'true' }],
  },
  '/api/control/claude/plugins': {
    plugins: [
      { id: 'example-notes@example-marketplace', name: 'example-notes', marketplace: 'example-marketplace', version: '1.0.0', enabled: true, scope: 'user',
        description: 'Test data: an example plugin that adds a note-taking skill and a command', path: '/home/owner/.claude/plugins/cache/example-notes',
        provides: { skills: 1, commands: 1, agents: 0, hooks: false, mcpServers: [], lspServers: [] } },
      { id: 'example-review@example-marketplace', name: 'example-review', marketplace: 'example-marketplace', version: '0.4.2', enabled: true, scope: 'user',
        description: 'Test data: another example plugin', path: '/home/owner/.claude/plugins/cache/example-review',
        provides: { skills: 0, commands: 2, agents: 1, hooks: false, mcpServers: [], lspServers: [] } },
      { id: 'example-docs@example-marketplace', name: 'example-docs', marketplace: 'example-marketplace', version: '2.1.0', enabled: false, scope: 'user',
        description: 'Test data: a third, turned off', path: '/home/owner/.claude/plugins/cache/example-docs',
        provides: { skills: 0, commands: 0, agents: 0, hooks: false, mcpServers: ['example-docs'], lspServers: [] } },
    ],
    marketplaces: [{ name: 'example-marketplace', source: 'github:example/example-marketplace' }],
  },
  '/api/control/claude/mcp': { servers: [{ name: 'test-connector', scope: 'user', type: 'stdio', command: 'true', args: [], envNames: [], headerNames: [] }] },
  '/api/control/claude/skills': { skills: [
    { name: 'my-skill', source: 'user', description: 'Test data: one of your own skills', editable: true, path: '/home/owner/.claude/skills/my-skill/SKILL.md' },
    { name: 'test-skill', source: 'plugin', origin: 'test-plugin', description: 'Test data', editable: false },
  ] },
  '/api/control/claude/agents': { agents: [{ name: 'test-agent', source: 'user', description: 'Test data', editable: false }] },
  '/api/control/claude/settings': { model: 'opus', effortLevel: 'high', permissions: { defaultMode: 'default', allow: ['Bash(git status)'], deny: [] }, hooks: [{ event: 'PreToolUse', count: 1 }], envNames: [], statusLine: null },
  '/api/control/openclaw/config': { available: true, config: { gateway: { mode: 'test' }, logging: { level: 'info' } }, secretPaths: [] },
  '/api/control/openclaw/status': {
    installed: true, version: '2030.4.1', pinnedVersion: '2030.4.1', live: true, status: 'live', uptime: 3600, fingerprint: null, pinMatches: true, pinFull: true,
    controlUi: 'https://example.invalid/', dashboards: [], services: [{ unit: 'openclaw-gateway.service', active: 'active' }],
  },
  '/api/control/openclaw/pairings': { available: true, devices: [], nodes: [] },
  '/api/control/openclaw/logs': { available: true, lines: ['test log line'] },
};
const PATCH = '{\n  // test data\n  logging: { level: "debug" },\n}';
/** The previews of a plugin switch and of Take snapshot, as CodeWorks words them, with made-up names and numbers. */
const PLUGIN_PREVIEW = {
  command: 'claude plugin disable example-notes@example-marketplace --scope user',
  effect: 'Turns example-notes off for your user (every project). New Claude Code sessions start without it; running sessions keep it until /reload-plugins or a restart.',
  token: 'test-data-token',
};
const SNAP_NAME = stamp(Date.now());
const SNAP_PREVIEW = {
  command: 'sudo -n /usr/local/bin/snap', name: SNAP_NAME, size: 15 * 2 ** 30, vgFree: 100 * 2 ** 30, token: 'test-data-token',
  effect: `Takes an LVM snapshot of the root filesystem, named ${SNAP_NAME} (after the minute it runs), with 15G of space for changes. `
    + 'It is a rollback point for the system on /; other filesystems are not covered. '
    + 'A snapshot that fills to 100% becomes unusable. '
    + `Rolling back is done only from a terminal (rollback ${SNAP_NAME}); CodeWorks never does it. 100G is free in the volume group.`,
};
const DRY_RUN = {
  ok: true, token: 'test-data-token', effect: 'OpenClaw accepts this change (test data).',
  diff: '--- before\n+++ after\n@@ logging @@\n-  level: "info"\n+  level: "debug"', dryRunOutput: 'Config valid (test data).',
};

async function newPage(browser: Browser): Promise<Page> {
  // No service worker: page.route doesn't see the requests a service worker handles.
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  // GETs in TEST_DATA get the test data; the previews get theirs (DRY_RUN, PLUGIN_PREVIEW, SNAP_PREVIEW); anything else
  // that isn't a GET (every apply) never leaves the page.
  await page.route('**/api/control/**', (r: Route) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    if (req.method() === 'GET') return TEST_DATA[p] !== undefined ? r.fulfill({ json: TEST_DATA[p] }) : r.continue();
    if (p === '/api/control/openclaw/config/preview') return r.fulfill({ json: DRY_RUN });
    if (p === '/api/control/claude/plugins/preview') return r.fulfill({ json: PLUGIN_PREVIEW });
    if (p === '/api/control/box/snapshot/preview') return r.fulfill({ json: SNAP_PREVIEW });
    return r.abort();
  });
  return page;
}

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  // Dialogs fade and grow in: wait for every finite animation, or the marks land where the parts were a moment before.
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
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

test('the Control page, marked for its walkthrough (test data, previews only, nothing applied)', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Control', exact: true }).click();
  const claude = page.getByTestId('col-claude');
  const plugins = page.getByTestId('card-plugins');
  await expect(plugins.getByRole('switch').first()).toBeVisible({ timeout: 30_000 });
  // The box's snapshots are home only (the clean edition has none).
  if (!CLEAN_COPY) await expect(page.getByTestId('card-box-snapshots').getByText(LIST_SNAP)).toBeVisible({ timeout: 30_000 });

  // Walkthrough 1 and 10: a column's header sums it up; its round arrows refresh the whole column.
  const colRefresh = claude.getByRole('button', { name: 'Refresh everything in Claude Code' });
  const summary = claude.getByText(/\d+ plugins?/).first();
  await expect(summary).toBeVisible();
  await marked(page, claude, 'v2-control-step-column.png', [
    { target: summary, n: 1, label: 'what this column holds', shape: 'box', at: 'bottom-left' },
    { target: colRefresh, n: 10, label: 'refresh the whole column', at: 'bottom-right' },
    { target: plugins.getByRole('button', { name: 'Refresh Plugins' }), n: 10, label: 'refresh this card', at: 'bottom-right' },
  ], [claude.getByText('Claude Code', { exact: true }).first(), plugins.getByText('Plugins', { exact: true }).first()]);

  // Walkthrough 2, 3 and 10: a plugin's switch, Add plugin, and the card's own round arrows.
  const sw = plugins.getByRole('switch').first();
  const addPlugin = plugins.getByRole('button', { name: 'Add plugin' });
  const cardRefresh = plugins.getByRole('button', { name: 'Refresh Plugins' });
  const firstPlugin = plugins.locator('[data-testid^="plugin-"]').first();
  await expect(firstPlugin).toContainText('example-notes');
  await marked(page, plugins, 'v2-control-step-plugins.png', [
    // A box, not a ring (a ring grew over the description's first letter), and no label (it covered the description).
    { target: sw, n: 2, shape: 'box', at: 'bottom-left' },
    { target: addPlugin, n: 3, label: 'Add plugin', at: 'bottom-left' },
  ], [firstPlugin, addPlugin, cardRefresh], 3);

  // Walkthrough 2: the preview box (a switch opens it); nothing has changed yet. Cancel.
  await sw.click();
  const dlg = page.getByTestId('apply-dialog');
  await expect(dlg.getByTestId('apply-button')).toBeEnabled({ timeout: 30_000 });
  await expect(dlg.getByTestId('apply-effect')).toBeVisible();
  const cancel = dlg.getByRole('button', { name: 'Cancel' });
  await marked(page, dlg, 'v2-control-step-preview.png', [
    { target: dlg.getByTestId('apply-effect'), n: 2, label: 'What this does', shape: 'box', at: 'top-right' },
    { target: dlg.getByText('Exact command').first(), n: 2, label: 'the exact command', at: 'top-right' },
    { target: dlg.getByTestId('apply-button'), n: 2, label: 'runs it', shape: 'box', at: 'bottom-right' },
  ], [dlg]);
  await cancel.click();
  await expect(dlg).toBeHidden();

  // Walkthrough 3: Add plugin's search, and Install… beside a plugin. Closed without installing.
  await addPlugin.click();
  const market = page.getByTestId('marketplace-dialog');
  const search = market.getByPlaceholder('Search the marketplaces you have added…');
  await expect(search).toBeVisible();
  await search.fill('frontend');
  const installBtn = market.getByRole('button', { name: 'Install…' }).first();
  await expect(installBtn).toBeVisible({ timeout: 30_000 });
  // The list filters as you type: wait until the first row is a match.
  await expect(market.getByText('Installed', { exact: true })).toHaveCount(0);
  await page.waitForTimeout(500);
  await marked(page, market, 'v2-control-step-marketplace.png', [
    { target: search, n: 3, label: 'search the marketplaces', shape: 'box', at: 'top-right', inside: true },
    { target: installBtn, n: 3, label: 'Install… shows the preview first', at: 'bottom-left' },
  ], [market.getByText('Add a plugin').first()]);
  await market.getByRole('button', { name: 'Close' }).last().click();
  await expect(market).toBeHidden();

  // Walkthrough 4: Add connector, filled in; Preview… is only marked.
  await page.getByTestId('card-connectors').getByRole('button', { name: 'Add connector' }).click();
  const conn = page.getByTestId('add-connector');
  await conn.getByLabel('Name', { exact: true }).fill('example');
  await conn.getByLabel('Command', { exact: true }).fill('npx -y example-mcp-server');
  await marked(page, conn, 'v2-control-step-connector.png', [
    { target: conn.getByLabel('Name', { exact: true }), n: 4, label: 'Name', shape: 'box', at: 'top-right', inside: true },
    { target: conn.getByRole('radiogroup', { name: 'Scope' }), n: 4, label: 'Where it applies', shape: 'box', at: 'top-right', inside: true },
    { target: conn.getByRole('radiogroup', { name: 'Type' }), n: 4, label: 'Kind', shape: 'box', at: 'top-right', inside: true },
    { target: conn.getByLabel('Command', { exact: true }), n: 4, label: 'the command', shape: 'box', at: 'top-right', inside: true },
    { target: conn.getByTestId('connector-preview'), n: 4, label: 'Preview…', shape: 'box', at: 'bottom-left' },
  ], [conn]);
  await conn.getByRole('button', { name: 'Cancel' }).click();
  await expect(conn).toBeHidden();
  // A clean copy stops here: its pictures were wanted only up to the connector, and the cards after it (OpenClaw's
  // config, the box's snapshots) are home only.
  if (CLEAN_COPY) { await page.context().close(); return; }

  // Walkthrough 5: Model, Effort and Preview change… (an effort picked here; nothing previewed or applied).
  const settings = page.getByTestId('card-settings');
  await settings.getByRole('combobox', { name: 'Effort' }).click();
  await page.getByRole('option', { name: /extra high/i }).first().click();
  const pvChange = settings.getByTestId('settings-preview');
  await expect(pvChange).toBeEnabled();
  await marked(page, settings, 'v2-control-step-defaults.png', [
    { target: settings.getByRole('combobox', { name: 'Model' }), n: 5, shape: 'box', at: 'top-right' },
    { target: settings.getByRole('combobox', { name: 'Effort' }), n: 5, shape: 'box', at: 'top-right' },
    { target: pvChange, n: 5, shape: 'box', at: 'top-right' },
  ], [settings.getByText('Settings & hooks', { exact: true })]);

  // Walkthrough 6: a skill with a pencil is yours to edit (only marked).
  const skills = page.getByTestId('card-skills');
  const mine = skills.getByTestId('skill-my-skill');
  await expect(mine).toBeVisible();
  // The badge and its label just right of the pencil, on the name's line (a ring round the pencil covered the end of
  // the name, and a label inside the card covered its description): drawn on a stand-in after the pencil, no width and
  // no height, so nothing moves, raised so the badge sits level with the name. The skill gets a box.
  await mine.locator('svg').first().evaluate((svg) => {
    const a = document.createElement('span');
    a.dataset.testid = 'e2e-after-pencil';
    a.style.cssText = 'display:inline-block;width:0;height:0;align-self:center;position:relative;top:-18px;pointer-events:none;';
    svg.after(a);
  });
  await markedGroups(page, skills, 'v2-control-step-skill.png', [
    { marks: [{ target: mine, shape: 'box' }], pad: 4 },
    { marks: [{ target: mine.getByTestId('e2e-after-pencil'), n: 6, label: 'pencil: yours to edit', shape: 'box', at: 'top-left', inside: true }], pad: 0, noShape: true },
  ], [skills.getByText('Skills', { exact: true }).first(), mine]);
  await mine.getByTestId('e2e-after-pencil').evaluate((a) => a.remove());

  // Walkthrough 7: Change config, a patch typed, Preview (dry run) answered with test data; Apply… is only marked.
  const patch = page.getByTestId('card-oc-patch');
  await patch.getByRole('textbox', { name: 'Config patch (JSON5)' }).fill(PATCH);
  await patch.getByTestId('patch-preview').click();
  await expect(patch.getByTestId('patch-result')).toContainText('Dry run passed');
  await expect(patch.getByTestId('patch-apply')).toBeEnabled();
  await patch.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  // Room above the two buttons for their badges, so they don't sit on the line above (this picture only).
  await patch.getByTestId('patch-preview').locator('xpath=..').evaluate((el) => { (el as HTMLElement).style.marginTop = '30px'; });
  await marked(page, patch, 'v2-control-step-patch.png', [
    { target: patch.getByRole('textbox', { name: 'Config patch (JSON5)' }), n: 7, label: 'only the keys to change', shape: 'box', at: 'top-right', inside: true },
    { target: patch.getByTestId('patch-preview'), n: 7, shape: 'box', at: 'top-left' },
    { target: patch.getByTestId('patch-apply'), n: 7, shape: 'box', at: 'top-right' },
    { target: patch.getByTestId('patch-result'), n: 7, label: 'passed: Apply… unlocks', shape: 'box', at: 'top-right', inside: true },
  ], [patch.getByText('Change config', { exact: true }).first(), patch.getByTestId('diff')]);

  // Walkthrough 8: Take snapshot now, and its preview box (Cancel; no snapshot is taken).
  const snaps = page.getByTestId('card-box-snapshots');
  const take = snaps.getByTestId('snapshot-take');
  await take.scrollIntoViewIfNeeded();
  await marked(page, snaps, 'v2-control-step-snapshots.png', [
    { target: take, n: 8, shape: 'box', at: 'bottom-left' },
    { target: snaps.getByTestId(`snapshot-${LIST_SNAP}`), label: 'each snapshot: age, size, how full', shape: 'box', at: 'bottom-right' },
  ], [snaps.getByText('Snapshots', { exact: true }).first()]);
  await take.click();
  await expect(dlg.getByTestId('apply-button')).toBeEnabled({ timeout: 30_000 });
  await marked(page, dlg, 'v2-control-step-snapshot-preview.png', [
    { target: dlg.getByTestId('apply-effect'), n: 8, label: 'read what it does', shape: 'box', at: 'top-right' },
    { target: dlg.getByTestId('apply-button'), n: 8, shape: 'box', at: 'bottom-left' },
  ], [dlg]);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();

  // Walkthrough 9: Restart beside a service, and Apache's Reload (only marked).
  const services = page.getByTestId('card-box-services');
  const apache = services.getByTestId('service-apache2.service');
  await apache.scrollIntoViewIfNeeded();
  await marked(page, services, 'v2-control-step-services.png', [
    { target: apache.getByRole('button', { name: /^Restart/ }), n: 9, label: 'Restart', shape: 'box', at: 'top-right' },
    { target: apache.getByRole('button', { name: /^Reload/ }), n: 9, label: 'Reload keeps every site up', shape: 'box', at: 'bottom-right' },
  ], [services.getByText('Services', { exact: true }).first(), services.getByTestId('service-mariadb.service')], 3);

  // Walkthrough 10: Refresh all, the Control tab's only command beside the menu (the rest of the bar hidden).
  const bar = page.locator('header.cw-titlebar');
  const refreshAll = bar.getByRole('button', { name: 'Refresh all' });
  const tab = page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Control', exact: true });
  const handles = [await tab.elementHandle(), await refreshAll.elementHandle()];
  await bar.evaluate((b, ks) => {
    const keep = ks.filter((k) => !!k) as unknown as Element[];
    const prune = (el: Element) => {
      for (const c of Array.from(el.children) as HTMLElement[]) {
        if (keep.includes(c)) continue;
        if (keep.some((k) => c.contains(k))) prune(c); else c.style.visibility = 'hidden';
      }
    };
    prune(b);
  }, handles);
  await page.locator('main').evaluate((el) => { (el as HTMLElement).style.visibility = 'hidden'; });
  await marked(page, bar.locator('xpath=..'), 'v2-control-step-refresh-all.png', [
    { target: tab, n: 1, label: 'Control', at: 'bottom-left' },
    { target: refreshAll, n: 10, label: 'Refresh all', at: 'bottom-left' },
  ], [tab, refreshAll], 4);
  await page.context().close();
});
