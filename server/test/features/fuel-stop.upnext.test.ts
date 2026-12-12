import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionView } from '../../src/lib/state.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { fuelFor } from '../../src/features/fuel-stop/fuel.js';
import { setLimits, type Limits } from '../../src/services/accountLimits.js';
import { UpNext } from '../../src/services/upNext.js';
import type { Typist } from '../../src/services/submit.js';
import { clearTyped } from '../../src/services/typing.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The Hard fuel stop through the real Up next list: the fuel hold appears only while the feature is on and a ceiling is
// reached, holds the queue (nothing is typed), names the reset, and goes when the ceiling is lifted.
const MIN = 60_000;
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const RULE = '─'.repeat(40);
const box = (input: string) => ['Claude: done.', '', RULE, `❯ ${input}`, RULE, '  ⏵⏵ auto mode on'].join('\n');

let t: TestCtx;
let root: string;
let restoreEdition: (() => void) | null = null;
let now = Date.now();
let u: UpNext;
const pasted: string[] = [];
const term: Typist = {
  screen: async () => box(''),
  paste: async (_id, text) => { pasted.push(text); },
  sendKeys: async () => undefined,
};
const reading = (percent: number): Limits => ({ at: now, fiveHour: { percent, resetsAt: iso(now + 2 * HOUR) }, week: null, source: 'mod' });

function session(): SessionView {
  const id = crypto.randomUUID();
  const cwd = fs.mkdtempSync(path.join(root, 'proj-'));
  t.ctx.sessions.ingest({ ts: now, session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  const v = t.ctx.sessions.get(id)!;
  fs.mkdirSync(path.join(cwd, '.codeworks'));
  v.taskFile = path.join(cwd, '.codeworks', `task-${id.slice(0, 8)}.md`);
  v.tmux = `cw-fuelup-${id.slice(0, 4)}`;
  v.status = 'idle';
  v.since = now - HOUR;
  v.startedAt = 0;
  return v;
}

beforeAll(async () => {
  t = makeCtx();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfuelup-')));
  restoreEdition = setEditionForTests('home');
  await loadFeatures(t.ctx);
  u = new UpNext(t.ctx, { now: () => now, termOf: () => term, sleep: async () => undefined, dir: path.join(root, 'state', 'up-next') });
  clearTyped();
});
afterAll(async () => { await stopFeatures(); restoreEdition?.(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('Up next with the Hard fuel stop', () => {
  it('off (the home default) the queue is never held for fuel, however full the window is', () => {
    const v = session();
    setLimits(t.ctx, '1', reading(99));
    u.add(v, { text: 'a job' });
    expect(u.list(v).hold?.code).not.toBe('fuel');
  });

  it('on and over the ceiling: a fuel hold naming the reset, and nothing is typed; lifting it removes the hold', async () => {
    await setFeatureOn('fuel-stop', true);
    const v = session();
    setLimits(t.ctx, '1', reading(95));
    u.add(v, { text: 'overnight job' });
    const h = u.list(v).hold;
    expect(h).toMatchObject({ code: 'fuel', job: 'j1', until: now + 2 * HOUR });
    expect(h?.text).toMatch(/95%.*ceiling is 90%/);
    await u.check();
    expect(pasted).toEqual([]);
    expect(fuelFor(t.ctx).paused().map((p) => p.sessionId)).toContain(v.id);
    fuelFor(t.ctx).raise('account', { account: '1' }, 'lift');
    expect(u.list(v).hold?.code).not.toBe('fuel');
    now += 3 * MIN;
  });

  it('below the ceiling there is no fuel hold', () => {
    const v = session();
    v.account = '2'; // Main's window is already full from the test above; claude2's is not
    setLimits(t.ctx, '2', reading(40));
    u.add(v, { text: 'a job' });
    expect(u.list(v).hold?.code).not.toBe('fuel');
  });
});
