import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLaunch, type LaunchPartsInput } from '../../src/features/launch.js';
import { allFeatures, loadFeatures, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { launchPieceProblems } from '../../src/features/rules.js';
import { feature } from '../../src/features/guide-skill/index.js';
import { readPack } from '../../src/features/skills-pack/check.js';
import { GUIDE_DIR, GUIDE_NAME, forgetGuideUsableForTests, guideInstalled, guideProblemsCached, guideUsable, readGuide } from '../../src/features/guide-skill/check.js';
import { guideLaunch } from '../../src/features/guide-skill/launch.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { extraPlugins } from '../../src/services/extraPlugins.js';
import { driftProblems, guideOf, main as guideMain, readHelp, serverProblems, writeGuide } from '../../../scripts/guide-skill.ts';
import { GUIDE_PLUGIN } from '../../../web/src/help/guideSkill.ts';
import { makeCtx, type TestCtx } from '../testctx.js';
import { IN_CLEAN_SOURCE } from '../edition.js';
import { HOME_PROFILE } from '../../src/profile/home.js';

// The CodeWorks Guide skill: the plugin made from the real Help, the server's check of it, the launch part, the switch
// and the script (the clean source's plan of it: guide-skill-clean.test.ts, which stays out of the clean source with the
// plan). A copy in a throwaway folder is changed for each refusal.
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const REF = ['skills', 'ask', 'reference'];
let tmp: string;
let n = 0;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguide-t-')); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

// The home box's name as Help writes it, read from the home profile (this test runs at home only).
const BOX = new RegExp(HOME_PROFILE.boxName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
// This repo has no guide folder (the home edition); the clean source made from it carries one, and these tests run there too.
const HERE = fs.existsSync(GUIDE_DIR);
const real = guideOf(ROOT);
/** The real guide, written into a fresh folder to change. */
function fresh(): string {
  const dir = path.join(tmp, `g${n++}`);
  writeGuide(real, dir);
  return dir;
}
const refFile = (dir: string, name: string) => path.join(dir, ...REF, name);
const problemsAfter = (change: (dir: string) => void, off: string[] = []) => { const d = fresh(); change(d); return readGuide(d, off).problems; };

describe('the guide made from the real Help', () => {
  it('has a file for every clean topic, the glossary and the index, and no problem of its own', () => {
    expect(real.problems).toEqual([]);
    expect(real.topics.length).toBeGreaterThan(60);
    for (const id of real.topics) expect(Object.hasOwn(real.files, `skills/ask/reference/${id}.md`)).toBe(true);
    expect(real.topics).not.toContain('clients'); // a home-only topic (the Android tools' are in both editions now)
  });
  it.skipIf(IN_CLEAN_SOURCE)('names nothing of a home-only part: no home-only topic, and not the box\'s name', () => {
    const home = Object.entries(readHelp(ROOT).topics).filter(([, t]) => /^edition:\s*home\s*$/m.test(t)).map(([f]) => path.basename(f, '.md'));
    expect(home.length).toBeGreaterThan(0);
    for (const id of home) expect(real.files[`skills/ask/reference/${id}.md`]).toBeUndefined();
    expect(Object.values(real.files).join('\n')).not.toMatch(BOX);
  });
  it('leaves no picture or Help link, and its server check accepts it', () => {
    expect(Object.values(real.files).join('\n')).not.toMatch(/\]\(\s*(?:shot|help|action):/);
    expect(serverProblems(real)).toEqual([]);
    expect(readGuide(fresh(), ['made-up-box']).problems).toEqual([]);
  });
  it('is typed-only and its name matches the server\'s', () => {
    expect(GUIDE_PLUGIN).toBe(GUIDE_NAME);
    expect(real.files['skills/ask/SKILL.md']).toMatch(/^disable-model-invocation: true$/m);
    expect(JSON.parse(real.files['.claude-plugin/plugin.json'])).toMatchObject({ name: 'cw-guide' });
  });
});

describe('the server\'s check of the guide', () => {
  it('refuses a plugin named otherwise, a skill that Claude may start itself, and skill text that names a setting', () => {
    expect(problemsAfter((d) => fs.writeFileSync(path.join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'cw' })))).toEqual([`plugin.json's name is not "${GUIDE_NAME}"`]);
    expect(problemsAfter((d) => { const f = path.join(d, 'skills', 'ask', 'SKILL.md'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('disable-model-invocation: true', 'disable-model-invocation: false')); })).toEqual([expect.stringMatching(/must be true/)]);
    expect(problemsAfter((d) => { const f = path.join(d, 'skills', 'ask', 'SKILL.md'); fs.appendFileSync(f, '\nEdit .claude/settings.json first.\n'); })).toEqual([expect.stringMatching(/settings, key or private file/)]);
  });
  it('lets the reference files say what Help says (a hook, a settings file, an address): they are data, not skill text', () => {
    expect(problemsAfter((d) => fs.appendFileSync(refFile(d, 'index.md'), '\nThe settings.json file, hooks, and https://example.org/ are explained in Help.\n'))).toEqual([]);
  });
  it('refuses a reference folder that is missing, empty, or not plain: a link, a nested folder, a stray name, a file too big, text with control characters', () => {
    expect(problemsAfter((d) => fs.rmSync(path.join(d, ...REF), { recursive: true }))).toEqual([expect.stringMatching(/no reference folder/)]);
    expect(problemsAfter((d) => { const r = path.join(d, ...REF); for (const f of fs.readdirSync(r)) fs.rmSync(path.join(r, f)); })).toEqual([expect.stringMatching(/reference folder is empty/)]);
    expect(problemsAfter((d) => { fs.rmSync(refFile(d, 'index.md')); fs.symlinkSync(refFile(d, 'glossary.md'), refFile(d, 'index.md')); })).toEqual([expect.stringMatching(/not plain Markdown files/)]);
    expect(problemsAfter((d) => fs.mkdirSync(refFile(d, 'sub')))).toEqual([expect.stringMatching(/not plain Markdown files/)]);
    expect(problemsAfter((d) => fs.writeFileSync(refFile(d, 'Odd Name.md'), 'x'))).toEqual([expect.stringMatching(/not plain Markdown files/)]);
    expect(problemsAfter((d) => fs.writeFileSync(refFile(d, 'big.md'), 'x'.repeat(256 * 1024 + 1)))).toEqual([expect.stringMatching(/not plain Markdown files/)]);
    expect(problemsAfter((d) => fs.appendFileSync(refFile(d, 'index.md'), 'A‮B\u0007'))).toEqual([expect.stringMatching(/control or direction-changing/)]);
  });
  it('refuses a .claude-plugin folder that is a link (to a good copy elsewhere), in the check and the cached check', () => {
    const elsewhere = fresh();
    const d = fresh();
    fs.rmSync(path.join(d, '.claude-plugin'), { recursive: true });
    fs.symlinkSync(path.join(elsewhere, '.claude-plugin'), path.join(d, '.claude-plugin'));
    expect(readGuide(d, []).problems).toEqual(['.claude-plugin is not a plain folder']);
    expect(guideProblemsCached(d)).toEqual(['.claude-plugin is not a plain folder']);
  });
  it('refuses a reference file that names an off-limits place, and never repeats the name or the file\'s name', () => {
    const p = problemsAfter((d) => fs.appendFileSync(refFile(d, 'index.md'), '\nthe Made-Up-Box machine\n'), ['made-up-box']);
    expect(p).toEqual([expect.stringMatching(/names a place that is off limits/)]);
    expect(p.join('\n')).not.toMatch(/made-up-box|index\.md/i);
  });
  it('refuses a second thing beside SKILL.md and reference, and too many or too big reference files together', () => {
    expect(problemsAfter((d) => fs.writeFileSync(path.join(d, 'skills', 'ask', 'run.sh'), '#!/bin/sh\n'))).toEqual(['skills/ask: only SKILL.md belongs in a skill']);
    expect(problemsAfter((d) => { for (let i = 0; i < 120; i++) fs.writeFileSync(refFile(d, `extra-${i}.md`), 'x'); })).toEqual([expect.stringMatching(/more than 200 reference files/)]);
    expect(problemsAfter((d) => { for (let i = 0; i < 17; i++) fs.writeFileSync(refFile(d, `huge-${i}.md`), 'x'.repeat(250 * 1024)); })).toEqual([expect.stringMatching(/over 4194304 bytes together|more than 200/)]);
  });
  it('counts the reference limits for the whole plugin, not for each skill, and reads a reference file for a secret', () => {
    // two skills, each with 114 files (under the 200 limit alone): 228 in the plugin
    expect(problemsAfter((d) => {
      for (let i = 0; i < 20; i++) fs.writeFileSync(refFile(d, `pad-${i}.md`), 'x');
      fs.cpSync(path.join(d, 'skills', 'ask'), path.join(d, 'skills', 'ask2'), { recursive: true });
      const f2 = path.join(d, 'skills', 'ask2', 'SKILL.md');
      fs.writeFileSync(f2, fs.readFileSync(f2, 'utf8').replace('name: ask', 'name: ask2'));
    })).toEqual([expect.stringMatching(/more than 200 reference files in the plugin/)]);
    expect(problemsAfter((d) => fs.appendFileSync(refFile(d, 'index.md'), `\nsk-ant-api03-${'a1B2'.repeat(12)}\n`))).toEqual([expect.stringMatching(/key in a well-known key format/)]);
    // Help talks about passwords and keys all through; prose about them is not a key
    expect(problemsAfter((d) => fs.appendFileSync(refFile(d, 'index.md'), '\nA password such as NAME=value, a Bearer token, or a key like sk-test is never shown.\n'))).toEqual([]);
  });
  it('the skills pack\'s own check still refuses a reference folder (only the guide may hold one)', () => {
    expect(readPack(fresh(), [], { name: GUIDE_NAME }).problems).toEqual(['skills/ask: only SKILL.md belongs in a skill']);
  });
});

