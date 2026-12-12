import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { makeCtx, type TestCtx } from './testctx.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../src/ctx.js';
import { PARTS_NOT_ON_BOXES, Sessions, taskFileFor, taskNote, waitingNote, type StartOptions } from '../src/services/sessions.js';
import { paneKeyEnv } from '../src/services/sessionKeys.js';
import { REPO_ROOT } from '../src/config.js';
import { runLaunch, type LaunchEntry } from '../src/features/launch.js';
import type { LaunchInput, LaunchPiece, ServerFeature } from '../src/features/types.js';

// Feature launch parts in a real start: where each piece goes in the claude
// command, that a launch with no parts is exactly today's, and that restart, Restart with Bypass and the account move
// carry every part.

let root: string;
let project: string;
let dir: string;
beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlaunchsess-')));
  project = path.join(root, 'demo');
  fs.mkdirSync(project, { recursive: true });
  dir = path.join(root, 'state', 'launch');
});
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Created = { name: string; cwd: string; argv: string[]; env: Record<string, string> };

const fake = () => {
  const made: Created[] = [];
  const events: Array<{ kind: string; summary: string; payload: Record<string, unknown> }> = [];
  const settings = { projectRoots: [root], allowBypass: false };
  const tmux: Record<string, unknown> = {
    nextName: async () => `cw-demo-${made.length + 1}`,
    create: async (name: string, cwd: string, argv: string[], env: Record<string, string>) => {
      if (tmux.failCreate) throw new Error('tmux said no');
      made.push({ name, cwd, argv, env });
    },
    kill: async () => undefined,
  };
  const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
  const store = { add: (e: { kind: string; summary: string; payload: Record<string, unknown> }) => { events.push(e); return { ...e, id: events.length }; } };
  const s = new Sessions(store as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => settings } as never);
  s.hasSecondAccount = () => true;
  s.accountLogin = async () => ({ loggedIn: true, at: Date.now() });
  s.launchDir = dir;
  /** The features that are on now (a test turns one off by taking it out). */
  let on: LaunchEntry[] = [];
  const wire = (entries: LaunchEntry[]) => { on = entries; s.launchParts = (input) => runLaunch({} as Ctx, input, on, { dir }); };
  const flag = (argv: string[], f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  const all = (argv: string[], f: string) => argv.flatMap((a, i) => (a === f ? [argv[i + 1]] : []));
  return { s, made, events, tmux, wire, flag, all, launch: (id: string) => (s.get(id) as { launch?: Record<string, unknown> } | undefined)?.launch };
};

const feat = (id: string, launch?: (i: LaunchInput) => LaunchPiece | null): LaunchEntry => ({
  feature: { id, title: id, description: id, group: 'eng', edition: 'both', defaultOn: { home: true, clean: true }, ...(launch ? { launch } : {}) } as ServerFeature,
  handle: { id, isOn: () => true, settings: () => undefined },
});

const SID = '0aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

/** The environment with the pane key file's path (a file of each pane's own) shown as <key file>. */
const envShown = (env: Record<string, string>) => {
  const keyNames = new Set(Object.keys(paneKeyEnv('x')));
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, keyNames.has(k) && v ? '<key file>' : v]));
};

