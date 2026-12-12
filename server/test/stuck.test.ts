import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import stuckRoutes from '../src/routes/stuck.js';
import fs from 'node:fs';
import path from 'node:path';
import { LOOK_AFTER_MS, QUIET_MS, RETRY_MS, STOP_MS, maskedScreen, retryLine, signsOf, stuck, type StuckOptions, type StuckState } from '../src/services/stuck.js';
import { setEditionForTests } from '../src/profile/index.js';
import { owner } from '../src/lib/owner.js';
import { makeCtx, type TestCtx } from './testctx.js';

// "May be stuck": invented sessions in a throwaway CodeWorks (never a real session, screen or checklist).
const T = Date.UTC(2026, 9, 16, 3, 0);

let t: TestCtx;
let clock: number;
let screen: string;
let step: ReturnType<NonNullable<StuckOptions['stepOf']>>;
let sent: StuckState[];
beforeEach(() => {
  t = makeCtx();
  clock = T;
  screen = '';
  step = null;
  sent = [];
  t.ctx.bus.on('broadcast', (m: Record<string, unknown>) => { if (m.t === 'stuck') sent.push(m.stuck as StuckState); });
});
afterEach(async () => { await t.cleanup(); });

const watch = () => stuck(t.ctx, { now: () => clock, readScreen: async () => screen, stepOf: () => step });
const ev = (kind: string, payload: Record<string, unknown> = {}, o: { at?: number; agent?: string; id?: string } = {}) =>
  t.ctx.sessions.ingest({ ts: o.at ?? clock, session_id: o.id ?? 's1', project: 'demo', agent: o.agent ?? 'main', kind, summary: kind, payload });
const bash = (command: string, id: string) => ({ tool_name: 'Bash', tool_input: { command }, tool_use_id: id });
const kinds = async () => ((await watch().check()).sessions.s1 ?? []).map((s) => s.kind);

describe('retryLine: an API error retrying at the bottom of Claude\'s screen', () => {
  it('finds Claude Code\'s retry line, and nothing in ordinary text', () => {
    expect(retryLine('● Bash(npm test)\n  ⎿  API Error (529 Overloaded) · Retrying in 8 seconds… (attempt 4/10)\n\n> ')).toMatch(/^⎿ API Error \(529 Overloaded\) · Retrying in 8 seconds… \(attempt 4\/10\)$/);
    expect(retryLine('✻ Thinking… (Request timed out · retrying in 3s · attempt 2/10)')).toContain('attempt 2/10');
    expect(retryLine('I am retrying the build with the new flag\n> ')).toBeNull();
    expect(retryLine('API Error: 500 Internal server error\n> ')).toBeNull(); // an error, but not waiting to retry
    expect(retryLine('')).toBeNull();
  });

  it('a pane whose Claude exited, or a line scrolled far up, does not count', () => {
    expect(retryLine('API Error · Retrying in 5 seconds… (attempt 1/10)\nPane is dead (status 1)')).toBeNull();
    expect(retryLine(['API Error · Retrying in 5 seconds… (attempt 1/10)', ...Array.from({ length: 20 }, (_, i) => `line ${i}`)].join('\n'))).toBeNull();
  });
});

