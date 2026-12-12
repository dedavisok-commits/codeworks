import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import tempSpaceRoutes from '../src/routes/tempSpace.js';
import {
  ALERT_PERCENT, ENDED_DAYS, SOON_GAP_MS, SYSTEM_ENTRY, WALK_MIN_GAP_MS, cleanName, defaultAttribution, groupLoose, limitOf, loosePattern, projectOfSlug,
  runMeasure, slugOf, summarize, tempSpace, TempSpace, type Attribution, type RawMeasure, type TempState,
} from '../src/services/tempSpace.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Temp space: made-up measurements, and one real run of the measuring script on a throwaway folder (removed after).

const GB = 1024 ** 3;
const raw = (o: Partial<RawMeasure> = {}): RawMeasure => ({
  uid: 1000, quota: { hard: 12 * GB, soft: 12 * GB, used: 6 * GB, files: 300_000, fileHard: 0 }, fs: { size: 15 * GB, avail: 9 * GB, used: 6 * GB }, ...o,
});

describe('loosePattern: one line for thousands of temp entries one program made', () => {
  it('turns the made-up end of a name into "…"', () => {
    expect(loosePattern('prop-k3j2h1')).toBe('prop-…');
    expect(loosePattern('prop-x9q2')).toBe('prop-…');
    expect(loosePattern('prop-_ab12cd')).toBe('prop-…');
    expect(loosePattern('cwprov-AbCdEf')).toBe('cwprov-…');
    expect(loosePattern('cw-pin-x9z')).toBe('cw-pin-…');
    expect(loosePattern('cwtest-123-abc4')).toBe('cwtest-…');
    expect(loosePattern('hw-check-2cpsm_z_Q4')).toBe('hw-check-…');
    expect(loosePattern('report-1a2b.json')).toBe('report-….json');
    expect(loosePattern('tmpk2j3h4l5')).toBe('tmp…');
    expect(loosePattern('tmpabcdefgh')).toBe('tmp…');
    expect(loosePattern('session42ab')).toBe('session…');
    expect(loosePattern('3f2a9c1e-7b4d-4e8f-9a61-2d4c8e1f7a30')).toBe('…'); // made up from end to end
  });
  it('leaves a name with nothing made up as it is', () => {
    for (const n of ['pytest-of-sam', 'node-compile-cache', 'loose.txt', 'hsperfdata_sam', 'manual']) expect(loosePattern(n)).toBe(n);
  });
  it('keeps names safe to show: no control characters, not too long', () => {
    expect(cleanName('a\u001b[31mb\nc')).toBe('a?[31mb?c');
    expect(cleanName('x'.repeat(300)).length).toBe(120);
    expect(cleanName(`a${String.fromCharCode(0x202e)}b${String.fromCharCode(0x200b)}c`)).toBe('a?b?c'); // text-turning and hidden characters
  });
});

