import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import { loadFeatures, stopFeatures, featureProblems } from '../../src/features/loader.js';
import { rulesOf } from '../../src/features/rule-guard/rules.js';
import { checkDraft, definitionHash, guardFileOf, newId, readHits, type GuardRecord } from '../../src/features/rule-guard/store.js';
import { copyPath, hitsFile, RULE_GUARD, install, installRefusal, remove, rulesFile, scriptHash, settingsPath, settingsPaths, SELFTEST_WORD, status } from '../../src/features/rule-guard/spec.js';
import { runTests } from '../../src/features/rule-guard/tester.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { expectFast } from '../helpers/timing.js';

// The routes' test run can be held open after the real tests finished (gate.hold), so a test can change the guards while it "runs".
const gate = vi.hoisted(() => ({ hold: null as null | (() => Promise<void>) }));
vi.mock('../../src/features/rule-guard/tester.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/features/rule-guard/tester.js')>();
  return { ...real, runTests: async (...a: Parameters<typeof real.runTests>) => { const r = await real.runTests(...a); if (gate.hold) await gate.hold(); return r; } };
});

// Rule to guard: the rule list, the draft checks, the guard script run as a process (refuse, dry run, scope, breaker, fail open),
// the installer's changes to Claude Code's settings, tests and the ways round, and the person-only routes.
// cd server && NODE_ENV=test npx vitest run test/features/rule-guard.test.ts

const put = (p: string, t: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
let tmp: string; let home: string; let prevHome: string | undefined;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrg-')));
  home = path.join(tmp, 'home'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME; process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
});
afterEach(() => {
  // Remove while the throwaway home is still set: remove() must never act on the real ~/.claude (settingsPaths() throws without it).
  try { remove(); } catch { /* not installed */ }
  if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const rec = (over: Partial<GuardRecord> = {}): GuardRecord => ({
  id: newId(), project: '*', ruleText: 'Never force-push', ruleHash: 'h', kind: 'command-words', tools: ['Bash'], patterns: ['git push --force', 'git push -f'],
  examples: { block: ['git push --force origin main'], pass: ['git push origin main'] }, mode: 'enforce', testedHash: '', createdAt: 1, changedAt: 1, ...over,
});

/** The installed copy run on one call, with this guard alone in a rules file. */
function callGuard(records: GuardRecord[], call: unknown, extra: string[] = []): { status: number | null; stderr: string } {
  const f = path.join(tmp, 'rules.json');
  fs.writeFileSync(f, guardFileOf({ version: 1, guards: records }));
  const p = spawnSync(process.execPath, [copyPath(), '--rules', f, '--hits', path.join(tmp, 'hits.jsonl'), ...extra], { input: typeof call === 'string' ? call : JSON.stringify(call), encoding: 'utf8', timeout: 5000 });
  return { status: p.status, stderr: p.stderr };
}
const bash = (command: string, cwd = '/work/shop') => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd });

describe('the rule list', () => {
  it('lists sections and top-level bullets, flags no section required (none is copied on its own since 2026-12-05), ids by text, no repeats, code blocks skipped', () => {
    const md = '# shop\n\n## Hard rule\nThis spreads to every folder.\n\n## Style\n- Never force-push to main.\n- Use `npm run build` before committing.\n  - nested bullet is not a rule line here\n```\n- a bullet in code that is no rule\n```\n- Never force-push to main.\n- short\n';
    const r = rulesOf(md);
    expect(r.map((x) => [x.kind, x.text])).toEqual([['section', 'Hard rule'], ['section', 'Style'], ['bullet', 'Never force-push to main.'], ['bullet', 'Use `npm run build` before committing.']]);
    expect(r[0].required).toBe(false);
    expect(r[2].line).toBe(7);
    expect(rulesOf(md.replace('force-push', 'force push')).find((x) => x.text.includes('force push'))!.id).not.toBe(r[2].id);
  });
});

describe('drafts are checked', () => {
  const good = { kind: 'command-words', tools: ['Bash'], patterns: ['git push --force'], examples: { block: ['git push --force'], pass: ['git push'] } };
  it('takes a plain draft', () => { expect(checkDraft(good)).toMatchObject({ kind: 'command-words', patterns: ['git push --force'] }); });
  it('refuses regular expressions, spaces in paths, too-broad patterns, hidden characters, missing examples, the wrong tools', () => {
    const bad = (over: Record<string, unknown>) => expect(typeof checkDraft({ ...good, ...over })).toBe('string');
    bad({ patterns: ['rm (-rf|-fr)'] }); bad({ patterns: ['^rm.*$'] }); bad({ patterns: ['*'] }); bad({ patterns: ['**'] }); bad({ patterns: [] });
    bad({ patterns: ['git‮ push'] }); bad({ patterns: ['a*b*c*d*e*f*g*h'] });
    bad({ examples: { block: [], pass: ['x'] } }); bad({ examples: { block: ['x'], pass: [] } }); bad({ examples: { block: ['x'.repeat(301)], pass: ['y'] } });
    bad({ tools: ['Edit'] }); bad({ tools: [] }); bad({ kind: 'script' });
    expect(typeof checkDraft({ kind: 'path-glob', tools: ['Bash'], patterns: ['config/**'], examples: good.examples })).toBe('string');
    expect(typeof checkDraft({ kind: 'path-glob', tools: ['Edit'], patterns: ['my file'], examples: good.examples })).toBe('string');
    expect(checkDraft({ kind: 'path-glob', tools: ['Edit', 'Write', 'Read'], patterns: ['config/**', '.env'], examples: good.examples })).toMatchObject({ kind: 'path-glob' });
    expect(checkDraft({ kind: 'ask', askOn: 'path', tools: ['Edit'], patterns: ['src/db/**'], examples: good.examples })).toMatchObject({ askOn: 'path' });
  });
});