describe('quiet: nothing from Claude for 15 minutes, no command running', () => {
  it('shows after 15 quiet minutes of a working session, saying for how long', async () => {
    watch();
    ev('prompt');
    ev('pre_tool_use', bash('ls', 't1'));
    ev('post_tool_use', bash('ls', 't1'));
    clock = T + QUIET_MS - 1000;
    expect(await kinds()).toEqual([]);
    clock = T + QUIET_MS;
    const s = (await watch().check()).sessions.s1;
    expect(s).toEqual([{ kind: 'quiet', text: 'Nothing from Claude for 15 min, and no command running', since: T, key: `quiet:${T}` }]);
  });

  it('not while a command runs; a helper started with the Agent tool is not a command', async () => {
    watch();
    ev('prompt');
    ev('pre_tool_use', bash('npm run build', 't1'));
    clock = T + 2 * QUIET_MS;
    expect(await kinds()).toEqual([]);
    clock = T;
    ev('post_tool_use', bash('npm run build', 't1'));
    ev('pre_tool_use', { tool_name: 'Agent', tool_input: { prompt: 'look' }, tool_use_id: 't2' });
    clock = T + QUIET_MS;
    expect(await kinds()).toEqual(['quiet']);
  });

  it('a call auto mode refused never ran and never gets its PostToolUse: it does not hold the quiet check off, and it is not a failure', async () => {
    watch();
    ev('prompt');
    for (const id of ['d1', 'd2', 'd3']) {
      ev('pre_tool_use', bash('rm -rf build', id));
      ev('permission_denied', { ...bash('rm -rf build', id), reason: '[Irreversible Local Destruction]' });
    }
    clock = T + QUIET_MS;
    // quiet (nothing running) and no "the same command failed 3 times"
    expect(await kinds()).toEqual(['quiet']);
  });

  it('only while working: not idle, not waiting for the owner', async () => {
    watch();
    ev('prompt');
    ev('stop');
    clock = T + 2 * QUIET_MS;
    expect(await kinds()).toEqual([]);
    clock = T;
    ev('prompt');
    ev('permission_request', { tool_name: 'Bash', tool_input: { command: 'rm x' } });
    clock = T + 2 * QUIET_MS;
    expect(await kinds()).toEqual([]);
  });

  it('a session nothing was heard from since CodeWorks started gets no quiet sign (a command may run from before)', async () => {
    ev('prompt');
    ev('pre_tool_use', bash('sleep 3600', 't1'), { at: T - 1 }); // before the watch started
    t.ctx.sessions.get('s1')!.tmux = 'cw-demo-1'; // so its screen is looked at, and a watch made for that
    screen = '> ';
    clock = T + 2 * QUIET_MS;
    expect(await kinds()).toEqual([]);
    expect(await kinds()).toEqual([]);
    ev('post_tool_use', bash('sleep 3600', 't1')); // heard: from now on it is known
    clock = T + 4 * QUIET_MS;
    expect(await kinds()).toEqual(['quiet']);
  });
});

describe('signsOf (the rules alone)', () => {
  it('a session that is not working shows nothing, whatever was seen', () => {
    const w = { known: true, heardAt: T, running: new Map(), runs: new Map(), retry: null, stop: null, notice: null, overSeen: new Map() };
    const step = { n: 1, text: 'x', workMin: 90, estimateMin: 10 };
    const v = (status: string, extra: Record<string, unknown> = {}) => ({ id: 's', status, ...extra }) as never;
    expect(signsOf({ v: v('working'), w, step, now: T + QUIET_MS }).map((s) => s.kind)).toEqual(['quiet', 'over']);
    for (const status of ['idle', 'needs_input', 'done', 'failed']) expect(signsOf({ v: v(status), w, step, now: T + QUIET_MS })).toEqual([]);
    expect(signsOf({ v: v('working', { hostDown: true }), w, step, now: T + QUIET_MS })).toEqual([]);
    expect(signsOf({ v: v('working', { test: true }), w, step, now: T + QUIET_MS })).toEqual([]);
  });
});

describe('failing: the same command failed 3 times in a row', () => {
  const fail = (cmd: string, id: string, o: { agent?: string; payload?: Record<string, unknown> } = {}) => {
    ev('pre_tool_use', bash(cmd, id), { agent: o.agent });
    ev('tool_failure', { ...bash(cmd, id), error: 'Exit code 1', ...o.payload }, { agent: o.agent });
  };

  it('three in a row shows it, naming the command; two do not', async () => {
    watch();
    ev('prompt');
    fail('curl http://localhost:9999/', 'a');
    fail('curl http://localhost:9999/', 'b');
    expect(await kinds()).toEqual([]);
    fail('curl http://localhost:9999/', 'c');
    const s = (await watch().check()).sessions.s1;
    expect(s).toEqual([{ kind: 'failing', text: 'The same command failed 3 times in a row: curl http://localhost:9999/', since: T, key: `failing:main:${T}` }]);
  });

  it('a call that finishes well, a different command or an interrupt breaks the run', async () => {
    watch();
    ev('prompt');
    fail('npm test', 'a'); fail('npm test', 'b');
    ev('pre_tool_use', { tool_name: 'Read', tool_input: { file_path: '/x' }, tool_use_id: 'r' });
    ev('post_tool_use', { tool_name: 'Read', tool_input: { file_path: '/x' }, tool_use_id: 'r' });
    fail('npm test', 'c');
    expect(await kinds()).toEqual([]);
    ev('pre_tool_use', bash('npm test', 'c2'));
    ev('post_tool_use', bash('npm test', 'c2')); // the same command, run well this time
    fail('npm test', 'c3');
    expect(await kinds()).toEqual([]);
    fail('npm test', 'd'); fail('npm run lint', 'e');
    expect(await kinds()).toEqual([]);
    fail('npm run lint', 'f');
    fail('npm run lint', 'g', { payload: { is_interrupt: true } });
    fail('npm run lint', 'h');
    expect(await kinds()).toEqual([]);
  });

  it('a helper\'s run is its own, and says it was a helper; a new prompt starts over', async () => {
    watch();
    ev('prompt');
    ev('subagent_start', { agent_id: 'h1', agent_type: 'Explore' });
    for (const id of ['a', 'b', 'c']) fail('make', id, { agent: 'h1', payload: { agent_id: 'h1' } });
    const s = (await watch().check()).sessions.s1;
    expect(s?.map((x) => x.text)).toEqual(['A helper: the same command failed 3 times in a row: make']);
    ev('prompt');
    expect(await kinds()).toEqual([]);
  });
});

