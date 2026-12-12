import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Ctx } from '../../src/ctx.js';
import { feature } from '../../src/features/exam-mode/index.js';
import { EXAM_MAX_MS, examFlagText, parseExamFlag, readExamFlag } from '../../src/features/exam-mode/flag.js';
import { STUDY_HELD_WHY, STUDY_SESSION_HELD, setStudyHoldForTests, studyHeld } from '../../src/features/exam-mode/hold.js';
import { BRIDGE_READ_ONLY, BRIDGE_REFUSED, STUDY_TOOLS, settingsCommands, setExamOptsForTests, studyDisallowed, studyHooks, studyNote, studyShellGuard, studyShellRefusal, studyStart } from '../../src/features/exam-mode/study.js';
import { launchGuardFile, removeLaunchSettings, sweepLaunchDir, writeLaunchScript, writeLaunchSettings } from '../../src/features/launchFiles.js';
import { fileURLToPath } from 'node:url';
import { runLaunch, type LaunchEntry } from '../../src/features/launch.js';
import type { ServerFeature } from '../../src/features/types.js';
import { Sessions, type StudyLaunch } from '../../src/services/sessions.js';

// Exam mode, this server's side: the flag file, the hold, the read-only study start in a real launch (tmux is a
// stand-in here: no session runs), the banner's route, and that it ends by itself at the end time.

let root: string;
const uid = process.getuid!();
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 10, 15, 0);
beforeAll(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwexamsrv-'))); });
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });
afterEach(() => { setStudyHoldForTests(null); setExamOptsForTests({}); });

function flagFile(text: string, mode = 0o644, name = `flag-${Math.random().toString(36).slice(2)}.json`): string {
  const f = path.join(root, name);
  fs.writeFileSync(f, text, { mode });
  fs.chmodSync(f, mode);
  return f;
}

