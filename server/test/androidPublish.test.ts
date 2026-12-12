import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The drop folder scripts (tools/android), run for real on a fixture project in a temp dir, with a fake aapt2
// (CW_AAPT2), a fake Gradle (CW_GRADLE or the project's own ./gradlew) and a temp apps root (CW_ANDROID_APPS).
// Nothing here touches ~/android.
const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tools/android');
const BUILD = path.join(TOOLS, 'cw-android-build');
const PUBLISH = path.join(TOOLS, 'cw-android-publish');
const INSTALL = path.join(TOOLS, 'install.sh');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-androidpub-'));
const BIN = path.join(TMP, 'bin');
let apps = '';
let proj = '';
let n = 0;

const GRADLE_OUT = [
  '> Task :app:compileDebugKotlin',
  "w: file:///src/app/Main.kt:3:5 'foo' is deprecated",
  "w: file:///src/app/Main.kt:3:5 'foo' is deprecated",
  '/src/A.java:3: warning: [deprecation] old() in B has been deprecated',
  '/src/res/layout/main.xml:5: Warning: Hardcoded string "Hi" [HardcodedText]',
  'e: file:///src/app/Main.kt:9:1 Unresolved reference: bar',
  'ERROR: /src/res/values/strings.xml:4: AAPT: error: resource string/x not found.',
  'Note: Some input files use unchecked or unsafe operations.',
  'FAILURE: Build failed with an exception.',
  '',
  '* What went wrong:',
  "Execution failed for task ':app:compileDebugKotlin'.",
  '> Compilation error. See log for more details',
  '',
  '* Try:',
  '> Run with --stacktrace option to get the stack trace.',
  'BUILD FAILED in 3s',
];

// A fake Gradle: prints its arguments and the env it was given, the canned output, and exits with $FAKE_EXIT.
const fakeGradle = (tag: string) => `#!/bin/sh
echo "${tag} args: $*"
echo "env: ANDROID_HOME=$ANDROID_HOME GRADLE_USER_HOME=$GRADLE_USER_HOME"
cat "${path.join(TMP, 'gradle-out.txt')}"
exit \${FAKE_EXIT:-0}
`;

// A fake aapt2: `dump badging FILE` → the package line written in FILE after the zip magic ("pkg code name").
const FAKE_AAPT2 = `#!/bin/sh
[ "$1" = dump ] && [ "$2" = badging ] || { echo "bad args" >&2; exit 1; }
read -r pkg code name < "$3" 2>/dev/null
pkg=\${pkg#PK??}
[ -n "$code" ] || { echo "ERROR: dump failed because no AndroidManifest.xml found" >&2; exit 1; }
echo "package: name='$pkg' versionCode='$code' versionName='$name' platformBuildVersionName='16' compileSdkVersion='36'"
echo "sdkVersion:'29'"
echo "targetSdkVersion:'36'"
`;