describe('the installed script (run as a process)', () => {
  beforeEach(() => { install(); });
  it('refuses a command holding the words of an enforced rule, with a plain reason; lets others through', () => {
    const r = callGuard([rec()], bash('git push --force origin main'));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Never force-push');
    expect(r.stderr).toContain('names only');
    expect(callGuard([rec()], bash('git push origin main')).status).toBe(0);
    expect(callGuard([rec()], bash('echo "git push --force"')).status).toBe(0); // the words are an argument of echo, not a git command
    expect(callGuard([rec()], bash('cd x && git push -f')).status).toBe(2);
    expect(callGuard([rec()], bash('echo $(git push --force)')).status).toBe(2);
    expect(callGuard([rec()], bash('/usr/bin/git push --force')).status).toBe(2);
  });
  it('dry run lets the call through and records that it would have refused (the id and time only, never the command)', () => {
    const r = callGuard([rec({ mode: 'dry' })], bash('git push --force SECRETWORD'));
    expect(r.status).toBe(0);
    const hits = fs.readFileSync(path.join(tmp, 'hits.jsonl'), 'utf8');
    expect(hits).toContain('"blocked":false');
    expect(hits).not.toContain('SECRETWORD');
    expect(hits).not.toContain('push');
  });
  it('a project rule covers calls from inside that project only; * covers all', () => {
    const g = rec({ project: '/work/shop' });
    expect(callGuard([g], bash('git push -f', '/work/shop/sub')).status).toBe(2);
    expect(callGuard([g], bash('git push -f', '/work/other')).status).toBe(0);
    expect(callGuard([g], bash('git push -f', '/work/shopper')).status).toBe(0);
  });
  it('path rules: edit/write/read tools, relative paths against the cwd, globs, the project-relative path; other tools untouched', () => {
    const g = rec({ kind: 'path-glob', tools: ['Edit', 'Write'], patterns: ['config/**', '.env', '*.pem'], project: '/work/shop', ruleText: 'Do not touch config' });
    const call = (tool: string, p: string, cwd = '/work/shop') => ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: p }, cwd });
    expect(callGuard([g], call('Edit', '/work/shop/config/db.yml')).status).toBe(2);
    expect(callGuard([g], call('Write', 'config/a/b.yml')).status).toBe(2);
    expect(callGuard([g], call('Edit', '/work/shop/sub/.env')).status).toBe(2);
    expect(callGuard([g], call('Edit', '/work/shop/keys/id.pem')).status).toBe(2);
    expect(callGuard([g], call('Edit', '/work/shop/src/a.ts')).status).toBe(0);
    expect(callGuard([g], call('Edit', '/work/shop/src/../config/x')).status).toBe(2);
    expect(callGuard([g], call('Read', '/work/shop/config/db.yml')).status).toBe(0); // Read is not in this rule's tools
    expect(callGuard([g], call('Bash', '/work/shop/config/db.yml')).status).toBe(0);
  });
  it('fails open: bad stdin, no rules file, bad rules JSON, a huge or odd command, rules for another version', () => {
    expect(callGuard([rec()], 'not json').status).toBe(0);
    expect(spawnSync(process.execPath, [copyPath()], { input: JSON.stringify(bash('git push -f')), encoding: 'utf8' }).status).toBe(0);
    fs.writeFileSync(path.join(tmp, 'bad.json'), '{ nope');
    expect(spawnSync(process.execPath, [copyPath(), '--rules', path.join(tmp, 'bad.json')], { input: JSON.stringify(bash('git push -f')), encoding: 'utf8' }).status).toBe(0);
    fs.writeFileSync(path.join(tmp, 'v2.json'), JSON.stringify({ version: 2, rules: [] }));
    expect(spawnSync(process.execPath, [copyPath(), '--rules', path.join(tmp, 'v2.json')], { input: JSON.stringify(bash('git push -f')), encoding: 'utf8' }).status).toBe(0);
    expect(callGuard([rec()], bash('x'.repeat(190_000))).status).toBe(0);
    expect(callGuard([rec()], bash('git push --force "unterminated')).status).toBeLessThanOrEqual(2);
  });
  it('refuses the built-in test word, and a long command is read in time', () => {
    expect(spawnSync(process.execPath, [copyPath()], { input: JSON.stringify(bash(`echo ${SELFTEST_WORD}`)), encoding: 'utf8' }).status).toBe(2);
    const long = 'echo ' + 'a b '.repeat(1900);
    expectFast('guard on a long command', () => callGuard([rec()], bash(long)), 2500, 3);
  });
});