describe('the flag file', () => {
  it('the owner side\'s text reads back as the exam; it ends by itself at its end time', () => {
    const text = examFlagText(NOW, NOW + 2 * HOUR);
    expect(parseExamFlag(text, NOW + HOUR)).toEqual({ on: true, mode: 'study', startedAt: NOW, until: NOW + 2 * HOUR });
    expect(parseExamFlag(text, NOW + 2 * HOUR)).toEqual({ on: false, endedAt: NOW + 2 * HOUR });
    expect(() => examFlagText(NOW, NOW + EXAM_MAX_MS + 1)).toThrow();
  });
  it('is read only from a plain file of the right owner that others can\'t change; anything else is no exam', () => {
    const good = flagFile(examFlagText(NOW, NOW + HOUR));
    expect(readExamFlag({ file: good, now: NOW, uid })).toMatchObject({ on: true });
    // Root's by default: the test's own file isn't root's.
    if (uid !== 0) expect(readExamFlag({ file: good, now: NOW })).toMatchObject({ on: false, problem: expect.stringMatching(/root's/) });
    expect(readExamFlag({ file: flagFile(examFlagText(NOW, NOW + HOUR), 0o666), now: NOW, uid })).toMatchObject({ on: false, problem: expect.stringMatching(/changed by others/) });
    const link = path.join(root, 'link.json');
    fs.symlinkSync(good, link);
    expect(readExamFlag({ file: link, now: NOW, uid })).toMatchObject({ on: false, problem: expect.any(String) });
    expect(readExamFlag({ file: path.join(root, 'none.json'), now: NOW, uid })).toEqual({ on: false });
    // An end time further off than the longest exam is not used (a start time written wrong, a clock that is off).
    expect(parseExamFlag(JSON.stringify({ v: 1, mode: 'study', startedAt: NOW + 5 * HOUR, until: NOW + 9 * HOUR }), NOW)).toMatchObject({ on: false, problem: expect.stringMatching(/more than 8 hours from now/) });
    for (const bad of ['{ half', '[]', JSON.stringify({ v: 1, mode: 'off', startedAt: NOW, until: NOW + HOUR }), JSON.stringify({ v: 1, mode: 'study', startedAt: NOW, until: NOW + 9 * HOUR }), 'x'.repeat(5000)]) {
      expect(parseExamFlag(bad, NOW), bad.slice(0, 30)).toMatchObject({ on: false, problem: expect.any(String) });
    }
  });
});

describe('the hold (fail closed)', () => {
  it('is lifted (since the real test server\'s run, 2026-11-11), in one constant; a held exam starts sessions as usual', () => {
    expect(STUDY_SESSION_HELD).toBe(false);
    expect(studyHeld()).toBe(false);
    setStudyHoldForTests(true);
    expect(studyHeld()).toBe(true);
    const f = flagFile(examFlagText(Date.now(), Date.now() + HOUR));
    expect(studyStart('1', { file: f, uid })).toBeNull();
    setStudyHoldForTests(false);
    expect(studyStart('1', { file: f, uid, settingsFile: () => path.join(root, 'no-settings.json') })).toMatchObject({ tools: [...STUDY_TOOLS] });
  });
});

describe('the study start', () => {
  it('carries the account\'s own hooks (a safety hook included) and CodeWorks\', never the settings\' env', () => {
    const settings = path.join(root, 'settings.json');
    fs.writeFileSync(settings, JSON.stringify({
      env: { CODEWORKS_HOOK_TOKEN: 'secret-token-value' },
      hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '/home/u/.claude/hooks/guard.py' }] }] },
      model: 'opus',
    }));
    const hooks = studyHooks(settings);
    const text = JSON.stringify(hooks);
    expect(text).toContain('/home/u/.claude/hooks/guard.py');
    expect(text).toContain('/api/hooks');
    expect(Object.keys(hooks)).toEqual(expect.arrayContaining(['SessionStart', 'PreToolUse', 'Stop']));
    expect(text).not.toContain('secret-token-value');
    // A file that can't be read: CodeWorks' own hooks still go.
    expect(JSON.stringify(studyHooks(path.join(root, 'missing.json')))).toContain('/api/hooks');
  });

  it('one event written wrong drops only that event: the person\'s other hooks (a safety hook) still go, and it is said', () => {
    const settings = path.join(root, 'settings-bad-event.json');
    fs.writeFileSync(settings, JSON.stringify({ hooks: {
      PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '~/.claude/hooks/guard.py' }] }],
      Stop: 'x',
      Notification: { not: 'a list' },
    } }));
    const skipped: string[] = [];
    const hooks = studyHooks(settings, skipped);
    expect(JSON.stringify(hooks.PreToolUse)).toContain('~/.claude/hooks/guard.py');
    expect(JSON.stringify(hooks.PreToolUse)).toContain('/api/hooks');
    // CodeWorks' own Stop entry is there; the bad value is not.
    expect(Array.isArray(hooks.Stop)).toBe(true);
    expect(JSON.stringify(hooks)).not.toContain('"x"');
    expect(JSON.stringify(hooks)).not.toContain('a list');
    expect(skipped).toHaveLength(2);
    expect(skipped.join('\n')).toMatch(/"hooks\.Stop" .* isn't a list/);
    expect(skipped.join('\n')).toMatch(/"hooks\.Notification" .* isn't a list/);
    // The study start carries it, and a start records it as a launch skip (below); a well-formed or missing file says nothing.
    const f = flagFile(examFlagText(Date.now(), Date.now() + HOUR));
    expect(studyStart('1', { file: f, uid, settingsFile: () => settings })!.skipped).toEqual(skipped);
    expect(studyStart('1', { file: f, uid, settingsFile: () => path.join(root, 'missing.json') })!.skipped).toBeUndefined();
    const notJson = path.join(root, 'settings-not-json.json');
    fs.writeFileSync(notJson, '{ half');
    const s2: string[] = [];
    expect(JSON.stringify(studyHooks(notJson, s2))).toContain('/api/hooks');
    expect(s2.join('\n')).toMatch(/isn't valid JSON/);
  });

  const fakeSessions = (dir: string, allowBypass = true) => {
    const made: Array<{ argv: string[]; env: Record<string, string> }> = [];
    const events: Array<{ kind: string; summary: string; payload: Record<string, unknown> }> = [];
    const settings = { projectRoots: [root], allowBypass };
    const tmux = { nextName: async () => `cw-demo-${made.length + 1}`, create: async (_n: string, _c: string, argv: string[], env: Record<string, string> = {}) => { made.push({ argv, env }); }, kill: async () => undefined };
    const saved: Record<string, unknown> = {};
    const kv = { get: (k: string, d: unknown) => (Object.hasOwn(saved, k) ? saved[k] : d), set: (k: string, v: unknown) => { saved[k] = JSON.parse(JSON.stringify(v)); } };
    const store = { add: (e: { kind: string; summary: string; payload: Record<string, unknown> }) => { events.push(e); return { ...e, id: events.length }; } };
    const s = new Sessions(store as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => settings } as never);
    s.hasSecondAccount = () => false;
    s.launchDir = dir;
    return { s, made, events, saved };
  };
  const flag = (argv: string[], f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  const STUDY: StudyLaunch = { tools: ['Read', 'Grep', 'Glob'], disallowed: ['mcp__codeworks-bridge__console_do', 'mcp__codeworks-bridge__waiting_on_you_add'], hooks: { Stop: [{ hooks: [{ type: 'command', command: 'curl /api/hooks # codeworks' }] }] }, note: 'Study note.', shellGuard: (settings) => studyShellGuard(settings, NOW + HOUR) };
  const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

  it('a start during an exam: --restricted, the short tool list, the hooks in --settings, no Bypass; after it, as usual', async () => {
    const project = path.join(root, 'demo');
    fs.mkdirSync(project, { recursive: true });
    const dir = path.join(root, 'launch-a');
    const f = fakeSessions(dir);
    f.s.modsForLaunch = () => ({ dirs: ['/mods/store/m1'], keys: ['m1'] });
    f.s.launchParts = async () => ({ args: ['--verbose'], env: {}, settingsFile: null, promptNote: '', pluginDirs: ['/plug/a'], addDirs: [], parts: {}, skipped: [], conflicts: [] });
    let exam = true;
    f.s.studyFor = () => (exam ? STUDY : null);
    await f.s.start({ project, sessionId: '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1', prompt: 'hi', permissionMode: 'bypassPermissions' });
    const argv = f.made[0]!.argv;
    expect(argv.slice(argv.indexOf('--restricted'), argv.indexOf('--restricted') + 6)).toEqual(['--restricted', '--tools', 'Read,Grep,Glob', '--disallowedTools', 'mcp__codeworks-bridge__console_do,mcp__codeworks-bridge__waiting_on_you_add', '--strict-mcp-config']);
    // No Mods (the project has one on) and no feature plugin folder or extra argument.
    expect(argv.join(' ')).not.toContain('/mods/store/m1');
    expect(argv.join(' ')).not.toContain('/plug/a');
    expect(argv).not.toContain('--verbose');
    expect(argv).not.toContain('--allow-dangerously-skip-permissions');
    expect(flag(argv, '--permission-mode')).toBe('manual');
    // Only the study note: no step checklist or Waiting On You note it couldn't follow.
    expect(flag(argv, '--append-system-prompt')).toBe('Study note.');
    // Its system prompt is made fresh and never recorded (a resume across the exam's edge gets the right one).
    expect(flag(argv, '--system-prompt-snapshot')).toBe('off');
    const file = flag(argv, '--settings')!;
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ hooks: STUDY.hooks });
    // The shell guard: beside the settings file, only its owner may run it, and it lets through that file's hook.
    const guard = f.made[0]!.env.CLAUDE_CODE_SHELL_PREFIX!;
    expect(guard).toBe(launchGuardFile(file));
    expect(fs.statSync(guard).mode & 0o777).toBe(0o700);
    expect(fs.readFileSync(guard, 'utf8').split('\n')[0]).toBe('#!/bin/bash -p');
    expect(fs.readFileSync(guard, 'utf8')).toContain(sha('curl /api/hooks # codeworks'));
    // The prompt editor (Ctrl+G, /memory) is the guard too: with EDITOR and VISUAL unset Claude Code opens vi, whose
    // `:!` would run any command and skip the guard.
    expect(f.made[0]!.env.EDITOR).toBe(guard);
    expect(f.made[0]!.env.VISUAL).toBe(guard);
    expect(argv.slice(-2)).toEqual(['--', 'hi']);
    expect(f.events.find((e) => e.kind === 'cw_session_launch')!.summary).toMatch(/read-only study session/);
    // The exam over: the next start is as usual (Bypass offered, no restriction, no settings file).
    exam = false;
    await f.s.start({ project, sessionId: '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee2', prompt: 'hi' });
    const after = f.made[1]!.argv;
    expect(after).not.toContain('--restricted');
    expect(after).toContain('--allow-dangerously-skip-permissions');
    expect(after).not.toContain('--settings');
    expect(after).not.toContain('--system-prompt-snapshot');
    expect(f.made[1]!.env).not.toHaveProperty('CLAUDE_CODE_SHELL_PREFIX');
    expect(f.made[1]!.env).not.toHaveProperty('EDITOR');
    expect(f.made[1]!.env).not.toHaveProperty('VISUAL');
    expect(flag(after, '--append-system-prompt')).toMatch(/^REQUIRED/);
    // As usual again: the Mods and the feature's plugin folder and argument are back.
    expect(after.join(' ')).toContain('/mods/store/m1');
    expect(after.join(' ')).toContain('/plug/a');
    expect(after).toContain('--verbose');
  });

  it('a feature\'s launch settings and the study hooks go in ONE --settings file', async () => {
    const project = path.join(root, 'demo2');
    fs.mkdirSync(project, { recursive: true });
    const dir = path.join(root, 'launch-b');
    const f = fakeSessions(dir, false);
    const part: LaunchEntry = {
      feature: { id: 'narrow', title: 'n', description: 'n', group: 'eng', edition: 'both', defaultOn: { home: true, clean: true }, launch: () => ({ settings: { permissions: { deny: ['Read(./secret)'] } }, dirs: [{ path: '/wide/folder', access: 'read' }] }) } as ServerFeature,
      handle: { id: 'narrow', isOn: () => true, settings: () => undefined },
    };
    f.s.launchParts = (input) => runLaunch({} as Ctx, input, [part], { dir });
    f.s.studyFor = () => STUDY;
    await f.s.start({ project, sessionId: '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee3', prompt: 'go' });
    const argv = f.made[0]!.argv;
    expect(argv.filter((a) => a === '--settings')).toHaveLength(1);
    // The feature's deny rule stays; the allow rule for its folder to read (which would widen it) doesn't.
    expect(JSON.parse(fs.readFileSync(flag(argv, '--settings')!, 'utf8'))).toEqual({ permissions: { deny: ['Read(./secret)'] }, hooks: STUDY.hooks });
    expect(f.made[0]!.env.CLAUDE_CODE_SHELL_PREFIX).toBe(launchGuardFile(flag(argv, '--settings')!));
    expect(f.made[0]!.env.EDITOR).toBe(launchGuardFile(flag(argv, '--settings')!));
    expect(f.made[0]!.env.VISUAL).toBe(launchGuardFile(flag(argv, '--settings')!));
  });

  it('a studyFor that throws (an exam is on, its study start could not be made) refuses the start: fail closed', async () => {
    const project = path.join(root, 'demo3');
    fs.mkdirSync(project, { recursive: true });
    const f = fakeSessions(path.join(root, 'launch-c'));
    f.s.studyFor = () => { throw new Error('an exam is on until 16:00, but its read-only study start could not be made: boom'); };
    await expect(f.s.start({ project, sessionId: '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee4' })).rejects.toMatchObject({ statusCode: 503, message: expect.stringMatching(/^Exam mode: an exam is on until 16:00, .*boom\. Nothing was started\.$/) });
    expect(f.made).toEqual([]);
  });

  it('studyStart throws only when an exam is on and its study start can\'t be made; no exam: null, never a throw', () => {
    const f = flagFile(examFlagText(Date.now(), Date.now() + HOUR));
    const boom = () => { throw new Error('disk gone'); };
    expect(() => studyStart('1', { file: f, uid, settingsFile: boom })).toThrow(/an exam is on until \d\d:\d\d, but its read-only study start could not be made: disk gone/);
    expect(studyStart('1', { file: path.join(root, 'no-flag.json'), uid, settingsFile: boom })).toBeNull();
  });

  it('a study start is never a coordinator, and carries no --remote-control, feature environment or feature folders', async () => {
    const project = path.join(root, 'demo6');
    fs.mkdirSync(project, { recursive: true });
    const f = fakeSessions(path.join(root, 'launch-f'));
    f.s.launchParts = async () => ({ args: [], env: { CW_FEATURE_ENV: 'wide' }, settingsFile: null, promptNote: '', pluginDirs: [], addDirs: ['/extra/folder'], parts: {}, skipped: [], conflicts: [] });
    let exam = true;
    f.s.studyFor = () => (exam ? STUDY : null);
    await f.s.start({ project, sessionId: '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee6', coordinator: true, remoteControl: true });
    const argv = f.made[0]!.argv;
    expect(argv).toContain('--restricted');
    expect(argv).not.toContain('--agents');
    expect(argv).not.toContain('--agent');
    expect(argv).not.toContain('--remote-control');
    expect(argv).not.toContain('--add-dir');
    expect(f.made[0]!.env).not.toHaveProperty('CW_FEATURE_ENV');
    expect(f.events.find((e) => e.kind === 'cw_session_launch')!.payload).not.toHaveProperty('coordinator');
    // The records keep what was asked, so a restart after the exam starts it as a coordinator with Remote Control again.
    const views = (f.s as unknown as { views: Map<string, { launch?: Record<string, unknown> }> }).views;
    expect(views.get('0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee6')!.launch).toMatchObject({ coordinator: true, remoteControl: true, study: true });
    // The exam over: the same asks start a coordinator with Remote Control and the feature's parts again.
    exam = false;
    await f.s.start({ project, sessionId: '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee7', coordinator: true, remoteControl: true });
    const after = f.made[1]!.argv;
    expect(after).toContain('--agent');
    expect(after).toContain('--remote-control');
    expect(after.slice(after.indexOf('--add-dir'), after.indexOf('--add-dir') + 2)).toEqual(['--add-dir', '/extra/folder']);
    expect(f.made[1]!.env.CW_FEATURE_ENV).toBe('wide');
  });

  it('a shell guard that can\'t be written refuses the start and leaves no settings file behind', async () => {
    const project = path.join(root, 'demo7');
    fs.mkdirSync(project, { recursive: true });
    const dir = path.join(root, 'launch-g');
    const sid = '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee8';
    // A folder where the guard would go: the rename onto it fails.
    fs.mkdirSync(path.join(dir, `${sid}.shell.sh`), { recursive: true });
    const f = fakeSessions(dir);
    f.s.studyFor = () => STUDY;
    await expect(f.s.start({ project, sessionId: sid })).rejects.toMatchObject({ statusCode: 503, message: expect.stringMatching(/shell guard could not be written.*nothing was started/) });
    expect(f.made).toEqual([]);
    expect(fs.existsSync(path.join(dir, `${sid}.settings.json`))).toBe(false);
  });

  it('settings that can\'t be written: the guard (refusing everything) is still recorded for the pane, so no sweep takes it', async () => {
    const project = path.join(root, 'demo8');
    fs.mkdirSync(project, { recursive: true });
    const dir = path.join(root, 'launch-h');
    const sid = '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee9';
    const settingsFile = path.join(dir, `${sid}.settings.json`);
    fs.mkdirSync(settingsFile, { recursive: true }); // a folder in its place: the settings can't be written
    const f = fakeSessions(dir);
    f.s.studyFor = () => STUDY;
    await f.s.start({ project, sessionId: sid });
    const guard = f.made[0]!.env.CLAUDE_CODE_SHELL_PREFIX!;
    expect(guard).toBe(launchGuardFile(settingsFile));
    expect(fs.readFileSync(guard, 'utf8')).not.toContain(sha('curl /api/hooks # codeworks'));
    expect(f.saved.launchFiles).toEqual({ 'cw-demo-1': settingsFile });
    expect(f.events.some((e) => e.kind === 'cw_launch_skip' && /hook block for the study session could not be written/.test(String(e.payload.why)))).toBe(true);
    // The sweep keeps a guard whose settings file is recorded, however old.
    expect(sweepLaunchDir(new Set([settingsFile]), Date.now() + 10 * 60_000, dir)).toBe(0);
    expect(fs.existsSync(guard)).toBe(true);
  });

  it('what of the person\'s hooks a study start left out is a launch skip event, never quiet', async () => {
    const project = path.join(root, 'demo5');
    fs.mkdirSync(project, { recursive: true });
    const f = fakeSessions(path.join(root, 'launch-e'));
    f.s.studyFor = () => ({ ...STUDY, skipped: ['"hooks.Stop" in the account\'s settings file isn\'t a list'] });
    await f.s.start({ project, sessionId: '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee5' });
    expect(f.made[0]!.argv).toContain('--restricted');
    const skip = f.events.filter((e) => e.kind === 'cw_launch_skip');
    expect(skip).toHaveLength(1);
    expect(skip[0]!.payload).toMatchObject({ feature: 'exam-mode', why: expect.stringContaining('"hooks.Stop"') });
  });
});

