import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  install, uninstall, status, applyInstall, applyUninstall, backupPathFor, ALL_EVENTS, HTTP_EVENTS, TOKEN_ENV, isOurHook,
  commandHookEntry, isCurrentHook, upgradeIfOld,
} from '../src/services/hookInstaller.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'settings.sample.json');
const TOKEN = 'test-token-abc';
let dir: string;
let file: string;

const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhooks-'));
  file = path.join(dir, 'settings.json');
  fs.copyFileSync(FIXTURE, file);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('hookInstaller', () => {
  it('adds all 17 events, token env, and preserves unrelated keys', () => {
    const before = read();
    const st = install(file, TOKEN);
    expect(st.installed).toBe(true);
    expect(st.missing).toEqual([]);
    expect(st.events).toHaveLength(17);
    const after = read();
    for (const k of Object.keys(before)) expect(after[k]).toEqual(before[k]);
    expect(Object.keys(after).slice(0, Object.keys(before).length)).toEqual(Object.keys(before));
    expect(after.env[TOKEN_ENV]).toBe(TOKEN);
    // Default: every event is a reply-discarding command hook, so nothing on :7600 can answer Claude.
    for (const ev of ALL_EVENTS) {
      const h = after.hooks[ev][0].hooks[0];
      expect(h.type).toBe('command');
      expect(h.command).toMatch(/-o \/dev\/null/);
      expect(h.command).toMatch(/\|\| true\s+# codeworks$/);
      expect(h.command).not.toContain(TOKEN);
    }
    const ss = after.hooks.SessionStart[0].hooks[0];
    expect(ss.type).toBe('command');
    expect(ss.command).toContain('# codeworks');
    expect(ss.command).toContain('http://127.0.0.1:7600/api/hooks');
    expect(ss.timeout).toBe(3);
    expect(ALL_EVENTS).toHaveLength(17);
  });

  it('writes 2-space JSON and makes the file owner-only (it holds the token)', () => {
    fs.chmodSync(file, 0o640);
    install(file, TOKEN);
    expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(read(), null, 2) + '\n');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('never puts the token in a command hook argv', () => {
    install(file, TOKEN);
    expect(fs.readFileSync(file, 'utf8').match(/curl[^"]*/)?.[0]).not.toContain(TOKEN);
    expect(fs.readFileSync(file, 'utf8')).toContain('-H @');
  });

  it('is idempotent', () => {
    install(file, TOKEN);
    const once = fs.readFileSync(file, 'utf8');
    install(file, TOKEN);
    expect(fs.readFileSync(file, 'utf8')).toBe(once);
  });

  it('updates the token on re-install without duplicating entries', () => {
    install(file, TOKEN);
    install(file, 'other');
    const after = read();
    expect(after.env[TOKEN_ENV]).toBe('other');
    expect(after.hooks.Stop).toHaveLength(1);
  });

  it('backs up the original once and never overwrites the backup', () => {
    const original = fs.readFileSync(file, 'utf8');
    install(file, TOKEN);
    const backup = backupPathFor(file);
    expect(fs.readFileSync(backup, 'utf8')).toBe(original);
    install(file, 'again');
    uninstall(file);
    expect(fs.readFileSync(backup, 'utf8')).toBe(original);
  });

  it('uninstall restores exactly the pre-install state', () => {
    const original = read();
    install(file, TOKEN);
    const st = uninstall(file);
    expect(st.events).toEqual([]);
    expect(st.installed).toBe(false);
    expect(read()).toEqual(original);
    expect(JSON.stringify(read())).toBe(JSON.stringify(original));
  });

  it('keeps the user\'s own hooks and env through install and uninstall', () => {
    const mine = { type: 'command', command: 'echo mine' };
    const seeded = {
      ...read(),
      env: { FOO: 'bar' },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [mine] }],
        Stop: [{ hooks: [mine] }],
        Custom: [{ hooks: [mine] }],
      },
    };
    fs.writeFileSync(file, JSON.stringify(seeded, null, 2) + '\n');
    install(file, TOKEN);
    const mid = read();
    expect(mid.hooks.PreToolUse[0]).toEqual({ matcher: 'Bash', hooks: [mine] });
    expect(mid.hooks.PreToolUse).toHaveLength(2);
    expect(mid.env.FOO).toBe('bar');
    uninstall(file);
    expect(read()).toEqual(seeded);
  });

  it("keeps another program's per-message hook through install, the start-up update and uninstall", () => {
    // A UserPromptSubmit command hook CodeWorks didn't write, shaped like the per-message lookup registered beside it.
    const lookup = { type: 'command', command: '/usr/bin/node /opt/lookup/bin/lookup-hook.js', timeout: 5 };
    const seeded = { ...read(), hooks: { UserPromptSubmit: [{ hooks: [lookup] }] } };
    fs.writeFileSync(file, JSON.stringify(seeded, null, 2) + '\n');
    expect(isOurHook(lookup)).toBe(false);
    const kept = () => (read().hooks.UserPromptSubmit as Array<{ hooks: unknown[] }>).filter((g) => g.hooks.some((h) => JSON.stringify(h) === JSON.stringify(lookup)));
    install(file, TOKEN);
    expect(kept()).toEqual([{ hooks: [lookup] }]);
    expect(read().hooks.UserPromptSubmit).toHaveLength(2); // the lookup, then CodeWorks' own entry
    // The start-up update (an old-form install brought up to date) rewrites the file and keeps it too.
    const s = read();
    for (const ev of ALL_EVENTS) for (const g of s.hooks[ev]) for (const h of g.hooks) if (isOurHook(h)) h.command = h.command.replace(/"\$\{CODEWORKS_KEY_FILE:-([^}]*)\}"/, '$1');
    fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
    expect(upgradeIfOld(file, TOKEN)).toBe(true);
    expect(kept()).toEqual([{ hooks: [lookup] }]);
    uninstall(file);
    expect(read().hooks).toEqual({ UserPromptSubmit: [{ hooks: [lookup] }] });
  });

  it('removes only our entry from a group the user also put hooks in', () => {
    const mine = { type: 'command', command: 'echo mine' };
    const seeded = { hooks: { Stop: [{ hooks: [mine, { type: 'http', url: 'http://127.0.0.1:7600/api/hooks' }] }] } };
    fs.writeFileSync(file, JSON.stringify(seeded));
    uninstall(file);
    expect(read()).toEqual({ hooks: { Stop: [{ hooks: [mine] }] } });
  });

  it('works when the settings file does not exist yet, and creates no backup', () => {
    const fresh = path.join(dir, 'sub', 'settings.json');
    const st = install(fresh, TOKEN);
    expect(st.installed).toBe(true);
    expect(fs.existsSync(backupPathFor(fresh))).toBe(false);
    uninstall(fresh);
    expect(JSON.parse(fs.readFileSync(fresh, 'utf8'))).toEqual({});
  });

  it('refuses invalid JSON without modifying the file', () => {
    fs.writeFileSync(file, '{ not json');
    expect(() => install(file, TOKEN)).toThrow(/not valid JSON/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ not json');
    expect(fs.existsSync(backupPathFor(file))).toBe(false);
  });

  it('status reports partial installs and never leaks the token', () => {
    expect(status(file)).toMatchObject({ installed: false, events: [], tokenEnvSet: false, settingsPath: file, backupPath: backupPathFor(file) });
    install(file, TOKEN);
    const s = read();
    delete s.hooks.Stop;
    fs.writeFileSync(file, JSON.stringify(s));
    const st = status(file);
    expect(st.installed).toBe(false);
    expect(st.missing).toEqual(['Stop']);
    expect(JSON.stringify(st)).not.toContain(TOKEN);
  });

  it('pure functions do not mutate their input', () => {
    const input = read();
    const snapshot = structuredClone(input);
    const out = applyInstall(input, TOKEN);
    expect(input).toEqual(snapshot);
    applyUninstall(out);
    expect(isOurHook({ type: 'http', url: 'http://example.com/api/hooks' })).toBe(false);
  });

  it('install honours a custom port and identifies entries by it', () => {
    const out = applyInstall({}, TOKEN, { port: 7700 });
    expect(out.hooks.Stop[0].hooks[0].command).toContain('http://127.0.0.1:7700/api/hooks');
    expect(applyUninstall(out)).toEqual({});
  });

  it("mode 'http' still produces the spec's HTTP hooks (SessionStart stays a command hook)", () => {
    const out = applyInstall({}, TOKEN, { mode: 'http' });
    for (const ev of HTTP_EVENTS) {
      expect(out.hooks[ev]).toEqual([{ hooks: [{
        type: 'http', url: 'http://127.0.0.1:7600/api/hooks',
        headers: { Authorization: 'Bearer $CODEWORKS_HOOK_TOKEN' }, allowedEnvVars: ['CODEWORKS_HOOK_TOKEN'], timeout: 3,
      }] }]);
    }
    expect(out.hooks.SessionStart[0].hooks[0].type).toBe('command');
    expect(applyUninstall(out)).toEqual({});
  });
});

describe('hooks that send a session\'s own key', () => {
  const OLD = (f: string) => `curl -s -m 1 -o /dev/null -X POST -H 'content-type: application/json' -H @${f} --data-binary @- http://127.0.0.1:7600/api/hooks || true  # codeworks`;
  const oldSettings = () => {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>;
    for (const ev of ALL_EVENTS) { s.hooks ??= {}; s.hooks[ev] = [{ hooks: [{ type: 'command', command: OLD('/x/hook-auth-header'), timeout: 3 }] }]; }
    s.env = { ...(s.env ?? {}), [TOKEN_ENV]: TOKEN };
    return s;
  };

  it('the entry sends CODEWORKS_KEY_FILE, else the shared header file', () => {
    const h = commandHookEntry(7600, '/x/hook-auth-header') as { command: string };
    expect(h.command).toContain('-H @"${CODEWORKS_KEY_FILE:-/x/hook-auth-header}"');
    expect(isCurrentHook(h)).toBe(true);
    expect(isCurrentHook({ type: 'command', command: OLD('/x/hook-auth-header') })).toBe(false);
  });

  it('status.current is false for the old form and true after install', () => {
    fs.writeFileSync(file, JSON.stringify(oldSettings()));
    expect(status(file)).toMatchObject({ events: expect.any(Array), current: false });
    expect(install(file, TOKEN).current).toBe(true);
    expect(status(file).current).toBe(true);
  });

  it('upgradeIfOld rewrites old entries, and leaves a current or absent install alone', () => {
    fs.writeFileSync(file, JSON.stringify(oldSettings()));
    expect(upgradeIfOld(file, TOKEN)).toBe(true);
    expect(status(file).current).toBe(true);
    const after = fs.readFileSync(file, 'utf8');
    expect(upgradeIfOld(file, TOKEN)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(after);
    // none of ours installed: nothing is written
    fs.copyFileSync(FIXTURE, file);
    const plain = fs.readFileSync(file, 'utf8');
    expect(upgradeIfOld(file, TOKEN)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(plain);
  });
});
