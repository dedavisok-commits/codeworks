import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature, browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { hasSandbox, type RunResult, type RunSpec } from '../../src/lib/commandRunner.js';
import { LINE_CHARS, MAX_FINDINGS, UNREADABLE_NAME, RULES, entropy, fingerprintOf, realLooking, scanDiff, trackedKeyFiles } from '../../src/features/secret-scan/scan.js';
import { MAX_UNTRACKED, MAX_UNTRACKED_FILE, aliasValue, diffFor, findRepo, untrackedDiff } from '../../src/features/secret-scan/git.js';
import { copyScope, denyText, rootedFile, rootedIn, setRunnerForTests } from '../../src/features/secret-scan/routes.js';
import { secretStore } from '../../src/features/secret-scan/store.js';
import { projectKey, saveRecords, setCopiesRoot, type OwnCopy } from '../../src/features/own-copies/record.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { expectFast, expectLinear } from '../helpers/timing.js';

// The secret scan on the way out: the rules (fake keys built from pieces so no scanner takes this file for a leak), the
// diff reader, its time on 1 MB, the git reads, the bridge route's answers (never a value), the person-only typed Allow, the
// Error inbox rows, and the off state.

const KEY = Buffer.from('k'.repeat(32));
const AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const GOOGLE = 'AIza' + 'SyA1b2C3d4E5f6G7h8I9j0KlMnOpQrStUvW';
const ANTHROPIC = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';
const GITHUB = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
const STRIPE = 'sk_live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const SLACK = 'xoxb-' + '1234567890-abcdefghijkl';
const PW = 'hunter2' + 'Zq9!kLm';
/** A name that reads like a password, built in pieces so no scanner takes this file for a leak. */
const PASS = 'pass' + 'word';
const PEM = '-----BEGIN ' + 'RSA PRIVATE KEY-----';

/** A diff that adds `lines` to `file` starting at line 1. */
const diff = (file: string, lines: string[], extra = ''): string =>
  `diff --git a/${file} b/${file}\n${extra}--- a/${file}\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
const ids = (d: string, allowed?: Set<string>) => scanDiff(d, KEY, allowed).findings.map((f) => f.rule);

describe('the rules', () => {
  it.each([
    ['aws-access-key', `aws_key = "${AWS}"`], ['google-api-key', `const k = '${GOOGLE}';`], ['anthropic-key', `ANTHROPIC=${ANTHROPIC}`],
    ['github-token', `token: ${GITHUB}`], ['stripe-live-key', `key = ${STRIPE}`], ['slack-token', `SLACK=${SLACK}`], ['private-key', PEM],
    ['url-credentials', `db = "mysql://admin:${PW}@db.internal/app"`], ['password-assignment', `$db_password = "${PW}";`],
    ['password-assignment', `define('DB_PW', 'x'); 'api_key' => '${GOOGLE.slice(0, 20)}Zq9'`],
  ])('finds %s', (id, line) => { expect(ids(diff('src/a.php', [line]))).toContain(id); });

  it('lets everyday code through: placeholders, names, environment reads, repeated characters, hashes in lockfiles, templates', () => {
    for (const l of [
      `$${PASS} = $_POST["${PASS}"];`, `${PASS} = "changeme-please"`, 'api_key = "YOUR_API_KEY_HERE"', 'secret: "<your secret>"', "token = process.env.TOKEN_VALUE_X1",
      `${PASS}: "xxxxxxxxxxxx"`, `$${PASS} = "";`, `const ${PASS} = "${PASS}";`, `url = "https://user:${'pa' + 'ss'}@host.example/x"`, 'db = "mysql://${USER}:${PASS}@host/db"',
      'password_field = "Enter your password"', 'echo "AKIA is a prefix"', '// sk-ant- keys start like this', "secret = getenv('APP_SECRET_KEY')",
    ]) expect([l, ids(diff('a.php', [l]))]).toEqual([l, []]);
    expect(ids(diff('package-lock.json', [`"integrity": "sha512-${'A1b2'.repeat(20)}", "key": "${GOOGLE}"`]))).toEqual([]);
    // Made-by-tool files get only the strong key formats: a weak look-alike in them is not reported.
    expect(ids(diff('web/app.min.js', [GOOGLE]))).toEqual(['google-api-key']);
    expect(ids(diff('web/app.js.map', [`${PASS} = "${PW}"`]))).toEqual([]);
  });

  it('reads only added lines, with the file and the line number of each', () => {
    const d = `diff --git a/src/c.php b/src/c.php\n--- a/src/c.php\n+++ b/src/c.php\n@@ -3,2 +3,3 @@\n context\n-old = "${GOOGLE}"\n+new line\n+key = "${GOOGLE}"\n`;
    const r = scanDiff(d, KEY).findings;
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ rule: 'google-api-key', file: 'src/c.php', line: 5 });
  });

  it('flags a key file being added, unless it is a template; and lists key files already tracked', () => {
    const add = (f: string) => diff(f, ['A=1'], 'new file mode 100644\nindex 0000000..1111111\n');
    for (const f of ['.env', 'app/.env.production', 'deploy/id_rsa', 'certs/site.pem', 'a/b/service-account-prod.json']) expect([f, ids(add(f))]).toEqual([f, ['key-file']]);
    for (const f of ['.env.example', '.env.sample', 'keys/id_rsa.pub', 'certs/site.pem.example']) expect([f, ids(add(f))]).toEqual([f, []]);
    expect(ids(diff('.env', ['A=1']))).toEqual([]); // an existing file edited: only its lines are read
    expect(trackedKeyFiles(['src/a.php', '.env', 'x/id_ed25519', '.env.example', 'k.pem'])).toEqual(['.env', 'x/id_ed25519', 'k.pem']);
  });

  it('never holds a value: a finding is a rule, a file, a line and a fingerprint', () => {
    const r = scanDiff(diff('a.php', [`k = "${GOOGLE}"`, `p = "${PW}"`, `s = "${ANTHROPIC}"`]), KEY);
    expect(r.findings.length).toBeGreaterThanOrEqual(2);
    const all = JSON.stringify(r) + denyText('commit', r.findings);
    for (const v of [GOOGLE, PW, ANTHROPIC]) expect(all).not.toContain(v);
    for (const f of r.findings) expect(f.fingerprint).toMatch(/^[0-9a-f]{12}$/);
  });

  it('fingerprints name the exact finding, and an allowed one is dropped', () => {
    const d = diff('a.php', [`k = "${GOOGLE}"`]);
    const f = scanDiff(d, KEY).findings[0];
    expect(f.fingerprint).toBe(fingerprintOf(KEY, 'google-api-key', 'a.php', GOOGLE));
    expect(fingerprintOf(Buffer.from('z'.repeat(32)), 'google-api-key', 'a.php', GOOGLE)).not.toBe(f.fingerprint); // the key matters
    expect(fingerprintOf(KEY, 'google-api-key', 'b.php', GOOGLE)).not.toBe(f.fingerprint); // so does the file
    expect(scanDiff(d, KEY, new Set([f.fingerprint])).findings).toEqual([]);
    expect(scanDiff(diff('b.php', [`k = "${GOOGLE}"`]), KEY, new Set([f.fingerprint])).findings).toHaveLength(1);
  });

  it('judges a value by its look: entropy, placeholders, plain words', () => {
    expect(entropy('aaaa')).toBe(0);
    expect(realLooking(PW)).toBe(true);
    for (const v of ['password', 'changeme123', 'xxxxxxxx', 'aaaaaaaa', 'short', 'YOUR_API_KEY', 'process.env.X1']) expect([v, realLooking(v)]).toEqual([v, false]);
  });

  it('caps what one diff reports, and every rule has a sample above', () => {
    const many = diff('a.php', Array.from({ length: 200 }, (_, i) => `k${i} = "${'AIza' + 'SyA1b2C3d4E5f6G7h8I9j0KlMnOpQr' + String(i).padStart(5, '0')}"`));
    expect(scanDiff(many, KEY).findings).toHaveLength(MAX_FINDINGS);
    expect(RULES.length).toBeGreaterThanOrEqual(10);
  });

  it('takes time in step with the diff, not its square, on 1 MB of hostile shapes; a very long line is cut first', () => {
    const shapes = [
      '+' + 'password = "' + 'a'.repeat(300), '+' + '://' + 'u'.repeat(200) + ':', '+' + '-----BEGIN ' + 'A '.repeat(100), '+' + 'sk-' + 'a'.repeat(400),
      '+' + 'x'.repeat(5000), '+' + 'secret' + ' '.repeat(300) + '=', '+' + 'AKIA' + 'A'.repeat(100), '+' + 'xox' + 'b-'.repeat(200),
    ];
    const make = (size: number) => {
      const body = Array.from({ length: Math.ceil(size / 60) }, (_, i) => shapes[i % shapes.length]).join('\n').slice(0, size);
      const d = `diff --git a/a.php b/a.php\n--- a/a.php\n+++ b/a.php\n@@ -0,0 +1,1 @@\n${body}\n`;
      return () => scanDiff(d, KEY);
    };
    expectFast('1 MB scan', make(1_000_000), 2500);
    expectLinear('scan', make, 20_000);
    // A long line is read in overlapping windows: a key past column 1,000 is found, even across a window's edge; past the cap it is not.
    expect(ids(diff('a.php', [`${'x'.repeat(LINE_CHARS + 5)} ${GOOGLE}`]))).toEqual(['google-api-key']);
    for (const at of [799, 800, 801, 1500, 1790, 5000, 150_000]) expect([at, ids(diff('a.php', [`${' '.repeat(at)}${GOOGLE}`]))]).toEqual([at, ['google-api-key']]);
    expect(ids(diff('a.php', [`${' '.repeat(250_000)}${GOOGLE}`]))).toEqual(['google-api-key']); // no cap on a line: the diff as a whole is capped
    // Every match in a window is looked at, not only the first.
    expect(ids(diff('a.php', [`${AWS} ${GOOGLE} ${'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}`])).sort()).toEqual(['aws-access-key', 'github-token', 'google-api-key']);
    expect(scanDiff(diff('a.php', [Array.from({ length: 80 }, (_, i) => 'AKIA' + String(i).padStart(16, 'A')).join(' ')]), KEY).findings).toHaveLength(MAX_FINDINGS > 80 ? 80 : MAX_FINDINGS);
  });
});

