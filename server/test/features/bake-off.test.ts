import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { PROXY_SECRET } from '../../src/config.js';
import { hasSandbox, setSandboxForTests } from '../../src/lib/commandRunner.js';
import { loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { ownCopies } from '../../src/features/own-copies/copies.js';
import { cancelAllJudges, judgeCommand, judgeResult, judgeRunning, laneAsk, MAX_TOKENS, numstat, preview, previewTokensForTests, setUsageForTests, tailOf, takeToken, TOKEN_MS } from '../../src/features/bake-off/bakeoff.js';
import { byId, eraseProject, judgeOf, ofProject, put } from '../../src/features/bake-off/store.js';
import type { SessionView } from '../../src/lib/state.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The Bake-off: lanes read strictly; the cost preview's words and its token (Start refused without it, or after
// the reading changed); Start makes one own copy per lane from one commit and starts each session (never a coordinator);
// the side-by-side numbers; the judge run by CodeWorks in each copy (bubblewrap required) with its output masked; Land
// refused while a lane works, then own copies' Merge; person-only presses; the marked 404 while off.

const ENV = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const saved: Record<string, string | undefined> = {};
const gitEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...ENV });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: gitEnv() });
const write = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };

let t: TestCtx;
let app: FastifyInstance;
let restore: () => void;
let tmp: string;
let root: string;
let proj: string;
const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
const post = (url: string, payload: unknown, headers: Record<string, string> = auth()) => app.inject({ method: 'POST', url, headers, payload: payload as object });
const enc = encodeURIComponent;
const waitFor = async (fn: () => boolean, ms = 60_000) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return fn(); };

