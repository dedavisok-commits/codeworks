import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ClaudeConfig, claudeRunner, MASK, maskConfig, type RunResult, type Runner } from '../src/services/control/claudeConfig.js';
import { SessionTools } from '../src/services/sessionTools.js';
import type { AccountId } from '../src/services/accounts.js';

/**
 * Tool servers kept in step on Main and claude2: a fake runner stands in for `claude` (these tests never run a real
 * `claude mcp add/remove`), and a temp home holds both accounts' .claude.json.
 */
const KEY = 'sk-' + 'test-ABCDEFGHIJKLMNOP1234567890';
const ENVV = 'envsecret-value-9999';
const HDR = 'Bearer headersecret12345';
const ARGKEY = 'argkeyABCDEFGHIJKLMNOP123456';

let tmp: string, home: string, proj: string;
const w = (f: string, s: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(s)); };

interface Call { args: string[]; cwd: string; account?: AccountId }
function fake(handler?: (c: Call) => Partial<RunResult> | undefined) {
  const calls: Call[] = [];
  const run: Runner = async (args, o) => {
    const c = { args: [...args], cwd: o.cwd, account: o.account };
    calls.push(c);
    const h = handler?.(c);
    return { code: 0, stdout: `ran: ${args.join(' ')}`, stderr: '', timedOut: false, ...h };
  };
  return { run, calls };
}
const svc = (run: Runner, second = true) => new ClaudeConfig({ home, run, projects: () => [proj], hasSecond: () => second });

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-mcpacct-')));
  home = path.join(tmp, 'home');
  proj = path.join(tmp, 'proj');
  fs.mkdirSync(proj, { recursive: true });
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  w(path.join(home, '.claude.json'), {
    oauthAccount: { emailAddress: 'secret-login@example.com' },
    mcpServers: {
      both: { command: 'node', args: ['a.js'] },
      onlymain: { type: 'stdio', command: 'npx', args: ['-y', 'pkg', '--api-key', ARGKEY], env: { API_KEY: ENVV } },
      remote: { type: 'http', url: `https://api.example.com/mcp/${KEY}?k=${KEY}`, headers: { Authorization: HDR } },
    },
    projects: { [proj]: { mcpServers: { loc: { command: 'x' } } } },
  });
  w(path.join(home, '.claude2', '.claude.json'), {
    oauthAccount: { emailAddress: 'second-login@example.com' },
    mcpServers: { both: { command: 'node', args: ['a.js'] }, onlyc2: { command: 'y' } },
  });
});

describe('the runner', () => {
  it('still refuses changes under the test runner (and never lets a test change real config)', async () => {
    const r = await claudeRunner(['mcp', 'add-json', 'x', '{}', '--scope', 'user'], { cwd: home, timeoutMs: 1000, account: '2' });
    expect(r.code).toBeNull();
    expect(r.stderr).toContain('Refused under the test runner');
  });
});

describe('listMcp: user-scope names on both accounts', () => {
  it('lists names only on each side, and nothing else from the two files', () => {
    const r = svc(fake().run).listMcp();
    expect(r.accounts).toEqual({ names: ['both', 'onlyc2', 'onlymain', 'remote'], onlyMain: ['onlymain', 'remote'], onlyClaude2: ['onlyc2'] });
    const body = JSON.stringify(r.accounts);
    for (const v of ['secret-login', 'second-login', ENVV, KEY, HDR, ARGKEY]) expect(body).not.toContain(v);
    expect(r.servers.map((s) => s.name).sort()).toEqual(['both', 'loc', 'onlymain', 'remote']); // Main's list, as before
  });
  it('is absent when claude2 does not exist', () => {
    expect(svc(fake().run, false).listMcp().accounts).toBeUndefined();
  });
  it('a missing claude2 file counts as no servers there', () => {
    fs.rmSync(path.join(home, '.claude2', '.claude.json'));
    expect(svc(fake().run).listMcp().accounts?.onlyMain).toEqual(['both', 'onlymain', 'remote']);
  });
});

