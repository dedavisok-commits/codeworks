import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import { browserHeaders, putFeatureSettings, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, featureStores, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { launchPieceProblems } from '../../src/features/rules.js';
import { launch, inboundOf } from '../../src/features/session-mail/launch.js';
import { firstLine, mailOf, TABLE, targetName, MAX_LINE, KEEP_MS } from '../../src/features/session-mail/mail.js';
import type { LaunchInput } from '../../src/features/types.js';
import { profile } from '../../src/profile/index.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { expectFast } from '../helpers/timing.js';

// Session mail: the record of notes sessions send each other (from the sender's SendMessage calls), the
// launch part that can only tighten crossSessionInbound, the person-only list, masking, the off state.

// A made-up key, built in pieces so no scanner takes this file for a leak.
const GOOGLE_KEY = 'AIza' + 'SyA1b2C3d4E5f6G7h8I9j0KlMnOpQrStUvW';

const input = (o: Partial<LaunchInput> = {}): LaunchInput => ({
  sessionId: 's1', cwd: '/srv/p/alpha', project: 'alpha', kind: 'project', account: '1', resume: false, restart: false, coordinator: false, options: undefined, carried: undefined, ...o,
} as LaunchInput);

describe('the launch part (launch.ts): only ever tightens', () => {
  it("Claude Code's default adds nothing to the launch; refuse sets crossSessionInbound; accept is never set, an old hold refuses", () => {
    const R = { settings: { crossSessionInbound: 'refuse' }, carry: { inbound: 'refuse' } };
    expect(launch(input(), 'default')).toBeNull();
    expect(launch(input(), 'refuse')).toEqual(R);
    expect(launch(input({ options: { inbound: 'refuse' } }), 'default')).toEqual(R);
    // The strictest wins: an explicit "Claude Code's default" never loosens a refuse in Settings.
    expect(launch(input({ options: { inbound: 'default' } }), 'refuse')).toEqual(R);
    expect(launch(input({ options: { inbound: 'default' } }), 'default')).toEqual({ carry: { inbound: 'default' } });
    expect(inboundOf({ inbound: 'accept' })).toBeNull();
    expect(launch(input({ options: { inbound: 'accept' } }), 'default')).toBeNull();
    expect(launch(input({ options: { inbound: 'accept' } }), 'refuse')).toEqual(R);
    expect(inboundOf({ inbound: 'hold' })).toBe('refuse');
    expect(launch(input({ options: { inbound: 'hold' } }), 'default')).toEqual(R);
    expect(launchPieceProblems(launch(input(), 'refuse')!)).toEqual([]);
    expect(launchPieceProblems(launch(input({ options: { inbound: 'default' } }), 'default')!)).toEqual([]);
  });
  it('a restart: the strictest of what it carried, the row and the Settings default; an old carried hold refuses', () => {
    expect(launch(input({ restart: true, carried: { inbound: 'default' } }), 'refuse')?.settings).toEqual({ crossSessionInbound: 'refuse' });
    expect(launch(input({ restart: true, carried: { inbound: 'default' } }), 'default')).toEqual({ carry: { inbound: 'default' } });
    expect(launch(input({ restart: true, carried: { inbound: 'refuse' } }), 'default')?.settings).toEqual({ crossSessionInbound: 'refuse' });
    expect(launch(input({ restart: true, carried: { inbound: 'refuse' }, options: { inbound: 'default' } }), 'default')?.settings).toEqual({ crossSessionInbound: 'refuse' });
    expect(launch(input({ restart: true, carried: { inbound: 'hold' } }), 'default')?.settings).toEqual({ crossSessionInbound: 'refuse' });
    // A helper's worktree under .claude/worktrees/ always refuses, whatever was asked.
    expect(launch(input({ cwd: '/srv/p/alpha/.claude/worktrees/lane', options: { inbound: 'default' } }), 'default'))
      .toEqual({ settings: { crossSessionInbound: 'refuse' }, carry: { inbound: 'refuse', automatic: true } });
  });
  it("a session started in one of the profile's automatic folders always refuses", () => {
    const auto = profile().automaticFolders[0];
    if (!auto) return; // the clean edition has none
    expect(launch(input({ cwd: `${auto}/x`, options: { inbound: 'default' } }), 'default'))
      .toEqual({ settings: { crossSessionInbound: 'refuse' }, carry: { inbound: 'refuse', automatic: true } });
  });
});

describe('texts (mail.ts)', () => {
  it("a target's \" [ref]\" is taken off; the first line is masked and cut", () => {
    expect(targetName('beta-1 [a7f6bf]')).toBe('beta-1');
    expect(targetName('  beta-1  ')).toBe('beta-1');
    expect(targetName(7)).toBe('');
    expect(firstLine('\n\n  Please check the build.\nMore here.')).toBe('Please check the build.');
    expect(firstLine(`Use MAPS_KEY=${GOOGLE_KEY} now`)).not.toContain(GOOGLE_KEY.slice(6));
    expect(firstLine('word '.repeat(100)).length).toBeLessThanOrEqual(MAX_LINE);
  });
  it('a 1 MB message is read quickly (only its start is looked at)', () => {
    const big = `${'x'.repeat(1024 * 1024)}`;
    expectFast('a 1 MB message', () => firstLine(big), 200);
    const lines = `${'a line of a long message\n'.repeat(40_000)}`;
    expectFast('a 1 MB message of short lines', () => firstLine(lines), 200);
  });
});

describe('Session mail through its feature', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  const proj = (name: string) => path.join(root, name);
  const owner = (url: string, payload: unknown, headers: Record<string, string> = browserHeaders(t)) => app.inject({ method: 'POST', url, headers, payload: payload as object });
  let panes = 0;
  function session(project: string, name: string): string {
    const id = crypto.randomUUID();
    fs.mkdirSync(path.join(proj(project), '.codeworks'), { recursive: true });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj(project) } });
    const v = t.ctx.sessions.get(id)!;
    v.taskFile = path.join(proj(project), '.codeworks', `task-${id.slice(0, 8)}.md`);
    v.tmux = `cw-smail-test-${process.pid}-${++panes}`;
    v.status = 'idle';
    v.name = name;
    return id;
  }
  let calls = 0;
  const send = (from: string, to: string, message: string, kind = 'post_tool_use', tool = 'SendMessage') =>
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: from, project: 'x', agent: 'main', kind, summary: '', payload: { tool_name: tool, tool_use_id: `tu${++calls}`, tool_input: { to, message } } });

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsmail-')));
    for (const p of ['alpha', 'beta']) fs.mkdirSync(proj(p), { recursive: true });
    t = makeCtx([root]);
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /session-mail/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  beforeEach(() => { t.ctx.db.prepare(`DELETE FROM ${TABLE}`).run(); setCallingPane(null); });

  it("records a note to another CodeWorks session by its name, for both ends; a subagent's or teammate's name is not recorded", async () => {
    expect(featureOn('session-mail')).toBe(true);
    const a = session('alpha', 'alpha-1');
    const b = session('beta', 'beta-1');
    send(a, 'beta-1 [a7f6bf]', 'Your API changed: the /users route now needs a page number.\nDetails follow.');
    send(a, 'researcher', 'Look up the docs.');
    send(a, 'main', 'Done.');
    send(a, 'beta-1', 'Not a SendMessage call.', 'post_tool_use', 'Bash');
    send(a, 'beta-1', 'Second note.', 'tool_failure');
    const mine = mailOf(t.ctx, a);
    expect(mine.map((m) => [m.toName, m.line, m.status])).toEqual([['beta-1', 'Second note.', 'failed'], ['beta-1', 'Your API changed: the /users route now needs a page number.', 'sent']]);
    expect(mine[0]).toMatchObject({ fromSession: a, fromName: 'alpha-1', fromProject: 'alpha', toSession: b, toProject: 'beta' });
    expect(mailOf(t.ctx, b)).toHaveLength(2);
    // The same call seen twice (a replayed event) is one row.
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: a, project: 'x', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'SendMessage', tool_use_id: `tu${calls}`, tool_input: { to: 'beta-1', message: 'again' } } });
    expect(mailOf(t.ctx, a)).toHaveLength(2);
  });

  it('a name two running sessions share, an ended session, or the sender itself is not a recipient', async () => {
    const a = session('alpha', 'solo');
    session('beta', 'twin');
    session('beta', 'twin');
    const c = session('beta', 'gone');
    t.ctx.sessions.get(c)!.status = 'done';
    for (const to of ['twin', 'gone', 'solo']) send(a, to, 'hello');
    expect(mailOf(t.ctx, a)).toEqual([]);
  });

  it("matches the name a session was started with (--name) before the name CodeWorks shows", async () => {
    const a = session('alpha', 'a-disp');
    const b = session('beta', 'shown-name');
    (t.ctx.sessions.get(b) as unknown as { launch?: { display: string } }).launch = { display: 'started-as' };
    send(a, 'started-as', 'by its start name');
    expect(mailOf(t.ctx, a).map((m) => [m.toSession, m.toName])).toEqual([[b, 'started-as']]);
  });

  it('masks keys in the first line, in the table and in the list', async () => {
    const a = session('alpha', 'a-mask');
    session('beta', 'b-1');
    send(a, 'b-1', `Use MAPS_KEY=${GOOGLE_KEY} for the maps`);
    const rows = mailOf(t.ctx, a);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(GOOGLE_KEY.slice(6));
    const raw = JSON.stringify(t.ctx.db.prepare(`SELECT * FROM ${TABLE}`).all());
    expect(raw).not.toContain(GOOGLE_KEY.slice(6));
  });

  it('the list is person-only and says what the session was started with', async () => {
    const a = session('alpha', 'a-list');
    session('beta', 'b-list');
    send(a, 'b-list', 'Hi there');
    const v = t.ctx.sessions.get(a)! as unknown as { launch?: { parts?: Record<string, { carry?: unknown }> } };
    v.launch = { parts: { 'session-mail': { carry: { inbound: 'refuse' } } } };
    const r = await owner('/api/session-mail/list', { session: a });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ inbound: 'refuse', automatic: false, messages: [{ toName: 'b-list', line: 'Hi there', status: 'sent' }] });
    expect((await owner('/api/session-mail/list', { session: 'nope' })).statusCode).toBe(404);
    setCallingPane(async () => ({ tmux: 'cw-alpha-1', id: a }));
    const fromSession = await owner('/api/session-mail/list', { session: a });
    expect(fromSession.statusCode).toBe(403);
    expect(fromSession.json().error).toMatch(/^Only you can read session mail.*came from a Claude session/);
    setCallingPane(null);
    const h = browserHeaders(t);
    expect((await owner('/api/session-mail/list', { session: a }, { cookie: h.cookie, 'x-csrf-token': h['x-csrf-token'], 'x-cw-device': h['x-cw-device'] })).statusCode).toBe(403);
    expect((await owner('/api/session-mail/list', { session: a }, { cookie: h.cookie, 'x-cw-device': h['x-cw-device'], 'x-test-via': 'apache' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/session-mail/list', headers: h })).statusCode).toBe(404);
  });

  it("the Settings default takes only Claude Code's default or refuse", async () => {
    expect((await putFeatureSettings(app, t, 'session-mail', { inbound: 'refuse' })).statusCode).toBe(200);
    expect((await putFeatureSettings(app, t, 'session-mail', { inbound: 'accept' })).statusCode).toBe(400);
    // An old hold is read as refuse (the stricter of the two left), never refused into the default.
    expect((await putFeatureSettings(app, t, 'session-mail', { inbound: 'hold' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/features/session-mail/settings', headers: browserHeaders(t) })).json()).toMatchObject({ value: { inbound: 'refuse' } });
    expect((await putFeatureSettings(app, t, 'session-mail', { inbound: 'default' })).statusCode).toBe(200);
  });

  it('prune drops rows past the keeping time; Delete project and the export see a project\'s rows', async () => {
    const a = session('alpha', 'a-prune');
    session('beta', 'b-prune');
    send(a, 'b-prune', 'one');
    const store = featureStores().find((s) => s.feature === 'session-mail')!.store;
    if (!store.perProject) throw new Error('per project');
    expect((await store.exportProject(t.ctx, proj('beta'))).map((f) => f.path)).toEqual(['mail.json']);
    expect(await store.prune!(t.ctx, Date.now() + KEEP_MS + 1000)).toBe(1);
    send(a, 'b-prune', 'two');
    await store.eraseProject(t.ctx, proj('alpha'));
    expect(mailOf(t.ctx, a)).toEqual([]);
  });

  it('turned off: nothing is recorded and the route answers the marked 404', async () => {
    expect((await setFeature(app, t, 'session-mail', false)).statusCode).toBe(200);
    try {
      const a = session('alpha', 'a-off');
      session('beta', 'b-off');
      send(a, 'b-off', 'while off');
      expect(mailOf(t.ctx, a)).toEqual([]);
      const r = await owner('/api/session-mail/list', { session: a });
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('session-mail');
    } finally { expect((await setFeature(app, t, 'session-mail', true)).statusCode).toBe(200); }
  });
});
