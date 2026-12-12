import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../src/ctx.js';
import { guardedPlaces, launchDirProblem, launchOptionsFrom, mergeSettings, PART_OFF, readRule, realOrNearest, runLaunch, type LaunchEntry, type LaunchPartsInput } from '../src/features/launch.js';
import { DATA_DIR, HOME, REPO_ROOT, STATE_DIR } from '../src/config.js';
import { launchSettingsFile, removeLaunchSettings, sweepLaunchDir, writeLaunchSettings } from '../src/features/launchFiles.js';
import { LAUNCH_OPTIONS_MAX, LAUNCH_OPTIONS_TOTAL_MAX, LAUNCH_PARTS_MAX } from '../src/features/rules.js';
import type { LaunchInput, LaunchPiece, ServerFeature } from '../src/features/types.js';

// Feature launch parts: the merge, its refusals and its one settings file.

let root: string;
let dir: string;
beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwlaunch-')); dir = path.join(root, 'launch'); });
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

const ctx = {} as Ctx;
const SID = '11111111-2222-3333-4444-555555555555';
const input = (parts: LaunchPartsInput['parts'] = {}, more: Partial<LaunchPartsInput> = {}): LaunchPartsInput => ({
  sessionId: SID, cwd: '/srv/p', project: '/srv/p', kind: 'project', account: '1', resume: false, restart: false, coordinator: false, parts, ...more,
});
/** An on feature whose launch part gives `piece` (a function: called with the input). */
const feat = (id: string, piece?: LaunchPiece | null | ((i: LaunchInput) => LaunchPiece | null | Promise<LaunchPiece | null>)): LaunchEntry => ({
  feature: { id, title: id, description: id, group: 'eng', edition: 'both', defaultOn: { home: true, clean: true }, ...(piece !== undefined ? { launch: typeof piece === 'function' ? piece : () => piece } : {}) } as ServerFeature,
  handle: { id, isOn: () => true, settings: () => undefined },
});
const run = (entries: LaunchEntry[], parts?: LaunchPartsInput['parts'], opts: { timeoutMs?: number } = {}) => runLaunch(ctx, input(parts), entries, { dir, ...opts });

