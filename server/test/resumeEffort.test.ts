import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import v2Routes from '../src/routes/v2.js';
import { Sessions } from '../src/services/sessions.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Resume brings a session back at the effort it last ran at (web/src/win/parts/actions.ts › resumeSettings reads the
// session's effortNow). A level set from the window's Effort menu counts as soon as the terminal confirms it, even when
// Claude sends no event after it. Throwaway folders and a stand-in tmux only: no real terminal or Claude is started.

const fakeRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwresume-fake-')));
const PROJ = path.join(fakeRoot, 'proj');
fs.mkdirSync(PROJ);
afterAll(() => fs.rmSync(fakeRoot, { recursive: true, force: true }));

const fake = () => {
  const argvs: string[][] = [];
  const settings = { projectRoots: [fakeRoot], allowBypass: false };
  const tmux = { nextName: async () => `cw-test-${argvs.length + 30}`, create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); }, kill: async () => undefined };
  const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
  const pushed: unknown[] = [];
  const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast(m: unknown) { pushed.push(m); } } as never, tmux as never, { get: () => settings } as never);
  return { s, argvs, pushed };
};
type WithEffort = { effortNow?: string };

describe('Sessions.noteEffortSet', () => {
  it('keeps the level the Effort menu set as the one the session runs at, and sends it to the browsers', async () => {
    const f = fake();
    const r = await f.s.start({ project: PROJ, effort: 'high' });
    await new Promise((res) => setTimeout(res, 250)); // the start's own push (pushes are batched)
    f.pushed.length = 0;
    f.s.noteEffortSet(r.tmux, 'max');
    expect((f.s.get(r.sessionId) as WithEffort).effortNow).toBe('max');
    await new Promise((res) => setTimeout(res, 250));
    expect(f.pushed).toHaveLength(1);
    const last = JSON.parse(JSON.stringify(f.pushed[0])) as { t: string; sessions: Array<{ id: string } & WithEffort> };
    expect(last.t).toBe('sessions');
    expect(last.sessions.find((v) => v.id === r.sessionId)?.effortNow).toBe('max');
  });

  it('ignores a level Claude does not have, and a session it does not know', async () => {
    const f = fake();
    const r = await f.s.start({ project: PROJ, effort: 'low' });
    f.s.noteEffortSet(r.tmux, 'turbo');
    expect((f.s.get(r.sessionId) as WithEffort).effortNow).toBeUndefined();
    expect(() => f.s.noteEffortSet('cw-nope-9', 'max')).not.toThrow();
  });

  it('Restart with Bypass uses it too when the window sends no level', async () => {
    const f = fake();
    const r = await f.s.start({ project: PROJ, effort: 'low' });
    f.s.noteEffortSet(r.tmux, 'xhigh');
    await f.s.restartWithBypass(r.tmux);
    const argv = f.argvs[1];
    expect(argv[argv.indexOf('--effort') + 1]).toBe('xhigh');
  });
});

describe('POST /api/sessions/:id/effort remembers the level once the terminal confirms it', () => {
  const PAD = ' '.repeat(69);
  const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const AT = [1, 10, 20, 30, 40]; // where the ▲ sits for each level (server/test/ask.test.ts)
  const picker = (level: string) => [
    '▔▔▔▔', '   Effort', '', `${PAD}Faster                             Smarter`,
    `${PAD}${'─'.repeat(AT[LEVELS.indexOf(level)])}▲${'─'.repeat(41 - AT[LEVELS.indexOf(level)])}`, `${PAD}low     medium     high     xhigh      max`,
    '', '   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel',
  ].join('\n');
  const R = '─'.repeat(60);
  const idle = (above = '') => [above, '● ready', R, '❯ ', R, '  ⏸ manual mode on · ? for shortcuts'].join('\n');

  let t: TestCtx; let app: FastifyInstance; let root: string;
  let screen = idle(); let at = 'high'; let confirm = true;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwresume-')));
    fs.mkdirSync(path.join(root, 'proj'));
    t = makeCtx([root]);
    // Never the real tmux: a stand-in that draws Claude's input line and its /effort picker.
    Object.assign(t.ctx.tmux, {
      nextName: async () => 'cw-proj-1',
      create: async () => undefined,
      has: async (n: string) => n === 'cw-proj-1',
      list: async () => [],
      screen: async () => screen,
      capture: async () => screen,
      paste: async () => undefined,
      sendKeys: async (_n: string, keys: string[]) => {
        for (const k of keys) {
          if (k === 'Enter' && screen === idle()) screen = picker(at);
          else if (k === 'Right' || k === 'Left') { at = LEVELS[LEVELS.indexOf(at) + (k === 'Right' ? 1 : -1)]; screen = picker(at); }
          else if (k === 's') screen = confirm ? idle(`  ⎿  Set effort level to ${at} (this session only): …`) : idle();
          else if (k === 'Escape') screen = idle();
        }
      },
    });
    app = await buildApp(t.ctx, [v2Routes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const setEffort = (level: string) => app.inject({ method: 'POST', url: '/api/sessions/cw-proj-1/effort', payload: { level }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });

  it('a confirmed change is kept on the session', async () => {
    const r = await t.ctx.sessions.start({ project: path.join(root, 'proj'), effort: 'high', snapshot: false });
    expect(r.tmux).toBe('cw-proj-1');
    const res = await setEffort('max');
    expect(res.statusCode, res.body).toBe(200);
    expect((t.ctx.sessions.get(r.sessionId) as WithEffort).effortNow).toBe('max');
  });

  it('one the terminal never confirmed is not', async () => {
    const id = t.ctx.sessions.claudeIdFor('cw-proj-1')!;
    confirm = false; screen = idle();
    const res = await setEffort('low');
    expect(res.statusCode).toBe(409);
    expect((t.ctx.sessions.get(id) as WithEffort).effortNow).toBe('max');
  });
});
