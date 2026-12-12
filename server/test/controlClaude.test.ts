import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { registerControlClaude } from '../src/routes/controlClaude.js';
import {
  ClaudeConfig, claudeRunner, allowedSubcommand, maskSecrets, maskArgs, safeUrl, shellQuote, parsePluginList, parseAvailable,
  MASK, type Runner, type RunResult,
} from '../src/services/control/claudeConfig.js';
import { TokenStore, create, take, TOKEN_TTL_MS } from '../src/services/control/tokens.js';
import type { Inventory } from '../src/services/commands.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Everything here runs against a throwaway HOME and a fake `claude` runner: no real Claude Code configuration is read
// or changed, and the real CLI is never started.

const SECRETS = {
  hookToken: 'hook-token-value-should-not-show',
  mcpEnv: 'mcp-env-value-should-not-show',
  bearer: 'gh' + 'p_abcdefghijklmnopqrstuvwxyz0123456789',
  queryKey: 'topsecretquerykey',
  pathKey: 'a1b2c3d4e5f6g7h8i9j0k1l2',
  argKey: 'sk-' + 'argsecret-0123456789abcdef',
  password: 'pw-' + 'should-not-show',
  email: 'someone@example.com',
};
const sha = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');
const w = (f: string, s: string, mode?: number) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s, mode === undefined ? undefined : { mode }); if (mode !== undefined) fs.chmodSync(f, mode); };
const noSecrets = (body: string) => { for (const v of Object.values(SECRETS)) expect(body, `leaked ${v}`).not.toContain(v); };

let tmp: string, home: string, proj: string, outside: string, alphaDir: string, betaDir: string, deltaDir: string;
let settingsFile: string;

const SETTINGS = () => ({
  env: { CODEWORKS_HOOK_TOKEN: SECRETS.hookToken, OTHER: 'x' },
  permissions: { allow: ['Bash(npm test:*)', `Bash(curl -H "Authorization: Bearer ${SECRETS.bearer}" *)`], deny: ['Bash(lvremove:*)'], defaultMode: 'auto' },
  model: 'claude-opus-5-5',
  effortLevel: 'xhigh',
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: "curl -s -m 1 -o /dev/null -H @/x http://127.0.0.1:7600/api/hooks || true  # codeworks" }, { type: 'command', command: `/usr/local/bin/notify --token=${SECRETS.hookToken}` }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'x' }] }],
  },
  enabledPlugins: { 'alpha@mk': true, 'beta@mk': false },
  statusLine: { type: 'command', command: `~/bin/status --api-key=${SECRETS.argKey}` },
  theme: 'dark',
});
const resetSettings = () => w(settingsFile, JSON.stringify(SETTINGS(), null, 2) + '\n', 0o600);

let LIST: unknown[];
let AVAILABLE: { installed: unknown[]; available: unknown[] };

function fakeRunner(opts: { fail?: boolean } = {}) {
  const calls: Array<{ args: string[]; cwd: string }> = [];
  const run: Runner = async (args, o) => {
    calls.push({ args: [...args], cwd: o.cwd });
    const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '', timedOut: false });
    if (opts.fail) return { code: 1, stdout: '', stderr: 'claude: command failed', timedOut: false };
    const cmd = args.join(' ');
    if (cmd === 'plugin list --json') return ok(JSON.stringify(LIST));
    if (cmd === 'plugin list --available --json') return ok(JSON.stringify(AVAILABLE));
    return ok(`ran: ${cmd}`); // a change: echo it back (secret values included) so output masking is exercised
  };
  return { run, calls, changes: () => calls.filter((c) => c.args[1] !== 'list') };
}