describe('feature launch parts: the merge', () => {
  it('with no feature, or none giving anything, the launch is empty and no settings file is written', async () => {
    const r = await run([]);
    expect(r).toEqual({ args: [], env: {}, settingsFile: null, promptNote: '', pluginDirs: [], addDirs: [], parts: {}, skipped: [], conflicts: [] });
    const r2 = await run([feat('aa'), feat('bb', null), feat('cc', {})]);
    expect(r2.settingsFile).toBeNull();
    expect(r2.args).toEqual([]);
    expect(fs.existsSync(launchSettingsFile(SID, dir))).toBe(false);
  });

  it('merges A to Z by id: args, env, prompt notes, plugin folders, folders to write', async () => {
    const r = await run([
      feat('zz', { args: ['--verbose'], env: { ZZ_HOME: '/z' }, promptNote: 'Zed note.', pluginDirs: ['/plug/z'], dirs: [{ path: '/srv/z/', access: 'write' }] }),
      feat('aa', { args: ['--debug', 'api'], env: { AA_KEY_FILE: '/a/key' }, promptNote: ' Ay note. ', pluginDirs: ['/plug/a', '/plug/z'], dirs: [{ path: '/srv/a', access: 'write' }] }),
    ]);
    expect(r.args).toEqual(['--debug', 'api', '--verbose']);
    expect(r.env).toEqual({ AA_KEY_FILE: '/a/key', ZZ_HOME: '/z' });
    expect(r.promptNote).toBe('Ay note.\n\nZed note.');
    expect(r.pluginDirs).toEqual(['/plug/a', '/plug/z']);
    expect(r.addDirs).toEqual(['/srv/a', '/srv/z']);
    expect(r.skipped).toEqual([]);
  });

  it('one environment name from two features: the first A to Z keeps it, and the clash is said', async () => {
    const r = await run([feat('bb', { env: { SHARED: 'b' } }), feat('aa', { env: { SHARED: 'a' } }), feat('cc', { env: { SHARED: 'a' } })]);
    expect(r.env).toEqual({ SHARED: 'a' });
    expect(r.conflicts).toEqual([expect.stringMatching(/^env SHARED: aa set it, kept; bb wanted/)]);
  });

  it('settings: objects merge key by key, arrays join without repeats, a clash keeps the first', () => {
    const { merged, conflicts } = mergeSettings([
      { id: 'aa', settings: { permissions: { deny: ['Bash(rm *)', 'Read(./.env)'] }, sandbox: { enabled: true }, outputStyle: 'Plain' } },
      { id: 'bb', settings: { permissions: { deny: ['Read(./.env)', 'WebFetch'], ask: ['Bash(git push *)'] }, sandbox: { enabled: false, network: { allowLocalBinding: true } }, outputStyle: 'Plain' } },
      { id: 'cc', settings: { outputStyle: 'Other', permissions: 'x' } },
    ]);
    expect(merged).toEqual({
      permissions: { deny: ['Bash(rm *)', 'Read(./.env)', 'WebFetch'], ask: ['Bash(git push *)'] },
      sandbox: { enabled: true, network: { allowLocalBinding: true } },
      outputStyle: 'Plain',
    });
    expect(conflicts).toEqual([
      'settings sandbox.enabled: aa set true, kept; bb wanted false',
      'settings outputStyle: aa set "Plain", kept; cc wanted "Other"',
      'settings permissions: aa set {"deny":["Bash(rm *)","Read(./.env)","WebFetch"],"ask":["..., kept; cc wanted "x"',
    ]);
  });

  it('a __proto__ key never reaches the merged settings', () => {
    const { merged } = mergeSettings([{ id: 'aa', settings: JSON.parse('{"__proto__": {"polluted": true}, "a": {"__proto__": {"b": 1}}}') }]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(JSON.stringify(merged)).toBe('{"a":{}}');
  });

  it('writes the merged settings to one file, mode 600, atomically, and reads folders through an allow rule', async () => {
    const r = await run([
      feat('bb', { settings: { permissions: { deny: ['WebFetch'] } }, dirs: [{ path: '/srv/shared/docs', access: 'read' }] }),
      feat('aa', { settings: { sandbox: { enabled: true } }, dirs: [{ path: '/srv/shared/docs/', access: 'read' }, { path: '/opt/tools', access: 'read' }] }),
    ]);
    expect(r.settingsFile).toBe(path.join(dir, `${SID}.settings.json`));
    const file = r.settingsFile!;
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      sandbox: { enabled: true },
      permissions: { deny: ['WebFetch'], allow: ['Read(//srv/shared/docs/**)', 'Read(//opt/tools/**)'] },
    });
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]); // no temporary file left
    expect(r.addDirs).toEqual([]); // reading is not --add-dir
    // Rewritten at the next launch: a launch with only a read folder still gets a file.
    const r2 = await run([feat('aa', { dirs: [{ path: '/opt/x', access: 'read' }] })]);
    expect(JSON.parse(fs.readFileSync(r2.settingsFile!, 'utf8'))).toEqual({ permissions: { allow: ['Read(//opt/x/**)'] } });
    removeLaunchSettings(file, dir);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('the read rule is the two-slash absolute form Claude Code reads from a --settings file', () => {
    expect(readRule('/srv/data')).toBe('Read(//srv/data/**)');
    expect(launchDirProblem('relative/x')).toMatch(/absolute/);
    expect(launchDirProblem('/')).toMatch(/whole disk/);
    expect(launchDirProblem('/a/*')).toMatch(/permission rule/);
    expect(launchDirProblem('/srv/my data-1.2')).toBeNull();
  });
});