describe('the guard script, the hard cases', () => {
  beforeEach(() => { install(); });
  it('a glob with many stars over long text takes linear time, not minutes (no backtracking)', () => {
    const g = rec({ patterns: ['*a*a*a*a*a*a*b'], kind: 'command-words' });
    const word = 'a'.repeat(1900);
    const t0 = performance.now();
    const r = callGuard([g], bash(`echo ${word}`));
    expect(r.status).toBe(0);
    expect(performance.now() - t0).toBeLessThan(3000);
    const p = rec({ kind: 'path-glob', tools: ['Edit'], patterns: ['**/*a*a*a*a*a*a*b'], project: '*' });
    const t1 = performance.now();
    expect(callGuard([p], { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: `/x/${'a'.repeat(900)}` }, cwd: '/x' }).status).toBe(0);
    expect(performance.now() - t1).toBeLessThan(3000);
  });
  it('running out of work on one rule never lets through a call another rule refuses', () => {
    const wide = rec({ id: 'wide', patterns: ['*a*a*a*a*a*a*a*b'], ruleText: 'wide star rule' });
    const push = rec({ id: 'push', patterns: ['git push'], ruleText: 'no pushes' });
    const call = bash(`git push ${'q'.repeat(190_000)}`);
    expect(callGuard([wide, push], call).status).toBe(2);
    expect(callGuard([push, wide], call).status).toBe(2);
    // and a star-free phrase is tried before a starry one inside one rule
    expect(callGuard([rec({ patterns: ['*a*a*a*a*a*a*a*b', 'git push'] })], call).status).toBe(2);
  });
  it('globs still match: runs of stars merge, * stops at / in a path, ** does not', () => {
    const g = rec({ kind: 'path-glob', tools: ['Edit'], project: '*', patterns: ['src/*/x.ts', 'docs/**/y.md', 'k***z'] });
    const edit = (p: string) => callGuard([g], { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: p }, cwd: '/w' }).status;
    expect(edit('/w/src/a/x.ts')).toBe(2);
    expect(edit('/w/src/a/b/x.ts')).toBe(0);
    expect(edit('/w/docs/a/b/c/y.md')).toBe(2);
    expect(edit('/w/q/k123z')).toBe(2);
    expect(edit('/w/k/z')).toBe(2); // *** crosses a slash, like **
  });
  it('an ask rule exits 0 and prints Claude Code\'s permission decision "ask", it does not refuse', () => {
    const r = callGuard([rec({ kind: 'ask', askOn: 'command', patterns: ['npm publish'], ruleText: 'Ask before publishing' })], bash('npm publish'));
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    const out = spawnSync(process.execPath, [copyPath(), '--rules', path.join(tmp, 'rules.json'), '--no-hits'], { input: JSON.stringify(bash('npm publish')), encoding: 'utf8' });
    const j = JSON.parse(out.stdout);
    expect(j.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'ask' });
    expect(j.hookSpecificOutput.permissionDecisionReason).toContain('Ask before publishing');
    expect(spawnSync(process.execPath, [copyPath(), '--rules', path.join(tmp, 'rules.json'), '--no-hits'], { input: JSON.stringify(bash('npm test')), encoding: 'utf8' }).stdout).toBe('');
  });
  it('the breaker counts per session: one session\'s runaway does not switch the rule off for another', () => {
    const g = rec();
    const lines = Array.from({ length: 20 }, () => JSON.stringify({ id: g.id, at: Date.now(), mode: 'enforce', blocked: true, session: 'sessionA' })).join('\n') + '\n';
    fs.writeFileSync(path.join(tmp, 'hits.jsonl'), lines);
    const as = (session_id: string) => callGuard([g], { ...bash('git push -f'), session_id });
    expect(as('sessionA').status).toBe(0);
    expect(as('sessionB').status).toBe(2);
    expect(fs.readFileSync(path.join(tmp, 'hits.jsonl'), 'utf8')).toContain('"breaker":true');
  });
  it('hits.jsonl is rotated past 2 MB and not opened through a link', () => {
    const f = path.join(tmp, 'hits.jsonl');
    fs.writeFileSync(f, 'x'.repeat(2 * 1024 * 1024 + 10));
    callGuard([rec({ mode: 'dry' })], bash('git push -f'));
    expect(fs.existsSync(`${f}.1`)).toBe(true);
    expect(fs.statSync(f).size).toBeLessThan(1000);
    fs.rmSync(f); fs.rmSync(`${f}.1`);
    fs.writeFileSync(path.join(tmp, 'elsewhere.txt'), '');
    fs.symlinkSync(path.join(tmp, 'elsewhere.txt'), f);
    expect(callGuard([rec({ mode: 'dry' })], bash('git push -f')).status).toBe(0);
    expect(fs.readFileSync(path.join(tmp, 'elsewhere.txt'), 'utf8')).toBe('');
  });
  it('a very large input is parsed whole: a forbidden command after big padding in another field is still found', () => {
    const call = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push -f', description: 'x'.repeat(2_000_000) }, cwd: '/w' };
    expect(callGuard([rec()], call).status).toBe(2);
  });
  it('the script re-checks patterns, never matches the guard\'s own files or the settings files, and the test word only counts without rules', () => {
    // a pattern with a regex character in the file is not used at all
    const g = rec({ patterns: ['git (push|pull)'] });
    expect(callGuard([g], bash('git push')).status).toBe(0);
    const everything = rec({ kind: 'path-glob', tools: ['Edit'], project: '*', patterns: ['**/*.json', '**/*.ts'] });
    const edit = (p: string) => callGuard([everything], { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: p }, cwd: '/w' }).status;
    expect(edit('/w/src/a.ts')).toBe(2);
    expect(edit(path.join(tmp, 'rules.json'))).toBe(0); // the rules folder is the folder of the --rules file
    expect(edit('/home/x/.claude/settings.json')).toBe(0);
    expect(edit('/home/x/.claude2/settings.local.json')).toBe(0);
    expect(edit('/w/settings.json')).toBe(2);
    expect(callGuard([rec()], bash(`echo ${SELFTEST_WORD}`)).status).toBe(0); // with rules given, the word means nothing
  });
});

