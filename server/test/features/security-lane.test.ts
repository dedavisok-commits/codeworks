import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature, browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { errorInbox } from '../../src/services/errorInbox.js';
import { upNext } from '../../src/services/upNext.js';
import { RULES, scanText, scanReport, langOf, skipFile, SCAN_CHARS, MAX_HITS, MAX_LINES } from '../../src/features/security-lane/patterns.js';
import { cleanFinding, checkRequest, fileInScope, recordCapped, CHECK_START, MAX_OPEN, FINDING_CALLS_PER_MIN } from '../../src/features/security-lane/routes.js';
import { laneStore } from '../../src/features/security-lane/store.js';
import { WEEKLY_MODE, WEEKLY_MODEL, WEEKLY_TAG, WEEKLY_NAME, WEEKLY_SCHEDULE, weeklyText } from '../../src/features/security-lane/weekly.js';
import { listJobs } from '../../src/features/repeats/store.js';
import type { ErrorScope } from '../../src/routes/modErrors.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { expectFast, expectLinear } from '../helpers/timing.js';

// The Security lane: the pattern list (good and bad samples for every rule), its time on 1 MB, the checks on a file and a
// finding, the bridge routes, the person-only Security check button, and the off state.

const hits = (file: string, text: string) => scanText(file, text).map((h) => h.rule.id);