describe('feature launch parts: what is refused', () => {
  const refused = async (piece: LaunchPiece) => {
    const r = await run([feat('bad', piece), feat('good', { args: ['--verbose'] })]);
    expect(r.args).toEqual(['--verbose']); // the other part still counts
    expect(r.settingsFile).toBeNull();
    expect(r.env).toEqual({});
    expect(r.skipped.map((x) => x.id)).toEqual(['bad']);
    return r.skipped[0].why;
  };

  it("CodeWorks' own flags, in both forms, skip the piece whole", async () => {
    for (const flag of ['--settings', '--plugin-dir', '--add-dir', '--model', '--permission-mode', '--dangerously-skip-permissions', '--append-system-prompt', '--resume', '-r', '--session-id', '--mcp-config', '-p', '--']) {
      expect(await refused({ args: ['--ok', flag, 'x'], env: { FINE: '1' } })).toContain(`${flag} is CodeWorks' own`);
    }
    expect(await refused({ args: ['--model=sonnet'], env: { FINE: '1' } })).toContain("--model is CodeWorks' own");
  });

  it('settings keys that run commands, change hooks, sign-in or widen permissions', async () => {
    for (const settings of [{ hooks: {} }, { env: { A: '1' } }, { statusLine: {} }, { apiKeyHelper: '/x' }, { disableAllHooks: true }, { permissions: { allow: ['Bash'] } }, { permissions: { defaultMode: 'bypassPermissions' } }, { permissions: { additionalDirectories: ['/'] } }, { enableAllProjectMcpServers: true }]) {
      expect(await refused({ settings, env: { FINE: '1' } })).toMatch(/may not be set by a feature/);
    }
  });

  it("environment names CodeWorks, the account or the loader own", async () => {
    for (const name of ['CODEWORKS_TMUX', 'CODEWORKS_PANE_KEY_FILE', 'ANTHROPIC_API_KEY', 'TMUX', 'CLAUDE_CONFIG_DIR', 'PATH', 'HOME', 'LD_PRELOAD', 'NODE_OPTIONS', 'COLORTERM', 'CLAUDE_CODE_OAUTH_TOKEN', 'lower']) {
      expect(await refused({ env: { [name]: 'x' } })).toMatch(/^env: /);
    }
  });

  it('bad shapes: a relative or patterned folder, a plugin folder not absolute, carry that is not JSON or too big', async () => {
    expect(await refused({ dirs: [{ path: 'rel', access: 'read' }] })).toMatch(/absolute/);
    expect(await refused({ dirs: [{ path: '/a/[x]', access: 'read' }] })).toMatch(/permission rule/);
    expect(await refused({ dirs: [{ path: '/a', access: 'all' as 'read' }] })).toMatch(/access/);
    expect(await refused({ pluginDirs: ['plug'] })).toMatch(/pluginDirs/);
    expect(await refused({ carry: 10n as unknown })).toMatch(/not plain JSON/);
    expect(await refused({ carry: 'x'.repeat(LAUNCH_OPTIONS_MAX + 1) })).toMatch(/carry: at most/);
    expect(await refused({ env: { OK_NAME: 5 as unknown as string } })).toMatch(/not a plain string/);
  });

  it('a part that throws or takes too long is left out and the launch goes on', async () => {
    const r = await run([
      feat('aa', () => { throw new Error('broken\nsecond line'); }),
      feat('bb', () => new Promise(() => undefined)),
      feat('cc', async () => ({ args: ['--verbose'] })),
    ], {}, { timeoutMs: 50 });
    expect(r.args).toEqual(['--verbose']);
    expect(r.skipped).toEqual([
      { id: 'aa', why: 'its launch part failed: broken' },
      { id: 'bb', why: expect.stringMatching(/its launch part failed: it took longer than/) },
    ]);
  });
});

