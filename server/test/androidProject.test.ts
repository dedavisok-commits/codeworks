import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Fastify, { type FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import newProjectRoutes from '../src/routes/newProject.js';
import projectRoutes from '../src/routes/projects.js';
import { projectForCwd } from '../src/routes/mod.js';
import { projectOf } from '../src/lib/normalize.js';
import { openDb, KV } from '../src/lib/db.js';
import { SettingsStore } from '../src/services/settings.js';
import { androidRootStatus, listProjectDirs, scanRootsOf } from '../src/services/projects.js';
import { parseSections } from '../src/services/newProject.js';
import {
  ANDROID_END, ANDROID_START, androidBlock, APP_GITIGNORE, appNameProblem, buildAppClaudeMd, findBlock, interviewIdea, packageInUse, packageOfClaudeMd,
  packageProblem, readAndroidTemplate, rootClaudeMdState, setupPrompt, updateAndroidRoot, withBlock,
} from '../src/services/androidProject.js';
import type { Ctx } from '../src/ctx.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { setFeatureOnForTests } from '../src/features/loader.js';
import { setEditionForTests } from '../src/profile/index.js';
import { setRefreshRunnerForTests, setRulesIndexForTests } from '../src/services/rulesIndex.js';
import { HOME_PROFILE } from '../src/profile/home.js';
import { owner, ownerPossessive } from '../src/lib/owner.js';
import { TEMPLATE_FILE } from '../src/services/androidProject.js';
import { IN_CLEAN_SOURCE } from './edition.js';
import { profile } from '../src/profile/index.js';

// The real template (templates/android-apps.md) is written elsewhere and changes: every test uses its own text.
const TEMPLATE = '## Android apps in this folder (kept current by CodeWorks)\n\nBuild with cw-android-build.\n';
const MAIN = `# Main

## HARD RULE: Off limits

Never touch the thing. **This rule spreads to every folder.**

## Working style

- Verify first.
`;

let tmp: string;
const savedEnv: Record<string, string | undefined> = {};
/** Commits work on any box: a fixed identity and no signing, without touching the global git config. */
const GIT_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
/** A git repo with one committed file. */
function repo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, 'README.md'), 'apphub\n');
  git(dir, 'add', 'README.md'); git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwandroidproj-')));
  for (const [k, v] of Object.entries(GIT_ENV)) { savedEnv[k] = process.env[k]; process.env[k] = v; }
});
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('what the owner types', () => {
  it('app names: 1-50 characters after trimming, no control or text-direction characters', () => {
    expect(appNameProblem('  Parts Tracker  ')).toBeNull();
    expect(appNameProblem('Señal 2')).toBeNull();
    expect(appNameProblem('   ')).toMatch(/Give the app a name/);
    expect(appNameProblem(5)).toMatch(/Give the app a name/);
    expect(appNameProblem('x'.repeat(50))).toBeNull();
    expect(appNameProblem('x'.repeat(51))).toMatch(/at most 50/);
    for (const c of [0x07, 0x0a, 0x200e, 0x202e, 0x2066, 0x2028]) expect(appNameProblem(`A${String.fromCharCode(c)}B`), c.toString(16)).toMatch(/control or text-direction/);
  });

  it('package ids: reverse-domain parts, at most 100 characters, never a reserved prefix', () => {
    for (const p of ['com.sam.parts', 'net.buildbox.app_1', 'a.b']) expect(packageProblem(p), p).toBeNull();
    for (const p of ['parts', 'Com.sam.parts', 'com.sam.', 'com..x', 'com.1x', 'com.sam-parts.app', '_a.b']) expect(packageProblem(p), p).toMatch(/two or more parts/);
    expect(packageProblem(' com.sam.parts ')).toBeNull(); // surrounding spaces are trimmed
    expect(packageProblem(`com.${'a'.repeat(97)}`)).toMatch(/at most 100/);
    expect(packageProblem('')).toMatch(/Give the app a package id/);
    for (const p of ['com.example.app', 'android.foo', 'androidx.foo', 'com.android.foo', 'com.google.foo', 'java.foo']) expect(packageProblem(p), p).toMatch(/belong to Android, Google or examples/);
    expect(packageProblem('com.examples.app')).toBeNull(); // only the exact prefix is reserved
  });

  it('package ids: no part may be a Kotlin or Java keyword (the starter code says "package <id>")', () => {
    for (const p of ['com.sam.fun', 'com.x.in', 'com.x.is', 'com.tester.object', 'com.sam.new', 'com.int.app', 'net.when.val']) {
      expect(packageProblem(p), p).toMatch(/can't be a part of the package id: Kotlin or Java keeps it as a keyword/);
    }
    expect(packageProblem('com.sam.fun')).toMatch(/like com\.sam\.funapp$/);
    expect(packageProblem('com.int.app')).toMatch(/"int" .* like com\.intapp\.app$/);
    for (const p of ['com.sam.funapp', 'com.sam.fund', 'com.inside.app', 'com.sam.objects', 'com.java.app']) expect(packageProblem(p), p).toBeNull();
  });
});

describe('the managed block', () => {
  const block = androidBlock(TEMPLATE);
  it('is the template between the two markers', () => {
    expect(block).toBe(`${ANDROID_START}\n${TEMPLATE.trim()}\n${ANDROID_END}`);
    expect(androidBlock('a\r\nb\r\n\n')).toBe(`${ANDROID_START}\na\nb\n${ANDROID_END}`);
  });

  it('is appended after a blank line when absent, replaced in place when present, and the same again is no change', () => {
    const md = '# apphub\n\nSam wrote this.\n';
    const once = withBlock(md, block)!;
    expect(once).toBe(`# apphub\n\nSam wrote this.\n\n${block}\n`);
    expect(withBlock(once, block)).toBe(once);
    const around = `# apphub\n\nBefore.\n\n${ANDROID_START.replace('edit outside it', 'reworded')}\nold text\n${ANDROID_END}\n\nAfter.\n`;
    const replaced = withBlock(around, block)!;
    expect(replaced).toBe(`# apphub\n\nBefore.\n\n${block}\n\nAfter.\n`);
    expect(withBlock(replaced, block)).toBe(replaced);
    expect(withBlock('', block)).toBe(`${block}\n`);
  });

  it('broken markers (an end before its start, a start alone, two blocks) are left alone', () => {
    expect(findBlock('no markers')).toEqual({ state: 'none' });
    for (const bad of [`${ANDROID_END}\n${ANDROID_START}`, `${ANDROID_START}\nx`, `x\n${ANDROID_END}`, `${block}\n${block}`]) {
      expect(findBlock(bad).state).toBe('broken');
      expect(withBlock(bad, block)).toBeNull();
    }
  });

  it("the folder's CLAUDE.md: missing, none, current, outdated, or unusable (a link, broken markers)", () => {
    const d = path.join(tmp, 'states'); fs.mkdirSync(d);
    const p = path.join(d, 'CLAUDE.md');
    expect(rootClaudeMdState(d, block)).toBe('missing');
    fs.writeFileSync(p, '# d\n');
    expect(rootClaudeMdState(d, block)).toBe('none');
    fs.writeFileSync(p, withBlock('# d\n', block)!);
    expect(rootClaudeMdState(d, block)).toBe('current');
    fs.writeFileSync(p, withBlock('# d\n', androidBlock('older text'))!);
    expect(rootClaudeMdState(d, block)).toBe('outdated');
    fs.writeFileSync(p, `# d\n${ANDROID_START}\n`);
    expect(rootClaudeMdState(d, block)).toBe('unusable');
    fs.rmSync(p); fs.writeFileSync(path.join(tmp, 'states-target.md'), `${block}\n`); fs.symlinkSync(path.join(tmp, 'states-target.md'), p);
    expect(rootClaudeMdState(d, block)).toBe('unusable');
  });

  it('the template file: read as is; missing, empty or holding the markers is unusable', () => {
    const f = path.join(tmp, 'tpl.md');
    expect(readAndroidTemplate(f)).toEqual({ why: expect.stringMatching(/missing/) });
    fs.writeFileSync(f, '  \n');
    expect(readAndroidTemplate(f)).toEqual({ why: expect.stringMatching(/empty/) });
    fs.writeFileSync(f, `x\n${ANDROID_END}\n`);
    expect(readAndroidTemplate(f)).toEqual({ why: expect.stringMatching(/markers/) });
    fs.writeFileSync(f, TEMPLATE);
    expect(readAndroidTemplate(f)).toEqual({ text: TEMPLATE });
  });
});

describe("the app's own files", () => {
  const sections = parseSections(MAIN);
  const app = { appName: 'Parts Tracker', package: 'com.sam.parts', dir: '/srv/www/apphub/parts', androidRoot: '/srv/www/apphub' };

  it('CLAUDE.md: title, This app, ticked sections (in the main file order, none copied on its own), then notes', () => {
    const md = buildAppClaudeMd('parts', [sections[1]], 'Bins.', app);
    const thisApp = '## This app\n\n- App name: Parts Tracker\n- Package id: com.sam.parts (permanent once the app is on Google Play)\n- Folder: /srv/www/apphub/parts\n'
      + "- Android instructions for every app here are in /srv/www/apphub/CLAUDE.md. Claude Code reads that automatically, because it's this folder's parent. Follow them; they include the Play minimum, building with cw-android-build, testing and signing.";
    expect(md).toBe(`# parts\n\n${thisApp}\n\n${sections[1].text.trimEnd()}\n\n## Project notes\n\nBins.\n`);
    expect(md).not.toContain('## HARD RULE');
    // A ticked section that comes first in the main file still comes after "## This app".
    const flipped = buildAppClaudeMd('parts', [sections[1], sections[0]], '', app);
    expect(flipped.indexOf('## This app')).toBeLessThan(flipped.indexOf('## HARD RULE'));
    expect(flipped.indexOf('## This app')).toBeLessThan(flipped.indexOf('## Working style'));
    expect(packageOfClaudeMd(md)).toBe('com.sam.parts');
  });

  it('.gitignore: Gradle output, signing files, builds and CodeWorks working files', () => {
    const lines = APP_GITIGNORE.split('\n').filter((l) => l && !l.startsWith('#'));
    expect(lines).toEqual(['.gradle/', 'build/', '*/build/', 'local.properties', '.idea/', '*.iml', '.kotlin/', 'captures/', '.externalNativeBuild/', '.cxx/',
      '*.jks', '*.keystore', 'keystore.properties', '*.apk', '*.aab', '.codeworks/uploads/', '.codeworks/task-*.md', '.codeworks/board-history/',
      '.codeworks/ideas-history/', '.codeworks/plan/history/', '.codeworks/plan/backups/']);
  });

  it('the session: the interview idea and the no-interview prompt', () => {
    const idea = interviewIdea(app);
    expect(idea).toBe(`New Android app "${app.appName}" (package ${app.package}, folder ${app.dir}). Interview ${owner()} about what the app should do and who it is for, its screens, what it needs from the phone (permissions, background work, notifications), the oldest Android version it must run on, and how it reaches the phone (Play internal testing). Then write the spec. After the plan is written and ${owner()} says go, set up the starter app exactly as the Android instructions in ${app.androidRoot}/CLAUDE.md describe and build it with cw-android-build.`);
    expect(idea.length).toBeLessThan(4000);
    expect(setupPrompt('/srv/www/apphub')).toBe('Set up the starter app exactly as the Android instructions in /srv/www/apphub/CLAUDE.md describe, build it with cw-android-build, and tell me where to see it in CodeWorks.');
  });

  it('a package id with builds in the drop folder, or named by another app here, is taken', () => {
    const root = path.join(tmp, 'pkgroot'); fs.mkdirSync(path.join(root, 'other'), { recursive: true });
    const drop = path.join(tmp, 'drop'); fs.mkdirSync(path.join(drop, 'com.sam.built'), { recursive: true });
    fs.writeFileSync(path.join(root, 'other', 'CLAUDE.md'), buildAppClaudeMd('other', [], '', { ...app, package: 'com.sam.other' }));
    expect(packageInUse('com.sam.built', root, drop)).toMatch(/already has builds in .*com\.sam\.built/);
    expect(packageInUse('com.sam.other', root, drop)).toMatch(/other already uses the package id com\.sam\.other/);
    expect(packageInUse('com.sam.free', root, drop)).toBeNull();
    expect(packageInUse('com.sam.free', path.join(tmp, 'no-such-root'), drop)).toBeNull();
  });

  it('a link in the Android apps folder is never followed to read another project', () => {
    const root = path.join(tmp, 'pkglinkroot'); fs.mkdirSync(root);
    const elsewhere = path.join(tmp, 'pkgelsewhere'); fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'CLAUDE.md'), buildAppClaudeMd('elsewhere', [], '', { ...app, package: 'com.sam.linked' }));
    fs.symlinkSync(elsewhere, path.join(root, 'convenience'));
    const read = vi.spyOn(fs, 'readFileSync');
    try {
      expect(packageInUse('com.sam.linked', root, path.join(tmp, 'drop'))).toBeNull();
      expect(read.mock.calls.some(([f]) => String(f).startsWith(elsewhere) || String(f).startsWith(path.join(root, 'convenience')))).toBe(false);
    } finally { read.mockRestore(); }
    // The same app as a real folder there is found.
    fs.mkdirSync(path.join(root, 'real')); fs.copyFileSync(path.join(elsewhere, 'CLAUDE.md'), path.join(root, 'real', 'CLAUDE.md'));
    expect(packageInUse('com.sam.linked', root, path.join(tmp, 'drop'))).toMatch(/real already uses the package id/);
  });
});

