import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { boxRoutesFor } from '../src/routes/boxes.js';
import type { Box } from '../src/services/remote/boxes.js';
import type { Connections } from '../src/services/remote/connections.js';
import { isPrepared, preparedFile, readPrepared, targetOf } from '../src/services/remote/manager.js';
import {
  FROM_PLACEHOLDER, KEPT_NOTE, keyLineFor, mergeRules, oneWayNote, parseRouteSource, prepareBox, READ_SCRIPT,
  requiredSteps, rulesBegin, RULES_END, sessionsKeptNote, standingRules, tmuxVersion, WRITE_SCRIPT, type PrepareStep,
} from '../src/services/remote/prepare.js';
import { setEditionForTests } from '../src/profile/index.js';
import { HOME_PROFILE } from '../src/profile/home.js';
import { HostUnreachable, RemoteCommandError, type SshTarget } from '../src/services/remote/ssh.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Prepare box. Nothing here reaches a machine: the box is a stand-in that
// answers each command from a script, and the two scripts that read and write the box's CLAUDE.md run with sh on this
// box against a temporary home folder. The rules file is invented here; the real one is only read at run time.

const LAMP: SshTarget = { id: 'lamp2', address: '192.168.200.102', user: 'owner', sshPort: 22 };
const NOW = 1_760_000_000_000;

/** What a box is never sent from RULES_FILE: the text of a section other than Lanes (here an old off-limits section). */
const HARD_RULE_SECRETS = ['secret-host-1', '10.9.8.7', 'pretend place', 'Still part of the rule', 'A sub-heading inside the rule'];

/**
 * An invented ~/.claude/CLAUDE.md: the Lanes section Prepare box copies, between others it leaves out, one of them an old
 * off-limits section (made-up names and an address) that never reaches a box: only the Lanes section is copied.
 */
const RULES_FILE = [
  '# Standing instructions',
  '',
  'Intro text that stays on this server.',
  '',
  '## HARD RULE: secret-host-1 is off limits (2026-01-01)',
  '',
  'Never touch secret-host-1 at 10.9.8.7, the pretend place.',
  '### A sub-heading inside the rule',
  'Still part of the rule.',
  '',
  '## Lanes: agents keep apart (2026-01-02)',
  '',
  'Each agent builds its own project.',
  '',
  '## Snapshot before you start',
  '',
  'Only for this server.',
  '',
].join('\n');
const RULES = standingRules(RULES_FILE);

type Answer = string | Error;
interface Call { argv: string[]; input?: string }

/**
 * A stand-in SshBox: ensureConnected resolves (or throws `connectError`); run answers from `answers` by the command's first
 * words; the read and write scripts run for real with sh, HOME pointing at `home`.
 */