const ok = (output: string, extra: Partial<RunResult> = {}): RunResult => ({ command: 'x', cwd: '/', exitCode: 0, signal: null, timedOut: false, cancelled: false, output, truncated: false, totalBytes: output.length, startedAt: 0, endedAt: 1, durationMs: 1, sandboxed: true, ok: true, ...extra });

describe('the git reads', () => {
  let root: string;
  beforeAll(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecg-'))); });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const never = async (): Promise<RunResult> => { throw new Error('no'); };
  it('says "nothing to read" for a folder that is in no git repository inside the project', async () => {
    expect(await diffFor(root, root, 'commit', never)).toMatchObject({ kind: 'none', why: expect.stringMatching(/not in a git repository/) });
  });
  it('follows a linked worktree only when its git folders are inside the project; otherwise fails shut', () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecg-out-')));
    try {
      fs.mkdirSync(path.join(outside, 'gd'));
      fs.mkdirSync(path.join(root, 'copy'));
      fs.writeFileSync(path.join(root, 'copy', '.git'), `gitdir: ${path.join(outside, 'gd')}\n`);
      expect(findRepo(root, path.join(root, 'copy'))).toMatch(/git folder is outside the project/);
      fs.mkdirSync(path.join(root, 'gd', 'worktrees', 'w'), { recursive: true });
      fs.writeFileSync(path.join(root, 'copy', '.git'), `gitdir: ${path.join(root, 'gd', 'worktrees', 'w')}\n`);
      fs.writeFileSync(path.join(root, 'gd', 'worktrees', 'w', 'commondir'), `${path.join(outside, 'gd')}\n`);
      expect(findRepo(root, path.join(root, 'copy'))).toMatch(/main git folder is outside the project/);
      fs.writeFileSync(path.join(root, 'gd', 'worktrees', 'w', 'commondir'), '../..\n');
      expect(findRepo(root, path.join(root, 'copy'))).toEqual({ top: path.join(root, 'copy') });
      fs.writeFileSync(path.join(root, 'copy', '.git'), 'nonsense');
      expect(findRepo(root, path.join(root, 'copy'))).toMatch(/does not name a git folder/);
      // Walks up from a sub folder to the nearest .git, and not past the project.
      fs.mkdirSync(path.join(root, '.git'));
      fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
      expect(findRepo(root, path.join(root, 'a', 'b'))).toEqual({ top: root });
    } finally { fs.rmSync(outside, { recursive: true, force: true }); fs.rmSync(path.join(root, '.git'), { recursive: true, force: true }); fs.rmSync(path.join(root, 'gd'), { recursive: true, force: true }); fs.rmSync(path.join(root, 'copy'), { recursive: true, force: true }); }
  });
  it('follows a linked worktree outside the project only into a folder it was told it may bind (an own copy and the project\'s .git)', () => {
    const copyRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecg-copy-')));
    try {
      fs.mkdirSync(path.join(root, 'pgit', 'worktrees', 'w'), { recursive: true });
      fs.mkdirSync(path.join(copyRoot, 'c'));
      fs.writeFileSync(path.join(copyRoot, 'c', '.git'), `gitdir: ${path.join(root, 'pgit', 'worktrees', 'w')}\n`);
      fs.writeFileSync(path.join(root, 'pgit', 'worktrees', 'w', 'commondir'), '../..\n');
      const c = path.join(copyRoot, 'c');
      expect(findRepo(c, c)).toMatch(/git folder is outside the project/);
      expect(findRepo(c, c, [path.join(root, 'pgit')])).toEqual({ top: c });
      expect(findRepo(c, c, [path.join(root, 'other')])).toMatch(/git folder is outside the project/);
      fs.writeFileSync(path.join(root, 'pgit', 'worktrees', 'w', 'commondir'), '/etc\n');
      expect(findRepo(c, c, [path.join(root, 'pgit')])).toMatch(/main git folder is outside the project/);
    } finally { fs.rmSync(copyRoot, { recursive: true, force: true }); fs.rmSync(path.join(root, 'pgit'), { recursive: true, force: true }); }
  });
  it('fails shut when git could not be read: no sandbox, time-out, output too large, a git error', async () => {
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    const cases: Array<[Partial<RunResult>, RegExp]> = [
      [{ spawnError: 'bubblewrap is not installed, and this run needs it.', ok: false, exitCode: null }, /could not run in the sandbox/],
      [{ timedOut: true, ok: false, exitCode: null }, /took too long/], [{ truncated: true }, /too large to scan/], [{ exitCode: 128, ok: false }, /could not read the staged changes/],
    ];
    for (const [extra, why] of cases) expect(await diffFor(root, root, 'commit', async () => ok('', extra))).toMatchObject({ kind: 'failed', why: expect.stringMatching(why) });
  });
  it('reads, for a commit, the staged changes, the changed files and the untracked files; for a push, every local ref no remote has; all inside the sandbox', async () => {
    fs.writeFileSync(path.join(root, 'new.php'), `<?php\n$k = "${GOOGLE}";\n`);
    const seen: RunSpec[] = [];
    const run = async (sp: RunSpec) => { seen.push(sp); return ok(sp.command.includes("'ls-files'") ? 'new.php\0' : `out${seen.length}`); };
    const d = await diffFor(root, root, 'commit', run);
    expect(d.kind).toBe('diff');
    if (d.kind === 'diff') { expect(d.text).toContain('out1'); expect(d.text).toContain('out2'); expect(scanDiff(d.text, KEY).findings.map((f) => [f.rule, f.file, f.line])).toEqual([['google-api-key', 'new.php', 2]]); }
    expect(seen[0].command).toContain("'diff' '--cached'");
    expect(seen[1].command).not.toContain('--cached');
    expect(seen[2].command).toContain("'ls-files' '-o' '--exclude-standard' '-z'");
    for (const sp of seen) { expect(sp).toMatchObject({ cwd: root, sandbox: 'require' }); expect(sp.command).toContain("'--literal-pathspecs'"); expect(sp.command).toContain("'core.hooksPath=/dev/null'"); expect(sp.command).toContain("'core.quotePath=false'"); expect(sp.command).toContain(`'-C' '${root}'`); }
    seen.length = 0;
    expect(await diffFor(root, root, 'push', run)).toEqual({ kind: 'diff', text: 'out1', top: root });
    expect(seen[0].command).toContain("'--all' '--not' '--remotes'");
    expect(seen[0].command).toContain("'--diff-merges=first-parent'");
    expect(seen[0].command).not.toContain("'-n'");
  });
  it('every diff is read as text with the prefixes forced, every change but a deletion, and a push reads every ref but the remotes\'', async () => {
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    const seen: string[] = [];
    const run = async (sp: RunSpec) => { seen.push(sp.command); return ok(''); };
    await diffFor(root, root, 'commit', run);
    await diffFor(root, root, 'push', run);
    const diffs = seen.filter((c) => c.includes("'diff'") || c.includes("'log'"));
    expect(diffs.length).toBe(3);
    for (const c of diffs) {
      for (const f of ["'--text'", "'--src-prefix=a/'", "'--dst-prefix=b/'", "'diff.noprefix=false'", "'diff.mnemonicPrefix=false'", "'core.quotePath=false'"]) expect([c.slice(0, 40), f, c.includes(f)]).toEqual([c.slice(0, 40), f, true]);
    }
    for (const c of diffs.slice(0, 2)) { expect(c).toContain("'--diff-filter=d'"); expect(c).not.toContain('AMC'); }
    expect(diffs[2]).toContain("'--all' '--not' '--remotes'");
  });
  it('a file header or +++ line that can\'t be read, or a "Binary files" line, is counted so the caller refuses', () => {
    expect(scanDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -0,0 +1 @@\n+hi\n', KEY).unparsed).toBe(0);
    expect(scanDiff('diff --git a/x b/x\n--- a/x\n+++ x\n@@ -0,0 +1 @@\n+hi\n', KEY).unparsed).toBe(1);
    expect(scanDiff('diff --git x x\n--- x\n+++ x\n@@ -0,0 +1 @@\n+hi\n', KEY).unparsed).toBe(2);
    expect(scanDiff('diff --git a/k.bin b/k.bin\nnew file mode 100644\nBinary files /dev/null and b/k.bin differ\n', KEY).unparsed).toBe(1);
    expect(scanDiff('diff --git "a/q\\tx" "b/q\\tx"\n--- /dev/null\n+++ "b/q\\tx"\n@@ -0,0 +1 @@\n+hi\n', KEY).unparsed).toBe(0);
  });
  it('an added line whose text starts with "++ " is content, not a file header: the rest of the file is still read', async () => {
    const lines = ['++ b/package-lock.json', `const k = "${AWS}";`];
    const r = scanDiff(diff('src/a.ts', lines), KEY);
    expect(r.findings.map((f) => [f.rule, f.file, f.line])).toEqual([['aws-access-key', 'src/a.ts', 2]]);
    expect(r.unparsed).toBe(0);
    // A header-looking line that names nothing readable is content too, never a false refusal.
    expect(scanDiff(diff('src/a.ts', ['++ nothing-here', 'x = 1']), KEY).unparsed).toBe(0);
    // A deleted "-- " line followed by an added "++ " line inside one hunk reads as a removal and an addition.
    const d = `diff --git a/c.php b/c.php\n--- a/c.php\n+++ b/c.php\n@@ -4,1 +4,2 @@\n--- a/old\n+++ b/yarn.lock\n+k = "${GOOGLE}"\n`;
    expect(scanDiff(d, KEY).findings.map((f) => [f.rule, f.file, f.line])).toEqual([['google-api-key', 'c.php', 5]]);
    // The next file's headers are still read after a hunk ends.
    expect(scanDiff(diff('a.php', ['++ b/x.svg']) + diff('package-lock.json', [`k = "${GOOGLE}"`]), KEY).findings).toEqual([]);
    // The untracked pseudo-diff the same way.
    fs.writeFileSync(path.join(root, 'plus.ts'), `++ b/package-lock.json\nconst k = "${AWS}";\n`);
    try {
      const u = await untrackedDiff(root, 'plus.ts\0', true);
      expect(u.kind).toBe('diff');
      if (u.kind === 'diff') expect(scanDiff(u.text, KEY).findings.map((f) => [f.rule, f.file])).toEqual([['aws-access-key', 'plus.ts']]);
    } finally { fs.rmSync(path.join(root, 'plus.ts'), { force: true }); }
  });
  it('an untracked file that looks binary is read as text', async () => {
    fs.writeFileSync(path.join(root, 'blob.bin'), Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(`\nk=${GOOGLE}\n`)]));
    try {
      const u = await untrackedDiff(root, 'blob.bin\0', true);
      expect(u.kind).toBe('diff');
      if (u.kind === 'diff') { expect(u.text).not.toContain('Binary files'); expect(scanDiff(u.text, KEY).findings.map((f) => f.rule)).toEqual(['google-api-key']); }
    } finally { fs.rmSync(path.join(root, 'blob.bin'), { force: true }); }
  });
  it('3. past the caps, untracked files refuse a command that stages first and are skipped (and reported) for one that does not', async () => {
    const big = path.join(root, 'huge.sql');
    fs.writeFileSync(big, Buffer.alloc(MAX_UNTRACKED_FILE + 1, 97));
    fs.writeFileSync(path.join(root, 'ok.php'), `<?php $k = "${GOOGLE}";`);
    try {
      expect(await untrackedDiff(root, 'huge.sql\0ok.php\0', true)).toMatchObject({ kind: 'failed' });
      const lax = await untrackedDiff(root, 'huge.sql\0ok.php\0', false);
      expect(lax).toMatchObject({ kind: 'diff', skipped: ['huge.sql'] });
      if (lax.kind === 'diff') expect(scanDiff(lax.text, KEY).findings.map((f) => f.file)).toEqual(['ok.php']); // the rest is still read
      const many = Array.from({ length: MAX_UNTRACKED + 5 }, (_, i) => `f${i}.php`).join('\0');
      const l2 = await untrackedDiff(root, many, false);
      expect(l2).toMatchObject({ kind: 'diff' });
      if (l2.kind === 'diff') expect(l2.skipped).toHaveLength(5);
      expect(await untrackedDiff(root, many, true)).toMatchObject({ kind: 'failed' });
    } finally { fs.rmSync(big, { force: true }); fs.rmSync(path.join(root, 'ok.php'), { force: true }); }
  });

  it('1. a regular file that cannot be read (a second hard link) refuses a command that stages first, named, and is skipped and reported by one that does not', async () => {
    fs.writeFileSync(path.join(root, 'a.php'), `<?php $k = "${GOOGLE}";`);
    fs.linkSync(path.join(root, 'a.php'), path.join(root, 'b.php'));
    try {
      const u = await untrackedDiff(root, 'a.php\0', true);
      expect(u).toMatchObject({ kind: 'failed', why: expect.stringMatching(/"a\.php" could not be read \(a file with more than one hard link/) });
      expect(await untrackedDiff(root, 'a.php\0', false)).toEqual({ kind: 'diff', text: '', skipped: ['a.php'] });
    } finally { fs.rmSync(path.join(root, 'a.php'), { force: true }); fs.rmSync(path.join(root, 'b.php'), { force: true }); }
  });

  it('a failing log on a push fails, unless the repository has no commit at all; a cut log says it is a big history', async () => {
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    const run = (log: Partial<RunResult>, head: Partial<RunResult>) => async (sp: RunSpec) => (sp.command.includes("'rev-parse'") ? ok('', head) : ok('', log));
    expect(await diffFor(root, root, 'push', run({ exitCode: 128, ok: false }, { exitCode: 0 }))).toMatchObject({ kind: 'failed', why: expect.stringMatching(/could not list the commits not yet pushed/) });
    expect(await diffFor(root, root, 'push', run({ exitCode: 128, ok: false }, { exitCode: 1, ok: false }))).toEqual({ kind: 'diff', text: '', top: root });
    expect(await diffFor(root, root, 'push', run({ truncated: true }, { exitCode: 0 }))).toMatchObject({ kind: 'failed', why: expect.stringMatching(/first push of a big history\?\); push one branch at a time/) });
  });

  it('refuses, naming them, untracked files that are too many or too big, and never reads a link', async () => {
    const big = path.join(root, 'huge.sql');
    fs.writeFileSync(big, Buffer.alloc(MAX_UNTRACKED_FILE + 1, 97));
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecg-l-')));
    fs.writeFileSync(path.join(out, 'o.php'), `<?php $k = "${GOOGLE}";`);
    fs.symlinkSync(path.join(out, 'o.php'), path.join(root, 'link.php'));
    try {
      const u = await untrackedDiff(root, 'huge.sql\0link.php\0');
      expect(u).toMatchObject({ kind: 'failed', why: expect.stringMatching(/"huge\.sql" is an untracked file over 4 MB, too large to scan/) });
      const v = await untrackedDiff(root, 'link.php\0');
      expect(v).toEqual({ kind: 'diff', text: '' });
      const many = await untrackedDiff(root, Array.from({ length: MAX_UNTRACKED + 1 }, (_, i) => `f${i}.php`).join('\0'));
      expect(many).toMatchObject({ kind: 'failed', why: expect.stringMatching(/files git does not track yet/) });
    } finally { fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(big, { force: true }); fs.rmSync(path.join(root, 'link.php'), { force: true }); }
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let restore: () => void;
  const proj = (n: string) => path.join(root, n);
  const mod = (body: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/mod/secret-scan/check', payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
  const owner = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = browserHeaders(t)) =>
    app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  let panes = 0;
  function session(project: string): string {
    const id = crypto.randomUUID();
    fs.mkdirSync(path.join(proj(project), '.git'), { recursive: true });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj(project) } });
    const v = t.ctx.sessions.get(id)!;
    v.taskFile = path.join(proj(project), '.codeworks', `task-${id.slice(0, 8)}.md`);
    v.tmux = `cw-${project}-${++panes}`;
    v.status = 'idle';
    return id;
  }
  const rows = (project: string) => t.ctx.db.prepare("SELECT * FROM errors WHERE source = 'security' AND project = ? AND samples LIKE '%secret scan%' ORDER BY id").all(project) as Array<Record<string, unknown>>;
  let current = '';
  const stub = async (spec: RunSpec) => ok(spec.command.includes("'ls-files'") ? '' : current);
  const staged = (text: string) => { current = text; };

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecfe-')));
    t = makeCtx([root]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /secret-scan/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    setRunnerForTests(stub);
  });
  afterAll(async () => { setRunnerForTests(undefined); setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  beforeEach(() => { setCallingPane(null); staged(''); });

  it('is a Safety feature: off at home with the marked 404, and on once switched', async () => {
    expect(featureOn('secret-scan')).toBe(false);
    const off = await mod({ sessionId: session('alpha'), actions: [{ action: 'commit', all: false }] });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('secret-scan');
    expect((await owner('GET', `/api/secret-scan/status?project=${encodeURIComponent(proj('alpha'))}`)).json()).toEqual({ error: 'Not found', featureOff: 'secret-scan' });
    expect((await setFeature(app, t, 'secret-scan', true)).statusCode).toBe(200);
  });

  it('lets a clean commit go, and refuses one with a secret in words that hold no value; the row is ours', async () => {
    const sid = session('alpha');
    staged(diff('src/ok.php', ['<?php echo htmlspecialchars($x);']));
    expect((await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] })).json()).toEqual({ action: 'go' });
    staged(diff('src/config.php', [`$key = "${GOOGLE}";`, `$${PASS} = "${PW}";`]));
    const r = await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] });
    expect(r.statusCode).toBe(200);
    expect(r.json().action).toBe('deny');
    const text: string = r.json().text;
    expect(text).toMatch(/^CodeWorks › Secret scan stopped this git commit/);
    expect(text).toMatch(/a Google API key in "src\/config\.php", line 1 \(fingerprint [0-9a-f]{12}\)/);
    expect(text).not.toContain(GOOGLE);
    expect(text).not.toContain(PW);
    const got = rows('alpha');
    expect(got.length).toBe(2);
    expect(got[0]).toMatchObject({ source: 'security', level: 'error', file: path.join(proj('alpha'), 'src', 'config.php') });
    expect(JSON.stringify(got)).not.toContain(GOOGLE);
    expect(JSON.stringify(got)).not.toContain(PW);
    expect(String(got[0].samples)).toMatch(/\(secret scan, commit, rule google-api-key, fingerprint [0-9a-f]{12}\)/);
  });

  it('marks the rows fixed when a later commit goes through clean', async () => {
    const sid = session('beta');
    staged(diff('a.php', [`k = "${GOOGLE}"`]));
    expect((await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] })).json().action).toBe('deny');
    expect(rows('beta').map((x) => x.status)).toEqual(['open']);
    staged(diff('a.php', ['k = getenv("K");']));
    expect((await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] })).json()).toEqual({ action: 'go' });
    expect(rows('beta').map((x) => x.status)).toEqual(['fixed']);
  });

  it('refuses when git could not be read (fail shut) but lets a session outside a project go', async () => {
    const sid = session('gamma');
    setRunnerForTests(async () => ok('', { truncated: true }));
    const r = await mod({ sessionId: sid, actions: [{ action: 'push', all: false }] });
    expect(r.json().action).toBe('deny');
    expect(r.json().text).toMatch(/could not read what this git push would send out \(the commits not yet pushed hold more than 8 MB/);
    setRunnerForTests(stub);
    expect((await mod({ sessionId: 'nope', actions: [{ action: 'commit', all: false }] })).statusCode).toBe(403);
    expect((await mod({ sessionId: sid, actions: [] })).json()).toEqual({ action: 'go' });
  });

  it('the Allow is the owner\'s and typed: refused without the browser proofs, from a Claude session, with a wrong fingerprint; then that finding alone is let through', async () => {
    const sid = session('delta');
    const d = diff('t.php', [`k = "${GOOGLE}"`, `k2 = "${'AIza' + 'SyZ1b2C3d4E5f6G7h8I9j0KlMnOpQrStUvX'}"`]);
    staged(d);
    expect((await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] })).json().action).toBe('deny');
    const st = (await owner('GET', `/api/secret-scan/status?project=${encodeURIComponent(proj('delta'))}`)).json();
    expect(st.recent.length).toBe(2);
    expect(JSON.stringify(st)).not.toContain(GOOGLE);
    const fp: string = st.recent[0].fingerprint;
    const body = { project: proj('delta'), fingerprint: fp, typed: fp };
    expect((await owner('POST', '/api/secret-scan/allow', body, { cookie: t.cookie })).statusCode).toBe(403);
    setCallingPane(async () => ({ tmux: 'cw-delta-1', id: sid }));
    expect((await owner('POST', '/api/secret-scan/allow', body)).statusCode).toBe(403);
    setCallingPane(null);
    const wrong = await owner('POST', '/api/secret-scan/allow', { ...body, typed: 'abcdef123456' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toContain(fp);
    expect((await owner('POST', '/api/secret-scan/allow', { ...body, fingerprint: 'abcdef123456', typed: 'abcdef123456' })).statusCode).toBe(404);
    expect(secretStore(t.ctx).get(proj('delta')).allowed).toEqual([]);
    const done = await owner('POST', '/api/secret-scan/allow', body);
    expect(done.statusCode).toBe(200);
    expect(done.json().allowed).toHaveLength(1);
    // The other finding still stops the commit; the allowed one no longer does.
    const again = await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] });
    expect(again.json().action).toBe('deny');
    expect((again.json().text as string).match(/\(fingerprint [0-9a-f]{12}\)/g)).toHaveLength(1);
    expect(again.json().text).not.toContain(fp);
    // Take the allowance away and it stops again.
    expect((await owner('POST', '/api/secret-scan/unallow', { project: proj('delta'), fingerprint: fp }, { cookie: t.cookie })).statusCode).toBe(403);
    expect((await owner('POST', '/api/secret-scan/unallow', { project: proj('delta'), fingerprint: fp })).statusCode).toBe(200);
    expect((await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] })).json().text).toContain(fp);
  });

  it('two findings that share one Error inbox row (same rule, file and line): allowing one leaves the row open, and a commit holding the other keeps it open', async () => {
    const sid = session('delta2');
    const other = 'AIza' + 'SyZ1b2C3d4E5f6G7h8I9j0KlMnOpQrStUvX';
    staged(diff('t.php', [`k = "${GOOGLE}"; k2 = "${other}";`]));
    expect((await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] })).json().action).toBe('deny');
    expect(rows('delta2').map((x) => x.status)).toEqual(['open']);
    const st = (await owner('GET', `/api/secret-scan/status?project=${encodeURIComponent(proj('delta2'))}`)).json();
    expect(st.recent.length).toBe(2);
    const fps = st.recent.map((r: { fingerprint: string }) => r.fingerprint) as string[];
    // Which fingerprint is the second key's: a commit holding only it says so.
    staged(diff('t.php', [`k2 = "${other}";`]));
    const b = /\(fingerprint ([0-9a-f]{12})\)/.exec((await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] })).json().text as string)![1];
    const a = fps.find((x) => x !== b)!;
    expect(fps).toContain(b);
    expect((await owner('POST', '/api/secret-scan/allow', { project: proj('delta2'), fingerprint: a, typed: a })).statusCode).toBe(200);
    // The row still holds a finding nobody allowed: it stays open.
    expect(rows('delta2').map((x) => x.status)).toEqual(['open']);
    // A commit that holds only the other finding does not mark the shared row fixed.
    const again = await mod({ sessionId: sid, actions: [{ action: 'commit', all: false }] });
    expect(again.json().action).toBe('deny');
    expect(again.json().text).toContain(b);
    expect(rows('delta2').map((x) => x.status)).toEqual(['open']);
    // Allowing the second too: now every finding the row holds is allowed, so it is ignored.
    expect((await owner('POST', '/api/secret-scan/allow', { project: proj('delta2'), fingerprint: b, typed: b })).statusCode).toBe(200);
    expect(rows('delta2').map((x) => x.status)).toEqual(['ignored']);
  });

  it('lists key files git already tracks, by name', async () => {
    session('epsilon');
    setRunnerForTests(async () => ok('src/a.php\0.env\0certs/site.pem\0.env.example\0'));
    const r = (await owner('GET', `/api/secret-scan/tracked?project=${encodeURIComponent(proj('epsilon'))}`)).json();
    expect(r).toMatchObject({ readable: true, files: ['.env', 'certs/site.pem'], total: 2 });
    // More than the dialog lists: the first 20 by name, and the total so the dialog can say how many more there are.
    const many = Array.from({ length: 35 }, (_, i) => `app${i}/.env`);
    setRunnerForTests(async () => ok(['src/a.php', ...many].join('\0') + '\0'));
    const r2 = (await owner('GET', `/api/secret-scan/tracked?project=${encodeURIComponent(proj('epsilon'))}`)).json();
    expect(r2).toMatchObject({ readable: true, files: many.slice(0, 20), total: 35 });
    setRunnerForTests(stub);
  });

  it('refuses what it can\'t read exactly: too many actions, the bridge\'s marker, an unknown kind, a field that is not a short text, a named git folder outside the project', async () => {
    const sid = session('iota2');
    staged('');
    let ran = 0;
    setRunnerForTests(async (spec) => { ran++; return stub(spec); });
    const deny = async (actions: unknown[], re: RegExp) => {
      const r = await mod({ sessionId: sid, cwd: proj('iota2'), actions });
      expect([JSON.stringify(actions).slice(0, 80), r.statusCode, r.json().action]).toEqual([JSON.stringify(actions).slice(0, 80), 200, 'deny']);
      expect(r.json().text).toMatch(re);
    };
    await deny(Array.from({ length: 9 }, () => ({ action: 'push', all: false })), /more than 8 git commits/);
    await deny([{ action: 'commit', all: false }, { action: 'unreadable', all: false, why: 'it names git commit or git push in a way the reader could not follow' }], /could not read this git command exactly \(it names git commit/);
    await deny([{ action: 'merge', all: false }], /an action of a kind CodeWorks does not know/);
    await deny([{ action: 'push', all: false, dir: 'x'.repeat(5000) }], /its folder can't be read/);
    await deny([{ action: 'push', all: false, dir: 42 }], /its folder can't be read/);
    await deny([{ action: 'commit', all: false, index: 'a\0b' }], /its GIT_INDEX_FILE can't be read/);
    expect(ran).toBe(0); // refused before anything was read
    for (const [k, v] of [['gitDir', '/etc'], ['workTree', '..'], ['commonDir', '/nowhere/at/all']]) {
      const r = await mod({ sessionId: sid, cwd: proj('iota2'), actions: [{ action: 'push', all: false, [k]: v }] });
      expect([k, r.json().action]).toEqual([k, 'deny']);
      expect(r.json().text).toMatch(/could not read what this git push would send out: the (git folder|work tree|common git folder) it names/);
    }
    // A diff whose file header can't be read is refused, not scanned under a guessed name.
    staged('diff --git a/x b/x\n--- a/x\n+++ w/x\n@@ -0,0 +1 @@\n+hello\n');
    const u = await mod({ sessionId: sid, cwd: proj('iota2'), actions: [{ action: 'commit', all: false }] });
    expect(u.json()).toMatchObject({ action: 'deny', text: expect.stringMatching(/git wrote file headers? it could not read/) });
    setRunnerForTests(stub);
  });

  it('reads git where the command runs it: the session folder, a folder under the project, never one outside it (fail shut)', async () => {
    const sid = session('iota');
    fs.mkdirSync(path.join(proj('iota'), 'sub'), { recursive: true });
    staged(diff('a.php', [`k = "${GOOGLE}"`]));
    const seen: string[] = [];
    setRunnerForTests(async (spec) => { seen.push(spec.command); return stub(spec); });
    const inside = await mod({ sessionId: sid, cwd: proj('iota'), actions: [{ action: 'commit', all: true, dir: 'sub' }] });
    expect(inside.json().action).toBe('deny');
    expect(seen[0]).toContain(`'-C' '${proj('iota')}'`); // no repository in sub: the nearest .git is the project's
    for (const dir of ['/etc', '..', '../iota-other', path.join(os.tmpdir())]) {
      const r = await mod({ sessionId: sid, cwd: proj('iota'), actions: [{ action: 'push', all: false, dir }] });
      expect([dir, r.json().action]).toEqual([dir, 'deny']);
      expect(r.json().text).toMatch(/could not read what this git push would send out: (it is not inside this project|that folder does not exist)/);
    }
    // A session folder outside the project (cd'd away) is refused the same way.
    const away = await mod({ sessionId: sid, cwd: '/etc', actions: [{ action: 'push', all: false, dir: '' }] });
    expect(away.json().action).toBe('deny');
    setRunnerForTests(stub);
  });

  it('answers go, with a note and without reading, for a project CodeWorks keeps out of its lists', async () => {
    const locked = path.join(root, '.ssh');
    fs.mkdirSync(path.join(locked, '.git'), { recursive: true });
    const id = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: '.ssh', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: locked } });
    const v = t.ctx.sessions.get(id)!;
    v.taskFile = path.join(locked, '.codeworks', `task-${id.slice(0, 8)}.md`);
    v.tmux = 'cw-ssh-1';
    v.status = 'idle';
    let ran = 0;
    setRunnerForTests(async (spec) => { ran++; return stub(spec); });
    staged(diff('a.php', [`k = "${GOOGLE}"`]));
    const r = (await mod({ sessionId: id, actions: [{ action: 'commit', all: true }] })).json();
    expect(r.action).toBe('go');
    expect(r.note).toMatch(/^(not scanned: holds logins or keys|not a project session)$/);
    expect(ran).toBe(0);
    setRunnerForTests(stub);
  });

  it('a row points at the file in the repository git read: a nested repository below the project', async () => {
    const sid = session('nu');
    fs.mkdirSync(path.join(proj('nu'), 'app', '.git'), { recursive: true });
    const inner = diff('config.php', [`k = "${GOOGLE}"`]);
    setRunnerForTests(async (spec) => ok(spec.command.includes("'ls-files'") ? '' : spec.command.includes(`'-C' '${path.join(proj('nu'), 'app')}'`) ? inner : ''));
    try {
      expect((await mod({ sessionId: sid, cwd: proj('nu'), actions: [{ action: 'commit', all: false, dir: 'app' }] })).json().action).toBe('deny');
      expect(rows('nu').map((x) => x.file)).toEqual([path.join(proj('nu'), 'app', 'config.php')]);
    } finally { setRunnerForTests(stub); }
  });

  it('a clean commit in one repository leaves open the rows of another repository of the project (a nested one) alone', async () => {
    const sid = session('xi');
    fs.mkdirSync(path.join(proj('xi'), 'app', '.git'), { recursive: true });
    const inner = diff('config.php', [`k = "${GOOGLE}"`]);
    const appDir = `'-C' '${path.join(proj('xi'), 'app')}'`;
    let appText = inner;
    setRunnerForTests(async (spec) => ok(spec.command.includes("'ls-files'") ? '' : spec.command.includes(appDir) ? appText : ''));
    try {
      expect((await mod({ sessionId: sid, cwd: proj('xi'), actions: [{ action: 'commit', all: false, dir: 'app' }] })).json().action).toBe('deny');
      expect(rows('xi').map((x) => x.status)).toEqual(['open']);
      // A clean commit in the project's own folder did not read the nested repository: its row stays open.
      expect((await mod({ sessionId: sid, cwd: proj('xi'), actions: [{ action: 'commit', all: false }] })).json()).toEqual({ action: 'go' });
      expect(rows('xi').map((x) => x.status)).toEqual(['open']);
      // A clean commit in the nested repository itself does fix it.
      appText = '';
      expect((await mod({ sessionId: sid, cwd: proj('xi'), actions: [{ action: 'commit', all: false, dir: 'app' }] })).json()).toEqual({ action: 'go' });
      expect(rows('xi').map((x) => x.status)).toEqual(['fixed']);
    } finally { setRunnerForTests(stub); }
  });

  it('an Allow in one project leaves the same fingerprint in another project alone', async () => {
    const a = session('kappa');
    const b = session('lambda');
    staged(diff('same.php', [`k = "${GOOGLE}"`]));
    expect((await mod({ sessionId: a, actions: [{ action: 'commit', all: false }] })).json().action).toBe('deny');
    expect((await mod({ sessionId: b, actions: [{ action: 'commit', all: false }] })).json().action).toBe('deny');
    const fp = (await owner('GET', `/api/secret-scan/status?project=${encodeURIComponent(proj('kappa'))}`)).json().recent[0].fingerprint as string;
    expect((await owner('POST', '/api/secret-scan/allow', { project: proj('kappa'), fingerprint: fp, typed: fp })).statusCode).toBe(200);
    expect(rows('kappa').map((x) => x.status)).toEqual(['ignored']);
    expect(rows('lambda').map((x) => x.status)).toEqual(['open']);
  });

  describe.skipIf(!GIT_HERE)('through the route with real git', () => {
    /** A session in a real repository (one clean commit). */
    function realSession(project: string): string {
      const dir = proj(project);
      fs.mkdirSync(dir, { recursive: true });
      const g = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd: dir, encoding: 'utf8' });
      g('init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(dir, 'ok.php'), '<?php echo 1;\n');
      g('add', 'ok.php');
      g('commit', '-q', '-m', 'first');
      return session(project);
    }
    const act = (a: Record<string, unknown>) => ({ all: false, stages: false, ...a });
    beforeEach(() => setRunnerForTests(undefined));
    afterEach(() => setRunnerForTests(stub));

    it('2. a cd that did not last (a subshell) never hides the session folder: it is always read too', async () => {
      const sid = realSession('mu');
      // The session's folder holds a staged key; the folder the command seemed to be in is a clean repository of its own.
      fs.mkdirSync(path.join(proj('mu'), 'sub'));
      const g = (cwd: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd, encoding: 'utf8' });
      g(path.join(proj('mu'), 'sub'), 'init', '-q', '-b', 'main');
      fs.writeFileSync(path.join(proj('mu'), 'cfg.php'), `<?php\n$k = "${GOOGLE}";\n`);
      g(proj('mu'), 'add', 'cfg.php');
      const r = await mod({ sessionId: sid, cwd: proj('mu'), actions: [act({ action: 'commit', dir: 'sub' })] });
      expect(r.json().action).toBe('deny');
      expect(r.json().text).toMatch(/a Google API key in "cfg\.php", line 2/);
    });

    it('a session in a recorded own copy is scanned in its copy; one in a copy whose record or checkout is wrong is refused; a plain session outside every project still goes', async () => {
      const sid0 = realSession('pi');
      const project = fs.realpathSync(proj('pi'));
      const copiesDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecreal-cp-')));
      setCopiesRoot(copiesDir);
      const g = (cwd: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd, encoding: 'utf8' });
      try {
        const copy = path.join(copiesDir, projectKey(project), 'copy-1');
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        expect(g(project, 'worktree', 'add', '-q', '-b', 'cw/copy-1', copy).status).toBe(0);
        const rec: OwnCopy = { name: 'copy-1', path: fs.realpathSync(copy), project, branch: 'cw/copy-1', base: 'x', from: 'main', at: Date.now() };
        saveRecords(t.ctx.kv, { [rec.path]: rec });
        // The session lives in the copy (its checklist is in the copy's .codeworks).
        const id = crypto.randomUUID();
        t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'pi', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: rec.path } });
        const v = t.ctx.sessions.get(id)!;
        v.taskFile = path.join(rec.path, '.codeworks', `task-${id.slice(0, 8)}.md`);
        v.tmux = 'cw-pi-copy';
        v.status = 'idle';
        expect(copyScope(t.ctx, id)).toMatchObject({ path: rec.path, project: 'pi', key: project, bind: [path.join(project, '.git')] });
        fs.writeFileSync(path.join(rec.path, 'cfg.php'), `<?php\n$k = "${GOOGLE}";\n`);
        g(rec.path, 'add', 'cfg.php');
        const r = await mod({ sessionId: id, cwd: rec.path, actions: [act({ action: 'commit' })] });
        expect(r.json().action).toBe('deny');
        expect(r.json().text).toMatch(/Secret scan stopped this git commit.*a Google API key in "cfg\.php", line 2/s);
        // The row is the project's own, and Allow in the project's window finds the fingerprint.
        expect(rows('pi').length).toBe(1);
        const fp = (secretStore(t.ctx).get(project).recent[0] ?? { fingerprint: '' }).fingerprint;
        expect(fp).toMatch(/^[0-9a-f]{12}$/);
        // A folder outside the copy (and the project) is refused.
        const out = await mod({ sessionId: id, cwd: rec.path, actions: [act({ action: 'push', dir: '/tmp' })] });
        expect(out.json().text).toMatch(/it is not inside this project/);
        // The copy is no longer a checkout of its project: refused, not let through.
        fs.writeFileSync(path.join(rec.path, '.git'), 'gitdir: /etc\n');
        const broken = await mod({ sessionId: id, cwd: rec.path, actions: [act({ action: 'commit' })] });
        expect(broken.json().action).toBe('deny');
        expect(broken.json().text).toMatch(/this own copy is not usable/);
        // A session that is in no project and no recorded copy still goes.
        expect((await mod({ sessionId: sid0, cwd: '/tmp', actions: [] })).json()).toEqual({ action: 'go' });
      } finally { saveRecords(t.ctx.kv, {}); fs.rmSync(copiesDir, { recursive: true, force: true }); }
      void sid0;
    });

    it('6. a GIT_INDEX_FILE or folder outside the project is refused; one inside is read', async () => {
      const sid = realSession('nu');
      const bad = await mod({ sessionId: sid, cwd: proj('nu'), actions: [act({ action: 'commit', index: '/etc/passwd' })] });
      expect(bad.json().action).toBe('deny');
      expect(bad.json().text).toMatch(/its GIT_INDEX_FILE it is not inside this project/);
      const outside = await mod({ sessionId: sid, cwd: proj('nu'), actions: [act({ action: 'push', dir: '/tmp' })] });
      expect(outside.json().text).toMatch(/it is not inside this project/);
    });

    it('an alias for a commit is read as one; an alias for something else is not', async () => {
      const sid = realSession('xi');
      const g = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd: proj('xi'), encoding: 'utf8' });
      g('config', 'alias.ci', 'commit');
      g('config', 'alias.st', 'status -s');
      fs.writeFileSync(path.join(proj('xi'), 'cfg.php'), `<?php\n$k = "${GOOGLE}";\n`);
      expect((await mod({ sessionId: sid, cwd: proj('xi'), actions: [act({ action: 'alias', name: 'st' })] })).json()).toEqual({ action: 'go' });
      // A name that is no alias in this repository (a typo, a command git doesn't ship) is scanned as both a commit and a push.
      const missing = await mod({ sessionId: sid, cwd: proj('xi'), actions: [act({ action: 'alias', name: 'nosuchalias' })] });
      expect(missing.json().action).toBe('deny');
      expect(missing.json().text).toMatch(/Secret scan stopped this git commit/);
      const ci = await mod({ sessionId: sid, cwd: proj('xi'), actions: [act({ action: 'alias', name: 'ci' })] });
      expect(ci.json().action).toBe('deny');
      expect(ci.json().text).toMatch(/Secret scan stopped this git commit/);
    });
  });

  it('turning it off stops the check at once', async () => {
    expect((await setFeature(app, t, 'secret-scan', false)).statusCode).toBe(200);
    expect((await mod({ sessionId: session('zeta'), actions: [{ action: 'commit', all: false }] })).statusCode).toBe(404);
    expect((await setFeature(app, t, 'secret-scan', true)).statusCode).toBe(200);
  });

  it('keeps the findings of the last 30 stops, so every finding of a big stop can be allowed', () => {
    const s = secretStore(t.ctx);
    const fpOf = (stop: number, i: number) => (stop * 1000 + i).toString(16).padStart(12, '0');
    const stop = (n: number, count: number) => s.noteBlocked(proj('omicron'), Array.from({ length: count }, (_x, i) => ({ fingerprint: fpOf(n, i), rule: 'x', title: 'x', file: 'f', line: i + 1, action: 'commit' as const, at: n })));
    // One stop with as many findings as one action can report: all are kept.
    stop(1, MAX_FINDINGS);
    expect(s.get(proj('omicron')).recent.map((r) => r.fingerprint)).toEqual(Array.from({ length: MAX_FINDINGS }, (_x, i) => fpOf(1, i)));
    // A second stop does not push out the first one's findings.
    stop(2, 3);
    const fps = new Set(s.get(proj('omicron')).recent.map((r) => r.fingerprint));
    expect(fps.has(fpOf(1, 0))).toBe(true);
    expect(fps.has(fpOf(2, 2))).toBe(true);
    // Past 30 stops, the oldest stop goes.
    for (let n = 3; n <= 31; n++) stop(n, 1);
    const left = new Set(s.get(proj('omicron')).recent.map((r) => r.at));
    expect(left.has(1)).toBe(false);
    expect(left.size).toBe(30);
    s.erase(proj('omicron'));
  });

  it('keeps its allow list per project and erases it with the project', () => {
    const s = secretStore(t.ctx);
    s.noteBlocked(proj('eta'), [{ fingerprint: 'aaaaaaaaaaaa', rule: 'x', title: 'x', file: 'f', line: 1, action: 'commit', at: 1 }]);
    expect(s.allow(proj('eta'), { fingerprint: 'aaaaaaaaaaaa', rule: 'x', file: 'f', at: 2 })).toBe(true);
    expect(s.allow(proj('eta'), { fingerprint: 'aaaaaaaaaaaa', rule: 'x', file: 'f', at: 2 })).toBe(false);
    expect(s.allowedSet(proj('eta'))).toEqual(new Set(['aaaaaaaaaaaa']));
    s.erase(proj('eta'));
    expect(s.get(proj('eta'))).toEqual({ recent: [], allowed: [] });
    expect(s.key().length).toBe(32);
    expect(s.key().equals(s.key())).toBe(true);
  });
});

