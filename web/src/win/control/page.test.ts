import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import ControlPage from '../pages/ControlPage';
import { setSwitches } from '../../test/switches';

/*
 * The Control page against a fake CodeWorks server (no real routes, nothing on this server is touched): what it shows
 * when nothing is wired yet, what it shows with data, that secrets never reach the page, and that every change goes
 * preview → Apply → apply-with-token. React's production build (this server's shell has NODE_ENV=production) can't
 * run act(), so run with:  cd web && NODE_ENV=test npx vitest run src/win/control/
 */
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const C = '/api/control';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const DATA: Record<string, unknown> = {
  [`${C}/claude/plugins`]: {
    plugins: [
      { id: 'hookify@claude-plugins-official', name: 'hookify', marketplace: 'claude-plugins-official', version: '1.2.0', enabled: true, description: 'Make hooks from conversations', path: '/home/owner/.claude/plugins/cache/hookify', provides: { skills: 1, commands: 4, agents: 1, hooks: true, mcpServers: [], lspServers: [] } },
      { id: 'context7@claude-plugins-official', name: 'context7', marketplace: 'claude-plugins-official', version: '0.9.0', enabled: false, description: 'Library docs', path: '/x', provides: { skills: 0, commands: 0, agents: 0, hooks: false, mcpServers: ['context7'], lspServers: [] } },
    ],
    marketplaces: [{ name: 'claude-plugins-official', source: 'github:anthropics/claude-plugins-official' }],
  },
  [`${C}/claude/mcp`]: {
    servers: [
      { name: 'playwright', scope: 'user', type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'], envNames: ['PW_TOKEN'], headerNames: [] },
      { name: 'remote', scope: 'project', type: 'http', url: 'https://mcp.example.com/mcp', envNames: [], headerNames: ['Authorization'], project: '/srv/www/webapp' },
    ],
  },
  [`${C}/claude/skills`]: {
    skills: [
      { name: 'my-skill', source: 'user', description: 'Mine to edit', path: '/home/owner/.claude/skills/my-skill/SKILL.md', editable: true },
      { name: 'hookify:writing-rules', source: 'plugin', origin: 'hookify@claude-plugins-official', description: 'Rule syntax', editable: false },
      { name: 'docx', source: 'claude.ai', description: 'Word files', editable: false },
    ],
  },
  [`${C}/claude/agents`]: {
    agents: [
      { name: 'reviewer', source: 'user', description: 'Reviews code', path: '/home/owner/.claude/agents/reviewer.md', editable: true },
      { name: 'general-purpose', source: 'built-in', description: 'General', editable: false },
    ],
  },
  [`${C}/claude/settings`]: {
    model: 'claude-opus-5-5', effortLevel: 'xhigh', permissions: { defaultMode: 'auto', allow: ['Bash(git status:*)'], deny: ['Bash(lvremove:*)'] },
    hooks: [{ event: 'PreToolUse', count: 2 }], envNames: ['CODEWORKS_HOOK_TOKEN'],
  },
  [`${C}/openclaw/status`]: {
    installed: true, version: '2030.4.1', pinnedVersion: '2030.4.1', live: true, status: 'live', uptime: '2-03:04:05', fingerprint: '1A:2B:3C:AA:BB:CC:DD:4D:5E:6F', pinMatches: true,
    controlUi: 'https://buildbox.example:18789/', dashboards: [{ name: 'Helper', url: 'https://buildbox.example/helper/dashboard/' }], services: [{ unit: 'openclaw-gateway.service', active: 'active (running)' }],

    // What the server's profile says: a phone's pin is checked (its 3+3 bytes) and applied patches are kept in a folder.
    pinHint: 'AA:BB:CC:…:DD:EE:FF', patchesFolder: 'config/patches',
  },
  [`${C}/openclaw/config`]: {
    available: true, secretPaths: ['gateway.auth.token'],
    config: { gateway: { port: 18789, auth: { token: '••••' } }, apiKey: 'leaky-value-never-shown', agents: [{ name: 'helper' }] },
  },
  [`${C}/openclaw/pairings`]: { available: true, devices: [{ requestId: 'r1', displayName: 'Demo Phone 9', platform: 'android', token: 'SECRET-PAIR' }], nodes: [] },
  [`${C}/openclaw/logs`]: { available: true, lines: ['2026-10-10 INFO gateway up', '2026-10-10 ERROR something broke', '[warn] slow reply'] },
  [`${C}/box/overview`]: {
    host: 'buildbox', os: 'Ubuntu 26.04.1 LTS', uptime: 5 * 86400 + 3 * 3600, load: [0.42, 0.38, 0.3], cpu: { cores: 8, model: 'AMD Ryzen 7' },
    mem: { total: 32 * 1024 ** 3, used: 12 * 1024 ** 3, avail: 20 * 1024 ** 3 },
    disks: [{ mount: '/', fs: 'ext4', size: 100 * 1024 ** 3, used: 40 * 1024 ** 3, pct: 40 }, { mount: '/data', fs: 'ext4', size: '500G', used: '450G', pct: 90 }],
    snapshots: { available: true, items: [{ name: 'snap-20261010-1158', size: '15g', pct: 75.5, createdAt: '2026-10-10 18:58:02 +0200' }] },
    tailscale: { self: { name: 'buildbox', ip: '100.64.0.1' }, peers: [{ name: 'desk-pc', ip: '100.64.0.2', os: 'windows', online: true, lastSeen: null }, { name: 'phone', ip: '100.64.0.3', os: 'android', online: false, lastSeen: '2026-10-09T10:00:00Z' }] },
    firewall: { available: true, active: true, summary: 'Status: active\n22/tcp ALLOW 192.168.200.0/24' },
    services: [
      { unit: 'codeworks.service', description: 'CodeWorks', active: 'active', sub: 'running', since: '2026-10-10T08:00:00Z', restartable: false },
      { unit: 'apache2.service', description: 'Apache', active: 'failed', sub: 'failed', since: null, restartable: true },
    ],
    certs: [{ name: 'buildbox.example', file: '/etc/ssl/x.crt', notAfter: '2026-10-20T00:00:00Z', daysLeft: 10 }],
    cron: [{ source: '/etc/cron.d/snap-clean', schedule: '0 3 * * *', command: '/usr/local/bin/snap-clean' }],
  },
};

type Handler = (body: Record<string, unknown>, url: URL) => { status?: number; body: unknown };
function fakeServer(posts: Record<string, Handler> = {}, gets: Record<string, unknown> = DATA) {
  const calls: Array<{ method: string; path: string; search: string; body: Record<string, unknown> | undefined }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input), 'https://cw.test');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ method, path: u.pathname, search: u.search, body });
    const h = posts[`${method} ${u.pathname}`];
    if (h) { const r = h(body ?? {}, u); return json(r.status ?? 200, r.body); }
    if (method === 'GET' && u.pathname in gets) return json(200, gets[u.pathname]);
    return json(404, { error: 'Not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return { calls, writes };
}

const renderPage = () => render(createElement(FluentProvider, { theme: webDarkTheme }, createElement(ControlPage)));
const col = (id: string) => within(screen.getByTestId(id));

describe.skipIf(!reactDevBuild)('Control page (jsdom, fake server)', () => {
  beforeEach(() => {
    setSwitches(); // Android tools, OpenClaw and Other boxes on, as on the home edition's first start
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => undefined) }, configurable: true });
    // Fluent's MessageBar measures itself; jsdom has no ResizeObserver.
    const RO = class { observe() { /* none */ } unobserve() { /* none */ } disconnect() { /* none */ } };
    vi.stubGlobal('ResizeObserver', RO);
    if (document.defaultView) (document.defaultView as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('has no OpenClaw column while OpenClaw is switched off (Settings › Features), and asks nothing of it', async () => {
    setSwitches(['android-tools', 'remote-boxes']);
    const srv = fakeServer();
    renderPage();
    await screen.findByText('hookify');
    expect(screen.queryByTestId('col-openclaw')).toBeNull();
    expect(screen.getByTestId('col-box')).toBeTruthy();
    expect(srv.writes()).toEqual([]);
  });

  it('says "Not available yet" on every card when none of the routes are wired', async () => {
    const srv = fakeServer({}, {});
    renderPage();
    await waitFor(() => expect(col('col-claude').getAllByTestId('not-available')).toHaveLength(5));
    await waitFor(() => expect(col('col-openclaw').getAllByTestId('not-available')).toHaveLength(5));
    await waitFor(() => expect(col('col-box').getAllByTestId('not-available')).toHaveLength(8));
    expect(srv.writes()).toEqual([]); // looking never changes anything
  });

  it('shows live data, and secrets never reach the page', async () => {
    const srv = fakeServer();
    renderPage();
    await screen.findByText('hookify');
    // Claude Code
    expect(col('col-claude').getByText('1 of 2 on')).toBeTruthy();
    expect(col('col-claude').getByText('MCP: context7')).toBeTruthy();
    expect(col('col-claude').getByText('PW_TOKEN')).toBeTruthy();
    expect(col('col-claude').getByText('CODEWORKS_HOOK_TOKEN = ••••')).toBeTruthy();
    expect(col('col-claude').getByTestId('skill-my-skill')).toBeTruthy();
    expect(col('col-claude').getByText('From claude.ai')).toBeTruthy();
    // OpenClaw
    await within(screen.getByTestId('card-oc-status')).findByText('Live');
    expect(col('col-openclaw').getByText('pinned 2030.4.1 ✓')).toBeTruthy();
    expect(col('col-openclaw').getByText("matches the phone's pin ✓")).toBeTruthy();
    expect(col('col-openclaw').getByText('Demo Phone 9')).toBeTruthy();
    expect(col('col-openclaw').getByText('2026-10-10 ERROR something broke')).toBeTruthy();
    expect(col('col-openclaw').getByTestId('json-tree').textContent).toContain('apiKey');
    // This server
    await col('col-box').findByText('buildbox · Ubuntu 26.04.1 LTS · up 5d 3h · load 0.42 · snapshot filling up');
    expect(col('col-box').getByText('10 days left')).toBeTruthy();
    expect(col('col-box').getByText(/snap-20261010-1158 is 76% full/)).toBeTruthy();
    expect(col('col-box').getByRole('button', { name: /Restart apache2.service/ })).toBeTruthy();
    expect(col('col-box').queryByRole('button', { name: /Restart codeworks.service/ })).toBeNull(); // not restartable
    expect(col('col-box').getByText('0 3 * * *')).toBeTruthy();
    // Secrets the server forgot to mask still never show; nothing was changed by looking.
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('leaky-value-never-shown');
    expect(text).not.toContain('SECRET-PAIR');
    expect(srv.writes()).toEqual([]);
  });

  it('plugin switch: preview first, apply only on Apply with the token, then reload', async () => {
    const srv = fakeServer({
      [`POST ${C}/claude/plugins/preview`]: (b) => ({ body: { command: `claude plugin disable ${b.id}`, effect: 'Turns hookify off for new sessions.', token: 'tok-plugin-1' } }),
      [`POST ${C}/claude/plugins/apply`]: (b) => ({ body: { ok: b.token === 'tok-plugin-1', output: 'Disabled hookify' } }),
    });
    renderPage();
    fireEvent.click(await screen.findByRole('switch', { name: /Turn off hookify/ }));
    const dlg = within(await screen.findByTestId('apply-dialog'));
    await dlg.findByText('claude plugin disable hookify@claude-plugins-official');
    expect(dlg.getByText('Turns hookify off for new sessions.')).toBeTruthy();
    expect(srv.writes().map((c) => [c.path, c.body])).toEqual([[`${C}/claude/plugins/preview`, { action: 'disable', id: 'hookify@claude-plugins-official' }]]);
    const gets = srv.calls.filter((c) => c.path === `${C}/claude/plugins`).length;
    fireEvent.click(dlg.getByTestId('apply-button'));
    await dlg.findByText('Disabled hookify');
    expect(srv.writes().map((c) => [c.path, c.body])[1]).toEqual([`${C}/claude/plugins/apply`, { token: 'tok-plugin-1' }]);
    fireEvent.click(dlg.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(srv.calls.filter((c) => c.path === `${C}/claude/plugins`).length).toBeGreaterThan(gets));
  });

  it('cancelling a preview applies nothing', async () => {
    const srv = fakeServer({ [`POST ${C}/box/service/preview`]: (b) => ({ body: { command: `sudo systemctl restart ${b.unit}`, effect: 'Restarts Apache.', token: 'tok-svc' } }) });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Restart apache2.service/ }));
    const dlg = within(await screen.findByTestId('apply-dialog'));
    await dlg.findByText('sudo systemctl restart apache2.service');
    expect(srv.writes()[0].body).toEqual({ unit: 'apache2.service', action: 'restart' });
    fireEvent.click(dlg.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('apply-dialog')).toBeNull());
    expect(srv.writes().map((c) => c.path)).toEqual([`${C}/box/service/preview`]);
  });

  it('OpenClaw patch: Apply unlocks only after a passing dry run of exactly this text', async () => {
    let ok = false;
    let n = 0;
    const srv = fakeServer({
      [`POST ${C}/openclaw/config/preview`]: (b) => ({ body: { ok, token: `tok-patch-${++n}`, diff: ok ? '--- a\n+++ b\n-  port: 18789\n+  port: 18790' : '', dryRunOutput: ok ? 'Config valid' : `Error: bad patch ${String(b.patch)}` } }),
      [`POST ${C}/openclaw/config/apply`]: (b) => ({ body: { ok: true, output: `applied with ${String(b.token)}` } }),
    });
    renderPage();
    const card = within(await screen.findByTestId('card-oc-patch'));
    const area = await card.findByRole('textbox', { name: /Config patch/ });
    fireEvent.change(area, { target: { value: '{ gateway: { port: 18790 } }' } });
    expect((card.getByTestId('patch-apply') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(card.getByTestId('patch-preview'));
    await card.findByText('Dry run failed');
    expect((card.getByTestId('patch-apply') as HTMLButtonElement).disabled).toBe(true);
    ok = true;
    fireEvent.click(card.getByTestId('patch-preview'));
    await card.findByText('Dry run passed');
    expect((card.getByTestId('patch-apply') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(area, { target: { value: '{ gateway: { port: 18791 } }' } }); // edited after the preview
    expect((card.getByTestId('patch-apply') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(card.getByTestId('patch-preview'));
    await waitFor(() => expect((card.getByTestId('patch-apply') as HTMLButtonElement).disabled).toBe(false));
    expect(srv.writes().filter((c) => c.path.endsWith('/config/apply'))).toEqual([]);
    fireEvent.click(card.getByTestId('patch-apply'));
    const dlg = within(await screen.findByTestId('apply-dialog'));
    fireEvent.click(dlg.getByTestId('apply-button'));
    await dlg.findByText('applied with tok-patch-3');
    expect(srv.writes().map((c) => [c.path, c.body])).toEqual([
      // Each applied patch is also saved as a numbered file (Control-tab decisions, 30183bf): the dry run names it.
      [`${C}/openclaw/config/preview`, { patch: '{ gateway: { port: 18790 } }', saveAs: 'gateway-port' }],
      [`${C}/openclaw/config/preview`, { patch: '{ gateway: { port: 18790 } }', saveAs: 'gateway-port' }],
      [`${C}/openclaw/config/preview`, { patch: '{ gateway: { port: 18791 } }', saveAs: 'gateway-port' }],
      [`${C}/openclaw/config/apply`, { token: 'tok-patch-3' }],
    ]);
  });

  it('snapshots: the remove button only copies the command; Take snapshot is previewed and shows warnings', async () => {
    const srv = fakeServer({
      [`POST ${C}/box/snapshot/preview`]: () => ({ body: { command: 'sudo snap', effect: 'Takes a 15G snapshot of the root filesystem.', token: 'tok-snap' } }),
      [`POST ${C}/box/snapshot/apply`]: () => ({ body: { ok: true, output: 'Created snap-20261010-1300\nWARNING: snap-20261010-1158 is 76% full (of 15.00g). Tell the owner' } }),
    });
    renderPage();
    fireEvent.click(await screen.findByTestId('copy-remove-snap-20261010-1158'));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('sudo lvremove ubuntu-vg/snap-20261010-1158'));
    // Nothing that acts on a snapshot is sent; the copy is only recorded in Clipboard history like every copy (fe0d68d).
    await waitFor(() => expect(srv.writes().map((c) => [c.path, c.body])).toEqual([['/api/clipboard', { text: 'sudo lvremove ubuntu-vg/snap-20261010-1158', source: 'control' }]]));
    fireEvent.click(screen.getByTestId('snapshot-take'));
    const dlg = within(await screen.findByTestId('apply-dialog'));
    await dlg.findByText('sudo snap');
    fireEvent.click(dlg.getByTestId('apply-button'));
    expect(await dlg.findByTestId('apply-warnings')).toBeTruthy();
    expect(dlg.getByTestId('apply-warnings').textContent).toContain('76% full');
    expect(srv.writes().filter((c) => c.path !== '/api/clipboard').map((c) => [c.path, c.body])).toEqual([[`${C}/box/snapshot/preview`, {}], [`${C}/box/snapshot/apply`, { token: 'tok-snap' }]]);
  });

  it('add connector: checks the form, then previews with the values only in the request', async () => {
    const srv = fakeServer({
      [`POST ${C}/claude/mcp/preview`]: (b) => ({ body: { command: `claude mcp add --scope ${b.scope} ${b.name} -e API_KEY=•••• -- ${b.command} ${(b.args as string[]).join(' ')}`, effect: 'Adds memory for every project.', token: 'tok-mcp' } }),
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add connector' }));
    const form = within(await screen.findByTestId('add-connector'));
    fireEvent.change(form.getByRole('textbox', { name: 'Name' }), { target: { value: 'bad name' } });
    fireEvent.click(form.getByTestId('connector-preview'));
    await form.findByText(/Name: start with a letter/);
    expect(srv.writes()).toEqual([]);
    fireEvent.change(form.getByRole('textbox', { name: 'Name' }), { target: { value: 'memory' } });
    fireEvent.change(form.getByRole('textbox', { name: 'Command' }), { target: { value: 'npx -y @modelcontextprotocol/server-memory' } });
    fireEvent.click(form.getByRole('button', { name: 'Add variable' }));
    fireEvent.change(form.getByRole('textbox', { name: /Environment variables name 1/ }), { target: { value: 'API_KEY' } });
    fireEvent.change(form.getByLabelText(/Environment variables value 1/), { target: { value: 'top-secret-value' } });
    fireEvent.click(form.getByTestId('connector-preview'));
    const dlg = within(await screen.findByTestId('apply-dialog'));
    await dlg.findByText(/claude mcp add --scope user memory -e API_KEY=••••/);
    expect(srv.writes()[0].body).toEqual({ op: 'add', name: 'memory', scope: 'user', type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], env: { API_KEY: 'top-secret-value' } });
    expect(screen.getByTestId('apply-dialog').textContent).not.toContain('top-secret-value');
  });

  it('settings: only a changed, valid model is previewed, and the dialog shows the diff', async () => {
    const srv = fakeServer({
      [`POST ${C}/claude/settings/preview`]: (b) => ({ body: { diff: `--- settings.json\n+++ settings.json\n-  "model": "claude-opus-5-5",\n+  "model": "${String(b.model)}",`, token: 'tok-set' } }),
    });
    renderPage();
    const card = within(await screen.findByTestId('card-settings'));
    const model = await card.findByRole('combobox', { name: 'Model' });
    await waitFor(() => expect((model as HTMLInputElement).value).toBe('claude-opus-5-5'));
    expect((card.getByTestId('settings-preview') as HTMLButtonElement).disabled).toBe(true); // nothing changed yet
    fireEvent.change(model, { target: { value: 'bad model; rm' } });
    expect((card.getByTestId('settings-preview') as HTMLButtonElement).disabled).toBe(true);
    card.getByText(/A model is an alias/);
    fireEvent.change(model, { target: { value: 'sonnet' } });
    fireEvent.click(card.getByTestId('settings-preview'));
    const dlg = within(await screen.findByTestId('apply-dialog'));
    await dlg.findByText(/^\+\s+"model": "sonnet",$/); // testing-library collapses the diff's double space
    expect(srv.writes().map((c) => [c.path, c.body])).toEqual([[`${C}/claude/settings/preview`, { model: 'sonnet' }]]);
  });

  it('skill editor: saves with the loaded version; on a conflict, "save mine" re-reads the version first', async () => {
    let disk = { content: 'old text', hash: 'h1' };
    const puts: unknown[] = [];
    fakeServer({
      [`GET ${C}/claude/file`]: (_b, u) => ({ body: { path: u.searchParams.get('path'), ...disk } }),
      [`PUT ${C}/claude/file`]: (b) => {
        puts.push(b);
        if (b.baseHash !== disk.hash) return { status: 409, body: { error: 'The file changed since you opened it' } };
        disk = { content: String(b.content), hash: `h${puts.length + 1}` };
        return { body: { ok: true, hash: disk.hash } };
      },
    });
    renderPage();
    fireEvent.click(await screen.findByTestId('skill-my-skill'));
    const ed = within(await screen.findByTestId('file-editor'));
    const area = await ed.findByRole('textbox', { name: 'File content' });
    await waitFor(() => expect((area as HTMLTextAreaElement).value).toBe('old text'));
    disk = { content: 'changed by Claude', hash: 'h9' }; // someone else saves meanwhile
    fireEvent.change(area, { target: { value: 'my new text' } });
    fireEvent.click(ed.getByTestId('file-save'));
    await ed.findByTestId('file-conflict');
    fireEvent.click(ed.getByRole('button', { name: 'Save mine over it' }));
    await ed.findByText(/Saved\. The previous version was kept/);
    expect(puts).toEqual([
      { kind: 'skill', path: '/home/owner/.claude/skills/my-skill/SKILL.md', content: 'my new text', baseHash: 'h1' },
      { kind: 'skill', path: '/home/owner/.claude/skills/my-skill/SKILL.md', content: 'my new text', baseHash: 'h9' },
    ]);
    expect(disk.content).toBe('my new text');
  });
});