beforeAll(async () => {
  for (const k of Object.keys(ENV)) { saved[k] = process.env[k]; process.env[k] = ENV[k as keyof typeof ENV]; }
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwbake-')));
  root = path.join(tmp, 'www');
  proj = path.join(root, 'demo');
  fs.mkdirSync(proj, { recursive: true });
  git(proj, 'init', '-q');
  write(path.join(proj, 'app.js'), 'one\n');
  git(proj, 'add', '.');
  git(proj, 'commit', '-qm', 'first');
  t = makeCtx([root]);
  ownCopies(t.ctx, { root: path.join(tmp, 'copies') }); // first, so every route uses this test's copies folder
  restore = setEditionForTests('home');
  // The session logs: none in the project, 1234 tokens in each copy (never the real logs).
  setUsageForTests(async (dir) => (dir === proj ? null : { total: 1234, sessions: 1 }));
  setViaApacheForTests(viaTestHeader);
  const f = await loadFeatures(t.ctx);
  expect(f.problems).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  setViaApacheForTests(null); setUsageForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

describe('reading what was asked', () => {
  it('reads lanes and the judge command strictly', () => {
    expect(laneAsk({ model: 'sonnet', effort: 'medium', note: ' simplest ' })).toEqual({ model: 'sonnet', effort: 'medium', note: 'simplest' });
    expect(() => laneAsk({ model: '', effort: '' })).toThrow(/model/);
    expect(() => laneAsk({ model: 'opus; rm', effort: '' })).toThrow(/model/);
    // Only the models New session offers.
    expect(() => laneAsk({ model: 'gpt-5', effort: '' })).toThrow(/one of opus, sonnet, haiku/);
    expect(laneAsk({ model: 'haiku', effort: '' }).model).toBe('haiku');
    expect(() => laneAsk({ model: 'opus', effort: 'huge' })).toThrow(/Effort/);
    expect(() => laneAsk({ model: 'opus', effort: '', note: 'x'.repeat(301) })).toThrow(/at most/);
    expect(judgeCommand('  npm test ')).toBe('npm test');
    expect(judgeCommand('')).toBeNull();
    expect(() => judgeCommand('a\nb')).toThrow(/one line/);
  });
  it('counts files and lines from git\'s numstat, leaving out the copy\'s own .codeworks', () => {
    expect(numstat('3\t1\tapp.js\n-\t-\timg.png\n5\t0\t.codeworks/task.md\n')).toEqual({ files: 2, added: 3, removed: 1 });
  });
  it('reads a judge run: exit code first, the summary at its end, and the output masked', () => {
    const r = judgeResult('npm test', { exitCode: 0, timedOut: false, output: `ANTHROPIC_API_KEY=${['sk', 'ant', 'api03'].join('-')}-abcdefghijklmnopqrstuvwxyz0123456789\n 12 passed (3s)\n`, ok: true, durationMs: 10, sandboxed: true });
    expect(r).toMatchObject({ state: 'pass', reading: 'tests passed' });
    expect(r.tail).not.toContain('abcdefghijklmnop');
    expect(judgeResult('x', { exitCode: 2, timedOut: false, output: 'error TS2304: nope', ok: false, durationMs: 1, sandboxed: true })).toMatchObject({ state: 'fail', reading: 'build failed' });
    expect(judgeResult('x', { exitCode: null, timedOut: false, spawnError: 'bubblewrap is not installed', output: '', ok: false, durationMs: 0, sandboxed: false }).state).toBe('not-run');
    expect(tailOf('a\n'.repeat(10_000)).length).toBeLessThanOrEqual(4000);
  });
  it('keeps the very last lines of a long run, its summary line included', () => {
    const out = Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n') + '\nTests: 3 failed, 97 passed, 100 total\n';
    const tail = tailOf(out);
    expect(tail.length).toBeLessThanOrEqual(4000);
    expect(tail.endsWith('Tests: 3 failed, 97 passed, 100 total')).toBe(true);
    expect(tail).toContain('line 199 ');
    expect(tail).not.toContain('line 0 ');
    // One line longer than the limit: what masking makes of it, never more than the limit.
    expect(tailOf('y'.repeat(9000)).length).toBeLessThanOrEqual(4000);
  });
});

describe('the cost preview', () => {
  it('says plainly what it knows for the account the lanes start on, and its token is used once for exactly what it was given for', async () => {
    t.ctx.snapshot.limits = null;
    const none = await preview(t.ctx, proj, 2);
    expect(none.stale).toBe(true);
    expect(none.account).toBe('1');
    expect(none.lines[0]).toMatch(/starts on the .+ account/);
    expect(none.lines.join(' ')).toMatch(/no usage reading for it yet/);
    expect(none.lines.join(' ')).toMatch(/2 lanes draw these windows about 2 times as fast/);
    expect(none.lines.join(' ')).toMatch(/No estimate yet/);
    // The stored reset times are ISO strings (or '' when /usage's time could not be read): shown as a local clock time, never raw.
    const soon = new Date(Date.now() + 2 * 3600_000);
    const later = new Date(Date.now() + 3 * 86_400_000);
    t.ctx.snapshot.limits = { at: Date.now(), fiveHour: { percent: 40, resetsAt: soon.toISOString() }, week: { percent: 10, resetsAt: later.toISOString() } };
    const now = await preview(t.ctx, proj, 2);
    expect(now.stale).toBe(false);
    const clockOf = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, '').toLowerCase();
    expect(now.lines[1]).toMatch(/40% used, resets /);
    expect(now.lines[1]).toContain(clockOf(soon));
    expect(now.lines[1]).not.toContain(soon.toISOString());
    expect(now.lines[2]).toContain(later.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }));
    expect(now.lines[2]).not.toContain(later.toISOString());
    // A reset time that could not be read leaves the "resets" part out, never "resets .".
    t.ctx.snapshot.limits = { at: Date.now(), fiveHour: { percent: 42, resetsAt: '' }, week: { percent: 10, resetsAt: 'not a time' } };
    const unread = await preview(t.ctx, proj, 2);
    expect(unread.lines[1]).toBe('Its 5-hour window: 42% used.');
    expect(unread.lines[2]).toBe('Its weekly window: 10% used.');
    expect(now.token).not.toBe(none.token);
    await expect(preview(t.ctx, proj, 4)).rejects.toThrow(/2 or 3/);
    // One use, and only for its project, lanes and account.
    expect(takeToken(now.token, { project: proj, lanes: 3, account: '1' })).toBe(false);
    expect(takeToken(now.token, { project: proj, lanes: 2, account: '1' })).toBe(false); // spent by the wrong try above
    const fresh = await preview(t.ctx, proj, 2);
    expect(takeToken(fresh.token, { project: proj, lanes: 2, account: '1' })).toBe(true);
    expect(takeToken(fresh.token, { project: proj, lanes: 2, account: '1' })).toBe(false);
    const old = await preview(t.ctx, proj, 2, Date.now() - TOKEN_MS - 1000);
    expect(takeToken(old.token, { project: proj, lanes: 2, account: '1' })).toBe(false);
  });
});

