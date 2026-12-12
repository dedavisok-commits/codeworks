import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { TokenUsage, type SlotUsage } from '../../src/services/tokenUsage.js';
import { contextGauge } from '../../src/services/contextGauge.js';
import { feature } from '../../src/features/usage-where/index.js';
import { cacheRow, contextRows, ranked, safeName, selfStartedRow, useRows, SLOT, type UseInputs } from '../../src/features/usage-where/rows.js';
import { whereFor } from '../../src/features/usage-where/service.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Where the usage went: the checkers on invented figures, then the routes through the loader. No real Claude run.
const MIN = 60_000;
const T0 = Math.floor(Date.UTC(2026, 10, 9, 15, 0) / SLOT) * SLOT;
const slot = (cacheWrite: number, o: Partial<SlotUsage> = {}): SlotUsage => ({ input: 0, cacheWrite, cacheRead: 0, output: 100, ...o });

describe('contextRows: rules, connector tools, skills and agents from the /context rows', () => {
  const rows = [
    { name: 'System prompt', kind: 'system', tokens: 6000 }, { name: 'Memory files', kind: 'memory', tokens: 9000 }, { name: 'MCP tools', kind: 'mcp', tokens: 12000 },
    { name: 'Skills', kind: 'skills', tokens: 3000 }, { name: 'Messages', kind: 'messages', tokens: 20000 }, { name: 'Free space', kind: 'free', tokens: 900000 }, { name: 'Autocompact buffer', kind: 'buffer', tokens: 33000 },
  ];
  it('names each, with a share of what is in the window (free space and the buffer are not "in" it)', () => {
    const r = contextRows(rows);
    expect(r.map((x) => x.id)).toEqual(['rules', 'connector-tools', 'skills']);
    expect(r[0]).toMatchObject({ tokens: 9000, share: 18, fix: { command: '/memory' } });
    expect(r[0].text).toContain('about 9,000 tokens');
    expect(r[1].share).toBe(24);
  });
  it('gives nothing without a reading', () => { expect(contextRows(null)).toEqual([]); expect(contextRows([])).toEqual([]); });
});

describe('useRows: connectors and plugins that did nothing in this session', () => {
  const server = (o: Record<string, unknown>) => ({ name: 'playwright', label: 'playwright', kind: 'local', status: 'connected', tools: ['a', 'b'], calls: 0, lastAt: 0, toolCalls: {}, ...o });
  const base = (o: Partial<UseInputs> = {}): UseInputs => ({ servers: [], skillsUsed: [], agentsUsed: [], builtinUsed: [], inventory: null, contextRows: null, ...o }) as UseInputs;
  it('lists a loaded connector never called, with the command first and a warning about other sessions', () => {
    const r = useRows(base({ servers: [server({}) as never] }));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: 'connector-unused', fix: { command: 'claude mcp remove playwright' } });
    expect(r[0].fix?.note).toMatch(/Another session may use it/);
  });
  it('leaves out failed, configured-only and tool-less connectors, which take no room here', () => {
    const r = useRows(base({ servers: [server({ status: 'failed' }), server({ name: 'x', status: 'configured' }), server({ name: 'y', tools: [] })] as never }));
    expect(r).toEqual([]);
  });
  it('says a connector is quiet only with enough calls to judge, and never shows a command for an unsafe name', () => {
    const quiet = useRows(base({ servers: [server({ calls: 2 }) as never], builtinUsed: [{ name: 'Bash', calls: 60, lastAt: 0 }] }));
    expect(quiet[0]).toMatchObject({ kind: 'connector-quiet' });
    expect(quiet[0].text).toContain('2 times in 62 tool calls');
    expect(useRows(base({ servers: [server({ calls: 2 }) as never], builtinUsed: [{ name: 'Bash', calls: 10, lastAt: 0 }] }))).toEqual([]);
    const odd = useRows(base({ servers: [server({ name: 'x; reboot', label: 'x' }) as never] }));
    expect(odd[0].fix?.command).toBeNull();
  });
  it("never offers CodeWorks' own bridge for removal, with no calls or few", () => {
    expect(useRows(base({ servers: [server({ name: 'codeworks-bridge', label: 'codeworks-bridge' }) as never] }))).toEqual([]);
    expect(useRows(base({ servers: [server({ name: 'codeworks-bridge', calls: 1 }) as never], builtinUsed: [{ name: 'Bash', calls: 200, lastAt: 0 }] }))).toEqual([]);
    expect(useRows(base({ inventory: { plugins: [{ name: 'codeworks-bridge' }] } }))).toEqual([]);
  });
  it('a claude.ai connector is changed at claude.ai, with no command', () => {
    const r = useRows(base({ servers: [server({ name: 'claude_ai_Gmail', label: 'Gmail', kind: 'claude.ai' }) as never] }));
    expect(r[0].fix?.command).toBeNull();
    expect(r[0].fix?.note).toContain('claude.ai/settings/connectors');
  });
  it('a plugin that did nothing is listed; one whose skill was used is not; a plugin with a connector warns about the re-read', () => {
    const inv = { plugins: [{ name: 'hookify' }, { name: 'context7' }, { name: 'quiet-one' }] };
    const r = useRows(base({
      inventory: inv, skillsUsed: [{ name: 'hookify:help', calls: 1, lastAt: 0 }],
      servers: [server({ name: 'plugin_context7_context7', label: 'context7', kind: 'plugin' }) as never],
    }));
    expect(r.map((x) => x.id).sort()).toEqual(['connector-unused:plugin_context7_context7', 'plugin-unused:context7', 'plugin-unused:quiet-one']);
    const quiet = r.find((x) => x.id === 'plugin-unused:quiet-one')!;
    expect(quiet.fix?.command).toBe('claude plugin disable quiet-one');
    expect(quiet.fix?.note).toMatch(/does not force a re-read/);
    expect(r.find((x) => x.id === 'plugin-unused:context7')!.fix?.note).toMatch(/reads the whole conversation again/);
  });
});