describe('groupLoose', () => {
  it('groups by pattern, biggest first, and counts what is left out', () => {
    const rows: NonNullable<RawMeasure['top']> = [
      ['prop-a1', 100, 2, 10, 1], ['prop-b2', 300, 2, 20, 1], ['big.iso', 1000, 1, 5, 0], ['x1-a', 1, 1, 1, 0], ['only', 2, 1, 1, 0],
    ];
    const g = groupLoose(rows, 2);
    expect(g.bytes).toBe(1403);
    expect(g.count).toBe(5);
    expect(g.patterns).toEqual([
      { pattern: 'big.iso', count: 1, dirs: 0, bytes: 1000, files: 1, newest: 5000 },
      { pattern: 'prop-…', count: 2, dirs: 2, bytes: 400, files: 4, newest: 20_000 },
    ]);
    expect(g.more).toBe(2);
  });
  it('puts a name whose made-up part has no digit with the others that start the same way, three or more', () => {
    const g = groupLoose([['prop-k3j2h1', 1, 1, 1, 1], ['prop-dbagxkqe', 1, 1, 1, 1], ['prop-qqqq', 1, 1, 1, 1], ['node-cache', 1, 1, 1, 1], ['node-modules', 1, 1, 1, 1]]);
    expect(g.patterns.map((p) => [p.pattern, p.count])).toEqual([['prop-…', 3], ['node-cache', 1], ['node-modules', 1]]);
    const files = groupLoose([['data.json', 1, 1, 1, 0], ['data.csv', 1, 1, 1, 0], ['data.bak', 1, 1, 1, 0]]); // named by hand: kept apart
    expect(files.patterns.map((p) => p.pattern).sort()).toEqual(['data.bak', 'data.csv', 'data.json']);
  });
  it("counts programs' own entries apart and never lists them", () => {
    for (const n of ['tmux-1000', 'ssh-XXXXa1b2', '.X11-unix', 'systemd-private-abc', 'claude-1000', '.org.chromium.Chromium.x1', 'puppeteer_dev_chrome_profile-a1']) expect(SYSTEM_ENTRY.test(n)).toBe(true);
    for (const n of ['prop-a1', 'cwtest-1', 'pytest-of-sam', 'tmpab12cd34', 'claude-test-x', 'playwright-artifacts-1a']) expect(SYSTEM_ENTRY.test(n)).toBe(false); // test leftovers stay listed
    const g = groupLoose([['tmux-1000', 0, 3, 1, 1], ['ssh-ab12', 4096, 2, 1, 1], ['prop-a1', 10, 1, 1, 1]]);
    expect(g.patterns.map((p) => p.pattern)).toEqual(['prop-…']);
    expect([g.count, g.bytes]).toEqual([1, 10]);
    expect(g.system).toEqual({ bytes: 4096, count: 2 });
  });
});