describe('a local launch with no feature launch parts is exactly today\'s', () => {
  it('the claude command and its environment, with no parts wired and with the merge wired to no features', async () => {
    const a = fake();
    const b = fake();
    b.wire([feat('quiet'), feat('nothing', () => null), feat('empty', () => ({}))]);
    const o: StartOptions = { project, sessionId: SID, prompt: 'hello' };
    await a.s.start(o);
    await b.s.start(o);
    const name = 'cw-demo-1';
    // Today's command, spelled out: nothing between the system prompt and the prompt, no --settings at all.
    // (Main drops a CLAUDE_CONFIG_DIR CodeWorks itself was started with, as it always has.)
    const unset = process.env.CLAUDE_CONFIG_DIR !== undefined ? ['env', '-u', 'CLAUDE_CONFIG_DIR'] : [];
    expect(a.made[0].argv).toEqual([
      ...unset, 'claude', '--session-id', SID, '--model', 'opus', '--permission-mode', 'manual', '--name', name,
      '--plugin-dir', path.join(REPO_ROOT, 'mods', 'codeworks-bridge'),
      '--append-system-prompt', [taskNote(taskFileFor(project, SID)), waitingNote()].join('\n\n'),
      '--', 'hello',
    ]);
    expect(b.made[0].argv).toEqual(a.made[0].argv);
    expect(b.made[0].argv.join('\n')).not.toContain('--settings');
    const envA = a.made[0].env;
    expect(Object.keys(envA)).toEqual(['CODEWORKS_TMUX', ...Object.keys(paneKeyEnv('x')), 'COLORTERM']);
    expect(envShown(b.made[0].env)).toEqual(envShown(envA));
    expect(envShown(envA)).toMatchObject({ CODEWORKS_TMUX: name, COLORTERM: 'truecolor' });
    // The launch record has no parts, and the timeline only the launch.
    expect(a.launch(SID)).not.toHaveProperty('parts');
    expect(b.launch(SID)).not.toHaveProperty('parts');
    expect(b.events.map((e) => e.kind)).toEqual(a.events.map((e) => e.kind));
    expect(b.events.find((e) => e.kind === 'cw_session_launch')?.payload).toEqual(a.events.find((e) => e.kind === 'cw_session_launch')?.payload);
    expect(fs.existsSync(path.join(dir, `${SID}.settings.json`))).toBe(false);
  });

  it('a folder session too (its own state folder as --add-dir, its folder note)', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlaunchfolder-')));
    try {
      const a = fake();
      const b = fake();
      b.wire([feat('quiet'), feat('nothing', () => null)]);
      const id = '3aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
      await a.s.start({ project: outside, allowFolder: true, sessionId: id });
      await b.s.start({ project: outside, allowFolder: true, sessionId: id });
      const argv = a.made[0].argv;
      expect(f0(argv, '--add-dir')).toHaveLength(1);
      expect(argv).not.toContain('--settings');
      expect(b.made[0].argv).toEqual(argv);
      expect(envShown(b.made[0].env)).toEqual(envShown(a.made[0].env));
      expect(a.launch(id)).toMatchObject({ kind: 'folder' });
      expect(b.launch(id)).not.toHaveProperty('parts');
      expect(b.events.find((e) => e.kind === 'cw_session_launch')?.payload).toEqual(a.events.find((e) => e.kind === 'cw_session_launch')?.payload);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });
});

/** Every value of a flag in a command. */
const f0 = (argv: string[], flag: string) => argv.flatMap((x, i) => (x === flag ? [argv[i + 1]] : []));