describe('a bake-off from start to land', () => {
  it('starts one copy and one session per lane, from one commit, never a coordinator, only after the cost was seen', async () => {
    const lanes = [{ model: 'opus', effort: 'high', note: '' }, { model: 'sonnet', effort: 'medium', note: 'use the simplest approach' }];
    let n = 0;
    const start = vi.spyOn(t.ctx.sessions, 'start').mockImplementation(async () => ({ tmux: `cw-demo-${++n}`, sessionId: `S${n}` }));
    // A program on this box (not the person's browser through Apache) is refused, and so is a Start without the cost.
    expect((await post('/api/bake-off/start', { project: proj, task: 'Add a cart', lanes }, { cookie: t.cookie, 'x-csrf-token': t.csrf })).statusCode).toBe(403);
    expect((await post('/api/bake-off/start', { project: proj, task: 'Add a cart', lanes })).statusCode).toBe(409);
    const cost = (await get(`/api/bake-off/preview?project=${enc(proj)}&lanes=2`)).json();
    const r = await post('/api/bake-off/start', { project: proj, task: 'Add a cart', lanes, judge: 'test -f done.txt', preview: cost.token });
    expect(r.statusCode, r.body).toBe(200);
    // The same token again (a double press) starts nothing.
    expect((await post('/api/bake-off/start', { project: proj, task: 'Add a cart', lanes, preview: cost.token })).statusCode).toBe(409);
    expect(start).toHaveBeenCalledTimes(2);
    const calls = start.mock.calls.map((c) => c[0]);
    expect(calls.every((c) => c.coordinator === false && c.ownCopy && c.project === c.ownCopy.path && c.account === '1')).toBe(true);
    expect(calls.map((c) => c.snapshot)).toEqual([undefined, false]);
    expect(calls.map((c) => [c.model, c.effort, c.prompt])).toEqual([['opus', 'high', 'Add a cart'], ['sonnet', 'medium', 'Add a cart\n\nuse the simplest approach']]);
    const b = r.json().bakeoff;
    expect(new Set(calls.map((c) => c.ownCopy!.base)).size).toBe(1);
    expect(b.base).toBe(calls[0].ownCopy!.base);
    expect(judgeOf(t.ctx.kv, proj)).toBe('test -f done.txt');
    expect(ofProject(t.ctx.kv, proj).map((x) => x.id)).toContain(b.id);
  });

  it('shows each lane\'s work side by side, runs the judge in each copy, and lands the one picked', async () => {
    const b = ofProject(t.ctx.kv, proj)[0];
    const [one, two] = b.lanes;
    // Lane one commits a file the judge looks for; lane two commits something else.
    write(path.join(one.copy, 'done.txt'), 'yes\n');
    git(one.copy, 'add', 'done.txt'); git(one.copy, 'commit', '-qm', 'done');
    write(path.join(two.copy, 'app.js'), 'one\ntwo\nthree\n');
    git(two.copy, 'commit', '-qam', 'more');
    const views = (status: SessionView['status']) => [{ id: one.sessionId, status, lastEventAt: b.at + 60_000 }, { id: two.sessionId, status: 'idle' }] as unknown as SessionView[];
    vi.spyOn(t.ctx.sessions, 'list').mockReturnValue(views('working'));
    const list = (await get(`/api/bake-off?project=${enc(proj)}`)).json();
    const shown = list.bakeoffs.find((x: { id: string }) => x.id === b.id).lanes;
    expect(shown[0]).toMatchObject({ status: 'working', commits: 1, files: 1, added: 1, removed: 0, tookMs: 60_000, tokens: 1234 });
    expect(shown[1]).toMatchObject({ status: 'idle', commits: 1, files: 1, added: 2 });
    // Land waits while a lane works.
    expect((await post('/api/bake-off/land', { id: b.id, copy: one.copy })).statusCode).toBe(409);
    vi.spyOn(t.ctx.sessions, 'list').mockReturnValue(views('idle'));
    if (hasSandbox()) {
      // The copy is read-only for the judge: a write there fails, so the judge can't change what is landed.
      expect((await post('/api/bake-off/judge', { id: b.id, command: 'touch made.txt' })).statusCode).toBe(200);
      expect(await waitFor(() => !judgeRunning(b.id))).toBe(true);
      expect(byId(t.ctx.kv, b.id)!.lanes.map((l) => l.judge?.state)).toEqual(['fail', 'fail']);
      expect(fs.existsSync(path.join(one.copy, 'made.txt'))).toBe(false);
      expect((await post('/api/bake-off/judge', { id: b.id, command: 'test -f done.txt' })).statusCode).toBe(200);
      expect(await waitFor(() => !judgeRunning(b.id))).toBe(true);
      const judged = byId(t.ctx.kv, b.id)!.lanes;
      expect(judged.map((l) => l.judge?.state), JSON.stringify(judged.map((l) => l.judge))).toEqual(['pass', 'fail']);
      expect(judged[0].judge!.sandboxed).toBe(true);
      expect(judged[0].judge!.head).toMatch(/^[0-9a-f]{40}$/);
      // A later commit makes that result stale.
      write(path.join(two.copy, 'later.txt'), 'x\n');
      git(two.copy, 'add', 'later.txt'); git(two.copy, 'commit', '-qm', 'later');
      const after = (await get(`/api/bake-off?project=${enc(proj)}`)).json().bakeoffs.find((x: { id: string }) => x.id === b.id).lanes;
      expect(after.map((l: { judgeStale?: boolean }) => !!l.judgeStale)).toEqual([false, true]);
      // While the judge runs: Land waits, and a second press starts nothing and saves no new command.
      expect((await post('/api/bake-off/judge', { id: b.id, command: 'sleep 2' })).json().started).toBe(true);
      expect((await post('/api/bake-off/land', { id: b.id, copy: one.copy })).statusCode).toBe(409);
      expect((await post('/api/bake-off/judge', { id: b.id, command: 'echo other' })).json().started).toBe(false);
      expect(judgeOf(t.ctx.kv, proj)).toBe('sleep 2');
      expect(await waitFor(() => !judgeRunning(b.id))).toBe(true);
    }
    const landed = await post('/api/bake-off/land', { id: b.id, copy: one.copy });
    expect(landed.statusCode, landed.body).toBe(200);
    expect(landed.json().merged).toBe(true);
    expect(fs.existsSync(path.join(proj, 'done.txt'))).toBe(true);
    expect(byId(t.ctx.kv, b.id)!.landed?.copy).toBe(one.copy);
    expect((await post('/api/bake-off/land', { id: b.id, copy: two.copy })).statusCode).toBe(409);
    // Keep marks a lane; a session can't press it.
    expect((await post('/api/bake-off/keep', { id: b.id, copy: two.copy }, { cookie: t.cookie, 'x-csrf-token': t.csrf })).statusCode).toBe(403);
    expect((await post('/api/bake-off/keep', { id: b.id, copy: two.copy })).statusCode).toBe(200);
    expect(byId(t.ctx.kv, b.id)!.lanes[1].kept).toBe(true);
  }, 120_000);

  it('keeps the lanes that started when one can\'t, taking its copy back', async () => {
    let n = 0;
    vi.spyOn(t.ctx.sessions, 'start').mockImplementation(async () => { if (++n === 2) throw new Error('tmux said no'); return { tmux: `cw-demo-x${n}`, sessionId: `X${n}` }; });
    const before = ownCopies(t.ctx).ofProject(proj).length;
    const cost = (await get(`/api/bake-off/preview?project=${enc(proj)}&lanes=3`)).json();
    const r = await post('/api/bake-off/start', { project: proj, task: 'Try three', lanes: [{ model: 'opus', effort: '' }, { model: 'sonnet', effort: '' }, { model: 'haiku', effort: '' }], preview: cost.token });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().problems.join(' ')).toMatch(/Lane 2 \(sonnet\) didn't start: tmux said no/);
    expect(r.json().bakeoff.lanes.map((l: { model: string }) => l.model)).toEqual(['opus', 'haiku']);
    expect(ownCopies(t.ctx).ofProject(proj).length).toBe(before + 2);
  });

  it('says the judge couldn\'t run where bubblewrap is missing', async () => {
    const b = ofProject(t.ctx.kv, proj)[0];
    setSandboxForTests(false);
    try {
      expect((await post('/api/bake-off/judge', { id: b.id, command: 'true' })).statusCode).toBe(200);
      expect(await waitFor(() => !judgeRunning(b.id))).toBe(true);
      expect(byId(t.ctx.kv, b.id)!.lanes.map((l) => l.judge?.state)).toEqual(['not-run', 'not-run']);
    } finally { setSandboxForTests(null); }
  });

  it('refuses Start and Land while Own-copy sessions is off, and says so', async () => {
    const b = ofProject(t.ctx.kv, proj)[0];
    expect((await setFeature(app, t, 'own-copies', false)).statusCode).toBe(200);
    try {
      expect((await get(`/api/bake-off?project=${enc(proj)}`)).json().ownCopies).toBe(false);
      const cost = (await get(`/api/bake-off/preview?project=${enc(proj)}&lanes=2`)).json();
      const s = await post('/api/bake-off/start', { project: proj, task: 'x', lanes: [{ model: 'opus', effort: '' }, { model: 'sonnet', effort: '' }], preview: cost.token });
      expect(s.statusCode).toBe(409);
      expect(s.json().error).toMatch(/Own-copy sessions is turned off/);
      const l = await post('/api/bake-off/land', { id: b.id, copy: b.lanes[0].copy });
      expect(l.statusCode).toBe(409);
      expect(l.json().error).toMatch(/turned off/);
    } finally { expect((await setFeature(app, t, 'own-copies', true)).statusCode).toBe(200); }
  });

  it('answers the marked 404 while off', async () => {
    expect((await setFeature(app, t, 'bake-off', false)).statusCode).toBe(200);
    try {
      const r = await get(`/api/bake-off?project=${enc(proj)}`);
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('bake-off');
    } finally { expect((await setFeature(app, t, 'bake-off', true)).statusCode).toBe(200); }
  });
});

