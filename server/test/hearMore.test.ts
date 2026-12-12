import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { HOOK_TOKEN } from '../src/config.js';
import hooksAdminRoutes from '../src/routes/hooksAdmin.js';
import {
  ALL_EVENTS, FORBIDDEN_EVENTS, OPTIONAL_EVENTS, applyInstall, applyUninstall, computeStatus, install, noteOwnWrite, optionalFor, optionalRecordPath, ownWriteWithin, writeAtomic,
  parseClaudeVersion, status, uninstall, upgradeIfOld,
} from '../src/services/hookInstaller.js';
import { claudeVersionCached, forgetClaudeVersion, setClaudeVersionRunner, warmClaudeVersion } from '../src/services/claudeVersion.js';
import { ALL_HOOK_KINDS, HOOK_KINDS, normalizeHook } from '../src/lib/normalize.js';
import { FileChangeMerger, InstructionBatcher, PASSIVE_HOOK_KINDS, plainLink, shortPath } from '../src/lib/hearEvents.js';
import { applyEvent, newSession } from '../src/lib/state.js';
import { ActivityClock } from '../src/lib/activity.js';
import { hook, SAMPLES_HERE } from './fixtures.js';
import { makeCtx, type TestCtx } from './testctx.js';

const TOKEN = 'tok';
const ROOTS = ['/srv/www'];
const NEWEST = '2.1.316 (Claude Code)';
const names = (l: readonly { event: string }[]) => l.map((o) => o.event);
const ev = (b: Record<string, unknown>, id: number) => ({ ...normalizeHook(b, ROOTS, id * 1000), id });