function fakeBox(o: { home: string; connectError?: Error; answers?: Record<string, Answer>; skewS?: number; connectGate?: Promise<void>; runGate?: Promise<void>; target?: SshTarget }) {
  const calls: Call[] = [];
  let disconnects = 0;
  const base: Record<string, Answer> = {
    'id -u': '1000\n',
    'id -u -n': 'owner\n',
    getent: '/bin/bash\n',
    'tmux -V': 'tmux 3.4\n',
    claude: '/home/owner/.local/bin/claude\n2.1.3 (Claude Code)\n',
    'date +%s': `${Math.round(NOW / 1000) + (o.skewS ?? 0)}\n`,
    loginctl: 'Linger=yes\n',
  };
  const answers = { ...base, ...o.answers };
  return {
    calls,
    box: o.target ?? LAMP,
    get disconnects() { return disconnects; },
    async ensureConnected() { await o.connectGate; if (o.connectError) throw o.connectError; },
    async disconnect() { disconnects++; },
    async run(argv: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<string> {
      await o.runGate;
      calls.push({ argv, ...(opts.input !== undefined ? { input: opts.input } : {}) });
      if (argv[0] === 'sh' && (argv[2] === READ_SCRIPT || argv[2] === WRITE_SCRIPT)) {
        if (argv[2] === WRITE_SCRIPT && answers.write instanceof Error) throw answers.write;
        return await localSh(argv.slice(1), o.home, opts.input);
      }
      const key = argv[0] === 'sh' ? (argv[2]!.includes('claude') ? 'claude' : argv[2]!.includes('loginctl') ? 'loginctl' : argv[2]!.includes('getent') ? 'getent' : argv.join(' ')) : argv.join(' ');
      const a = answers[key];
      if (a === undefined) throw new Error(`unexpected command: ${argv.join(' ')}`);
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

/** Run `sh <args>` here with HOME=<home>, as the box's shell would: a non-zero exit is the RemoteCommandError run() throws. */
function localSh(args: string[], home: string, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('sh', args, { env: { PATH: process.env.PATH, HOME: home } }, (err, stdout, stderr) => {
      if (err) reject(new RemoteCommandError('lamp2', typeof err.code === 'number' ? err.code : 1, String(stderr), String(stdout)));
      else resolve(String(stdout));
    });
    child.stdin?.on('error', () => { /* the script ended before reading it all */ });
    child.stdin?.end(input ?? '');
  });
}

let dir: string;
let home: string;
let boxesDir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwprep-'));
  home = path.join(dir, 'home');
  boxesDir = path.join(dir, 'boxes');
  fs.mkdirSync(home);
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const deps = (ssh: ReturnType<typeof fakeBox>, extra: Record<string, unknown> = {}) => ({
  ssh, boxesDir, readRules: async () => RULES_FILE, fingerprint: async () => 'ED25519 SHA256:abcdef', now: () => NOW, ...extra,
});
const stateOf = (steps: PrepareStep[]) => Object.fromEntries(steps.map((s) => [s.id, s.state]));
const step = (steps: PrepareStep[], id: string) => steps.find((s) => s.id === id)!;
const boxClaudeMd = () => path.join(home, '.claude', 'CLAUDE.md');

describe('prepareBox', () => {
  it('runs every step in order; with all passing it copies the rules and writes prepared.json with the target', async () => {
    const ssh = fakeBox({ home });
    const seen: string[][] = [];
    const r = await prepareBox(LAMP, deps(ssh, { onStep: (s: PrepareStep[]) => seen.push(s.map((x) => x.id)) }));
    expect(r.prepared).toBe(true);
    expect(r.steps.map((s) => s.id)).toEqual(['connect', 'user', 'shell', 'tmux', 'claude', 'clock', 'linger', 'rules']);
    expect(stateOf(r.steps)).toEqual({ connect: 'passed', user: 'passed', shell: 'passed', tmux: 'passed', claude: 'passed', clock: 'passed', linger: 'passed', rules: 'passed' });
    // Settings gets the steps one by one as they finish.
    expect(seen.map((s) => s.length)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(step(r.steps, 'shell').detail).toBe('The account\'s login shell is /bin/bash.');
    expect(step(r.steps, 'connect').detail).toContain('ED25519 SHA256:abcdef');
    expect(step(r.steps, 'connect').detail).toContain('ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub');
    expect(step(r.steps, 'user').detail).toContain('owner (user id 1000)');
    expect(step(r.steps, 'claude').detail).toContain('2.1.3 (Claude Code)');

    // The rules went to the box between the markers: the Lanes section, nothing else.
    const written = fs.readFileSync(boxClaudeMd(), 'utf8');
    expect(written).toBe(`${rulesBegin()}\n${RULES}\n${RULES_END}\n`);
    expect(written).not.toContain('HARD RULE');
    expect(written).toContain('Each agent builds its own project.');
    for (const secret of HARD_RULE_SECRETS) expect(written).not.toContain(secret);
    expect(written).not.toContain('Snapshot before you start');
    expect(written).not.toContain('Intro text');
    expect(fs.statSync(path.join(home, '.claude')).mode & 0o777).toBe(0o700);

    const rec = readPrepared('lamp2', boxesDir)!;
    expect(rec).toEqual({ target: 'owner@192.168.200.102:22', at: NOW, steps: r.steps });
    expect(fs.statSync(preparedFile('lamp2', boxesDir)).mode & 0o777).toBe(0o600);
    expect(isPrepared(LAMP, boxesDir)).toBe(true);
    expect(ssh.disconnects).toBe(0);
  });

  it('sends free text only on stdin: the rules never appear in a command, every command is a fixed argv', async () => {
    const ssh = fakeBox({ home });
    await prepareBox(LAMP, deps(ssh));
    for (const c of ssh.calls) expect(c.argv.join(' ')).not.toContain('Each agent builds its own project');
    const write = ssh.calls.find((c) => c.argv[2] === WRITE_SCRIPT)!;
    expect(write.argv).toEqual(['sh', '-c', WRITE_SCRIPT, 'codeworks-prepare', 'none']);
    expect(write.input).toContain('Each agent builds its own project');
    // Everything sent to the box, commands and stdin: the Lanes section, none of the file's other sections.
    expect(write.input).toContain('## Lanes: agents keep apart (2026-01-02)');
    const sent = JSON.stringify(ssh.calls);
    for (const secret of HARD_RULE_SECRETS) expect(sent).not.toContain(secret);
    expect(sent).not.toContain('## HARD RULE: secret');
    // Nothing that forwards, listens or calls back is ever asked of the box.
    expect(JSON.stringify(ssh.calls.map((c) => c.argv))).not.toMatch(/curl|nc |socat|ssh |-R|hook/);
  });

  it('a refused key: connect fails with what to do, the other checks are skipped, and nothing is written', async () => {
    fs.mkdirSync(path.dirname(preparedFile('lamp2', boxesDir)), { recursive: true });
    fs.writeFileSync(preparedFile('lamp2', boxesDir), JSON.stringify({ target: targetOf(LAMP), at: 1, steps: [] }));
    const ssh = fakeBox({ home, connectError: new HostUnreachable('lamp2', 'owner@192.168.200.102: Permission denied (publickey).') });
    const r = await prepareBox(LAMP, deps(ssh));
    expect(r.prepared).toBe(false);
    expect(stateOf(r.steps)).toEqual({ connect: 'failed', user: 'skipped', shell: 'skipped', tmux: 'skipped', claude: 'skipped', clock: 'skipped', linger: 'skipped', rules: 'skipped' });
    expect(step(r.steps, 'connect').detail).toMatch(/key line .* ~\/\.ssh\/authorized_keys/);
    expect(ssh.calls).toEqual([]);
    // An earlier prepared.json goes: the box isn't prepared any more.
    expect(fs.existsSync(preparedFile('lamp2', boxesDir))).toBe(false);
  });

  it('explains a changed host key and a refused connection', async () => {
    let r = await prepareBox(LAMP, deps(fakeBox({ home, connectError: new HostUnreachable('lamp2', 'Host key verification failed.') })));
    expect(step(r.steps, 'connect').detail).toMatch(/different host key/);
    r = await prepareBox(LAMP, deps(fakeBox({ home, connectError: new HostUnreachable('lamp2', 'connect to host 192.168.200.102 port 22: Connection refused') })));
    expect(step(r.steps, 'connect').detail).toMatch(/Nothing answered SSH at 192\.168\.200\.102 port 22/);
  });

  it('signed in as root: fails, copies nothing, isn\'t prepared, and drops the connection', async () => {
    const ssh = fakeBox({ home, answers: { 'id -u': '0\n', 'id -u -n': 'root\n' } });
    const r = await prepareBox(LAMP, deps(ssh));
    expect(r.prepared).toBe(false);
    expect(step(r.steps, 'user').state).toBe('failed');
    expect(step(r.steps, 'user').detail).toMatch(/root/);
    expect(step(r.steps, 'rules').state).toBe('skipped');
    expect(fs.existsSync(boxClaudeMd())).toBe(false);
    expect(fs.existsSync(preparedFile('lamp2', boxesDir))).toBe(false);
    expect(ssh.disconnects).toBe(1);
  });

  it('tmux: older than 3.2 or missing fails and blocks; 3.2, 3.3a and a build from source pass', async () => {
    let r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { 'tmux -V': 'tmux 3.1c\n' } })));
    expect(step(r.steps, 'tmux').state).toBe('failed');
    expect(step(r.steps, 'tmux').detail).toMatch(/tmux 3\.1c; CodeWorks needs 3\.2 or newer/);
    expect(r.prepared).toBe(false);
    r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { 'tmux -V': new RemoteCommandError('lamp2', 127, 'sh: 1: tmux: not found') } })));
    expect(step(r.steps, 'tmux').detail).toMatch(/tmux isn't installed .* sudo apt install tmux/);
    expect(r.prepared).toBe(false);
    for (const v of ['tmux 3.2', 'tmux 3.3a', 'tmux next-3.6', 'tmux master', 'tmux 4.0']) {
      r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { 'tmux -V': v } })));
      expect(step(r.steps, 'tmux').state, v).toBe('passed');
    }
    expect(tmuxVersion('tmux 3.3a')).toEqual([3, 3]);
    expect(tmuxVersion('tmux master')).toBe('dev');
    expect(tmuxVersion('bash: tmux')).toBe('unknown');
  });

  it('Claude Code missing is reported but doesn\'t stop the box being prepared', async () => {
    const r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { claude: new RemoteCommandError('lamp2', 127, '') } })));
    expect(step(r.steps, 'claude').state).toBe('failed');
    const detail = step(r.steps, 'claude').detail;
    expect(detail).toMatch(/wasn't found on the PATH .* sudo ln -s \/home\/owner\/\.local\/bin\/claude/);
    // It names ~/.local/bin, and adding it to the PATH comes first, the system-wide link after.
    expect(detail).toContain('~/.local/bin');
    expect(detail).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect(detail).toMatch(/~\/\.profile alone isn't enough/);
    expect(detail.indexOf('export PATH=')).toBeLessThan(detail.indexOf('sudo ln -s'));
    // Which fix works where: the ~/.bashrc line for bash (Debian and Ubuntu's default), the link for any shell.
    expect(detail).toMatch(/~\/\.bashrc .* works when the account's shell is bash, as it is by default on Debian and Ubuntu boxes/);
    expect(detail).toMatch(/system-wide, which works whatever the account's shell: sudo ln -s/);
    expect(step(r.steps, 'clock').state).toBe('passed');
    expect(r.prepared).toBe(true);
  });

  it('the clock: within 30 s passes, further fails with the fix; neither blocks', async () => {
    let r = await prepareBox(LAMP, deps(fakeBox({ home, skewS: -20 })));
    expect(step(r.steps, 'clock')).toMatchObject({ state: 'passed', detail: expect.stringContaining('20 seconds behind') });
    r = await prepareBox(LAMP, deps(fakeBox({ home, skewS: 45 })));
    expect(step(r.steps, 'clock')).toMatchObject({ state: 'failed', detail: expect.stringMatching(/45 seconds ahead .* timedatectl set-ntp true/) });
    expect(r.prepared).toBe(true);
    r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { 'date +%s': 'Thu Oct 14\n' } })));
    expect(step(r.steps, 'clock').state).toBe('failed');
  });

  it('linger off (or loginctl seeing no login) fails with the command that turns it on; it doesn\'t block', async () => {
    let r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { loginctl: 'Linger=no\n' } })));
    expect(step(r.steps, 'linger')).toMatchObject({ state: 'failed', detail: expect.stringContaining('sudo loginctl enable-linger owner') });
    expect(r.prepared).toBe(true);
    r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { loginctl: new RemoteCommandError('lamp2', 1, 'Failed to get user: User ID 1000 is not logged in or lingering') } })));
    expect(step(r.steps, 'linger').detail).toContain('sudo loginctl enable-linger owner');
    r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { loginctl: new RemoteCommandError('lamp2', 127, '') } })));
    expect(step(r.steps, 'linger').detail).toMatch(/no loginctl/);
  });

  it('rules: replaces an earlier copy between the markers and keeps the rest of the box\'s file as it was', async () => {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.chmodSync(path.join(home, '.claude'), 0o755);
    const before = `# The box's own notes\n\nKeep me.\n\n${rulesBegin()}\nan old copy\n${RULES_END}\n\n## After\n\nKeep me too.\n`;
    fs.writeFileSync(boxClaudeMd(), before);
    fs.chmodSync(boxClaudeMd(), 0o644);
    const ssh = fakeBox({ home });
    const r = await prepareBox(LAMP, deps(ssh));
    expect(step(r.steps, 'rules')).toMatchObject({ state: 'passed', detail: expect.stringContaining('Replaced the earlier copy') });
    const after = fs.readFileSync(boxClaudeMd(), 'utf8');
    expect(after).toBe(`# The box's own notes\n\nKeep me.\n\n${rulesBegin()}\n${RULES}\n${RULES_END}\n\n## After\n\nKeep me too.\n`);
    expect(after).not.toContain('an old copy');
    // The file keeps its mode, and an existing ~/.claude isn't changed.
    expect(fs.statSync(boxClaudeMd()).mode & 0o777).toBe(0o644);
    expect(fs.statSync(path.join(home, '.claude')).mode & 0o777).toBe(0o755);
    // The write only goes ahead if the file is still what was read.
    const write = ssh.calls.find((c) => c.argv[2] === WRITE_SCRIPT)!;
    expect(write.argv[4]).toBe(createHash('sha256').update(before).digest('hex'));
    // No temporary file is left behind.
    expect(fs.readdirSync(path.join(home, '.claude'))).toEqual(['CLAUDE.md']);

    // Run again: already up to date, nothing written.
    const again = fakeBox({ home });
    const r2 = await prepareBox(LAMP, deps(again));
    expect(step(r2.steps, 'rules').detail).toMatch(/already up to date/);
    expect(again.calls.some((c) => c.argv[2] === WRITE_SCRIPT)).toBe(false);
  });

  it('rules: a CLAUDE.md that is a link, a missing section on this server, or a failed write fails the step and blocks', async () => {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(dir, 'elsewhere.md'), 'x');
    fs.symlinkSync(path.join(dir, 'elsewhere.md'), boxClaudeMd());
    let r = await prepareBox(LAMP, deps(fakeBox({ home })));
    expect(step(r.steps, 'rules')).toMatchObject({ state: 'failed', detail: expect.stringMatching(/a link or a folder/) });
    expect(r.prepared).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'elsewhere.md'), 'utf8')).toBe('x');
    fs.rmSync(boxClaudeMd());

    r = await prepareBox(LAMP, deps(fakeBox({ home }), { readRules: async () => RULES_FILE.replace('## Lanes', '## Paths') }));
    expect(step(r.steps, 'rules')).toMatchObject({ state: 'failed', detail: expect.stringContaining('"## Lanes" section wasn\'t found') });
    expect(r.prepared).toBe(false);

    r = await prepareBox(LAMP, deps(fakeBox({ home }), { readRules: async () => { throw new Error('ENOENT'); } }));
    expect(step(r.steps, 'rules').detail).toMatch(/couldn't read ~\/\.claude\/CLAUDE\.md on this server/);

    r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { write: new RemoteCommandError('lamp2', 4, '~/.claude/CLAUDE.md changed on the box while CodeWorks was copying the rules') } })));
    expect(step(r.steps, 'rules')).toMatchObject({ state: 'failed', detail: expect.stringContaining('changed on the box') });
    expect(r.prepared).toBe(false);
  });

  it('the login shell: sh, bash, dash, zsh and ksh pass; fish, tcsh or no answer fail with the fix, block, and copy nothing', async () => {
    for (const sh of ['/bin/sh', '/usr/bin/bash', '/bin/dash', '/usr/bin/zsh', '/bin/ksh']) {
      const r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { getent: `${sh}\n` } })));
      expect(step(r.steps, 'shell').state, sh).toBe('passed');
      expect(r.prepared, sh).toBe(true);
    }
    fs.rmSync(path.join(home, '.claude'), { recursive: true, force: true });
    for (const sh of ['/usr/bin/fish', '/bin/tcsh']) {
      const ssh = fakeBox({ home, answers: { getent: `${sh}\n` } });
      const r = await prepareBox(LAMP, deps(ssh));
      expect(step(r.steps, 'shell'), sh).toMatchObject({ state: 'failed', detail: expect.stringContaining(`login shell on the box is ${sh}`) });
      expect(step(r.steps, 'shell').detail).toMatch(/POSIX shell \(sh, bash, dash, zsh or ksh\).* sudo chsh -s \/bin\/bash owner/);
      expect(step(r.steps, 'rules').state, sh).toBe('skipped');
      expect(ssh.calls.some((c) => c.argv[2] === WRITE_SCRIPT), sh).toBe(false);
      expect(fs.existsSync(boxClaudeMd()), sh).toBe(false);
      expect(r.prepared, sh).toBe(false);
      expect(ssh.disconnects, sh).toBe(1);
    }
    const r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { getent: '\n' } })));
    expect(step(r.steps, 'shell')).toMatchObject({ state: 'failed', detail: expect.stringContaining('getent passwd gave nothing') });
    expect(r.prepared).toBe(false);
    // It asks the shell through getent, for the account signed in.
    const ssh = fakeBox({ home });
    await prepareBox(LAMP, deps(ssh));
    expect(ssh.calls.find((c) => c.argv[2]?.includes('getent'))!.argv).toEqual(['sh', '-c', 'getent passwd "$(id -un)" | cut -d: -f7']);
  });

  it('a dropped connection part way is a failed step, not a crash', async () => {
    const r = await prepareBox(LAMP, deps(fakeBox({ home, answers: { 'tmux -V': new HostUnreachable('lamp2', 'timed out') } })));
    expect(step(r.steps, 'tmux').detail).toMatch(/connection dropped .* Press Prepare box again/);
    expect(r.prepared).toBe(false);
  });
});

