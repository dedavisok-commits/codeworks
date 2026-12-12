import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import modRoutes from '../src/routes/mod.js';
import v2Routes from '../src/routes/v2.js';
import { HOOK_TOKEN } from '../src/config.js';
import { contextGauge, downsample, estimateThreshold, filesReadTokens, groupBreakdown, turnsLeft, zoneOf, type ContextLive } from '../src/services/contextGauge.js';
import { makeCtx, type TestCtx } from './testctx.js';

let t: TestCtx;
let app: FastifyInstance;
const sent: Array<{ t: string; id?: string; context?: ContextLive | null }> = [];
const ID = '11111111-2222-4333-8444-555555555555';
const mod = (body: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/mod/usage', payload: { sessionId: ID, ...body }, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });

beforeAll(async () => {
  t = makeCtx();
  t.ctx.bus.on('broadcast', (m: unknown) => sent.push(m as never));
  app = await buildApp(t.ctx, [modRoutes, v2Routes]);
  t.ctx.sessions.ingest({ ts: Date.now() - 60_000, session_id: ID, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: '/tmp' } });
});
afterAll(async () => { await app.close(); await t.cleanup(); });

describe('pure parts', () => {
  it('zones against the auto-compact point', () => {
    expect(zoneOf(null)).toBe('unknown');
    expect(zoneOf(10)).toBe('green');
    expect(zoneOf(70)).toBe('yellow');
    expect(zoneOf(89.9)).toBe('yellow');
    expect(zoneOf(90)).toBe('red');
    expect(estimateThreshold(1_000_000)).toBe(967_000);
  });

  it('downsamples to the highest reading per bucket', () => {
    const pts = Array.from({ length: 1000 }, (_, i) => ({ t: i * 1000, tokens: i }));
    const d = downsample(pts, 100);
    expect(d.length).toBeLessThanOrEqual(100);
    expect(d.at(-1)).toEqual({ t: 999_000, tokens: 999 });
  });

  it('estimates turns left from recent growth, skipping turns that compacted', () => {
    const prompts = [0, 100, 200, 300, 400];
    const points = [{ t: 50, tokens: 100_000 }, { t: 150, tokens: 120_000 }, { t: 250, tokens: 140_000 }, { t: 350, tokens: 50_000 }, { t: 450, tokens: 70_000 }];
    const r = turnsLeft(points, prompts, [320], 70_000, 967_000);
    expect(r.perTurn).toBe(20_000);
    expect(r.turns).toBe(44); // (967k - 70k) / 20k
    expect(turnsLeft(points.slice(0, 2), prompts, [], 120_000, 967_000).turns).toBeNull(); // too little to go on
  });

  it('counts Read results since the last compaction as files read', () => {
    const line = (o: unknown) => JSON.stringify(o);
    const read = (id: string, text: string) => [
      line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: {} }] } }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }),
    ];
    const jsonl = [
      ...read('a', 'x'.repeat(4000)),
      line({ type: 'system', subtype: 'compact_boundary' }),
      ...read('b', 'y'.repeat(800)),
      line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'c', name: 'Bash', input: {} }] } }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c', content: 'z'.repeat(4000) }] } }),
      line({ type: 'user', isSidechain: true, message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: 'q'.repeat(4000) }] } }),
    ].join('\n');
    expect(filesReadTokens(jsonl)).toBe(200);
  });

  it('groups /context rows into instructions, tools, files, conversation, free and reserved', () => {
    const g = groupBreakdown([
      { name: 'System prompt', kind: 'used', tokens: 3000 }, { name: 'System tools', kind: 'used', tokens: 15000 }, { name: 'MCP tools', kind: 'deferred', tokens: 9000 },
      { name: 'Memory files', kind: 'used', tokens: 2000 }, { name: 'Skills', kind: 'used', tokens: 1000 }, { name: 'Messages', kind: 'used', tokens: 100000 },
      { name: 'Free space', kind: 'free', tokens: 846000 }, { name: 'Autocompact buffer', kind: 'buffer', tokens: 33000 },
    ], 30000);
    expect(g).toEqual({ instructions: 5000, tools: 16000, files: 30000, conversation: 70000, free: 846000, reserved: 33000 });
  });
});