// A real repository and the real sandbox, when both are here: each way a secret could get out, and the reads that must see it.
const GIT_HERE = hasSandbox() && spawnSync('git', ['--version']).status === 0;
describe.skipIf(!GIT_HERE)('real git: every way out is read', () => {
  let root: string;
  let n = 0;
  const git = (dir: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
  /** A fresh repository with one clean commit, inside the root. */
  const repo = (): string => {
    const dir = path.join(root, `r${++n}`);
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'ok.php'), '<?php echo 1;\n');
    git(dir, 'add', 'ok.php');
    git(dir, 'commit', '-q', '-m', 'first');
    return dir;
  };
  const found = async (dir: string, action: 'commit' | 'push', at = dir): Promise<string[]> => {
    const d = await diffFor(fs.realpathSync(root), fs.realpathSync(at), action);
    if (d.kind !== 'diff') throw new Error(`${d.kind}: ${'why' in d ? d.why : ''}`);
    return scanDiff(d.text, KEY).findings.map((f) => `${f.rule}:${f.file}`);
  };
  const cfg = `<?php\n$k = "${GOOGLE}";\n`;
  beforeAll(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecreal-'))); });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('1. a file not yet added (git add . && git commit): untracked, and changed-but-unstaged, are read; the real index is untouched', async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'cfg.php'), cfg);
    fs.writeFileSync(path.join(dir, 'ok.php'), `<?php\n$old = "${AWS}";\n`);
    expect((await found(dir, 'commit')).sort()).toEqual(['aws-access-key:ok.php', 'google-api-key:cfg.php']);
    expect(git(dir, 'diff', '--cached', '--name-only').stdout).toBe('');
    expect(git(dir, 'status', '--porcelain').stdout).toContain('?? cfg.php');
  });

  it('1b. an ignored file is not read, and a clean tree finds nothing', async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, '.gitignore'), 'secret.php\n');
    fs.writeFileSync(path.join(dir, 'secret.php'), cfg);
    git(dir, 'add', '.gitignore');
    expect(await found(dir, 'commit')).toEqual([]);
  });

  it('2. a push reads every local branch and tag no remote has, not only the current branch', async () => {
    const dir = repo();
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'feature');
    fs.writeFileSync(path.join(dir, 'cfg.php'), cfg);
    git(dir, 'add', 'cfg.php');
    git(dir, 'commit', '-q', '-m', 'key');
    git(dir, 'checkout', '-q', 'main');
    expect(await found(dir, 'push')).toEqual(['google-api-key:cfg.php']); // HEAD is main; the key is on feature
    git(dir, 'update-ref', 'refs/remotes/origin/feature', 'feature');
    expect(await found(dir, 'push')).toEqual([]); // a remote has it now
  });

  it('3. a key buried under 250 later commits is still found (no commit limit)', async () => {
    const dir = repo();
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(dir, 'cfg.php'), cfg);
    git(dir, 'add', 'cfg.php');
    git(dir, 'commit', '-q', '-m', 'key');
    for (let i = 0; i < 250; i++) git(dir, 'commit', '-q', '--allow-empty', '-m', `c${i}`);
    expect(await found(dir, 'push')).toEqual(['google-api-key:cfg.php']);
  }, 120_000);

  it('4. binary key files are found by name, staged, untracked, and in unpushed commits', async () => {
    const dir = repo();
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(dir, 'site.p12'), Buffer.from([0, 1, 2, 0, 255, 0, 7]));
    fs.writeFileSync(path.join(dir, 'upload.jks'), Buffer.from([0, 9, 9, 0]));
    git(dir, 'add', 'site.p12');
    expect((await found(dir, 'commit')).sort()).toEqual(['key-file:site.p12', 'key-file:upload.jks']);
    git(dir, 'commit', '-q', '-m', 'bin');
    expect(await found(dir, 'push')).toEqual(['key-file:site.p12']);
  });

  it('5. names with non-ASCII letters, quotes and spaces are read under their own name; a name that cannot be read is still scanned', async () => {
    const dir = repo();
    const names = ['café-config.php', 'we"ird name.php', 'tab\there.php'];
    for (const nm of names) fs.writeFileSync(path.join(dir, nm), cfg);
    git(dir, 'add', '.');
    const f = (await found(dir, 'commit')).sort();
    expect(f).toEqual(['google-api-key:café-config.php', 'google-api-key:tab\there.php', 'google-api-key:we"ird name.php'].sort());
    // A header whose name is damaged is scanned under a placeholder, never skipped.
    const damaged = scanDiff(`diff --git a/x b/y\nnew file mode 100644\n--- /dev/null\n+++ "b/bad\\q"\n@@ -0,0 +1 @@\n+k = "${GOOGLE}"\n`, KEY).findings;
    expect(damaged.map((x) => x.file)).toEqual([UNREADABLE_NAME]);
  });

  it('8. a linked worktree inside the project (an own copy) is read in its own folder, not the main one; a worktree outside the project fails shut', async () => {
    const dir = repo();
    const copy = path.join(dir, '.worktrees', 'w');
    expect(git(dir, 'worktree', 'add', '-q', '-b', 'cw/w', copy).status).toBe(0);
    fs.writeFileSync(path.join(copy, 'cfg.php'), cfg);
    git(copy, 'add', 'cfg.php');
    expect(await found(dir, 'commit', copy)).toEqual(['google-api-key:cfg.php']);
    expect(await found(dir, 'commit', dir)).toEqual([]); // the main folder has nothing
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecreal-o-')));
    try {
      expect(git(dir, 'worktree', 'add', '-q', '-b', 'cw/o', path.join(outside, 'o')).status).toBe(0);
      expect(findRepo(fs.realpathSync(dir), path.join(outside, 'o'))).toBe('that folder is outside the project');
      expect(rootedIn(dir, dir, path.join(outside, 'o'))).toMatch(/^!it is not inside this project/);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it('1. a hard-linked untracked file refuses the commit in a real repository', async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'cfg.php'), cfg);
    fs.linkSync(path.join(dir, 'cfg.php'), path.join(dir, 'cfg2.php'));
    const d = await diffFor(fs.realpathSync(root), fs.realpathSync(dir), 'commit');
    expect(d).toMatchObject({ kind: 'failed', why: expect.stringMatching(/could not be read \(a file with more than one hard link/) });
  });

  it('3. a 5 MB untracked file blocks a commit that stages first, not a plain commit of staged work; the rest is still read', async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'dump.sql'), Buffer.alloc(5 * 1024 * 1024, 97));
    fs.writeFileSync(path.join(dir, 'cfg.php'), cfg);
    git(dir, 'add', 'cfg.php');
    const R = fs.realpathSync(root), D = fs.realpathSync(dir);
    expect(await diffFor(R, D, 'commit', undefined, undefined, { stages: true })).toMatchObject({ kind: 'failed', why: expect.stringMatching(/"dump\.sql" is an untracked file over 4 MB/) });
    const lax = await diffFor(R, D, 'commit', undefined, undefined, { stages: false });
    expect(lax).toMatchObject({ kind: 'diff', skipped: ['dump.sql'] });
    if (lax.kind === 'diff') expect(scanDiff(lax.text, KEY).findings.map((f) => f.file)).toEqual(['cfg.php']);
  });

  it('6. a GIT_INDEX_FILE inside the project is the index the staged changes are read from', async () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'cfg.php'), cfg);
    const idx = path.join(dir, 'other-index');
    spawnSync('git', ['add', 'cfg.php'], { cwd: dir, env: { ...process.env, GIT_INDEX_FILE: idx } });
    const R = fs.realpathSync(root), D = fs.realpathSync(dir);
    const read = async (index?: string) => { const d = await diffFor(R, D, 'commit', undefined, undefined, { stages: false, index }); return d.kind === 'diff' ? scanDiff(d.text, KEY).findings.length : -1; };
    expect(await read(fs.realpathSync(idx))).toBeGreaterThanOrEqual(1);
    expect(rootedFile(D, D, 'other-index')).toBe(path.join(D, 'other-index'));
    expect(rootedFile(D, D, '/etc/passwd')).toMatch(/^!it is not inside this project/);
    expect(rootedFile(D, D, '../x')).toMatch(/^!it is not inside this project/);
  });

  it('aliases are looked up in the repository: an alias for a commit or a shell command is found, a plain name is not', async () => {
    const dir = repo();
    git(dir, 'config', 'alias.ci', 'commit');
    git(dir, 'config', 'alias.sh', '!git push');
    git(dir, 'config', 'alias.st', 'status -s');
    const R = fs.realpathSync(root), D = fs.realpathSync(dir);
    expect(await aliasValue(R, D, 'ci')).toBe('commit');
    expect(await aliasValue(R, D, 'sh')).toBe('!git push');
    expect(await aliasValue(R, D, 'st')).toBe('status -s');
    expect(await aliasValue(R, D, 'nope')).toBe('');
  });

  it('8c. an own copy outside the project is read in its own folder with the project\'s .git bound read-only; without the bind, or bound to another project\'s .git, it fails shut', async () => {
    const dir = repo();
    const copiesDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecreal-c-')));
    try {
      const copy = path.join(copiesDir, 'key', 'copy-1');
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      expect(git(dir, 'worktree', 'add', '-q', '-b', 'cw/copy-1', copy).status).toBe(0);
      fs.writeFileSync(path.join(copy, 'cfg.php'), cfg);
      git(copy, 'add', 'cfg.php');
      const bind = [path.join(fs.realpathSync(dir), '.git')];
      const d = await diffFor(fs.realpathSync(copy), fs.realpathSync(copy), 'commit', undefined, undefined, { stages: false, bind });
      expect(d.kind).toBe('diff');
      if (d.kind === 'diff') expect(scanDiff(d.text, KEY).findings.map((f) => `${f.rule}:${f.file}`)).toEqual(['google-api-key:cfg.php']);
      // A push from the copy reads the branches the project's .git holds.
      const p = await diffFor(fs.realpathSync(copy), fs.realpathSync(copy), 'push', undefined, undefined, { bind });
      expect(p.kind).toBe('diff');
      expect(await diffFor(fs.realpathSync(copy), fs.realpathSync(copy), 'commit')).toMatchObject({ kind: 'failed', why: expect.stringMatching(/git folder is outside the project/) });
      const other = repo();
      expect(await diffFor(fs.realpathSync(copy), fs.realpathSync(copy), 'commit', undefined, undefined, { bind: [path.join(fs.realpathSync(other), '.git')] })).toMatchObject({ kind: 'failed' });
    } finally { fs.rmSync(copiesDir, { recursive: true, force: true }); }
  });

  it('8b. rootedIn accepts the session folder and folders under the project, and refuses anything else', () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, 'sub'));
    expect(rootedIn(dir, dir, '')).toBe(dir);
    expect(rootedIn(dir, dir, 'sub')).toBe(path.join(dir, 'sub'));
    expect(rootedIn(dir, path.join(dir, 'sub'), '..')).toBe(dir);
    expect(rootedIn(dir, dir, '..')).toMatch(/^!it is not inside this project/);
    expect(rootedIn(dir, dir, '/etc')).toMatch(/^!it is not inside this project/);
    expect(rootedIn(dir, dir, 'nope')).toMatch(/^!that folder does not exist/);
    expect(rootedIn(dir, '/etc', '')).toMatch(/^!it is not inside this project/);
  });

  it('a file .gitattributes calls binary, and one with a NUL byte, are read as text: staged and in unpushed commits', async () => {
    const dir = repo();
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.php binary\n');
    fs.writeFileSync(path.join(dir, 'cfg.php'), cfg);
    fs.writeFileSync(path.join(dir, 'blob.dat'), Buffer.concat([Buffer.from([0, 0, 1]), Buffer.from(`\n$k = "${AWS}";\n`)]));
    git(dir, 'add', '.');
    expect((await found(dir, 'commit')).sort()).toEqual(['aws-access-key:blob.dat', 'google-api-key:cfg.php']);
    git(dir, 'commit', '-q', '-m', 'bin');
    expect((await found(dir, 'push')).sort()).toEqual(['aws-access-key:blob.dat', 'google-api-key:cfg.php']);
  });

  it('a repository config that changes the diff prefixes can\'t rename a file (to a lockfile\'s name, to skip it)', async () => {
    const dir = repo();
    git(dir, 'config', 'diff.noprefix', 'true');
    git(dir, 'config', 'diff.dstPrefix', 'b/go.sum\t');
    git(dir, 'config', 'diff.mnemonicPrefix', 'true');
    fs.writeFileSync(path.join(dir, 'cfg.php'), cfg);
    git(dir, 'add', 'cfg.php');
    expect(await found(dir, 'commit')).toEqual(['google-api-key:cfg.php']);
  });

  it('a push reads a commit only a detached HEAD holds, and a type change (a link that became a file)', async () => {
    const dir = repo();
    fs.symlinkSync('ok.php', path.join(dir, 'conf.php'));
    git(dir, 'add', 'conf.php');
    git(dir, 'commit', '-q', '-m', 'link');
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.rmSync(path.join(dir, 'conf.php'));
    fs.writeFileSync(path.join(dir, 'conf.php'), cfg);
    expect(await found(dir, 'commit')).toEqual(['google-api-key:conf.php']);
    git(dir, 'checkout', '-q', '--detach');
    git(dir, 'add', 'conf.php');
    git(dir, 'commit', '-q', '-m', 'detached');
    expect(await found(dir, 'push')).toEqual(['google-api-key:conf.php']);
  });

  it('a git folder the command names is the one read (git says which), inside the project; outside it fails shut', async () => {
    const dir = repo();
    // A second repository whose git folder sits apart from its work tree, both inside the project.
    const work = path.join(dir, 'w');
    const gdir = path.join(dir, 'store.git');
    fs.mkdirSync(work);
    expect(spawnSync('git', ['init', '-q', '--separate-git-dir', gdir, work]).status).toBe(0);
    fs.rmSync(path.join(work, '.git'));
    fs.writeFileSync(path.join(work, 'cfg.php'), cfg);
    const R = fs.realpathSync(root);
    const named = { gitDir: fs.realpathSync(gdir), workTree: fs.realpathSync(work) };
    const d = await diffFor(R, fs.realpathSync(dir), 'commit', undefined, undefined, { stages: true, named });
    expect(d.kind).toBe('diff');
    if (d.kind === 'diff') expect(scanDiff(d.text, KEY).findings.map((f) => `${f.rule}:${f.file}`)).toEqual(['google-api-key:cfg.php']);
    // The same folders read from a project root that doesn't hold them: refused.
    expect(await diffFor(fs.realpathSync(dir) + '/w', fs.realpathSync(work), 'commit', undefined, undefined, { named })).toMatchObject({ kind: 'failed' });
  });
});