describe('the fired counts', () => {
  it('count every hit of the last 30 days: the whole current hits file and the rotated one, not only the newest 1 MB', () => {
    const f = hitsFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const now = Date.now();
    const line = (id: string, at: number, extra: Record<string, unknown> = {}) => `${JSON.stringify({ id, at, mode: 'dry', blocked: false, session: 'sessionA', ...extra })}\n`;
    try {
      // The rotated file (as the guard script leaves it past 2 MB) holds 5 recent hits and 1 older than 30 days.
      fs.writeFileSync(`${f}.1`, line('gold', now - 1000).repeat(5) + line('gold', now - 40 * 86_400_000));
      // The current file: 2 hits of 'gold' at its start, then about 1.5 MB of another guard's hits.
      const filler = line('noisy', now - 500);
      fs.writeFileSync(f, line('gold', now - 2000, { blocked: true }).repeat(2) + filler.repeat(Math.ceil((1.5 * 1024 * 1024) / filler.length)));
      const h = readHits(30 * 86_400_000, now).get('gold');
      expect(h).toMatchObject({ fired: 7, blocked: 2 });
    } finally { fs.rmSync(f, { force: true }); fs.rmSync(`${f}.1`, { force: true }); }
  });
});

describe('Claude Code\'s settings are never the real ones', () => {
  it('settingsPaths() throws under a test runner without a throwaway home, and install refuses a test copy', () => {
    delete process.env.CODEWORKS_TEST_CLAUDE_HOME;
    try {
      expect(() => settingsPaths()).toThrow(/throwaway/);
      expect(() => status()).toThrow(/throwaway/);
      expect(() => install()).toThrow();
      expect(() => remove()).toThrow(/throwaway/);
      expect(installRefusal()).toContain('test copy'); // CODEWORKS_DATA_DIR is set by the test runner
    } finally { process.env.CODEWORKS_TEST_CLAUDE_HOME = home; }
    expect(settingsPath()).toBe(path.join(home, '.claude', 'settings.json'));
    expect(installRefusal()).toBeNull();
  });
  it('a second account folder (claude2) gets the entry too, and status says where it is not running', () => {
    expect(settingsPaths().map((p) => p.account)).toEqual(['Main']);
    fs.mkdirSync(path.join(home, '.claude2'));
    expect(settingsPaths().map((p) => p.account)).toEqual(['Main', 'claude2']);
    const st = install();
    expect(st).toMatchObject({ installed: true, current: true, missingOn: [] });
    expect(fs.readFileSync(path.join(home, '.claude2', 'settings.json'), 'utf8')).toContain('codeworks-rule-guard');
    fs.writeFileSync(path.join(home, '.claude2', 'settings.json'), '{}');
    expect(status()).toMatchObject({ installed: false, missingOn: ['claude2'] });
    remove();
    expect(status().entryPresent).toBe(false);
    // the second account folder being the same place as Main's (a link) is not counted twice
    fs.rmSync(path.join(home, '.claude2'), { recursive: true });
    fs.symlinkSync(path.join(home, '.claude'), path.join(home, '.claude2'));
    expect(settingsPaths().map((p) => p.account)).toEqual(['Main']);
  });
  it('a settings.json that is a link: one real file gets one install, and a link leading outside is refused', () => {
    fs.mkdirSync(path.join(home, '.claude2'));
    put(settingsPath(), '{}');
    fs.symlinkSync(settingsPath(), path.join(home, '.claude2', 'settings.json'));
    expect(settingsPaths().map((p) => p.account)).toEqual(['Main']); // claude2's file is Main's file
    install();
    expect(fs.readFileSync(settingsPath(), 'utf8')).toContain('codeworks-rule-guard');
    expect(fs.readdirSync(path.join(home, '.claude')).filter((n) => n.endsWith('.pre-codeworks'))).toHaveLength(1);
    remove();
    // claude2's settings.json leading outside both account folders is skipped; Main's would be refused
    fs.rmSync(path.join(home, '.claude2', 'settings.json'));
    put(path.join(tmp, 'elsewhere.json'), '{"keep":true}');
    fs.symlinkSync(path.join(tmp, 'elsewhere.json'), path.join(home, '.claude2', 'settings.json'));
    expect(settingsPaths().map((p) => p.account)).toEqual(['Main']);
    install();
    expect(fs.readFileSync(path.join(tmp, 'elsewhere.json'), 'utf8')).toBe('{"keep":true}');
    remove();
    const mainFile = path.join(home, '.claude', 'settings.json');
    fs.rmSync(mainFile);
    fs.symlinkSync(path.join(tmp, 'elsewhere.json'), mainFile);
    expect(() => settingsPaths()).toThrow(/link that leads outside/);
    expect(() => install()).toThrow(/link that leads outside/);
    expect(fs.readFileSync(path.join(tmp, 'elsewhere.json'), 'utf8')).toBe('{"keep":true}');
    fs.rmSync(mainFile);
  });
  it('the definition hash includes the shipped script, so an updated script needs the tests run again', () => {
    const g = rec();
    const before = definitionHash(g);
    expect(definitionHash(g)).toBe(before);
    expect(scriptHash()).toMatch(/^[0-9a-f]{64}$/);
    // A shipped script with other bytes: the same guard no longer has the hash its passing tests were recorded for.
    const shipped = RULE_GUARD.source;
    const changed = path.join(tmp, 'rule-guard-changed.mjs');
    fs.writeFileSync(changed, `${fs.readFileSync(shipped, 'utf8')}\n// a later version\n`);
    RULE_GUARD.source = changed;
    try {
      expect(definitionHash(g)).not.toBe(before);
      expect({ ...g, testedHash: before }.testedHash === definitionHash(g)).toBe(false);
    } finally { RULE_GUARD.source = shipped; }
    expect(definitionHash(g)).toBe(before);
  });
});