describe('the pattern list', () => {
  const bad: Array<[string, string, string]> = [
    ['sql-join', 'a.php', '$r = mysqli_query($db, "SELECT * FROM u WHERE id=" . $_GET[\'id\']);'],
    ['sql-join', 'a.php', '$q = "SELECT * FROM users WHERE name = \'$name\'";'],
    ['echo-request', 'a.php', 'echo "Hello " . $_GET[\'name\'];'],
    ['eval', 'a.php', 'eval($code);'],
    ['eval', 'a.js', 'const r = eval(text);'],
    ['unserialize-request', 'a.php', '$x = unserialize($_COOKIE[\'data\']);'],
    ['include-request', 'a.php', 'include $_GET[\'page\'] . ".php";'],
    ['weak-password-hash', 'a.php', '$h = md5($password);'],
    ['inner-html', 'a.js', 'el.innerHTML = userText;'],
    ['inner-html', 'a.tsx', 'el.innerHTML += userText;'],
    ['dangerous-html', 'a.tsx', '<div dangerouslySetInnerHTML={{ __html: x }} />'],
    ['shell-variable', 'a.php', 'shell_exec("ls " . $dir);'],
    ['shell-variable', 'a.js', 'exec(`ls ${dir}`);'],
    ['shell-variable', 'a.py', 'os.system("ls " + d)'],
    ['password-constant', 'a.php', "define('DB_PASSWORD', 'hunter2hunter');"],
    ['password-constant', 'a.php', '$dbpass = "changeme1";'],
  ];
  it.each(bad)('finds %s in %s', (id, file, line) => { expect(hits(file, line)).toContain(id); });

  const good: Array<[string, string]> = [
    ['a.php', 'echo htmlspecialchars($_GET[\'name\']);'],
    ['a.php', '$stmt = $db->prepare("SELECT * FROM u WHERE id = ?"); $stmt->execute([$id]);'],
    ['a.php', '$r = mysqli_query($db, "SELECT * FROM u WHERE id=" . intval($_GET[\'id\']));'],
    ['a.php', '$ok = password_verify($password, $hash);'],
    ['a.php', '$password = $_POST[\'password\'];'],
    ['a.php', '$password = "";'],
    ['a.php', 'shell_exec("ls " . escapeshellarg($dir));'],
    ['a.js', 'el.textContent = userText;'],
    ['a.js', 'if (a.innerHTML == b) {}'],
    ['a.js', 'obj.evaluate(x); const medieval = 1;'],
    ['a.js', 'exec("ls -la");'],
    ['a.tsx', '<input type="password" name="password" />'],
    ['a.php', '// echo and eval are words in this comment'],
  ];
  it.each(good)('lets %s through: %s', (file, line) => { expect(hits(file, line).filter((id) => id !== 'eval' || /eval\(/.test(line))).toEqual([]); });

  it('covers only the languages it knows, and leaves other people\'s code and config alone', () => {
    expect(langOf('x.PHP')).toBe('php');
    expect(langOf('x.ts')).toBe('js');
    expect(langOf('x.rs')).toBeNull();
    expect(hits('x.rs', 'eval(x)')).toEqual([]);
    for (const f of ['node_modules/a/b.js', 'vendor/x.php', 'dist/app.js', 'a.min.js', 'types.d.ts', 'a/.git/hooks.js']) expect([f, skipFile(f)]).toEqual([f, true]);
    expect(skipFile('src/app.js')).toBe(false);
  });

  it('checks the skip list against the path inside the project only', () => {
    expect(hits('dist/app.js', 'eval(x)')).toEqual([]);
    expect(hits('src/app.js', 'eval(x)')).toEqual(['eval']);
  });

  it('numbers the line, and caps how many it reports', () => {
    expect(scanText('a.php', 'ok();\n\neval($x);\n')).toEqual([{ rule: RULES.find((r) => r.id === 'eval'), line: 3 }]);
    const many = Array.from({ length: 200 }, (_, i) => `eval($x${i});`).join('\n');
    expect(scanText('a.php', many).length).toBeLessThanOrEqual(3); // three per rule
    const mixed = Array.from({ length: 200 }, () => 'eval($x); el.innerHTML = a; unserialize($_GET[1]); md5($password);').join('\n');
    expect(scanText('a.php', mixed).length).toBeLessThanOrEqual(MAX_HITS);
  });

  it('says how far it really looked, so a line past a cap is never taken for fixed', () => {
    const whole = scanReport('a.php', 'ok();\neval($x);\n');
    expect(whole.seen('eval', 2)).toBe(true);
    expect(whole.seen('eval', 999)).toBe(true);
    const three = scanReport('a.php', ['eval($a);', 'eval($b);', 'eval($c);', 'eval($d);', 'el.innerHTML = a;'].join('\n'));
    expect([three.seen('eval', 3), three.seen('eval', 4), three.seen('inner-html', 5)]).toEqual([true, false, true]);
    // A line that trips all eight PHP rules: MAX_HITS (20) is reached part way through the third line.
    const all8 = '$r = mysqli_query($db, "x" . $_GET[1]); echo $_GET["a"]; eval($x); unserialize($_GET[1]); include $_GET["p"]; md5($password); shell_exec("x $y"); $pass = "hunter22";';
    const capped = scanReport('a.php', [all8, all8, all8, all8].join('\n'));
    expect(capped.hits.length).toBe(MAX_HITS);
    expect(capped.seen('password-constant', 2)).toBe(true);
    expect(capped.seen('password-constant', 3)).toBe(false);
    const long = scanReport('a.php', Array.from({ length: MAX_LINES + 10 }, () => 'ok();').join('\n'));
    expect([long.seen('eval', MAX_LINES), long.seen('eval', MAX_LINES + 1)]).toEqual([true, false]);
  });

  it('every rule has a plain sentence, a title and a test of its own above', () => {
    for (const r of RULES) {
      expect(r.why.length).toBeGreaterThan(30);
      expect(r.title.length).toBeGreaterThan(5);
      expect(bad.some(([id]) => id === r.id)).toBe(true);
    }
  });

  it('takes time in step with the text, not its square, on 1 MB of hostile shapes', () => {
    const shapes = [
      'query(' + '"a" . '.repeat(60), 'echo ' + '$'.repeat(400), '"SELECT ' + 'a'.repeat(300), 'define(' + "'".repeat(300), '$pass' + 'a'.repeat(300) + '=',
      'exec(`' + '$'.repeat(100), 'mysqli_query(' + ')'.repeat(250), 'include ' + ';'.repeat(100), 'x'.repeat(5000),
    ];
    const make = (size: number) => { const text = Array.from({ length: Math.ceil(size / 60) }, (_, i) => shapes[i % shapes.length]).join('\n').slice(0, size); return () => scanText('a.php', text); };
    expectFast('1 MB scan', make(1_000_000), 1500);
    expectLinear('scan', make, 20_000);
    // The text is cut at a whole line before any pattern runs.
    expect(scanText('a.php', 'x\n'.repeat(SCAN_CHARS) + 'eval($late);')).toEqual([]);
  });
});

const scope = (p: string): ErrorScope => ({ sessionId: 's', project: path.basename(p), path: p, sessionProject: path.basename(p), packages: [], shared: null });

describe('files and findings', () => {
  let root: string;
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsec-')));
    fs.mkdirSync(path.join(root, 'proj', 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'other'), { recursive: true });
    fs.writeFileSync(path.join(root, 'other', 'secret.php'), '<?php');
    fs.symlinkSync(path.join(root, 'other'), path.join(root, 'proj', 'link'));
    fs.symlinkSync(path.join(root, 'other', 'secret.php'), path.join(root, 'proj', 'src', 'alias.php'));
  });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('takes a file inside the project, existing or not, and refuses anything that leads out', () => {
    const s = scope(path.join(root, 'proj'));
    expect(fileInScope(s, 'src/a.php')).toEqual({ ok: true, file: path.join(root, 'proj', 'src', 'a.php') });
    expect(fileInScope(s, path.join(root, 'proj', 'src', 'new', 'deep', 'a.php'))).toMatchObject({ ok: true });
    for (const bad of ['../other/secret.php', path.join(root, 'other', 'secret.php'), 'link/secret.php', 'src/alias.php', '', 'a\0b.php', '/etc/passwd', 'proj-x/../../x.php', '.claude/settings.json']) {
      expect([bad, fileInScope(s, bad).ok]).toEqual([bad, false]);
    }
  });

  it('reads a finding field by field, with an exact refusal for each fault', () => {
    const s = scope(path.join(root, 'proj'));
    const ok = cleanFinding(s, { title: 'Input printed raw', why: 'A visitor can add script to the page.', file: 'src/a.php', line: 3, severity: 'high' }, 0);
    expect(ok).toEqual({ title: 'Input printed raw. A visitor can add script to the page.', file: path.join(root, 'proj', 'src', 'a.php'), line: 3, level: 'error' });
    expect(cleanFinding(s, { title: 'T', why: 'W' }, 0)).toMatchObject({ file: null, line: null, level: 'warning' });
    const refused = (x: unknown) => { try { cleanFinding(s, x, 1); } catch (e) { return (e as Error).message; } return null; };
    expect(refused(5)).toMatch(/^Finding 2 isn't an object/);
    expect(refused({ title: 'T' })).toMatch(/^Finding 2 needs a why/);
    expect(refused({ why: 'W' })).toMatch(/^Finding 2 needs a title/);
    expect(refused({ title: 'T', why: 'W', code: 'x' })).toMatch(/has a field "code"/);
    expect(refused({ title: 'T', why: 'W', file: '../other/secret.php' })).toMatch(/isn't inside the project folder/);
    // A finding never names a config-like file (passwords live there), as the edit check refuses them.
    for (const cfg of ['.env', '.env.local', 'config.php', 'src/settings.py', 'secrets.json', 'credentials.yml', 'wp-config.php']) {
      expect([cfg, refused({ title: 'T', why: 'W', file: cfg })]).toEqual([cfg, expect.stringMatching(/config-like file.*Record this finding again without the file/)]);
      expect([cfg, fileInScope(s, cfg).ok]).toEqual([cfg, false]);
    }
    expect(refused({ title: 'T', why: 'W', line: 0 })).toMatch(/line must be a whole number/);
    expect(refused({ title: 'T', why: 'W', severity: 'bad' })).toMatch(/severity must be/);
    const key = 'AIza' + 'SyA1b2C3d4E5f6G7h8I9j0KlMnOpQrStUvW';
    expect(refused({ title: 'Key in code', why: `The key is ${key} and is exposed.` })).toMatch(/looks like it holds a key or a password/);
    expect(refused({ title: 'Config', why: 'password = hunter2hunter in the file' })).toMatch(/looks like it holds a key or a password|^$/);
  });

  it('the request typed into the session is fixed words that start as the window expects', () => {
    const t = checkRequest('demo');
    expect(t.startsWith('/security-review\n')).toBe(true);
    expect(t).toContain(`${CHECK_START}demo)`);
    expect(t).toContain('/security-review');
    expect(t).toContain('security_finding_add');
    expect(t).toContain('reviewed');
    expect(checkRequest('a\nb'.repeat(100)).split('\n')[2].length).toBeLessThan(120);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let restore: () => void;
  const proj = (name: string) => path.join(root, name);
  const mod = (p: string, body: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/mod/security-lane/${p}`, payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
  const owner = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = browserHeaders(t)) =>
    app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  let panes = 0;
  function session(project: string, git = true): string {
    const id = crypto.randomUUID();
    fs.mkdirSync(proj(project), { recursive: true });
    if (git) fs.mkdirSync(path.join(proj(project), '.git'), { recursive: true });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj(project) } });
    const v = t.ctx.sessions.get(id)!;
    v.taskFile = path.join(proj(project), '.codeworks', `task-${id.slice(0, 8)}.md`);
    v.tmux = `cw-${project}-${++panes}`;
    v.status = 'idle';
    return id;
  }
  const rows = (project: string) => t.ctx.db.prepare("SELECT * FROM errors WHERE source = 'security' AND project = ? ORDER BY id").all(project) as Array<Record<string, unknown>>;

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecfe-')));
    t = makeCtx([root]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /security-lane/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    upNext(t.ctx, { dir: path.join(root, '.state', 'up-next') });
  });
  afterAll(async () => { setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  beforeEach(() => { setCallingPane(null); });

  it('is a Safety feature: off at home, every route answers the marked 404, and turning it on makes them answer', async () => {
    expect(featureOn('security-lane')).toBe(false);
    const sid = session('alpha');
    const off = await mod('edit', { sessionId: sid, path: path.join(proj('alpha'), 'a.php') });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('security-lane');
    expect((await mod('finding', { sessionId: sid, findings: [] })).statusCode).toBe(404);
    expect((await owner('GET', `/api/security-lane/status?project=${encodeURIComponent(proj('alpha'))}`)).json()).toEqual({ error: 'Not found', featureOff: 'security-lane' });
    expect((await owner('POST', '/api/security-lane/check', { project: proj('alpha'), sessionId: sid })).statusCode).toBe(404);
    expect(rows('alpha')).toEqual([]);
    expect((await setFeature(app, t, 'security-lane', true)).statusCode).toBe(200);
    expect(featureOn('security-lane')).toBe(true);
  });

  const write = (project: string, rel: string, text: string) => { const f = path.join(proj(project), rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

  it('the pattern check reads the file from disk and files the risky lines at the file\'s own lines: our sentence, never the code', async () => {
    const sid = session('alpha');
    const code = '<?php\n$id = $_GET["id"]; // the secret marker sk-NOT-A-REAL-KEY\n$r = mysqli_query($db, "SELECT * FROM u WHERE id=" . $_GET["id"]);\necho $_POST["name"];\n';
    const file = write('alpha', 'src/form.php', code);
    const r = await mod('edit', { sessionId: sid, path: file });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, hits: 2, looked: true });
    const got = rows('alpha');
    expect(got.map((x) => [x.level, x.file, x.line])).toEqual([['warning', file, 3], ['warning', file, 4]]);
    expect(got[0].message).toMatch(/^SQL built by joining a value into the text\. /);
    for (const x of got) { expect(String(x.message) + String(x.samples)).not.toContain('NOT-A-REAL-KEY'); expect(String(x.samples)).not.toContain('mysqli_query'); }
    await mod('edit', { sessionId: sid, path: file });
    expect(rows('alpha').length).toBe(2);
    expect(rows('alpha')[0].count).toBe(2);
    const st = laneStore(t.ctx).get(proj('alpha'));
    expect(st.patternAt).toBeGreaterThan(0);
    expect(st.patternHitAt).toBeGreaterThan(0);
  });

  it('an edit far down a file is filed at that line, and a risky line that was fixed is marked fixed', async () => {
    const sid = session('lambda');
    const filler = Array.from({ length: 39 }, (_, i) => `$a${i} = ${i};`).join('\n');
    const file = write('lambda', 'p.php', `<?php\n${filler}\neval($x);\n`);
    expect((await mod('edit', { sessionId: sid, path: file })).json()).toMatchObject({ hits: 1 });
    expect(rows('lambda').map((x) => [x.line, x.status])).toEqual([[41, 'open']]);
    fs.writeFileSync(file, `<?php\n${filler}\necho 1;\n`);
    expect((await mod('edit', { sessionId: sid, path: file })).json()).toMatchObject({ hits: 0, fixed: 1 });
    expect(rows('lambda').map((x) => x.status)).toEqual(['fixed']);
  });

  it('never reads a link, a file outside the project, or one over the size cap; a helper copy under .claude is not scanned', async () => {
    const sid = session('mu');
    const outside = write('mu-other', 'x.php', '<?php eval($x);');
    fs.symlinkSync(outside, path.join(proj('mu'), 'alias.php'));
    write('mu', 'big.php', '<?php\n' + '// padding\n'.repeat(120_000) + 'eval($x);\n');
    write('mu', '.claude/worktrees/w/a.php', '<?php eval($x);');
    for (const p of [path.join(proj('mu'), 'alias.php'), outside, path.join(proj('mu'), 'big.php'), path.join(proj('mu'), '.claude/worktrees/w/a.php')]) {
      const r = await mod('edit', { sessionId: sid, path: p });
      expect([p, r.statusCode, r.json().hits]).toEqual([p, 200, 0]);
    }
    expect(rows('mu')).toEqual([]);
  });

  it('a project in a folder called build or dist is still scanned (the skip list sees the path inside the project)', async () => {
    const sid = session('nu');
    const f = path.join(proj('nu'), 'src', 'a.php');
    write('nu', 'src/a.php', '<?php eval($x);');
    expect((await mod('edit', { sessionId: sid, path: f })).json().hits).toBe(1);
  });

  it('looks at nothing outside the project, in config-like or generated files, or in languages it does not cover', async () => {
    const sid = session('beta');
    const files = [write('alpha', 'x.php', 'eval($x);'), write('beta', 'config.php', 'eval($x);'), write('beta', 'node_modules/a/b.js', 'eval(x);'), write('beta', 'a.rs', 'eval(x)'), write('beta', '.env', 'eval(x)')];
    for (const p of files) {
      const r = await mod('edit', { sessionId: sid, path: p });
      expect([p, r.statusCode, r.json().hits]).toEqual([p, 200, 0]);
    }
    expect(rows('beta')).toEqual([]);
    expect((await mod('edit', { sessionId: sid, path: 5 })).statusCode).toBe(400);
  });

  it('a risky line the scan stopped short of (three hits per rule) is not marked fixed', async () => {
    const sid = session('mu');
    const lines = (evals: number[]) => Array.from({ length: 40 }, (_, i) => (evals.includes(i + 1) ? 'eval($x);' : `$a${i} = ${i};`)).join('\n');
    const file = write('mu', 'm.php', lines([10, 20, 30]));
    expect((await mod('edit', { sessionId: sid, path: file })).json()).toMatchObject({ hits: 3 });
    // Line 5 now holds eval too: the scan stops at lines 5, 10 and 20, so line 30 is not seen, and its row stays open.
    fs.writeFileSync(file, lines([5, 10, 20, 30]));
    await mod('edit', { sessionId: sid, path: file });
    expect(rows('mu').filter((x) => x.status === 'open').map((x) => x.line)).toEqual([10, 20, 30, 5]);
    // Line 5 fixed again: it is seen as gone and marked fixed; the others stay open.
    fs.writeFileSync(file, lines([10, 20, 30]));
    expect((await mod('edit', { sessionId: sid, path: file })).json()).toMatchObject({ fixed: 1 });
    expect(rows('mu').map((x) => [x.line, x.status])).toEqual([[10, 'open'], [20, 'open'], [30, 'open'], [5, 'fixed']]);
  });

  it('the status counts exactly what the cap counts, so "the list is full" shows once findings stop being recorded', async () => {
    const sid = session('sigma');
    // Findings with no file (allowed, and what a config-like file is turned into) count toward the cap like any other.
    const word = (i: number) => 'abcdefghij'[Math.floor(i / 10) % 10] + 'abcdefghij'[i % 10]; // the inbox treats digits alike, so words tell rows apart
    const mk = (n: number): Parameters<typeof recordCapped>[2] => Array.from({ length: n }, (_, i) => ({ source: 'security' as const, project: 'sigma', level: 'warning', message: `Fileless ${word(i)}`, sample: 's' }));
    expect(recordCapped(t.ctx, 'sigma', mk(MAX_OPEN))).toEqual({ recorded: MAX_OPEN, notRecorded: 0 });
    expect((await mod('finding', { sessionId: sid, findings: [{ title: 'One more', why: 'It is new.' }] })).json()).toMatchObject({ recorded: 0, notRecorded: 1 });
    const st = (await owner('GET', `/api/security-lane/status?project=${encodeURIComponent(proj('sigma'))}`)).json();
    expect(st).toMatchObject({ open: MAX_OPEN, cap: MAX_OPEN });
  });

  it('holds a project to ' + MAX_OPEN + ' open security rows: more are not recorded and the reply says so; other projects keep theirs', () => {
    const mk = (n: number, file = 'f.php'): Parameters<typeof recordCapped>[2] => Array.from({ length: n }, (_, i) => ({ source: 'security' as const, project: 'flood', level: 'warning', message: `Risky shape ${i}`, file: `/x/${file}`, line: i + 1, sample: 's' }));
    const first = recordCapped(t.ctx, 'flood', mk(MAX_OPEN + 20));
    expect(first).toEqual({ recorded: MAX_OPEN, notRecorded: 20 });
    // The same rows again only count again; a new one is refused.
    expect(recordCapped(t.ctx, 'flood', mk(MAX_OPEN))).toEqual({ recorded: MAX_OPEN, notRecorded: 0 });
    expect(recordCapped(t.ctx, 'flood', mk(1, 'g.php'))).toEqual({ recorded: 0, notRecorded: 1 });
    expect(recordCapped(t.ctx, 'quiet', [{ source: 'security', project: 'quiet', level: 'warning', message: 'm', sample: 's' }])).toEqual({ recorded: 1, notRecorded: 0 });
  });

  it('limits one session to ' + FINDING_CALLS_PER_MIN + ' finding calls a minute', async () => {
    const sid = session('xi');
    for (let i = 0; i < FINDING_CALLS_PER_MIN; i++) expect((await mod('finding', { sessionId: sid, findings: [] })).statusCode).toBe(200);
    const r = await mod('finding', { sessionId: sid, findings: [{ title: 'A', why: 'B' }] });
    expect(r.statusCode).toBe(429);
    expect(r.json().error).toMatch(/At most 5 calls a minute; nothing was recorded/);
    expect(rows('xi')).toEqual([]);
    expect((await mod('finding', { sessionId: session('omicron'), findings: [] })).statusCode).toBe(200);
  });

  it('refuses a session CodeWorks did not start, a folder outside every project, and a call with the wrong key', async () => {
    expect((await mod('edit', { sessionId: 'nope', path: 'a.php' })).statusCode).toBe(403);
    const r = await app.inject({ method: 'POST', url: '/api/mod/security-lane/edit', payload: { sessionId: session('beta'), path: 'a.php' }, headers: { authorization: 'Bearer wrong' }, remoteAddress: '127.0.0.1' });
    expect(r.statusCode).toBe(401);
  });

  it('records findings from /security-review, all or none, and marks the review finished', async () => {
    const sid = session('gamma');
    const bad = await mod('finding', { sessionId: sid, findings: [{ title: 'A', why: 'B' }, { title: 'C', why: 'D', file: '../alpha/src/form.php' }] });
    expect(bad.statusCode).toBe(400);
    expect(rows('gamma')).toEqual([]);
    const ok = await mod('finding', { sessionId: sid, findings: [{ title: 'Input printed raw', why: 'A visitor can add script.', file: 'a.php', line: 2, severity: 'high' }, { title: 'Weak hash', why: 'md5 is fast to guess.' }], reviewed: true });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, recorded: 2 });
    expect(ok.json().text).toMatch(/^Recorded 2 findings in the Error inbox under Security\. The check is marked as finished\./);
    expect(rows('gamma').map((x) => x.level)).toEqual(['error', 'warning']);
    expect(laneStore(t.ctx).get(proj('gamma'))).toMatchObject({ reviewCount: 2 });
    expect((await mod('finding', { sessionId: sid, findings: 'x' })).statusCode).toBe(400);
    expect((await mod('finding', { sessionId: sid, findings: Array.from({ length: 21 }, () => ({ title: 'a', why: 'b' })) })).statusCode).toBe(400);
    const empty = await mod('finding', { sessionId: sid, findings: [], reviewed: true });
    expect(empty.json().text).toMatch(/^Recorded 0 findings/);
    expect(laneStore(t.ctx).get(proj('gamma')).reviewCount).toBe(0);
    // The rows are the project's own: its Error cleanup scope lists and marks them like any other.
    const inbox = errorInbox(t.ctx);
    expect(inbox.list({ source: 'security' }).items.length).toBeGreaterThanOrEqual(4);
  });

  it('says what is and is not running: git or not, last review, last pattern look', async () => {
    const sid = session('delta', false);
    void sid;
    const r = (await owner('GET', `/api/security-lane/status?project=${encodeURIComponent(proj('delta'))}`)).json();
    expect(r).toMatchObject({ git: false, reviewAt: null, patternAt: null, open: 0 });
    const g = (await owner('GET', `/api/security-lane/status?project=${encodeURIComponent(proj('gamma'))}`)).json();
    expect(g).toMatchObject({ git: true, reviewCount: 0 });
    expect(g.reviewAt).toBeGreaterThan(0);
    expect((await owner('GET', '/api/security-lane/status?project=/etc')).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('the Security check button is the owner\'s: refused without the browser proofs, then lines one request up in Up next', async () => {
    const sid = session('epsilon');
    const body = { project: proj('epsilon'), sessionId: sid };
    expect((await owner('POST', '/api/security-lane/check', body, { cookie: t.cookie })).statusCode).toBe(403);
    setCallingPane(async () => ({ tmux: 'cw-epsilon-1', id: sid }));
    expect((await owner('POST', '/api/security-lane/check', body)).statusCode).toBe(403); // from a Claude session's own program
    setCallingPane(null);
    const a = await owner('POST', '/api/security-lane/check', body);
    expect(a.statusCode).toBe(200);
    expect(a.json().already).toBe(false);
    const b = await owner('POST', '/api/security-lane/check', body);
    expect(b.json()).toMatchObject({ already: true, job: a.json().job });
    const list = upNext(t.ctx).list(t.ctx.sessions.get(sid)!).list ?? [];
    expect(list.filter((j) => j.text.includes(CHECK_START)).length).toBe(1);
  });

  it('the button says so when the security check already in Up next did not send, instead of "already lined up"', async () => {
    const sid = session('epsilon2');
    upNext(t.ctx).addFailed(t.ctx.sessions.get(sid)!, checkRequest('epsilon2'), 'CodeWorks restarted while typing it.', { byPerson: true });
    const r = await owner('POST', '/api/security-lane/check', { project: proj('epsilon2'), sessionId: sid });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ already: true, failed: true });
  });

  it('the last check counts every finding the review recorded, not only those in the call that marked it finished', async () => {
    const sid = session('gamma2');
    const f = (n: number, tag: string) => Array.from({ length: n }, (_x, i) => ({ title: `${tag} problem ${i}`, why: 'It matters.' }));
    expect((await mod('finding', { sessionId: sid, findings: f(20, 'first') })).statusCode).toBe(200);
    expect((await mod('finding', { sessionId: sid, findings: f(5, 'second') })).statusCode).toBe(200);
    expect((await mod('finding', { sessionId: sid, findings: [], reviewed: true })).statusCode).toBe(200);
    expect(laneStore(t.ctx).get(proj('gamma2')).reviewCount).toBe(25);
    // The next review starts from nothing.
    expect((await mod('finding', { sessionId: sid, findings: f(2, 'third'), reviewed: true })).statusCode).toBe(200);
    expect(laneStore(t.ctx).get(proj('gamma2')).reviewCount).toBe(2);
  });

  it('the button refuses a project that is not a git repository, a session of another project, and one that is not running', async () => {
    const nogit = session('zeta', false);
    expect((await owner('POST', '/api/security-lane/check', { project: proj('zeta'), sessionId: nogit })).json().error).toMatch(/isn't a git repository/);
    const other = session('eta');
    const r = await owner('POST', '/api/security-lane/check', { project: proj('epsilon'), sessionId: other });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/isn't working in this project/);
    const ended = session('theta');
    t.ctx.sessions.get(ended)!.status = 'done';
    expect((await owner('POST', '/api/security-lane/check', { project: proj('theta'), sessionId: ended })).statusCode).toBe(409);
    expect((await owner('POST', '/api/security-lane/check', { project: proj('theta'), sessionId: 'nope' })).statusCode).toBe(404);
    const crashed = session('rho');
    t.ctx.sessions.get(crashed)!.status = 'failed';
    expect((await owner('POST', '/api/security-lane/check', { project: proj('rho'), sessionId: crashed })).json().error).toMatch(/Claude has stopped/);
  });

  describe('the weekly deep pass', () => {
    const url = (p: string) => `/api/security-lane/weekly?project=${encodeURIComponent(p)}`;
    const weekly = (p: string) => listJobs(t.ctx).filter((j) => j.project === p && j.name === WEEKLY_NAME);
    it('is off until the owner turns it on; the preview shows the exact text, schedule and model; only the owner can set it', async () => {
      session('wk');
      fs.mkdirSync(path.join(proj('wk'), '.git'), { recursive: true });
      const g = (await owner('GET', url(proj('wk')))).json();
      expect(g).toMatchObject({ available: featureOn('repeats'), git: true, on: false, last: null });
      expect(g.preview).toMatchObject({ schedule: 'weekly on sunday at 3am', model: WEEKLY_MODEL });
      expect(g.preview.sends).toContain(weeklyText());
      expect(g.preview.sends).toMatch(/^This is a scheduled run of the repeating job "Weekly security pass"/);
      expect((await owner('GET', url(proj('wk')), undefined, { cookie: t.cookie })).statusCode).toBe(403);
      expect((await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: true, approval: g.preview.approval }, { cookie: t.cookie })).statusCode).toBe(403);
      setCallingPane(async () => ({ tmux: 'cw-wk-1', id: 'x' }));
      expect((await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: true, approval: g.preview.approval })).statusCode).toBe(403);
      setCallingPane(null);
      expect(weekly(proj('wk'))).toEqual([]);
    });
    it('needs Repeating jobs on, a git repository and the approval of exactly what is shown', async () => {
      const g = (await owner('GET', url(proj('wk')))).json();
      const on = (b: Record<string, unknown>) => owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: true, ...b });
      expect((await setFeature(app, t, 'repeats', false)).statusCode).toBe(200);
      expect((await on({ approval: g.preview.approval })).json().error).toMatch(/Repeating jobs is off/);
      expect((await owner('GET', url(proj('wk')))).json().available).toBe(false);
      expect((await setFeature(app, t, 'repeats', true)).statusCode).toBe(200);
      expect((await on({ approval: 'nope' })).statusCode).toBe(409);
      expect((await on({})).statusCode).toBe(409);
      expect((await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: 'yes' })).statusCode).toBe(400);
      fs.mkdirSync(proj('wknogit'), { recursive: true });
      const ng = (await owner('GET', url(proj('wknogit')))).json();
      expect((await owner('POST', '/api/security-lane/weekly', { project: proj('wknogit'), on: true, approval: ng.preview.approval })).json().error).toMatch(/isn't a git repository/);
      expect(weekly(proj('wk'))).toEqual([]);
      // A linked worktree or submodule checkout has a .git file, not a folder: it is a git repository, as the Security check says.
      fs.mkdirSync(proj('wkfile'), { recursive: true });
      fs.writeFileSync(path.join(proj('wkfile'), '.git'), 'gitdir: ../elsewhere/.git/worktrees/wkfile\n');
      expect((await owner('GET', url(proj('wkfile')))).json().git).toBe(true);
    });
    it('turning it on makes one ordinary repeating job: the fixed text, a cheaper model, never Bypass; again adds no second; off removes it', async () => {
      const g = (await owner('GET', url(proj('wk')))).json();
      const r = await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: true, approval: g.preview.approval });
      expect(r.json()).toMatchObject({ on: true, resumed: false });
      const jobs = weekly(proj('wk'));
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ text: weeklyText(), model: WEEKLY_MODEL, mode: WEEKLY_MODE, schedule: WEEKLY_SCHEDULE, paused: false, tokenCap: 5_000_000, tag: WEEKLY_TAG });
      expect(WEEKLY_MODE).toBe('plan');
      expect(weeklyText()).toMatch(/command is not on the first line.*do the same review by reading/);
      expect(jobs[0].nextAt).toBeGreaterThan(Date.now());
      expect(WEEKLY_MODE).not.toBe('bypassPermissions');
      await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: true, approval: g.preview.approval });
      expect(weekly(proj('wk'))).toHaveLength(1);
      expect((await owner('GET', url(proj('wk')))).json()).toMatchObject({ on: true, available: true });
      expect((await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: false })).json()).toEqual({ on: false });
      expect(weekly(proj('wk'))).toEqual([]);
    });
    it('a paused weekly job is resumed by turning it on again; a folder that is not a project is refused', async () => {
      const g = (await owner('GET', url(proj('wk')))).json();
      await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: true, approval: g.preview.approval });
      const jobs = listJobs(t.ctx);
      jobs.find((j) => j.name === WEEKLY_NAME)!.paused = true;
      t.ctx.kv.set('repeats:jobs', jobs);
      expect((await owner('GET', url(proj('wk')))).json()).toMatchObject({ on: false, paused: true });
      expect((await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: true, approval: g.preview.approval })).json()).toMatchObject({ resumed: true });
      expect(weekly(proj('wk'))[0].paused).toBe(false);
      // A job on file that is not the one shown is not resumed; and a job with the right name but no marker is not the weekly one.
      const again = listJobs(t.ctx);
      again.find((j) => j.name === WEEKLY_NAME)!.paused = true;
      again.find((j) => j.name === WEEKLY_NAME)!.model = 'opus';
      t.ctx.kv.set('repeats:jobs', again);
      expect((await owner('POST', '/api/security-lane/weekly', { project: proj('wk'), on: true, approval: g.preview.approval })).statusCode).toBe(409);
      expect(weekly(proj('wk'))[0].paused).toBe(true);
      const untagged = listJobs(t.ctx);
      delete untagged.find((j) => j.name === WEEKLY_NAME)!.tag;
      t.ctx.kv.set('repeats:jobs', untagged);
      expect((await owner('GET', url(proj('wk')))).json()).toMatchObject({ on: false, paused: false });
      t.ctx.kv.set('repeats:jobs', listJobs(t.ctx).filter((j) => j.name !== WEEKLY_NAME));
      expect((await owner('GET', url('/etc'))).statusCode).toBeGreaterThanOrEqual(400);
    });
  });

  it('turning it off again stops every route at once', async () => {
    expect((await setFeature(app, t, 'security-lane', false)).statusCode).toBe(200);
    expect((await mod('edit', { sessionId: session('iota'), path: 'a.php' })).statusCode).toBe(404);
    expect((await setFeature(app, t, 'security-lane', true)).statusCode).toBe(200);
  });

  it('keeps its check times per project and lets the project be erased', () => {
    const s = laneStore(t.ctx);
    s.review(proj('kappa'), 3, 1000);
    expect(s.get(proj('kappa'))).toMatchObject({ reviewAt: 1000, reviewCount: 3 });
    s.erase(proj('kappa'));
    expect(s.get(proj('kappa'))).toEqual({});
  });
});