describe('limitOf: the quota, else the space as a whole', () => {
  it('uses the hard limit, or the soft one when only that is set', () => {
    expect(limitOf(raw())).toEqual({ source: 'quota', bytes: 12 * GB, used: 6 * GB, percent: 50, files: 300_000 });
    expect(limitOf(raw({ quota: { hard: 0, soft: 4 * GB, used: GB, files: 1, fileHard: 10 } }))).toMatchObject({ source: 'quota', bytes: 4 * GB, percent: 25, fileLimit: 10 });
  });
  it('falls back to how full the space is, and says why', () => {
    const none = limitOf(raw({ quota: { hard: 0, soft: 0, used: GB, files: 1, fileHard: 0 } }));
    expect(none).toMatchObject({ source: 'filesystem', bytes: 15 * GB, used: 6 * GB, percent: 40 });
    expect(none?.note).toMatch(/no per-user limit/);
    const failed = limitOf(raw({ quota: null, quotaError: 'No such process' }));
    expect(failed?.note).toMatch(/couldn't be read \(No such process\)/);
    expect(limitOf({ quota: null, fs: null })).toBeNull();
  });
});

describe('projectOfSlug: whose session folder it is', () => {
  const a: Attribution = {
    projects: [{ name: 'notes', path: '/srv/www/notes' }, { name: 'test', path: '/srv/www/test' }, { name: 'my_app', path: '/srv/www/my_app' }, { name: 'my-app', path: '/srv/www/my-app' }],
    sessions: [{ id: 'known', project: '/srv/www/notes', folders: ['/srv/www/notes/desk-a'], running: true }, { id: 'folder', project: null, folders: ['/home/x'], running: true }],
  };
  it('a known session: the project it was started in', () => {
    expect(projectOfSlug('-anything', 'known', a)).toBe('/srv/www/notes');
    expect(projectOfSlug(slugOf('/srv/www/notes'), 'folder', a)).toBeNull();
  });
  it("an ended one: its folder's project, a folder a known session ran in, or a hidden folder inside a project", () => {
    expect(slugOf('/srv/www/notes/.claude/worktrees/wf-1')).toBe('-srv-www-notes--claude-worktrees-wf-1');
    expect(projectOfSlug('-srv-www-notes', 'gone', a)).toBe('/srv/www/notes');
    expect(projectOfSlug('-srv-www-notes-desk-a', 'gone', a)).toBe('/srv/www/notes');
    expect(projectOfSlug('-srv-www-notes--claude-worktrees-wf-1', 'gone', a)).toBe('/srv/www/notes');
  });
  it("a folder beside a project whose slug only starts like it, or a slug two projects share: no project's", () => {
    expect(projectOfSlug('-srv-www-test-askfix-panel-1', 'gone', a)).toBeNull();
    expect(projectOfSlug('-srv-www-my-app', 'gone', a)).toBeNull();
    expect(projectOfSlug('-srv-www-my-app--worktrees-x', 'gone', a)).toBeNull();
  });
});

describe('summarize', () => {
  const a: Attribution = {
    projects: [{ name: 'demo', path: '/srv/www/demo' }, { name: 'other', path: '/srv/www/other' }],
    sessions: [{ id: 's1', project: '/srv/www/demo', folders: ['/srv/www/demo'], running: true }],
  };
  const r = raw({
    top: [['prop-a1', 4 * GB, 10, 100, 1], ['other-x1', GB, 1, 1, 0], ['tmux-1000', 4096, 2, 1, 1]],
    sessions: [
      ['-srv-www-demo', 's1', GB, 5, 50, [['scratchpad', GB / 2, 3, 50, [['scratchpad/big', GB / 2 - 1, 1, 50]]], ['tasks', GB / 4, 2, 40, []]]],
      ['-srv-www-demo', 's2', 2 * GB, 1, 60, []],
      ['-srv-www-other', 's3', GB / 8, 1, 60, []],
      ['-elsewhere', 's4', 10, 1, 60, []],
    ],
    shared: [['bundled-skills', 1000, 3, 1]],
    took: 1.25,
  });
  it('adds up the sessions by project, the loose files by pattern, and what the walk could not see', () => {
    const { state, items, looseItems } = summarize(r, a, '/tmp', 5000);
    expect(state.limit?.percent).toBe(50);
    expect(state.took).toBe(1250);
    expect(state.base).toBe('/tmp/claude-1000');
    expect(state.sessions.map((s) => [s.id, s.project, !!s.ended])).toEqual([['s2', '/srv/www/demo', true], ['s1', '/srv/www/demo', false], ['s3', '/srv/www/other', true], ['s4', null, true]]);
    expect(state.sessions.find((s) => s.id === 's1')?.newest).toBe(50_000);
    const [demo, other] = ['s1', 's3'].map((id) => state.sessions.find((s) => s.id === id)!.project!);
    expect(state.projects).toEqual([{ path: demo, name: 'demo', bytes: 3 * GB, sessions: 2 }, { path: other, name: 'other', bytes: GB / 8, sessions: 1 }]);
    expect(state.loose.patterns.map((p) => p.pattern)).toEqual(['prop-…', 'other-…']);
    expect(state.loose.bytes).toBe(5 * GB);
    expect(state.system).toEqual({ bytes: 4096, count: 1 });
    expect(looseItems.map((i) => i.path)).toEqual(['/tmp/prop-a1', '/tmp/other-x1']); // not tmux's
    expect(state.shared).toEqual({ bytes: 1000, files: 3 });
    expect(state.seen).toBe(5 * GB + 4096 + 1000 + 3 * GB + GB / 8 + 10);
    expect(state.unseen).toBe(0); // the quota says 6 GB, the walk found more (it came in meanwhile)
    expect(items.get('s1')).toEqual([
      { path: 'scratchpad', bytes: GB / 2, files: 3, newest: 50_000, inside: [{ path: 'scratchpad/big', bytes: GB / 2 - 1, files: 1, newest: 50_000 }] },
      { path: 'tasks', bytes: GB / 4, files: 2, newest: 40_000 },
    ]);
  });
  it('counts what the quota charges and the walk could not find', () => {
    const { state } = summarize(raw({ top: [['a', GB, 1, 1, 0]] }), a, '/tmp', 1);
    expect(state.unseen).toBe(5 * GB);
  });
});

describe('the measuring script, on a throwaway folder', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-tempspace-test-'));
    const uid = process.getuid?.() ?? 1000;
    const sess = path.join(root, `claude-${uid}`, '-srv-www-demo', 'sid-1');
    fs.mkdirSync(path.join(sess, 'scratchpad', 'deep', 'deeper'), { recursive: true });
    fs.writeFileSync(path.join(sess, 'scratchpad', 'deep', 'deeper', 'f.bin'), Buffer.alloc(64 * 1024, 1));
    fs.writeFileSync(path.join(sess, 'scratchpad', 'small.txt'), 'x');
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(sess, `out-${i}.txt`), 'y'); // more than it keeps
    fs.mkdirSync(path.join(root, `claude-${uid}`, 'bundled-skills'));
    fs.writeFileSync(path.join(root, `claude-${uid}`, 'bundled-skills', 's.md'), 'x');
    fs.mkdirSync(path.join(root, 'prop-a1b2'));
    fs.writeFileSync(path.join(root, 'prop-a1b2', 'big'), Buffer.alloc(32 * 1024, 1));
    fs.linkSync(path.join(root, 'prop-a1b2', 'big'), path.join(root, 'prop-a1b2', 'big-again')); // a hard link counts once
    fs.symlinkSync('/etc', path.join(root, 'link')); // never followed
  });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('reads the space and walks it: sessions with their items, Claude Code\'s shared files, the loose entries', async () => {
    const r = await runMeasure(root, 'walk');
    expect(r.fs?.size).toBeGreaterThan(0);
    expect(r.quota === null ? typeof r.quotaError : 'quota').toBeTruthy();
    expect(r.sessions).toHaveLength(1);
    const [slug, id, bytes, files, , rows] = r.sessions![0];
    expect([slug, id]).toEqual(['-srv-www-demo', 'sid-1']);
    expect(bytes).toBeGreaterThanOrEqual(64 * 1024);
    expect(files).toBe(26); // sid-1, scratchpad, deep, deeper, f.bin, small.txt and 20 outputs, none twice
    expect(rows.length).toBe(12); // the biggest 2 × 6 entries of the folder, not all 21
    const pad = rows.find((x) => x[0] === 'scratchpad')!;
    expect(pad[1]).toBeGreaterThanOrEqual(64 * 1024);
    expect(pad[4].map((x) => x[0])).toEqual(['scratchpad/deep', 'scratchpad/small.txt']); // biggest first, one level in
    expect(r.shared?.map((x) => x[0])).toEqual(['bundled-skills']);
    const prop = r.top!.find((x) => x[0] === 'prop-a1b2')!;
    expect(prop[1]).toBeGreaterThanOrEqual(32 * 1024);
    expect(prop[1]).toBeLessThan(64 * 1024); // the hard link isn't counted twice
    expect(prop[4]).toBe(1);
    expect(r.top!.find((x) => x[0] === 'link')).toEqual(['link', 0, 1, expect.any(Number), 0]);
  });
  it('walks a tree deeper than Python lets a function call itself, and leaves nothing behind', async () => {
    // A tree this deep, left behind in a folder that gets backed up, made a nightly backup fail for weeks
    // (2026-11-12: `du` could not get past one). So it only ever goes in the system's own temp folder (/tmp), whatever
    // TMPDIR says, it is only as deep as the check needs (Python stops a function calling itself at 1000 levels), and
    // it is removed the moment this test ends, pass or fail, not when the file's tests end.
    const DEPTH = 1100;
    const sysTmp = fs.realpathSync('/tmp');
    const mine = fs.realpathSync(os.tmpdir());
    const base = mine === sysTmp || mine.startsWith(sysTmp + path.sep) ? mine : sysTmp;
    const deepRoot = fs.mkdtempSync(path.join(base, 'cw-tempspace-deep-'));
    try {
      let d = path.join(deepRoot, 'deep-tree');
      for (let i = 0; i < DEPTH; i++) d = path.join(d, 'd');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'leaf'), 'z');
      const r = await runMeasure(deepRoot, 'walk');
      expect(r.top!.find((x) => x[0] === 'deep-tree')![2]).toBe(DEPTH + 2); // every level and the leaf
    } finally {
      fs.rmSync(deepRoot, { recursive: true, force: true });
    }
    expect(fs.existsSync(deepRoot)).toBe(false);
  });
  it('a quota reading alone does not walk', async () => {
    const r = await runMeasure(root, 'quota');
    expect(r.top).toBeUndefined();
    expect(r.fs?.size).toBeGreaterThan(0);
  });
  it("a failure says the script's own words, not the command", async () => {
    await expect(runMeasure(path.join(root, 'no-such-folder'), 'walk')).rejects.toThrow(/^FileNotFoundError: /);
  });
});