describe('where each piece goes', () => {
  it('plugin folders after the mods, write folders as --add-dir, the note after CodeWorks\' own, --settings and args before the prompt', async () => {
    const f = fake();
    f.s.modsForLaunch = () => ({ dirs: ['/mods/store/m1'], keys: ['m1'] });
    f.wire([
      feat('bb', () => ({ args: ['--verbose'], env: { BB_FILE: '/b' }, promptNote: 'Bee note.', settings: { permissions: { deny: ['WebFetch'] } }, dirs: [{ path: '/srv/read', access: 'read' }] })),
      feat('aa', (i) => ({ pluginDirs: ['/plug/a'], dirs: [{ path: '/srv/write', access: 'write' }], env: { AA_FILE: String(i.options) } })),
    ]);
    const r = await f.s.start({ project, prompt: 'go on', parts: { aa: 'opt-a' } });
    const { argv, env } = f.made[0];
    expect(f.all(argv, '--plugin-dir').slice(1)).toEqual(['/mods/store/m1', '/plug/a']);
    expect(f.all(argv, '--add-dir')).toEqual(['/srv/write']);
    expect(f.flag(argv, '--append-system-prompt')).toMatch(/\n\nBee note\.$/);
    const file = f.flag(argv, '--settings')!;
    expect(file).toBe(path.join(dir, `${r.sessionId}.settings.json`));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ permissions: { deny: ['WebFetch'], allow: ['Read(//srv/read/**)'] } });
    expect(argv.slice(argv.indexOf('--settings'))).toEqual(['--settings', file, '--verbose', '--', 'go on']);
    expect(env).toMatchObject({ AA_FILE: 'opt-a', BB_FILE: '/b', CODEWORKS_TMUX: r.tmux, COLORTERM: 'truecolor' });
    expect(f.launch(r.sessionId)?.parts).toEqual({ aa: { options: 'opt-a' } });
    expect(f.events.find((e) => e.kind === 'cw_session_launch')?.payload.parts).toEqual(['aa']);
    // Closing the session removes its settings file.
    await f.s.kill(r.tmux);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('a pane that ended on its own takes its settings file with it (the reconcile pass)', async () => {
    const f = fake();
    f.wire([feat('aa', () => ({ settings: { sandbox: { enabled: true } } }))]);
    const r = await f.s.start({ project });
    const file = path.join(dir, `${r.sessionId}.settings.json`);
    expect(fs.existsSync(file)).toBe(true);
    let listed: Array<{ name: string; dead?: boolean }> = [{ name: r.tmux }];
    f.tmux.list = async () => listed;
    await f.s.reconcile();
    expect(fs.existsSync(file)).toBe(true); // still running
    listed = [{ name: r.tmux, dead: true }]; // Claude exited: its pane is dead
    f.tmux.screen = async () => '';
    f.tmux.killId = async () => undefined;
    await f.s.reconcile();
    expect(f.s.get(r.sessionId)?.tmux).toBeUndefined();
    expect(fs.existsSync(file)).toBe(false);
  });

  it('after a /clear, a resume of the old id gets a settings file of its own: the pane still running keeps the one it read', async () => {
    const f = fake();
    f.wire([feat('aa', () => ({ settings: { sandbox: { enabled: true } } }))]);
    const r = await f.s.start({ project });
    const first = path.join(dir, `${r.sessionId}.settings.json`);
    // The pane goes on as another conversation (what a /clear does: the pane is mapped to the new id).
    (f.s as unknown as { tmuxMap: Record<string, string> }).tmuxMap[r.tmux] = '4aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await f.s.start({ project, resume: r.sessionId });
    const second = f.flag(f.made[1].argv, '--settings')!;
    expect(second).not.toBe(first);
    expect(path.basename(second)).toMatch(new RegExp(`^${r.sessionId}-[0-9a-z]+\\.settings\\.json$`));
    expect(fs.existsSync(first)).toBe(true);
    expect(fs.existsSync(second)).toBe(true);
    // Closing the new pane takes only its own file.
    await f.s.kill(f.made[1].name);
    expect(fs.existsSync(second)).toBe(false);
    expect(fs.existsSync(first)).toBe(true);
  });

  it('a part left out or two parts clashing show on the timeline, and the start goes on', async () => {
    const f = fake();
    f.wire([
      feat('aa', () => ({ args: ['--model', 'haiku'] })),
      feat('bb', () => ({ env: { SAME: '1' } })),
      feat('cc', () => ({ env: { SAME: '2' } })),
    ]);
    const r = await f.s.start({ project });
    expect(f.flag(f.made[0].argv, '--model')).toBe('opus');
    expect(f.made[0].env.SAME).toBe('1');
    const skip = f.events.find((e) => e.kind === 'cw_launch_skip');
    expect(skip).toMatchObject({ summary: "Left out the launch part of aa: args: --model is CodeWorks' own", payload: { feature: 'aa' } });
    expect(f.events.find((e) => e.kind === 'cw_launch_conflict')?.summary).toMatch(/^Feature launch parts clashed: env SAME: bb set it, kept; cc wanted/);
    expect(f.s.get(r.sessionId)?.tmux).toBe(r.tmux);
  });

  it('the merge itself failing never stops the start', async () => {
    const f = fake();
    f.s.launchParts = async () => { throw new Error('loader broke'); };
    const r = await f.s.start({ project });
    expect(f.s.get(r.sessionId)?.tmux).toBe(r.tmux);
    expect(f.events.find((e) => e.kind === 'cw_launch_skip')?.summary).toBe('Started without feature launch parts: feature launch parts failed: loader broke');
  });

  it('a start that fails takes back the settings file it wrote', async () => {
    const f = fake();
    f.wire([feat('aa', () => ({ settings: { sandbox: { enabled: true } } }))]);
    f.tmux.failCreate = true;
    await expect(f.s.start({ project, sessionId: '1aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' })).rejects.toThrow('tmux said no');
    expect(fs.existsSync(path.join(dir, '1aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.settings.json'))).toBe(false);
  });
});

