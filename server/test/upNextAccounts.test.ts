import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionView } from '../src/lib/state.js';
import { setLimits, limitsOf, type Limits } from '../src/services/accountLimits.js';
import { RESET_GRACE_MS, UpNext, hold, parseWait } from '../src/services/upNext.js';
import type { Typist } from '../src/services/submit.js';
import { clearTyped } from '../src/services/typing.js';
import { makeCtx, type TestCtx } from './testctx.js';

/**
 * Up next reads a job's limits from the Claude account its session runs on (`v.account ?? '1'`): a claude2 session's
 * turn that failed, or a job set to wait for the reset, is never held for Main's 5-hour window, and the other way round.
 */

/** 2026-10-16 15:00 UTC. */
const T0 = Date.UTC(2026, 9, 16, 15, 0);
const MIN = 60_000;
const HOUR = 3600_000;
const RULE = '─'.repeat(40);
const box = (input: string) => ['Claude: done.', '', RULE, `❯ ${input}`, RULE, '  ⏵⏵ auto mode on'].join('\n');
const iso = (ms: number) => new Date(ms).toISOString();
const noWait = async () => undefined;

/** A fake terminal (never a real session): Claude's input line, which a paste fills and an Enter empties. */
function fakeTerm() {
  const r = { screen: box(''), pasted: [] as string[] };
  const t: Typist = {
    screen: async () => r.screen,
    paste: async (_id, text) => { r.pasted.push(text); r.screen = box(text); },
    sendKeys: async (_id, keys) => { if (keys.includes('Enter')) r.screen = box(''); },
  };
  return { t, r };
}

let t: TestCtx;
let root: string;
let now = T0;
let panes = 0;
let runs = 0;
let term = fakeTerm();
let u: UpNext;
let unlisten = () => {};

beforeAll(() => {
  t = makeCtx();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwupnextacct-')));
});
afterAll(async () => { await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  now = T0;
  term = fakeTerm();
  u = new UpNext(t.ctx, { now: () => now, termOf: () => term.t, sleep: noWait, dir: path.join(root, 'state', `up-next-${++runs}`) });
  unlisten = u.listen();
  clearTyped();
  t.ctx.snapshot.limits = null;
  t.ctx.snapshot.limitsByAccount = {};
});
afterEach(() => { unlisten(); });