describe('optional hook events, installed by Claude Code version', () => {
  it('the version table: the five events, none of the worktree ones', () => {
    expect(names(OPTIONAL_EVENTS).sort()).toEqual(['ConfigChange', 'Elicitation', 'FileChanged', 'InstructionsLoaded', 'PermissionDenied']);
    for (const f of FORBIDDEN_EVENTS) { expect(names(OPTIONAL_EVENTS)).not.toContain(f); expect(ALL_EVENTS).not.toContain(f); }
    expect([...FORBIDDEN_EVENTS].sort()).toEqual(['WorktreeCreate', 'WorktreeRemove']);
  });

  it('reads the version out of `claude --version`; an answer with none means none are known', () => {
    expect(parseClaudeVersion('2.1.316 (Claude Code)')).toEqual([2, 1, 316]);
    expect(parseClaudeVersion('')).toBeNull();
    expect(parseClaudeVersion(undefined)).toBeNull();
    expect(optionalFor(null)).toEqual([]);
    expect(optionalFor('claude is broken')).toEqual([]);
  });

  it('an old, a middle and a new Claude Code each get exactly the events they know (edges inclusive)', () => {
    expect(names(optionalFor('2.1.48'))).toEqual([]);
    expect(names(optionalFor('2.1.49'))).toEqual(['ConfigChange']);
    expect(names(optionalFor('2.1.76 (Claude Code)'))).toEqual(['ConfigChange', 'InstructionsLoaded', 'Elicitation']);
    expect(names(optionalFor('2.1.88'))).toEqual(['ConfigChange', 'InstructionsLoaded', 'Elicitation', 'FileChanged']);
    expect(names(optionalFor('2.1.89'))).toHaveLength(5);
    expect(names(optionalFor('3.0.0'))).toHaveLength(5);
    expect(names(optionalFor('2.2.0'))).toHaveLength(5);
  });

  it('install adds the optional events a new Claude Code knows, as observe-only reply-discarding commands', () => {
    const out = applyInstall({}, TOKEN, { claudeVersion: NEWEST });
    for (const o of OPTIONAL_EVENTS) {
      const group = out.hooks[o.event][0];
      expect(group.hooks).toHaveLength(1);
      expect(group.hooks[0].type).toBe('command');
      expect(group.hooks[0].command).toMatch(/-o \/dev\/null/);
      expect(group.hooks[0].command).toMatch(/\|\| true\s+# codeworks$/);
      expect(group.matcher).toBe(o.matcher);
    }
    // FileChanged's matcher is the list of files Claude Code watches; the others take every call.
    expect(out.hooks.FileChanged[0].matcher).toBe('CLAUDE.md|.mcp.json');
    expect(out.hooks.Elicitation[0].matcher).toBeUndefined();
    expect(Object.keys(out.hooks)).not.toContain('WorktreeCreate');
    expect(Object.keys(out.hooks)).not.toContain('WorktreeRemove');
  });

  it('the optional events are command hooks even when the first set is installed as http', () => {
    const out = applyInstall({}, TOKEN, { claudeVersion: NEWEST, mode: 'http' });
    for (const o of OPTIONAL_EVENTS) expect(out.hooks[o.event][0].hooks[0].type).toBe('command');
    expect(out.hooks.Stop[0].hooks[0].type).toBe('http');
  });

  it('a hooks.<optional event> the person wrote that is not a list is left alone and does not stop the rest', () => {
    const base = { hooks: { Elicitation: 'oops', ConfigChange: { not: 'a list' } } };
    const out = applyInstall(base, TOKEN, { claudeVersion: NEWEST });
    expect(out.hooks.Elicitation).toBe('oops');
    expect(out.hooks.ConfigChange).toEqual({ not: 'a list' });
    expect(out.hooks.PermissionDenied).toBeDefined();
    expect(out.hooks.Stop).toBeDefined();
    expect(computeStatus(out, '/s', NEWEST).optional.installed.sort()).toEqual(['FileChanged', 'InstructionsLoaded', 'PermissionDenied']);
  });

  it('an older Claude Code, or one whose version is unknown, gets the first 17 only', () => {
    for (const v of ['2.1.40', undefined, null, 'garbage']) {
      const out = applyInstall({}, TOKEN, { claudeVersion: v });
      expect(Object.keys(out.hooks).sort()).toEqual([...ALL_EVENTS].sort());
    }
    expect(Object.keys(applyInstall({}, TOKEN, { claudeVersion: '2.1.70' }).hooks).sort()).toEqual([...ALL_EVENTS, 'ConfigChange', 'InstructionsLoaded'].sort());
  });

  it('REFUSES to install WorktreeCreate or WorktreeRemove: a silent listener would make every worktree start fail', () => {
    for (const bad of ['WorktreeCreate', 'WorktreeRemove']) {
      expect(() => applyInstall({}, TOKEN, { claudeVersion: NEWEST, optional: [...OPTIONAL_EVENTS, { event: bad, since: [2, 1, 1] }] })).toThrow(/replaces Claude Code's own worktree step/);
    }
  });

  it('an unknown version leaves optional entries already there alone; a known older one takes them out', () => {
    const full = applyInstall({}, TOKEN, { claudeVersion: NEWEST });
    const keep = applyInstall(full, TOKEN, { claudeVersion: null });
    expect(Object.keys(keep.hooks).sort()).toEqual(Object.keys(full.hooks).sort());
    const down = applyInstall(full, TOKEN, { claudeVersion: '2.1.60' });
    expect(Object.keys(down.hooks).sort()).toEqual([...ALL_EVENTS, 'ConfigChange'].sort());
  });

  it('is idempotent with the optional events, and keeps the user\'s own hooks on the same events', () => {
    const own = { hooks: [{ type: 'command', command: 'echo mine' }] };
    const base = { hooks: { Elicitation: [own], FileChanged: [{ matcher: '.env', hooks: [{ type: 'command', command: 'echo env' }] }] } };
    const once = applyInstall(base, TOKEN, { claudeVersion: NEWEST });
    const twice = applyInstall(once, TOKEN, { claudeVersion: NEWEST });
    expect(twice).toEqual(once);
    expect(once.hooks.Elicitation).toHaveLength(2);
    expect(once.hooks.Elicitation[0]).toEqual(own);
    expect(once.hooks.FileChanged).toHaveLength(2);
    expect(once.hooks.FileChanged[0].matcher).toBe('.env');
  });

  it('uninstall removes the optional events too, and restores the original', () => {
    const base = { hooks: { Elicitation: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] }, model: 'x' };
    const out = applyUninstall(applyInstall(base, TOKEN, { claudeVersion: NEWEST }));
    expect(out).toEqual(base);
  });

  describe('status', () => {
    it('a new Claude Code with everything installed: installed, nothing missing, all five listed', () => {
      const st = computeStatus(applyInstall({}, TOKEN, { claudeVersion: NEWEST }), '/s', NEWEST);
      expect(st.installed).toBe(true);
      expect(st.optional).toMatchObject({ claudeVersion: NEWEST, missing: [], unavailable: [] });
      expect(st.optional.installed.sort()).toEqual(names(OPTIONAL_EVENTS).sort());
      expect(st.current).toBe(true);
    });

    it('an older install without them is still whole: never "missing", only "installable" when this Claude Code knows them', () => {
      const old = applyInstall({}, TOKEN, { claudeVersion: '2.1.40' });
      const withOld = computeStatus(old, '/s', '2.1.40');
      expect(withOld.installed).toBe(true);
      expect(withOld.missing).toEqual([]);
      expect(withOld.optional.missing).toEqual([]);
      expect(withOld.optional.unavailable.sort()).toEqual(names(OPTIONAL_EVENTS).sort());
      const newer = computeStatus(old, '/s', NEWEST);
      expect(newer.installed).toBe(true);
      expect(newer.missing).toEqual([]);
      expect(newer.optional.missing.sort()).toEqual(names(OPTIONAL_EVENTS).sort());
      const unknown = computeStatus(old, '/s');
      expect(unknown.installed).toBe(true);
      expect(unknown.optional).toMatchObject({ claudeVersion: null, missing: [] });
    });
  });

  describe('on disk', () => {
    let dir: string;
    let file: string;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhear-')); file = path.join(dir, 'settings.json'); });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('install, status and uninstall with a version', () => {
      fs.writeFileSync(file, JSON.stringify({ model: 'opus' }));
      const st = install(file, TOKEN, { claudeVersion: NEWEST, skipHeaderFile: true });
      expect(st.optional.installed).toHaveLength(5);
      expect(status(file, NEWEST).optional.missing).toEqual([]);
      expect(uninstall(file, NEWEST).events).toEqual([]);
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
    });

    it('upgradeIfOld adds the optional events to an install that lacks them, once, and writes nothing when they are there', () => {
      fs.writeFileSync(file, JSON.stringify(applyInstall({}, TOKEN, { claudeVersion: '2.1.40' })));
      expect(upgradeIfOld(file, TOKEN, '2.1.40')).toBe(false);
      expect(upgradeIfOld(file, TOKEN, NEWEST)).toBe(true);
      expect(status(file, NEWEST).optional.installed).toHaveLength(5);
      const after = fs.readFileSync(file, 'utf8');
      expect(upgradeIfOld(file, TOKEN, NEWEST)).toBe(false);
      expect(fs.readFileSync(file, 'utf8')).toBe(after);
      // with no version known, nothing is added and nothing taken out
      expect(upgradeIfOld(file, TOKEN, null)).toBe(false);
      expect(fs.readFileSync(file, 'utf8')).toBe(after);
    });

    it('upgradeIfOld does not put back an optional event the person took out; Reinstall does', () => {
      install(file, TOKEN, { claudeVersion: NEWEST, skipHeaderFile: true });
      expect(JSON.parse(fs.readFileSync(optionalRecordPath(file), 'utf8')).offered).toHaveLength(5);
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      delete s.hooks.PermissionDenied;
      fs.writeFileSync(file, JSON.stringify(s));
      expect(status(file, NEWEST).optional.missing).toEqual(['PermissionDenied']);
      expect(upgradeIfOld(file, TOKEN, NEWEST)).toBe(false);
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PermissionDenied).toBeUndefined();
      // a newer Claude Code can still bring other new events, without bringing that one back
      s.hooks.Stop = [{ hooks: [{ type: 'command', command: 'echo mine' }] }];
      fs.writeFileSync(file, JSON.stringify(s));
      install(file, TOKEN, { claudeVersion: NEWEST, skipHeaderFile: true });
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PermissionDenied).toBeDefined();
    });

    it('upgradeIfOld takes out optional events the current Claude Code does not know (it was downgraded)', () => {
      install(file, TOKEN, { claudeVersion: NEWEST, skipHeaderFile: true });
      expect(status(file, '2.1.60').optional.tooNew.sort()).toEqual(['Elicitation', 'FileChanged', 'InstructionsLoaded', 'PermissionDenied']);
      expect(upgradeIfOld(file, TOKEN, '2.1.60')).toBe(true);
      expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).hooks).filter((e) => OPTIONAL_EVENTS.some((o) => o.event === e))).toEqual(['ConfigChange']);
      expect(upgradeIfOld(file, TOKEN, '2.1.60')).toBe(false);
    });

    it('a write that failed is not remembered as CodeWorks\' own', () => {
      noteOwnWrite(1);
      const blocker = path.join(dir, 'a-file');
      fs.writeFileSync(blocker, 'x');
      expect(() => writeAtomic(path.join(blocker, 'settings.json'), {})).toThrow();
      expect(ownWriteWithin(15_000)).toBe(false);
    });

    it('a write by CodeWorks is remembered for a moment (a ConfigChange right after it is CodeWorks\' own)', () => {
      noteOwnWrite(1000);
      expect(ownWriteWithin(15_000, 5000)).toBe(true);
      expect(ownWriteWithin(15_000, 20_000)).toBe(false);
      fs.writeFileSync(file, '{}');
      install(file, TOKEN, { skipHeaderFile: true });
      expect(ownWriteWithin(5000)).toBe(true);
    });
  });

  it('claudeVersion asks without blocking, once, caches a good answer 10 minutes and a failure 1 minute, and never rejects', async () => {
    forgetClaudeVersion();
    expect(claudeVersionCached()).toBeNull();
    const run = vi.fn(async () => '2.1.316 (Claude Code)\n');
    setClaudeVersionRunner(run);
    const [a, b] = await Promise.all([warmClaudeVersion(0), warmClaudeVersion(0)]);
    expect([a, b]).toEqual(['2.1.316 (Claude Code)', '2.1.316 (Claude Code)']);
    expect(run).toHaveBeenCalledTimes(1);
    expect(claudeVersionCached()).toBe('2.1.316 (Claude Code)');
    expect(await warmClaudeVersion(9 * 60_000)).toBe('2.1.316 (Claude Code)');
    expect(run).toHaveBeenCalledTimes(1);
    await warmClaudeVersion(11 * 60_000);
    expect(run).toHaveBeenCalledTimes(2);
    const bad = vi.fn(async () => { throw new Error('ENOENT'); });
    setClaudeVersionRunner(bad);
    expect(await warmClaudeVersion(0)).toBeNull();
    expect(await warmClaudeVersion(30_000)).toBeNull();
    expect(bad).toHaveBeenCalledTimes(1);
    expect(await warmClaudeVersion(61_000)).toBeNull();
    expect(bad).toHaveBeenCalledTimes(2);
    setClaudeVersionRunner(async () => 'no numbers here');
    expect(await warmClaudeVersion(0)).toBeNull();
  });

  it('under test the real claude is never run: with no runner, the answer is null', async () => {
    setClaudeVersionRunner(null);
    expect(await warmClaudeVersion()).toBeNull();
  });

  afterEach(() => setClaudeVersionRunner(null));
});