describe('the shell guard (the person\'s own ! commands)', () => {
  const settings = {
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: 'printf hooked' }, { type: 'http', url: 'http://127.0.0.1:1/x' }] }],
      PreToolUse: [{ matcher: '*', hooks: [{ command: 'printf guard-hook' }] }, { matcher: 'Read', hooks: [{ type: 'command', command: 'printf hooked' }] }],
      Broken: 'not a list',
    },
    statusLine: { type: 'command', command: 'printf status' },
  };
  it('lets through exactly the settings\' command hooks and status line, once each', () => {
    expect(settingsCommands(settings).sort()).toEqual(['printf guard-hook', 'printf hooked', 'printf status']);
    expect(settingsCommands({})).toEqual([]);
  });
  it('runs a hook as written (its input and environment too) and refuses anything else, the ! commands\' wrapping included', () => {
    const file = path.join(root, 'guard', 'g.shell.sh');
    writeLaunchScript(file, studyShellGuard(settings, NOW + HOUR));
    expect(fs.statSync(file).mode & 0o777).toBe(0o700);
    // Run as Claude Code runs it: the file itself, so its own first line (bash -p) is what starts it.
    const run = (args: string[], input = '', env: Record<string, string> = {}) => spawnSync(file, args, { encoding: 'utf8', input, env: { PATH: '/usr/bin:/bin', CW_PROBE: 'seen', ...env } });
    expect(run(['printf hooked'])).toMatchObject({ status: 0, stdout: 'hooked' });
    expect(run(['printf status'])).toMatchObject({ status: 0, stdout: 'status' });
    // A hook reads Claude's JSON on its input and its environment.
    writeLaunchScript(file, studyShellGuard({ hooks: { Stop: [{ hooks: [{ command: 'cat; printf %s "$CW_PROBE"' }] }] } }, NOW + HOUR));
    expect(run(['cat; printf %s "$CW_PROBE"'], '{"a":1}')).toMatchObject({ status: 0, stdout: '{"a":1}seen' });
    writeLaunchScript(file, studyShellGuard(settings, NOW + HOUR));
    const refused = studyShellRefusal(NOW + HOUR);
    for (const args of [['id'], ['printf hooked '], ['source /home/u/.claude/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && eval \'printf hooked\''], ['printf', 'hooked'], []]) {
      const r = run(args);
      expect(r.status, args.join(' ')).toBe(126);
      expect(r.stdout).toBe('');
      expect(r.stderr.trim()).toBe(refused);
    }
    // As the prompt editor (EDITOR and VISUAL, Ctrl+G and /memory) it gets a file name: refused, the file untouched.
    const prompt = path.join(root, 'guard', 'claude-prompt-1.md');
    fs.writeFileSync(prompt, 'draft');
    expect(run([prompt])).toMatchObject({ status: 126, stdout: '', stderr: `${refused}\n` });
    expect(fs.readFileSync(prompt, 'utf8')).toBe('draft');
    // A function from the environment can't stand in for printf or sha256sum (bash -p takes none; sha256sum by its path):
    // a printf that always prints an allowed hook would otherwise let any command through.
    const fake = { 'BASH_FUNC_printf%%': "() { builtin printf '%s' 'printf hooked'; }", 'BASH_FUNC_sha256sum%%': '() { /usr/bin/sha256sum; }', BASH_ENV: path.join(root, 'guard', 'env.sh') };
    fs.writeFileSync(fake.BASH_ENV, 'echo from-bash-env\n');
    expect(run(['id'], '', fake)).toMatchObject({ status: 126, stdout: '' });
    // The hook it lets through runs under bash -p too: no BASH_ENV, no function from the environment.
    expect(run(['printf hooked'], '', fake)).toMatchObject({ status: 0, stdout: 'hooked' });
    // No commands at all: everything is refused.
    writeLaunchScript(file, studyShellGuard({}, NOW + HOUR));
    expect(run(['printf hooked']).status).toBe(126);
  });
  it('the note says the ! commands are off too', () => {
    expect(studyNote(NOW + HOUR)).toMatch(/own ! shell commands/);
    expect(studyNote(NOW + HOUR)).toMatch(/prompt editor \(Ctrl\+G, \/memory;/);
  });
  it('lives and goes with its settings file: removed with it, kept by the sweep while it is kept, swept when alone', () => {
    const d = path.join(root, 'launch-guard');
    const a = path.join(d, 'aaaa.settings.json'), b = path.join(d, 'bbbb.settings.json');
    for (const f of [a, b]) { writeLaunchSettings(f, {}); writeLaunchScript(launchGuardFile(f), '#!/bin/bash\n'); }
    writeLaunchScript(path.join(d, 'cccc.shell.sh'), '#!/bin/bash\n'); // its settings file is gone already
    expect(() => launchGuardFile(path.join(d, 'x.json'))).toThrow();
    removeLaunchSettings(a, d);
    expect(fs.existsSync(a) || fs.existsSync(launchGuardFile(a))).toBe(false);
    expect(sweepLaunchDir(new Set([b]), Date.now() + 10 * 60_000, d)).toBe(1);
    expect(fs.readdirSync(d).sort()).toEqual(['bbbb.settings.json', 'bbbb.shell.sh']);
  });
});