describe('a failed re-run of a box already prepared at the same target', () => {
  /** Prepare the box once for real, so prepared.json holds its target and that run's steps. */
  const preparedOnce = async () => {
    const r = await prepareBox(LAMP, deps(fakeBox({ home })));
    expect(r.prepared).toBe(true);
    return readPrepared('lamp2', boxesDir)!;
  };

  it('only reaching the box failed (connect timed out): prepared.json and the connection stay, and the step says so', async () => {
    const before = await preparedOnce();
    const ssh = fakeBox({ home, connectError: new HostUnreachable('lamp2', 'ssh: connect to host 192.168.200.102 port 22: Connection timed out') });
    const r = await prepareBox(LAMP, deps(ssh, { now: () => NOW + 60_000 }));
    expect(r.prepared).toBe(false);
    expect(r.kept).toBe(true);
    expect(step(r.steps, 'connect').state).toBe('failed');
    expect(step(r.steps, 'connect').detail).toContain(KEPT_NOTE);
    expect(readPrepared('lamp2', boxesDir)).toEqual(before);
    expect(isPrepared(LAMP, boxesDir)).toBe(true);
    expect(ssh.disconnects).toBe(0);
  });

  it('the connection dropped part way (a check could not be asked), or the rules file changed mid-write: kept too', async () => {
    const before = await preparedOnce();
    let ssh = fakeBox({ home, answers: { 'tmux -V': new HostUnreachable('lamp2', 'timed out') } });
    let r = await prepareBox(LAMP, deps(ssh));
    expect(r.kept).toBe(true);
    expect(step(r.steps, 'tmux').detail).toContain(KEPT_NOTE);
    expect(readPrepared('lamp2', boxesDir)).toEqual(before);
    expect(ssh.disconnects).toBe(0);

    // The box's file changed while CodeWorks wrote it: the write was refused and nothing on the box is wrong.
    ssh = fakeBox({ home, answers: { write: new RemoteCommandError('lamp2', 4, '~/.claude/CLAUDE.md changed on the box while CodeWorks was copying the rules') } });
    r = await prepareBox(LAMP, deps(ssh, { readRules: async () => RULES_FILE.replace('Each agent builds', 'Every agent builds') }));
    expect(step(r.steps, 'rules')).toMatchObject({ state: 'failed', detail: expect.stringContaining(KEPT_NOTE) });
    expect(readPrepared('lamp2', boxesDir)).toEqual(before);
    expect(ssh.disconnects).toBe(0);
  });

  it('the connection dropped on the "not root" step (id -u): kept too, and the other steps still ran', async () => {
    const before = await preparedOnce();
    const ssh = fakeBox({ home, answers: { 'id -u': new HostUnreachable('lamp2', 'Connection reset by peer') } });
    const r = await prepareBox(LAMP, deps(ssh, { now: () => NOW + 60_000 }));
    expect(r).toMatchObject({ prepared: false, kept: true });
    expect(step(r.steps, 'user')).toMatchObject({ state: 'failed', detail: expect.stringContaining(KEPT_NOTE) });
    expect(step(r.steps, 'user').detail).toMatch(/connection dropped while checking id/);
    expect(stateOf(r.steps)).toMatchObject({ tmux: 'passed', rules: 'passed' });
    expect(readPrepared('lamp2', boxesDir)).toEqual(before);
    expect(isPrepared(LAMP, boxesDir)).toBe(true);
    expect(ssh.disconnects).toBe(0);
  });

  it('a check that really failed on the box (tmux too old, root, rules section missing, a refused key): prepared.json goes', async () => {
    const cases: Array<[string, Parameters<typeof fakeBox>[0], Record<string, unknown>]> = [
      ['tmux too old', { home, answers: { 'tmux -V': 'tmux 3.1c\n' } }, {}],
      ['root', { home, answers: { 'id -u': '0\n' } }, {}],
      ['rules section missing', { home }, { readRules: async () => RULES_FILE.replace('## Lanes', '## Paths') }],
      ['key refused', { home, connectError: new HostUnreachable('lamp2', 'owner@192.168.200.102: Permission denied (publickey).') }, {}],
      ['host key changed', { home, connectError: new HostUnreachable('lamp2', 'Host key verification failed.') }, {}],
    ];
    for (const [what, box, extra] of cases) {
      await preparedOnce();
      const ssh = fakeBox(box);
      const r = await prepareBox(LAMP, deps(ssh, extra));
      expect(r.prepared, what).toBe(false);
      expect(r.kept, what).toBe(false);
      expect(fs.existsSync(preparedFile('lamp2', boxesDir)), what).toBe(false);
      expect(ssh.disconnects, what).toBe(1);
      for (const s of r.steps) expect(s.detail, what).not.toContain(KEPT_NOTE);
    }
  });

  it('CodeWorks sessions running on the box: a step that really failed is recorded, but the connection and prepared.json stay', async () => {
    const before = await preparedOnce();
    const ssh = fakeBox({ home, answers: { 'tmux -V': 'tmux 3.1c\n' } });
    const r = await prepareBox(LAMP, deps(ssh, { sessionsOnBox: () => 2, now: () => NOW + 60_000 }));
    expect(r).toMatchObject({ prepared: false, kept: true, sessionsKept: 2 });
    expect(step(r.steps, 'tmux').state).toBe('failed');
    expect(step(r.steps, 'tmux').detail).toContain(sessionsKeptNote(2, true));
    expect(step(r.steps, 'tmux').detail).toMatch(/Kept: 2 CodeWorks sessions are running there.* Fix the step and prepare again\.$/);
    expect(step(r.steps, 'tmux').detail).not.toContain(KEPT_NOTE);
    expect(readPrepared('lamp2', boxesDir)).toEqual(before);
    expect(isPrepared(LAMP, boxesDir)).toBe(true);
    expect(ssh.disconnects).toBe(0);

    // With no sessions there, the same failure undoes it as before.
    const none = fakeBox({ home, answers: { 'tmux -V': 'tmux 3.1c\n' } });
    const r2 = await prepareBox(LAMP, deps(none, { sessionsOnBox: () => 0 }));
    expect(r2).toMatchObject({ prepared: false, kept: false });
    expect(r2.sessionsKept).toBeUndefined();
    expect(fs.existsSync(preparedFile('lamp2', boxesDir))).toBe(false);
    expect(none.disconnects).toBe(1);
  });

  it('sessions on the box keep the connection of a box not prepared (nothing written), but never through a failed connect', async () => {
    const ssh = fakeBox({ home, answers: { getent: '/usr/bin/fish\n' } });
    const r = await prepareBox(LAMP, deps(ssh, { sessionsOnBox: () => 1 }));
    expect(r).toMatchObject({ prepared: false, kept: false, sessionsKept: 1 });
    expect(step(r.steps, 'shell').detail).toContain(sessionsKeptNote(1, false));
    expect(step(r.steps, 'shell').detail).toMatch(/Kept: 1 CodeWorks session is running there, so CodeWorks keeps its connection to the box rather than cut it off/);
    expect(fs.existsSync(preparedFile('lamp2', boxesDir))).toBe(false);
    expect(ssh.disconnects).toBe(0);

    // A connect that failed (a refused key here) isn't about a running session: undone as before.
    await preparedOnce();
    let asked = 0;
    const refused = fakeBox({ home, connectError: new HostUnreachable('lamp2', 'owner@192.168.200.102: Permission denied (publickey).') });
    const r2 = await prepareBox(LAMP, deps(refused, { sessionsOnBox: () => { asked++; return 3; } }));
    expect(r2).toMatchObject({ prepared: false, kept: false });
    expect(asked).toBe(0);
    expect(fs.existsSync(preparedFile('lamp2', boxesDir))).toBe(false);
    expect(refused.disconnects).toBe(1);
  });

  it('a timeout on a box prepared at another target, or never prepared, keeps nothing', async () => {
    await preparedOnce();
    const moved = { ...LAMP, address: '192.168.200.104' };
    const ssh = fakeBox({ home, connectError: new HostUnreachable('lamp2', 'Connection timed out') });
    const r = await prepareBox(moved, deps(ssh));
    expect(step(r.steps, 'connect').detail).not.toContain(KEPT_NOTE);
    expect(r.kept).toBe(false);
    expect(fs.existsSync(preparedFile('lamp2', boxesDir))).toBe(false);
    expect(ssh.disconnects).toBe(1);
    const again = fakeBox({ home, connectError: new HostUnreachable('lamp2', 'Connection timed out') });
    await prepareBox(LAMP, deps(again));
    expect(fs.existsSync(preparedFile('lamp2', boxesDir))).toBe(false);
    expect(again.disconnects).toBe(1);
  });
});