const INVENTORY: Inventory = {
  names: [], plugins: [],
  skills: ['beta:one', 'myskill', 'simplify', 'anthropic-skills:xlsx', 'gamma:extra'],
  agents: ['claude', 'general-purpose', 'Explore', 'reviewer', 'beta:helper', 'mystery'],
};
const inventory = async () => INVENTORY;
const bundledDescriptions = async () => new Map([['simplify', 'Clean up changed code']]);
const FIXED_NOW = () => new Date(2026, 9, 10, 12, 34, 56);

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwctl-claude-')));
  home = path.join(tmp, 'home');
  proj = path.join(tmp, 'projects', 'demo');
  outside = path.join(tmp, 'outside');
  settingsFile = path.join(home, '.claude', 'settings.json');
  resetSettings();
  w(path.join(home, '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: SECRETS.email },
    mcpServers: {
      remote: { type: 'http', url: `https://api.example.com/mcp/${SECRETS.pathKey}?key=${SECRETS.queryKey}`, headers: { Authorization: `Bearer ${SECRETS.bearer}` } },
      local1: { type: 'stdio', command: 'npx', args: ['-y', 'pkg', '--api-key', SECRETS.argKey], env: { API_KEY: SECRETS.mcpEnv } },
    },
    projects: { [proj]: { mcpServers: { loc: { command: 'node', args: ['x.js'] } } }, '/elsewhere': { allowedTools: [] } },
  }), 0o600);
  w(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { shared: { type: 'sse', url: `https://user:${SECRETS.password}@sse.example.com/events` } } }));

  // Plugins: alpha (no manifest; the marketplace entry describes it), beta (full manifest and folders), delta (project scope).
  const plugins = path.join(home, '.claude', 'plugins');
  const market = path.join(plugins, 'marketplaces', 'mk');
  alphaDir = path.join(plugins, 'cache', 'mk', 'alpha', '1.0.0');
  betaDir = path.join(plugins, 'cache', 'mk', 'beta', 'abc123');
  deltaDir = path.join(plugins, 'cache', 'mk', 'delta', '0.1');
  w(path.join(plugins, 'known_marketplaces.json'), JSON.stringify({ mk: { source: { source: 'github', repo: 'acme/mk' }, installLocation: market, lastUpdated: '2026-10-10T00:00:00.000Z' } }));
  w(path.join(market, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'mk', plugins: [
    { name: 'alpha', description: 'Alpha LSP from the catalog', source: './plugins/alpha', strict: false, lspServers: { alphals: { command: 'alphals', args: ['--stdio'] } } },
    { name: 'beta', description: 'Beta from the catalog', source: './plugins/beta' },
    { name: 'gamma', description: 'Gamma tools for search', source: './plugins/gamma' },
  ] }));
  w(path.join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'alpha@mk': [{ scope: 'user', installPath: alphaDir, version: '1.0.0' }],
    'beta@mk': [{ scope: 'user', installPath: betaDir, version: 'abc123' }],
    'delta@mk': [{ scope: 'project', installPath: deltaDir, version: '0.1', projectPath: proj }],
  } }));
  w(path.join(alphaDir, 'README.md'), '# alpha');
  w(path.join(betaDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'beta', description: 'Beta does things', version: '2.0.0' }));
  w(path.join(betaDir, 'skills', 'one', 'SKILL.md'), '---\nname: beta-one-title\ndescription: First beta skill\n---\nbody');
  w(path.join(betaDir, 'commands', 'a.md'), 'A');
  w(path.join(betaDir, 'commands', 'sub', 'b.md'), 'B');
  w(path.join(betaDir, 'agents', 'helper.md'), '---\nname: helper\ndescription: Helps out\nmodel: sonnet\n---\n');
  w(path.join(betaDir, 'hooks', 'hooks.json'), '{}');
  w(path.join(betaDir, '.mcp.json'), JSON.stringify({ mcpServers: { bsrv: { command: 'b' } } }));
  w(path.join(deltaDir, 'README.md'), '# delta');

  // Skills and agents.
  w(path.join(home, '.claude', 'skills', 'myskill', 'SKILL.md'), '---\nname: myskill\ndescription: "My \\"quoted\\" skill"\n---\nbody');
  w(path.join(home, '.claude', 'skills', 'synced', 'acct1', 'xlsx', 'SKILL.md'), '---\nname: xlsx\ndescription: Spreadsheets\n---\n');
  fs.mkdirSync(path.join(home, '.claude', 'skills', 'synced', '.bucket-x', 'hidden'), { recursive: true });
  w(path.join(home, '.claude', 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews code\n---\n');
  w(path.join(proj, '.claude', 'skills', 'projskill', 'SKILL.md'), '---\ndescription: Project skill\n---\n');
  w(path.join(proj, '.claude', 'agents', 'projagent.md'), '---\nname: projagent\ndescription: Project agent\nmodel: opus\n---\nYou are…');
  w(path.join(outside, 'evilskill', 'SKILL.md'), '---\ndescription: outside\n---\nsecret stuff');
  w(path.join(outside, 'secret.md'), 'secret');
  fs.symlinkSync(path.join(outside, 'evilskill'), path.join(proj, '.claude', 'skills', 'evil'));

  LIST = [
    { id: 'alpha@mk', version: '1.0.0', scope: 'user', enabled: true, installPath: alphaDir, installedAt: '2026-09-27T10:00:00.000Z', lastUpdated: '2026-09-27T10:00:00.000Z', projectEnabled: false },
    { id: 'beta@mk', version: 'abc123', scope: 'user', enabled: false, installPath: betaDir, installedAt: '2026-09-27T10:00:00.000Z', lastUpdated: '2026-10-09T10:00:00.000Z', projectEnabled: false },
    { id: 'delta@mk', version: '0.1', scope: 'project', enabled: true, installPath: deltaDir, projectEnabled: true },
    { id: 'bad id', version: 'x', scope: 'user', enabled: true, installPath: '/' },
  ];
  AVAILABLE = {
    installed: LIST,
    available: [
      { pluginId: 'gamma@mk', name: 'gamma', description: 'Gamma tools for search', marketplaceName: 'mk', installCount: 50 },
      { pluginId: 'lsp-thing@other', name: 'lsp-thing', description: 'A language server', marketplaceName: 'other', installCount: 500 },
      { pluginId: 'searchy@other', name: 'searchy', description: 'Find stuff', marketplaceName: 'other', installCount: 5 },
    ],
  };
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/* ---------------------------------------------------------------------------------------------------------------- */

describe('tokens', () => {
  it('are single-use, expire after 10 minutes, and keep a copy of the payload', () => {
    let now = 1_000_000;
    const store = new TokenStore(TOKEN_TTL_MS, () => now);
    const payload = { kind: 'x', argv: ['a'] };
    const t1 = store.create(payload);
    payload.argv.push('changed-after-preview');
    expect(t1).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(store.take(t1)).toEqual({ kind: 'x', argv: ['a'] });
    expect(store.take(t1)).toBeNull(); // single use
    const t2 = store.create({ n: 2 });
    now += TOKEN_TTL_MS + 1;
    expect(store.size()).toBe(0);
    expect(store.take(t2)).toBeNull(); // expired
    const t3 = store.create({ n: 3 });
    expect(store.create({ n: 4 })).not.toBe(t3);
    for (const bad of [undefined, null, 42, '', 'short', t3 + '!', { t: t3 }]) expect(store.take(bad)).toBeNull();
    expect(store.take(t3)).toEqual({ n: 3 });
  });
  it('module-level create/take share one store', () => {
    const t = create({ kind: 'demo', v: 1 });
    expect(take<{ v: number }>(t)?.v).toBe(1);
    expect(take(t)).toBeNull();
  });
});

describe('helpers', () => {
  it('only allowlisted claude subcommands run, and none that change anything under the test runner', async () => {
    expect(allowedSubcommand(['plugin', 'enable', 'x@y'])).toBe('plugin enable');
    expect(allowedSubcommand(['plugin', 'marketplace', 'list', '--json'])).toBe('plugin marketplace list');
    for (const a of [[], ['mcp', 'list'], ['plugin', 'marketplace', 'add', 'x'], ['config', 'set', 'x'], ['-p', 'hi'], ['mcp', 'add-jsonx', 'x']]) expect(allowedSubcommand(a)).toBeNull();
    expect(allowedSubcommand(['mcp', 'add-json', 'x', '{}'])).toBe('mcp add-json');
    const refused = await claudeRunner(['plugin', 'enable', 'x@y', '--scope', 'user'], { cwd: tmp, timeoutMs: 1000 });
    expect(refused).toMatchObject({ code: null, stdout: '' });
    expect(refused.stderr).toMatch(/Refused under the test runner/);
    expect((await claudeRunner(['config', 'set', 'model', 'x'], { cwd: tmp, timeoutMs: 1000 })).stderr).toMatch(/not an allowed/);
  });
  it('masks secrets in text, URLs and arguments', () => {
    expect(maskSecrets(`Authorization: Bearer ${SECRETS.bearer}`)).not.toContain(SECRETS.bearer);
    expect(maskSecrets('API_KEY=abc123 next')).toBe(`API_KEY=${MASK} next`);
    expect(maskSecrets('https://bob:hunter2@host/x')).toBe(`https://${MASK}@host/x`);
    expect(maskSecrets('value is sk-' + 'ant-api03-abcdefgh and more')).toBe(`value is ${MASK} and more`);
    expect(maskSecrets('plain words stay')).toBe('plain words stay');
    expect(maskSecrets('echo my-own-value here', ['my-own-value'])).toBe(`echo ${MASK} here`);
    expect(safeUrl(`https://u:p@api.example.com/mcp/${SECRETS.pathKey}/sse?key=1#x`)).toBe(`https://api.example.com/mcp/${MASK}/sse?${MASK}`);
    expect(safeUrl('https://mcp.context7.com/mcp')).toBe('https://mcp.context7.com/mcp');
    expect(safeUrl('not a url')).toBe('(invalid URL)');
    expect(maskArgs(['-y', '@playwright/mcp@latest', '--api-key', 'abc', '--token=xyz', SECRETS.argKey, '--headless'])).toEqual(['-y', '@playwright/mcp@latest', '--api-key', MASK, `--token=${MASK}`, MASK, '--headless']);
    expect(shellQuote('plain-arg')).toBe('plain-arg');
    expect(shellQuote("it's here")).toBe(`'it'\\''s here'`);
    expect(shellQuote('')).toBe("''");
  });
  it('parses the CLI JSON and rejects junk', () => {
    expect(parsePluginList('not json')).toBeNull();
    expect(parsePluginList('{"x":1}')).toBeNull();
    expect(parsePluginList(JSON.stringify(LIST))?.map((p) => p.id)).toEqual(['alpha@mk', 'beta@mk', 'delta@mk']);
    const a = parseAvailable(JSON.stringify(AVAILABLE));
    expect(a?.rows.map((r) => r.id)).toEqual(['gamma@mk', 'lsp-thing@other', 'searchy@other']);
    expect(a?.installed).toHaveLength(3);
    expect(parseAvailable('[]')).toBeNull();
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */

describe('/api/control/claude routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let R: ReturnType<typeof fakeRunner>;
  const P = '/api/control/claude';
  type Who = { cookie: string; csrf: string };
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, who?: Who) =>
    app.inject({ method, url, payload: payload as object, headers: { cookie: (who ?? t).cookie, 'x-csrf-token': (who ?? t).csrf } });

  beforeAll(async () => {
    t = makeCtx();
    t.ctx.snapshot.projects = [{ name: 'demo', path: proj, root: path.dirname(proj) }];
    R = fakeRunner();
    app = await buildApp(t.ctx, [(a, c) => registerControlClaude(a, c, { home, run: R.run, inventory, bundledDescriptions, now: FIXED_NOW })]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });

  it('need login, and CSRF for changes', async () => {
    expect((await app.inject({ method: 'GET', url: `${P}/plugins` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `${P}/settings` })).statusCode).toBe(401);
    const r = await app.inject({ method: 'POST', url: `${P}/plugins/apply`, payload: { token: 'x' }, headers: { cookie: t.cookie } });
    expect(r.statusCode).toBe(403);
    const put = await app.inject({ method: 'PUT', url: `${P}/file`, payload: {}, headers: { cookie: t.cookie } });
    expect(put.statusCode).toBe(403);
  });

  describe('plugins', () => {
    it('GET /plugins: installed plugins with what they provide, from the CLI listing', async () => {
      const r = await call('GET', `${P}/plugins`);
      expect(r.statusCode).toBe(200);
      const b = r.json();
      expect(b.source).toBe('cli');
      expect(b.plugins.map((p: { id: string }) => p.id)).toEqual(['alpha@mk', 'beta@mk', 'delta@mk']);
      const [alpha, beta, delta] = b.plugins;
      expect(alpha).toMatchObject({ name: 'alpha', marketplace: 'mk', version: '1.0.0', enabled: true, scope: 'user', path: alphaDir, description: 'Alpha LSP from the catalog' });
      expect(alpha.provides).toEqual({ skills: 0, commands: 0, agents: 0, hooks: false, mcpServers: [], lspServers: ['alphals'] });
      expect(beta).toMatchObject({ enabled: false, description: 'Beta does things', version: 'abc123' });
      expect(beta.provides).toEqual({ skills: 1, commands: 2, agents: 1, hooks: true, mcpServers: ['bsrv'], lspServers: [] });
      expect(delta).toMatchObject({ scope: 'project', enabled: true });
      expect(b.marketplaces).toEqual([{ name: 'mk', source: 'github:acme/mk', lastUpdated: '2026-10-10T00:00:00.000Z' }]);
      expect(R.calls.at(-1)).toEqual({ args: ['plugin', 'list', '--json'], cwd: home });
    });

    it('falls back to the plugin files when the CLI fails', async () => {
      const svc = new ClaudeConfig({ home, run: fakeRunner({ fail: true }).run, inventory, bundledDescriptions });
      const b = await svc.listPlugins();
      expect(b.source).toBe('files');
      expect(b.plugins.map((p) => [p.id, p.enabled, p.scope])).toEqual([['alpha@mk', true, 'user'], ['beta@mk', false, 'user'], ['delta@mk', false, 'project']]);
    });

    it('GET /marketplace: searches the catalog, marks installed ones, caches the listing', async () => {
      const before = R.calls.filter((c) => c.args.includes('--available')).length;
      const r = await call('GET', `${P}/marketplace?q=LSP`);
      expect(r.statusCode).toBe(200);
      expect(r.json().available.map((x: { id: string; installed: boolean }) => [x.id, x.installed])).toEqual([['lsp-thing@other', false], ['alpha@mk', true]]);
      const all = (await call('GET', `${P}/marketplace`)).json();
      expect(all.total).toBe(6);
      expect(all.available.map((x: { id: string }) => x.id)).toEqual(['alpha@mk', 'beta@mk', 'delta@mk', 'lsp-thing@other', 'gamma@mk', 'searchy@other']);
      expect(all.available[3]).toEqual({ id: 'lsp-thing@other', name: 'lsp-thing', marketplace: 'other', description: 'A language server', installCount: 500, installed: false });
      const two = (await call('GET', `${P}/marketplace?limit=2`)).json();
      expect(two.available).toHaveLength(2);
      expect(two.total).toBe(6);
      expect((await call('GET', `${P}/marketplace?q=zzz-nothing`)).json()).toEqual({ available: [], total: 0 });
      expect(R.calls.filter((c) => c.args.includes('--available')).length - before).toBe(1); // cached
    });

    it('catalog falls back to the marketplace files when the CLI fails', async () => {
      const svc = new ClaudeConfig({ home, run: fakeRunner({ fail: true }).run, inventory, bundledDescriptions });
      const c = await svc.catalog('');
      expect(c.available.map((x) => [x.id, x.installed])).toEqual([['alpha@mk', true], ['beta@mk', true], ['delta@mk', true], ['gamma@mk', false]]);
    });

    it('preview validates and shows the exact command without running anything', async () => {
      const changes = R.changes().length;
      const bad = async (body: unknown, code: number) => expect((await call('POST', `${P}/plugins/preview`, body)).statusCode, JSON.stringify(body)).toBe(code);
      await bad({ action: 'delete', id: 'beta@mk' }, 400);
      await bad({ action: 'enable', id: 'beta' }, 400);
      await bad({ action: 'enable', id: 'a;rm -rf /@mk' }, 400);
      await bad({ action: 'enable', id: '--scope@mk' }, 400);
      await bad({}, 400);
      await bad({ action: 'enable', id: 'alpha@mk' }, 409); // already enabled
      await bad({ action: 'disable', id: 'beta@mk' }, 409); // already disabled
      await bad({ action: 'enable', id: 'nope@mk' }, 404);
      await bad({ action: 'update', id: 'delta@mk' }, 409); // project scope
      await bad({ action: 'install', id: 'alpha@mk' }, 409);
      await bad({ action: 'install', id: 'nope@mk' }, 404);
      const en = (await call('POST', `${P}/plugins/preview`, { action: 'enable', id: 'beta@mk' })).json();
      expect(en.command).toBe('claude plugin enable beta@mk --scope user');
      expect(en.effect).toMatch(/hooks, MCP servers \(bsrv\), 1 skill/);
      expect(en.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect((await call('POST', `${P}/plugins/preview`, { action: 'uninstall', id: 'beta@mk' })).json().command).toBe('claude plugin uninstall beta@mk --scope user --keep-data');
      const wipe = (await call('POST', `${P}/plugins/preview`, { action: 'uninstall', id: 'beta@mk', deleteData: true })).json();
      expect(wipe.command).toBe('claude plugin uninstall beta@mk --scope user'); // "Also delete its saved data"
      expect(wipe.effect).toMatch(/deletes its saved data/);
      expect((await call('POST', `${P}/plugins/preview`, { action: 'update', id: 'alpha@mk' })).json().command).toBe('claude plugin update alpha@mk --scope user');
      expect((await call('POST', `${P}/plugins/preview`, { action: 'disable', id: 'alpha@mk' })).json().command).toBe('claude plugin disable alpha@mk --scope user');
      const inst = (await call('POST', `${P}/plugins/preview`, { action: 'install', id: 'gamma@mk' })).json();
      expect(inst.command).toBe('claude plugin install gamma@mk --scope user --json');
      expect(inst.effect).toMatch(/only ones you trust/);
      expect(R.changes().length).toBe(changes); // previews never run a change
    });

    it('a plugin that installs by running a command: shown to the owner, then run only with exactly that command accepted', async () => {
      const SHA = 'ab'.repeat(32);
      const calls: string[][] = [];
      const svc = new ClaudeConfig({
        home, inventory, bundledDescriptions,
        run: async (args) => {
          calls.push([...args]);
          const cmd = args.join(' ');
          if (cmd === 'plugin list --json') return { code: 0, stdout: JSON.stringify(LIST), stderr: '', timedOut: false };
          if (cmd === 'plugin list --available --json') return { code: 0, stdout: JSON.stringify(AVAILABLE), stderr: '', timedOut: false };
          if (args.includes('--accept-command')) return { code: 0, stdout: JSON.stringify({ ok: true, message: 'Installed gamma.' }) + '\n', stderr: '', timedOut: false };
          return { code: 1, stdout: 'Checking…\n' + JSON.stringify({ ok: false, message: 'gamma installs by running a command; nothing was run.', failureCode: 'command_source_refused', shownCommand: { command: 'npx', args: ['-y', 'gamma-setup@1.2.0'], sha256: SHA } }) + '\n', stderr: '', timedOut: false };
        },
      });
      const { token } = await svc.previewPlugin({ action: 'install', id: 'gamma@mk' }, 'sid');
      const first = await svc.applyCommand('claude-plugin', token, 'sid');
      expect(first.ok).toBe(false);
      expect(first.output).toBe('gamma installs by running a command; nothing was run.');
      expect(first.confirm).toMatchObject({ command: 'npx -y gamma-setup@1.2.0', sha256: SHA, display: `claude plugin install gamma@mk --scope user --json --accept-command ${SHA}` });
      expect(first.confirm!.effect).toMatch(/runs it only once someone accepts it/);
      const second = await svc.applyCommand('claude-plugin', first.confirm!.token, 'sid');
      expect(second).toMatchObject({ ok: true, output: 'Installed gamma.' });
      expect(calls.filter((c) => c[1] === 'install')).toEqual([
        ['plugin', 'install', 'gamma@mk', '--scope', 'user', '--json'],
        ['plugin', 'install', 'gamma@mk', '--scope', 'user', '--json', '--accept-command', SHA],
      ]);
      // The confirm token is single use and bound to the login.
      await expect(svc.applyCommand('claude-plugin', first.confirm!.token, 'sid')).rejects.toMatchObject({ statusCode: 410 });
      const again = await svc.applyCommand('claude-plugin', (await svc.previewPlugin({ action: 'install', id: 'gamma@mk' }, 'sid')).token, 'sid');
      await expect(svc.applyCommand('claude-plugin', again.confirm!.token, 'other')).rejects.toMatchObject({ statusCode: 403 });
    });

    it('apply runs exactly the previewed command once, for the login that previewed it', async () => {
      const { token } = (await call('POST', `${P}/plugins/preview`, { action: 'enable', id: 'beta@mk' })).json();
      const r = await call('POST', `${P}/plugins/apply`, { token, action: 'uninstall', id: 'alpha@mk', argv: ['mcp', 'remove'] });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ ok: true, output: 'ran: plugin enable beta@mk --scope user', command: 'claude plugin enable beta@mk --scope user' });
      expect(R.changes().at(-1)).toEqual({ args: ['plugin', 'enable', 'beta@mk', '--scope', 'user'], cwd: home });
      expect((await call('POST', `${P}/plugins/apply`, { token })).statusCode).toBe(410); // single use
      expect((await call('POST', `${P}/plugins/apply`, {})).statusCode).toBe(410);
      expect((await call('POST', `${P}/plugins/apply`, { token: 'x'.repeat(32) })).statusCode).toBe(410);
      // A plugin preview can't be applied as an MCP change, and another login can't apply it.
      const t2 = (await call('POST', `${P}/plugins/preview`, { action: 'update', id: 'alpha@mk' })).json().token;
      expect((await call('POST', `${P}/mcp/apply`, { token: t2 })).statusCode).toBe(400);
      const t3 = (await call('POST', `${P}/plugins/preview`, { action: 'update', id: 'alpha@mk' })).json().token;
      const other = t.ctx.auth.createSession();
      expect((await call('POST', `${P}/plugins/apply`, { token: t3 }, { cookie: `cw_sid=${other.id}`, csrf: other.csrf })).statusCode).toBe(403);
      expect(R.changes().filter((c) => c.args[1] === 'update')).toHaveLength(0);
    });

    it('a failed change reports ok:false with the CLI output, and the catalog is re-read afterwards', async () => {
      const avail = () => R.calls.filter((c) => c.args.includes('--available')).length;
      const n = avail();
      const failing = fakeRunner();
      const svc = new ClaudeConfig({ home, run: async (args, o) => (args[1] === 'list' ? failing.run(args, o) : { code: 1, stdout: '', stderr: `Error: token=${SECRETS.queryKey} rejected`, timedOut: false }), inventory, bundledDescriptions });
      const { token } = await svc.previewPlugin({ action: 'update', id: 'alpha@mk' }, 'sid');
      const res = await svc.applyCommand('claude-plugin', token, 'sid');
      expect(res.ok).toBe(false);
      expect(res.output).toBe(`Error: token=${MASK} rejected`);
      // the route's own service: a change clears its catalog cache
      const { token: tk } = (await call('POST', `${P}/plugins/preview`, { action: 'disable', id: 'alpha@mk' })).json();
      await call('POST', `${P}/plugins/apply`, { token: tk });
      await call('GET', `${P}/marketplace?q=gamma`);
      expect(avail()).toBe(n + 1);
    });
  });

  describe('mcp', () => {
    it('GET /mcp lists user, local and project servers with names of secrets only', async () => {
      const r = await call('GET', `${P}/mcp`);
      expect(r.statusCode).toBe(200);
      noSecrets(r.body);
      const s = r.json().servers;
      expect(s).toEqual([
        { name: 'remote', scope: 'user', type: 'http', url: `https://api.example.com/mcp/${MASK}?${MASK}`, envNames: [], headerNames: ['Authorization'], argCount: 0 },
        { name: 'local1', scope: 'user', type: 'stdio', command: 'npx', envNames: ['API_KEY'], headerNames: [], argCount: 4 },
        { name: 'loc', scope: 'local', project: proj, type: 'stdio', command: 'node', envNames: [], headerNames: [], argCount: 1 },
        { name: 'shared', scope: 'project', project: proj, type: 'sse', url: 'https://sse.example.com/events', envNames: [], headerNames: [], argCount: 0 },
      ]);
    });

    it('add (stdio): secret values shown as ••••, applied with the real values, output masked', async () => {
      const envVal = 'env-secret-value-123';
      const argVal = 'arg-secret-0123456789abcdefXYZ';
      const shapeVal = 'Zq9x8w7v6u5t4s3r2q1p0o9n'; // secret by its shape only, after an innocent flag
      const pv = await call('POST', `${P}/mcp/preview`, { op: 'add', name: 'newsrv', scope: 'user', type: 'stdio', command: 'npx', args: ['-y', 'some-mcp', '--token', argVal, '--id', shapeVal], env: { API_KEY: envVal } });
      expect(pv.statusCode).toBe(200);
      const b = pv.json();
      expect(b.command).toBe(`claude mcp add --scope user --transport stdio newsrv -e API_KEY=${MASK} -- npx -y some-mcp --token ${MASK} --id ${MASK}`);
      expect(b.effect).toMatch(/user scope/);
      expect(b.effect).toMatch(/plain text in ~\/\.claude\.json/);
      for (const v of [envVal, argVal, shapeVal]) expect(pv.body).not.toContain(v);
      const ap = await call('POST', `${P}/mcp/apply`, { token: b.token });
      expect(ap.statusCode).toBe(200);
      expect(R.changes().at(-1)).toEqual({ args: ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', 'newsrv', '-e', `API_KEY=${envVal}`, '--', 'npx', '-y', 'some-mcp', '--token', argVal, '--id', shapeVal], cwd: home });
      expect(ap.json().ok).toBe(true);
      expect(ap.json().output).toContain('ran: mcp add'); // the CLI's echo comes back, masked
      for (const v of [envVal, argVal, shapeVal]) expect(ap.body).not.toContain(v);
    });

    it('add (http, local scope) runs in the project folder; headers and URL secrets masked', async () => {
      const hdr = 'hdr-secret-value';
      const pv = (await call('POST', `${P}/mcp/preview`, { op: 'add', name: 'web', scope: 'local', project: proj, type: 'http', url: 'https://mcp.example.com/v1?apikey=QQQsecretQQQ', headers: { 'X-Api-Key': hdr } })).json();
      expect(pv.command).toContain(`'X-Api-Key: ${MASK}'`);
      expect(pv.command).toContain(`https://mcp.example.com/v1?${MASK}`);
      expect(pv.command).not.toContain('QQQsecretQQQ');
      expect(pv.cwd).toBe(proj);
      const ap = await call('POST', `${P}/mcp/apply`, { token: pv.token });
      expect(R.changes().at(-1)).toEqual({ args: ['mcp', 'add', '--scope', 'local', '--transport', 'http', 'web', 'https://mcp.example.com/v1?apikey=QQQsecretQQQ', '-H', `X-Api-Key: ${hdr}`], cwd: proj });
      expect(ap.body).not.toContain('QQQsecretQQQ');
      expect(ap.body).not.toContain(hdr);
    });

    it('remove: only servers that exist in that scope', async () => {
      const pv = (await call('POST', `${P}/mcp/preview`, { op: 'remove', name: 'loc', scope: 'local', project: proj })).json();
      expect(pv.command).toBe('claude mcp remove loc --scope local');
      await call('POST', `${P}/mcp/apply`, { token: pv.token });
      expect(R.changes().at(-1)).toEqual({ args: ['mcp', 'remove', 'loc', '--scope', 'local'], cwd: proj });
      expect((await call('POST', `${P}/mcp/preview`, { op: 'remove', name: 'remote', scope: 'user' })).json().command).toBe('claude mcp remove remote --scope user');
      expect((await call('POST', `${P}/mcp/preview`, { op: 'remove', name: 'loc', scope: 'user' })).statusCode).toBe(404);
      expect((await call('POST', `${P}/mcp/preview`, { op: 'remove', name: 'shared', scope: 'project', project: proj })).json().command).toBe('claude mcp remove shared --scope project');
    });

    it('preview refuses bad input', async () => {
      const changes = R.changes().length;
      const bad = async (body: Record<string, unknown>, code = 400) => expect((await call('POST', `${P}/mcp/preview`, body)).statusCode, JSON.stringify(body)).toBe(code);
      const base = { op: 'add', name: 'n1', scope: 'user', type: 'stdio', command: 'node' };
      await bad({ ...base, op: 'edit' });
      await bad({ ...base, name: 'bad name' });
      await bad({ ...base, name: '--scope' });
      await bad({ ...base, scope: 'global' });
      await bad({ ...base, scope: 'local' }); // no project
      await bad({ ...base, scope: 'project', project: outside }); // not a project folder
      await bad({ ...base, type: 'ws' });
      await bad({ ...base, command: '' });
      await bad({ ...base, command: '--evil' });
      await bad({ ...base, args: 'not-a-list' });
      await bad({ ...base, args: ['a\nb'] });
      await bad({ ...base, env: { 'BAD-NAME': 'x' } });
      await bad({ ...base, env: { OK: 'multi\nline' } });
      await bad({ ...base, env: 'x' });
      await bad({ ...base, headers: { 'X-A': 'b' } }); // headers are for http
      await bad({ op: 'add', name: 'n2', scope: 'user', type: 'http', url: 'ftp://x' });
      await bad({ op: 'add', name: 'n2', scope: 'user', type: 'http', url: 'https://x', env: { A: 'b' } }); // env is for stdio
      await bad({ op: 'add', name: 'n2', scope: 'user', type: 'http', url: 'https://x', headers: { 'Bad Header': 'b' } });
      await bad({ ...base, name: 'remote' }, 409); // exists already
      expect(R.changes().length).toBe(changes);
    });
  });

  describe('skills and agents', () => {
    it('GET /skills: user, claude.ai, project, plugin and bundled skills', async () => {
      const r = await call('GET', `${P}/skills`);
      expect(r.statusCode).toBe(200);
      const { skills, complete } = r.json();
      expect(complete).toBe(true);
      const by = (n: string) => skills.find((s: { name: string }) => s.name === n);
      expect(by('myskill')).toEqual({ name: 'myskill', source: 'user', origin: '~/.claude/skills', description: 'My "quoted" skill', path: path.join(home, '.claude/skills/myskill/SKILL.md'), viewable: true, editable: true });
      expect(by('anthropic-skills:xlsx')).toMatchObject({ source: 'claude.ai', editable: false, viewable: true });
      expect(by('projskill')).toMatchObject({ source: 'project', origin: proj, description: 'Project skill', editable: true, viewable: true });
      expect(by('evil')).toMatchObject({ source: 'project', editable: false, viewable: false }); // symlink out of the folder
      expect(by('beta:one')).toMatchObject({ source: 'plugin', origin: 'beta@mk', title: 'beta-one-title', enabled: false, editable: false, viewable: false });
      expect(by('simplify')).toEqual({ name: 'simplify', source: 'bundled', origin: 'Claude Code', description: 'Clean up changed code', editable: false, viewable: false });
      expect(by('gamma:extra')).toMatchObject({ source: 'plugin', origin: 'gamma' });
      expect(skills.filter((s: { name: string }) => s.name === 'myskill' || s.name === 'beta:one')).toHaveLength(2); // no duplicates
      expect(skills.some((s: { name: string }) => s.name.includes('hidden'))).toBe(false);
    });

    it('GET /agents: user, project, plugin and built-in agents (not the main conversation)', async () => {
      const { agents, complete } = (await call('GET', `${P}/agents`)).json();
      expect(complete).toBe(true);
      expect(agents.map((a: { source: string; name: string }) => `${a.source}:${a.name}`)).toEqual([
        'user:reviewer', 'project:projagent', 'plugin:beta:helper', 'built-in:general-purpose', 'built-in:Explore', 'built-in:mystery',
      ]);
      expect(agents[1]).toEqual({ name: 'projagent', source: 'project', origin: proj, description: 'Project agent', path: path.join(proj, '.claude/agents/projagent.md'), viewable: true, editable: true, model: 'opus' });
      expect(agents[2]).toMatchObject({ origin: 'beta@mk', model: 'sonnet', editable: false, viewable: false, enabled: false });
      expect(agents[3].description).toMatch(/General-purpose/);
    });

    it('without Claude Code\'s inventory the lists are marked incomplete', async () => {
      const svc = new ClaudeConfig({ home, run: fakeRunner().run, inventory: async () => null, bundledDescriptions, projects: () => [proj] });
      const s = await svc.listSkills();
      expect(s.complete).toBe(false);
      expect(s.skills.some((x) => x.source === 'bundled')).toBe(false);
      expect((await svc.listAgents()).complete).toBe(false);
    });
  });

  describe('files', () => {
    const userSkill = () => path.join(home, '.claude/skills/myskill/SKILL.md');
    const original = '---\nname: myskill\ndescription: "My \\"quoted\\" skill"\n---\nbody';
    beforeEach(() => {
      w(userSkill(), original, 0o640);
      for (const f of [userSkill() + '.bak']) fs.rmSync(f, { force: true });
    });

    it('GET /file reads skill and agent files with a hash', async () => {
      const r = await call('GET', `${P}/file?kind=skill&path=${encodeURIComponent(userSkill())}`);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ path: userSkill(), content: original, hash: sha(original), editable: true });
      const synced = path.join(home, '.claude/skills/synced/acct1/xlsx/SKILL.md');
      expect((await call('GET', `${P}/file?kind=skill&path=${encodeURIComponent(synced)}`)).json().editable).toBe(false);
      const agent = path.join(proj, '.claude/agents/projagent.md');
      expect((await call('GET', `${P}/file?kind=agent&path=${encodeURIComponent(agent)}`)).json().content).toContain('You are');
    });

    it('GET /file refuses anything outside the skills/agents folders', async () => {
      const get = async (kind: string, p: string) => (await call('GET', `${P}/file?kind=${kind}&path=${encodeURIComponent(p)}`)).statusCode;
      expect(await get('agent', userSkill())).toBe(403); // a skill is not an agent
      expect(await get('skill', path.join(outside, 'secret.md'))).toBe(403);
      expect(await get('skill', path.join(proj, '.claude/skills/evil/SKILL.md'))).toBe(403); // symlink escape
      expect(await get('skill', path.join(betaDir, 'skills/one/SKILL.md'))).toBe(403); // plugin files are not editable here
      expect(await get('agent', `${proj}/.claude/agents/../../../outside/secret.md`)).toBe(403);
      expect(await get('skill', settingsFile)).toBe(400); // not .md
      expect(await get('skill', 'relative/SKILL.md')).toBe(400);
      expect(await get('script', userSkill())).toBe(400);
      expect(await get('skill', path.join(home, '.claude/skills/missing/SKILL.md'))).toBe(404);
    });

    it('PUT /file saves with a .bak, keeps the mode, and refuses stale edits', async () => {
      const stale = await call('PUT', `${P}/file`, { kind: 'skill', path: userSkill(), content: 'new', baseHash: sha('something else') });
      expect(stale.statusCode).toBe(409);
      expect(fs.readFileSync(userSkill(), 'utf8')).toBe(original);
      const r = await call('PUT', `${P}/file`, { kind: 'skill', path: userSkill(), content: 'new content', baseHash: sha(original) });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ ok: true, hash: sha('new content'), backup: userSkill() + '.bak' });
      expect(fs.readFileSync(userSkill(), 'utf8')).toBe('new content');
      expect(fs.readFileSync(userSkill() + '.bak', 'utf8')).toBe(original);
      expect(fs.statSync(userSkill()).mode & 0o777).toBe(0o640);
      expect(fs.readdirSync(path.dirname(userSkill())).filter((f) => f.includes('.tmp'))).toEqual([]);
    });

    it('PUT /file never writes through a planted .bak symlink, and claude.ai skills are read-only', async () => {
      const target = path.join(outside, 'target.txt');
      w(target, 'do not touch');
      fs.symlinkSync(target, userSkill() + '.bak');
      const r = await call('PUT', `${P}/file`, { kind: 'skill', path: userSkill(), content: 'v2', baseHash: sha(original) });
      expect(r.statusCode).toBe(200);
      expect(fs.readFileSync(target, 'utf8')).toBe('do not touch');
      expect(fs.lstatSync(userSkill() + '.bak').isSymbolicLink()).toBe(false);
      const synced = path.join(home, '.claude/skills/synced/acct1/xlsx/SKILL.md');
      const s = fs.readFileSync(synced, 'utf8');
      expect((await call('PUT', `${P}/file`, { kind: 'skill', path: synced, content: 'x', baseHash: sha(s) })).statusCode).toBe(403);
      expect((await call('PUT', `${P}/file`, { kind: 'skill', path: userSkill(), content: 'x' })).statusCode).toBe(400); // no baseHash
      expect((await call('PUT', `${P}/file`, { kind: 'skill', path: userSkill(), content: 'x'.repeat(1024 * 1024 + 1), baseHash: sha('v2') })).statusCode).toBe(400);
    });
  });

  describe('settings', () => {
    beforeEach(() => { resetSettings(); for (const f of fs.readdirSync(path.dirname(settingsFile))) if (f.startsWith('settings.json.bak-')) fs.rmSync(path.join(path.dirname(settingsFile), f)); });
    const backups = () => fs.readdirSync(path.dirname(settingsFile)).filter((f) => f.startsWith('settings.json.bak-'));

    it('GET /settings: model, effort, permissions, hook counts and env NAMES only', async () => {
      const r = await call('GET', `${P}/settings`);
      expect(r.statusCode).toBe(200);
      noSecrets(r.body);
      const b = r.json();
      expect(b).toMatchObject({ file: settingsFile, model: 'claude-opus-5-5', effortLevel: 'xhigh', envNames: ['CODEWORKS_HOOK_TOKEN', 'OTHER'] });
      expect(b.permissions.defaultMode).toBe('auto');
      expect(b.permissions.allow).toEqual(['Bash(npm test:*)', `Bash(curl -H "Authorization: Bearer ${MASK}" *)`]);
      expect(b.permissions.deny).toEqual(['Bash(lvremove:*)']);
      expect(b.permissions.ask).toEqual([]);
      expect(b.hooks).toEqual([{ event: 'Stop', count: 2, codeworks: 1 }, { event: 'PreToolUse', count: 1, codeworks: 0 }]);
      expect(b.statusLine).toBe(`~/bin/status --api-key=${MASK}`);
    });

    it('preview shows a diff and writes nothing; apply re-reads, backs up and changes only those keys', async () => {
      const before = fs.readFileSync(settingsFile, 'utf8');
      const pv = await call('POST', `${P}/settings/preview`, { model: 'sonnet', effortLevel: 'high' });
      expect(pv.statusCode).toBe(200);
      const { diff, token, effect } = pv.json();
      expect(diff).toBe(['--- ~/.claude/settings.json', '+++ ~/.claude/settings.json (after)', '-  "model": "claude-opus-5-5"', '+  "model": "sonnet"', '-  "effortLevel": "xhigh"', '+  "effortLevel": "high"'].join('\n'));
      expect(effect).toMatch(/Start dialog/);
      expect(fs.readFileSync(settingsFile, 'utf8')).toBe(before);
      // Something else (Claude Code itself) changes another key between preview and apply: that change is kept.
      const mid = JSON.parse(before); mid.theme = 'light'; w(settingsFile, JSON.stringify(mid, null, 2) + '\n', 0o600);
      const ap = await call('POST', `${P}/settings/apply`, { token });
      expect(ap.statusCode).toBe(200);
      const backup = path.join(path.dirname(settingsFile), 'settings.json.bak-20261010-123456');
      expect(ap.json()).toEqual({ ok: true, backup });
      expect(JSON.parse(fs.readFileSync(backup, 'utf8')).theme).toBe('light');
      expect(fs.statSync(backup).mode & 0o777).toBe(0o600);
      const after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      expect(after).toEqual({ ...SETTINGS(), theme: 'light', model: 'sonnet', effortLevel: 'high' });
      expect(Object.keys(after)).toEqual(Object.keys(SETTINGS()));
      expect(after.env.CODEWORKS_HOOK_TOKEN).toBe(SECRETS.hookToken);
      expect(fs.statSync(settingsFile).mode & 0o777).toBe(0o600);
      expect((await call('POST', `${P}/settings/apply`, { token })).statusCode).toBe(410);
    });

    it("apply keeps another program's per-message hook exactly as it was", async () => {
      const lookup = { type: 'command', command: '/usr/bin/node /opt/lookup/bin/lookup-hook.js', timeout: 5 };
      const s = SETTINGS() as Record<string, unknown> & { hooks: Record<string, unknown> };
      s.hooks.UserPromptSubmit = [{ hooks: [lookup] }];
      w(settingsFile, JSON.stringify(s, null, 2) + '\n', 0o600);
      const { token } = (await call('POST', `${P}/settings/preview`, { model: 'sonnet' })).json();
      expect((await call('POST', `${P}/settings/apply`, { token })).statusCode).toBe(200);
      const after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      expect(after.hooks).toEqual(s.hooks);
      expect(after.model).toBe('sonnet');
    });

    it('null removes a key; a second backup in the same second gets its own name', async () => {
      const t1 = (await call('POST', `${P}/settings/preview`, { model: null })).json();
      expect(t1.diff.split('\n').slice(2)).toEqual(['-  "model": "claude-opus-5-5"']);
      await call('POST', `${P}/settings/apply`, { token: t1.token });
      expect('model' in JSON.parse(fs.readFileSync(settingsFile, 'utf8'))).toBe(false);
      const t2 = (await call('POST', `${P}/settings/preview`, { model: 'opus[1m]' })).json();
      expect(t2.diff.split('\n').slice(2)).toEqual(['+  "model": "opus[1m]"']);
      await call('POST', `${P}/settings/apply`, { token: t2.token });
      expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).model).toBe('opus[1m]');
      expect(backups().sort()).toEqual(['settings.json.bak-20261010-123456', 'settings.json.bak-20261010-123456-2']);
    });

    it('apply refuses when the previewed key changed meanwhile, and writes nothing', async () => {
      const { token } = (await call('POST', `${P}/settings/preview`, { effortLevel: 'low' })).json();
      const s = SETTINGS(); s.effortLevel = 'max'; w(settingsFile, JSON.stringify(s, null, 2) + '\n', 0o600);
      const r = await call('POST', `${P}/settings/apply`, { token });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/effortLevel is now "max"/);
      expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).effortLevel).toBe('max');
      expect(backups()).toEqual([]);
    });

    it('preview validates; settings tokens only work on the settings route', async () => {
      for (const body of [{}, { model: 'gpt-4' }, { model: 'opus; rm -rf' }, { model: 42 }, { effortLevel: 'ultra' }, { model: 'claude-opus-5-5', effortLevel: 'xhigh' }]) {
        expect((await call('POST', `${P}/settings/preview`, body)).statusCode, JSON.stringify(body)).toBe(400);
      }
      expect((await call('POST', `${P}/settings/preview`, { model: 'claude-sonnet-4-5-20250929' })).statusCode).toBe(200);
      const { token } = (await call('POST', `${P}/settings/preview`, { effortLevel: 'medium' })).json();
      expect((await call('POST', `${P}/plugins/apply`, { token })).statusCode).toBe(400);
      const pt = (await call('POST', `${P}/plugins/preview`, { action: 'update', id: 'alpha@mk' })).json().token;
      expect((await call('POST', `${P}/settings/apply`, { token: pt })).statusCode).toBe(400);
      expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).effortLevel).toBe('xhigh');
    });

    it('a broken settings.json is reported, never overwritten', async () => {
      w(settingsFile, '{ "model": ', 0o600);
      expect((await call('GET', `${P}/settings`)).statusCode).toBe(409);
      expect((await call('POST', `${P}/settings/preview`, { model: 'opus' })).statusCode).toBe(409);
      expect(fs.readFileSync(settingsFile, 'utf8')).toBe('{ "model": ');
    });
  });

  it('no GET response carries a secret value or account data', async () => {
    resetSettings();
    for (const u of ['plugins', 'marketplace', 'mcp', 'skills', 'agents', 'settings']) {
      const r = await call('GET', `${P}/${u}`);
      expect(r.statusCode, u).toBe(200);
      noSecrets(r.body);
    }
  });
});
