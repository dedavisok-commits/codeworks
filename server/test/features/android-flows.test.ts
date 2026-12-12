import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { STATE_DIR } from '../../src/config.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { discoverFeatures } from '../../src/features/discover.js';
import { featureInfos, featureOn, loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { androidDevices } from '../../src/services/android/devices.js';
import { testPhones } from '../../src/services/android/testPhones.js';
import type { AdbBufferResult, AdbResult, Device } from '../../src/services/android/adb.js';
import { refusedArgs } from '../../src/services/android/adb.js';
import { describeStep, parseFlow, stepProblem, MAX_FLOW_BYTES, type Flow } from '../../src/features/android-flows/format.js';
import { listFlowNames, readFlowText, readSecrets, secretsGitWarning, writeFlowText } from '../../src/features/android-flows/files.js';
import { centerOf, findByText, parseDump, parseSize } from '../../src/features/android-flows/screen.js';
import { cmd, encodeTyped } from '../../src/features/android-flows/steps.js';
import { runFlow, type Io } from '../../src/features/android-flows/runner.js';
import { flowRuns, installing } from '../../src/services/android/busy.js';
import { FLOW_SWITCHED_OFF, setDepsForTests, runningOn } from '../../src/features/android-flows/routes.js';
import { eraseProject, exportProject, projectKey, readResult, root as flowsStateRoot, startShots, writeResult } from '../../src/features/android-flows/store.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Mobile test flows as plain files (part of Android tools, in both editions). Never a real phone or emulator: the runner is driven through a
// stand-in device that answers adb arguments from a small fake screen, and the routes use stubs for the device list and
// the test phone check.
//   cd server && NODE_ENV=test npx vitest run test/features/android-flows.test.ts

const APP = 'com.example.app';
const node = (text: string, b: string, extra = '') => `<node index="0" text="${text}" resource-id="${extra}" class="android.widget.TextView" package="${APP}" content-desc="" clickable="true" bounds="${b}" />`;
const screen = (...nodes: string[]) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes.join('')}</hierarchy>UI hierchary dumped to: /dev/tty`;

const good = (steps: unknown[] = [{ launch: true }, { tap: 'Sign in' }, { type: 'sam' }, { see: 'Welcome' }]) => JSON.stringify({ schema: 1, name: 'Sign in', app: APP, steps });

describe('the file format', () => {
  it('accepts a flow and describes its steps; a secret shows its name only', () => {
    const p = parseFlow(good([{ launch: true }, { tap: 'Sign in' }, { tap: { id: 'com.example.app:id/ok' } }, { tap: { x: 10, y: 20 } }, { type: { secret: 'LOGIN_PASSWORD' } }, { key: 'back' }, { swipe: 'up' }, { wait: 500 }, { see: 'Welcome' }, { notSee: 'Error' }, { screenshot: 'home' }]));
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.flow.steps.map(describeStep)).toEqual(['Open the app', 'Tap "Sign in"', 'Tap the element com.example.app:id/ok', 'Tap at 10, 20', 'Type the secret LOGIN_PASSWORD', 'Press back', 'Swipe up', 'Wait 500 ms', 'See "Welcome"', 'Do not see "Error"', 'Save a screenshot "home"']);
  });
  it('refuses anything that is not data in the fixed table (scripts, shell words, other apps\' names, passwords as text)', () => {
    for (const s of [{ runScript: 'x.js' }, { shell: 'rm -rf /' }, { launch: 'yes' }, { tap: 'a', type: 'b' }, { type: 'a; reboot' }, { type: 'a`id`' }, { type: '$(id)' }, { type: { secret: 'lower' } }, { type: { secret: 'A', x: 1 } }, { key: 'power' }, { swipe: 'diagonal' }, { wait: 5 }, { wait: 99999 }, { see: '' }, { tap: { x: -1, y: 2 } }, { tap: { id: 'bad id' } }, { screenshot: '../x' }, 'tap', null, [], {}]) {
      expect(stepProblem(s), JSON.stringify(s)).toBeTruthy();
    }
  });
  it('checks the whole file: JSON, fields, package name, step count, size, total waiting', () => {
    expect(parseFlow('{nope').ok).toBe(false);
    expect(parseFlow('[]').ok).toBe(false);
    expect(parseFlow(JSON.stringify({ schema: 1, name: 'x', app: 'notapackage', steps: [{ launch: true }] })).ok).toBe(false);
    expect(parseFlow(JSON.stringify({ schema: 1, name: 'x', app: APP, steps: [{ launch: true }], extra: 1 })).ok).toBe(false);
    expect(parseFlow(JSON.stringify({ schema: 1, name: 'x', app: APP, steps: [] })).ok).toBe(false);
    expect(parseFlow(JSON.stringify({ schema: 1, name: 'x', app: APP, steps: Array(201).fill({ launch: true }) })).ok).toBe(false);
    const waits = parseFlow(JSON.stringify({ schema: 1, name: 'x', app: APP, steps: Array(5).fill({ wait: 30000 }) }));
    expect(!waits.ok && waits.problems.join()).toContain('waits add up');
    expect(parseFlow(' '.repeat(MAX_FLOW_BYTES + 1)).ok).toBe(false);
    const p = parseFlow(good([{ launch: true }, { bogus: 1 }]));
    expect(!p.ok && p.problems[0]).toContain('Step 2');
  });
  it('a 1 MB input is refused at once', () => {
    const t0 = Date.now();
    expect(parseFlow('a'.repeat(1_000_000)).ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(200);
  });
});

describe('the screen', () => {
  const dump = screen(node('Sign in', '[100,200][300,260]'), node('Welcome &amp; hi', '[0,0][0,0]'), node('Name', '[10,10][50,30]', `${APP}:id/name`));
  it('reads nodes, matches text ignoring case, skips empty bounds and finds the middle', () => {
    const nodes = parseDump(dump)!;
    expect(nodes).toHaveLength(3);
    expect(centerOf(findByText(nodes, 'sign IN')!)).toEqual({ x: 200, y: 230 });
    expect(findByText(nodes, 'Welcome')).toBeNull();
    expect(findByText(nodes, 'sign')?.text).toBe('Sign in');
    expect(parseDump('Killed')).toBeNull();
  });
  it('reads the size and survives a 1 MB dump quickly', () => {
    expect(parseSize('Physical size: 1080x2400\nOverride size: 720x1600\n')).toEqual({ w: 720, h: 1600 });
    const big = `<hierarchy>${node('x', '[0,0][1,1]').repeat(20000)}</hierarchy>`;
    const t0 = Date.now();
    expect(parseDump(big)!.length).toBe(3000);
    expect(parseDump('<hierarchy>' + '<node '.repeat(10) + 'a'.repeat(1_000_000))).not.toBeNull();
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('the adb command table', () => {
  it('builds argument arrays from a fixed table, and the shared refusal list still applies', () => {
    expect(cmd.tap(10.7, 20)).toEqual(['shell', 'input', 'tap', '10', '20']);
    expect(cmd.key('back')).toEqual(['shell', 'input', 'keyevent', '4']);
    expect(cmd.text('a b')).toEqual(['shell', 'input', 'text', 'a%sb']);
    expect(cmd.text('a;b')).toBeNull();
    expect(cmd.launch('com.example.app')).toEqual(['shell', 'monkey', '-p', 'com.example.app', '-c', 'android.intent.category.LAUNCHER', '1']);
    expect(cmd.launch('x; reboot')).toBeNull();
    expect(cmd.swipe('up', 1000, 2000)).toEqual(['shell', 'input', 'swipe', '500', '1600', '500', '400', '300']);
    expect(encodeTyped('$HOME')).toBeNull();
    for (const a of [cmd.hasApp(APP)!, cmd.launch(APP)!, cmd.dump(), cmd.screenshot(), cmd.size(), cmd.key('home')]) expect(refusedArgs(['-s', 'emulator-5554', ...a])).toBeNull();
  });
});

/** A stand-in phone: answers adb arguments from a fake screen, keeps every call. */
function phone(opts: { installed?: boolean; screens?: string[]; failOn?: (a: string[]) => AdbResult | null } = {}) {
  const calls: string[][] = [];
  let shown = 0, clock = 0;
  const screens = opts.screens ?? [screen(node('Sign in', '[100,200][300,260]'))];
  const ok = (stdout = ''): AdbResult => ({ code: 0, stdout, stderr: '', timedOut: false });
  const io: Io = {
    async adb(args) {
      calls.push(args);
      const f = opts.failOn?.(args); if (f) return f;
      const j = args.join(' ');
      if (j.startsWith('shell pm path')) return opts.installed === false ? { ...ok(), code: 1 } : ok(`package:/app/${APP}/base.apk\n`);
      if (j.startsWith('shell monkey')) return ok('Events injected: 1\n');
      if (j === 'exec-out uiautomator dump /dev/tty') return ok(screens[Math.min(shown++, screens.length - 1)]);
      if (j === 'shell wm size') return ok('Physical size: 1080x2400\n');
      return ok();
    },
    async buffer(): Promise<AdbBufferResult> { return { code: 0, stdout: Buffer.from('PNGDATA-12345'), stderr: '', timedOut: false, tooBig: false }; },
    async sleep(ms) { clock += ms; },
    now: () => clock,
  };
  return { io, calls };
}
const flowOf = (steps: unknown[]): Flow => { const p = parseFlow(good(steps)); if (!p.ok) throw new Error(p.problems.join()); return p.flow; };

describe('the runner on a stand-in phone', () => {
  it('stops before its next command once `stopped` gives a reason (Android tools switched off): could-not-run, no failure screenshot', async () => {
    const { io, calls } = phone();
    let why: string | null = null;
    const r = await runFlow(io, flowOf([{ launch: true }, { tap: { x: 5, y: 6 } }, { key: 'back' }]), 'emulator-5554', {
      secrets: new Map(), saveShot: () => undefined,
      stopped: () => { if (calls.some((c) => c[1] === 'monkey')) why = 'switched off'; return why; },
    });
    expect(r).toMatchObject({ outcome: 'could-not-run', failedStep: 2, message: 'switched off', screenshots: [] });
    expect(r.steps.map((s) => s.status)).toEqual(['passed', 'could-not-run', 'skipped']);
    expect(calls.some((c) => c.includes('tap'))).toBe(false);
    expect(calls.some((c) => c.includes('keyevent'))).toBe(false);
  });
  it('passes a flow, tapping the middle of the words it finds and typing what the flow says', async () => {
    const { io, calls } = phone({ screens: [screen(node('Sign in', '[100,200][300,260]')), screen(node('Sign in', '[100,200][300,260]')), screen(node('Welcome', '[0,0][10,10]'))] });
    const r = await runFlow(io, flowOf([{ launch: true }, { tap: 'Sign in' }, { type: 'sam lee' }, { see: 'Welcome' }]), 'emulator-5554', { secrets: new Map() });
    expect(r.outcome).toBe('passed');
    expect(r.steps.map((s) => s.status)).toEqual(['passed', 'passed', 'passed', 'passed']);
    expect(calls).toContainEqual(['shell', 'input', 'tap', '200', '230']);
    expect(calls).toContainEqual(['shell', 'input', 'text', 'sam%slee']);
    // Every call is an argument array that adb's own refusal list accepts.
    for (const c of calls) expect(refusedArgs(['-s', 'emulator-5554', ...c]), c.join(' ')).toBeNull();
  });
  it('waits for words to show up, then fails with the step and a screenshot when they never do', async () => {
    const saved: string[] = [];
    const { io } = phone();
    const r = await runFlow(io, flowOf([{ launch: true }, { see: 'Welcome' }, { tap: 'Next' }]), 'emulator-5554', { secrets: new Map(), saveShot: (n) => saved.push(n) });
    expect(r.outcome).toBe('failed');
    expect(r.failedStep).toBe(2);
    expect(r.message).toBe('"Welcome" is not on the screen');
    expect(r.steps.map((s) => s.status)).toEqual(['passed', 'failed', 'skipped']);
    expect(saved).toEqual(['failure']);
    expect(r.screenshots).toEqual(['failure']);
  });
  it('keeps the failed verdict when the failure screenshot cannot be written (a full disk)', async () => {
    const r = await runFlow(phone().io, flowOf([{ see: 'Welcome' }]), 's', { secrets: new Map(), saveShot: () => { throw new Error('ENOSPC: no space left on device'); } });
    expect(r).toMatchObject({ outcome: 'failed', failedStep: 1, message: '"Welcome" is not on the screen' });
    expect(r.screenshots).toEqual([]);
  });
  it('a failure screenshot that cannot be saved never changes the verdict or loses the result', async () => {
    const { io } = phone();
    const r = await runFlow(io, flowOf([{ launch: true }, { see: 'Welcome' }]), 'emulator-5554', { secrets: new Map(), saveShot: () => { throw new Error('ENOENT: no such file or directory'); } });
    expect(r).toMatchObject({ outcome: 'failed', failedStep: 2, message: '"Welcome" is not on the screen', screenshots: [] });
    const s = await runFlow(phone().io, flowOf([{ screenshot: 'home' }, { key: 'back' }]), 'emulator-5554', { secrets: new Map(), saveShot: () => { throw new Error('ENOSPC'); } });
    expect(s).toMatchObject({ outcome: 'passed', screenshots: [] });
  });
  it('a screenshot step that saves no picture is could-not-run, never passed', async () => {
    const bad: Array<Partial<AdbBufferResult> | null> = [{ code: 1 }, { timedOut: true }, { tooBig: true }, { stdout: Buffer.from('x') }, null];
    for (const b of bad) {
      const fx = phone();
      const io: Io = { ...fx.io, buffer: async () => { if (!b) throw new Error('adb gone'); return { code: 0, stdout: Buffer.from('PNGDATA-12345'), stderr: '', timedOut: false, tooBig: false, ...b }; } };
      const saved: string[] = [];
      const r = await runFlow(io, flowOf([{ screenshot: 'home' }, { key: 'back' }]), 's', { secrets: new Map(), saveShot: (n) => saved.push(n) });
      expect(r).toMatchObject({ outcome: 'could-not-run', failedStep: 1, screenshots: [] });
      expect(r.steps.map((s) => s.status)).toEqual(['could-not-run', 'skipped']);
      expect(saved).toEqual([]);
    }
    const ok = await runFlow(phone().io, flowOf([{ screenshot: 'home' }]), 's', { secrets: new Map(), saveShot: () => undefined });
    expect(ok).toMatchObject({ outcome: 'passed', screenshots: ['home'] });
  });
  it('notSee fails when the words are there', async () => {
    const r = await runFlow(phone().io, flowOf([{ notSee: 'Sign in' }]), 's', { secrets: new Map() });
    expect(r).toMatchObject({ outcome: 'failed', failedStep: 1 });
  });
  it('says could-not-run, never failed, when the app is not installed, adb fails, or the screen cannot be read', async () => {
    const a = await runFlow(phone({ installed: false }).io, flowOf([{ launch: true }]), 's', { secrets: new Map() });
    expect(a.outcome).toBe('could-not-run'); expect(a.message).toContain('not installed');
    const b = await runFlow(phone({ failOn: (x) => (x[1] === 'input' ? { code: 1, stdout: '', stderr: 'error: device offline', timedOut: false } : null) }).io, flowOf([{ key: 'back' }]), 's', { secrets: new Map() });
    expect(b.outcome).toBe('could-not-run'); expect(b.message).toContain('device offline');
    const c = await runFlow(phone({ screens: ['Killed'] }).io, flowOf([{ see: 'x' }]), 's', { secrets: new Map() });
    expect(c.outcome).toBe('could-not-run');
    const d = await runFlow(phone({ failOn: (x) => (x[0] === 'exec-out' ? { code: null, stdout: '', stderr: '', timedOut: true } : null) }).io, flowOf([{ see: 'x' }]), 's', { secrets: new Map() });
    expect(d.message).toContain('did not answer in time');
  });
  it('types a secret from the map, never shows its value, and refuses a missing or unsafe one', async () => {
    const p = phone();
    const r = await runFlow(p.io, flowOf([{ type: { secret: 'LOGIN_PASSWORD' } }]), 's', { secrets: new Map([['LOGIN_PASSWORD', 'hunter2x']]) });
    expect(r.outcome).toBe('passed');
    expect(p.calls).toContainEqual(['shell', 'input', 'text', 'hunter2x']);
    expect(JSON.stringify(r)).not.toContain('hunter2x');
    expect(r.steps[0].text).toBe('Type the secret LOGIN_PASSWORD');
    const missing = await runFlow(phone().io, flowOf([{ type: { secret: 'NOPE' } }]), 's', { secrets: new Map() });
    expect(missing.message).toContain('not in .secrets.env');
    const unsafe = await runFlow(phone().io, flowOf([{ type: { secret: 'PW' } }]), 's', { secrets: new Map([['PW', 'a;rm -rf x']]) });
    expect(unsafe.outcome).toBe('could-not-run');
    expect(JSON.stringify(unsafe)).not.toContain('rm -rf');
  });
  it('stops before sending input when the phone on the connection changed', async () => {
    const p = phone();
    const r = await runFlow(p.io, flowOf([{ key: 'back' }, { tap: 'Sign in' }, { type: 'x' }]), 's', { secrets: new Map(), verify: async () => false });
    expect(r.outcome).toBe('could-not-run'); expect(r.message).toContain('no longer the one');
    expect(p.calls.some((c) => c[1] === 'input' && c[2] === 'tap')).toBe(false);
  });
  it('stops at its time limit', async () => {
    const r = await runFlow(phone().io, flowOf([{ wait: 30000 }, { wait: 30000 }, { key: 'back' }]), 's', { secrets: new Map(), limitMs: 40_000 });
    expect(r.outcome).toBe('could-not-run'); expect(r.message).toContain('time limit');
  });
});

describe('the store', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwas-')));
  const project = path.join(tmp, 'gone');
  const dir = path.join(STATE_DIR, 'android-flows', projectKey(project));
  const result = { flow: 'f', app: APP, serial: 's', startedAt: 0, endedAt: 1, outcome: 'passed', steps: [], screenshots: [] } as Parameters<typeof writeResult>[2];
  afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); });

  it('a run that ends after Delete project erased its folder leaves nothing in the state folder', () => {
    const shots = startShots(project, 'f');
    shots.save('home', Buffer.from('PNG'));
    eraseProject(project);
    expect(writeResult(project, 'f', result, shots)).toBe(false);
    expect(fs.existsSync(dir)).toBe(false);
  });
  it('a result file left by a CodeWorks that stopped mid-save is swept by the next run of that flow', () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.f.999999.tmp'), '{}');
    fs.writeFileSync(path.join(dir, '.other.999999.tmp'), '{}');
    const shots = startShots(project, 'f');
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).sort()).toEqual([path.basename(shots.dir), '.other.999999.tmp'].sort());
    expect(writeResult(project, 'f', result, shots)).toBe(true);
    expect(readResult(project, 'f')).toMatchObject({ outcome: 'passed' });
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual(['.other.999999.tmp']);
  });
});

describe('the files', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwaf-')));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const proj = (n: string) => { const p = path.join(tmp, n); fs.mkdirSync(p); return p; };
  it('writes new files without replacing, replaces only when told, lists only plain .mobile.json files', () => {
    const p = proj('a');
    writeFlowText(p, 'sign-in', good(), false);
    expect(() => writeFlowText(p, 'sign-in', good(), false)).toThrow(/already exists/);
    writeFlowText(p, 'sign-in', good([{ launch: true }]), true);
    expect(readFlowText(p, 'sign-in')).toContain('"launch"');
    fs.writeFileSync(path.join(p, 'flows', 'web.flow.json'), '{}');
    fs.writeFileSync(path.join(p, 'flows', 'Bad Name.mobile.json'), '{}');
    expect(listFlowNames(p).map((f) => f.name)).toEqual(['sign-in']);
    expect(fs.readdirSync(path.join(p, 'flows')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(() => writeFlowText(p, '../x', good(), false)).toThrow(/Bad flow name/);
  });
  it('never saves a flow that the reads would then refuse as too big (the added final newline counts)', () => {
    const p = proj('size');
    expect(() => writeFlowText(p, 'edge', 'x'.repeat(MAX_FLOW_BYTES), false)).toThrow(/up to/);
    writeFlowText(p, 'edge', `${'x'.repeat(MAX_FLOW_BYTES - 1)}`, false);
    expect(listFlowNames(p)[0].tooBig).toBe(false);
    expect(readFlowText(p, 'edge')).toHaveLength(MAX_FLOW_BYTES);
  });
  it('exports each flow\'s result and its screenshots', () => {
    const p = proj('export');
    const shots = startShots(p, 'sign-in');
    shots.save('failure', Buffer.from('PNG-failure'));
    shots.save('home', Buffer.from('PNG-home'));
    writeResult(p, 'sign-in', { flow: 'sign-in', app: APP, serial: 's', startedAt: 0, endedAt: 1, outcome: 'failed', steps: [], screenshots: ['failure', 'home'] }, shots);
    try {
      const out = exportProject(p);
      expect(out.map((f) => f.path).sort()).toEqual(['results/sign-in.json', 'results/sign-in.shots/failure.png', 'results/sign-in.shots/home.png']);
      expect(Buffer.from(out.find((f) => f.path.endsWith('home.png'))!.data as Uint8Array).toString()).toBe('PNG-home');
    } finally { eraseProject(p); }
  });
  it('refuses links: a flows folder that is a link, a flow file that is a link, a secrets file that is a link', () => {
    const p = proj('b'), outside = proj('outside');
    fs.writeFileSync(path.join(outside, 'x.mobile.json'), good());
    fs.symlinkSync(outside, path.join(p, 'flows'));
    expect(() => listFlowNames(p)).toThrow(/link/);
    expect(() => writeFlowText(p, 'x', good(), false)).toThrow(/link/);
    const q = proj('c');
    fs.mkdirSync(path.join(q, 'flows'));
    fs.symlinkSync(path.join(outside, 'x.mobile.json'), path.join(q, 'flows', 'y.mobile.json'));
    expect(listFlowNames(q)).toEqual([]);
    expect(() => readFlowText(q, 'y')).toThrow(/link/);
    expect(() => writeFlowText(q, 'y', good(), true)).toThrow(/link/);
    fs.writeFileSync(path.join(outside, 's.env'), 'PW=abc');
    fs.symlinkSync(path.join(outside, 's.env'), path.join(q, '.secrets.env'));
    expect(() => readSecrets(q)).toThrow(/link/);
  });
  it('warns when .secrets.env would be committed, and says nothing otherwise', async () => {
    const p = proj('g');
    expect(await secretsGitWarning(p)).toBeNull();
    fs.writeFileSync(path.join(p, '.secrets.env'), 'PW=abc\n');
    expect(await secretsGitWarning(p)).toBeNull(); // not a git folder
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['-C', p, 'init', '-q']);
    expect(await secretsGitWarning(p)).toContain('not in .gitignore');
    fs.writeFileSync(path.join(p, '.gitignore'), '.secrets.env\n');
    expect(await secretsGitWarning(p)).toBeNull();
    execFileSync('git', ['-C', p, 'add', '-f', '.secrets.env']);
    expect(await secretsGitWarning(p)).toContain('tracked by git');
  });
  it('reads .secrets.env names and values, quotes and comments handled', () => {
    const p = proj('d');
    fs.writeFileSync(path.join(p, '.secrets.env'), '# c\nLOGIN_PASSWORD="abc def"\nexport USER_NAME=sam\nlower=1\nBAD NAME=1\n');
    const m = readSecrets(p);
    expect([...m.entries()]).toEqual([['LOGIN_PASSWORD', 'abc def'], ['USER_NAME', 'sam']]);
    expect(readSecrets(proj('e')).size).toBe(0);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx; let app: FastifyInstance; let restore: () => void;
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwar-')));
  const project = path.join(tmp, 'shop');
  const person = () => browserHeaders(t);
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
  const post = (url: string, payload: unknown, headers: Record<string, string> = person()) => app.inject({ method: 'POST', url, headers, payload: payload as object });
  const device = { serial: 'emulator-5554', state: 'device' } as Device;
  let marked = true;
  let identityNow: string | null = 'avd:test';
  /** Who requireTestPhone says the phone is (an emulator's avd id; a USB phone's id is its adb serial). */
  let idOf = 'avd:test';
  const readResultFor = (n: string) => readResult(project, n);
  const wait = async (fn: () => boolean) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); };

  beforeAll(async () => {
    t = makeCtx();
    fs.mkdirSync(project);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    setCallingPane(async () => null);
    vi.spyOn(t.ctx.sessions, 'resolveProjectDir').mockImplementation((d: string) => { const r = fs.realpathSync(d); if (!r.startsWith(tmp)) throw new Error('Folder is not inside a configured project root'); return r; });
    vi.spyOn(androidDevices(t.ctx), 'find').mockImplementation(async (s: unknown) => (s === device.serial ? ({ ...device, testPhone: marked } as never) : null));
    vi.spyOn(testPhones(t.ctx), 'requireTestPhone').mockImplementation(async () => { if (!marked) throw Object.assign(new Error('not the test phone'), { statusCode: 403 }); return idOf; });
    const fx = phone({ screens: [screen(node('Welcome', '[0,0][10,10]'))] });
    setDepsForTests({ io: () => fx.io, projectOfApp: (pkg) => (pkg === APP ? project : null), identity: async () => identityNow });
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  });
  afterAll(async () => {
    setDepsForTests(null); setViaApacheForTests(null); setCallingPane(null); vi.restoreAllMocks();
    await stopFeatures(); restore(); await app.close(); await t.cleanup();
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(path.join(STATE_DIR, 'android-flows'), { recursive: true, force: true });
  });

  it('is in both editions, part of Android tools (needs it), with no switch of its own', async () => {
    const clean = await discoverFeatures({ home: false });
    const f = clean.found.find((x) => x.folder === 'android-flows');
    expect(f?.feature).toMatchObject({ edition: 'both', group: 'none', needs: 'android-tools' });
  });
  it('lists nothing, then saves a flow (the owner only), lists it checked, and refuses a bad one', async () => {
    expect((await get(`/api/android-flows?project=${encodeURIComponent(project)}`)).json().flows).toEqual([]);
    const q = { project, name: 'welcome', text: good([{ launch: true }, { see: 'Welcome' }]) };
    expect((await post('/api/android-flows/save', q, { cookie: t.cookie, 'x-csrf-token': t.csrf })).statusCode).toBe(403);
    expect((await post('/api/android-flows/save', q)).statusCode).toBe(200);
    expect((await post('/api/android-flows/save', q)).statusCode).toBe(409);
    expect((await post('/api/android-flows/save', { ...q, replace: true })).statusCode).toBe(200);
    expect((await post('/api/android-flows/save', { ...q, name: 'bad', text: '{"x":1}' })).statusCode).toBe(400);
    expect((await post('/api/android-flows/check', { text: q.text })).json()).toMatchObject({ valid: true, steps: ['Open the app', 'See "Welcome"'] });
    const l = (await get(`/api/android-flows?project=${encodeURIComponent(project)}`)).json();
    expect(l.flows).toHaveLength(1);
    expect(l.flows[0]).toMatchObject({ name: 'welcome', file: 'flows/welcome.mobile.json', valid: true, app: APP, last: null });
    expect((await get(`/api/android-flows?project=${encodeURIComponent(path.join(tmp, '..'))}`)).statusCode).toBe(400);
  });
  it('runs only for the owner, on a confirmed idle marked phone, for the project\'s own app; saves the result', async () => {
    const q = { project, name: 'welcome', serial: device.serial, idle: true };
    expect((await post('/api/android-flows/run', q, { cookie: t.cookie, 'x-csrf-token': t.csrf })).statusCode).toBe(403);
    expect((await post('/api/android-flows/run', { ...q, idle: false })).statusCode).toBe(400);
    marked = false;
    expect((await post('/api/android-flows/run', q)).statusCode).toBe(403);
    expect(runningOn().size).toBe(0);
    marked = true;
    const r = await post('/api/android-flows/run', q);
    expect(r.statusCode).toBe(202);
    await wait(() => runningOn().size === 0);
    const res = (await get(`/api/android-flows/result?project=${encodeURIComponent(project)}&name=welcome`)).json();
    expect(res.result).toMatchObject({ outcome: 'passed', app: APP });
    expect((await get(`/api/android-flows?project=${encodeURIComponent(project)}`)).json().flows[0].last).toMatchObject({ outcome: 'passed' });
  });
  it('refuses another project\'s app, and records a failed flow in the Error inbox but never a could-not-run', async () => {
    fs.writeFileSync(path.join(project, 'flows', 'other.mobile.json'), JSON.stringify({ schema: 1, name: 'o', app: 'com.other.app', steps: [{ launch: true }] }));
    const q = { project, name: 'other', serial: device.serial, idle: true };
    expect((await post('/api/android-flows/run', q)).statusCode).toBe(403);
    // A flow that expects words the fake screen does not show.
    expect((await post('/api/android-flows/save', { project, name: 'fails', text: good([{ see: 'Goodbye' }]) })).statusCode).toBe(200);
    const before = (t.ctx.db.prepare("SELECT COUNT(*) AS n FROM errors WHERE source = 'test'").get() as { n: number }).n;
    expect((await post('/api/android-flows/run', { ...q, name: 'fails' })).statusCode).toBe(202);
    await wait(() => runningOn().size === 0);
    const row = t.ctx.db.prepare("SELECT project, message FROM errors WHERE source = 'test' ORDER BY id DESC LIMIT 1").get() as { project: string; message: string };
    expect((t.ctx.db.prepare("SELECT COUNT(*) AS n FROM errors WHERE source = 'test'").get() as { n: number }).n).toBe(before + 1);
    expect(row.project).toBe(APP);
    expect(row.message).toContain('Mobile flow "Sign in" failed at step 1');
    const res = (await get(`/api/android-flows/result?project=${encodeURIComponent(project)}&name=fails`)).json();
    expect(res.result.outcome).toBe('failed');
    expect(res.result.screenshots).toEqual(['failure']);
    const shot = await get(`/api/android-flows/shot?project=${encodeURIComponent(project)}&name=fails&shot=failure`);
    expect(shot.headers['content-type']).toBe('image/png');
    expect((await get(`/api/android-flows/shot?project=${encodeURIComponent(project)}&name=fails&shot=..%2Fx`)).statusCode).toBe(400);
  });

  it('a run that never writes its result leaves the previous result and its pictures as they were', async () => {
    const q = { project, name: 'fails', serial: device.serial, idle: true };
    const before = await get(`/api/android-flows/shot?project=${encodeURIComponent(project)}&name=fails&shot=failure`);
    expect(before.statusCode).toBe(200);
    // A run that takes a screenshot, then throws before its result is saved (as a restart mid-run leaves it).
    expect((await post('/api/android-flows/save', { project, name: 'fails', text: good([{ screenshot: 'failure' }, { see: 'Goodbye' }]), replace: true })).statusCode).toBe(200);
    const fx = phone({ screens: [screen(node('Welcome', '[0,0][10,10]'))] });
    let calls = 0;
    const io: Io = { ...fx.io, buffer: async () => ({ code: 0, stdout: Buffer.from('NEW-RUN-PICTURE'), stderr: '', timedOut: false, tooBig: false }), now: () => { if (++calls > 3) throw new Error('stopped mid-run'); return 0; } };
    setDepsForTests({ io: () => io, projectOfApp: (pkg) => (pkg === APP ? project : null), identity: async () => identityNow });
    try {
      expect((await post('/api/android-flows/run', q)).statusCode).toBe(202);
      await wait(() => runningOn().size === 0);
    } finally { setDepsForTests({ io: () => phone({ screens: [screen(node('Welcome', '[0,0][10,10]'))] }).io, projectOfApp: (pkg) => (pkg === APP ? project : null), identity: async () => identityNow }); }
    const res = (await get(`/api/android-flows/result?project=${encodeURIComponent(project)}&name=fails`)).json();
    expect(res.result).toMatchObject({ outcome: 'failed', screenshots: ['failure'] });
    const after = await get(`/api/android-flows/shot?project=${encodeURIComponent(project)}&name=fails&shot=failure`);
    expect(after.statusCode).toBe(200);
    expect(after.rawPayload.equals(before.rawPayload)).toBe(true);
    // Nothing of the unfinished run is left behind in the state folder.
    const dir = path.join(STATE_DIR, 'android-flows', projectKey(project));
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('a failed flow whose result cannot be written still reaches the Error inbox', async () => {
    expect((await post('/api/android-flows/save', { project, name: 'unwritable', text: JSON.stringify({ schema: 1, name: 'Unwritable', app: APP, steps: [{ see: 'Goodbye' }] }) })).statusCode).toBe(200);
    // A folder where the result file goes: writing the result fails, as on a full disk.
    const blocker = path.join(flowsStateRoot(), projectKey(project), 'unwritable.json');
    fs.mkdirSync(path.join(blocker, 'x'), { recursive: true });
    try {
      const count = () => (t.ctx.db.prepare("SELECT COUNT(*) AS n FROM errors WHERE source = 'test'").get() as { n: number }).n;
      const before = count();
      expect((await post('/api/android-flows/run', { project, name: 'unwritable', serial: device.serial, idle: true })).statusCode).toBe(202);
      await wait(() => runningOn().size === 0);
      expect(count()).toBe(before + 1);
      expect((t.ctx.db.prepare("SELECT message FROM errors WHERE source = 'test' ORDER BY id DESC LIMIT 1").get() as { message: string }).message).toContain('Mobile flow "Unwritable" failed');
    } finally { fs.rmSync(blocker, { recursive: true, force: true }); }
  });
  it('says why another folder of the project is refused, keeps the lock until a run ends, and never overlaps an install', async () => {
    const q = { project, name: 'welcome', serial: device.serial, idle: true };
    const other = path.join(tmp, 'shop2'); fs.mkdirSync(other);
    fs.mkdirSync(path.join(other, 'flows'));
    fs.writeFileSync(path.join(other, 'flows', 'welcome.mobile.json'), good([{ launch: true }]));
    const w = await post('/api/android-flows/run', { ...q, project: other });
    expect(w.statusCode).toBe(403);
    expect(w.json().error).toContain('not in a subfolder or a worktree');
    installing.add(device.serial);
    expect((await post('/api/android-flows/run', q)).statusCode).toBe(409);
    installing.delete(device.serial);
    expect(runningOn().size).toBe(0);
    expect(flowRuns.size).toBe(0);
    marked = false;
    const refused = await post('/api/android-flows/run', q);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toContain('Mobile flows run only on the phone marked');
    expect(flowRuns.size).toBe(0);
    marked = true;
  });
  it('a phone whose id is its adb serial (USB) runs, and the phone is held by its id against an install on another connection', async () => {
    const q = { project, name: 'welcome', serial: device.serial, idle: true };
    idOf = device.serial; identityNow = device.serial;
    try {
      const r = await post('/api/android-flows/run', q);
      expect(r.statusCode, r.body).toBe(202);
      await wait(() => runningOn().size === 0);
      expect(flowRuns.size).toBe(0);
      // An install holding the phone by its id under another serial: the flow is refused and nothing is left held.
      idOf = 'avd:test'; identityNow = 'avd:test';
      installing.add('avd:test');
      const busy = await post('/api/android-flows/run', q);
      expect(busy.statusCode).toBe(409);
      expect(busy.json().error).toBe('An install, uninstall or clear is running on that phone. Try again when it is done.');
      installing.delete('avd:test');
      expect(flowRuns.size).toBe(0);
      expect(runningOn().size).toBe(0);
    } finally { idOf = 'avd:test'; identityNow = 'avd:test'; }
  });
  it('lists a flow as running with no previous result while it runs', async () => {
    const q = { project, name: 'welcome', serial: device.serial, idle: true };
    runningOn().set('x', { project, flow: 'welcome', since: 1 });
    const l = (await get(`/api/android-flows?project=${encodeURIComponent(project)}`)).json();
    expect(l.flows.find((f: { name: string }) => f.name === 'welcome')).toMatchObject({ running: true, last: null });
    expect((await get(`/api/android-flows/result?project=${encodeURIComponent(project)}&name=welcome`)).json()).toMatchObject({ result: null, running: true });
    expect((await post('/api/android-flows/run', q)).statusCode).toBe(409);
    runningOn().delete('x');
  });
  // Last: Android tools stays off after it (turning it on again would start its service, which reads adb).
  it('goes off with Android tools: a run under way stops before its next command, its routes answer the feature-off 404 and Settings lists it nowhere', async () => {
    expect(featureOn('android-flows')).toBe(true);
    // A run whose first adb call is held until the switch has gone off (the run used to go on tapping).
    expect((await post('/api/android-flows/save', { project, name: 'slow', text: good([{ launch: true }, { tap: { x: 1, y: 2 } }, { key: 'back' }]) })).statusCode).toBe(200);
    const sent: string[][] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const ok = (stdout = ''): AdbResult => ({ code: 0, stdout, stderr: '', timedOut: false });
    const slowIo: Io = {
      async adb(args) { sent.push(args); if (sent.length === 1) await gate; return args.join(' ').startsWith('shell pm path') ? ok(`package:/app/${APP}/base.apk\n`) : ok(); },
      async buffer(): Promise<AdbBufferResult> { return { code: 0, stdout: Buffer.from('PNGDATA-12345'), stderr: '', timedOut: false, tooBig: false }; },
      async sleep() { /* no waiting */ },
      now: () => 0,
    };
    setDepsForTests({ io: () => slowIo, projectOfApp: (pkg) => (pkg === APP ? project : null), identity: async () => identityNow });
    const inbox = () => (t.ctx.db.prepare("SELECT COUNT(*) AS n FROM errors WHERE source = 'test'").get() as { n: number }).n;
    const before = inbox();
    expect((await post('/api/android-flows/run', { project, name: 'slow', serial: device.serial, idle: true })).statusCode).toBe(202);
    await wait(() => sent.length === 1);
    expect(sent).toHaveLength(1);
    await setFeatureOn('android-tools', false);
    open();
    await wait(() => runningOn().size === 0);
    expect(runningOn().size).toBe(0);
    // Nothing after the call already under way: no launch, no tap, no key.
    expect(sent).toHaveLength(1);
    expect(readResultFor('slow')).toMatchObject({ outcome: 'could-not-run', failedStep: 1, message: FLOW_SWITCHED_OFF });
    expect(inbox()).toBe(before);
    expect(featureOn('android-flows')).toBe(false);
    const r = await get(`/api/android-flows?project=${encodeURIComponent(project)}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('android-flows');
    expect(featureInfos().find((f) => f.id === 'android-flows')).toMatchObject({ on: false, needs: 'android-tools', switchable: false });
    await expect(setFeatureOn('android-flows', true)).rejects.toMatchObject({ statusCode: 400 });
  });
});
