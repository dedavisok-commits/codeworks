import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import {
  applyGuardInstall, applyGuardUninstall, guardCommand, guardInstallText, guardSource, guardStatus, installGuard, isGuardHook, uninstallGuard,
  GUARD_MARKER, GUARD_MATCHER,
} from '../src/services/sessionGuard.js';
import { applyInstall, applyUninstall, defaultSettingsPath, install, isOurHook, uninstall, status } from '../src/services/hookInstaller.js';
import hooksAdminRoutes from '../src/routes/hooksAdmin.js';
import type { Ctx } from '../src/ctx.js';
import { buildApp } from '../src/app.js';
import { makeCtx } from './testctx.js';
import { FALLBACK_OWNER as HOME_FALLBACK } from '../src/guard/homeFallback.mjs';
import { browserHeaders, viaTestHeader } from './helpers/featureSwitch.js';
import { setViaApacheForTests } from '../src/lib/viaApache.js';

/**
 * Installing and removing the session guard. Every test works in a throwaway folder (and a throwaway HOME for the
 * routes): never the real ~/.claude/settings.json.
 */

let dir: string;
let file: string;
let script: string;
const opts = () => ({ script, node: process.execPath, port: 7600, authFile: path.join(dir, 'hook-auth-header'), socket: 'codeworks' });
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
/** Somebody else's PreToolUse hook (a stand-in for any hook the owner has): it must come through every change untouched. */
const OTHER = { matcher: 'Bash|Read|Write|Edit|Grep|Glob|WebFetch', hooks: [{ type: 'command', command: 'python3 /home/x/.claude/hooks/other-check.py', timeout: 5 }] };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguardinst-'));
  file = path.join(dir, 'settings.json');
  script = path.join(dir, 'data', 'session-guard.mjs');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('session guard installer', () => {
  it('adds one PreToolUse entry for Bash and Monitor, copies the guard, and leaves every other hook and key exactly as it was', () => {
    const before = { model: 'x', env: { A: '1' }, hooks: { PreToolUse: [OTHER], Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }] } };
    fs.writeFileSync(file, JSON.stringify(before, null, 2));
    const st = installGuard(file, opts());
    expect(st).toMatchObject({ installed: true, current: true, settingsPath: file, scriptPath: script });
    const after = read();
    expect(after.model).toBe('x');
    expect(after.env).toEqual({ A: '1' });
    expect(after.hooks.Stop).toEqual(before.hooks.Stop);
    expect(after.hooks.PreToolUse[0]).toEqual(OTHER);
    expect(after.hooks.PreToolUse).toHaveLength(2);
    const entry = after.hooks.PreToolUse[1];
    expect(entry.matcher).toBe(GUARD_MATCHER);
    expect(entry.hooks).toHaveLength(1);
    expect(entry.hooks[0]).toMatchObject({ type: 'command', timeout: 10 });
    expect(entry.hooks[0].command).toBe(guardCommand(opts()));
    expect(entry.hooks[0].command.endsWith(GUARD_MARKER)).toBe(true);
    expect(fs.readFileSync(script)).toEqual(guardInstallText(guardSource()));
  });

  it('the copy carries the fallback name inline (it runs alone, with no neighbour file) and says it when owner.json is missing', () => {
    installGuard(file, opts());
    const copy = fs.readFileSync(script, 'utf8');
    expect(copy).not.toMatch(/^import .*homeFallback/m);
    expect(copy).toContain("const FALLBACK_OWNER = 'the owner';");
    const run = (dataDir: string) => spawnSync(process.execPath, [script], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'tmux kill-server' } }),
      env: { PATH: process.env.PATH ?? '', CODEWORKS_DATA_DIR: dataDir }, encoding: 'utf8',
    });
    const empty = path.join(dir, 'no-owner');
    fs.mkdirSync(empty);
    expect(run(empty).stderr).toContain('ask the owner first');
    fs.writeFileSync(path.join(empty, 'owner.json'), JSON.stringify({ name: 'Sam' }));
    expect(run(empty).stderr).toContain('ask Sam first');
  });

  it('the clean package\'s neutral fallback file makes the copy say "the owner" instead', () => {
    const pkg = path.join(dir, 'pkg');
    fs.mkdirSync(pkg);
    fs.copyFileSync(guardSource(), path.join(pkg, 'session-guard.mjs'));
    // The command reader it imports is pasted into the copy (guard/install.ts), so the package has it beside the guard too.
    fs.mkdirSync(path.join(pkg, 'kit'));
    fs.copyFileSync(path.join(path.dirname(guardSource()), 'kit', 'bashWords.mjs'), path.join(pkg, 'kit', 'bashWords.mjs'));
    fs.writeFileSync(path.join(pkg, 'homeFallback.mjs'), "export const FALLBACK_OWNER = 'the owner';\n");
    const text = guardInstallText(path.join(pkg, 'session-guard.mjs')).toString('utf8');
    expect(text).toContain("const FALLBACK_OWNER = 'the owner';");
    if (HOME_FALLBACK !== 'the owner') expect(text).not.toContain(`= '${HOME_FALLBACK}'`); // the home name is gone (the clean source's fallback is this one already)
    fs.rmSync(path.join(pkg, 'homeFallback.mjs'));
    expect(() => guardInstallText(path.join(pkg, 'session-guard.mjs'))).toThrow(/fallback name is missing/);
  });

  it('runs the same way twice without adding a second entry', () => {
    installGuard(file, opts());
    const once = fs.readFileSync(file, 'utf8');
    installGuard(file, opts());
    expect(fs.readFileSync(file, 'utf8')).toBe(once);
    expect(read().hooks.PreToolUse).toHaveLength(1);
  });

  it('Remove takes out only the guard: the file comes back exactly as before, and the copy stays for running sessions', () => {
    const before = { hooks: { PreToolUse: [OTHER] }, permissions: { allow: ['Bash(git:*)'] } };
    fs.writeFileSync(file, JSON.stringify(before, null, 2));
    installGuard(file, opts());
    const st = uninstallGuard(file, opts());
    expect(st).toMatchObject({ installed: false, current: false });
    expect(read()).toEqual(before);
    expect(fs.existsSync(script)).toBe(true);
  });

  it("keeps another program's per-message hook through Install and Remove", () => {
    const lookup = { type: 'command', command: '/usr/bin/node /opt/lookup/bin/lookup-hook.js', timeout: 5 };
    const before = { hooks: { UserPromptSubmit: [{ hooks: [lookup] }], PreToolUse: [OTHER] } };
    fs.writeFileSync(file, JSON.stringify(before, null, 2));
    installGuard(file, opts());
    expect(read().hooks.UserPromptSubmit).toEqual([{ hooks: [lookup] }]);
    uninstallGuard(file, opts());
    expect(read()).toEqual(before);
  });

  it('removes the guard from a group someone else also put hooks in, and keeps theirs', () => {
    const mixed = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [OTHER.hooks[0], { type: 'command', command: `node /x/session-guard.mjs  ${GUARD_MARKER}` }] }] } };
    expect(applyGuardUninstall(mixed)).toEqual({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [OTHER.hooks[0]] }] } });
  });

  it('works with no settings file yet, and makes no backup then', () => {
    const fresh = path.join(dir, 'sub', 'settings.json');
    expect(installGuard(fresh, opts()).installed).toBe(true);
    expect(fs.existsSync(fresh + '.pre-codeworks')).toBe(false);
    uninstallGuard(fresh, opts());
    expect(JSON.parse(fs.readFileSync(fresh, 'utf8'))).toEqual({});
  });

  it('keeps a backup of the file as it was before CodeWorks first changed it', () => {
    fs.writeFileSync(file, '{"theme":"dark"}');
    installGuard(file, opts());
    expect(fs.readFileSync(file + '.pre-codeworks', 'utf8')).toBe('{"theme":"dark"}');
  });

  it('refuses a settings file it cannot read, and changes nothing', () => {
    fs.writeFileSync(file, '{ not json');
    expect(() => installGuard(file, opts())).toThrow(/not valid JSON/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ not json');
    expect(fs.existsSync(script)).toBe(false);
  });

  it('status: off, on, and "older copy" when the copy or its command differ from what CodeWorks would install now', () => {
    expect(guardStatus(file, opts())).toMatchObject({ installed: false, current: false });
    installGuard(file, opts());
    expect(guardStatus(file, opts())).toMatchObject({ installed: true, current: true });
    fs.appendFileSync(script, '\n// older\n');
    expect(guardStatus(file, opts())).toMatchObject({ installed: true, current: false });
    installGuard(file, opts());
    expect(guardStatus(file, { ...opts(), port: 7700 })).toMatchObject({ installed: true, current: false });
    fs.rmSync(script);
    expect(guardStatus(file, opts())).toMatchObject({ installed: false });
  });

  it('status: an entry whose guard file is gone says so (entryPresent), and Remove still takes it out', () => {
    expect(guardStatus(file, opts())).toMatchObject({ installed: false, entryPresent: false });
    installGuard(file, opts());
    expect(guardStatus(file, opts())).toMatchObject({ installed: true, entryPresent: true });
    fs.rmSync(script);
    expect(guardStatus(file, opts())).toMatchObject({ installed: false, current: false, entryPresent: true });
    expect(uninstallGuard(file, opts())).toMatchObject({ installed: false, entryPresent: false });
    expect(read()).toEqual({});
  });

  it('status: a guard-marked entry under another event counts as present too (Remove takes those out as well)', () => {
    const stray = { hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `node /x/g.mjs  ${GUARD_MARKER}` }] }], PreToolUse: [OTHER] } };
    fs.writeFileSync(file, JSON.stringify(stray));
    expect(guardStatus(file, opts())).toMatchObject({ installed: false, entryPresent: true });
    expect(uninstallGuard(file, opts())).toMatchObject({ entryPresent: false });
    expect(read()).toEqual({ hooks: { PreToolUse: [OTHER] } });
  });

  it('CodeWorks\' reporting hooks and the guard never take each other out', () => {
    // The reporting hooks' Remove must leave the guard, and the guard's Remove must leave them.
    const guarded = applyGuardInstall({}, guardCommand(opts()));
    expect(isOurHook(guarded.hooks.PreToolUse[0].hooks[0])).toBe(false);
    const both = applyInstall(guarded, 'token');
    expect(both.hooks.PreToolUse).toHaveLength(2);
    expect(applyUninstall(both)).toEqual(guarded);
    expect(applyGuardUninstall(both)).toEqual(applyInstall({}, 'token'));
    expect(isGuardHook(applyInstall({}, 'token').hooks.PreToolUse[0].hooks[0])).toBe(false);

    // And through the files: install both, remove the reporting hooks, the guard is still there.
    installGuard(file, opts());
    install(file, 'tok', { skipHeaderFile: true });
    expect(status(file).installed).toBe(true);
    uninstall(file);
    expect(guardStatus(file, opts()).installed).toBe(true);
    expect(read().hooks.PreToolUse).toHaveLength(1);
  });

  it('the command it installs never holds the hook key, and quotes paths with spaces and quotes', () => {
    const cmd = guardCommand({ ...opts(), script: "/tmp/a b/it's/session-guard.mjs" });
    expect(cmd).toContain(`'/tmp/a b/it'\\''s/session-guard.mjs'`);
    expect(cmd).not.toContain('/api/hooks');
    expect(cmd).not.toMatch(/Bearer/);
  });

  it('the installed command really runs the copied guard: Claude Code\'s way of running it refuses tmux kill-server', () => {
    installGuard(file, opts());
    const command: string = read().hooks.PreToolUse[0].hooks[0].command;
    const env = { PATH: process.env.PATH ?? '' };
    const no = spawnSync('/bin/sh', ['-c', command], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'tmux kill-server' } }), env, encoding: 'utf8' });
    expect(no.status).toBe(2);
    expect(no.stderr).toContain('this command was not run');
    const yes = spawnSync('/bin/sh', ['-c', command], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }), env, encoding: 'utf8' });
    expect(yes.status).toBe(0);
  });
});