describe('what the new events become (real payloads from Claude Code 2.1.316)', () => {
  it.skipIf(!SAMPLES_HERE)('Elicitation (form): one plain line, the form reduced to its field names', () => {
    const e = normalizeHook(hook('Elicitation-form'), ROOTS);
    expect(e).toMatchObject({ kind: 'elicitation', summary: 'asker asks: Which colour?', session_id: hook('Elicitation-form').session_id });
    const p = e.payload as Record<string, unknown>;
    expect(p.requested_schema).toBeUndefined();
    expect(p.fields).toEqual(['colour']);
    expect(p.mcp_server_name).toBe('asker');
  });

  it.skipIf(!SAMPLES_HERE)('Elicitation (sign-in link): the host in the line, the link kept in the payload', () => {
    const e = normalizeHook(hook('Elicitation-url'), ROOTS);
    expect(e.summary).toBe('my-mcp-server asks you to sign in (auth.example.com): Please authenticate');
    expect((e.payload as Record<string, unknown>).url).toBe('https://auth.example.com/login');
  });

  it.skipIf(!SAMPLES_HERE)('PermissionDenied: names the call and the reason; a key in the command never reaches the line or the payload', () => {
    const e = normalizeHook(hook('PermissionDenied-docs'), ROOTS);
    expect(e).toMatchObject({ kind: 'permission_denied', summary: 'Auto mode refused: Running: Clean build directory — [Irreversible Local Destruction]' });
    const secret = 'sk-ant-api03-' + 'A'.repeat(40);
    const leak = normalizeHook({ ...hook('PermissionDenied-docs'), tool_input: { command: `curl -H "x-api-key: ${secret}" https://x.example` }, reason: `Classifier unavailable ${secret}` }, ROOTS);
    expect(JSON.stringify(leak)).not.toContain(secret);
    expect(leak.summary).toMatch(/^Auto mode refused/);
  });

  it.skipIf(!SAMPLES_HERE)('InstructionsLoaded: one file, shown relative to the folder', () => {
    const b = { ...hook('InstructionsLoaded') };
    expect(normalizeHook({ ...b, cwd: '/srv/www/proj', file_path: '/srv/www/proj/CLAUDE.md' }, ROOTS).summary).toBe('Rules file loaded (at start): CLAUDE.md');
    expect(shortPath('/home/owner/.claude/CLAUDE.md', '/srv/www/proj', '/home/owner')).toBe('~/.claude/CLAUDE.md');
  });

  it.skipIf(!SAMPLES_HERE)('ConfigChange: the source in plain words; CodeWorks\' own Reinstall says so', () => {
    const e = normalizeHook(hook('ConfigChange'), ROOTS);
    expect(e.kind).toBe('config_change');
    expect(e.summary).toMatch(/^Settings changed under this session: this project's local settings \(.*settings\.local\.json\)$/);
    const user = { ...hook('ConfigChange'), source: 'user_settings', file_path: '/home/owner/.claude/settings.json' };
    expect(normalizeHook(user, ROOTS).summary).toBe('Settings changed under this session: your Claude Code settings (~/.claude/settings.json)');
    const own = normalizeHook(user, ROOTS, 1, true);
    expect(own.summary).toBe('CodeWorks updated its hooks in your Claude Code settings');
    expect((own.payload as Record<string, unknown>).by_codeworks).toBe(true);
    // only a user-settings change can be CodeWorks' own
    expect(normalizeHook({ ...hook('ConfigChange') }, ROOTS, 1, true).summary).toMatch(/^Settings changed/);
  });

  it.skipIf(!SAMPLES_HERE)('FileChanged: created, changed and deleted', () => {
    const b = { ...hook('FileChanged'), cwd: '/srv/www/proj', file_path: '/srv/www/proj/CLAUDE.md' };
    expect(normalizeHook(b, ROOTS)).toMatchObject({ kind: 'file_changed', summary: 'CLAUDE.md changed while this session runs' });
    expect(normalizeHook({ ...b, event: 'add' }, ROOTS).summary).toBe('CLAUDE.md was created while this session runs');
    expect(normalizeHook({ ...b, event: 'unlink' }, ROOTS).summary).toBe('CLAUDE.md was deleted while this session runs');
  });

  it('the passive kinds are hook kinds but do not show Claude is running', () => {
    for (const k of ['instructions_loaded', 'config_change', 'file_changed']) {
      expect(PASSIVE_HOOK_KINDS.has(k)).toBe(true);
      expect(ALL_HOOK_KINDS.has(k)).toBe(true);
      expect(HOOK_KINDS.has(k)).toBe(false);
    }
    for (const k of ['elicitation', 'permission_denied']) { expect(HOOK_KINDS.has(k)).toBe(true); expect(PASSIVE_HOOK_KINDS.has(k)).toBe(false); }
  });
});

describe('what they do to a session', () => {
  it.skipIf(!SAMPLES_HERE)('Elicitation is a question the owner must answer; the tool finishing, or the notice that it is over, ends it', () => {
    const s = newSession('s', {}, 0);
    applyEvent(s, ev({ ...hook('PreToolUse-Bash'), session_id: 's', tool_name: 'mcp__asker__ask', tool_input: {} }, 1));
    applyEvent(s, ev({ ...hook('Elicitation-form'), session_id: 's' }, 2));
    expect(s.status).toBe('needs_input');
    expect(s.needs).toMatchObject({ kind: 'elicitation', message: 'asker asks: Which colour?' });
    expect(s.needs?.tool).toBeUndefined();
    // the notice about the same question, about 6 s later, doesn't replace the richer one
    applyEvent(s, ev({ hook_event_name: 'Notification', session_id: 's', notification_type: 'elicitation_dialog', message: 'Claude Code needs your input' }, 3));
    expect(s.needs).toMatchObject({ kind: 'elicitation', message: 'asker asks: Which colour?' });
    applyEvent(s, ev({ hook_event_name: 'Notification', session_id: 's', notification_type: 'elicitation_response', message: 'done' }, 4));
    expect(s.status).toBe('working');
    expect(s.needs).toBeUndefined();

    applyEvent(s, ev({ ...hook('Elicitation-url'), session_id: 's' }, 5));
    expect(s.needs).toMatchObject({ kind: 'elicitation', detail: 'https://auth.example.com/login' });
    applyEvent(s, ev({ ...hook('PostToolUse-Bash'), session_id: 's' }, 6));
    expect(s.status).toBe('working');
    expect(s.needs).toBeUndefined();
  });

  it('elicitation_complete and elicitation_response no longer mark a session as needing the owner', () => {
    const s = newSession('s', {}, 0);
    applyEvent(s, ev({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'go' }, 1));
    for (const type of ['elicitation_complete', 'elicitation_response']) {
      applyEvent(s, ev({ hook_event_name: 'Notification', session_id: 's', notification_type: type, message: 'x' }, 2));
      expect(s.status).toBe('working');
    }
    applyEvent(s, ev({ hook_event_name: 'Notification', session_id: 's', notification_type: 'elicitation_dialog', message: 'Claude Code needs your input' }, 3));
    expect(s.status).toBe('needs_input');
  });

  it.skipIf(!SAMPLES_HERE)('an MCP question outside a turn goes back to idle when it ends (never left "working" with nothing running, which the stuck watch would flag)', () => {
    const s = newSession('s', {}, 0);
    applyEvent(s, ev({ hook_event_name: 'Stop', session_id: 's' }, 1));
    expect(s.status).toBe('idle');
    applyEvent(s, ev({ ...hook('Elicitation-url'), session_id: 's' }, 2));
    expect(s.status).toBe('needs_input');
    applyEvent(s, ev({ hook_event_name: 'Notification', session_id: 's', notification_type: 'elicitation_complete', message: 'x' }, 3));
    expect(s.status).toBe('idle');
    expect(s.needs).toBeUndefined();
    // inside a tool call it goes back to working
    applyEvent(s, ev({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'mcp__x__y', tool_input: {}, tool_use_id: 'u1' }, 4));
    applyEvent(s, ev({ ...hook('Elicitation-form'), session_id: 's' }, 5));
    applyEvent(s, ev({ hook_event_name: 'Notification', session_id: 's', notification_type: 'elicitation_response', message: 'x' }, 6));
    expect(s.status).toBe('working');
  });

  it.skipIf(!SAMPLES_HERE)('a call auto mode refused is no longer the one running, and is no error of the session', () => {
    const s = newSession('s', {}, 0);
    applyEvent(s, ev({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'go' }, 1));
    applyEvent(s, ev({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command: 'rm -rf build' }, tool_use_id: 'u9' }, 2));
    expect(s.running?.id).toBe('u9');
    applyEvent(s, ev({ ...hook('PermissionDenied-docs'), session_id: 's', tool_use_id: 'u9' }, 3));
    expect(s.running).toBeUndefined();
    expect(s.status).toBe('working');
    expect(s.lastError).toBeUndefined();
    // another call's denial leaves the one running alone
    applyEvent(s, ev({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'u10' }, 4));
    applyEvent(s, ev({ ...hook('PermissionDenied-docs'), session_id: 's', tool_use_id: 'other' }, 5));
    expect(s.running?.id).toBe('u10');
  });

  it.skipIf(!SAMPLES_HERE)('a rules file loaded, a settings change and a watched file changing leave the session exactly as it was', () => {
    const s = newSession('s', {}, 0);
    applyEvent(s, ev({ hook_event_name: 'Stop', session_id: 's' }, 1));
    const before = JSON.stringify(s);
    for (const n of ['InstructionsLoaded', 'ConfigChange', 'FileChanged']) applyEvent(s, ev({ ...hook(n), session_id: 's', cwd: '/elsewhere' }, 9));
    expect(JSON.stringify(s)).toBe(before);
  });

  it.skipIf(!SAMPLES_HERE)('PermissionDenied leaves the session as it was (the denial stands; Claude goes on)', () => {
    const s = newSession('s', {}, 0);
    applyEvent(s, ev({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'go' }, 1));
    applyEvent(s, ev({ ...hook('PermissionDenied-docs'), session_id: 's' }, 2));
    expect(s.status).toBe('working');
    expect(s.needs).toBeUndefined();
  });

  it('work time: a question counts as waiting, and the passive kinds neither start nor extend work', () => {
    const clock = new ActivityClock();
    const base = { session_id: 's', project: 'p', agent: 'main', summary: '' };
    expect(clock.note({ ...base, ts: 1000, kind: 'config_change', payload: {} })).toBe(false);
    expect(clock.note({ ...base, ts: 2000, kind: 'file_changed', payload: {} })).toBe(false);
    expect(clock.note({ ...base, ts: 3000, kind: 'instructions_loaded', payload: {} })).toBe(false);
    clock.note({ ...base, ts: 4000, kind: 'prompt', payload: {} });
    clock.note({ ...base, ts: 5000, kind: 'elicitation', payload: {} });
    expect(clock.workMs('session:s', 0, 6000, 6000)).toBeLessThanOrEqual(1100);
  });
});

