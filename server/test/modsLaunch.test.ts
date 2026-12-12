import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Sessions } from '../src/services/sessions.js';

// The Mods window's mods load through Sessions.start: one --plugin-dir per mod on for the
// session's project, after the bridge's; every resume, restart, account move and coordinator start asks again, so a
// session always gets the project's current list; a failure there never stops a start; never --safe-mode.

let root: string;
let project: string;
beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwmodslaunch-')));
  project = path.join(root, 'demo');
  fs.mkdirSync(path.join(project, 'web'), { recursive: true });
});
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

const fake = () => {
  const argvs: string[][] = [];
  const settings = { projectRoots: [root], allowBypass: false };
  const tmux = {
    nextName: async () => `cw-demo-${argvs.length + 1}`,
    create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); },
    kill: async () => undefined,
  };
  const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
  const store = { add: (e: unknown) => ({ ...(e as object), id: 1 }) };
  const s = new Sessions(store as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => settings } as never);
  s.hasSecondAccount = () => true;
  s.accountLogin = async () => ({ loggedIn: true, at: Date.now() });
  const asked: string[] = [];
  let dirs: string[] = ['/mods/store/a-aaaaaaaaaaaa-11111111'];
  s.modsForLaunch = (p) => { asked.push(p); return { dirs, keys: dirs.map((d) => path.basename(d)) }; };
  const pluginDirs = (argv: string[]) => argv.flatMap((a, i) => (a === '--plugin-dir' ? [argv[i + 1]] : []));
  return { s, argvs, asked, pluginDirs, setDirs: (d: string[]) => { dirs = d; } };
};

describe('loading a project\'s mods', () => {
  it('adds one --plugin-dir per mod after the bridge and records which it loaded', async () => {
    const f = fake();
    const r = await f.s.start({ project: path.join(project, 'web') });
    expect(f.asked).toEqual([project]); // the project, not the subfolder it started in
    const dirs = f.pluginDirs(f.argvs[0]);
    expect(dirs.slice(-1)).toEqual(['/mods/store/a-aaaaaaaaaaaa-11111111']);
    expect(dirs[0]).toMatch(/mods\/codeworks-bridge$/);
    expect(f.argvs[0]).not.toContain('--safe-mode');
    const launch = (f.s.get(r.sessionId) as { launch?: { mods?: unknown } }).launch;
    expect(launch?.mods).toEqual({ project, keys: ['a-aaaaaaaaaaaa-11111111'] });
    expect(f.s.liveMods()).toEqual([{ tmux: r.tmux, sessionId: r.sessionId, name: expect.any(String), project, mods: ['a-aaaaaaaaaaaa-11111111'] }]);
  });

  it('restart, Restart with Bypass, an account move and a coordinator start all load the list as it is now', async () => {
    const f = fake();
    const r = await f.s.start({ project, coordinator: true });
    f.setDirs(['/mods/store/b-bbbbbbbbbbbb-22222222', '/mods/store/c-cccccccccccc-33333333']);
    const a = await f.s.restart(r.tmux);
    expect(f.pluginDirs(f.argvs[1]).slice(1)).toEqual(['/mods/store/b-bbbbbbbbbbbb-22222222', '/mods/store/c-cccccccccccc-33333333']);
    expect(f.argvs[1]).toContain('--agent'); // still a coordinator session
    expect(f.argvs[1][f.argvs[1].indexOf('--permission-mode') + 1]).toBe('manual'); // a plain restart keeps the mode
    f.setDirs([]);
    const b = await f.s.restartWithBypass(a.tmux);
    expect(f.pluginDirs(f.argvs[2])).toHaveLength(1); // the bridge only: the emergency-off path
    f.setDirs(['/mods/store/d-dddddddddddd-44444444']);
    await f.s.moveAccount(b.tmux);
    expect(f.pluginDirs(f.argvs[3]).slice(1)).toEqual(['/mods/store/d-dddddddddddd-44444444']);
    expect((f.s.get(r.sessionId) as { launch?: { mods?: unknown; account?: string } }).launch).toMatchObject({ account: '2', mods: { keys: ['d-dddddddddddd-44444444'] } });
  });

  it("a session whose last turn failed (an API error) still counts as running with its mods", async () => {
    const f = fake();
    const r = await f.s.start({ project });
    (f.s.get(r.sessionId) as { status: string }).status = 'failed';
    expect(f.s.liveMods().map((x) => x.tmux)).toEqual([r.tmux]);
  });

  it('a failure looking them up starts the session without them', async () => {
    const f = fake();
    f.s.modsForLaunch = () => { throw new Error('registry unreadable'); };
    await f.s.start({ project });
    expect(f.pluginDirs(f.argvs[0])).toHaveLength(1);
  });
});