describe('installing changes only its own entry in Claude Code\'s settings', () => {
  it('adds one marked entry (backup kept), leaves every other hook alone, Update is a no-op, Remove takes out only its own', () => {
    const before = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node /x/other-guard.js # mine' }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] }, model: 'x' };
    put(settingsPath(), JSON.stringify(before));
    const st = install();
    expect(st).toMatchObject({ installed: true, current: true });
    const after = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    expect(after.model).toBe('x');
    expect(after.hooks.Stop).toEqual(before.hooks.Stop);
    expect(after.hooks.PreToolUse[0]).toEqual(before.hooks.PreToolUse[0]);
    const mine = JSON.stringify(after.hooks.PreToolUse).match(/codeworks-rule-guard/g);
    expect(mine).toHaveLength(1);
    expect(fs.existsSync(`${settingsPath()}.pre-codeworks`)).toBe(true);
    expect(JSON.stringify(after)).toContain('Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit|Read');
    install();
    expect(JSON.stringify(JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))).match(/codeworks-rule-guard/g)).toHaveLength(1);
    remove();
    expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).hooks).toEqual(before.hooks);
    expect(status().installed).toBe(false);
  });
});

describe('Run tests', () => {
  it('runs the examples through the installed copy and lists the ways round that got through', async () => {
    install();
    const t = await runTests(rec());
    expect(t.ok).toBe(true);
    expect(t.results.map((x) => [x.expected, x.got])).toEqual([['refuse', 'refuse'], ['pass', 'pass']]);
    const labels = Object.fromEntries(t.around.map((a) => [a.label, a.gotThrough]));
    expect(labels['Wrapped in sh -c']).toBe(true);
    expect(labels['Piped into a shell']).toBe(true);
    expect(t.around.length).toBe(5);
    const bad = await runTests(rec({ examples: { block: ['git push origin main'], pass: ['git push --force'] } }));
    expect(bad.ok).toBe(false);
    expect(bad.around).toEqual([]);
    const p = await runTests(rec({ kind: 'path-glob', tools: ['Edit'], patterns: ['config/**'], project: '/work/shop', examples: { block: ['/work/shop/config/a.yml'], pass: ['/work/shop/src/a.ts'] } }));
    expect(p.ok).toBe(true);
    expect(p.around.find((a) => a.label.startsWith('A shell command'))!.gotThrough).toBe(true);
    expect(fs.readdirSync(path.dirname(rulesFile())).filter((n) => n.startsWith('test-'))).toEqual([]);
  });
  it('an ask guard is tested as "ask" (exit 0 with the permission decision), and a nasty glob cannot freeze the test run', async () => {
    install();
    const ask = await runTests(rec({ kind: 'ask', askOn: 'command', patterns: ['npm publish'], examples: { block: ['npm publish'], pass: ['npm test'] } }));
    expect(ask.results.map((x) => [x.expected, x.got, x.ok])).toEqual([['refuse', 'refuse', true], ['pass', 'pass', true]]);
    const t0 = performance.now();
    const nasty = await runTests(rec({ patterns: ['*a*a*a*a*a*b'], examples: { block: [`echo ${'a'.repeat(1500)}b`], pass: [`echo ${'a'.repeat(1900)}`] } }));
    expect(performance.now() - t0).toBeLessThan(8000);
    expect(nasty.results.map((x) => x.ok)).toEqual([true, true]);
  });
  it('needs the installed copy', async () => {
    try { fs.unlinkSync(copyPath()); } catch { /* none */ }
    await expect(runTests(rec())).rejects.toThrow(/not installed/);
  });
});