describe('the scripts that read and write the box\'s CLAUDE.md (run here with sh, HOME in a temp folder)', () => {
  it('WRITE_SCRIPT refuses when the file changed since it was read, and writes nothing', async () => {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(boxClaudeMd(), 'now\n');
    await expect(localSh(['-c', WRITE_SCRIPT, 'codeworks-prepare', 'none'], home, 'new\n')).rejects.toMatchObject({ exitCode: 4 });
    await expect(localSh(['-c', WRITE_SCRIPT, 'codeworks-prepare', createHash('sha256').update('was\n').digest('hex')], home, 'new\n')).rejects.toMatchObject({ exitCode: 4 });
    expect(fs.readFileSync(boxClaudeMd(), 'utf8')).toBe('now\n');
    await localSh(['-c', WRITE_SCRIPT, 'codeworks-prepare', createHash('sha256').update('now\n').digest('hex')], home, 'new\n');
    expect(fs.readFileSync(boxClaudeMd(), 'utf8')).toBe('new\n');
    expect(fs.readdirSync(path.join(home, '.claude'))).toEqual(['CLAUDE.md']);
  });

  it('WRITE_SCRIPT refuses a link or a folder where the file goes', async () => {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.mkdirSync(boxClaudeMd());
    await expect(localSh(['-c', WRITE_SCRIPT, 'codeworks-prepare', 'none'], home, 'x')).rejects.toMatchObject({ exitCode: 3 });
  });

  it('READ_SCRIPT says none, file (with the text) or other', async () => {
    expect(await localSh(['-c', READ_SCRIPT], home)).toBe('none\n');
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(boxClaudeMd(), 'a $(x) `y`\nb');
    expect(await localSh(['-c', READ_SCRIPT], home)).toBe('file\na $(x) `y`\nb');
    fs.rmSync(boxClaudeMd());
    fs.symlinkSync('/nonexistent', boxClaudeMd());
    expect(await localSh(['-c', READ_SCRIPT], home)).toBe('other\n');
  });
});