describe('the Android apps folder', () => {
  const block = androidBlock(TEMPLATE);
  const required = parseSections(MAIN).filter((s) => s.required);

  it('gets /<name>/ in .gitignore and the block in CLAUDE.md, and commits only those two (another staged file stays staged)', async () => {
    const root = repo(path.join(tmp, 'apphub'));
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/');
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# apphub\n\nSam wrote this.\n');
    git(root, 'add', '.gitignore', 'CLAUDE.md'); git(root, 'commit', '-q', '-m', 'files');
    fs.writeFileSync(path.join(root, 'staged.txt'), 'the owner staged this\n');
    fs.writeFileSync(path.join(root, 'README.md'), 'changed, not staged\n');
    git(root, 'add', 'staged.txt');
    const r = await updateAndroidRoot(root, 'parts', block, required);
    expect(r).toEqual({ commit: expect.stringMatching(/^[0-9a-f]{4,}$/) });
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('node_modules/\n/parts/\n');
    expect(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8')).toBe(`# apphub\n\nSam wrote this.\n\n${block}\n`);
    expect(git(root, 'log', '-1', '--format=%s')).toBe('New Android app parts: its folder is its own repo; Android instructions\n');
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort()).toEqual(['.gitignore', 'CLAUDE.md']);
    expect(git(root, 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual([' M README.md', 'A  staged.txt']);
    // The same again changes nothing and makes no commit; a second app adds its own line.
    const head = git(root, 'rev-parse', 'HEAD');
    expect(await updateAndroidRoot(root, 'parts', block, required)).toEqual({ commit: null });
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    const second = await updateAndroidRoot(root, 'tools', block, required);
    expect(second.commit).not.toBeNull();
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('.gitignore');
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('node_modules/\n/parts/\n/tools/\n');
    // A newer template replaces the block in place.
    const newer = androidBlock(`${TEMPLATE}\nMore.\n`);
    fs.appendFileSync(path.join(root, 'CLAUDE.md'), '\nSam added this after.\n');
    git(root, 'commit', '-q', '-m', 'the owner', '--', 'CLAUDE.md');
    await updateAndroidRoot(root, 'third', newer, required);
    expect(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8')).toBe(`# apphub\n\nSam wrote this.\n\n${newer}\n\nSam added this after.\n`);
    expect(git(root, 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual([' M README.md', 'A  staged.txt']);
  });

  it('a missing CLAUDE.md and .gitignore are made (title, then the block; no section copied on its own); not a repo: no commit', async () => {
    const root = path.join(tmp, 'plainroot'); fs.mkdirSync(root);
    expect(await updateAndroidRoot(root, 'parts', block, required)).toEqual({ commit: null });
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('/parts/\n');
    expect(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8')).toBe(`# plainroot\n\n${block}\n`);
  });

  it('a CLAUDE.md or .gitignore that is a link is left alone with a warning, and only what changed is committed', async () => {
    const root = repo(path.join(tmp, 'linkroot'));
    fs.writeFileSync(path.join(tmp, 'link-target.md'), '# elsewhere\n');
    fs.symlinkSync(path.join(tmp, 'link-target.md'), path.join(root, 'CLAUDE.md'));
    const r = await updateAndroidRoot(root, 'parts', block, required);
    expect(r.warning).toMatch(/link/);
    expect(r.warning).toMatch(/Android instructions were not written/);
    expect(fs.readFileSync(path.join(tmp, 'link-target.md'), 'utf8')).toBe('# elsewhere\n');
    expect(fs.lstatSync(path.join(root, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('.gitignore');
    const root2 = path.join(tmp, 'linkroot2'); fs.mkdirSync(root2);
    fs.writeFileSync(path.join(tmp, 'gi-target'), 'x\n');
    fs.symlinkSync(path.join(tmp, 'gi-target'), path.join(root2, '.gitignore'));
    const r2 = await updateAndroidRoot(root2, 'parts', block, required);
    expect(r2.warning).toMatch(/\.gitignore is a link .* add \/parts\/ to it by hand/);
    expect(fs.readFileSync(path.join(tmp, 'gi-target'), 'utf8')).toBe('x\n');
    expect(fs.readFileSync(path.join(root2, 'CLAUDE.md'), 'utf8')).toContain(block);
  });

  it('a failed commit is a warning, not a failure', async () => {
    const root = repo(path.join(tmp, 'failroot'));
    const prev = { ...process.env };
    Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'true', GIT_CONFIG_KEY_1: 'gpg.program', GIT_CONFIG_VALUE_1: 'false' });
    try {
      const r = await updateAndroidRoot(root, 'parts', block, required);
      expect(r.commit).toBeNull();
      expect(r.warning).toMatch(/^The Android apps folder's git commit failed, so \.gitignore and CLAUDE\.md there are changed but not committed/);
    } finally { for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_VALUE_1']) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } }
    expect(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8')).toContain(block);
  });

  it("a .gitignore or CLAUDE.md with the owner's own uncommitted edits gets the change but is never committed by CodeWorks", async () => {
    const root = repo(path.join(tmp, 'dirtyroot'));
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# dirtyroot\n\nCommitted.\n');
    git(root, 'add', '.gitignore', 'CLAUDE.md'); git(root, 'commit', '-q', '-m', 'files');
    const head = git(root, 'rev-parse', 'HEAD');
    // His unfinished note in CLAUDE.md (not staged); .gitignore is clean, so it alone is committed.
    fs.appendFileSync(path.join(root, 'CLAUDE.md'), '\nHalf-written note.\n');
    const r = await updateAndroidRoot(root, 'parts', block, required);
    expect(r.commit).toMatch(/^[0-9a-f]{4,}$/);
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('.gitignore');
    expect(git(root, 'show', 'HEAD:CLAUDE.md')).toBe('# dirtyroot\n\nCommitted.\n');
    expect(r.warning).toBe(`${path.join(root, 'CLAUDE.md')} already had changes of yours that weren't committed, so the Android instructions went in but CodeWorks didn't commit it (that would have committed your changes too); commit it with yours.`);
    expect(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8')).toBe(`# dirtyroot\n\nCommitted.\n\nHalf-written note.\n\n${block}\n`);
    expect(git(root, 'status', '--porcelain').trim()).toBe('M CLAUDE.md');
    expect(git(root, 'rev-parse', 'HEAD^')).toBe(head);
    // Part of an edit staged in .gitignore: it stays exactly as he staged it, and nothing is committed.
    const head2 = git(root, 'rev-parse', 'HEAD');
    fs.appendFileSync(path.join(root, '.gitignore'), 'dist/\n'); git(root, 'add', '.gitignore');
    fs.appendFileSync(path.join(root, '.gitignore'), 'tmp/\n');
    const r2 = await updateAndroidRoot(root, 'tools', block, required);
    expect(r2.commit).toBeNull();
    expect(r2.warning).toMatch(/\.gitignore already had changes of yours .* so the \/tools\/ line went in but CodeWorks didn't commit it/);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head2);
    expect(git(root, 'show', ':.gitignore')).toBe('node_modules/\n/parts/\ndist/\n');
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('node_modules/\n/parts/\ndist/\ntmp/\n/tools/\n');
    // A CLAUDE.md that was never committed is his too.
    const root2 = repo(path.join(tmp, 'untrackedroot'));
    fs.writeFileSync(path.join(root2, 'CLAUDE.md'), '# mine, never committed\n');
    const r3 = await updateAndroidRoot(root2, 'parts', block, required);
    expect(git(root2, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('.gitignore');
    expect(r3.warning).toMatch(/CLAUDE\.md already had changes of yours/);
    expect(git(root2, 'status', '--porcelain').trim()).toBe('?? CLAUDE.md');
  });
});

describe('scan roots', () => {
  it('the Android apps folder counts only when it is a real folder strictly inside a project root', () => {
    const www = path.join(tmp, 'www'); fs.mkdirSync(path.join(www, 'apphub', 'parts'), { recursive: true });
    fs.mkdirSync(path.join(www, 'webapp'));
    const outside = path.join(tmp, 'outside'); fs.mkdirSync(outside);
    const s = (androidRoot: string, projectRoots = [www]) => ({ projectRoots, androidRoot });
    expect(androidRootStatus(s(path.join(www, 'apphub')))).toEqual({ root: path.join(www, 'apphub') });
    expect(androidRootStatus(s(path.join(www, 'nothere'))).why).toMatch(/doesn't exist yet/);
    expect(androidRootStatus(s('apphub')).why).toMatch(/not an absolute path/);
    expect(androidRootStatus(s('')).why).toMatch(/No Android apps folder/);
    expect(androidRootStatus(s(outside)).why).toMatch(/not inside one of the project folders/);
    expect(androidRootStatus(s(www)).why).toMatch(/not inside one of the project folders/); // a root itself is not "inside"
    fs.writeFileSync(path.join(www, 'afile'), 'x');
    expect(androidRootStatus(s(path.join(www, 'afile'))).why).toMatch(/not a folder/);
    fs.symlinkSync(path.join(www, 'apphub'), path.join(www, 'devlink'));
    expect(androidRootStatus(s(path.join(www, 'devlink'))).why).toMatch(/is a link/);
    fs.mkdirSync(path.join(outside, 'sub')); fs.symlinkSync(outside, path.join(www, 'outlink'));
    expect(androidRootStatus(s(path.join(www, 'outlink', 'sub'))).why).toMatch(/not inside one of the project folders/); // through a link to outside

    // Only real app folders are projects of their own: the apps folder's docs/ (a board, an interview) stays part of the apps folder.
    const dw = path.join(www, 'apphub');
    fs.writeFileSync(path.join(dw, 'parts', 'CLAUDE.md'), '# parts\n\n## This app\n\n- App name: Parts\n- Package id: com.sam.parts (permanent once the app is on Google Play)\n');
    fs.mkdirSync(path.join(dw, 'tools', '.git'), { recursive: true }); // listed in .gitignore and its own repo
    fs.mkdirSync(path.join(dw, 'scratch')); // listed in .gitignore but no repo: not an app
    fs.mkdirSync(path.join(dw, 'docs', 'design'), { recursive: true });
    fs.writeFileSync(path.join(dw, 'docs', 'CLAUDE.md'), '# docs\n\nNotes about ## This app and - Package id: com.x.y in prose.\n');
    fs.mkdirSync(path.join(dw, 'notes')); fs.writeFileSync(path.join(dw, 'notes', 'CLAUDE.md'), '## This app\n'); // no Package id line
    fs.mkdirSync(path.join(dw, 'fifo')); execFileSync('mkfifo', [path.join(dw, 'fifo', 'CLAUDE.md')]); // never hangs the scan
    fs.symlinkSync(path.join(dw, 'parts'), path.join(dw, 'partslink'));
    fs.writeFileSync(path.join(dw, '.gitignore'), '/tools/\n/scratch/\n/partslink/\nbuild/\n');
    const sr = scanRootsOf(s(dw));
    expect([...sr]).toEqual([www]);
    expect(sr.apps?.map((a) => [a.name, a.path, a.root])).toEqual([['parts', path.join(dw, 'parts'), dw], ['tools', path.join(dw, 'tools'), dw]]);
    expect(scanRootsOf(s(outside)).apps).toBeUndefined();
    const same = scanRootsOf(s(dw, [www, dw])); // the apps folder is a root itself: all its children are projects already
    expect([...same]).toEqual([www, dw]);
    expect(same.apps).toBeUndefined();
    const listed = listProjectDirs(sr).map((p) => p.path);
    expect(listed).toEqual(expect.arrayContaining([dw, path.join(dw, 'parts'), path.join(dw, 'tools'), path.join(www, 'webapp')]));
    for (const not of ['docs', 'scratch', 'notes', 'fifo', 'partslink']) expect(listed).not.toContain(path.join(dw, not));
    expect(listed.filter((p) => p === path.join(dw, 'parts'))).toHaveLength(1);
  });

  it('an app in the Android apps folder is its own project; its other folders stay part of the folder\'s project', () => {
    const www = path.join(tmp, 'www');
    const dw = path.join(www, 'apphub');
    const roots = scanRootsOf({ projectRoots: [www], androidRoot: dw });
    expect(projectOf(path.join(dw, 'parts', 'app', 'src'), roots)).toBe('parts');
    expect(projectOf(path.join(dw, 'parts'), roots)).toBe('parts');
    expect(projectOf(path.join(dw, 'tools', 'x'), roots)).toBe('tools');
    expect(projectOf(path.join(dw, 'docs', 'design'), roots)).toBe('apphub');
    expect(projectOf(path.join(dw, 'scratch'), roots)).toBe('apphub');
    expect(projectOf(dw, roots)).toBe('apphub');
    expect(projectOf(path.join(www, 'webapp', 'web'), roots)).toBe('webapp');
    expect(projectOf(www, roots)).toBe(www); // a root itself isn't a project: named by its path
    fs.mkdirSync(path.join(dw, 'parts', 'app'), { recursive: true });
    expect(projectForCwd(path.join(dw, 'parts', 'app'), roots)).toBe(path.join(dw, 'parts'));
    expect(projectForCwd(path.join(dw, 'docs', 'design'), roots)).toBe(dw);
    expect(projectForCwd(dw, roots)).toBe(dw);
    // Before any app exists (or without the apps list) everything in the apps folder belongs to it.
    expect(projectOf(path.join(dw, 'parts', 'app'), [www])).toBe('apphub');
  });
});

describe('Settings: androidRoot', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    const ctx = { settings: new SettingsStore(new KV(openDb(':memory:'))), bus: { broadcast: () => undefined }, sessions: {} } as unknown as Ctx;
    app = Fastify(); await projectRoutes(app, ctx); await app.ready();
  });
  afterAll(() => app.close());
  const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/api/settings', payload: payload as object });

  it.skipIf(IN_CLEAN_SOURCE)('defaults to the profile Android folder; must be an absolute path', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().androidRoot).toBe(profile().androidRoot);
    for (const bad of ['apphub', '', '/srv/www/../etc', 5]) {
      const r = await put({ androidRoot: bad });
      expect(r.statusCode, String(bad)).toBe(400);
    }
    expect((await put({ androidRoot: 'x' })).json().error).toMatch(/absolute path/);
    const ok = await put({ androidRoot: '/srv/www/apps' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().androidRoot).toBe('/srv/www/apps');
  });
});

describe('routes: New project › Android app', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let appsRepo: string;
  let drop: string;
  const prev: Record<string, string | undefined> = {};
  beforeAll(async () => {
    root = path.join(tmp, 'rroots'); fs.mkdirSync(root);
    appsRepo = repo(path.join(root, 'appsRepo'));
    drop = path.join(tmp, 'rdrop'); fs.mkdirSync(drop);
    const home = path.join(tmp, 'rhome'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), MAIN);
    const tpl = path.join(tmp, 'rtemplate.md'); fs.writeFileSync(tpl, TEMPLATE);
    const env = { CODEWORKS_TEST_CLAUDE_HOME: home, CODEWORKS_TEST_ANDROID_TEMPLATE: tpl, CODEWORKS_ANDROID_APPS: drop };
    for (const [k, v] of Object.entries(env)) { prev[k] = process.env[k]; process.env[k] = v; }
    t = makeCtx([root]);
    t.ctx.settings.update({ androidRoot: appsRepo });
    setFeatureOnForTests((id) => (id === 'android-tools' ? true : undefined)); // Android tools on, as at home
    app = await buildApp(t.ctx, [newProjectRoutes]);
  });
  afterAll(async () => {
    setFeatureOnForTests(null);
    await app.close(); await t.cleanup();
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
  const req = (method: 'GET' | 'POST', url: string, payload?: unknown, more: Record<string, string> = {}) =>
    app.inject({ method, url, payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf, ...more } });
  const body = (x: Record<string, unknown> = {}) => ({ kind: 'android', name: 'parts', appName: 'Parts Tracker', package: 'com.owner.parts', optional: ['working-style'], notes: 'Bins.', ...x });

  it('with Android tools switched off, an Android app is refused (404) and nothing is made', async () => {
    const was = setFeatureOnForTests((id) => (id === 'android-tools' ? false : undefined));
    try {
      const r = await req('POST', '/api/projects/new', body({ name: 'offapp' }));
      expect(r.statusCode).toBe(404);
      expect(r.json().error).toMatch(/Android tools, which is turned off/);
      expect(fs.existsSync(path.join(t.ctx.settings.get().androidRoot, 'offapp'))).toBe(false);
    } finally { setFeatureOnForTests(was); }
  });
  it('template: the Android apps folder, the block it gets, and the state of its CLAUDE.md', async () => {
    const a = (await req('GET', '/api/projects/template')).json().android;
    expect(a).toEqual({ root: appsRepo, template: androidBlock(TEMPLATE), rootClaudeMd: 'missing' });
  });

  it('refuses bad input before anything is made', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-parts-1', sessionId: 'sid' });
    try {
      const cases: Array<[Record<string, unknown>, number, RegExp]> = [
        [{ kind: 'ios' }, 400, /kind must be/],
        [{ appName: ' ' }, 400, /Give the app a name/],
        [{ package: 'com.example.parts' }, 400, /belong to Android, Google or examples/],
        [{ package: 'Parts' }, 400, /two or more parts/],
        [{ package: 'com.owner.fun' }, 400, /"fun" can't be a part of the package id/],
        [{ interview: 'yes' }, 400, /interview must be/],
        [{ name: 'webapp' }, 409, /already a project named webapp/],
        [{ name: 'appsRepo' }, 409, /already a project named appsRepo/],
      ];
      fs.mkdirSync(path.join(root, 'webapp'));
      for (const [x, code, msg] of cases) {
        const r = await req('POST', '/api/projects/new', body(x));
        expect([JSON.stringify(x), r.statusCode]).toEqual([JSON.stringify(x), code]);
        expect(r.json().error).toMatch(msg);
      }
      fs.mkdirSync(path.join(drop, 'com.owner.built'));
      const built = await req('POST', '/api/projects/new', body({ package: 'com.owner.built' }));
      expect(built.statusCode).toBe(409);
      expect(built.json().error).toMatch(/already has builds/);
      expect(fs.existsSync(path.join(appsRepo, 'parts'))).toBe(false);
      expect(start).not.toHaveBeenCalled();
    } finally { start.mockRestore(); }
  });

  it('makes the app, updates the folder (committing only its two files), and starts the interview', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-parts-1', sessionId: 'sid' });
    try {
      fs.writeFileSync(path.join(appsRepo, 'mine.txt'), 'staged by the owner\n'); git(appsRepo, 'add', 'mine.txt');
      const r = await req('POST', '/api/projects/new', body({ root: '/etc', session: { model: 'haiku', snapshot: false } }));
      expect(r.statusCode).toBe(200);
      const dir = path.join(appsRepo, 'parts');
      const j = r.json();
      expect(j).toMatchObject({ dir, kind: 'android', package: 'com.owner.parts', parentCommit: expect.stringMatching(/^[0-9a-f]+$/), tmux: 'cw-parts-1', sessionId: 'sid' });
      expect(j.parentWarning).toBeUndefined();
      const md = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
      expect(md).toBe(j.claudeMd);
      expect(md).not.toContain('## HARD RULE');
      expect(md.startsWith('# parts\n\n## This app')).toBe(true);
      expect(md.indexOf('## This app')).toBeLessThan(md.indexOf('## Working style'));
      expect(md).toContain(`- Android instructions for every app here are in ${path.join(appsRepo, 'CLAUDE.md')}.`);
      expect(md).toMatch(/## Project notes\n\nBins\.\n$/);
      expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toBe(APP_GITIGNORE);
      expect(git(dir, 'show', '--name-only', '--format=%s', 'HEAD').trim().split('\n').filter(Boolean)).toEqual(['New Android app Parts Tracker: CLAUDE.md and .gitignore', '.gitignore', 'CLAUDE.md']);
      expect(fs.readFileSync(path.join(appsRepo, '.gitignore'), 'utf8')).toBe('/parts/\n');
      expect(git(appsRepo, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort()).toEqual(['.gitignore', 'CLAUDE.md']);
      expect(git(appsRepo, 'status', '--porcelain').trim()).toBe('A  mine.txt'); // the app folder is ignored; the owner's staged file stays staged
      const app = { appName: 'Parts Tracker', package: 'com.owner.parts', dir, androidRoot: appsRepo };
      // The apps folder's CLAUDE.md: its title and the shared Android instructions, nothing copied on its own.
      expect(fs.readFileSync(path.join(app.androidRoot, 'CLAUDE.md'), 'utf8')).toBe(`# ${path.basename(app.androidRoot)}\n\n${androidBlock(TEMPLATE)}\n`);
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ project: dir, model: 'haiku', snapshot: false, interview: { idea: interviewIdea(app) } }));
      expect(start.mock.calls[0][0].prompt).toBeUndefined();
      expect((t.ctx.snapshot.projects as Array<{ path: string; name: string }>).some((p) => p.path === dir && p.name === 'parts')).toBe(true);
      expect((await req('GET', '/api/projects/template')).json().android.rootClaudeMd).toBe('current');
      // The same package id again is taken (named in this app's CLAUDE.md).
      const again = await req('POST', '/api/projects/new', body({ name: 'parts2' }));
      expect(again.statusCode).toBe(409);
      expect(again.json().error).toMatch(/already uses the package id com\.owner\.parts/);
    } finally { start.mockRestore(); }
  });

  it('a coordinator app: its interview starts as a coordinator session', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-x-1', sessionId: 'sid' });
    try {
      const r = await req('POST', '/api/projects/new', body({ name: 'coordapp', package: 'com.owner.coordapp', session: { coordinator: true, snapshot: false } }));
      expect(r.statusCode).toBe(200);
      expect(start.mock.calls[0][0]).toMatchObject({ project: path.join(appsRepo, 'coordapp'), coordinator: true, interview: { idea: expect.stringContaining('com.owner.coordapp') } });
    } finally { start.mockRestore(); }
  });

  it('without the interview: the given prompt, else the set-up prompt', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-x-1', sessionId: 'sid' });
    try {
      await req('POST', '/api/projects/new', body({ name: 'tools', package: 'com.owner.tools', interview: false }));
      expect(start.mock.calls[0][0]).toMatchObject({ prompt: setupPrompt(appsRepo) });
      expect(start.mock.calls[0][0].interview).toBeUndefined();
      await req('POST', '/api/projects/new', body({ name: 'tools2', package: 'com.owner.tools2', interview: false, session: { prompt: 'Just say hi' } }));
      expect(start.mock.calls[1][0]).toMatchObject({ prompt: 'Just say hi' });
      expect(fs.readFileSync(path.join(appsRepo, '.gitignore'), 'utf8')).toBe('/parts/\n/coordapp/\n/tools/\n/tools2/\n');
    } finally { start.mockRestore(); }
  });

  it('an unusable Android apps folder or template refuses with the reason', async () => {
    t.ctx.settings.update({ androidRoot: path.join(tmp, 'outside-roots') });
    try {
      const a = (await req('GET', '/api/projects/template')).json().android;
      expect(a).toMatchObject({ root: null, why: expect.stringMatching(/doesn't exist yet/), rootClaudeMd: 'unusable' });
      const r = await req('POST', '/api/projects/new', body({ name: 'nowhere', package: 'com.owner.nowhere' }));
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/^Android apps can't be made right now: /);
    } finally { t.ctx.settings.update({ androidRoot: appsRepo }); }
    const prevTpl = process.env.CODEWORKS_TEST_ANDROID_TEMPLATE;
    process.env.CODEWORKS_TEST_ANDROID_TEMPLATE = path.join(tmp, 'no-template.md');
    try {
      const a = (await req('GET', '/api/projects/template')).json().android;
      expect(a).toMatchObject({ root: null, why: expect.stringMatching(/missing from CodeWorks/), template: '' });
      expect((await req('POST', '/api/projects/new', body({ name: 'notpl', package: 'com.owner.notpl' }))).statusCode).toBe(400);
    } finally { process.env.CODEWORKS_TEST_ANDROID_TEMPLATE = prevTpl; }
  });

  it('plain projects are unchanged: kind defaults to plain and still needs a root', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-p-1', sessionId: 'sid' });
    try {
      expect((await req('POST', '/api/projects/new', { name: 'plainone' })).statusCode).toBe(400);
      const r = await req('POST', '/api/projects/new', { name: 'plainone', root, session: { prompt: 'hello' } });
      expect(r.statusCode).toBe(200);
      expect(r.json().kind).toBeUndefined();
      expect(fs.existsSync(path.join(root, 'plainone', '.gitignore'))).toBe(false);
      expect(start.mock.calls[0][0]).toMatchObject({ project: path.join(root, 'plainone'), prompt: 'hello' });
      // A plain project never takes an app's folder name (nor an app a project's): CodeWorks tells them apart by name.
      const twin = await req('POST', '/api/projects/new', { name: 'parts', root });
      expect(twin.statusCode).toBe(409);
      expect(twin.json().error).toContain(`already a project named parts (${path.join(appsRepo, 'parts')})`);
      expect(fs.existsSync(path.join(root, 'parts'))).toBe(false);
      expect(start).toHaveBeenCalledTimes(1);
    } finally { start.mockRestore(); }
  });

  it("an app the e2e run makes gets the rules pointer block but starts no index refresh; another app does", async () => {
    const f = path.join(tmp, 'rindex.md');
    fs.writeFileSync(f, '# Index\n\n<!-- idxbox:pointer:start -->\nRules live in the index.\n<!-- idxbox:pointer:end -->\n');
    setRulesIndexForTests({ pointerFile: f, marker: 'idxbox:pointer', refresh: ['/opt/idxbox/bin/idx', 'refresh'] });
    const runs: string[][] = [];
    setRefreshRunnerForTests((_file, args) => { runs.push(args); });
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-x-1', sessionId: 'sid' });
    const run = t.ctx.auth.createSession(); // made a test run's login: not one CodeWorks' own sign-in made, like an e2e run's
    t.ctx.db.prepare('UPDATE auth_sessions SET real_login = 0 WHERE id = ?').run(run.id);
    try {
      const marked = await req('POST', '/api/projects/new', body({ name: 'runapp', package: 'net.idxbox.runapp', session: { snapshot: false } }), { cookie: `cw_sid=${run.id}`, 'x-csrf-token': run.csrf });
      expect(marked.statusCode).toBe(200);
      expect(marked.json().claudeMd.startsWith('# runapp\n\n<!-- idxbox:pointer:start -->\nRules live in the index.\n<!-- idxbox:pointer:end -->\n\n## This app')).toBe(true);
      expect(runs).toEqual([]);
      expect((await req('POST', '/api/projects/new', body({ name: 'ownapp', package: 'net.idxbox.ownapp', session: { snapshot: false } }))).statusCode).toBe(200);
      expect(runs).toEqual([['/opt/idxbox/bin/idx', 'refresh']]);
    } finally { start.mockRestore(); setRulesIndexForTests(null); setRefreshRunnerForTests(null); }
  });
});

// clean-optional-features review: the clean edition's New project › Android app had no template it could use (the home one
// is the owner's own setup, and the package shipped none). The clean edition reads templates/android-apps.clean.md, which
// scripts/pack-clean.sh ships, with this server's folders filled in.
describe('the clean edition\'s Android instructions', () => {
  const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
  it.skipIf(IN_CLEAN_SOURCE)('is its own file, filled with the profile\'s folders, with nothing of the owner\'s setup in it', () => {
    const back = setEditionForTests('clean');
    const prev = process.env.CODEWORKS_TEST_ANDROID_TEMPLATE;
    delete process.env.CODEWORKS_TEST_ANDROID_TEMPLATE;
    try {
      expect(TEMPLATE_FILE()).toBe(path.join(REPO, 'templates', 'android-apps.clean.md'));
      const r = readAndroidTemplate();
      if (!('text' in r)) throw new Error(r.why);
      expect(r.text).not.toMatch(/\{\{[A-Z_]+\}\}/); // every word filled
      // The home edition's own values, read from its profile (never written out here), and its build command and emulators.
      const home = [HOME_PROFILE.ownerName ?? '', HOME_PROFILE.boxName, HOME_PROFILE.androidHome, HOME_PROFILE.androidRoot, HOME_PROFILE.ownerFullName ?? ''].filter(Boolean);
      // (the file as written: filled in, it names the owner typed at setup, which a test run may have left as the home one)
      const raw = fs.readFileSync(TEMPLATE_FILE(), 'utf8');
      for (const v of home) expect(raw.toLowerCase(), 'a home profile value').not.toContain(v.toLowerCase());
      for (const v of home.slice(1)) expect(r.text.toLowerCase(), 'a home profile value').not.toContain(v.toLowerCase());
      for (const bad of [/cw-android-build/, /cw-test\b/, /cw-e2e/, /daily phone/, /\bhis /, /\bhim\b/]) expect(r.text, String(bad)).not.toMatch(bad);
      expect(r.text).toContain(`sdk.dir=${path.join(os.homedir(), 'android', 'sdk')}`);
      expect(r.text).toContain(path.join(os.homedir(), 'android', 'apps'));
      expect(r.text).toContain('build.json');
      expect(setupPrompt('/r')).not.toMatch(/cw-android-build/);
      const idea = interviewIdea({ appName: 'A', package: 'com.x.a', dir: '/r/a', androidRoot: '/r' });
      expect(idea).not.toMatch(/cw-android-build|reaches the phone/);
      expect(idea).toContain(`how it gets onto ${ownerPossessive()} phones (for example a Play internal-testing release).`);
      expect(APP_GITIGNORE).toBeDefined();
    } finally {
      back();
      if (prev === undefined) delete process.env.CODEWORKS_TEST_ANDROID_TEMPLATE; else process.env.CODEWORKS_TEST_ANDROID_TEMPLATE = prev;
    }
  });

  it('the package ships it, and not the home one', () => {
    const pack = fs.readFileSync(path.join(REPO, 'scripts', 'pack-clean.sh'), 'utf8');
    expect(pack).toMatch(/templates\/android-apps\.clean\.md/);
    expect(pack).not.toMatch(/cp[^\n]*templates\/android-apps\.md/);
  });
});