describe('the launch part and the home edition', () => {
  const input = (kind: 'project' | 'folder'): Parameters<typeof guideLaunch>[0] =>
    ({ sessionId: '2aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', cwd: '/srv/p', project: '/srv/p', kind, account: '1', resume: false, restart: false, coordinator: false, options: undefined, carried: undefined });

  it('adds the folder for a project session, nothing for a folder session or a missing folder, and throws (to be skipped) for a broken one', () => {
    const dir = fresh();
    const piece = guideLaunch(input('project'), dir);
    expect(piece).toEqual({ pluginDirs: [dir] });
    expect(launchPieceProblems(piece!)).toEqual([]);
    expect(guideLaunch(input('folder'), dir)).toBeNull();
    expect(guideLaunch(input('project'), path.join(tmp, 'nope'))).toBeNull();
    fs.writeFileSync(path.join(dir, 'stray'), 'x');
    expect(() => guideLaunch(input('project'), dir)).toThrow(/CodeWorks Guide was not loaded/);
  });
  it('without a guide folder (the home repo) the part adds nothing and the guide is not usable; with one (the clean source) it is the same files and passes', () => {
    forgetGuideUsableForTests();
    if (!HERE) {
      expect(guideInstalled(GUIDE_DIR)).toBe(false);
      expect(guideLaunch(input('project'))).toBeNull();
      expect(guideUsable()).toBe(false);
    } else {
      expect(guideInstalled(GUIDE_DIR)).toBe(true);
      expect(guideProblemsCached()).toEqual([]);
      expect(guideLaunch(input('project'))).toEqual({ pluginDirs: [GUIDE_DIR] });
      expect(guideUsable()).toBe(true);
    }
  });
  it('the cached check reads the folder once while nothing in it changes, and again after a change', () => {
    forgetGuideUsableForTests();
    const dir = fresh();
    const spy = vi.spyOn(fs, 'readFileSync');
    try {
      expect(guideProblemsCached(dir)).toEqual([]);
      const reads = spy.mock.calls.length;
      expect(reads).toBeGreaterThan(50);
      expect(guideProblemsCached(dir)).toEqual([]);
      expect(spy.mock.calls.length).toBe(reads); // no file read again
      fs.appendFileSync(refFile(dir, 'index.md'), 'A\u202eB');
      expect(guideProblemsCached(dir)).toEqual([expect.stringMatching(/control or direction-changing/)]);
      expect(spy.mock.calls.length).toBeGreaterThan(reads);
    } finally { spy.mockRestore(); forgetGuideUsableForTests(); }
  });
});