describe('restart, Restart with Bypass and the account move carry every part', () => {
  it('each relaunch calls every on part again with restart: true, its saved options and what it carried', async () => {
    const f = fake();
    const seen: LaunchInput[] = [];
    const counter = feat('counter', (i) => {
      seen.push(i);
      const n = ((i.carried as { n?: number } | undefined)?.n ?? 0) + 1;
      return { carry: { n }, settings: { permissions: { deny: [`Read(./count-${n})`] } }, env: { COUNTER_LEVEL: String((i.options as { level: number }).level) } };
    });
    const marker = feat('marker', (i) => ({ args: ['--verbose'], carry: i.options }));
    f.wire([counter, marker]);
    const r = await f.s.start({ project, parts: { counter: { level: 3 }, marker: 'm' } });
    expect(seen[0]).toMatchObject({ restart: false, resume: false, options: { level: 3 }, carried: undefined, project, kind: 'project', account: '1' });
    expect(f.launch(r.sessionId)?.parts).toEqual({ counter: { options: { level: 3 }, carry: { n: 1 } }, marker: { options: 'm', carry: 'm' } });

    const a = await f.s.restart(r.tmux);
    const b = await f.s.restartWithBypass(a.tmux);
    const c = await f.s.moveAccount(b.tmux);
    expect(c.account).toBe('2');
    expect(seen.slice(1).map((i) => ({ restart: i.restart, options: i.options, carried: i.carried, account: i.account }))).toEqual([
      { restart: true, options: { level: 3 }, carried: { n: 1 }, account: '1' },
      { restart: true, options: { level: 3 }, carried: { n: 2 }, account: '1' },
      { restart: true, options: { level: 3 }, carried: { n: 3 }, account: '2' },
    ]);
    for (const m of f.made.slice(1)) {
      expect(m.argv).toContain('--verbose'); // every part found again
      expect(m.env.COUNTER_LEVEL).toBe('3');
      expect(f.flag(m.argv, '--settings')).toBe(path.join(dir, `${r.sessionId}.settings.json`));
    }
    expect(JSON.parse(fs.readFileSync(path.join(dir, `${r.sessionId}.settings.json`), 'utf8'))).toEqual({ permissions: { deny: ['Read(./count-4)'] } });
    expect(f.launch(r.sessionId)).toMatchObject({ account: '2', parts: { counter: { options: { level: 3 }, carry: { n: 4 } }, marker: { options: 'm', carry: 'm' } } });
    expect(f.events.filter((e) => e.kind === 'cw_session_launch').map((e) => e.payload.restart ?? false)).toEqual([false, true, true, true]);

    // Turned off since: its saved part is dropped, and the restart's launch event names it.
    f.wire([counter]);
    await f.s.restart(c.tmux);
    expect(f.made.at(-1)!.argv).not.toContain('--verbose');
    expect(f.launch(r.sessionId)?.parts).toEqual({ counter: { options: { level: 3 }, carry: { n: 5 } } });
    const last = f.events.filter((e) => e.kind === 'cw_session_launch').at(-1)!;
    expect(last.summary).toMatch(/left out the launch parts of marker \(turned off\)$/);
    expect(last.payload).toMatchObject({ restart: true, partsDropped: ['marker'] });
    expect(f.events.filter((e) => e.kind === 'cw_launch_skip')).toEqual([]); // said once, on the launch itself

    // All off: no --settings, no parts kept.
    f.wire([]);
    const d = f.made.at(-1)!.name;
    await f.s.restart(d);
    expect(f.made.at(-1)!.argv).not.toContain('--settings');
    expect(f.launch(r.sessionId)).not.toHaveProperty('parts');
  });

  it('a plain resume is not a restart: the part gets the values sent, not what was carried', async () => {
    const f = fake();
    const seen: LaunchInput[] = [];
    f.wire([feat('aa', (i) => { seen.push(i); return { carry: 'c' }; })]);
    const r = await f.s.start({ project, parts: { aa: 1 } });
    await f.s.kill(r.tmux);
    await f.s.start({ project, resume: r.sessionId, parts: { aa: 2 } });
    expect(seen[1]).toMatchObject({ resume: true, restart: false, options: 2, carried: undefined });
  });

  it("a box session's launch event says feature launch parts aren't used there", () => {
    expect(PARTS_NOT_ON_BOXES).toBe("Feature launch parts aren't used on other boxes");
  });
});

describe('POST /api/sessions: parts', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  beforeAll(async () => { t = makeCtx(['/srv/www']); app = await buildApp(t.ctx, []); });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  const post = (payload: unknown) => app.inject({ method: 'POST', url: '/api/sessions', payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });

  it('passes each feature\'s value on, drops what is too big or not a feature id, and leaves parts out when nothing is left', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-test-1', sessionId: 'sid' });
    try {
      expect((await post({ project: '/srv/www/test', parts: { walls: { level: 'standard' }, 'No Good': 1, big: 'x'.repeat(17 * 1024) } })).statusCode).toBe(200);
      expect((await post({ project: '/srv/www/test', parts: 'nope' })).statusCode).toBe(200);
      expect((await post({ project: '/srv/www/test' })).statusCode).toBe(200);
      expect(start.mock.calls[0][0].parts).toEqual({ walls: { level: 'standard' } });
      expect('parts' in start.mock.calls[1][0]).toBe(false);
      expect('parts' in start.mock.calls[2][0]).toBe(false);
    } finally { start.mockRestore(); }
  });
});