describe('add and remove reach both accounts', () => {
  it('a user-scope remove runs on Main then claude2, and says so', async () => {
    const f = fake();
    const s = svc(f.run);
    const pv = s.previewMcp({ op: 'remove', name: 'both', scope: 'user' }, 'sid');
    expect(pv.effect).toContain('both Claude accounts');
    expect(f.calls).toHaveLength(0); // a preview runs nothing
    const r = await s.applyCommand('claude-mcp', pv.token, 'sid');
    expect(f.calls.map((c) => [c.account, c.args])).toEqual([['1', ['mcp', 'remove', 'both', '--scope', 'user']], ['2', ['mcp', 'remove', 'both', '--scope', 'user']]]);
    expect(r.ok).toBe(true);
    expect(r.output).toBe('Main: ran: mcp remove both --scope user\nclaude2: ran: mcp remove both --scope user');
  });

  it('a local-scope add runs on both too, with the project folder; output is masked', async () => {
    const f = fake();
    const s = svc(f.run);
    const pv = s.previewMcp({ op: 'add', name: 'newsrv', scope: 'local', project: proj, type: 'stdio', command: 'npx', args: ['--token', ARGKEY], env: { API_KEY: ENVV } }, 'sid');
    expect(pv.effect).toContain('both Claude accounts');
    expect(pv.command).not.toContain(ENVV);
    const r = await s.applyCommand('claude-mcp', pv.token, 'sid');
    expect(f.calls.map((c) => [c.account, c.cwd])).toEqual([['1', proj], ['2', proj]]);
    expect(r.output).toContain('Main: ');
    expect(r.output).toContain('claude2: ');
    expect(r.output).not.toContain(ENVV);
    expect(r.output).not.toContain(ARGKEY);
  });

  it('project scope runs once, on Main, as before', async () => {
    const f = fake();
    const s = svc(f.run);
    const pv = s.previewMcp({ op: 'add', name: 'p', scope: 'project', project: proj, type: 'http', url: 'https://x.example.com/mcp' }, 'sid');
    expect(pv.effect).not.toContain('both Claude accounts');
    const r = await s.applyCommand('claude-mcp', pv.token, 'sid');
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].account).toBe('1');
    expect(r.output).toBe('ran: mcp add --scope project --transport http p https://x.example.com/mcp'); // no "Main:" prefix
  });

  it('with no second account, a user-scope change runs once on Main', async () => {
    const f = fake();
    const s = svc(f.run, false);
    const pv = s.previewMcp({ op: 'remove', name: 'both', scope: 'user' }, 'sid');
    expect(pv.effect).not.toContain('both Claude accounts');
    await s.applyCommand('claude-mcp', pv.token, 'sid');
    expect(f.calls).toHaveLength(1);
  });

  it('a remove that finds nothing on claude2, or an add that finds it already there, is fine', async () => {
    const f = fake((c) => (c.account === '2' ? { code: 1, stdout: '', stderr: 'No MCP server named "both" in user scope' } : undefined));
    const s = svc(f.run);
    const r = await s.applyCommand('claude-mcp', s.previewMcp({ op: 'remove', name: 'both', scope: 'user' }, 'sid').token, 'sid');
    expect(r.ok).toBe(true);
    expect(r.output).toContain('claude2: already so on claude2');

    const f2 = fake((c) => (c.account === '2' ? { code: 1, stdout: '', stderr: 'MCP server fresh already exists in user config' } : undefined));
    const s2 = svc(f2.run);
    const r2 = await s2.applyCommand('claude-mcp', s2.previewMcp({ op: 'add', name: 'fresh', scope: 'user', type: 'http', url: 'https://f.example.com/mcp' }, 'sid').token, 'sid');
    expect(r2.ok).toBe(true);
    expect(r2.output).toContain('claude2: already so on claude2');
  });

  it('any other claude2 failure, or a Main failure, makes it not ok; and the wrong "already" message does not count', async () => {
    const s1 = svc(fake((c) => (c.account === '2' ? { code: 1, stdout: '', stderr: 'disk full' } : undefined)).run);
    const r1 = await s1.applyCommand('claude-mcp', s1.previewMcp({ op: 'remove', name: 'both', scope: 'user' }, 'sid').token, 'sid');
    expect(r1.ok).toBe(false);
    expect(r1.output).toContain('claude2: disk full');
    const s2 = svc(fake((c) => (c.account === '1' ? { code: 1, stderr: 'No MCP server named "both" in user scope' } : undefined)).run);
    const r2 = await s2.applyCommand('claude-mcp', s2.previewMcp({ op: 'remove', name: 'both', scope: 'user' }, 'sid').token, 'sid');
    expect(r2.ok).toBe(false); // "already so" is only for claude2
    const s3 = svc(fake((c) => (c.account === '2' ? { code: 1, stderr: 'MCP server both already exists' } : undefined)).run);
    const r3 = await s3.applyCommand('claude-mcp', s3.previewMcp({ op: 'remove', name: 'both', scope: 'user' }, 'sid').token, 'sid');
    expect(r3.ok).toBe(false); // a remove isn't "already so" because something exists
  });
});

