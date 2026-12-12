import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SANDBOX_CONFIG, credentialsFile, evalSandboxArgs, evalSandboxCommand } from '../src/services/mods/evalSandbox.js';
import { hasSandbox } from '../src/lib/commandRunner.js';

// The behaviour test's sandbox (a security follow-up): the mod's hooks run as programs, so
// `claude plugin eval` runs inside bubblewrap with the network shared and nothing of the box but /usr, a few /etc files, Claude
// Code's program, the test's scratch folder and the login file (read-only). No real claude runs here: a stand-in script does.

let root: string;
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwevalsb-'))); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const spec = (over: Partial<Parameters<typeof evalSandboxArgs>[0]> = {}) => ({
  exe: path.join(root, 'prog', 'claude'), mount: path.join(root, 'prog'), work: path.join(root, 'work'), cwd: path.join(root, 'work', 'cwd'),
  credentials: path.join(root, 'cfg', '.credentials.json'), args: ['plugin', 'eval', 'x'], ...over,
});

describe('evalSandboxArgs', () => {
  it('shares the network, unshares the rest, shows the scratch folder writable and the login read-only, and no real home', () => {
    const a = evalSandboxArgs(spec()) as string[];
    expect(Array.isArray(a)).toBe(true);
    expect(a.slice(0, 4)).toEqual(['--unshare-all', '--share-net', '--die-with-parent', '--new-session']);
    const pairs = (flag: string) => a.flatMap((x, i) => (x === flag ? [`${a[i + 1]} -> ${a[i + 2]}`] : []));
    expect(pairs('--bind')).toEqual([`${root}/work -> ${root}/work`]);
    expect(pairs('--ro-bind')).toContain(`${root}/cfg/.credentials.json -> ${SANDBOX_CONFIG}/.credentials.json`);
    expect(a.join(' ')).not.toContain(os.homedir() + '/');
    expect(a).toContain('--clearenv');
    const env = a.flatMap((x, i) => (x === '--setenv' ? [a[i + 1]] : []));
    expect(env.sort()).toEqual(['CLAUDE_CONFIG_DIR', 'ENABLE_CLAUDEAI_MCP_SERVERS', 'HOME', 'LANG', 'PATH', 'TMPDIR']);
    // No user MCP server or claude.ai connector reaches a test (lib/evalHold.ts): connectors off, settings only in the memory folder.
    expect(a[a.indexOf('ENABLE_CLAUDEAI_MCP_SERVERS') + 1]).toBe('false');
    expect(a[a.indexOf('CLAUDE_CONFIG_DIR') + 1]).toBe(SANDBOX_CONFIG);
    expect(pairs('--ro-bind').filter((x) => x.includes(SANDBOX_CONFIG))).toEqual([`${root}/cfg/.credentials.json -> ${SANDBOX_CONFIG}/.credentials.json`]);
    expect(a.slice(a.indexOf('--') + 1)).toEqual([`${root}/prog/claude`, 'plugin', 'eval', 'x']);
  });
  it('refuses a working folder outside the scratch folder, a program outside its folder, and a path with a newline', () => {
    expect(evalSandboxArgs(spec({ cwd: '/etc' }))).toMatchObject({ problem: expect.stringMatching(/not inside its scratch/) });
    expect(evalSandboxArgs(spec({ exe: '/usr/bin/env' }))).toMatchObject({ problem: expect.stringMatching(/program/) });
    expect(evalSandboxArgs(spec({ work: `${root}/w\nx` }))).toMatchObject({ problem: expect.stringMatching(/plain path/) });
  });
  it('no bubblewrap means no test (fail closed)', () => {
    expect(evalSandboxCommand(spec(), false)).toMatchObject({ problem: expect.stringMatching(/bubblewrap/) });
  });
  it('the login file is the account folder\'s .credentials.json, and never a link', () => {
    const cfg = path.join(root, 'cfg'); fs.mkdirSync(cfg);
    expect(credentialsFile({ CLAUDE_CONFIG_DIR: cfg }, root)).toBeNull();
    fs.writeFileSync(path.join(cfg, '.credentials.json'), '{}');
    expect(credentialsFile({ CLAUDE_CONFIG_DIR: cfg }, root)).toBe(path.join(cfg, '.credentials.json'));
    const other = path.join(root, 'h', '.claude'); fs.mkdirSync(other, { recursive: true });
    fs.symlinkSync(path.join(cfg, '.credentials.json'), path.join(other, '.credentials.json'));
    expect(credentialsFile({}, path.join(root, 'h'))).toBeNull();
  });
});