describe('cacheRow: a rebuild after a break of an hour or more', () => {
  it('counts the cache written again after a long gap, and only that', () => {
    const slots = new Map<number, SlotUsage>([[T0, slot(2000)], [T0 + 5 * MIN, slot(3000)], [T0 + 125 * MIN, slot(80_000)], [T0 + 130 * MIN, slot(1000)], [T0 + 140 * MIN, slot(60_000)]]);
    const r = cacheRow(slots, T0 + 3 * 3_600_000)!;
    expect(r).toMatchObject({ kind: 'cache-cold', tokens: 80_000 });
    expect(r.text).toContain('1 time after a break of an hour');
    expect(r.lookedBack).toMatch(/shorter than an hour cannot be told/);
  });
  it('shows nothing when the gaps are short or the rewrite is small', () => {
    expect(cacheRow(new Map([[T0, slot(50_000)], [T0 + 30 * MIN, slot(50_000)]]), T0 + MIN)).toBeNull();
    expect(cacheRow(new Map([[T0, slot(1000)], [T0 + 200 * MIN, slot(5000)]]), T0 + 300 * MIN)).toBeNull();
    expect(cacheRow(new Map(), T0)).toBeNull();
  });
});

describe('selfStartedRow: busy stretches with no prompt just before', () => {
  const stretches = [0, 60, 120, 180].map((m) => T0 + m * MIN);
  const slots = new Map<number, SlotUsage>(stretches.map((t) => [t, slot(5000)] as const));
  it('counts stretches that began with no typed prompt in the 10 minutes before, once enough of them', () => {
    const r = selfStartedRow(slots, [T0 - 3 * MIN], [], T0 + 4 * 3_600_000)!;
    expect(r).toMatchObject({ kind: 'self-started', fix: { command: null } });
    expect(r.text).toContain('3 times');
    expect(r.text).toContain('since the session last stopped');
    expect(r.text).toContain('out of 4 busy stretches');
  });
  it('is quiet with too few, with every stretch prompted, and with no prompt record at all', () => {
    expect(selfStartedRow(slots, [T0 - 3 * MIN, stretches[1] - MIN], [], T0 + 4 * 3_600_000)).toBeNull();
    expect(selfStartedRow(slots, stretches.map((t) => t - MIN), [], T0 + 4 * 3_600_000)).toBeNull();
    expect(selfStartedRow(slots, [], [], T0)).toBeNull();
  });
});

