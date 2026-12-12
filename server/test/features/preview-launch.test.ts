import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadFeatures, stopFeatures, featureProblems } from '../../src/features/loader.js';
import { execFileSync } from 'node:child_process';
import { copyLine, readLaunchFile, showCommand, stripComments } from '../../src/features/preview-launch/launchConfig.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders } from '../helpers/featureSwitch.js';
import { expectFast } from '../helpers/timing.js';
import { fakeOwnCopy } from '../helpers/ownCopy.js';
import { saveRecords } from '../../src/features/own-copies/record.js';

// Preview launch, read only: the comment-tolerant reader and what it refuses, and the one route's gates. Start and Stop are parked
// on branch p2-preview-start.
// cd server && NODE_ENV=test npx vitest run test/features/preview-launch.test.ts

const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
const put = (p: string, t: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const launch = (tmp: string, cfg: unknown) => put(path.join(tmp, '.claude', 'launch.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));

describe('the reader', () => {
  let tmp: string;
  beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwpl-'))); });
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  it('strips comments but leaves // inside strings alone', () => {
    expect(JSON.parse(stripComments('{ // one\n "u": "http://x//y", /* two */ "n": 1 }'))).toEqual({ u: 'http://x//y', n: 1 });
    expect(stripComments('"a\\"//b" // c')).toContain('//b');
  });
  it('reads the desktop app\'s sample and shows the command, folder, port and env names only', () => {
    fs.mkdirSync(path.join(tmp, 'web'));
    launch(tmp, `{ // dev servers
      "version": "0.0.1", "autoVerify": true,
      "configurations": [
        { "name": "web", "runtimeExecutable": "npm", "runtimeArgs": ["run", "dev"], "port": 5173, "cwd": "\${workspaceFolder}/web", "env": { "MODE": "dev" }, "url": "http://localhost:5173", "extra": 1 },
        { "name": "api", "program": "server.js", "args": ["--x"], "port": 3000 }
      ] }`);
    put(path.join(tmp, 'server.js'), '');
    const f = readLaunchFile(tmp);
    expect(f.state).toBe('ok');
    expect(f.version).toBe('0.0.1');
    const [web, api] = f.entries;
    expect(web).toMatchObject({ name: 'web', exec: 'npm', args: ['run', 'dev'], port: 5173, cwdRel: 'web', envNames: ['MODE'], ignored: ['extra'] });
    expect(web.problem).toBeUndefined();
    expect(showCommand(web.exec, web.args)).toBe('npm run dev');
    expect(api).toMatchObject({ exec: 'node', port: 3000 });
    expect(api.args[0]).toBe(path.join(tmp, 'server.js'));
  });
  it('marks what it will not run: bad ports, escaping folders, programs outside, secrets in env, repeats, no port', () => {
    launch(tmp, { configurations: [
      { name: 'low', runtimeExecutable: 'npm', port: 80 },
      { name: 'ours', runtimeExecutable: 'npm', port: 7600 },
      { name: 'out', runtimeExecutable: 'npm', port: 4000, cwd: '../elsewhere' },
      { name: 'git', runtimeExecutable: 'npm', port: 4001, cwd: '.git' },
      { name: 'prog', program: '../../etc/passwd', port: 4002 },
      { name: 'sec', runtimeExecutable: 'npm', port: 4003, env: { TOKEN: KEY } },
      { name: 'path', runtimeExecutable: 'npm', port: 4004, env: { PATH: '/tmp' } },
      { name: 'sp', runtimeExecutable: 'npm run dev', port: 4005 },
      { name: 'dup', runtimeExecutable: 'npm', port: 4006 }, { name: 'dup', runtimeExecutable: 'npm', port: 4007 },
      { name: 'noport', runtimeExecutable: 'npm' },
      { name: 'both', runtimeExecutable: 'npm', program: 'x.js', port: 4008 },
      { runtimeExecutable: 'npm', port: 4009 },
      { name: 'rel', runtimeExecutable: './../../bin/x', port: 4010 },
    ] });
    fs.mkdirSync(path.join(tmp, '.git'));
    const by = Object.fromEntries(readLaunchFile(tmp).entries.map((e, i) => [e.name + (i === 9 ? '2' : ''), e]));
    for (const k of ['low', 'ours', 'out', 'git', 'prog', 'sec', 'path', 'sp', 'dup2', 'noport', 'both', '(no name)', 'rel']) expect(by[k].problem, k).toBeTruthy();
    expect(by.dup.problem).toBeUndefined();
    expect(JSON.stringify(readLaunchFile(tmp))).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });
  it('reports a missing, unreadable, linked or huge file in plain words', () => {
    expect(readLaunchFile(tmp).state).toBe('missing');
    launch(tmp, '{ not json');
    expect(readLaunchFile(tmp)).toMatchObject({ state: 'problem', why: expect.stringContaining('could not be read') });
    launch(tmp, '{"configurations": 5}');
    expect(readLaunchFile(tmp).why).toContain('configurations');
    fs.rmSync(path.join(tmp, '.claude', 'launch.json'));
    put(path.join(tmp, 'x.json'), '{"configurations":[]}');
    fs.symlinkSync(path.join(tmp, 'x.json'), path.join(tmp, '.claude', 'launch.json'));
    expect(readLaunchFile(tmp).why).toContain('link');
    fs.rmSync(path.join(tmp, '.claude', 'launch.json'));
    launch(tmp, ' '.repeat(200 * 1024));
    expect(readLaunchFile(tmp).state).toBe('problem');
  });
  it('the shown command, pasted into a shell, gives back exactly the arguments (nothing expands)', () => {
    const args = ['run', 'dev', '--x=$(echo pwned)', '`id`', '${HOME}', "it's", 'a b', '!hist', '*.ts', '--', 'tab\there', 'back\\slash', '"q"', 'x;y', 'a&b'];
    const line = showCommand('printf', ['%s\\n', ...args]);
    const out = execFileSync('sh', ['-c', line], { encoding: 'utf8' });
    expect(out.split('\n').slice(0, -1)).toEqual(args);
    expect(showCommand('npm', ['run', 'dev'])).toBe('npm run dev');
    const folder = path.join(tmp, "with 'quote' and $x");
    fs.mkdirSync(folder);
    const cd = copyLine(folder, 'pwd', []);
    expect(execFileSync('sh', ['-c', cd], { encoding: 'utf8' }).trim()).toBe(folder);
  });
  it('a program whose name holds "=" is quoted, so the shell runs that program and never reads it as a variable to set', () => {
    const bin = path.join(tmp, 'bin-eq');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'NODE_ENV=dev'), '#!/bin/sh\necho "the program the card names"\n', { mode: 0o755 });
    const line = showCommand('NODE_ENV=dev', ['printf', '%s\\n', 'something else ran']);
    expect(line.startsWith("'NODE_ENV=dev' ")).toBe(true);
    const out = execFileSync('sh', ['-c', line], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` } });
    expect(out.trim()).toBe('the program the card names');
    expect(copyLine(tmp, 'A=b', ['sh'])).toMatch(/&& 'A=b' sh$/);
    expect(showCommand('node', ['--port=3000'])).toBe('node --port=3000'); // an argument with "=" is plain: only the first word sets a variable
  });
  it('an entry with program keeps its runtimeArgs, before the file, as node takes them', () => {
    put(path.join(tmp, 'server.js'), '');
    launch(tmp, { configurations: [{ name: 'api', program: 'server.js', runtimeArgs: ['--inspect', '--env-file=.env'], args: ['--x'], port: 3000 }] });
    const [e] = readLaunchFile(tmp).entries;
    expect(e.problem).toBeUndefined();
    expect(e.exec).toBe('node');
    expect(e.args).toEqual(['--inspect', '--env-file=.env', path.join(tmp, 'server.js'), '--x']);
    expect(copyLine(e.cwd, e.exec, e.args)).toContain('--inspect');
  });
  it('${workspaceFolder} in arguments becomes the project folder', () => {
    launch(tmp, { configurations: [{ name: 'a', runtimeExecutable: 'node', runtimeArgs: ['--env-file=${workspaceFolder}/.env'], args: ['${workspaceFolder}/x'], port: 5000 }] });
    const e = readLaunchFile(tmp).entries[0];
    expect(e.args).toEqual([`--env-file=${tmp}/.env`, `${tmp}/x`]);
  });
  it('refuses hidden characters anywhere that is shown or run, and masks odd field names', () => {
    launch(tmp, { configurations: [
      { name: 'zw\u200bname', runtimeExecutable: 'npm', port: 5001 },
      { name: 'exec', runtimeExecutable: 'np\u202em', port: 5002 },
      { name: 'arg', runtimeExecutable: 'npm', runtimeArgs: ['run\u0007'], port: 5003 },
      { name: 'cwd', runtimeExecutable: 'npm', cwd: '.\u200f', port: 5004 },
      { name: 'envname', runtimeExecutable: 'npm', port: 5005, env: { 'A\u2028B': 'x' } },
      { name: 'fine', runtimeExecutable: 'npm', port: 5006, 'odd\u202efield': 1 },
    ] });
    const e = readLaunchFile(tmp).entries;
    for (const x of e.slice(0, 5)) expect(x.problem, x.name).toBeTruthy();
    expect(e[1].problem).toContain('hidden characters');
    expect(e[5].problem).toBeUndefined();
    expect(e[5].ignored).toEqual(['?']);
  });
  it('refuses every format character, C1 control, separator and odd space in exec, args, cwd and env, so what is shown is what runs', () => {
    const odd = ['؀', '۝', '܏', '࣢', '\u{110bd}', '\u{13430}', '\u{1bca0}', '\u0085', ' ', ' ', '　', ' ', ''];
    const cfgs = odd.flatMap((ch, i) => [
      { name: `exec${i}`, runtimeExecutable: `np${ch}m`, port: 5100 + i },
      { name: `arg${i}`, runtimeExecutable: 'npm', runtimeArgs: [`run${ch}dev`], port: 5100 + i },
      { name: `parg${i}`, runtimeExecutable: 'npm', args: [`x${ch}`], port: 5100 + i },
      { name: `cwd${i}`, runtimeExecutable: 'npm', cwd: `.${ch}`, port: 5100 + i },
      { name: `env${i}`, runtimeExecutable: 'npm', port: 5100 + i, env: { MODE: `a${ch}b` } },
    ]);
    for (let k = 0; k < cfgs.length; k += 30) {
      launch(tmp, { configurations: cfgs.slice(k, k + 30) });
      for (const x of readLaunchFile(tmp).entries) expect(x.problem, x.name).toContain('hidden characters');
    }
    // A plain space in an argument is fine: it is shown quoted and as its own line.
    launch(tmp, { configurations: [{ name: 'ok', runtimeExecutable: 'npm', runtimeArgs: ['run', 'a b'], port: 5200 }] });
    const [ok] = readLaunchFile(tmp).entries;
    expect(ok.problem).toBeUndefined();
    expect(showCommand(ok.exec, ok.args)).toBe("npm run 'a b'");
  });
  it('says outside and not there apart, caps at 30 entries and says how many more', () => {
    launch(tmp, { configurations: [{ name: 'o', runtimeExecutable: 'npm', cwd: '../x', port: 5001 }, { name: 'n', runtimeExecutable: 'npm', cwd: 'nothing', port: 5002 }, { name: 'p', program: 'nope.js', port: 5003 }, { name: 'q', program: '../nope.js', port: 5004 }] });
    const e = readLaunchFile(tmp).entries;
    expect(e.map((x) => x.problem)).toEqual(['Its cwd is outside the project.', 'Its cwd is not there.', 'Its program is not there.', 'Its program is outside the project.']);
    launch(tmp, { configurations: Array.from({ length: 35 }, (_, i) => ({ name: `s${i}`, runtimeExecutable: 'npm', port: 5000 + i })) });
    const f = readLaunchFile(tmp);
    expect(f.entries).toHaveLength(30);
    expect(f.more).toBe(5);
  });
  it('a broken file reports the place only, never the file\'s text; line numbers survive block comments', () => {
    launch(tmp, `{\n /* a\n b */\n "configurations": [ SECRETWORD ] }`);
    const f = readLaunchFile(tmp);
    expect(f.why).toMatch(/near line 4, column \d+/);
    expect(f.why).not.toContain('SECRETWORD');
  });
  it('1 MB of comment text is read quickly', () => {
    const t = '// ' + 'x'.repeat(1024 * 1024) + '\n{"a":"/*"}';
    expectFast('stripComments over 1 MB', () => stripComments(t), 1500);
    expect(JSON.parse(stripComments(t))).toEqual({ a: '/*' });
  });
});

describe('the route', () => {
  let t: TestCtx; let app: FastifyInstance; let root: string; let p: string;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwplr-')));
    p = path.join(root, 'shop'); fs.mkdirSync(path.join(p, '.git'), { recursive: true });
    launch(p, { configurations: [{ name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 5173, env: { MODE: 'dev' } }, { name: 'bad', runtimeExecutable: 'npm', port: 80 }] });
    t = makeCtx([root]);
    const f = await loadFeatures(t.ctx);
    expect(featureProblems().filter((x) => x.includes('preview-launch'))).toEqual([]);
    app = await buildApp(t.ctx, [f.routes]);
  });
  afterAll(async () => { await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const q = encodeURIComponent;
  const get = (s: string, h = true) => app.inject({ method: 'GET', url: `/api/preview-launch${s}`, ...(h ? { headers: browserHeaders(t) } : {}) });

  it('lists entries with the command, folder, port and env names only; starts nothing', async () => {
    const l = (await get(`?project=${q(p)}`)).json();
    expect(l).toMatchObject({ state: 'ok' });
    expect(l.entries.map((e: { name: string }) => e.name)).toEqual(['web', 'bad']);
    expect(l.entries[0]).toMatchObject({ argv: ['npm', 'run', 'dev'], command: 'npm run dev', port: 5173, envNames: ['MODE'], problem: null });
    expect(l.entries[1].problem).toContain('Port 80');
    expect(JSON.stringify(l)).not.toContain('"dev"}');
  });
  it('has no way to start, stop or read a log: those routes do not exist', async () => {
    for (const [method, url] of [['POST', '/api/preview-launch/start'], ['POST', '/api/preview-launch/stop'], ['GET', '/api/preview-launch/log']] as const) {
      expect((await app.inject({ method, url, payload: {}, headers: browserHeaders(t) })).statusCode).toBe(404);
    }
  });
  it('a session in an own copy of the project gets the copy\'s own launch.json; a folder in no recorded copy is still refused', async () => {
    const copies = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwplr-cp-')));
    try {
      const rec = fakeOwnCopy(t.ctx.kv, p, copies);
      launch(rec.path, { configurations: [{ name: 'copyweb', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], port: 5174 }] });
      const r = await get(`?project=${q(rec.path)}`);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ project: rec.path, state: 'ok' });
      expect(r.json().entries.map((e: { name: string }) => e.name)).toEqual(['copyweb']);
      saveRecords(t.ctx.kv, {});
      expect((await get(`?project=${q(rec.path)}`)).statusCode).toBe(400);
    } finally { saveRecords(t.ctx.kv, {}); fs.rmSync(copies, { recursive: true, force: true }); fs.rmSync(path.join(p, '.git', 'worktrees'), { recursive: true, force: true }); }
  });
  it('refuses relative, outside and root project folders, and needs the login', async () => {
    for (const bad of ['', '?project=rel', `?project=${q(os.tmpdir())}`, `?project=${q(root)}`]) expect((await get(bad)).statusCode).toBe(400);
    expect([401, 403]).toContain((await get(`?project=${q(p)}`, false)).statusCode);
  });
});