describe('the bridge tools a study session keeps', () => {
  it('every tool the bridge mod registers is either kept (read-only) or refused, and the refusal names them all', () => {
    const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'mods', 'codeworks-bridge', 'hooks');
    const names = new Set<string>();
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name)) for (const m of fs.readFileSync(p, 'utf8').matchAll(/name: '([a-z][a-z0-9_]*)'/g)) names.add(m[1]!);
      }
    };
    walk(hooks);
    expect(names.size).toBeGreaterThan(5);
    for (const n of names) expect([...BRIDGE_READ_ONLY, ...BRIDGE_REFUSED], n).toContain(n);
    expect(BRIDGE_READ_ONLY.filter((n) => BRIDGE_REFUSED.includes(n))).toEqual([]);
    expect(studyDisallowed()).toEqual(BRIDGE_REFUSED.map((n) => `mcp__codeworks-bridge__${n}`));
  });
});

describe('the feature: banner route and service', () => {
  it('is always on in both editions and never switchable', () => {
    expect(feature).toMatchObject({ id: 'exam-mode', group: 'none', edition: 'both' });
  });

  it('GET /api/exam-mode says the exam and whether it is held; nothing when there is none or it has ended', async () => {
    const app = Fastify();
    await feature.routes!(app, {} as Ctx, { id: 'exam-mode', isOn: () => true, settings: () => undefined });
    try {
      setExamOptsForTests({ file: path.join(root, 'nothing.json'), uid });
      expect((await app.inject({ method: 'GET', url: '/api/exam-mode' })).json()).toEqual({ exam: null });
      const until = Date.now() + HOUR;
      setExamOptsForTests({ file: flagFile(examFlagText(Date.now(), until)), uid });
      setStudyHoldForTests(true);
      expect((await app.inject({ method: 'GET', url: '/api/exam-mode' })).json()).toMatchObject({ exam: { until, untilText: expect.stringMatching(/^\d\d:\d\d$/), held: true, heldWhy: STUDY_HELD_WHY } });
      setStudyHoldForTests(false);
      const open = (await app.inject({ method: 'GET', url: '/api/exam-mode' })).json();
      expect(open.exam.held).toBe(false);
      expect(open.exam).not.toHaveProperty('heldWhy');
      setExamOptsForTests({ file: flagFile(JSON.stringify({ v: 1, mode: 'study', startedAt: Date.now() - 2 * HOUR, until: Date.now() - HOUR })), uid });
      expect((await app.inject({ method: 'GET', url: '/api/exam-mode' })).json()).toEqual({ exam: null });
    } finally { await app.close(); }
  });

  it('its service wires the study start and puts the default back when it stops', () => {
    const sessions = { studyFor: () => null } as unknown as Sessions;
    const was = sessions.studyFor;
    const stop = feature.service!({ sessions } as unknown as Ctx, { id: 'exam-mode', isOn: () => true, settings: () => undefined });
    expect(sessions.studyFor).not.toBe(was);
    setExamOptsForTests({ file: flagFile(examFlagText(Date.now(), Date.now() + HOUR)), uid, settingsFile: () => path.join(root, 'none.json') });
    setStudyHoldForTests(true);
    expect(sessions.studyFor({ sessionId: 'x', cwd: root, kind: 'project', account: '1' })).toBeNull(); // held
    setStudyHoldForTests(false);
    expect(sessions.studyFor({ sessionId: 'x', cwd: root, kind: 'project', account: '1' })).toMatchObject({ tools: [...STUDY_TOOLS] });
    void stop();
    expect(sessions.studyFor).toBe(was);
  });
});