describe('selfStartedRow with stop events', () => {
  const stretches = [0, 60, 120, 180].map((t) => T0 + t * MIN);
  const slots = new Map<number, SlotUsage>(stretches.map((t) => [t, slot(5000)] as const));
  it('a prompt typed long ago does not make a later stretch typed once the session has stopped since', () => {
    const prompts = [T0 - 2 * MIN]; // 40 minutes before the 2nd stretch, but the session stopped at T0 + 20 min
    const stops = [T0 + 20 * MIN, T0 + 80 * MIN, T0 + 140 * MIN];
    const r = selfStartedRow(slots, prompts, stops, T0 + 4 * 3_600_000)!;
    expect(r.text).toContain('3 times'); // stretches 2, 3 and 4
  });
  it('a prompt after the last stop makes the stretch typed even when it came more than 10 minutes before', () => {
    const prompts = [T0 - MIN, stretches[1] - 30 * MIN, stretches[2] - 30 * MIN, stretches[3] - 30 * MIN];
    const stops = [T0 + 20 * MIN, stretches[1] - 40 * MIN, stretches[2] - 40 * MIN, stretches[3] - 40 * MIN];
    expect(selfStartedRow(slots, prompts, stops, T0 + 4 * 3_600_000)).toBeNull();
  });
});

describe('ranked and the safe name check', () => {
  it('ranks by share, then tokens, rows with no share last', () => {
    const mk = (id: string, share: number | null, tokens: number | null) => ({ id, kind: 'rules', title: id, text: '', tokens, share, basis: '', lookedBack: '', fix: null }) as never;
    expect(ranked([mk('c', null, 5), mk('a', 10, 1), mk('b', 30, 1)]).map((r) => r.id)).toEqual(['b', 'a', 'c']);
  });
  it('accepts plain names only, and a 1 MB name is refused at once', () => {
    expect(safeName('context7')).toBe(true);
    for (const bad of ['a b', 'a;b', '$(x)', '', '-x', 'a\nb']) expect(safeName(bad)).toBe(false);
    const big = 'a'.repeat(1_000_000);
    const t0 = Date.now();
    expect(safeName(big)).toBe(false);
    expect(safeName(big + '!')).toBe(false);
    expect(Date.now() - t0).toBeLessThan(250);
  });
});