const zip = (body: string) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(body)]);
const put = (rel: string, data: string | Buffer, root = proj) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
const env = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: TMP, TMPDIR: TMP, CW_AAPT2: path.join(BIN, 'aapt2'), CW_GRADLE: path.join(BIN, 'gradle'), CW_ANDROID_APPS: apps, CW_ANDROID_HOME: '/fake/sdk', CW_GRADLE_USER_HOME: '/fake/gradle-home', ...extra });
const run = (cmd: string, args: string[], extra: Record<string, string> = {}) => {
  const r = spawnSync(cmd, args, { env: env(extra), encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
const appDir = (pkg = 'com.example.demo') => path.join(apps, pkg);
const latest = (pkg = 'com.example.demo') => JSON.parse(fs.readFileSync(path.join(appDir(pkg), 'latest.json'), 'utf8')).build as string;
const buildJson = (pkg = 'com.example.demo', b = latest(pkg)) => JSON.parse(fs.readFileSync(path.join(appDir(pkg), 'builds', b, 'build.json'), 'utf8'));

beforeAll(() => {
  fs.mkdirSync(BIN);
  fs.writeFileSync(path.join(BIN, 'aapt2'), FAKE_AAPT2, { mode: 0o755 });
  fs.writeFileSync(path.join(BIN, 'gradle'), fakeGradle('global-gradle'), { mode: 0o755 });
  fs.writeFileSync(path.join(TMP, 'gradle-out.txt'), GRADLE_OUT.join('\n') + '\n');
});
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));
beforeEach(() => {
  n += 1;
  apps = path.join(TMP, `apps-${n}`);
  proj = path.join(TMP, `proj-${n}`);
  fs.mkdirSync(proj);
  put('settings.gradle.kts', 'include(":app")\n');
  put('app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid {\n  defaultConfig {\n    applicationId = "com.example.demo"\n    versionCode = 5\n    versionName = "1.0.4"\n  }\n}\n');
});

describe('cw-android-build', () => {
  it('runs Gradle with the shared SDK and cache, then publishes the APK the tasks made, with warnings and errors', () => {
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    put('app/build/outputs/apk/release/app-release.apk', zip('com.example.demo 5 1.0.4\n')); // not asked for: left out
    put('app/build/outputs/bundle/release/app-release.aab', zip('aab'));
    put('app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk', zip('com.example.demo.test 5 x\n'));
    const r = run(BUILD, ['--project', proj, '--tasks', 'assembleDebug']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('global-gradle args: --no-daemon assembleDebug');
    expect(r.stdout).toContain('env: ANDROID_HOME=/fake/sdk GRADLE_USER_HOME=/fake/gradle-home');
    expect(r.stderr).toMatch(/build ok, published to .*com\.example\.demo\/builds\/5-\d{8}T\d{6}/);

    const b = latest();
    expect(b).toMatch(/^5-\d{8}T\d{6}$/);
    const j = buildJson();
    expect(j).toMatchObject({ package: 'com.example.demo', versionCode: 5, versionName: '1.0.4', project: fs.realpathSync(proj), ok: true, tasks: ['assembleDebug'] });
    expect(j.commit).toBeUndefined(); // not a git repo
    expect(j.builtAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(typeof j.durationMs).toBe('number');
    expect(j.artifacts).toEqual([{ file: 'app-debug.apk', kind: 'apk', variant: 'debug', bytes: zip('com.example.demo 5 1.0.4\n').length }]);
    expect(j.warnings).toEqual([
      "w: file:///src/app/Main.kt:3:5 'foo' is deprecated",
      '/src/A.java:3: warning: [deprecation] old() in B has been deprecated',
      '/src/res/layout/main.xml:5: Warning: Hardcoded string "Hi" [HardcodedText]',
    ]);
    expect(j.errors).toEqual([
      'e: file:///src/app/Main.kt:9:1 Unresolved reference: bar',
      'ERROR: /src/res/values/strings.xml:4: AAPT: error: resource string/x not found.',
      'FAILURE: Build failed with an exception.',
      "What went wrong: Execution failed for task ':app:compileDebugKotlin'. > Compilation error. See log for more details",
    ]);
    const dir = path.join(appDir(), 'builds', b);
    expect(fs.readdirSync(dir).sort()).toEqual(['app-debug.apk', 'build.json', 'gradle.log']);
    expect(fs.readFileSync(path.join(dir, 'gradle.log'), 'utf8')).toContain('Unresolved reference: bar');
    expect(fs.statSync(path.join(dir, 'app-debug.apk')).mode & 0o777).toBe(0o644);
    expect(fs.readdirSync(appDir()).sort()).toEqual(['builds', 'latest.json']); // no temp files left
  });

  it('a failed build: Gradle exit code, ok:false from the build file, and no stale outputs published', () => {
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 4 1.0.3\n')); // from an earlier build
    const r = run(BUILD, ['--project', proj], { FAKE_EXIT: '1' });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/build FAILED, published to/);
    const j = buildJson();
    expect(j).toMatchObject({ package: 'com.example.demo', versionCode: 5, versionName: '1.0.4', ok: false, tasks: ['assembleDebug'], artifacts: [] });
    expect(j.errors).toContain('e: file:///src/app/Main.kt:9:1 Unresolved reference: bar');
  });

  it("prefers the project's own ./gradlew and passes --offline; refuses odd task names", () => {
    put('gradlew', fakeGradle('project-gradlew'));
    fs.chmodSync(path.join(proj, 'gradlew'), 0o755);
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    put('app/build/outputs/bundle/release/app-release.aab', zip('aab'));
    const r = run(BUILD, ['--project', proj, '--tasks', ':app:assembleDebug bundleRelease', '--offline']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('project-gradlew args: --no-daemon --offline :app:assembleDebug bundleRelease');
    expect(buildJson().artifacts.map((a: { file: string; kind: string; variant: string }) => `${a.file} ${a.kind} ${a.variant}`))
      .toEqual(['app-debug.apk apk debug', 'app-release.aab aab release']);
    for (const t of ['--init-script=/x', 'a;b', '']) {
      const bad = run(BUILD, ['--project', proj, '--tasks', t]);
      expect(bad.code, t).toBe(2);
    }
    expect(run(BUILD, ['--tasks', 'assembleDebug']).code).toBe(2);
    expect(run(BUILD, ['--project', path.join(TMP, 'nope')]).code).toBe(2);
  });

  it('runs a ./gradlew that lost its execute bit with sh rather than falling back to the box Gradle, and says which ran', () => {
    put('gradlew', fakeGradle('project-gradlew'));
    fs.chmodSync(path.join(proj, 'gradlew'), 0o644);
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    let r = run(BUILD, ['--project', proj]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('project-gradlew args: --no-daemon assembleDebug');
    expect(r.stdout).not.toContain('global-gradle');
    expect(r.stderr).toMatch(/\.\/gradlew is not executable; running it with sh/);
    expect(buildJson().ok).toBe(true);
    // No wrapper at all: the box Gradle, named on stderr.
    fs.rmSync(path.join(proj, 'gradlew'));
    r = run(BUILD, ['--project', proj]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('global-gradle args: --no-daemon assembleDebug');
    expect(r.stderr).toContain(`no ./gradlew; using ${path.join(BIN, 'gradle')}`);
  });

  it('a failed build whose package cannot be told still exits with Gradle’s code and says publishing failed', () => {
    fs.rmSync(path.join(proj, 'app/build.gradle.kts'));
    const r = run(BUILD, ['--project', proj], { FAKE_EXIT: '3' });
    expect(r.code).toBe(3);
    expect(r.stderr).toMatch(/cannot tell the package/);
    expect(r.stderr).toMatch(/publishing to the drop folder failed/);
    expect(fs.existsSync(apps)).toBe(false);
  });

  it('caps warnings/errors at 200 each', () => {
    const many = Array.from({ length: 300 }, (_, i) => `w: file:///x.kt:${i}:1 warning ${i}`).join('\n');
    fs.writeFileSync(path.join(TMP, 'gradle-out.txt'), many + '\n');
    try {
      put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
      expect(run(BUILD, ['--project', proj]).code).toBe(0);
      const j = buildJson();
      expect(j.warnings).toHaveLength(200);
      expect(j.errors).toEqual([]);
    } finally {
      fs.writeFileSync(path.join(TMP, 'gradle-out.txt'), GRADLE_OUT.join('\n') + '\n');
    }
  });
});

describe('cw-android-publish', () => {
  it('an AAB alone: version from arguments or the build file; otherwise refused', () => {
    const aab = put('out/app-release.aab', zip('aab'));
    let r = run(PUBLISH, ['--project', proj, '--package', 'org.other.app', '--version-code', '12', '--version-name', '2.0', aab]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(path.join(appDir('org.other.app'), 'builds', latest('org.other.app')));
    expect(buildJson('org.other.app')).toMatchObject({ package: 'org.other.app', versionCode: 12, versionName: '2.0', ok: true, tasks: [], warnings: [], errors: [],
      artifacts: [{ file: 'app-release.aab', kind: 'aab', variant: 'release', bytes: 7 }] });
    r = run(PUBLISH, ['--project', proj, aab]);
    expect(r.code, r.stderr).toBe(0);
    expect(buildJson()).toMatchObject({ package: 'com.example.demo', versionCode: 5, versionName: '1.0.4' });
    // Two application modules that disagree, or a computed versionCode: not obvious, refused.
    put('wear/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid {\n  defaultConfig {\n    applicationId = "com.example.wear"\n    versionCode = 7\n  }\n}\n');
    r = run(PUBLISH, ['--project', proj, aab]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/pass --package and --version-code/);
  });

  it('refuses links, non-zip files, other extensions, mixed packages and an APK that contradicts --package', () => {
    const apk = put('out/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    fs.symlinkSync(apk, path.join(proj, 'out/link.apk'));
    const cases: Array<[string[], RegExp]> = [
      [[path.join(proj, 'out/link.apk')], /symbolic link/],
      [[put('out/fake.apk', 'not a zip')], /not a zip/],
      [[put('out/secret.jks', zip('x'))], /only \.apk and \.aab/],
      [[apk, put('out/other.apk', zip('org.other.app 1 1\n'))], /publish one app at a time/],
      [['--package', 'org.other.app', apk], /but the APK says com\.example\.demo/],
      [[put('out/broken.apk', zip(''))], /aapt2 could not read/],
      [['--package', 'not a package', apk], /not a package name/],
      [['--bogus', apk], /unknown option/],
      [[], /no APK or AAB found/],
    ];
    for (const [args, re] of cases) {
      const r = run(PUBLISH, ['--project', proj, ...args]);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.stderr, args.join(' ')).toMatch(re);
    }
    expect(fs.existsSync(apps)).toBe(false);
    // A linked apps root is refused too.
    fs.symlinkSync(TMP, path.join(TMP, `apps-link-${n}`));
    const r = run(PUBLISH, ['--project', proj, apk], { CW_ANDROID_APPS: path.join(TMP, `apps-link-${n}`) });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/symbolic link/);
  });

  it('keeps the newest 10 builds, tails the log to 2,000 lines, records the git commit, names duplicates apart', () => {
    const builds = path.join(appDir(), 'builds');
    const olds = Array.from({ length: 11 }, (_, i) => `${i % 2 ? 9 : 3}-202601${String(i + 10).padStart(2, '0')}T120000`);
    for (const o of olds) put(`${o}/build.json`, '{}', builds);
    put('notes/readme.txt', 'kept', builds);
    const log = put('gradle-full.log', Array.from({ length: 2500 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
    spawnSync('git', ['init', '-q', proj]);
    spawnSync('git', ['-C', proj, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x']);
    const a = put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    const b = put('lib2/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    const r = run(PUBLISH, ['--project', proj, '--ok', '--log', log, '--tasks', 'assembleDebug', '--duration-ms', '1234', a, b]);
    expect(r.code, r.stderr).toBe(0);
    const kept = fs.readdirSync(builds).sort();
    expect(kept).toHaveLength(11); // 10 builds + the unrelated folder
    expect(kept).toContain('notes');
    expect(kept).toContain(latest());
    expect(kept).not.toContain(olds[0]);
    expect(kept).not.toContain(olds[1]);
    const j = buildJson();
    expect(j.commit).toMatch(/^[0-9a-f]{12}$/);
    expect(j.durationMs).toBe(1234);
    expect(j.artifacts.map((x: { file: string }) => x.file)).toEqual(['app-debug.apk', 'lib2-app-debug.apk']);
    const g = fs.readFileSync(path.join(builds, latest(), 'gradle.log'), 'utf8').split('\n').filter(Boolean);
    expect(g).toHaveLength(2000);
    expect(g[0]).toBe('line 501');
    expect(g[1999]).toBe('line 2500');
  });

  it('assembleDebug in a project with flavours publishes every flavour’s debug APK, not the release ones', () => {
    put('app/build/outputs/apk/free/debug/app-free-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    put('app/build/outputs/apk/paid/debug/app-paid-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    put('app/build/outputs/apk/paid/release/app-paid-release.apk', zip('com.example.demo 5 1.0.4\n'));
    let r = run(PUBLISH, ['--project', proj, '--ok', '--tasks', 'assembleDebug']);
    expect(r.code, r.stderr).toBe(0);
    expect(buildJson().artifacts.map((a: { file: string; variant: string }) => `${a.file} ${a.variant}`))
      .toEqual(['app-free-debug.apk freeDebug', 'app-paid-debug.apk paidDebug']);
    r = run(PUBLISH, ['--project', proj, '--ok', '--tasks', 'assemblePaid']);
    expect(r.code, r.stderr).toBe(0);
    expect(buildJson().artifacts.map((a: { file: string }) => a.file)).toEqual(['app-paid-debug.apk', 'app-paid-release.apk']);
  });

  it('a module-qualified task takes only that module’s outputs, never another module’s leftovers', () => {
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    put('wear/build/outputs/apk/debug/wear-debug.apk', zip('com.example.wear 7 1.0\n')); // an earlier wear build
    put('feature/phone/build/outputs/apk/debug/phone-debug.apk', zip('com.example.phone 2 0.2\n'));
    // Unqualified, both application modules' APKs are found and refused as two apps (unchanged).
    let r = run(PUBLISH, ['--project', proj, '--ok', '--tasks', 'assembleDebug']);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/publish one app at a time/);
    for (const t of [':app:assembleDebug', 'app:assembleDebug']) {
      r = run(PUBLISH, ['--project', proj, '--ok', '--tasks', t]);
      expect(r.code, `${t}: ${r.stderr}`).toBe(0);
      expect(buildJson().artifacts.map((a: { file: string }) => a.file), t).toEqual(['app-debug.apk']);
    }
    // A nested module (':feature:phone') is feature/phone, which the top-level walk never looked in.
    r = run(PUBLISH, ['--project', proj, '--ok', '--tasks', ':feature:phone:assembleDebug']);
    expect(r.code, r.stderr).toBe(0);
    expect(buildJson('com.example.phone').artifacts.map((a: { file: string }) => a.file)).toEqual(['phone-debug.apk']);
    // A qualified task and an unqualified one together: the module's own plus every module's for the other.
    put('wear/build/outputs/bundle/release/wear-release.aab', zip('aab'));
    r = run(PUBLISH, ['--project', proj, '--ok', '--tasks', ':app:assembleDebug bundleRelease', '--package', 'com.example.demo']);
    expect(r.code, r.stderr).toBe(0);
    expect(buildJson().artifacts.map((a: { file: string }) => a.file)).toEqual(['app-debug.apk', 'wear-release.aab']);
    // A module path that leaves the project, or a module with no outputs, finds nothing.
    put('../escape/build/outputs/apk/debug/x-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    for (const t of [':..:escape:assembleDebug', '::assembleDebug', ':nomodule:assembleDebug']) {
      r = run(PUBLISH, ['--project', proj, '--ok', '--tasks', t]);
      expect(r.code, t).toBe(2);
      expect(r.stderr, t).toMatch(/no APK or AAB found/);
    }
  });

  it('a failed build of an app with an applicationIdSuffix goes under the suffixed package its good builds use', () => {
    // defaultConfig says com.example.demo; the debug APK (aapt2) says com.example.demo.debug.
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo.debug 5 1.0.4\n'));
    expect(run(PUBLISH, ['--project', proj, '--ok', '--tasks', 'assembleDebug']).code).toBe(0);
    const good = latest('com.example.demo.debug');
    put('app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid {\n  defaultConfig {\n    applicationId = "com.example.demo"\n    versionCode = 6\n  }\n  buildTypes { debug { applicationIdSuffix = ".debug" } }\n}\n');
    let r = run(PUBLISH, ['--project', proj, '--failed']);
    expect(r.code, r.stderr).toBe(0);
    expect(fs.existsSync(appDir('com.example.demo'))).toBe(false);
    expect(latest('com.example.demo.debug')).not.toBe(good);
    // The build file's versionCode (6) still wins; its versionName is missing, so the last published one is used.
    expect(buildJson('com.example.demo.debug')).toMatchObject({ package: 'com.example.demo.debug', versionCode: 6, versionName: '1.0.4', ok: false, artifacts: [] });
    // --package still decides when given.
    r = run(PUBLISH, ['--project', proj, '--failed', '--package', 'com.example.demo']);
    expect(r.code, r.stderr).toBe(0);
    expect(buildJson('com.example.demo')).toMatchObject({ package: 'com.example.demo', versionCode: 6, ok: false });
  });

  it('a failed build of a project that changed its applicationId to an unrelated one goes under the new id', () => {
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    expect(run(PUBLISH, ['--project', proj, '--ok', '--tasks', 'assembleDebug']).code).toBe(0);
    // com.example.demoapp is not com.example.demo plus a suffix (no dot), so it is not the old app.
    put('app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid {\n  defaultConfig {\n    applicationId = "com.example.demoapp"\n    versionCode = 1\n  }\n}\n');
    const r = run(PUBLISH, ['--project', proj, '--failed']);
    expect(r.code, r.stderr).toBe(0);
    expect(buildJson('com.example.demoapp')).toMatchObject({ package: 'com.example.demoapp', versionCode: 1, ok: false });
  });

  it('pruning keeps the newest good build with an APK of each variant, so ten failed builds never delete the last good APK', () => {
    const builds = path.join(appDir(), 'builds');
    const good = (b: string, variant: string, file: string, withFile = true) => {
      put(`${b}/build.json`, JSON.stringify({ package: 'com.example.demo', versionCode: 5, ok: true, artifacts: [{ file, kind: file.endsWith('.apk') ? 'apk' : 'aab', variant, bytes: 9 }] }), builds);
      if (withFile) put(`${b}/${file}`, zip('x'), builds);
    };
    good('5-20260101T120000', 'release', 'app-release.apk'); // the only release APK: kept
    good('5-20260102T120000', 'debug', 'app-debug.apk'); // an older debug: pruned
    good('5-20260103T120000', 'debug', 'app-debug.apk'); // the newest debug that still has its APK: kept
    good('5-20260104T120000', 'debug', 'app-debug.apk', false); // its APK is gone: not protected
    good('5-20260105T120000', 'release', 'app-release.aab'); // an AAB only: not protected
    put('5-20260106T120000/build.json', 'not json', builds); // unreadable: not ok
    const failed = Array.from({ length: 10 }, (_, i) => `5-202601${String(i + 10).padStart(2, '0')}T120000`);
    for (const b of failed) put(`${b}/build.json`, JSON.stringify({ ok: false, artifacts: [] }), builds);
    const r = run(PUBLISH, ['--project', proj, '--failed']);
    expect(r.code, r.stderr).toBe(0);
    const kept = fs.readdirSync(builds).sort();
    expect(kept).toEqual(['5-20260101T120000', '5-20260103T120000', ...failed.slice(1), latest()].sort());
    // Without protected builds beyond the newest 10, exactly 10 stay (the existing rule).
    const r2 = run(PUBLISH, ['--project', proj, '--failed']);
    expect(r2.code, r2.stderr).toBe(0);
    expect(fs.readdirSync(builds)).toHaveLength(12);
    expect(fs.readdirSync(builds)).toContain('5-20260103T120000');
    expect(fs.readdirSync(builds)).toContain('5-20260101T120000');
  });

  it('never copies a key or config file into the drop folder as a log or a warnings/errors list', () => {
    const cases: Array<[string, string]> = [
      ['--log', put('keystore.properties', 'storePassword=x\n')],
      ['--log', put('release.jks', 'x')],
      ['--errors-file', put('sa.json', '{}')],
      ['--warnings-file', put('my-secret.txt', 'x')],
      ['--log', put('.config/myapp/app.log', 'x', TMP)], // HOME is TMP in these runs: ~/.config is refused
    ];
    for (const [flag, file] of cases) {
      const r = run(PUBLISH, ['--project', proj, '--failed', flag, file]);
      expect(r.code, file).toBe(2);
      expect(r.stderr, file).toMatch(/refusing to copy it into the drop folder/);
    }
    expect(fs.existsSync(apps)).toBe(false);
  });

  it('a failed build that made nothing, whose build file does not state the package, goes under the app this project published last', () => {
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    expect(run(PUBLISH, ['--project', proj, '--ok', '--tasks', 'assembleDebug']).code).toBe(0);
    const first = latest();
    // Another project published another app: not picked.
    const other = path.join(TMP, `other-${n}`);
    put('out/x.aab', zip('aab'), other);
    expect(run(PUBLISH, ['--project', other, '--package', 'org.other.app', '--version-code', '1', path.join(other, 'out/x.aab')]).code).toBe(0);
    put('app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid { defaultConfig { applicationId = libs.versions.id.get() } }\n');
    const e = put('e.txt', 'e: file:///src/Main.kt:1:1 boom\n');
    const r = run(PUBLISH, ['--project', proj, '--failed', '--errors-file', e]);
    expect(r.code, r.stderr).toBe(0);
    expect(latest()).not.toBe(first);
    expect(buildJson()).toMatchObject({ package: 'com.example.demo', versionCode: 5, versionName: '1.0.4', ok: false, artifacts: [], errors: ['e: file:///src/Main.kt:1:1 boom'] });
    // An ok build still needs real artifacts; a project never published before is still refused.
    const fresh = path.join(TMP, `fresh-${n}`);
    fs.mkdirSync(fresh);
    const r2 = run(PUBLISH, ['--project', fresh, '--failed']);
    expect(r2.code).toBe(2);
    expect(r2.stderr).toMatch(/cannot tell the package/);
  });

  it('warnings and errors files: flattened, deduplicated, at most 200', () => {
    const w = put('w.txt', 'one\x1b[31m red\x1b[0m\none red\n\n\ttwo\x07\n');
    const e = put('e.txt', Array.from({ length: 250 }, (_, i) => `e: ${i}`).join('\n'));
    const r = run(PUBLISH, ['--project', proj, '--failed', '--warnings-file', w, '--errors-file', e]);
    expect(r.code, r.stderr).toBe(0);
    const j = buildJson();
    expect(j.warnings).toEqual(['one red', 'two']);
    expect(j.errors).toHaveLength(200);
    expect(j.ok).toBe(false);
  });
});

describe('install.sh', () => {
  it('copies both scripts with mode 0755, makes the drop folder, and is idempotent', () => {
    const bin = path.join(TMP, `installbin-${n}`);
    const extra = { CW_ANDROID_BIN: bin };
    let r = run(INSTALL, [], extra);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/installed {2}.*cw-android-build/);
    for (const s of ['cw-android-build', 'cw-android-publish']) {
      expect(fs.statSync(path.join(bin, s)).mode & 0o777).toBe(0o755);
      expect(fs.readFileSync(path.join(bin, s)).equals(fs.readFileSync(path.join(TOOLS, s)))).toBe(true);
    }
    expect(fs.statSync(apps).isDirectory()).toBe(true);
    r = run(INSTALL, [], extra);
    expect(r.code).toBe(0);
    expect(r.stdout.trim().split('\n').every((l) => l.startsWith('unchanged'))).toBe(true);
    fs.chmodSync(path.join(bin, 'cw-android-publish'), 0o700);
    expect(run(INSTALL, [], extra).stdout).toMatch(/installed {2}.*cw-android-publish/);
    expect(fs.statSync(path.join(bin, 'cw-android-publish')).mode & 0o777).toBe(0o755);
    expect(fs.readdirSync(bin).sort()).toEqual(['cw-android-build', 'cw-android-publish']);
    // The installed build script finds the installed publish script beside it.
    put('app/build/outputs/apk/debug/app-debug.apk', zip('com.example.demo 5 1.0.4\n'));
    expect(run(path.join(bin, 'cw-android-build'), ['--project', proj]).code).toBe(0);
    expect(buildJson().ok).toBe(true);
  });
});