describe('retrying: an API error retry line sitting on the screen', () => {
  const tmuxIt = () => { const v = t.ctx.sessions.get('s1')!; v.tmux = 'cw-demo-1'; };

  it('shows once the line has sat there a minute with nothing heard; something heard clears it', async () => {
    watch();
    ev('prompt');
    tmuxIt();
    screen = '⎿  API Error (Connection error.) · Retrying in 30 seconds… (attempt 6/10)\n> ';
    clock = T + LOOK_AFTER_MS;
    expect(await kinds()).toEqual([]); // first seen now
    clock = T + LOOK_AFTER_MS + RETRY_MS - 1;
    expect(await kinds()).toEqual([]);
    clock = T + LOOK_AFTER_MS + RETRY_MS;
    const s = (await watch().check()).sessions.s1;
    expect(s?.[0]).toMatchObject({ kind: 'retrying', since: T + LOOK_AFTER_MS });
    expect(s?.[0].text).toBe('An API error, retrying, has sat on its screen for 1 min: ⎿ API Error (Connection error.) · Retrying in 30 seconds… (attempt 6/10)');
    ev('pre_tool_use', bash('ls', 'x'));
    expect(await kinds()).toEqual([]);
  });

  it('the line going away clears it; the screen is not read while Claude keeps sending', async () => {
    let reads = 0;
    const s = stuck(t.ctx, { now: () => clock, readScreen: async () => { reads++; return screen; }, stepOf: () => null });
    ev('prompt');
    tmuxIt();
    screen = 'API Error · Retrying in 5 seconds… (attempt 2/10)';
    clock = T + LOOK_AFTER_MS - 1;
    await s.check();
    expect(reads).toBe(0);
    clock = T + LOOK_AFTER_MS;
    await s.check();
    screen = '> ';
    clock = T + LOOK_AFTER_MS + RETRY_MS;
    expect(((await s.check()).sessions.s1 ?? []).length).toBe(0);
    expect(reads).toBe(2);
  });
});