describe.skipIf(!hasSandbox())('inside the real bubblewrap, with a stand-in program', () => {
  it('writes only in the scratch folder, reads the login but cannot change it, and sees nothing else of the box', () => {
    const prog = path.join(root, 'prog'); fs.mkdirSync(prog);
    const work = path.join(root, 'work'); fs.mkdirSync(path.join(work, 'cwd'), { recursive: true });
    const cfg = path.join(root, 'cfg'); fs.mkdirSync(cfg); fs.writeFileSync(path.join(cfg, '.credentials.json'), 'LOGIN');
    const secret = path.join(root, 'elsewhere.txt'); fs.writeFileSync(secret, 'PRIVATE');
    const exe = path.join(prog, 'claude');
    fs.writeFileSync(exe, [
      '#!/bin/sh',
      `cat "${SANDBOX_CONFIG}/.credentials.json" > "${work}/login-seen"`,
      `echo x >> "${SANDBOX_CONFIG}/.credentials.json" 2>/dev/null && echo yes > "${work}/login-changed"`,
      `cat "${secret}" > "${work}/secret-seen" 2>/dev/null`,
      `ls "${os.homedir()}" > "${work}/home-seen" 2>/dev/null`,
      `env > "${work}/env"`,
      'pwd > cwd-seen',
      '',
    ].join('\n'), { mode: 0o755 });
    const c = evalSandboxCommand({ exe, mount: prog, work, cwd: path.join(work, 'cwd'), credentials: path.join(cfg, '.credentials.json'), args: [] });
    expect(Array.isArray(c)).toBe(true);
    const [cmd, argv] = c as [string, string[]];
    const r = spawnSync(cmd, argv, { env: { PATH: '/usr/bin:/bin', SOME_KEY: 'nope' }, timeout: 20_000 });
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(work, 'login-seen'), 'utf8')).toBe('LOGIN');
    expect(fs.existsSync(path.join(work, 'login-changed'))).toBe(false);
    expect(fs.readFileSync(path.join(cfg, '.credentials.json'), 'utf8')).toBe('LOGIN');
    expect(fs.readFileSync(path.join(work, 'secret-seen'), 'utf8')).toBe('');
    expect(fs.readFileSync(path.join(work, 'home-seen'), 'utf8')).toBe('');
    expect(fs.readFileSync(path.join(work, 'env'), 'utf8')).not.toMatch(/SOME_KEY|CODEWORKS_/);
    expect(fs.readFileSync(path.join(work, 'cwd', 'cwd-seen'), 'utf8').trim()).toBe(path.join(work, 'cwd'));
  });

  it('defaultRunClaude with a sandbox runs the stand-in inside it and settles', async () => {
    const { defaultRunClaude } = await import('../src/services/mods/index.js');
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
    const work = path.join(root, 'work'); fs.mkdirSync(path.join(work, 'cwd'), { recursive: true });
    const secret = path.join(root, 'elsewhere.txt'); fs.writeFileSync(secret, 'PRIVATE');
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "$@" > "${work}/args"\ncat "${secret}" > "${work}/secret-seen" 2>/dev/null\nexit 3\n`, { mode: 0o755 });
    const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
    try {
      const r = await defaultRunClaude(['plugin', 'eval'], { cwd: path.join(work, 'cwd'), timeoutMs: 20_000, sandbox: { work, credentials: null } });
      expect(r.code).toBe(3);
      expect(r.leftover).toBeUndefined();
      expect(fs.readFileSync(path.join(work, 'args'), 'utf8').trim()).toBe('plugin eval');
      expect(fs.readFileSync(path.join(work, 'secret-seen'), 'utf8')).toBe('');
    } finally { process.env.PATH = was; }
  });
});