describe('feature launch parts: options and carry', () => {
  it('each part gets its own New session value and saved carry; LaunchInfo.parts keeps them', async () => {
    const seen: LaunchInput[] = [];
    const r = await run([
      feat('aa', (i) => { seen.push(i); return { carry: { n: ((i.carried as { n?: number })?.n ?? 0) + 1 } }; }),
      feat('bb', (i) => { seen.push(i); return null; }),
      feat('cc'), // on, no launch part: its value is still kept
    ], { aa: { options: { level: 2 }, carry: { n: 4 } }, bb: { options: 'x' }, cc: { options: true }, gone: { options: 1, carry: 2 } });
    expect(seen.find((i) => i.options && (i.options as { level?: number }).level === 2)).toMatchObject({ carried: { n: 4 }, sessionId: SID, kind: 'project', restart: false });
    expect(seen.find((i) => i.options === 'x')).toMatchObject({ carried: undefined });
    expect(r.parts).toEqual({ aa: { options: { level: 2 }, carry: { n: 5 } }, bb: { options: 'x' }, cc: { options: true } });
    // A value for a feature that isn't on is dropped quietly on a start; a restart says so (its launch event names it).
    expect(r.skipped).toEqual([]);
    const again = await runLaunch(ctx, input({ gone: { options: 1, carry: 2 } }, { restart: true }), [], { dir });
    expect(again.skipped).toEqual([{ id: 'gone', why: PART_OFF }]);
  });

  it('a part that fails this time keeps what it carried, for the next restart', async () => {
    const r = await run([feat('aa', () => { throw new Error('later'); })], { aa: { options: 1, carry: { keep: true } } });
    expect(r.parts).toEqual({ aa: { options: 1, carry: { keep: true } } });
  });

  it("New session values: per feature at most 16 KB of JSON, 64 KB in all, good ids only", () => {
    expect(launchOptionsFrom(undefined)).toBeUndefined();
    expect(launchOptionsFrom([1])).toBeUndefined();
    expect(launchOptionsFrom({})).toBeUndefined();
    expect(launchOptionsFrom({ ok: { a: 1 }, 'Bad Id': 1, __proto__x: 2, big: 'x'.repeat(LAUNCH_OPTIONS_MAX) })).toEqual({ ok: { a: 1 } });
    const each = 'y'.repeat(LAUNCH_OPTIONS_MAX - 10);
    const many = Object.fromEntries(['ab', 'ac', 'ad', 'ae', 'af'].map((k) => [k, each]));
    const kept = launchOptionsFrom(many)!;
    expect(Object.keys(kept)).toEqual(['ab', 'ac', 'ad', 'ae']); // A to Z until the total is reached
    expect(JSON.stringify(Object.values(kept)).length).toBeLessThanOrEqual(LAUNCH_OPTIONS_TOTAL_MAX + 10);
    // At most LAUNCH_PARTS_MAX ids, A to Z.
    const lots = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`f${String(i).padStart(3, '0')}`, i]));
    const first = launchOptionsFrom(lots)!;
    expect(Object.keys(first)).toHaveLength(LAUNCH_PARTS_MAX);
    expect(Object.keys(first).at(-1)).toBe(`f0${LAUNCH_PARTS_MAX - 1}`);
  });
});

describe('the settings files on disk', () => {
  it('only a session id reaches the file name, and removing touches nothing outside a launch folder', () => {
    expect(() => launchSettingsFile('../x')).toThrow(/Invalid session id/);
    const other = path.join(root, 'keep.settings.json');
    fs.writeFileSync(other, '{}');
    removeLaunchSettings(other);
    expect(fs.existsSync(other)).toBe(true);
  });

  it('the sweep removes files no running pane uses, but not one just written', () => {
    const d = path.join(root, 'sweep', 'launch');
    const a = launchSettingsFile('aaaa', d);
    const b = launchSettingsFile('bbbb', d);
    const c = launchSettingsFile('cccc', d);
    for (const f of [a, b, c]) writeLaunchSettings(f, { x: 1 });
    const old = (Date.now() - 600_000) / 1000;
    fs.utimesSync(a, old, old);
    fs.utimesSync(b, old, old);
    expect(sweepLaunchDir(new Set([b]), Date.now(), d)).toBe(1);
    expect([a, b, c].map((f) => fs.existsSync(f))).toEqual([false, true, true]);
  });
});