/** A CodeWorks-started session on `account` (absent means Main), idle in its own pane. */
function session(account?: '1' | '2') {
  const id = crypto.randomUUID();
  const cwd = fs.mkdtempSync(path.join(root, 'proj-'));
  t.ctx.sessions.ingest({ ts: now, session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  const v: SessionView = t.ctx.sessions.get(id)!;
  fs.mkdirSync(path.join(cwd, '.codeworks'));
  v.taskFile = path.join(cwd, '.codeworks', `task-${id.slice(0, 8)}.md`);
  v.tmux = `cw-upnextacct-${++panes}`;
  v.status = 'idle';
  v.since = T0;
  v.startedAt = 0;
  if (account) v.account = account;
  return { id, v };
}
const report = (id: string, kind: string, ts: number, payload: Record<string, unknown> = {}) =>
  t.ctx.sessions.ingest({ ts, session_id: id, project: 'demo', agent: 'main', kind, summary: kind, payload });
/** A turn that ended with an error, leaving Claude at its prompt. */
function failedTurn(id: string) {
  report(id, 'prompt', T0);
  report(id, 'stop_failure', T0 + MIN, { error: 'rate_limit' });
}
const reading = (percent: number, resetsAt: number): Limits => ({ at: T0, fiveHour: { percent, resetsAt: iso(resetsAt) }, week: null, source: 'mod' });
const failure = (f: () => unknown): { code?: number; message: string } => {
  try { f(); } catch (e) { return { code: (e as { statusCode?: number }).statusCode, message: (e as Error).message }; }
  throw new Error('expected it to throw');
};

describe('Up next reads the limits of the session\'s own account', () => {
  const MAIN_RESET = T0 + 3 * HOUR;
  const TWO_RESET = T0 + 1 * HOUR;
  beforeEach(() => {
    setLimits(t.ctx, '1', reading(100, MAIN_RESET)); // Main is used up
    setLimits(t.ctx, '2', reading(3, TWO_RESET));
  });

  it('the two readings are kept apart', () => {
    expect(limitsOf(t.ctx, '1')?.fiveHour?.percent).toBe(100);
    expect(limitsOf(t.ctx, '2')?.fiveHour?.percent).toBe(3);
  });

  it('a claude2 session whose last turn failed is not held for Main\'s reset; a Main session in the same state is', async () => {
    const two = session('2');
    const main = session();
    failedTurn(two.id);
    failedTurn(main.id);
    expect(two.v.status).toBe('failed');
    expect(main.v.status).toBe('failed');
    u.add(two.v, { text: 'claude2 job' });
    u.add(main.v, { text: 'main job' });
    now = T0 + 10 * MIN;
    // claude2 is at 3%: the not-maxed path ("wait until the owner sends something himself"), never Main's reset.
    expect(u.list(two.v).hold).toMatchObject({ code: 'turn-failed' });
    expect(u.list(two.v).hold?.until).toBeUndefined();
    // Main is at 100%: held until Main's reset (plus the grace).
    expect(u.list(main.v).hold).toEqual({ code: 'reset', until: MAIN_RESET + RESET_GRACE_MS, job: 'j1' });
    await u.check();
    expect(term.r.pasted).toEqual([]); // neither goes: typed now, each would hit the same wall
    now = MAIN_RESET + 2 * MIN; // Main has reset
    setLimits(t.ctx, '1', reading(5, MAIN_RESET + 5 * HOUR));
    // Main's reset hold is over; with its limit no longer used up, its failed turn waits for the owner like claude2's.
    expect(u.list(main.v).hold).toMatchObject({ code: 'turn-failed' });
    expect(u.list(two.v).hold).toMatchObject({ code: 'turn-failed' });
  });

  it('a claude2 session at 100% is held for claude2\'s reset, not Main\'s, and goes when it passes', async () => {
    setLimits(t.ctx, '1', reading(10, MAIN_RESET));
    setLimits(t.ctx, '2', reading(100, TWO_RESET));
    const two = session('2');
    failedTurn(two.id);
    u.add(two.v, { text: 'after claude2 resets' });
    now = T0 + 10 * MIN;
    expect(u.list(two.v).hold).toEqual({ code: 'reset', until: TWO_RESET + RESET_GRACE_MS, job: 'j1' });
    now = TWO_RESET + 2 * MIN;
    setLimits(t.ctx, '2', reading(0, TWO_RESET + 5 * HOUR));
    // The failed turn of a session below 100% still waits for the owner (turn-failed); the reset hold is over.
    expect(u.list(two.v).hold).toMatchObject({ code: 'turn-failed' });
  });

  it('a Main session with no account field is Main (absent means account 1)', () => {
    const s = session();
    expect(s.v.account).toBeUndefined();
    expect(u.list(s.v).fiveHourReset).toBe(MAIN_RESET);
  });

  it('a wait for the reset uses the reset of the session\'s account', () => {
    const two = session('2');
    const main = session();
    expect(u.add(two.v, { text: 'on claude2', wait: { kind: 'reset' } }).wait).toEqual({ kind: 'reset', at: TWO_RESET, account: '2' });
    expect(u.add(main.v, { text: 'on Main', wait: { kind: 'reset' } }).wait).toEqual({ kind: 'reset', at: MAIN_RESET });
    expect(u.list(two.v).fiveHourReset).toBe(TWO_RESET);
    expect(u.list(main.v).fiveHourReset).toBe(MAIN_RESET);
  });

  it('editing a job to wait for the reset also uses the session\'s account', () => {
    const two = session('2');
    const job = u.add(two.v, { text: 'later' });
    expect(u.edit(two.v, job.id, { wait: { kind: 'reset' } }).wait).toEqual({ kind: 'reset', at: TWO_RESET, account: '2' });
  });

  it('a claude2 job set to wait for claude2\'s reset is held to it, not to Main\'s later reset, and goes after it', async () => {
    const two = session('2');
    u.add(two.v, { text: 'after the reset', wait: { kind: 'reset' } });
    now = T0 + 30 * MIN;
    expect(u.list(two.v).hold).toEqual({ code: 'reset', until: TWO_RESET + RESET_GRACE_MS, job: 'j1' });
    expect(limitsOf(t.ctx, '1')?.fiveHour?.percent).toBe(100); // Main is still maxed until MAIN_RESET
    now = TWO_RESET + 2 * MIN;
    await u.check();
    expect(term.r.pasted).toEqual(['after the reset']); // claude2's reset passed; Main's (an hour+ later) isn't waited for
  });

  it('without a reading for claude2, a reset wait on a claude2 session is refused even though Main has one', () => {
    t.ctx.snapshot.limitsByAccount = { '1': reading(100, MAIN_RESET) };
    const two = session('2');
    expect(limitsOf(t.ctx, '2')).toBeNull();
    expect(failure(() => u.add(two.v, { text: 'x', wait: { kind: 'reset' } })).code).toBe(409);
    expect(u.list(two.v).fiveHourReset).toBeNull();
    const main = session();
    expect(u.add(main.v, { text: 'x', wait: { kind: 'reset' } }).wait).toEqual({ kind: 'reset', at: MAIN_RESET });
  });

  it('parseWait takes whichever account\'s limits it is given', () => {
    expect(parseWait({ kind: 'reset' }, limitsOf(t.ctx, '2'), T0)).toEqual({ kind: 'reset', at: TWO_RESET });
    expect(parseWait({ kind: 'reset' }, limitsOf(t.ctx, '1'), T0)).toEqual({ kind: 'reset', at: MAIN_RESET });
  });
});

describe('a reset wait after the session moves to the other account', () => {
  it('follows the account the session is on now: no wait when that one has room', () => {
    const job = { id: 'j', text: 'x', addedAt: 0, status: 'waiting', paused: false, wait: { kind: 'reset', at: Date.now() + 3 * 3600_000 } } as never;
    const base = { jobs: [job], now: Date.now(), typedAt: 0, unchecked: 0, ownerStep: null, turn: undefined } as never;
    const fresh = { fiveHour: { percent: 4, resetsAt: new Date(Date.now() + 2 * 3600_000).toISOString() }, week: null, at: Date.now() };
    // Set on Main, the session now on claude2 with room: nothing to wait for.
    expect(hold({ ...(base as object), v: { status: 'idle', tmux: 'cw-x-1', account: '2' }, limits: fresh } as never)?.code).not.toBe('reset');
    // Still on Main: it waits for Main's reset as set.
    expect(hold({ ...(base as object), v: { status: 'idle', tmux: 'cw-x-1' }, limits: fresh } as never)?.code).toBe('reset');
  });
});