describe('through the loader and the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restoreEdition: (() => void) | null = null;
  let dir: string;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  const id = crypto.randomUUID();

  beforeAll(async () => {
    t = makeCtx([]);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwuw-'));
    restoreEdition = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /usage-where/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    const w = whereFor(t.ctx);
    w.usage = new TokenUsage(dir);
    w.inventoryOf = async () => ({ plugins: [{ name: 'idle-plugin' }] });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: dir } });
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('is declared as the contract asks: Sessions and cost, both editions, on in both, nothing stored', () => {
    expect(feature).toMatchObject({ id: 'usage-where', group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, idea: 26, stores: [] });
    expect(featureOn('usage-where')).toBe(true);
  });
  it('needs a login, refuses an unknown session, and gives a session its rows from the /context reading', async () => {
    expect((await app.inject({ method: 'GET', url: `/api/usage-where?session=${id}` })).statusCode).toBe(401);
    expect((await get('/api/usage-where?session=nobody')).statusCode).toBe(404);
    expect((await get('/api/usage-where')).statusCode).toBe(404);
    const none = (await get(`/api/usage-where?session=${id}`)).json();
    expect(none.rows).toEqual([]);
    expect(none.limits.join(' ')).toMatch(/No \/context reading/);
    expect(none.note).toMatch(/approximate/);
    const g = contextGauge(t.ctx) as unknown as { ctx: { kv: { set(k: string, v: unknown): void; get<T>(k: string, d: T): T } } };
    g.ctx.kv.set('contextBreakdowns', { [id]: { at: Date.now(), rows: [{ name: 'Memory files', kind: 'memory', tokens: 9000 }, { name: 'Messages', kind: 'messages', tokens: 9000 }] } });
    const r = (await get(`/api/usage-where?session=${id}`)).json();
    expect(r.rows[0]).toMatchObject({ id: 'rules', share: 50, fix: { command: '/memory' } });
  });
  it('the all-sessions list answers for sessions with tokens only (none here), behind the login', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/usage-where/all' })).statusCode).toBe(401);
    expect((await get('/api/usage-where/all')).json()).toMatchObject({ sessions: [] });
  });
  it('slotsOfSession and the all-sessions list read the session\'s own transcript: tokens, biggest first, with its top rows', async () => {
    const proj = path.join(dir, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    const now = Date.now();
    const line = (mid: string, ago: number) => JSON.stringify({ type: 'assistant', timestamp: new Date(now - ago).toISOString(), cwd: dir, sessionId: id, message: { id: mid, usage: { input_tokens: 10, cache_creation_input_tokens: 5000, cache_read_input_tokens: 100, output_tokens: 50 } } });
    fs.writeFileSync(path.join(proj, `${id}.jsonl`), [line('m1', 2 * MIN), line('m2', 1 * MIN)].join('\n') + '\n');
    await whereFor(t.ctx).usage.refresh(true); // past the 10 s pause between scans
    const slots = await whereFor(t.ctx).usage.slotsOfSession(id);
    expect([...slots.values()].reduce((a, v) => a + v.cacheWrite, 0)).toBe(10_000);
    expect((await whereFor(t.ctx).usage.slotsOfSession('other')).size).toBe(0);
    const all = (await get('/api/usage-where/all')).json();
    expect(all.sessions).toHaveLength(1);
    expect(all.sessions[0]).toMatchObject({ sessionId: id, tokens: 10_120 });
    expect(all.sessions[0].top[0]).toMatchObject({ id: 'rules' });
    expect(all.sessions[0].top.every((x: { kind: string }) => ['rules', 'connector-tools', 'skills', 'agents', 'cache-cold', 'self-started'].includes(x.kind))).toBe(true);
  });
  it('the all-sessions list reads no transcript and no plugin list, cuts to 30 before looking, and a session on another box has no rows', async () => {
    const w = whereFor(t.ctx);
    const calls: string[] = [];
    const real = w.inventoryOf;
    w.inventoryOf = async (c) => { calls.push(c); return null; };
    const tools = await import('../../src/services/sessionTools.js');
    const spy = vi.spyOn(tools.sessionTools, 'report');
    try {
      await get('/api/usage-where/all');
      expect(spy).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    } finally { spy.mockRestore(); w.inventoryOf = real; }
    const box = { ...t.ctx.sessions.get(id)!, host: 'otherbox' } as never;
    const r = await w.report(box);
    expect(r.rows).toEqual([]);
    expect(r.limits.join(' ')).toMatch(/No rows for a session on another box/);
  });
  it('hidden sessions are left out before the cut to 30, so they never crowd out the shown ones; Show hidden asks for them', async () => {
    const w = whereFor(t.ctx);
    const realUsage = w.usage;
    const hiddenIds = Array.from({ length: 31 }, () => crypto.randomUUID());
    const shown = crypto.randomUUID();
    for (const h of [...hiddenIds, shown]) t.ctx.sessions.ingest({ ts: Date.now(), session_id: h, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: dir } });
    for (const h of hiddenIds) t.ctx.sessions.setHidden(h, true);
    const by = new Map<string, number>([...hiddenIds.map((h, i) => [h, 1_000_000 + i] as [string, number]), [shown, 50]]);
    w.usage = { newTokensBySessionSince: async () => by, slotsOfSession: async () => new Map() } as unknown as TokenUsage;
    try {
      const off = (await get('/api/usage-where/all')).json();
      expect(off.sessions.map((r: { sessionId: string }) => r.sessionId)).toEqual([shown]);
      expect(off.more).toBe(0);
      const on = (await get('/api/usage-where/all?hidden=1')).json();
      expect(on.sessions).toHaveLength(30);
      expect(on.sessions.every((r: { hidden: boolean }) => r.hidden)).toBe(true);
      expect(on.more).toBe(2);
    } finally {
      w.usage = realUsage;
      for (const h of hiddenIds) t.ctx.sessions.setHidden(h, false);
    }
  });
  it('off: every route answers the marked 404', async () => {
    expect((await setFeature(app, t, 'usage-where', false)).statusCode).toBe(200);
    const r = await get(`/api/usage-where?session=${id}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('usage-where');
    expect((await get('/api/usage-where/all')).headers['x-codeworks-feature-off']).toBe('usage-where');
    expect((await setFeature(app, t, 'usage-where', true)).statusCode).toBe(200);
  });
});