describe('what is stored is clean', () => {
  const secret = 'sk-ant-api03-' + 'B'.repeat(40);
  it.skipIf(!SAMPLES_HERE)('a key nested deep in a refused call\'s input is taken out, and a long value is redacted before it is cut', () => {
    const e = normalizeHook({ ...hook('PermissionDenied-docs'), tool_input: { command: 'ls', env: { A: { B: [`token ${secret}`] } }, content: 'x'.repeat(3990) + ` ${secret}` } }, ROOTS);
    expect(JSON.stringify(e)).not.toContain(secret);
    expect(JSON.stringify(e)).not.toContain(secret.slice(0, 20));
  });

  it('plainLink drops the query string and the fragment', () => {
    expect(plainLink('https://auth.example.com/login?code=abc&state=1#frag')).toBe('https://auth.example.com/login');
    expect(plainLink('not a url?x=1')).toBe('not a url');
  });

  it('FileChangeMerger keeps the first row for a project, file and kind inside the window', () => {
    let now = 1000;
    const m = new FileChangeMerger(5000, () => now);
    expect(m.first('p', '/p/CLAUDE.md', 'change')).toBe(true);
    expect(m.first('p', '/p/CLAUDE.md', 'change')).toBe(false);
    expect(m.first('p', '/p/CLAUDE.md', 'unlink')).toBe(true);
    expect(m.first('q', '/p/CLAUDE.md', 'change')).toBe(true);
    now = 7000;
    expect(m.first('p', '/p/CLAUDE.md', 'change')).toBe(true);
  });
});