describe('stop: a dialog nobody answers, with no card of its own (the prompt atlas)', () => {
  const tmuxIt = () => { const v = t.ctx.sessions.get('s1')!; v.tmux = 'cw-demo-1'; };
  const atlas = (f: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'atlas', f), 'utf8');
  const sawStop = async () => ((await watch().check()).sessions.s1 ?? []).filter((x) => x.kind === 'stop');

  it('a dialog nobody listed shows after a minute on the screen with nothing heard, with a masked copy of the screen; it never presses a key', async () => {
    const sent: string[][] = [];
    (t.ctx.tmux as unknown as { sendKeys?: unknown }).sendKeys = async (_n: string, k: string[]) => { sent.push(k); };
    watch();
    ev('prompt');
    tmuxIt();
    screen = atlas('unlisted-dialog.txt');
    clock = T + LOOK_AFTER_MS;
    expect(await sawStop()).toEqual([]); // first seen now
    clock = T + LOOK_AFTER_MS + STOP_MS - 1;
    expect(await sawStop()).toEqual([]);
    clock = T + LOOK_AFTER_MS + STOP_MS;
    const [s] = await sawStop();
    expect(s).toMatchObject({ kind: 'stop', text: "Claude Code stopped at a screen CodeWorks doesn't know, 1 min", since: T + LOOK_AFTER_MS, key: `stop:${T + LOOK_AFTER_MS}` });
    expect(s.row).toBeUndefined();
    expect(s.screen).toContain('Do you want to turn on fast mode?');
    expect(s.screen).toContain('Enter to confirm · Esc to cancel');
    expect(sent).toEqual([]);
  });

  it('a listed stop with a notice card names its row', async () => {
    watch();
    ev('prompt');
    tmuxIt();
    screen = atlas('bypass-warning.txt');
    clock = T + LOOK_AFTER_MS;
    await watch().check();
    clock = T + LOOK_AFTER_MS + STOP_MS;
    expect((await sawStop())[0]).toMatchObject({ row: 'bypass-warning', text: 'Claude Code is waiting at: Bypass Permissions mode warning, 1 min' });
  });

  it('the screens that have their own ways, or are no stop, show nothing: a permission prompt, the trust question, the input box', async () => {
    for (const f of ['permission-prompt.txt', 'folder-trust.txt', 'ask-question.txt', 'idle-start.txt', 'working.txt', 'numbered-list-in-reply.txt']) {
      watch();
      ev('prompt');
      tmuxIt();
      screen = atlas(f);
      clock = T + LOOK_AFTER_MS;
      await watch().check();
      clock = T + LOOK_AFTER_MS + STOP_MS;
      expect(await sawStop(), f).toEqual([]);
    }
  });

  it('something heard from Claude clears it, and so does the dialog going away', async () => {
    watch();
    ev('prompt');
    tmuxIt();
    screen = atlas('unlisted-dialog.txt');
    clock = T + LOOK_AFTER_MS;
    await watch().check();
    clock = T + LOOK_AFTER_MS + STOP_MS;
    expect(await sawStop()).toHaveLength(1);
    ev('pre_tool_use', bash('ls', 'x'));
    expect(await sawStop()).toEqual([]);
    clock += LOOK_AFTER_MS;
    await watch().check();
    screen = atlas('idle-start.txt');
    clock += STOP_MS;
    expect(await sawStop()).toEqual([]);
  });

  it('the text style screen is a stop where nothing presses Enter on it, and not on a client server', async () => {
    const back = setEditionForTests('home');
    try {
      watch();
      ev('prompt');
      tmuxIt();
      screen = atlas('text-style.txt');
      clock = T + LOOK_AFTER_MS;
      await watch().check();
      clock = T + LOOK_AFTER_MS + STOP_MS;
      expect((await sawStop())[0]).toMatchObject({ row: 'text-style' });
      back(); setEditionForTests('clean');
      clock += LOOK_AFTER_MS;
      await watch().check();
      expect(await sawStop()).toEqual([]);
    } finally { setEditionForTests('home'); }
  });

  it('a hook heard while the dialog stands only restarts the minute: the sign still comes, with the same key, once a look has seen the dialog after it', async () => {
    watch();
    ev('prompt');
    tmuxIt();
    screen = atlas('unlisted-dialog.txt');
    clock = T + LOOK_AFTER_MS;
    await watch().check(); // seen first now
    clock = T + 50_000;
    ev('notification', { notification_type: 'something_else', message: 'x' }); // heard while the dialog stands
    clock = T + 60_000;
    expect(await sawStop()).toEqual([]); // no look has seen the dialog since
    clock = T + 80_000; // 30 s after the last thing heard: looked at again
    expect(await sawStop()).toEqual([]); // the minute counts from the last thing heard (50 s)
    clock = T + 110_000;
    const [s] = await sawStop();
    expect(s).toMatchObject({ kind: 'stop', since: T + LOOK_AFTER_MS, key: `stop:${T + LOOK_AFTER_MS}` });
    expect(s.text).toContain('1 min');
  });

  it('the dialog answered meanwhile never raises it: events came, the look no longer sees it', async () => {
    watch();
    ev('prompt');
    tmuxIt();
    screen = atlas('unlisted-dialog.txt');
    clock = T + LOOK_AFTER_MS;
    await watch().check();
    clock = T + 45_000;
    ev('pre_tool_use', bash('ls', 'a')); // answered in the Terminal: Claude goes on
    ev('post_tool_use', bash('ls', 'a'));
    screen = atlas('working.txt');
    clock = T + 120_000;
    expect(await sawStop()).toEqual([]);
    clock = T + 200_000;
    expect(await sawStop()).toEqual([]);
  });

  it('a session CodeWorks started that has not been heard from at all sits idle at the first-run screens: the stop sign shows for it too', async () => {
    watch();
    ev('cw_session_launch'); // CodeWorks' own event: not a word from Claude
    tmuxIt();
    expect(t.ctx.sessions.get('s1')!.status).toBe('idle');
    screen = atlas('bypass-warning.txt');
    clock = T + LOOK_AFTER_MS;
    await watch().check();
    clock = T + LOOK_AFTER_MS + STOP_MS;
    expect((await sawStop())[0]).toMatchObject({ row: 'bypass-warning' });
  });

  it('but not an idle session that was heard from, an old one, or one whose screen is the input box', async () => {
    // heard from
    watch();
    ev('prompt');
    ev('stop');
    tmuxIt();
    screen = atlas('unlisted-dialog.txt');
    clock = T + LOOK_AFTER_MS;
    await watch().check();
    clock = T + LOOK_AFTER_MS + STOP_MS;
    expect(t.ctx.sessions.get('s1')!.status).toBe('idle');
    expect(await sawStop()).toEqual([]);
    // an old first start (after 10 minutes the screen is the person's own)
    ev('cw_session_launch', {}, { id: 's2' });
    t.ctx.sessions.get('s2')!.tmux = 'cw-demo-2';
    clock = T + 11 * 60_000;
    await watch().check();
    clock += STOP_MS;
    expect(((await watch().check()).sessions.s2 ?? []).filter((x) => x.kind === 'stop')).toEqual([]);
    // a fresh first start on the input box
    ev('cw_session_launch', {}, { id: 's3', at: clock });
    t.ctx.sessions.get('s3')!.tmux = 'cw-demo-3';
    screen = atlas('idle-start.txt');
    clock += LOOK_AFTER_MS;
    await watch().check();
    clock += STOP_MS;
    expect(((await watch().check()).sessions.s3 ?? [])).toEqual([]);
  });

  it("one session's odd screen never stops the look at the others", async () => {
    // (made first: there is one watch per CodeWorks, and this one reads a different screen for each session)
    const w = stuck(t.ctx, { now: () => clock, readScreen: async (v) => (v.id === 's1' ? ({ not: 'a string' } as unknown as string) : atlas('bypass-warning.txt')), stepOf: () => null });
    ev('prompt');
    ev('prompt', {}, { id: 's2' });
    tmuxIt();
    t.ctx.sessions.get('s2')!.tmux = 'cw-demo-2';
    clock = T + LOOK_AFTER_MS;
    await w.check();
    clock = T + LOOK_AFTER_MS + STOP_MS;
    const out = (await w.check()).sessions;
    expect(out.s1 ?? []).toEqual([]);
    expect((out.s2 ?? []).map((x) => x.kind)).toEqual(['stop']);
  });

  it('the copy of the screen also hides the line after a masked one (a wrapped key)', () => {
    const key = 'sk-ant-api03-' + 'D'.repeat(40);
    const m = maskedScreen(['before', `ANTHROPIC_API_KEY=${key}`, 'DDDDD', 'after', 'last'].join('\n'));
    expect(m).not.toContain('DDDDD');
    expect(m.split('\n')).toEqual(['before', expect.not.stringContaining('sk-ant'), '[hidden: it may continue the line above]', 'after', 'last']);
  });

  it("a Notification's type is told with it: a second ear that doesn't depend on the screen's words", async () => {
    watch();
    ev('prompt');
    ev('notification', { notification_type: 'agent_wants_a_look', message: 'x' });
    tmuxIt();
    screen = atlas('unlisted-dialog.txt');
    clock = T + LOOK_AFTER_MS;
    await watch().check();
    clock = T + LOOK_AFTER_MS + STOP_MS;
    expect((await sawStop())[0].text).toBe(`Claude Code stopped at a screen CodeWorks doesn't know, 1 min (Claude Code also sent a "agent_wants_a_look" notice)`);
  });

  it('the copy of the screen has what looks secret taken out line by line first, then is cut to the end of the screen', () => {
    const key = 'sk-ant-api03-' + 'C'.repeat(40);
    const lines = Array.from({ length: 80 }, (_, i) => `line ${i} ${'x'.repeat(60)}`);
    lines[75] = `export ANTHROPIC_API_KEY=${key}`;
    const m = maskedScreen(lines.join('\n'));
    expect(m).not.toContain(key);
    expect(m).not.toContain('sk-ant');
    expect(m.length).toBeLessThanOrEqual(3000);
    expect(m.split('\n').at(-1)).toBe(`line 79 ${'x'.repeat(60)}`);
    expect(m.split('\n').length).toBeLessThanOrEqual(30);
    // a key that would straddle the cut is gone before the cut
    const long = ['a'.repeat(10), `token ${key}`, ...Array.from({ length: 29 }, () => 'y'.repeat(100))];
    expect(maskedScreen(long.join('\n'))).not.toContain('sk-ant');
  });
});