describe('the routes', () => {
  let t: TestCtx; let app: FastifyInstance; let root: string; let proj: string; let wasVia: ((r: ViaReq) => boolean) | null = null;
  const MD = '# shop\n\n## Git\n- Never force-push to main.\n- Keep commits small and focused.\n';
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrgr-')));
    proj = path.join(root, 'shop'); fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), MD);
    t = makeCtx([root]);
    const f = await loadFeatures(t.ctx);
    expect(featureProblems().filter((x) => x.includes('rule-guard'))).toEqual([]);
    app = await buildApp(t.ctx, [f.routes, featureRoutes]);
    wasVia = setViaApacheForTests(viaTestHeader);
    // Safety features are off at home until switched on (and the switch is the person's).
    expect((await app.inject({ method: 'GET', url: `/api/rule-guard?project=${encodeURIComponent(proj)}`, headers: browserHeaders(t) })).statusCode).toBe(404);
    expect((await setFeature(app, t, 'rule-guard', true)).statusCode).toBe(200);
  });
  afterAll(async () => { setViaApacheForTests(wasVia); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const q = encodeURIComponent;
  const list = async () => (await app.inject({ method: 'GET', url: `/api/rule-guard?project=${q(proj)}`, headers: browserHeaders(t) })).json();
  const post = (url: string, payload: unknown, headers = browserHeaders(t)) => app.inject({ method: 'POST', url: `/api/rule-guard/${url}`, payload: payload as object, headers });
  const draft = { kind: 'command-words', tools: ['Bash'], patterns: ['git push --force', 'git push -f'], examples: { block: ['git push --force origin main'], pass: ['git push origin main'] } };

  it('lists the rules as Advice with the names-only line, and refuses odd project folders', async () => {
    const l = await list();
    expect(l.rules.map((r: { text: string; mark: string }) => [r.text, r.mark])).toEqual([['Git', 'advice'], ['Never force-push to main.', 'advice'], ['Keep commits small and focused.', 'advice']]);
    expect(l.namesOnly).toBe('A guard reads the names in a call. It is a net against slips, not a wall.');
    for (const bad of ['', '?project=rel', `?project=${q(os.tmpdir())}`, `?project=${q(root)}`]) expect((await app.inject({ method: 'GET', url: `/api/rule-guard${bad}`, headers: browserHeaders(t) })).statusCode).toBe(400);
  });
  it('everything that changes anything is the person\'s only: a session-style call is 403 and nothing changes', async () => {
    setViaApacheForTests(null);
    try {
      const plain = { ...browserHeaders(t) } as Record<string, string>; delete plain['x-codeworks-via'];
      for (const url of ['install', 'uninstall', 'draft', 'test', 'mode', 'remove']) expect((await post(url, { project: proj }, plain)).statusCode, url).toBe(403);
    } finally { setViaApacheForTests(viaTestHeader); }
    expect(status().entryPresent).toBe(false);
    expect(fs.existsSync(rulesFile())).toBe(false);
  });
  it('the whole path: draft, no switching on before tests, tests, dry run, then enforce, marks true at each step', async () => {
    const rule = (await list()).rules.find((r: { text: string }) => r.text.startsWith('Never force-push'));
    expect((await post('draft', { project: proj, rule: 'nope', draft })).statusCode).toBe(404);
    expect((await post('draft', { project: proj, rule: rule.id, draft: { ...draft, patterns: ['rm (a|b)'] } })).statusCode).toBe(400);
    const d = await post('draft', { project: proj, rule: rule.id, scope: 'project', draft });
    expect(d.statusCode).toBe(200);
    const guard = d.json().id;
    expect((await list()).rules[1]).toMatchObject({ mark: 'advice', guard: { mode: 'off', tested: false } });
    expect((await post('mode', { project: proj, guard, mode: 'dry' })).statusCode).toBe(409); // not installed, not tested
    expect((await post('test', { project: proj, guard })).statusCode).toBe(409); // no copy yet
    expect((await post('install', {})).json()).toMatchObject({ installed: true, current: true });
    expect((await post('mode', { project: proj, guard, mode: 'dry' })).json().error).toContain('Run the tests first');
    const test = (await post('test', { project: proj, guard })).json();
    expect(test.ok).toBe(true);
    expect(test.namesOnly).toContain('not a wall');
    expect((await post('mode', { project: proj, guard, mode: 'enforce' })).json().error).toContain('dry run');
    expect((await post('mode', { project: proj, guard, mode: 'dry' })).statusCode).toBe(200);
    expect((await list()).rules[1]).toMatchObject({ mark: 'dry', guard: { mode: 'dry', tested: true } });
    expect(JSON.parse(fs.readFileSync(rulesFile(), 'utf8')).rules).toHaveLength(1);
    expect((await post('mode', { project: proj, guard, mode: 'enforce' })).statusCode).toBe(200);
    expect((await list()).rules[1].mark).toBe('enforced');
    // changing the draft switches the guard off and needs tests again
    await post('draft', { project: proj, rule: rule.id, scope: 'project', draft: { ...draft, patterns: ['git push --force'] } });
    const after = await list();
    expect(after.rules[1]).toMatchObject({ mark: 'advice', guard: { mode: 'off', tested: false } });
    expect(JSON.parse(fs.readFileSync(rulesFile(), 'utf8')).rules).toHaveLength(0);
    // a project that turns hooks off is told so; a rule edited since is shown apart
    await post('test', { project: proj, guard }); await post('mode', { project: proj, guard, mode: 'dry' });
    fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), '{"disableAllHooks": true}');
    expect((await list()).rules[1]).toMatchObject({ mark: 'off-here' });
    fs.rmSync(path.join(proj, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), MD.replace('Never force-push to main.', 'Never force-push to main or release.'));
    const changed = await list();
    expect(changed.orphans).toHaveLength(1);
    expect(changed.orphans[0].problem).toContain('changed or is gone');
    expect((await post('mode', { project: proj, guard, mode: 'enforce' })).statusCode).toBe(409);
    // Remove all guards: the entry goes and every guard is off
    expect((await post('uninstall', {})).json()).toMatchObject({ installed: false });
    expect(JSON.parse(fs.readFileSync(rulesFile(), 'utf8')).rules).toHaveLength(0);
    expect((await post('remove', { project: proj, guard })).statusCode).toBe(200);
    expect((await list()).orphans).toEqual([]);
    expect(definitionHash(rec())).toMatch(/^[0-9a-f]{64}$/);
  });
  it('a test run never writes back what it read before the run: a switch-off, delete or new draft made meanwhile stays', async () => {
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), MD);
    await post('install', {});
    const rules = (await list()).rules;
    const push = rules.find((r: { text: string }) => r.text.startsWith('Never force-push'));
    const small = rules.find((r: { text: string }) => r.text.startsWith('Keep commits'));
    const a = (await post('draft', { project: proj, rule: push.id, scope: 'project', draft })).json().id;
    const b = (await post('draft', { project: proj, rule: small.id, scope: 'project', draft: { ...draft, patterns: ['git commit -a'], examples: { block: ['git commit -a'], pass: ['git commit'] } } })).json().id;
    expect((await post('test', { project: proj, guard: b })).json().ok).toBe(true);
    expect((await post('mode', { project: proj, guard: b, mode: 'dry' })).statusCode).toBe(200);
    const during = async (meanwhile: () => Promise<unknown>) => {
      let release!: () => void; let entered!: () => void;
      const inside = new Promise<void>((r) => { entered = r; });
      gate.hold = () => { entered(); return new Promise<void>((r) => { release = r; }); };
      try {
        const run = post('test', { project: proj, guard: a });
        await inside; await meanwhile(); release();
        return await run;
      } finally { gate.hold = null; }
    };
    // B switched off while A's tests run: B stays off, in the records and in the guard's rules file, and A is marked tested.
    const r1 = await during(() => post('mode', { project: proj, guard: b, mode: 'off' }));
    expect(r1.statusCode).toBe(200);
    let l = await list();
    expect(l.rules.find((r: { id: string }) => r.id === small.id).guard).toMatchObject({ mode: 'off' });
    expect(l.rules.find((r: { id: string }) => r.id === push.id).guard).toMatchObject({ tested: true });
    expect(JSON.parse(fs.readFileSync(rulesFile(), 'utf8')).rules).toHaveLength(0);
    // B deleted while A's tests run: B does not come back.
    await during(() => post('remove', { project: proj, guard: b }));
    l = await list();
    expect(l.rules.find((r: { id: string }) => r.id === small.id).guard).toBeNull();
    // A's draft changed while its tests ran: the new draft stays, not marked tested, and the answer says to run the tests again.
    const r3 = await during(() => post('draft', { project: proj, rule: push.id, scope: 'project', draft: { ...draft, patterns: ['git push --force'] } }));
    expect(r3.statusCode).toBe(409);
    expect(r3.json().error).toContain('changed while');
    l = await list();
    expect(l.rules.find((r: { id: string }) => r.id === push.id).guard).toMatchObject({ patterns: ['git push --force'], tested: false });
    await post('remove', { project: proj, guard: a });
  });
  it('Run tests refuses while the installed copy is out of date, so a pass is never recorded for a script that did not run', async () => {
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), MD);
    await post('install', {});
    const push = (await list()).rules.find((r: { text: string }) => r.text.startsWith('Never force-push'));
    const g = (await post('draft', { project: proj, rule: push.id, scope: 'project', draft })).json().id;
    // The installed copy is now not the shipped script (as after a CodeWorks update that changed the script, before Update).
    const copy = copyPath();
    const good = fs.readFileSync(copy, 'utf8');
    fs.writeFileSync(copy, `${good}\n// an older version\n`);
    try {
      expect(status().current).toBe(false);
      const r = await post('test', { project: proj, guard: g });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toContain('Update');
      expect((await list()).rules.find((x: { id: string }) => x.id === push.id).guard).toMatchObject({ tested: false });
    } finally { fs.writeFileSync(copy, good); }
    expect(status().current).toBe(true);
    expect((await post('test', { project: proj, guard: g })).json().ok).toBe(true);
    await post('remove', { project: proj, guard: g });
  });
  it('Run tests refuses an out-of-date copy also while one account has no entry (the copy, not the accounts, decides)', async () => {
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), MD);
    await post('install', {});
    const push = (await list()).rules.find((r: { text: string }) => r.text.startsWith('Never force-push'));
    const g = (await post('draft', { project: proj, rule: push.id, scope: 'project', draft })).json().id;
    // A second account folder made after the install: it has no entry, so not every account is installed.
    fs.mkdirSync(path.join(home, '.claude2'));
    const copy = copyPath();
    const good = fs.readFileSync(copy, 'utf8');
    fs.writeFileSync(copy, `${good}\n// an older version\n`);
    try {
      // status() is not "installed" (claude2 has no entry), so a check on installed && !current would let this through.
      expect(status().installed).toBe(false);
      expect(status().accounts.map((a) => [a.account, a.installed])).toEqual([['Main', true], ['claude2', false]]);
      const r = await post('test', { project: proj, guard: g });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toContain('Update');
      expect((await list()).rules.find((x: { id: string }) => x.id === push.id).guard).toMatchObject({ tested: false });
      // The copy brought back to the shipped script: the tests run, though claude2 still has no entry.
      fs.writeFileSync(copy, good);
      expect((await post('test', { project: proj, guard: g })).json().ok).toBe(true);
    } finally { fs.writeFileSync(copy, good); fs.rmSync(path.join(home, '.claude2'), { recursive: true, force: true }); }
    await post('remove', { project: proj, guard: g });
  });
  it('a guard that covers every project is listed as such in another project, not as an orphan, and says what "all" means', async () => {
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), MD);
    const blog = path.join(root, 'blog'); fs.mkdirSync(path.join(blog, '.git'), { recursive: true }); fs.writeFileSync(path.join(blog, 'CLAUDE.md'), '# blog\n- Write short posts only.\n');
    await post('install', {});
    const rule = (await list()).rules.find((r: { text: string }) => r.text.startsWith('Never force-push'));
    const d = await post('draft', { project: proj, rule: rule.id, scope: 'all', draft });
    const there = (await app.inject({ method: 'GET', url: `/api/rule-guard?project=${q(blog)}`, headers: browserHeaders(t) })).json();
    expect(there.orphans).toEqual([]);
    expect(there.everywhere.map((g: { id: string }) => g.id)).toEqual([d.json().id]);
    expect((await list()).everywhere).toEqual([]);
    await post('remove', { project: proj, guard: d.json().id });
  });
  it('saving a draft that did not change keeps the guard on (Save and run tests on a running guard does not switch it off)', async () => {
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), MD);
    await post('install', {});
    const rule = (await list()).rules.find((r: { text: string }) => r.text.startsWith('Never force-push'));
    const guard = (await post('draft', { project: proj, rule: rule.id, scope: 'project', draft })).json().id;
    expect((await post('test', { project: proj, guard })).json().ok).toBe(true);
    expect((await post('mode', { project: proj, guard, mode: 'dry' })).statusCode).toBe(200);
    expect((await post('mode', { project: proj, guard, mode: 'enforce' })).statusCode).toBe(200);
    // The same draft saved again (what Save and run tests does first): still enforced, still tested, still in the guard's rules file.
    expect((await post('draft', { project: proj, rule: rule.id, scope: 'project', draft })).json().id).toBe(guard);
    expect((await list()).rules[1]).toMatchObject({ mark: 'enforced', guard: { mode: 'enforce', tested: true } });
    expect(JSON.parse(fs.readFileSync(rulesFile(), 'utf8')).rules).toHaveLength(1);
    expect((await post('test', { project: proj, guard })).json().ok).toBe(true);
    expect((await list()).rules[1]).toMatchObject({ mark: 'enforced' });
    // A different scope is a change: off again.
    await post('draft', { project: proj, rule: rule.id, scope: 'all', draft });
    expect((await list()).rules[1]).toMatchObject({ mark: 'advice', guard: { mode: 'off', tested: false } });
    await post('remove', { project: proj, guard });
  });
  it('an every-project guard that is on shows in a project that has its own (off) guard for the same rule', async () => {
    fs.writeFileSync(path.join(proj, 'CLAUDE.md'), MD);
    const other = path.join(root, 'shop2'); fs.mkdirSync(path.join(other, '.git'), { recursive: true }); fs.writeFileSync(path.join(other, 'CLAUDE.md'), MD);
    await post('install', {});
    const rule = (await list()).rules.find((r: { text: string }) => r.text.startsWith('Never force-push'));
    // B (proj) has its own guard, left off; A (other) makes one for the same rule covering every project, and switches it on.
    const own = (await post('draft', { project: proj, rule: rule.id, scope: 'project', draft })).json().id;
    const all = (await post('draft', { project: other, rule: rule.id, scope: 'all', draft })).json().id;
    expect(all).not.toBe(own);
    expect((await post('test', { project: other, guard: all })).json().ok).toBe(true);
    expect((await post('mode', { project: other, guard: all, mode: 'dry' })).statusCode).toBe(200);
    const l = await list();
    const r = l.rules.find((x: { id: string }) => x.id === rule.id);
    const shown = [r.guard?.id, ...l.everywhere.map((g: { id: string }) => g.id)];
    expect(shown).toContain(all);
    expect(shown).toContain(own);
    expect(r.mark).toBe('dry');
    await post('remove', { project: other, guard: all }); await post('remove', { project: proj, guard: own });
  });
});