describe('InstructionsLoaded merged into one row', () => {
  it('the merged row is timed when the first file arrived, not when the wait ended', () => {
    vi.useFakeTimers();
    try {
      let now = 5000;
      const out: number[] = [];
      const b = new InstructionBatcher<undefined>((_body, _tag, at) => out.push(at), 1000, () => now);
      b.add({ hook_event_name: 'InstructionsLoaded', session_id: 's', load_reason: 'session_start', file_path: '/a.md' }, undefined);
      now = 5800;
      b.add({ hook_event_name: 'InstructionsLoaded', session_id: 's', load_reason: 'session_start', file_path: '/b.md' }, undefined);
      now = 6200;
      vi.advanceTimersByTime(1001);
      expect(out).toEqual([5000]);
    } finally { vi.useRealTimers(); }
  });

  it('files that come together become one event with the list; a lone file goes on as it came', () => {
    vi.useFakeTimers();
    try {
      const out: Array<[Record<string, unknown>, string]> = [];
      const b = new InstructionBatcher<string>((body, tag) => out.push([body, tag]), 1000);
      const f = (file: string, extra: Record<string, unknown> = {}) => ({ hook_event_name: 'InstructionsLoaded', session_id: 's', load_reason: 'session_start', memory_type: 'Project', file_path: file, ...extra });
      b.add(f('/a/CLAUDE.md'), 'pane1');
      b.add(f('/a/b/CLAUDE.md', { memory_type: 'User' }), 'ignored');
      b.add(f('/a/c/CLAUDE.md'), 'ignored');
      b.add(f('/x/CLAUDE.md', { session_id: 't' }), 'pane2');
      b.add(f('/a/lazy.md', { load_reason: 'path_glob_match' }), 'pane1');
      expect(out).toHaveLength(0);
      vi.advanceTimersByTime(1001);
      expect(out).toHaveLength(3);
      const merged = out.find(([x]) => x.session_id === 's' && x.load_reason === 'session_start')!;
      expect(merged[1]).toBe('pane1');
      expect(merged[0]).toMatchObject({ files: ['/a/CLAUDE.md', '/a/b/CLAUDE.md', '/a/c/CLAUDE.md'], count: 3, memory_types: ['Project', 'User'] });
      expect(merged[0].file_path).toBeUndefined();
      const lone = out.find(([x]) => x.session_id === 't')![0];
      expect(lone.file_path).toBe('/x/CLAUDE.md');
      expect(lone.files).toBeUndefined();
      // the merged event reads as one line
      const e = normalizeHook({ ...merged[0], cwd: '/a' }, ROOTS);
      expect(e.summary).toBe('3 rules files loaded (at start): CLAUDE.md, b/CLAUDE.md and 1 more');
    } finally { vi.useRealTimers(); }
  });

  it('caps the list of one batch, and flushAll sends what waits', () => {
    const out: Array<Record<string, unknown>> = [];
    const b = new InstructionBatcher((body) => out.push(body), 60_000);
    for (let i = 0; i < 100; i++) b.add({ hook_event_name: 'InstructionsLoaded', session_id: 's', load_reason: 'include', file_path: `/f${i}.md` }, undefined);
    b.flushAll();
    expect(out).toHaveLength(1);
    expect((out[0].files as string[]).length).toBe(40);
  });
});