describe('TempSpace: the background reader', () => {
  let t: TestCtx;
  let clock: number;
  let next: RawMeasure;
  let calls: string[];
  let sent: Array<Record<string, unknown>>;
  beforeEach(() => {
    t = makeCtx();
    clock = 1_000_000;
    next = raw({ top: [], sessions: [['-srv-www-demo', 's1', GB, 1, 1, [['tasks', GB, 1, 1, []]]]], shared: [] });
    calls = [];
    sent = [];
    t.ctx.bus.on('broadcast', (m: Record<string, unknown>) => { if (m.t === 'tempSpace' || m.t === 'tempLimit') sent.push(m); });
  });
  afterEach(async () => { await t.cleanup(); });
  const attribution = (): Attribution => ({ projects: [{ name: 'demo', path: '/srv/www/demo' }], sessions: [] });
  const make = () => new TempSpace(t.ctx, { now: () => clock, measure: async (_r, mode) => { calls.push(mode); return next; }, attribution });
  const full = () => sent.filter((m) => m.t === 'tempSpace').map((m) => m.tempSpace as TempState);

  it('reads the limit (a small message every minute), walks (everything, to every window and the hello snapshot)', async () => {
    const s = make();
    await s.readLimit();
    expect(s.state.limit?.percent).toBe(50);
    expect(s.state.walkedAt).toBe(0);
    expect(sent.map((m) => m.t)).toEqual(['tempLimit']);
    expect(Object.keys(sent[0].tempLimit as object).sort()).toEqual(['at', 'error', 'limit', 'limitError', 'unseen']);
    await s.walk();
    expect(calls).toEqual(['quota', 'walk']);
    expect(s.state.walkedAt).toBe(clock);
    expect(s.state.sessions[0].project).toBe('/srv/www/demo');
    expect((t.ctx.snapshot.tempSpace as TempState).walkedAt).toBe(clock);
    expect(full().at(-1)?.walking).toBe(false);
    expect(full().some((x) => x.walking)).toBe(true); // "Measuring now…" while it walks
  });
  it('does not walk again within the gap, unless forced, and never twice at once', async () => {
    const s = make();
    await s.walk();
    clock += WALK_MIN_GAP_MS - 1;
    await s.walk();
    expect(calls).toEqual(['walk']);
    const both = [s.walk(true), s.walk(true)];
    await Promise.all(both);
    expect(calls).toEqual(['walk', 'walk']);
  });
  it('walks again sooner when the space fills fast', async () => {
    const s = make();
    await s.walk();
    next = raw({ quota: { hard: 12 * GB, soft: 0, used: 7 * GB, files: 1, fileHard: 0 } }); // 50% → 58%
    clock += SOON_GAP_MS - 1;
    await s.readLimit();
    expect(calls).toEqual(['walk', 'quota']);
    clock += 1;
    await s.readLimit();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['walk', 'quota', 'quota', 'walk']);
  });
  it('keeps a limit read while a walk ran, which is newer than the walk\'s own', async () => {
    let release: () => void = () => undefined;
    const s = new TempSpace(t.ctx, {
      now: () => clock, attribution,
      measure: async (_r, mode) => {
        if (mode === 'quota') return raw({ quota: { hard: 12 * GB, soft: 0, used: 9 * GB, files: 1, fileHard: 0 } });
        await new Promise<void>((r) => { release = r; });
        return next; // read as the walk began: 6 GB
      },
    });
    const w = s.walk();
    clock += 5000;
    await s.readLimit();
    release();
    await w;
    expect(s.state.limit?.used).toBe(9 * GB);
    expect(s.state.at).toBe(clock);
    expect(s.state.walkedAt).toBe(clock);
  });
  it('a failed limit read during a walk keeps the limit the walk read', async () => {
    let release: () => void = () => undefined;
    let failQuota = false;
    const s = new TempSpace(t.ctx, {
      now: () => clock, attribution,
      measure: async (_r, mode) => {
        if (mode === 'quota') { if (failQuota) throw new Error('busy'); return raw({ quota: { hard: 12 * GB, soft: 0, used: GB, files: 1, fileHard: 0 } }); }
        await new Promise<void>((r) => { release = r; });
        return next; // 6 GB
      },
    });
    await s.readLimit(); // 1 GB, before the walk
    clock += 1000;
    const w = s.walk();
    clock += 1000;
    failQuota = true;
    await s.readLimit();
    release();
    await w;
    expect(s.state.limit?.used).toBe(6 * GB);
    expect(s.state.limitError).toBe("Couldn't read how full /tmp is: busy");
  });
  it("says plainly when it can't read, each failure until that reading works again", async () => {
    let fail = true;
    const s = new TempSpace(t.ctx, { now: () => clock, attribution, measure: async () => { if (fail) throw new Error('python3: not found'); return next; } });
    await s.readLimit();
    expect(s.state.error).toBe("Couldn't read how full /tmp is: python3: not found");
    await s.walk();
    expect(s.state.walkError).toBe("Couldn't measure /tmp: python3: not found");
    expect(s.state.walking).toBe(false);
    fail = false;
    await s.readLimit();
    expect(s.state.limitError).toBeUndefined();
    expect(s.state.error).toBe("Couldn't measure /tmp: python3: not found"); // the walk's stays until a walk works
    clock += WALK_MIN_GAP_MS;
    await s.walk();
    expect(s.state.error).toBeUndefined();
  });
  it("one session's detail: its folder and items, its project's sessions, and the ended ones it may remove", async () => {
    const DAY = 86_400_000;
    clock = 100 * DAY;
    const oldT = (clock - (ENDED_DAYS + 1) * DAY) / 1000;
    next = raw({ top: [['prop-a1', 5, 1, 1, 0]], sessions: [
      ['-srv-www-demo', 's1', GB, 1, 1, [['tasks', GB, 1, 1, []]]],
      ['-srv-www-demo', 's2', 1, 1, oldT, []], // unknown, old, no Claude running in its folder: removable
      ['-srv-www-demo', 's5', 1, 1, (clock - DAY) / 1000, []], // unknown, changed yesterday
      ['-srv-www-demo', 's8', 1, 1, oldT, []], // known to CodeWorks and not ended
      ['-x', 's3', 1, 1, 1, []],
    ] });
    t.ctx.sessions.ingest({ ts: clock, session_id: 's8', project: 'demo', agent: 'main', kind: 'cw_session_launch', summary: 'launch', payload: { tmux: 'cw-demo-8', cwd: '/srv/www/demo' } });
    const s = new TempSpace(t.ctx, { now: () => clock, measure: async () => next, liveFolders: () => ['/srv/www/demo/desk'], // a desk's folder: not these sessions'
      attribution: () => ({ ...attribution(), sessions: [{ id: 's1', project: '/srv/www/demo', folders: [], running: true }], projects: [{ name: 'demo', path: '/srv/www/demo' }] }) });
    await s.walk();
    const d = s.detail('s1', '/srv/www/demo');
    expect(d.session?.folder).toBe('/tmp/claude-1000/-srv-www-demo/s1'); // the walk's own user id (the made-up 1000)
    expect(d.session?.items.map((i) => i.path)).toEqual(['tasks']);
    expect(d.mine.map((x) => x.id).sort()).toEqual(['s1', 's2', 's5', 's8']);
    expect(d.removable.map((x) => x.id)).toEqual(['s2']);
    expect(d.endedDays).toBe(ENDED_DAYS);
    expect(d.looseItems.map((i) => i.path)).toEqual(['/tmp/prop-a1']);
    expect(s.detail('nope', null)).toMatchObject({ session: null, mine: [], removable: [] });
  });
  it('never offers a folder a running Claude Code works in, even an unknown one of the project', async () => {
    const DAY = 86_400_000;
    clock = 100 * DAY;
    next = raw({ sessions: [['-srv-www-demo', 's1', 1, 1, 1, []], ['-srv-www-demo', 's2', 1, 1, 1, []]] });
    const s = new TempSpace(t.ctx, { now: () => clock, measure: async () => next, liveFolders: () => ['/srv/www/demo'], attribution });
    await s.walk();
    expect(s.detail('s1', '/srv/www/demo').removable).toEqual([]);
  });
  it('alerts from 80%', () => { expect(ALERT_PERCENT).toBe(80); });
});