describe('the feature, loaded', () => {
  let t: TestCtx;
  let restoreEdition: () => void;
  beforeAll(async () => {
    restoreEdition = setEditionForTests('home');
    t = makeCtx();
    const r = await loadFeatures(t.ctx);
    expect(r.problems.filter((p) => /guide-skill/.test(p))).toEqual([]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { await stopFeatures(); restoreEdition(); await t.cleanup(); });

  it('is declared as the contract asks: Add-ons, both editions, off at home and on in the clean edition, no project data', () => {
    expect(feature).toMatchObject({ id: 'guide-skill', group: 'add', edition: 'both', defaultOn: { home: false, clean: true }, idea: 58 });
    expect(feature.stores?.every((s) => s.perProject === false)).toBe(true);
    expect(allFeatures().some((f) => f.id === 'guide-skill')).toBe(true);
  });
  it('with no folder (here) nothing reaches a launch or the slash list, and no start-up work fails', async () => {
    const r = await buildLaunch(t.ctx, { sessionId: '2aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', cwd: '/srv/p', project: '/srv/p', kind: 'project', account: '1', resume: false, restart: false, coordinator: false, parts: {} } as LaunchPartsInput);
    expect(r.pluginDirs).not.toContain(GUIDE_DIR);
    expect(r.skipped.filter((s) => s.id === 'guide-skill')).toEqual([]);
    expect(extraPlugins().map((p) => p.name)).not.toContain(GUIDE_NAME);
  });
});

describe('the script', () => {
  const quiet = async <T>(f: () => T): Promise<T> => {
    const e = console.error, l = console.log;
    console.error = () => {}; console.log = () => {};
    try { return f(); } finally { console.error = e; console.log = l; }
  };
  it('--check passes on this repo; --out writes into a new folder and refuses a folder that is not empty; bad arguments exit 2', async () => {
    expect(await quiet(() => guideMain(['--check']))).toBe(0);
    const out = path.join(tmp, 'script-out');
    expect(await quiet(() => guideMain(['--out', out, '--no-help-check']))).toBe(0);
    expect(fs.existsSync(path.join(out, 'skills', 'ask', 'SKILL.md'))).toBe(true);
    expect(readGuide(out, []).problems).toEqual([]);
    expect(await quiet(() => guideMain(['--out', out, '--no-help-check']))).toBe(2);
    expect(await quiet(() => guideMain([]))).toBe(2);
    expect(await quiet(() => guideMain(['--out', out, '--check']))).toBe(2);
    expect(await quiet(() => guideMain(['--bogus']))).toBe(2);
    expect(await quiet(() => guideMain(['--out', '--check']))).toBe(2); // a flag's value is never another flag
    expect(await quiet(() => guideMain(['--check', '--root', '--out', out]))).toBe(2);
    // made readable by whoever unpacks it, whatever this process's umask is
    expect(fs.statSync(path.join(out, 'skills', 'ask', 'SKILL.md')).mode & 0o777).toBe(0o644);
    expect(fs.statSync(path.join(out, 'skills', 'ask', 'reference')).mode & 0o777).toBe(0o755);
    expect(fs.statSync(out).mode & 0o777).toBe(0o755);
  });
  it('refuses to write while Help is failing its check (a made-up root with a topic that covers nothing)', async () => {
    const root = path.join(tmp, 'badroot');
    fs.mkdirSync(path.join(root, 'web', 'src', 'help', 'topics'), { recursive: true });
    fs.writeFileSync(path.join(root, 'web', 'src', 'help', 'topics', 'x.md'), '---\nid: x\ntitle: X\nkind: window\n---\n# X\n');
    expect(await quiet(() => guideMain(['--out', path.join(tmp, 'never'), '--root', root]))).toBe(1);
    expect(fs.existsSync(path.join(tmp, 'never'))).toBe(false);
  });
});

describe('a copy of the guide in the tree', () => {
  // the home repo tracks none; the clean source made from it holds exactly the files Help makes
  it.runIf(HERE)('is what Help makes now', () => {
    expect(driftProblems(readFolderForTest(GUIDE_DIR), real)).toEqual([]);
  });
  it('--check finds a copy in the tree that is not what Help makes now (a changed, a missing and an extra file), and passes one that is', () => {
    const root = path.join(tmp, 'driftroot');
    fs.cpSync(path.join(ROOT, 'web'), path.join(root, 'web'), { recursive: true, filter: (src) => !/node_modules|dist/.test(src) });
    const here = path.join(root, 'mods', 'codeworks-guide');
    writeGuide(real, here);
    expect(driftProblems(readFolderForTest(here), real)).toEqual([]);
    fs.appendFileSync(path.join(here, ...REF, 'index.md'), '\nedited\n');
    fs.writeFileSync(path.join(here, ...REF, 'extra.md'), 'x');
    fs.rmSync(path.join(here, ...REF, 'glossary.md'));
    expect(driftProblems(readFolderForTest(here), real)).toEqual([expect.stringMatching(/3 file\(s\) differ/)]);
    expect(driftProblems(null, real)).toEqual(['mods/codeworks-guide holds something that is not a plain file']);
  });
});

function readFolderForTest(dir: string): Record<string, string> {
  const have: Record<string, string> = {};
  const walk = (d: string, rel = '') => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else have[r] = fs.readFileSync(path.join(d, e.name), 'utf8'); } };
  walk(dir);
  return have;
}