describe('through the real route', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let id: string;
  beforeEach(async () => {
    t = makeCtx();
    app = await buildApp(t.ctx, [hooksAdminRoutes]);
    id = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: '/srv/www/demo' } });
  });
  afterEach(async () => { await app.close(); await t.cleanup(); });
  const post = (payload: Record<string, unknown>, sid = id) => app.inject({ method: 'POST', url: '/api/hooks', remoteAddress: '127.0.0.1', headers: { authorization: `Bearer ${HOOK_TOKEN}` }, payload: { ...payload, session_id: sid, cwd: '/srv/www/demo' } });
  const rows = (kind: string) => t.ctx.events.query({ session: id, kind, limit: 50 });

  it.skipIf(!SAMPLES_HERE)('Elicitation reaches the session as a question and is stored as one row without the form', async () => {
    expect((await post(hook('Elicitation-form'))).body).toBe('{}');
    const v = t.ctx.sessions.get(id)!;
    expect(v.status).toBe('needs_input');
    expect(v.needs).toMatchObject({ kind: 'elicitation' });
    expect(rows('elicitation')).toHaveLength(1);
    expect((rows('elicitation')[0].payload as Record<string, unknown>).requested_schema).toBeUndefined();
  });

  it.skipIf(!SAMPLES_HERE)('a lot of InstructionsLoaded calls become one row, after a short wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      for (const f of ['/srv/www/demo/CLAUDE.md', '/srv/www/CLAUDE.md', '/srv/CLAUDE.md']) await post({ ...hook('InstructionsLoaded'), file_path: f });
      expect(rows('instructions_loaded')).toHaveLength(0);
      vi.advanceTimersByTime(2000);
      expect(rows('instructions_loaded')).toHaveLength(1);
      expect(rows('instructions_loaded')[0].summary).toMatch(/^3 rules files loaded \(at start\): CLAUDE\.md, \.\.\/CLAUDE\.md|^3 rules files loaded/);
    } finally { vi.useRealTimers(); }
  });

  it.skipIf(!SAMPLES_HERE)('the start of a session never makes a session "Claude is running" from a rules file alone', async () => {
    const other = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: other, project: 'demo', agent: 'main', kind: 'cw_session_launch', summary: '', payload: {} });
    const spy = vi.spyOn(t.ctx.sessions as unknown as { trustDone: (v: unknown) => void }, 'trustDone');
    await post(hook('ConfigChange'), other);
    await post(hook('FileChanged'), other);
    expect(spy).not.toHaveBeenCalled();
    await post(hook('Elicitation-form'), other);
    expect(spy).toHaveBeenCalled();
  });

  it.skipIf(!SAMPLES_HERE)('a passive event for a session CodeWorks does not know is stored but makes no session', async () => {
    const stranger = crypto.randomUUID();
    await post(hook('ConfigChange'), stranger);
    await post(hook('FileChanged'), stranger);
    expect(t.ctx.sessions.get(stranger)).toBeUndefined();
    expect(t.ctx.events.query({ session: stranger }).map((e) => e.kind).sort()).toEqual(['config_change', 'file_changed']);
    // an event that does show Claude running still makes it
    await post(hook('Elicitation-form'), stranger);
    expect(t.ctx.sessions.get(stranger)).toBeDefined();
  });

  it.skipIf(!SAMPLES_HERE)('one edit of a project\'s CLAUDE.md reaches every session in it: one row, not one per session', async () => {
    const second = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: second, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: '/srv/www/demo' } });
    await post(hook('FileChanged'));
    await post(hook('FileChanged'), second);
    expect(rows('file_changed').length + t.ctx.events.query({ session: second, kind: 'file_changed' }).length).toBe(1);
    await post({ ...hook('FileChanged'), file_path: '/srv/www/demo/.mcp.json' }, second);
    expect(t.ctx.events.query({ session: second, kind: 'file_changed' })).toHaveLength(1);
  });

  it.skipIf(!SAMPLES_HERE)('only a change of the user settings can be marked as CodeWorks\' own', async () => {
    noteOwnWrite();
    await post({ ...hook('ConfigChange'), source: 'local_settings' });
    await post({ ...hook('ConfigChange'), source: 'skills' });
    await post({ ...hook('ConfigChange'), source: 'user_settings', file_path: '/home/owner/.claude/settings.json' });
    const all = rows('config_change');
    expect(all.filter((e) => (e.payload as Record<string, unknown>).by_codeworks)).toHaveLength(1);
    expect(all.find((e) => (e.payload as Record<string, unknown>).by_codeworks)!.summary).toMatch(/^CodeWorks updated/);
  });

  it.skipIf(!SAMPLES_HERE)('an MCP question\'s sign-in link loses its query string once the question is over', async () => {
    await post({ ...hook('Elicitation-url'), url: 'https://auth.example.com/login?code=ONE-TIME&state=1' });
    expect((rows('elicitation')[0].payload as Record<string, unknown>).url).toBe('https://auth.example.com/login?code=ONE-TIME&state=1');
    expect(t.ctx.sessions.get(id)!.needs?.detail).toBe('https://auth.example.com/login?code=ONE-TIME&state=1');
    await post({ hook_event_name: 'PostToolUse', tool_name: 'mcp__x__y', tool_input: {}, tool_response: {}, tool_use_id: 'u' });
    expect((rows('elicitation')[0].payload as Record<string, unknown>).url).toBe('https://auth.example.com/login');
  });

  it.skipIf(!SAMPLES_HERE)('a ConfigChange just after CodeWorks wrote the settings is marked as its own; later ones are not', async () => {
    noteOwnWrite();
    await post({ ...hook('ConfigChange'), source: 'user_settings', file_path: '/home/owner/.claude/settings.json' });
    expect(rows('config_change')[0].summary).toBe('CodeWorks updated its hooks in your Claude Code settings');
    noteOwnWrite(Date.now() - 60_000);
    await post({ ...hook('ConfigChange'), source: 'user_settings', file_path: '/home/owner/.claude/settings.json' });
    expect(rows('config_change').map((e) => e.summary)).toContain('Settings changed under this session: your Claude Code settings (~/.claude/settings.json)');
  });
});