describe('defaultAttribution: what CodeWorks knows', () => {
  it("reads the projects, its sessions' projects and whether they run", async () => {
    const roots = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-tempspace-attr-'));
    const t = makeCtx([roots]);
    try {
      fs.mkdirSync(path.join(roots, 'demo'));
      fs.mkdirSync(path.join(roots, 'secretplace'));
      t.ctx.sessions.ingest({ ts: Date.now(), session_id: 'a1', project: 'demo', agent: 'main', kind: 'cw_session_launch', summary: 'launch', payload: { tmux: 'cw-demo-1', cwd: path.join(roots, 'demo') } });
      const a = defaultAttribution(t.ctx);
      expect(a.projects.map((p) => p.name).sort()).toEqual(['demo', 'secretplace']);
      expect(a.sessions).toEqual([{ id: 'a1', project: fs.realpathSync(path.join(roots, 'demo')), folders: [path.join(roots, 'demo'), path.join(roots, 'demo')], running: true }]);
    } finally { await t.cleanup(); fs.rmSync(roots, { recursive: true, force: true }); }
  });
});

describe('temp space routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let proj: string;
  beforeEach(async () => {
    const roots = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-tempspace-roots-'));
    fs.mkdirSync(path.join(roots, 'real'));
    fs.symlinkSync(path.join(roots, 'real'), path.join(roots, 'linked'));
    proj = path.join(roots, 'linked', 'demo'); // reached through a link: the session folder's slug is the real path's
    fs.mkdirSync(proj);
    t = makeCtx([path.join(roots, 'linked')]);
    const realProj = fs.realpathSync(proj);
    expect(realProj).not.toBe(proj);
    tempSpace(t.ctx, {
      measure: async () => raw({ top: [], sessions: [[slugOf(realProj), 'sess-1', GB, 3, 1, [['scratchpad', GB, 2, 1, []]]]], shared: [] }),
    });
    app = await buildApp(t.ctx, [tempSpaceRoutes]);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: 'sess-1', project: 'demo', agent: 'main', kind: 'cw_session_launch', summary: 'launch', payload: { tmux: 'cw-demo-1', cwd: proj } });
    const cleanup = t.cleanup;
    t.cleanup = async () => { await app.close(); await cleanup(); fs.rmSync(roots, { recursive: true, force: true }); };
  });
  afterEach(async () => { await t.cleanup(); });

  it('needs a sign-in, and Refresh its CSRF token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/temp-space' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/temp-space/refresh', headers: { cookie: t.cookie } })).statusCode).toBe(403);
    expect(tempSpace(t.ctx).state.walking).toBe(false); // nothing started
  });
  it("measures on Refresh, then shows a session its share and its project's sessions", async () => {
    const r = await app.inject({ method: 'POST', url: '/api/temp-space/refresh', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
    expect(r.statusCode).toBe(200);
    await tempSpace(t.ctx).walk(); // the one Refresh started (the same promise)
    const st = (await app.inject({ method: 'GET', url: '/api/temp-space', headers: { cookie: t.cookie } })).json() as TempState;
    expect(st.sessions.map((s) => s.id)).toEqual(['sess-1']);
    const d = (await app.inject({ method: 'GET', url: '/api/temp-space/session/sess-1', headers: { cookie: t.cookie } })).json();
    expect(d.session.items[0].path).toBe('scratchpad');
    expect(d.mine.map((x: { id: string }) => x.id)).toEqual(['sess-1']);
    expect(d.mine[0].project).toBe(fs.realpathSync(proj));
    expect((await app.inject({ method: 'GET', url: '/api/temp-space/session/unknown', headers: { cookie: t.cookie } })).statusCode).toBe(404);
  });
});
