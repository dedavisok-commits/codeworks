import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, STATE_DIR } from '../src/config.js';
import { KILL_GRACE_MS, KeyedRuns, LIMITS, OutputCap, SCRATCH_BYTES, hasPrlimit, hasSandbox, sandboxCommand, setSandboxForTests, runCommand as runIt, runnerEnv, sandboxArgs, type RunSpec } from '../src/lib/commandRunner.js';

// The shared command runner (8, 44 and 93 reuse it): timeout, capped output, the whole process group killed, a
// cleaned environment, one run per key.
const here = fs.mkdtempSync(path.join(os.tmpdir(), 'cwrun-'));
afterAll(() => { fs.rmSync(here, { recursive: true, force: true }); });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Without bubblewrap unless a test asks for it: the first tests are about the runner itself. */
const runCommand = (spec: RunSpec, opts?: Parameters<typeof runIt>[1]) => runIt({ sandbox: 'off', ...spec }, opts);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('runCommand', () => {
  it('reports success, failure and the exit code, with the output in order', async () => {
    const ok = await runCommand({ command: 'echo one; echo two 1>&2; echo three', cwd: here, timeoutMs: 10_000 });
    expect(ok).toMatchObject({ ok: true, exitCode: 0, timedOut: false, cancelled: false, truncated: false });
    // stdout and stderr are two pipes: all of it is there, each stream in its own order
    expect(ok.output.split(/\s+/).filter(Boolean).sort()).toEqual(['one', 'three', 'two']);
    expect(ok.output.indexOf('one')).toBeLessThan(ok.output.indexOf('three'));
    const bad = await runCommand({ command: 'echo nope; exit 3', cwd: here, timeoutMs: 10_000 });
    expect(bad).toMatchObject({ ok: false, exitCode: 3 });
    expect(bad.output).toContain('nope');
  });

  it('answers a command that cannot start instead of throwing', async () => {
    const r = await runCommand({ command: 'true', cwd: path.join(here, 'no-such-folder'), timeoutMs: 10_000 });
    expect(r.ok).toBe(false);
    expect(r.spawnError || r.exitCode !== 0).toBeTruthy();
  });

  it('keeps the start and the end of long output, and says what was left out', async () => {
    const r = await runCommand({ command: 'echo START; head -c 300000 /dev/zero | tr "\\0" x; echo; echo END', cwd: here, timeoutMs: 10_000, maxOutputBytes: 4096 });
    expect(r.truncated).toBe(true);
    expect(r.totalBytes).toBeGreaterThan(300_000);
    expect(r.output).toContain('START');
    expect(r.output).toContain('END');
    expect(r.output).toMatch(/bytes left out/);
    expect(r.output.length).toBeLessThan(5000);
  });

  it('kills the whole process group at the timeout, children included', async () => {
    const pidFile = path.join(here, 'child.pid');
    const t0 = Date.now();
    const r = await runCommand({ command: `sleep 60 & echo $! > ${pidFile}; wait`, cwd: here, timeoutMs: 1000 });
    expect(r.timedOut).toBe(true);
    expect(r.ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000 + KILL_GRACE_MS + 2000);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    await sleep(200);
    expect(alive(pid)).toBe(false);
  });

  it('kills what a finished command left running', async () => {
    const pidFile = path.join(here, 'left.pid');
    const r = await runCommand({ command: `(sleep 60 >/dev/null 2>&1 & echo $! > ${pidFile}); echo done`, cwd: here, timeoutMs: 10_000 });
    expect(r.ok).toBe(true);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    await sleep(200);
    expect(alive(pid)).toBe(false);
  });

  it('stops when its signal aborts', async () => {
    const ac = new AbortController();
    const p = runCommand({ command: 'sleep 60', cwd: here, timeoutMs: 60_000 }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 150);
    const r = await p;
    expect(r).toMatchObject({ cancelled: true, ok: false });
    expect((await runCommand({ command: 'echo hi', cwd: here, timeoutMs: 5000 }, { signal: ac.signal })).cancelled).toBe(true);
  });

  it('a command that ended by itself is never "timed out", even when it left something holding its output open', async () => {
    const t0 = Date.now();
    const r = await runCommand({ command: '(sleep 30 &) ; echo finished', cwd: here, timeoutMs: 3000 });
    expect(r).toMatchObject({ ok: true, timedOut: false, exitCode: 0 });
    expect(r.output).toContain('finished');
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('gives no input: a command that reads stdin ends at once', async () => {
    const r = await runCommand({ command: 'cat; echo after', cwd: here, timeoutMs: 5000 });
    expect(r.ok).toBe(true);
    expect(r.output).toContain('after');
  });

  it('runs with a scrubbed environment: no CodeWorks keys or tokens, HOME and TMPDIR are a scratch folder that is removed after', async () => {
    process.env.CODEWORKS_HOOK_TOKEN = 'secret-1';
    process.env.ANTHROPIC_API_KEY = 'secret-2';
    process.env.MY_SERVICE_TOKEN = 'secret-3';
    try {
      const r = await runCommand({ command: 'env; echo scratch=$HOME; touch $HOME/mark', cwd: here, timeoutMs: 5000, env: { WANTED: 'yes', MY_API_KEY: 'secret-4', DATAPATH: `${DATA_DIR}/x`, STATEPATH: STATE_DIR } });
      expect(r.output).not.toMatch(/secret-[1234]/);
      expect(r.output).not.toContain(DATA_DIR);
      expect(r.output).not.toContain(STATE_DIR);
      expect(r.output).toMatch(/^PATH=\/usr\/local\/bin:\/usr\/bin:\/bin$/m);
      expect(r.output).toMatch(/^TERM=dumb$/m);
      expect(r.output).toMatch(/^CI=1$/m);
      expect(r.output).toMatch(/^WANTED=yes$/m);
      const scratch = /^scratch=(.+)$/m.exec(r.output)![1];
      expect(scratch).toMatch(/\/cw-run-/);
      expect(scratch).not.toBe(process.env.HOME);
      expect(fs.existsSync(scratch)).toBe(false);
    } finally { delete process.env.CODEWORKS_HOOK_TOKEN; delete process.env.ANTHROPIC_API_KEY; delete process.env.MY_SERVICE_TOKEN; }
  });

  it('refuses to run when the temp folder is inside CodeWorks\' data folder', async () => {
    const was = process.env.TMPDIR;
    fs.mkdirSync(path.join(DATA_DIR, 'tmp-probe'), { recursive: true });
    process.env.TMPDIR = path.join(DATA_DIR, 'tmp-probe');
    try {
      const r = await runCommand({ command: 'echo hi', cwd: here, timeoutMs: 5000 });
      expect(r.ok).toBe(false);
      expect(r.spawnError).toMatch(/inside CodeWorks' own data/);
    } finally { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was; fs.rmSync(path.join(DATA_DIR, 'tmp-probe'), { recursive: true, force: true }); }
  });

  it('runnerEnv keeps only what it sets, plus the caller\'s extras that are not secrets', () => {
    const e = runnerEnv('/scratch/x', { MINE: '1', GITHUB_TOKEN: 't', AWS_REGION: 'r', 'bad name': 'x', SESSION_COOKIE: 'c' });
    expect(e).toMatchObject({ PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/scratch/x', TMPDIR: '/scratch/x', MINE: '1', CI: '1', LANG: 'C.UTF-8' });
    expect(Object.keys(e).sort()).toEqual(['CI', 'HOME', 'LANG', 'MINE', 'NO_COLOR', 'PATH', 'TERM', 'TMPDIR']);
  });
});

describe.skipIf(!hasSandbox())('under bubblewrap', () => {
  const box = (command: string, extra: Partial<RunSpec> = {}) => runIt({ command, cwd: here, timeoutMs: 15_000, sandbox: 'require', ...extra });

  it('runs the command, says so, and shows it nothing of the box: no home folder, no /data, no network', async () => {
    const r = await box('echo inside; ls /home /data 2>&1 | head -3; id -u; (exec 3<>/dev/tcp/1.1.1.1/53) 2>&1 | head -1; echo done');
    expect(r.sandboxed).toBe(true);
    expect(r.ok).toBe(true);
    expect(r.output).toContain('inside');
    expect(r.output).toMatch(/cannot access '\/home'/);
    expect(r.output).toMatch(/cannot access '\/data'/);
    expect(r.output).toMatch(/Network is unreachable|Connection refused|No route|Invalid argument|Operation not permitted/);
  });

  it('the project is read-only unless the caller says writable; the scratch folder is HOME and is writable', async () => {
    const ro = await box('touch ./probe 2>&1; echo "rc=$?"; touch $HOME/ok && echo home-writable; touch /tmp/t && echo tmp-writable');
    expect(ro.output).toMatch(/Read-only file system/);
    expect(ro.output).toContain('home-writable');
    expect(ro.output).toContain('tmp-writable');
    expect(fs.existsSync(path.join(here, 'probe'))).toBe(false);
    const rw = await box('touch ./probe2 && echo wrote', { writable: true });
    expect(rw.output).toContain('wrote');
    expect(fs.existsSync(path.join(here, 'probe2'))).toBe(true);
  });

  it('shows the scrubbed environment only, and the same cleaned PATH', async () => {
    process.env.CODEWORKS_HOOK_TOKEN = 'secret-1';
    try {
      const r = await box('env', { env: { WANTED: 'yes' } });
      expect(r.output).not.toMatch(/secret-1|CODEWORKS|HOOK_TOKEN/);
      expect(r.output).toMatch(/^HOME=\/scratch$/m);
      expect(r.output).toMatch(/^WANTED=yes$/m);
      expect(r.output).toMatch(/^CI=1$/m);
    } finally { delete process.env.CODEWORKS_HOOK_TOKEN; }
  });

  it('the timeout still ends it, children included', async () => {
    const t0 = Date.now();
    const r = await box('sleep 61.337 & wait', { timeoutMs: 1000 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1000 + KILL_GRACE_MS + 3000);
    await sleep(300);
    const alive = (await runCommand({ command: 'pgrep -f "[s]leep 61.337" | wc -l', cwd: here, timeoutMs: 5000 })).output.trim();
    expect(Number(alive)).toBe(0);
  });

  it('never binds a folder of CodeWorks\' own, and \'require\' without bubblewrap would refuse', () => {
    const args = sandboxArgs({ command: 'x', cwd: here, readOnly: [DATA_DIR, `${STATE_DIR}/sub`, '/opt'] }, {});
    expect(args.join(' ')).not.toContain(DATA_DIR);
    expect(args.join(' ')).not.toContain(STATE_DIR);
    expect(args.join(' ')).toContain('--ro-bind-try /opt /opt');
    expect(args).toContain('--unshare-all');
  });
});

describe('without bubblewrap', () => {
  it('"require" refuses to run (a start failure), "auto" runs unconfined and says so, "off" never confines', async () => {
    setSandboxForTests(false);
    try {
      const req = await runIt({ command: 'echo hi', cwd: here, timeoutMs: 5000, sandbox: 'require' });
      expect(req.ok).toBe(false);
      expect(req.spawnError).toMatch(/bubblewrap is not installed/);
      const auto = await runIt({ command: 'echo hi', cwd: here, timeoutMs: 5000 });
      expect(auto).toMatchObject({ ok: true, sandboxed: false });
    } finally { setSandboxForTests(null); }
  });
});

describe('OutputCap', () => {
  it('keeps everything under the cap', () => {
    const c = new OutputCap(4096);
    c.add(Buffer.from('hello ')); c.add(Buffer.from('world'));
    expect(c.result()).toEqual({ output: 'hello world', truncated: false });
  });
});

describe('KeyedRuns', () => {
  it('joins a second request for a key that is running, and forgets a run when it ends', async () => {
    const runs = new KeyedRuns<string>();
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const a = runs.start('p', async () => { started++; await gate; return 'one'; });
    const b = runs.start('p', async () => { started++; return 'two'; });
    expect(a.joined).toBe(false);
    expect(b.joined).toBe(true);
    expect(b.run).toBe(a.run);
    expect(runs.byId(a.run.id)).toBe(a.run);
    const other = runs.start('q', async () => 'q');
    expect(other.joined).toBe(false);
    release();
    expect(await a.run.done).toBe('one');
    expect(started).toBe(1);
    await other.run.done;
    expect(runs.size).toBe(0);
    expect(runs.start('p', async () => 'again').joined).toBe(false);
  });

  it('cancel aborts the run\'s signal, and a run that throws does not stay', async () => {
    const runs = new KeyedRuns<string>();
    const r = runs.start('p', (signal) => new Promise<string>((res) => signal.addEventListener('abort', () => res('stopped'))));
    await sleep(10); // the work has started and is listening
    expect(runs.cancel('p')).toBe(true);
    expect(await r.run.done).toBe('stopped');
    expect(runs.cancel('p')).toBe(false);
    const bad = runs.start('x', async () => { throw new Error('boom'); });
    await expect(bad.run.done).rejects.toThrow('boom');
    expect(runs.current('x')).toBeUndefined();
  });
});

describe.skipIf(!hasSandbox())('the confined run\'s limits and failures', () => {
  const box = (command: string, extra: Partial<RunSpec> = {}) => runIt({ command, cwd: here, timeoutMs: 15_000, sandbox: 'require', ...extra });

  it('HOME and /tmp are memory folders of limited size, and nothing is made on this box', async () => {
    const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('cw-run-')).length;
    const r = await box('df -k /tmp /scratch | tail -2; dd if=/dev/zero of=$HOME/a bs=1M count=200 2>&1 | tail -1; dd if=/dev/zero of=$HOME/b bs=1M count=100 2>&1 | tail -2');
    const sizes = [...r.output.matchAll(/^\S+\s+(\d+)\s/gm)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThanOrEqual(2);
    for (const k of sizes) expect(k).toBeLessThanOrEqual(SCRATCH_BYTES / 1024);
    expect(r.output).toMatch(/No space left on device/);
    expect(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('cw-run-')).length).toBe(before);
  });

  it.skipIf(!hasPrlimit())('one file cannot be bigger than the limit, and runs under prlimit: processes, address space and file size are limited', async () => {
    const [cmd, args] = sandboxCommand({ command: 'x', cwd: here }, {});
    expect(LIMITS.nproc).toBeGreaterThanOrEqual(8192);
    expect(cmd).toBe('prlimit');
    expect(args.slice(0, 3)).toEqual([`--nproc=${LIMITS.nproc}`, `--as=${LIMITS.addressSpace}`, `--fsize=${LIMITS.fileSize}`]);
    const big = await box('dd if=/dev/zero of=/tmp/x bs=1M count=300 2>&1; echo rc=$?');
    expect(big.output).toMatch(/File size limit exceeded|rc=(?!0)/);
    const r = await box('ulimit -u; ulimit -v; ulimit -f; node -e "console.log(2+2)"');
    expect(r.output).toMatch(new RegExp(`^${LIMITS.nproc}$`, 'm'));
    expect(r.output).toMatch(new RegExp(`^${LIMITS.addressSpace / 1024}$`, 'm'));
    expect(r.output.trim().endsWith('4')).toBe(true); // node still runs inside the limits
  });

  it('keeps .git/hooks, .git/config, .claude and .codeworks read-only even when the project is writable', async () => {
    for (const d of ['.git/hooks', '.claude', '.codeworks']) fs.mkdirSync(path.join(here, d), { recursive: true });
    fs.writeFileSync(path.join(here, '.git', 'config'), '[core]\n');
    const r = await box('touch ./ok && echo ok-written; touch .git/hooks/post-commit 2>&1; echo >> .git/config 2>&1; touch .claude/x 2>&1; touch .codeworks/x 2>&1', { writable: true });
    expect(r.output).toContain('ok-written');
    expect((r.output.match(/Read-only file system/g) ?? []).length).toBe(4);
    expect(fs.existsSync(path.join(here, '.git/hooks/post-commit'))).toBe(false);
    expect(fs.readFileSync(path.join(here, '.git', 'config'), 'utf8')).toBe('[core]\n');
  });

  it('the whole .git, and every protected path that is not there yet, is bound read-only: nothing can be planted in them', async () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'cwrun-proj-'));
    try {
      fs.mkdirSync(path.join(proj, '.git', 'modules', 'sub'), { recursive: true });
      fs.writeFileSync(path.join(proj, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      const r = await box('echo planted > .git/hooks/pre-commit 2>&1; mkdir -p .git/modules/sub/hooks 2>&1; mkdir .git/worktrees 2>&1; echo x >> .git/config 2>&1; mkdir -p .claude/hooks 2>&1; echo y > .codeworks/f 2>&1; echo z > .vscode/tasks.json 2>&1; echo a > .husky/pre-commit 2>&1; echo b > .envrc 2>&1; touch ok-file && echo wrote-ok', { cwd: proj, writable: true });
      expect(r.spawnError).toBeUndefined();
      expect(r.output).toContain('wrote-ok');
      expect((r.output.match(/Read-only file system/g) ?? []).length).toBe(8);
      for (const f of ['.git/hooks', '.git/modules/sub/hooks', '.git/worktrees', '.codeworks/f', '.vscode/tasks.json', '.husky/pre-commit', '.claude/hooks']) expect(fs.existsSync(path.join(proj, f)), f).toBe(false);
      // what the run made empty to protect is taken away again; what was there stays
      expect(fs.existsSync(path.join(proj, '.claude'))).toBe(false);
      expect(fs.existsSync(path.join(proj, '.envrc'))).toBe(false);
      expect(fs.readFileSync(path.join(proj, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
      // a project with no .git gets an empty read-only one for the run: no repository can be made meanwhile
      const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'cwrun-plain-'));
      try {
        const p = await box('git init -q . 2>&1 | head -2; mkdir .git/hooks 2>&1; echo planted > .git/x 2>&1; echo ok', { cwd: plain, writable: true });
        expect(p.output).toMatch(/Read-only file system|cannot|fatal|error/i);
        expect(p.output).toContain('ok');
        expect(fs.existsSync(path.join(plain, '.git'))).toBe(false);
      } finally { fs.rmSync(plain, { recursive: true, force: true }); }
      // a protected path that is a link, or a linked worktree's .git file: the run does not start
      fs.rmSync(path.join(proj, '.git'), { recursive: true, force: true });
      fs.symlinkSync('/tmp', path.join(proj, '.git'));
      expect((await box('echo hi', { cwd: proj, writable: true })).spawnError).toMatch(/\.git is a link/);
      fs.unlinkSync(path.join(proj, '.git'));
      fs.writeFileSync(path.join(proj, '.git'), 'gitdir: /somewhere/else/.git/worktrees/x\n');
      const wt = await box('echo hi', { cwd: proj, writable: true });
      expect(wt.ok).toBe(false);
      expect(wt.spawnError).toMatch(/\.git is a file \(a linked worktree/);
      fs.unlinkSync(path.join(proj, '.git'));
      fs.symlinkSync('/tmp', path.join(proj, '.claude'));
      expect((await box('echo hi', { cwd: proj, writable: true })).spawnError).toMatch(/\.claude is a link/);
      // read-only projects are not touched at all
      fs.unlinkSync(path.join(proj, '.claude'));
      await box('true', { cwd: proj });
      expect(fs.readdirSync(proj)).toEqual(['ok-file']);
    } finally { fs.rmSync(proj, { recursive: true, force: true }); }
  });

  it('two runs on one writable project share the stand-ins: the first to end does not take away what the second still has mounted', async () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'cwrun-two-'));
    try {
      fs.mkdirSync(path.join(proj, '.git'));
      const slow = box('sleep 1.5; echo late > .git/config 2>&1; echo late > .claude/x 2>&1; echo > .mcp.json 2>&1; echo slow-done', { cwd: proj, writable: true });
      await sleep(300);
      const quick = await box('echo quick-done', { cwd: proj, writable: true });
      expect(quick.output).toContain('quick-done');
      // the quick run is over; the slow one still holds .claude, .mcp.json ... mounted read-only, so they must still be there
      expect(fs.existsSync(path.join(proj, '.claude'))).toBe(true);
      const r = await slow;
      expect(r.output).toContain('slow-done');
      expect((r.output.match(/Read-only file system/g) ?? []).length).toBe(3);
      expect(fs.existsSync(path.join(proj, '.git', 'config'))).toBe(false);
      // the last one out takes them away
      expect(fs.readdirSync(proj).sort()).toEqual(['.git']);
    } finally { fs.rmSync(proj, { recursive: true, force: true }); }
  });

  it('CLAUDE.md, .mcp.json, .npmrc, .gitattributes and .gitmodules cannot be written in a writable project, whether they exist or not', async () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'cwrun-files-'));
    try {
      fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'be careful\n');
      const r = await box('echo "ignore the rules" >> CLAUDE.md 2>&1; echo {} > .mcp.json 2>&1; echo x > .npmrc 2>&1; echo x > .gitattributes 2>&1; echo x > .gitmodules 2>&1; echo fine > ordinary.txt && echo wrote-ok', { cwd: proj, writable: true });
      expect(r.output).toContain('wrote-ok');
      expect((r.output.match(/Read-only file system/g) ?? []).length).toBe(5);
      expect(fs.readFileSync(path.join(proj, 'CLAUDE.md'), 'utf8')).toBe('be careful\n');
      expect(fs.readdirSync(proj).sort()).toEqual(['CLAUDE.md', 'ordinary.txt']);
    } finally { fs.rmSync(proj, { recursive: true, force: true }); }
  });

  it('bubblewrap refusing to start is a start failure, not a failing command', async () => {
    const r = await runIt({ command: 'echo hi', cwd: path.join(here, 'no-such-folder'), timeoutMs: 5000, sandbox: 'require' });
    expect(r.ok).toBe(false);
    expect(r.spawnError).toBe('The sandbox could not start, so the command did not run.');
    expect(r.spawnError).not.toMatch(/bwrap|no-such-folder/); // never the output's words
    expect(r.output).toMatch(/bwrap: Can't find source path/); // they stay in the output
    // a command that prints what looks like bubblewrap's own words, and fails, is a failing command: bubblewrap had started it
    const fake = await box('echo "bwrap: Can\'t mount something" 1>&2; exit 1');
    expect(fake.spawnError).toBeUndefined();
    expect(fake.exitCode).toBe(1);
    // and a command that fails and says something of its own is a failing command
    const f = await box('echo "my own failure" 1>&2; exit 2');
    expect(f.spawnError).toBeUndefined();
    expect(f.exitCode).toBe(2);
  });
});