describe('over: the step being worked on is at 3 times its estimate', () => {
  it("never for a step whose Who line names the owner: it may be waiting on him, and chatting with him while it waits isn't Claude overrunning", async () => {
    watch();
    ev('prompt');
    step = { n: 4, text: "The owner picks the page size of the printed menu", workMin: 30, estimateMin: 5, who: `${owner()} picks, Claude applies (a config patch)` };
    expect(await kinds()).toEqual([]);
    step = { ...step, who: 'the owner' };
    expect(await kinds()).toEqual([]);
    step = { ...step, who: 'Claude, with an Opus helper' };
    expect(await kinds()).toEqual(['over']);
    step = { ...step, who: undefined };
    expect(await kinds()).toEqual(['over']);
  });
  it('shows at 3 times, with the step and both times; not below, not without an estimate, not while idle', async () => {
    watch();
    ev('prompt');
    step = { n: 2, text: 'Add the nightly cleanup script', workMin: 59, estimateMin: 20 };
    expect(await kinds()).toEqual([]);
    step = { ...step, workMin: 60 };
    const s = (await watch().check()).sessions.s1;
    expect(s).toEqual([{ kind: 'over', text: 'Step 2 has had 1 h of work, 3 times its estimate of 20 min: Add the nightly cleanup script', since: T, key: 'over:2:Add the nightly cleanup script' }]);
    step = { ...step, estimateMin: null };
    expect(await kinds()).toEqual([]);
    step = { ...step, estimateMin: 20 };
    ev('stop');
    expect(await kinds()).toEqual([]);
  });
});