describe('Copy to the other account', () => {
  it('copies a Main-only server to claude2 with add-json run on claude2, secrets hidden in the shown command and output', async () => {
    const f = fake((c) => ({ stdout: `Added ${c.args[2]} ${c.args[3]}` })); // the CLI echoing the JSON back is the worst case
    const s = svc(f.run);
    const pv = s.previewMcp({ op: 'copy', name: 'onlymain', to: '2' }, 'sid');
    expect(pv.command.startsWith('claude mcp add-json onlymain ')).toBe(true);
    expect(pv.command).toContain('--scope user');
    for (const v of [ENVV, ARGKEY]) expect(pv.command).not.toContain(v);
    expect(pv.command).toContain(MASK);
    expect(pv.effect).toContain('from Main to claude2');
    expect(f.calls).toHaveLength(0);
    const r = await s.applyCommand('claude-mcp', pv.token, 'sid');
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].account).toBe('2');
    expect(f.calls[0].args.slice(0, 3)).toEqual(['mcp', 'add-json', 'onlymain']);
    expect(JSON.parse(f.calls[0].args[3])).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'pkg', '--api-key', ARGKEY], env: { API_KEY: ENVV } }); // the real values run
    expect(f.calls[0].args.slice(4)).toEqual(['--scope', 'user']);
    expect(r.ok).toBe(true);
    expect(r.output.startsWith('claude2: ')).toBe(true);
    for (const v of [ENVV, ARGKEY]) expect(r.output).not.toContain(v);
  });

  it('hides an http server\'s header values and key-looking address parts', async () => {
    const f = fake((c) => ({ stdout: c.args[3] }));
    const s = svc(f.run);
    const pv = s.previewMcp({ op: 'copy', name: 'remote', to: '2' }, 'sid');
    const r = await s.applyCommand('claude-mcp', pv.token, 'sid');
    for (const v of [KEY, HDR, 'headersecret12345']) { expect(pv.command).not.toContain(v); expect(r.output).not.toContain(v); }
    expect(pv.command).toContain('api.example.com');
  });

  it('copies the other way (claude2 to Main) and runs on Main', async () => {
    const f = fake();
    const s = svc(f.run);
    const pv = s.previewMcp({ op: 'copy', name: 'onlyc2', to: '1' }, 'sid');
    expect(pv.effect).toContain('from claude2 to Main');
    const r = await s.applyCommand('claude-mcp', pv.token, 'sid');
    expect(f.calls.map((c) => c.account)).toEqual(['1']);
    expect(r.output.startsWith('Main: ')).toBe(true);
  });

  it('refuses when the server is missing at the source, already at the target, the name is bad, or there is no second account', () => {
    const s = svc(fake().run);
    const code = (b: Record<string, unknown>, sv = s) => { try { sv.previewMcp({ op: 'copy', ...b }, 'sid'); return 200; } catch (e) { return (e as { statusCode?: number }).statusCode; } };
    expect(code({ name: 'nope', to: '2' })).toBe(404);
    expect(code({ name: 'onlyc2', to: '2' })).toBe(404); // it is not on Main
    expect(code({ name: 'both', to: '2' })).toBe(409);
    expect(code({ name: 'bad name', to: '2' })).toBe(400);
    expect(code({ name: 'onlymain', to: '3' })).toBe(400);
    expect(code({ name: 'onlymain', to: '2' }, svc(fake().run, false))).toBe(400);
  });
});

describe('maskConfig', () => {
  it('hides env/header values, secret-looking arguments and address parts, and reports them', () => {
    const secrets: string[] = [];
    const out = maskConfig({ type: 'stdio', command: 'npx', args: ['-y', '--token', 'abc', 'abc'], env: { A: 'plainvalue' }, url: `https://u:pw@h.example.com/${KEY}?q=1`, note: 'hello' }, secrets) as Record<string, unknown>;
    expect(out.args).toEqual(['-y', '--token', MASK, 'abc']);
    expect(out.env).toEqual({ A: MASK });
    expect(out.url).toBe(`https://h.example.com/${MASK}?${MASK}`);
    expect(out.note).toBe('hello');
    expect(secrets).toEqual(expect.arrayContaining(['plainvalue', 'abc', 'pw', KEY]));
  });
});

describe('a session\'s connector settings come from its own account', () => {
  it('Main reads ~/.claude.json, claude2 reads ~/.claude2/.claude.json', () => {
    const t = new SessionTools(home);
    const names = (a?: AccountId) => t.report(null, proj, a).servers.map((x) => x.name).sort();
    expect(names()).toEqual(['both', 'loc', 'onlymain', 'remote']);
    expect(names('1')).toEqual(names());
    expect(names('2')).toEqual(['both', 'onlyc2']);
  });
});