describe('standingRules and mergeRules', () => {
  it('is the Lanes section up to the next "## " heading, as it is; nothing else of the file (no off-limits copy any more)', () => {
    expect(RULES).toBe(['## Lanes: agents keep apart (2026-01-02)', '', 'Each agent builds its own project.'].join('\n'));
    for (const secret of HARD_RULE_SECRETS) expect(RULES).not.toContain(secret);
    // A Lanes section at the very end of the file runs to the end; a section of any other name is left out.
    expect(standingRules('## Lanes x\nl\n## HARD RULE y\nh\n')).toBe('## Lanes x\nl');
    expect(standingRules('## Lanes x\nl\n')).toBe('## Lanes x\nl');
    expect(() => standingRules('## HARD RULE x\n')).toThrow(/"## Lanes" section wasn't found/);
    expect(() => standingRules(`## Lanes\n${RULES_END}\n`)).toThrow(/copy markers/);
  });

  it('copies a Lanes section with whatever names and addresses it holds: the copy no longer checks them', () => {
    expect(standingRules('## Lanes\nKeep away from secret-host-1 at 10.9.8.7.\n')).toBe('## Lanes\nKeep away from secret-host-1 at 10.9.8.7.');
  });

  it('copies every Lanes section, in file order, and nothing between them (no HARD RULE section of the file)', () => {
    const two = [
      '# Top', '',
      '## HARD RULE: first place (2026-01-01)', 'h1',
      '## Snapshot', 'not copied',
      '## Lanes: apart', 'l1',
      '## Working style', 'not copied either',
      '## HARD RULE: second place (2026-02-02)', 'h2', '### inside', 'h2b',
      '## Lanes, part two', 'l2',
    ].join('\n');
    expect(standingRules(two)).toBe([
      '## Lanes: apart\nl1',
      '## Lanes, part two\nl2',
    ].join('\n\n'));
    expect(() => standingRules('## HARD RULE a\n## HARD RULE b\n')).toThrow(/"## Lanes" section wasn't found/);
  });

  it('adds the block to a new or existing file, and replaces an earlier copy leaving the rest alone', () => {
    const block = `${rulesBegin()}\nR\n${RULES_END}`;
    expect(mergeRules(null, 'R')).toBe(`${block}\n`);
    expect(mergeRules('', 'R')).toBe(`${block}\n`);
    expect(mergeRules('mine', 'R')).toBe(`mine\n\n${block}\n`);
    expect(mergeRules('mine\n', 'R')).toBe(`mine\n\n${block}\n`);
    expect(mergeRules(`top\n${rulesBegin()}\nold\n${RULES_END}\nbottom\n`, 'R')).toBe(`top\n${block}\nbottom\n`);
    // Two copies (an edit by hand): the first is replaced, the second dropped, the text between kept.
    expect(mergeRules(`a\n${rulesBegin()}\n1\n${RULES_END}\nb\n${rulesBegin()}\n2\n${RULES_END}\nc\n`, 'R')).toBe(`a\n${block}\nb\nc\n`);
  });

  it('refuses a start marker without an end, and an end marker without a start', () => {
    expect(() => mergeRules(`a\n${rulesBegin()}\nold\nmine\n`, 'R')).toThrow(/without its end marker/);
    expect(() => mergeRules(`a\n${RULES_END}\n`, 'R')).toThrow(/without its start marker/);
    expect(() => mergeRules(`${rulesBegin()}\nx\n${RULES_END}\n${RULES_END}\n`, 'R')).toThrow(/extra end-of-rules marker/);
  });

  it('refuses a stray end marker before the first copy or between two copies (the owner\'s text there would be lost)', () => {
    expect(() => mergeRules(`mine\n${RULES_END}\nmine too\n${rulesBegin()}\nold\n${RULES_END}\n`, 'R')).toThrow(/extra end-of-rules marker/);
    expect(() => mergeRules(`${rulesBegin()}\n1\n${RULES_END}\nkeep\n${RULES_END}\nkeep too\n${rulesBegin()}\n2\n${RULES_END}\n`, 'R')).toThrow(/extra end-of-rules marker/);
  });
});

describe('isPrepared checks the target', () => {
  it('a box edited after it was prepared (address, user or SSH port) is not prepared; an old file without a target neither', async () => {
    await prepareBox(LAMP, deps(fakeBox({ home })));
    expect(isPrepared(LAMP, boxesDir)).toBe(true);
    expect(isPrepared({ ...LAMP, address: '192.168.200.104' }, boxesDir)).toBe(false);
    expect(isPrepared({ ...LAMP, user: 'web' }, boxesDir)).toBe(false);
    expect(isPrepared({ ...LAMP, sshPort: 2222 }, boxesDir)).toBe(false);
    fs.writeFileSync(preparedFile('lamp2', boxesDir), '{}');
    expect(isPrepared(LAMP, boxesDir)).toBe(false);
    fs.writeFileSync(preparedFile('lamp2', boxesDir), 'not json');
    expect(isPrepared(LAMP, boxesDir)).toBe(false);
  });
});

describe('keyLineFor', () => {
  const publicKey = async () => 'ssh-ed25519 AAAAC3NzaTEST codeworks@test\n';

  it('restrict, from this server\'s address on its route to the box, then CodeWorks\' key', async () => {
    const asked: string[] = [];
    const r = await keyLineFor(LAMP, { publicKey, sourceFor: async (ip) => { asked.push(ip); return '192.168.200.100'; } });
    expect(r).toEqual({ line: 'restrict,from="192.168.200.100" ssh-ed25519 AAAAC3NzaTEST codeworks@test', from: '192.168.200.100', note: null });
    expect(asked).toEqual(['192.168.200.102']);
  });

  it('a host name is looked up first; no route means a placeholder and a note saying so', async () => {
    const r = await keyLineFor({ ...LAMP, address: 'lamp2.lan' }, { publicKey, lookup: async () => ['10.0.0.7'], sourceFor: async (ip) => (ip === '10.0.0.7' ? '10.0.0.2' : null) });
    expect(r.from).toBe('10.0.0.2');
    const none = await keyLineFor(LAMP, { publicKey, sourceFor: async () => null });
    expect(none.line).toBe(`restrict,from="${FROM_PLACEHOLDER}" ssh-ed25519 AAAAC3NzaTEST codeworks@test`);
    expect(none.note).toMatch(/couldn't work out which address .* Replace it/);
    const unresolved = await keyLineFor({ ...LAMP, address: 'nowhere.lan' }, { publicKey, lookup: async () => { throw new Error('ENOTFOUND'); } });
    expect(unresolved.from).toBeNull();
    // Something that isn't an address never goes in the line.
    expect((await keyLineFor(LAMP, { publicKey, sourceFor: async () => '"x" evil' })).from).toBeNull();
  });

  it('parseRouteSource reads ip -o route get\'s src', () => {
    expect(parseRouteSource('192.0.2.1 via 192.168.200.1 dev enp5s0 src 192.168.200.100 uid 1000 \\    cache \n')).toBe('192.168.200.100');
    expect(parseRouteSource('local 127.0.0.1 dev lo table local src 127.0.0.1 uid 1000 \\    cache <local> \n')).toBe('127.0.0.1');
    expect(parseRouteSource('RTNETLINK answers: Network is unreachable')).toBeNull();
  });
});

describe('the Prepare box routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let rdir: string;
  let rhome: string;
  let rboxes: string;
  let current: ReturnType<typeof fakeBox>;
  const lamp = (o: Partial<Box> = {}): Box => ({ id: 'lamp2', label: 'Lamp two', address: '192.168.200.102', user: 'owner', sshPort: 22, projectRoots: ['/home/owner/projects'], hasSnap: false, ...o });
  const call = (method: 'GET' | 'POST', url: string, o: { csrf?: boolean } = {}) =>
    app.inject({ method, url, headers: { cookie: t.cookie, ...(o.csrf === false ? {} : { 'x-csrf-token': t.csrf }) } });
  const status = async () => (await call('GET', '/api/boxes/status')).json().boxes as Array<Record<string, unknown>>;

  beforeAll(async () => {
    rdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwprep-routes-'));
    rhome = path.join(rdir, 'home');
    rboxes = path.join(rdir, 'boxes');
    fs.mkdirSync(rhome);
    t = makeCtx();
    app = await buildApp(t.ctx, [boxRoutesFor({
      lookup: async () => ['192.168.200.102'],
      knownHosts: path.join(rdir, 'known_hosts'),
      boxesDir: rboxes,
      prepare: { readRules: async () => RULES_FILE, fingerprint: async () => 'ED25519 SHA256:abcdef', now: () => NOW },
      keyLine: { publicKey: async () => 'ssh-ed25519 AAAAC3NzaTEST codeworks@test', sourceFor: async () => '192.168.200.100' },
    })]);
    current = fakeBox({ home: rhome });
    t.ctx.boxes = { get: (id: string) => (id === 'lamp2' ? current : undefined), status: () => ({ connected: false, lastError: null, since: null }) } as unknown as Connections;
  });
  afterAll(async () => {
    await app.close(); await t.cleanup();
    fs.rmSync(rdir, { recursive: true, force: true });
  });

  it('a box not on the saved list: 404 for both; POST needs the CSRF token', async () => {
    expect((await call('POST', '/api/boxes/lamp2/prepare')).statusCode).toBe(404);
    expect((await call('GET', '/api/boxes/lamp2/key-line')).statusCode).toBe(404);
    expect((await call('GET', '/api/boxes/..%2Fx/key-line')).statusCode).toBe(404);
    t.ctx.settings.update({ boxes: [lamp()] });
    expect((await call('POST', '/api/boxes/lamp2/prepare', { csrf: false })).statusCode).toBe(403);
  });

  it('GET key-line gives the line to put on the box', async () => {
    const r = await call('GET', '/api/boxes/lamp2/key-line');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ line: 'restrict,from="192.168.200.100" ssh-ed25519 AAAAC3NzaTEST codeworks@test', from: '192.168.200.100', note: null });
  });

  it('before preparing, status says not prepared with no steps', async () => {
    expect(await status()).toEqual([expect.objectContaining({ id: 'lamp2', prepared: false, prepare: null, preparedTarget: null })]);
  });

  it('POST prepare runs the steps and returns them; status then shows prepared with those steps, and the manager is synced', async () => {
    let synced = 0;
    t.ctx.syncBoxes = async () => { synced++; };
    const r = await call('POST', '/api/boxes/lamp2/prepare');
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.prepared).toBe(true);
    expect(body.target).toBe('owner@192.168.200.102:22');
    expect(body.steps.map((s: PrepareStep) => s.state)).toEqual(['passed', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed']);
    expect(synced).toBe(1);
    const [st] = await status();
    expect(st).toMatchObject({ prepared: true, preparedTarget: null, prepare: { running: false, prepared: true, at: NOW } });
    expect((st!.prepare as { steps: PrepareStep[] }).steps).toEqual(body.steps);
  });

  it('a box whose address was edited after it was prepared shows as not prepared, with the old target', async () => {
    t.ctx.settings.update({ boxes: [lamp({ address: '192.168.200.104' })] });
    const [st] = await status();
    expect(st).toMatchObject({ prepared: false, prepare: null, preparedTarget: 'owner@192.168.200.102:22' });
    t.ctx.settings.update({ boxes: [lamp()] });
  });

  it('one run at a time per box (409 for a second), the steps show in status while it runs, and a failed run is shown but leaves no file', async () => {
    let open!: () => void;
    current = fakeBox({ home: rhome, connectGate: new Promise<void>((r) => { open = r; }), answers: { 'id -u': '0\n' } });
    const first = call('POST', '/api/boxes/lamp2/prepare');
    await new Promise((r) => setTimeout(r, 20));
    expect((await call('POST', '/api/boxes/lamp2/prepare')).statusCode).toBe(409);
    expect((await status())[0]).toMatchObject({ prepare: { running: true, steps: [] } });
    open();
    const r = await first;
    expect(r.json().prepared).toBe(false);
    expect(fs.existsSync(path.join(rboxes, 'lamp2', 'prepared.json'))).toBe(false);
    const [st] = await status();
    expect(st).toMatchObject({ prepared: false, prepare: { running: false, prepared: false } });
    expect((st!.prepare as { steps: PrepareStep[] }).steps.find((s) => s.id === 'user')!.state).toBe('failed');
    // The box can be prepared again now.
    current = fakeBox({ home: rhome });
    expect((await call('POST', '/api/boxes/lamp2/prepare')).json().prepared).toBe(true);
  });

  it('a box with no connection object says why', async () => {
    t.ctx.settings.update({ boxes: [lamp(), lamp({ id: 'lamp3', address: '192.168.200.108' })] });
    const r = await call('POST', '/api/boxes/lamp3/prepare');
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/can't reach this box yet/);
  });

  it('the registry still holds the box at its old address, user or SSH port (a save not synced yet): 409, nothing run', async () => {
    t.ctx.settings.update({ boxes: [lamp()] });
    for (const old of [{ address: '192.168.200.104' }, { user: 'other' }, { sshPort: 2222 }]) {
      current = fakeBox({ home: rhome, target: { ...LAMP, ...old } });
      const r = await call('POST', '/api/boxes/lamp2/prepare');
      expect(r.statusCode, JSON.stringify(old)).toBe(409);
      expect(r.json().error).toBe('Saving the box list is still under way; try again in a moment');
      expect(current.calls, JSON.stringify(old)).toEqual([]);
    }
    current = fakeBox({ home: rhome });
  });

  it('counts the CodeWorks sessions on the box from Sessions: with one running there, a failed run keeps the connection', async () => {
    t.ctx.syncBoxes = async () => undefined;
    t.ctx.settings.update({ boxes: [lamp()] });
    current = fakeBox({ home: rhome });
    expect((await call('POST', '/api/boxes/lamp2/prepare')).json().prepared).toBe(true);
    const sessions = t.ctx.sessions as unknown as { list: () => unknown[]; hostOf: (n: string) => string | undefined };
    const { list, hostOf } = sessions;
    sessions.list = () => [{ id: 'a', tmux: 'cw-lamp2-site-1' }, { id: 'b', tmux: 'cw-local-1' }, { id: 'c' }, { id: 'd', tmux: 'cw-lamp3-x-1' }];
    sessions.hostOf = (n: string) => ({ 'cw-lamp2-site-1': 'lamp2', 'cw-lamp3-x-1': 'lamp3' } as Record<string, string>)[n];
    try {
      current = fakeBox({ home: rhome, answers: { 'tmux -V': 'tmux 3.1c\n' } });
      const body = (await call('POST', '/api/boxes/lamp2/prepare')).json();
      expect(body).toMatchObject({ prepared: false, kept: true, sessionsKept: 1 });
      expect(current.disconnects).toBe(0);
      expect(fs.existsSync(path.join(rboxes, 'lamp2', 'prepared.json'))).toBe(true);
      expect((await status())[0]).toMatchObject({ prepared: true, prepare: { prepared: false, kept: true, sessionsKept: 1 } });
    } finally {
      sessions.list = list;
      sessions.hostOf = hostOf;
    }
    current = fakeBox({ home: rhome });
  });

  /** Wait until status shows the run holding after its connect step. */
  const heldAfterConnect = async () => {
    for (let i = 0; i < 200; i++) {
      const p = (await status()).find((b) => b.id === 'lamp2')?.prepare as { running: boolean; steps: PrepareStep[] } | null | undefined;
      if (p?.running && p.steps.length) return p;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('the run never got past connect');
  };

  it('the box\'s address edited while Prepare box ran: the answer says not prepared, with a note, and no prepared.json is left', async () => {
    t.ctx.syncBoxes = async () => undefined;
    t.ctx.settings.update({ boxes: [lamp()] });
    let open!: () => void;
    current = fakeBox({ home: rhome, runGate: new Promise<void>((r) => { open = r; }) });
    const first = call('POST', '/api/boxes/lamp2/prepare');
    const mid = await heldAfterConnect();
    expect(mid.steps).toEqual([expect.objectContaining({ id: 'connect', state: 'passed' })]);
    t.ctx.settings.update({ boxes: [lamp({ address: '192.168.200.104' })] });
    open();
    const body = (await first).json();
    expect(body.prepared).toBe(false);
    expect(body.steps.at(-1)).toMatchObject({ id: 'listChanged', state: 'note', detail: expect.stringMatching(/address, user or SSH port was changed .* isn't prepared/) });
    expect(fs.existsSync(path.join(rboxes, 'lamp2', 'prepared.json'))).toBe(false);
    expect((await status())[0]).toMatchObject({ prepared: false, prepare: null, preparedTarget: null });
  });

  it('the box taken off the list while Prepare box ran: not prepared, nothing kept for it, no last run shown when it comes back', async () => {
    t.ctx.syncBoxes = async () => undefined;
    t.ctx.settings.update({ boxes: [lamp()] });
    let open!: () => void;
    current = fakeBox({ home: rhome, runGate: new Promise<void>((r) => { open = r; }) });
    const first = call('POST', '/api/boxes/lamp2/prepare');
    await heldAfterConnect();
    const put = await app.inject({ method: 'PUT', url: '/api/boxes', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { boxes: [] } });
    expect(put.statusCode).toBe(200);
    open();
    const body = (await first).json();
    expect(body.prepared).toBe(false);
    expect(body.steps.at(-1)).toMatchObject({ id: 'listChanged', state: 'note', detail: expect.stringContaining('taken off the list') });
    // The run's own prepared.json (written after Save boxes forgot the box) is gone, folder and all.
    expect(fs.existsSync(path.join(rboxes, 'lamp2'))).toBe(false);
    // Put back as it was: it starts afresh, with no run of the removed box shown.
    t.ctx.settings.update({ boxes: [lamp()] });
    expect((await status())[0]).toMatchObject({ prepared: false, prepare: null, preparedTarget: null });
  });

  it('a re-run that keeps the earlier preparation: the answer and status carry kept, and the box still shows prepared', async () => {
    t.ctx.syncBoxes = async () => undefined;
    t.ctx.settings.update({ boxes: [lamp()] });
    current = fakeBox({ home: rhome });
    expect((await call('POST', '/api/boxes/lamp2/prepare')).json()).toMatchObject({ prepared: true, kept: false });
    current = fakeBox({ home: rhome, connectError: new HostUnreachable('lamp2', 'ssh: connect to host 192.168.200.102 port 22: Connection timed out') });
    const body = (await call('POST', '/api/boxes/lamp2/prepare')).json();
    expect(body).toMatchObject({ prepared: false, kept: true });
    expect(body.steps.find((s: PrepareStep) => s.id === 'connect').detail).toContain(KEPT_NOTE);
    const [st] = await status();
    expect(st).toMatchObject({ prepared: true, prepare: { running: false, prepared: false, kept: true } });
  });

  it('the list changed under a run that would have kept the earlier preparation: no KEPT_NOTE, kept is false', async () => {
    t.ctx.syncBoxes = async () => undefined;
    for (const change of ['address', 'removed'] as const) {
      t.ctx.settings.update({ boxes: [lamp()] });
      current = fakeBox({ home: rhome });
      expect((await call('POST', '/api/boxes/lamp2/prepare')).json().prepared, change).toBe(true);
      // Connect passes, then the run holds; the connection drops on the next check, which alone would keep it prepared.
      let open!: () => void;
      current = fakeBox({ home: rhome, runGate: new Promise<void>((r) => { open = r; }), answers: { 'id -u': new HostUnreachable('lamp2', 'timed out') } });
      const first = call('POST', '/api/boxes/lamp2/prepare');
      await heldAfterConnect();
      if (change === 'address') t.ctx.settings.update({ boxes: [lamp({ address: '192.168.200.104' })] });
      else expect((await app.inject({ method: 'PUT', url: '/api/boxes', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { boxes: [] } })).statusCode).toBe(200);
      open();
      const body = (await first).json();
      expect(body, change).toMatchObject({ prepared: false, kept: false });
      expect(body.steps.find((s: PrepareStep) => s.id === 'user'), change).toMatchObject({ state: 'failed', detail: expect.stringMatching(/connection dropped/) });
      for (const s of body.steps as PrepareStep[]) expect(s.detail, `${change} ${s.id}`).not.toContain(KEPT_NOTE);
      expect(body.steps.at(-1), change).toMatchObject({ id: 'listChanged' });
      if (change === 'address') {
        const [st] = await status();
        expect(st, change).toMatchObject({ prepared: false, preparedTarget: 'owner@192.168.200.102:22' });
      }
    }
    t.ctx.settings.update({ boxes: [lamp()] });
  });

  it('the list changed under a failed run with sessions on the box: no sessionsKept and no kept-sessions note, in the answer or the stored last run', async () => {
    t.ctx.syncBoxes = async () => undefined;
    const sessions = t.ctx.sessions as unknown as { list: () => unknown[]; hostOf: (n: string) => string | undefined };
    const { list, hostOf } = sessions;
    sessions.list = () => [{ id: 'a', tmux: 'cw-lamp2-site-1' }];
    sessions.hostOf = (n: string) => (n === 'cw-lamp2-site-1' ? 'lamp2' : undefined);
    try {
      for (const change of ['address', 'removed'] as const) {
        t.ctx.settings.update({ boxes: [lamp()] });
        current = fakeBox({ home: rhome });
        expect((await call('POST', '/api/boxes/lamp2/prepare')).json().prepared, change).toBe(true);
        // The run fails a required step with a session running there, which alone would keep its connection.
        let open!: () => void;
        current = fakeBox({ home: rhome, runGate: new Promise<void>((r) => { open = r; }), answers: { 'tmux -V': 'tmux 3.1c\n' } });
        const first = call('POST', '/api/boxes/lamp2/prepare');
        await heldAfterConnect();
        if (change === 'address') t.ctx.settings.update({ boxes: [lamp({ address: '192.168.200.104' })] });
        else expect((await app.inject({ method: 'PUT', url: '/api/boxes', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { boxes: [] } })).statusCode).toBe(200);
        open();
        const body = (await first).json();
        expect(body, change).toMatchObject({ prepared: false, kept: false });
        expect(body, change).not.toHaveProperty('sessionsKept');
        expect(body.steps.find((s: PrepareStep) => s.id === 'tmux'), change).toMatchObject({ state: 'failed' });
        for (const s of body.steps as PrepareStep[]) {
          expect(s.detail, `${change} ${s.id}`).not.toContain(sessionsKeptNote(1, true));
          expect(s.detail, `${change} ${s.id}`).not.toMatch(/^Kept:| Kept: /);
        }
        expect(body.steps.at(-1), change).toMatchObject({ id: 'listChanged' });
        // Put back at the address the run went to: the stored last run (address case) shows nothing kept either.
        t.ctx.settings.update({ boxes: [lamp()] });
        const prepare = (await status())[0]!.prepare as Record<string, unknown> | null;
        if (change === 'address') {
          expect(prepare, change).toMatchObject({ running: false, prepared: false, kept: false });
          expect(prepare, change).not.toHaveProperty('sessionsKept');
        } else expect(prepare, change).toBeNull();
      }
    } finally {
      sessions.list = list;
      sessions.hostOf = hostOf;
    }
    current = fakeBox({ home: rhome });
  });
});

describe('GET /api/boxes/status reads each host key once per known_hosts change', () => {
  it('caches by address:port and known_hosts\' mtime: no ssh-keygen per box per call', async () => {
    const kh = path.join(dir, 'known_hosts');
    fs.writeFileSync(kh, 'a line\n');
    const asked: string[] = [];
    const t2 = makeCtx();
    const app2 = await buildApp(t2.ctx, [boxRoutesFor({
      lookup: async () => ['192.168.200.102'], knownHosts: kh, boxesDir,
      hostKeyOf: async (b, file) => { expect(file).toBe(kh); asked.push(`${b.address}:${b.sshPort}`); return `ED25519 SHA256:${b.address}`; },
    })]);
    try {
      const box = (o: Partial<Box> = {}): Box => ({ id: 'lamp2', label: 'Lamp two', address: '192.168.200.102', user: 'owner', sshPort: 22, projectRoots: ['/home/owner/projects'], hasSnap: false, ...o });
      const keys = async () => ((await app2.inject({ method: 'GET', url: '/api/boxes/status', headers: { cookie: t2.cookie } })).json().boxes as Array<{ id: string; hostKey: string | null }>)
        .map((b) => [b.id, b.hostKey]);
      t2.ctx.settings.update({ boxes: [box(), box({ id: 'lamp3', address: '192.168.200.108', sshPort: 2222 })] });
      for (let i = 0; i < 3; i++) expect(await keys()).toEqual([['lamp2', 'ED25519 SHA256:192.168.200.102'], ['lamp3', 'ED25519 SHA256:192.168.200.108']]);
      expect(asked.sort()).toEqual(['192.168.200.102:22', '192.168.200.108:2222']);

      // known_hosts changed (ssh learned or dropped a key): read again, once.
      fs.appendFileSync(kh, 'another line\n');
      fs.utimesSync(kh, new Date(), new Date(Date.now() + 5000));
      await keys(); await keys();
      expect(asked).toHaveLength(4);

      // A box given another port is another key.
      t2.ctx.settings.update({ boxes: [box({ sshPort: 2200 })] });
      expect(await keys()).toEqual([['lamp2', 'ED25519 SHA256:192.168.200.102']]);
      expect(asked.at(-1)).toBe('192.168.200.102:2200');
      expect(asked).toHaveLength(5);

      // No known_hosts: no key, and nothing run.
      fs.rmSync(kh);
      expect(await keys()).toEqual([['lamp2', null]]);
      expect(asked).toHaveLength(5);
    } finally {
      await app2.close(); await t2.cleanup();
    }
  });
});

// The clean edition (clean-optional-features review): a clean owner's ~/.claude/CLAUDE.md need not have a Lanes section, so
// a missing one never refuses the copy there; the one-way note is always written, and a copy that failed
// (so the box has no note) keeps the box unprepared, as at home. What it copies says nothing of the home edition's owner
// (no date, no "production server and its business app", no "himself").
describe('Prepare box in the clean edition', () => {
  let back: () => void = () => undefined;
  beforeEach(() => { back = setEditionForTests('clean'); });
  afterEach(() => { back(); });

  it('copies the one-way note alone when the file has no Lanes section, instead of refusing', () => {
    expect(standingRules('')).toBe(oneWayNote());
    expect(standingRules('# My rules\n\nBe kind.\n')).toBe(oneWayNote());
  });

  it('the one-way note, then the Lanes sections as they are; an off-limits section of the file is never copied', () => {
    expect(standingRules('## HARD RULE: keep off x\nNever touch secret-host-1.\n')).toBe(oneWayNote());
    expect(standingRules(RULES_FILE)).toBe(`${oneWayNote()}\n\n${['## Lanes: agents keep apart (2026-01-02)', '', 'Each agent builds its own project.'].join('\n')}`);
    expect(standingRules('## Lanes x\nl\n')).toBe(`${oneWayNote()}\n\n## Lanes x\nl`);
    for (const t of [oneWayNote(), standingRules(RULES_FILE)]) {
      for (const bad of [/2026-10-11/, /production server/, /business app/, /himself/, /secret-host-1/, /10\.9\.8\.7/]) expect(t).not.toMatch(bad);
      // nor the home edition's own names, read from its profile (never written out here)
      for (const v of [HOME_PROFILE.ownerName ?? '', HOME_PROFILE.boxName, HOME_PROFILE.ownerFullName ?? ''].filter(Boolean)) expect(t, 'a home profile value').not.toContain(v);
    }
  });

  it('requires the rules copy in both editions (it carries the one-way note)', () => {
    expect(requiredSteps()).toEqual(['connect', 'user', 'shell', 'tmux', 'rules']);
    back(); back = setEditionForTests('home');
    expect(requiredSteps()).toEqual(['connect', 'user', 'shell', 'tmux', 'rules']);
  });

  it('prepares a box for an owner with no CLAUDE.md at all, copying the one-way note', async () => {
    const ssh = fakeBox({ home });
    const noFile = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
    const r = await prepareBox(LAMP, deps(ssh, { readRules: async () => { throw noFile; } }));
    expect(stateOf(r.steps).rules).toBe('passed');
    expect(r.prepared).toBe(true);
    expect(step(r.steps, 'rules').title).toBe('Your standing rules copied to the box');
    expect(step(r.steps, 'rules').detail).toContain('the one-way note');
    expect(fs.readFileSync(boxClaudeMd(), 'utf8')).toContain(oneWayNote());
  });

  it("doesn't prepare the box when the rules copy fails, since the box would have no one-way note", async () => {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.symlinkSync('/nonexistent', boxClaudeMd());
    const ssh = fakeBox({ home });
    const r = await prepareBox(LAMP, deps(ssh, { readRules: async () => '# Mine\n' }));
    expect(stateOf(r.steps).rules).toBe('failed');
    expect(r.prepared).toBe(false);
    expect(readPrepared('lamp2', boxesDir)).toBeNull();
  });

  it("doesn't prepare the box when this server's CLAUDE.md can't be read (other than missing)", async () => {
    const ssh = fakeBox({ home });
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const r = await prepareBox(LAMP, deps(ssh, { readRules: async () => { throw denied; } }));
    expect(stateOf(r.steps).rules).toBe('failed');
    expect(r.prepared).toBe(false);
  });
});