describe('session guard routes (Settings › Claude Code hooks)', () => {
  const realHome = process.env.HOME;
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguardhome-'));
    process.env.HOME = home;
    // Never the real settings file.
    expect(defaultSettingsPath()).toBe(path.join(home, '.claude', 'settings.json'));
  });
  afterEach(() => { process.env.HOME = realHome; fs.rmSync(home, { recursive: true, force: true }); });

  it('status, install and remove work on the settings file in HOME and leave other hooks alone', async () => {
    const settings = path.join(home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [OTHER] } }));
    // Signed in like the real server (buildApp's gate): Remove is the owner's only (personRefusal).
    const t = makeCtx();
    const app = await buildApp(t.ctx, [hooksAdminRoutes]);
    const signedIn = { cookie: t.cookie, 'x-csrf-token': t.csrf };
    const was = setViaApacheForTests(viaTestHeader);
    try {
      const st0 = (await app.inject({ method: 'GET', url: '/api/hooks/guard/status', headers: signedIn })).json();
      expect(st0).toMatchObject({ installed: false, settingsPath: settings });
      const st1 = (await app.inject({ method: 'POST', url: '/api/hooks/guard/install', headers: signedIn, payload: {} })).json();
      expect(st1).toMatchObject({ installed: true, current: true });
      const after = JSON.parse(fs.readFileSync(settings, 'utf8'));
      expect(after.hooks.PreToolUse[0]).toEqual(OTHER);
      expect(after.hooks.PreToolUse[1].hooks[0].command).toContain(GUARD_MARKER);
      // a session-style call (the login and its token, no Apache) can't remove the guard: 403, and the file is as it was
      const refused = await app.inject({ method: 'POST', url: '/api/hooks/guard/uninstall', headers: signedIn, payload: {} });
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error).toMatch(/^Only you can remove this, in Settings, from your browser\. .*Apache/);
      expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual(after);
      const st2 = (await app.inject({ method: 'POST', url: '/api/hooks/guard/uninstall', headers: browserHeaders(t), payload: {} })).json();
      expect(st2).toMatchObject({ installed: false });
      expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({ hooks: { PreToolUse: [OTHER] } });
    } finally { setViaApacheForTests(was); await app.close(); await t.cleanup(); }
  });

  it('says what went wrong (500) instead of touching a settings file it cannot read', async () => {
    const settings = path.join(home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, '{ broken');
    const app = Fastify();
    await hooksAdminRoutes(app, {} as Ctx);
    try {
      const r = await app.inject({ method: 'POST', url: '/api/hooks/guard/install' });
      expect(r.statusCode).toBe(500);
      expect(r.json().error).toMatch(/not valid JSON/);
      expect(fs.readFileSync(settings, 'utf8')).toBe('{ broken');
    } finally { await app.close(); }
  });
});