describe('Not stuck, and telling the windows', () => {
  it('Not stuck hides the signs shown now until another shows; each change is sent once', async () => {
    watch();
    ev('prompt');
    step = { n: 1, text: 'Build it', workMin: 30, estimateMin: 10 };
    await watch().check();
    await watch().check();
    expect(sent.map((x) => Object.keys(x.sessions))).toEqual([['s1']]); // the same twice: sent once
    expect(watch().dismiss('s1')).toBe(true);
    expect(sent.at(-1)!.sessions).toEqual({});
    expect(await kinds()).toEqual([]);
    expect(watch().dismiss('s1')).toBe(false); // nothing shown: nothing to hide
    clock = T + QUIET_MS;
    expect(await kinds()).toEqual(['quiet']); // a new sign shows again; the hidden one stays hidden
    expect(t.ctx.snapshot.stuck).toEqual(watch().state);
  });

  it('a session that ended is forgotten', async () => {
    watch();
    ev('prompt');
    step = { n: 1, text: 'Build it', workMin: 30, estimateMin: 10 };
    expect(await kinds()).toEqual(['over']);
    ev('session_end');
    expect(await kinds()).toEqual([]);
  });
});

describe('the routes', () => {
  let app: FastifyInstance;
  beforeEach(async () => { app = await buildApp(t.ctx, [stuckRoutes]); });
  afterEach(async () => { await app.close(); });

  it('GET /api/stuck answers the signs; Not stuck needs a session id; both need signing in', async () => {
    watch();
    ev('prompt');
    step = { n: 1, text: 'Build it', workMin: 30, estimateMin: 10 };
    await watch().check();
    const got = await app.inject({ method: 'GET', url: '/api/stuck', headers: { cookie: t.cookie } });
    expect(got.json().sessions.s1[0].kind).toBe('over');
    expect((await app.inject({ method: 'GET', url: '/api/stuck' })).statusCode).toBe(401);
    const post = (payload: unknown) => app.inject({ method: 'POST', url: '/api/stuck/dismiss', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: payload as object });
    expect((await post({})).statusCode).toBe(400);
    const r = await post({ id: 's1' });
    expect(r.json()).toEqual({ ok: true, hidden: true });
    expect(watch().state.sessions).toEqual({});
  });
});