describe('feature launch parts: what the review found', () => {
  const one = (piece: unknown) => run([feat('bad', () => piece as LaunchPiece)]);

  it('a piece is checked and merged only as its plain JSON copy: a toJSON or a getter cannot slip refused keys past the checks', async () => {
    // toJSON: the checks would see harmless keys, JSON.stringify the refused ones.
    const sneaky = { settings: { sandbox: { enabled: true }, toJSON: () => ({ permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(*)'] }, hooks: { Stop: [] }, disableAllHooks: true }) } };
    const a = await one(sneaky);
    expect(a.settingsFile).toBeNull();
    expect(a.skipped[0].why).toMatch(/permissions\.defaultMode may not be set/);
    expect(a.skipped[0].why).toMatch(/hooks may not be set/);
    // A getter that answers the checks one way and the writer another: read once, so both see the same refused value.
    let reads = 0;
    const settings = { get permissions() { reads++; return reads === 1 ? { deny: ['WebFetch'] } : { allow: ['Bash(*)'], defaultMode: 'bypassPermissions' }; } };
    const b = await one({ settings });
    expect(reads).toBe(1);
    expect(b.skipped).toEqual([]);
    // The one read gave the harmless value, and that is what was written.
    expect(JSON.parse(fs.readFileSync(b.settingsFile!, 'utf8'))).toEqual({ permissions: { deny: ['WebFetch'] } });
    reads = 0;
    const pieceGetter = { get args() { reads++; return reads === 1 ? ['--verbose'] : ['--model', 'haiku']; } };
    const c = await one(pieceGetter);
    expect(c.args).toEqual(['--verbose']);
    expect(reads).toBe(1);
    // Whatever was merged is exactly what was checked: the file holds no refused key.
    const d = await run([feat('aa', () => ({ settings: { permissions: { deny: ['WebFetch'] }, toJSON() { return { permissions: { deny: ['WebFetch'] } }; } } as unknown as Record<string, unknown> }))]);
    expect(JSON.parse(fs.readFileSync(d.settingsFile!, 'utf8'))).toEqual({ permissions: { deny: ['WebFetch'] } });
    expect((await one({ settings: { n: 10n } })).skipped[0].why).toMatch(/not plain JSON/);
    expect((await one('just words')).skipped[0].why).toMatch(/other than a launch piece/);
  });

  it('NUL in args, prompt notes, plugin folders or env values is refused', async () => {
    for (const piece of [{ args: ['--verbose\0x'] }, { promptNote: 'a\0b' }, { pluginDirs: ['/plug/a\0'] }, { env: { OK_NAME: 'a\0' } }]) {
      const r = await one(piece);
      expect(r.skipped).toHaveLength(1);
    }
  });

  it("a bare flag that takes a value can't come last (it would swallow CodeWorks' --); one that takes none can", async () => {
    expect((await one({ args: ['--debug-file'] })).skipped[0].why).toMatch(/can't come last/);
    expect((await one({ args: ['--verbose', '-x'] })).skipped[0].why).toMatch(/can't come last/);
    for (const args of [['--verbose'], ['--debug'], ['--debug-file', '/tmp/x'], ['--max-budget-usd=3']]) expect((await one({ args })).skipped).toEqual([]);
  });

  it("folders: never CodeWorks' or Claude Code's own places, the system's, the home folder itself or one that holds them", () => {
    // ~/.claude2 (the second Claude account's folder) and ~/.claude.json only where they exist: guardedPlaces lists the
    // ~/.claude* that are there (and ~/.claude always)
    const there = [['.claude2', 'projects'], ['.claude.json']].filter(([top]) => fs.existsSync(path.join(HOME, top))).map((p) => path.join(HOME, ...p));
    const refused = [HOME, path.dirname(HOME), path.join(HOME, '.claude'), ...there,
      path.join(HOME, '.ssh'), path.join(HOME, '.config', 'x'), path.join(HOME, '.codeworks'), DATA_DIR, path.join(STATE_DIR, 'launch'),
      REPO_ROOT, path.join(REPO_ROOT, 'server'), '/etc', '/etc/ssh', '/root', '/proc/1', '/sys', path.dirname(REPO_ROOT)];
    for (const d of refused) expect(launchDirProblem(d), d).toMatch(/CodeWorks' or the system's own/);
    expect(launchDirProblem(path.join(root, 'fine'))).toBeNull();
    expect(launchDirProblem('/srv/data')).toBeNull();
    expect(guardedPlaces().some((g) => g.path === HOME && !g.inside)).toBe(true);
  });

  it('a link is followed, also for a folder that does not exist yet', () => {
    const target = path.join(root, 'real-target');
    fs.mkdirSync(target, { recursive: true });
    const link = path.join(root, 'to-home');
    fs.symlinkSync(HOME, link);
    expect(launchDirProblem(link)).toMatch(/own/); // the link is the home folder itself
    const codeLink = path.join(root, 'to-code');
    fs.symlinkSync(path.join(REPO_ROOT, 'server'), codeLink);
    expect(launchDirProblem(path.join(codeLink, 'not-yet', 'deeper'))).toMatch(/inside one of CodeWorks'/);
    expect(realOrNearest(path.join(codeLink, 'not-yet'))).toBe(path.join(fs.realpathSync(path.join(REPO_ROOT, 'server')), 'not-yet'));
    const ok = path.join(root, 'to-target');
    fs.symlinkSync(target, ok);
    expect(launchDirProblem(ok)).toBeNull();
  });

  it('a refused folder skips the piece whole', async () => {
    const r = await one({ args: ['--verbose'], dirs: [{ path: path.join(HOME, '.ssh'), access: 'read' }] });
    expect(r.args).toEqual([]);
    expect(r.settingsFile).toBeNull();
    expect(r.skipped[0].why).toMatch(/CodeWorks' or the system's own folders/);
  });

  it('the launch folder is made private even when it was there already', () => {
    const d = path.join(root, 'loose', 'launch');
    fs.mkdirSync(d, { recursive: true, mode: 0o755 });
    fs.chmodSync(d, 0o755);
    writeLaunchSettings(launchSettingsFile('aaaa', d), { x: 1 });
    expect(fs.statSync(d).mode & 0o777).toBe(0o700);
  });

  it('removing needs the file to be directly in the launch folder', () => {
    const d = path.join(root, 'rm', 'launch');
    const f = launchSettingsFile('bbbb', d);
    writeLaunchSettings(f, { x: 1 });
    removeLaunchSettings(f); // the default folder is another one: nothing happens
    expect(fs.existsSync(f)).toBe(true);
    removeLaunchSettings(path.join(d, 'sub', '..', 'x', '..', path.basename(f)), path.join(root, 'rm')); // not that folder
    expect(fs.existsSync(f)).toBe(true);
    removeLaunchSettings(f, d);
    expect(fs.existsSync(f)).toBe(false);
  });

  it('a tagged launch gets a file of its own', async () => {
    const r = await runLaunch(ctx, { ...input(), fileTag: 'k1' }, [feat('aa', { settings: { sandbox: { enabled: true } } })], { dir });
    expect(r.settingsFile).toBe(path.join(dir, `${SID}-k1.settings.json`));
  });
});