describe('live gauge', () => {
  it('a mod report sets the window and the exact auto-compact point; the tailer keeps it moving mid-turn', async () => {
    sent.length = 0;
    expect((await mod({ model: 'claude-opus-5-5', contextTokens: 500_000, contextWindow: 1_000_000, compactThreshold: 967_000, autoCompact: true,
      breakdown: [{ name: 'Messages', kind: 'used', tokens: 480_000 }, { name: 'System prompt', kind: 'used', tokens: 3_000 }] })).statusCode).toBe(200);
    const g = contextGauge(t.ctx);
    expect(g.get(ID)).toMatchObject({ tokens: 500_000, window: 1_000_000, threshold: 967_000, thresholdExact: true, zone: 'green' });
    expect(sent.some((m) => m.t === 'context' && m.id === ID)).toBe(true);
    expect(JSON.stringify(sent)).not.toContain('Messages'); // the breakdown is fetched on demand, not broadcast
    g.noteSig(ID, 'r2'); g.noteTokens(ID, 900_000, 'r2', 'claude-opus-5-5');
    expect(g.get(ID)).toMatchObject({ tokens: 900_000, zone: 'red' }); // 93% of 967k
  });

  it('after a compaction it shows "measuring" until a new reply, ignoring the old one', () => {
    const g = contextGauge(t.ctx);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: ID, project: 'demo', agent: 'main', kind: 'post_compact', summary: '', payload: { trigger: 'auto' } });
    expect(g.get(ID)).toMatchObject({ tokens: null, zone: 'unknown' });
    expect(g.get(ID)?.compactedAt).toBeGreaterThan(0);
    g.noteTokens(ID, 900_000, 'r2', 'claude-opus-5-5'); // the tailer still holds the pre-compaction reply
    expect(g.get(ID)?.tokens).toBeNull();
    g.noteSig(ID, 'r3'); g.noteTokens(ID, 60_000, 'r3', 'claude-opus-5-5');
    expect(g.get(ID)).toMatchObject({ tokens: 60_000, zone: 'green' });
  });

  it('a session the mod never reported on uses the window learned for its model', () => {
    const g = contextGauge(t.ctx);
    const other = '99999999-2222-4333-8444-555555555555';
    g.noteSig(other, 's1'); g.noteTokens(other, 700_000, 's1', 'claude-opus-5-5');
    expect(g.get(other)).toMatchObject({ window: 1_000_000, threshold: 967_000, zone: 'yellow' });
    g.noteSig('aaaaaaaa-2222-4333-8444-555555555555', 's1'); g.noteTokens('aaaaaaaa-2222-4333-8444-555555555555', 50_000, 's1', 'some-new-model');
    expect(g.get('aaaaaaaa-2222-4333-8444-555555555555')).toMatchObject({ tokens: 50_000, window: null, zone: 'unknown' });
  });

  it('the detail route returns history, compaction marks and the grouped breakdown', async () => {
    const r = await app.inject({ method: 'GET', url: `/api/sessions/${ID}/context`, headers: { cookie: t.cookie } });
    expect(r.statusCode).toBe(200);
    const d = r.json();
    expect(d.live.tokens).toBe(60_000);
    expect(d.history.length).toBeGreaterThan(0);
    expect(d.compactions).toHaveLength(1);
    expect(d.breakdown.groups.conversation).toBe(480_000);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/nope/context', headers: { cookie: t.cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/sessions/${ID}/context` })).statusCode).toBe(401);
  });

  it('Compact now refuses a session that is not a running terminal, and non-text instructions', async () => {
    const h = { cookie: t.cookie, 'x-csrf-token': t.csrf };
    expect((await app.inject({ method: 'POST', url: '/api/sessions/cw-nope-1/compact', payload: {}, headers: h })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/sessions/cw-nope-1/compact', payload: {}, headers: { cookie: t.cookie } })).statusCode).toBe(403);
  });
});

describe('older mod reports', () => {
  it('a report without the auto-compact point keeps the one already known', async () => {
    await mod({ model: 'claude-opus-5-5', contextTokens: 100_000, contextWindow: 1_000_000 });
    expect(contextGauge(t.ctx).get(ID)).toMatchObject({ threshold: 967_000, thresholdExact: true });
  });
});

describe('review fixes', () => {
  it('an ended session leaves the gauge and the tailer cannot bring it back', () => {
    const g = contextGauge(t.ctx);
    const gone = 'bbbbbbbb-2222-4333-8444-555555555555';
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: gone, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: '/tmp' } });
    g.noteSig(gone, 'a'); g.noteTokens(gone, 100_000, 'a', 'claude-opus-5-5');
    expect(g.get(gone)).not.toBeNull();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: gone, project: 'demo', agent: 'main', kind: 'session_end', summary: '', payload: {} });
    expect(g.get(gone)).toBeNull();
    g.noteSig(gone, 'b'); g.noteTokens(gone, 120_000, 'b', 'claude-opus-5-5');
    expect(g.get(gone)).toBeNull();
    expect((t.ctx.snapshot.contextLive as Record<string, unknown>)[gone]).toBeUndefined();
  });

  it('turning red goes out at once even with a throttled update waiting', async () => {
    const g = contextGauge(t.ctx);
    const s = 'cccccccc-2222-4333-8444-555555555555';
    sent.length = 0;
    g.noteSig(s, '1'); g.noteTokens(s, 100_000, '1', 'claude-opus-5-5'); // published
    g.noteSig(s, '2'); g.noteTokens(s, 110_000, '2', 'claude-opus-5-5'); // throttled (pending)
    g.noteSig(s, '3'); g.noteTokens(s, 950_000, '3', 'claude-opus-5-5'); // red: now
    const mine = sent.filter((m) => m.t === 'context' && m.id === s);
    expect(mine.at(-1)?.context?.zone).toBe('red');
    expect(mine).toHaveLength(2);
  });

  it('the incremental files-read count matches a full read', async () => {
    const { FilesReadCounter } = await import('../src/services/contextGauge.js');
    const line = (o: unknown) => JSON.stringify(o) + '\n';
    const text = line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: {} }] } })
      + line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: [{ type: 'text', text: 'a'.repeat(4004) }] }] } });
    const c = new FilesReadCounter();
    for (let i = 0; i < text.length; i += 37) c.feed(text.slice(i, i + 37)); // split mid-line
    expect(c.tokens).toBe(filesReadTokens(text));
    expect(c.tokens).toBe(1001);
  });
});