describe('the hooks card reads the last settings changes newest first', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let dir: string;
  const realHome = process.env.HOME;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhome-'));
    process.env.HOME = dir;
    if (os.homedir() !== dir) throw new Error('HOME override did not take');
    setClaudeVersionRunner(async () => NEWEST);
    t = makeCtx();
    app = await buildApp(t.ctx, [hooksAdminRoutes]);
  });
  afterEach(async () => { process.env.HOME = realHome; setClaudeVersionRunner(null); await app.close(); await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('the newest first; CodeWorks\' own writes left out; the version and the optional events shown', async () => {
    const add = (ts: number, summary: string, payload: Record<string, unknown> = {}) => t.ctx.events.add({ ts, session_id: 's', project: 'p', agent: 'main', kind: 'config_change', summary, payload });
    add(1000, 'oldest');
    add(2000, 'middle');
    add(3000, 'own', { by_codeworks: true });
    add(4000, 'newest');
    const r = (await app.inject({ method: 'GET', url: '/api/hooks/status', headers: { cookie: t.cookie } })).json();
    expect(r.configChanges.map((c: { summary: string }) => c.summary)).toEqual(['newest', 'middle', 'oldest']);
    // the version this CodeWorks was tested with, against the one installed
    expect(r.compat).toMatchObject({ installed: '2.1.316', state: expect.stringMatching(/^(tested|newer|older)$/), tested: expect.stringMatching(/^\d+\.\d+\.\d+$/), expired: expect.any(Boolean) });
    expect(r.optional).toMatchObject({ claudeVersion: NEWEST, installed: [], missing: expect.arrayContaining(['Elicitation', 'PermissionDenied']) });
  });
});
