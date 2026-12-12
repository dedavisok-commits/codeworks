import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TokenUsage, lineUsage } from '../src/services/tokenUsage.js';

const reply = (id: string, u: Record<string, number>, cwd: string, ts = '2026-10-10T10:00:00.000Z', sessionId = 's1') =>
  JSON.stringify({ type: 'assistant', cwd, sessionId, timestamp: ts, message: { id, usage: u } });

describe('token usage', () => {
  it('counts a reply once even when it spans several lines', () => {
    const seen: string[] = [];
    const a = lineUsage(reply('m1', { input_tokens: 2, cache_creation_input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 5 }, '/p'), seen);
    expect(a?.t).toMatchObject({ input: 2, cacheWrite: 10, cacheRead: 100, output: 5, total: 117, messages: 1 });
    seen.push('m1');
    expect(lineUsage(reply('m1', { output_tokens: 5 }, '/p'), seen)).toBeNull();
    expect(lineUsage(JSON.stringify({ type: 'user', message: { content: 'hi' } }), [])).toBeNull();
  });
  it('totals per project (incl. subagent files), last 24h, one session, and only new bytes on refresh', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-tok-'));
    const proj = path.join(root, '-srv-www-x');
    fs.mkdirSync(path.join(proj, 's1', 'subagents'), { recursive: true });
    const now = Date.parse('2026-10-10T12:00:00.000Z');
    fs.writeFileSync(path.join(proj, 's1.jsonl'), [reply('a', { input_tokens: 1, output_tokens: 9 }, '/srv/www/x'), reply('a', { input_tokens: 1, output_tokens: 9 }, '/srv/www/x'), reply('b', { input_tokens: 5, output_tokens: 5 }, '/srv/www/x/sub', '2026-10-01T00:00:00.000Z')].join('\n') + '\n');
    fs.writeFileSync(path.join(proj, 's1', 'subagents', 'agent-1.jsonl'), reply('c', { output_tokens: 100 }, '/srv/www/x') + '\n');
    fs.writeFileSync(path.join(proj, 'other.jsonl'), reply('d', { output_tokens: 1000 }, '/srv/www/xy', undefined, 's2') + '\n');
    const t = new TokenUsage(root);
    let r = await t.forProject('/srv/www/x', 's1', now);
    expect(r.project.total).toBe(120);
    expect(r.project.messages).toBe(3);
    expect(r.last24h).toBe(110); // b was 9 days ago
    expect(r.session?.total).toBe(120); // the subagent's lines carry the parent session id
    fs.appendFileSync(path.join(proj, 's1.jsonl'), reply('e', { output_tokens: 7 }, '/srv/www/x') + '\n');
    await t.refresh(true);
    r = await t.forProject('/srv/www/x', undefined, now);
    expect(r.project.total).toBe(127);
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('usage since a time splits new tokens from cache re-reads (the credits pill shows new tokens)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-tok-'));
    const proj = path.join(root, '-srv-www-x');
    fs.mkdirSync(proj, { recursive: true });
    const recent = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    fs.writeFileSync(path.join(proj, 's1.jsonl'), [
      reply('old', { input_tokens: 50, output_tokens: 50 }, '/srv/www/x', recent(120)),
      reply('n1', { input_tokens: 3, cache_creation_input_tokens: 20, cache_read_input_tokens: 9000, output_tokens: 40 }, '/srv/www/x', recent(30)),
      reply('n2', { input_tokens: 1, cache_read_input_tokens: 1000, output_tokens: 6 }, '/srv/www/x', recent(10)),
    ].join('\n') + '\n');
    const t = new TokenUsage(root);
    const u = await t.usageSince(Date.now() - 60 * 60_000);
    expect(u).toEqual({ input: 4, cacheWrite: 20, cacheRead: 10_000, output: 46, fresh: 70, total: 10_070 });
    expect(await t.totalSince(Date.now() - 60 * 60_000)).toBe(10_070);
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('new tokens per session since a time: cache re-reads left out, a subagent counts for its parent, old replies and other boxes left out', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-tok-'));
    const proj = path.join(root, '-srv-projects-x');
    fs.mkdirSync(path.join(proj, 's1', 'subagents'), { recursive: true });
    const recent = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    fs.writeFileSync(path.join(proj, 's1.jsonl'), [
      reply('old', { input_tokens: 500, output_tokens: 500 }, '/srv/projects/x', recent(180), 's1'),
      reply('n1', { input_tokens: 3, cache_creation_input_tokens: 20, cache_read_input_tokens: 9000, output_tokens: 40 }, '/srv/projects/x', recent(30), 's1'),
    ].join('\n') + '\n');
    // a subagent's own transcript: named for the agent, its lines carry the parent's session id
    fs.writeFileSync(path.join(proj, 's1', 'subagents', 'agent-9.jsonl'), reply('a1', { output_tokens: 100 }, '/srv/projects/x', recent(20), 's1') + '\n');
    fs.writeFileSync(path.join(proj, 's2.jsonl'), reply('b1', { input_tokens: 10, output_tokens: 15 }, '/srv/projects/y', recent(5), 's2') + '\n');
    fs.writeFileSync(path.join(proj, 's3.jsonl'), reply('c1', { cache_read_input_tokens: 99999 }, '/srv/projects/z', recent(5), 's3') + '\n'); // only re-reads: not "new"
    try {
      const t = new TokenUsage(root);
      const m = await t.newTokensBySessionSince(Date.now() - 60 * 60_000);
      expect([...m.entries()].sort()).toEqual([['s1', 63 + 100], ['s2', 25]]);
      expect((await t.newTokensBySessionSince(Date.now() + 60_000)).size).toBe(0);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('a scan where no file grew does not freeze later scans (the scan used to finish before it was recorded as running)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-tok-'));
    const proj = path.join(root, '-srv-demo');
    fs.mkdirSync(proj, { recursive: true });
    const now = Date.parse('2026-10-10T12:00:00.000Z');
    fs.writeFileSync(path.join(proj, 's1.jsonl'), reply('a', { output_tokens: 10 }, '/srv/demo') + '\n');
    const t = new TokenUsage(root);
    await t.refresh(true);
    await t.refresh(true); // nothing grew: no await inside the scan
    expect((await t.forProject('/srv/demo', undefined, now)).project.total).toBe(10);
    fs.appendFileSync(path.join(proj, 's1.jsonl'), reply('b', { output_tokens: 5 }, '/srv/demo') + '\n');
    await t.refresh(true);
    expect((await t.forProject('/srv/demo', undefined, now)).project.total).toBe(15);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