describe('round two fixes', () => {
  const two = [{ model: 'opus', effort: '', note: '' }, { model: 'sonnet', effort: '', note: '' }];
  const startTwo = async (task: string) => {
    const cost = (await get(`/api/bake-off/preview?project=${enc(proj)}&lanes=2`)).json();
    const r = await post('/api/bake-off/start', { project: proj, task, lanes: two, preview: cost.token });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().bakeoff as ReturnType<typeof byId> & object;
  };

  it('sweeps expired preview tokens on every preview and keeps at most MAX_TOKENS', async () => {
    const before = previewTokensForTests();
    await preview(t.ctx, proj, 2, Date.now() - TOKEN_MS - 1000);
    expect(previewTokensForTests()).toBe(before + 1);
    await preview(t.ctx, proj, 2);
    expect(previewTokensForTests()).toBe(before + 1); // the expired one went, the new one came
    for (let i = 0; i < MAX_TOKENS + 5; i++) await preview(t.ctx, proj, 2);
    expect(previewTokensForTests()).toBe(MAX_TOKENS);
  });

  it('saves the bake-off as soon as a lane\'s session runs, so a restart during Start never leaves it unknown', async () => {
    let n = 0;
    let seenAtSecond: string[] | undefined;
    vi.spyOn(t.ctx.sessions, 'start').mockImplementation(async () => {
      if (++n === 2) seenAtSecond = ofProject(t.ctx.kv, proj).find((b) => b.task === 'Saved early')?.lanes.map((l) => l.sessionId);
      return { tmux: `cw-early-${n}`, sessionId: `E${n}` };
    });
    const b = await startTwo('Saved early');
    expect(seenAtSecond).toEqual(['E1']);
    expect(byId(t.ctx.kv, b.id)!.lanes.map((l) => l.sessionId)).toEqual(['E1', 'E2']);
  });

  it('keeps what was done to a bake-off while Start still runs (Keep, a judge command, a judge result)', async () => {
    let n = 0;
    vi.spyOn(t.ctx.sessions, 'start').mockImplementation(async () => {
      if (++n === 2) {
        // Another tab acts on the record saved after lane one, before lane two's save.
        const cur = ofProject(t.ctx.kv, proj).find((x) => x.task === 'Acted on early')!;
        const judged = { command: 'npm test', state: 'pass', at: 1, durationMs: 1, exitCode: 0, tail: '' } as unknown as NonNullable<typeof cur.lanes[0]['judge']>;
        put(t.ctx.kv, { ...cur, judge: 'npm test', lanes: cur.lanes.map((l) => ({ ...l, kept: true, judge: judged })) });
      }
      return { tmux: `cw-acted-${n}`, sessionId: `A${n}` };
    });
    const b = await startTwo('Acted on early');
    const saved = byId(t.ctx.kv, b.id)!;
    expect(saved.lanes.map((l) => l.sessionId)).toEqual(['A1', 'A2']);
    expect(saved.judge).toBe('npm test');
    expect(saved.lanes[0].kept).toBe(true);
    expect(saved.lanes[0].judge?.command).toBe('npm test');
    expect(saved.lanes[1].kept).toBeUndefined();
  });

  it('a bake-off removed while Start still runs (Delete project) is not put back by the next lane\'s save', async () => {
    let n = 0;
    let id = '';
    vi.spyOn(t.ctx.sessions, 'start').mockImplementation(async () => {
      if (++n === 2) {
        const cur = ofProject(t.ctx.kv, proj).find((x) => x.task === 'Removed early')!;
        id = cur.id;
        eraseProject(t.ctx.kv, proj);
      }
      return { tmux: `cw-gone-${n}`, sessionId: `G${n}` };
    });
    await startTwo('Removed early');
    expect(id).not.toBe('');
    expect(byId(t.ctx.kv, id)).toBeUndefined();
  });

  it('follows a lane\'s session through /clear: the card shows it working and Land waits', async () => {
    let n = 0;
    vi.spyOn(t.ctx.sessions, 'start').mockImplementation(async () => ({ tmux: `cw-clr-${++n}`, sessionId: `C${n}` }));
    const b = await startTwo('Clear in a lane');
    const [one, second] = b.lanes;
    // /clear in lane one's pane: the old id is done and has no pane; the pane now runs C1b, working, in the same copy.
    vi.spyOn(t.ctx.sessions, 'list').mockReturnValue([
      { id: one.sessionId, status: 'done', cwd: one.copy, project: one.copy },
      { id: 'C1b', status: 'working', tmux: one.tmux, cwd: one.copy, project: one.copy, lastEventAt: b.at + 5000 },
      { id: second.sessionId, status: 'idle', tmux: second.tmux, cwd: second.copy, project: second.copy },
    ] as unknown as SessionView[]);
    vi.spyOn(t.ctx.sessions, 'claudeIdFor').mockImplementation((tm: string) => (tm === one.tmux ? 'C1b' : tm === second.tmux ? second.sessionId : undefined));
    const shown = (await get(`/api/bake-off?project=${enc(proj)}`)).json().bakeoffs.find((x: { id: string }) => x.id === b.id).lanes;
    expect(shown[0].status).toBe('working');
    const l = await post('/api/bake-off/land', { id: b.id, copy: second.copy });
    expect(l.statusCode, l.body).toBe(409);
    expect(l.json().error).toMatch(/still working/);
    // A pane name now used by a session in another folder is not the lane's.
    vi.spyOn(t.ctx.sessions, 'list').mockReturnValue([
      { id: one.sessionId, status: 'idle', cwd: one.copy, project: one.copy },
      { id: 'other', status: 'working', tmux: one.tmux, cwd: '/somewhere/else', project: '/somewhere/else' },
    ] as unknown as SessionView[]);
    vi.spyOn(t.ctx.sessions, 'claudeIdFor').mockImplementation((tm: string) => (tm === one.tmux ? 'other' : undefined));
    const again = (await get(`/api/bake-off?project=${enc(proj)}`)).json().bakeoffs.find((x: { id: string }) => x.id === b.id).lanes;
    expect(again[0].status).toBe('idle');
  });

  it.runIf(hasSandbox())('saves nothing for a judge run that was stopped (the feature turned off, CodeWorks stopping)', async () => {
    let n = 0;
    vi.spyOn(t.ctx.sessions, 'start').mockImplementation(async () => ({ tmux: `cw-stop-${++n}`, sessionId: `T${n}` }));
    vi.spyOn(t.ctx.sessions, 'list').mockReturnValue([]);
    const b = await startTwo('Judge stopped');
    expect((await post('/api/bake-off/judge', { id: b.id, command: 'sleep 20' })).json().started).toBe(true);
    await new Promise((r) => setTimeout(r, 800));
    cancelAllJudges();
    expect(await waitFor(() => !judgeRunning(b.id), 15_000)).toBe(true);
    expect(byId(t.ctx.kv, b.id)!.lanes.map((l) => l.judge)).toEqual([undefined, undefined]);
  }, 30_000);
});
