import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TranscriptTailer } from '../src/services/transcripts.js';
import { ProjectWatchers } from '../src/services/watchers.js';
import { startProjectScanner } from '../src/services/projects.js';
import { makeCtx, putTranscript, userLine, asstLine, type TestCtx } from './testctx.js';
import { normalizeHook } from '../src/lib/normalize.js';

const SID = '55555555-5555-4555-8555-555555555555';
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });
const mk = (roots: string[] = []) => { const t = makeCtx(roots); cleanups.push(() => t.cleanup()); return t; };

function seedSession(t: TestCtx, now: number) {
  // a minimal UserPromptSubmit, as Claude Code sends it (the captured samples stay out of the clean source)
  const body = { hook_event_name: 'UserPromptSubmit', session_id: SID, transcript_path: '/tmp/x.jsonl', cwd: '/tmp/scratchproj', permission_mode: 'default', prompt: 'Say hi.' };
  const ev = normalizeHook(body, t.ctx.settings.get().projectRoots, now);
  t.ctx.sessions.ingest(ev);
}
const usageEvents = (t: TestCtx) => t.ctx.events.query({ session: SID, kind: 'usage', limit: 50 });
const u = (inp: number, out: number) => ({ input_tokens: inp, output_tokens: out, cache_read_input_tokens: 1000, cache_creation_input_tokens: 100 });

describe('TranscriptTailer', () => {
  it('ingests a usage event, throttles to 10s, and only on change', async () => {
    const t = mk();
    const now = Date.now();
    seedSession(t, now);
    const file = putTranscript(t, '-srv-www-demo', SID, userLine('hello') + asstLine('m1', [{ type: 'text', text: 'hi' }], u(5, 100)));
    const tailer = new TranscriptTailer(t.ctx);
    expect(await tailer.tick(now)).toBe(1);
    const evs = usageEvents(t);
    expect(evs).toHaveLength(1);
    expect(evs[0].summary).toBe('Context 1.1k tokens · out 100');
    expect(evs[0].payload).toMatchObject({ inputTokens: 5, outputTokens: 100, cacheRead: 1000, cacheCreate: 100, contextTokens: 1105, model: 'claude-test-1' });
    expect(t.ctx.sessions.get(SID)?.usage?.contextTokens).toBe(1105);
    expect(t.ctx.sessions.get(SID)?.usage?.contextWindow).toBeUndefined();

    expect(await tailer.tick(now + 1000)).toBe(0); // unchanged
    fs.appendFileSync(file, asstLine('m2', [{ type: 'text', text: 'more' }], u(7, 200)));
    expect(await tailer.tick(now + 2000)).toBe(0); // changed but within 10s
    expect(await tailer.tick(now + 11_000)).toBe(1);
    expect(usageEvents(t)).toHaveLength(2);
    expect(await tailer.tick(now + 30_000)).toBe(0);
  });

  it('handles a half-written last line and ignores stale or unknown sessions', async () => {
    const t = mk();
    const now = Date.now();
    seedSession(t, now);
    const whole = asstLine('m1', [{ type: 'text', text: 'hi' }], u(5, 100));
    const file = putTranscript(t, '-srv-www-demo', SID, whole.slice(0, 80));
    const tailer = new TranscriptTailer(t.ctx);
    expect(await tailer.tick(now)).toBe(0);
    fs.appendFileSync(file, whole.slice(80));
    expect(await tailer.tick(now + 11_000)).toBe(1);
    // sessions idle for more than 30 minutes are not tailed
    const t2 = mk();
    seedSession(t2, now - 40 * 60_000);
    putTranscript(t2, '-d', SID, whole);
    expect(await new TranscriptTailer(t2.ctx).tick(now)).toBe(0);
    // no transcript on disk
    const t3 = mk();
    seedSession(t3, now);
    expect(await new TranscriptTailer(t3.ctx).tick(now)).toBe(0);
  });

  it('starts near the end of a big file', async () => {
    const t = mk();
    const now = Date.now();
    seedSession(t, now);
    let body = userLine('start');
    const filler = asstLine('old', [{ type: 'text', text: 'y'.repeat(2000) }], u(1, 1));
    for (let i = 0; i < 700; i++) body += filler; // ~1.4 MB
    body += asstLine('last', [{ type: 'text', text: 'end' }], u(42, 43));
    putTranscript(t, '-srv-www-demo', SID, body);
    expect(await new TranscriptTailer(t.ctx).tick(now)).toBe(1);
    expect(usageEvents(t)[0].payload).toMatchObject({ inputTokens: 42, outputTokens: 43 });
  });
});

describe('ProjectWatchers', () => {
  it('broadcasts file events for PLAN/STATUS only and triggers a debounced rescan', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwroot-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const proj = path.join(root, 'demo');
    fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(proj, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'PLAN.md'), '- [ ] a\n');
    const t = mk([root]);
    let rescans = 0;
    t.ctx.refreshProjects = async () => { rescans++; };
    const msgs: Array<Record<string, unknown>> = [];
    t.ctx.bus.on('broadcast', (m) => msgs.push(m));
    const w = new ProjectWatchers(t.ctx, 100);
    cleanups.push(() => w.stop());
    await w.sync();
    await new Promise((r) => setTimeout(r, 300));

    fs.writeFileSync(path.join(proj, 'PLAN.md'), '- [x] a\n');
    fs.writeFileSync(path.join(proj, 'STATUS.md'), 'Phase: x\n');
    fs.writeFileSync(path.join(proj, 'docs', 'PLAN.md'), '- [ ] b\n');
    fs.writeFileSync(path.join(proj, 'board.excalidraw'), '{}');
    fs.writeFileSync(path.join(proj, 'node_modules', 'x', 'PLAN.md'), 'no');
    await new Promise((r) => setTimeout(r, 1200));

    const files = msgs.filter((m) => m.t === 'file');
    const seen = files.map((m) => `${m.path}:${m.kind}`).sort();
    expect(seen).toContain('PLAN.md:change');
    expect(seen).toContain('STATUS.md:add');
    expect(seen).toContain('docs/PLAN.md:add');
    expect(files.every((m) => m.project === proj)).toBe(true);
    expect(files.some((m) => String(m.path).includes('excalidraw') || String(m.path).includes('node_modules'))).toBe(false);
    expect(rescans).toBeGreaterThanOrEqual(1);
    expect(rescans).toBeLessThan(files.length); // debounced

    fs.rmSync(path.join(proj, 'STATUS.md'));
    await new Promise((r) => setTimeout(r, 600));
    expect(msgs.some((m) => m.t === 'file' && m.path === 'STATUS.md' && m.kind === 'unlink')).toBe(true);
  }, 15000);
});

describe('commit events from the project scanner', () => {
  it('fires only when a known project gets a new commit', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwgit-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const proj = path.join(root, 'orders');
    fs.mkdirSync(proj);
    const git = (...a: string[]) => execFileSync('git', ['-C', proj, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' }).toString();
    git('init', '-q'); fs.writeFileSync(path.join(proj, 'a.txt'), '1'); git('add', '.'); git('commit', '-qm', 'first');
    const t = mk([root]);
    const sc = startProjectScanner(t.ctx, 3_600_000);
    await sc.refresh(); await sc.refresh();
    const commits = () => t.ctx.events.query({ kind: 'commit', limit: 10 });
    await new Promise((r) => setTimeout(r, 300));
    expect(commits()).toHaveLength(0); // first scan only seeds
    fs.writeFileSync(path.join(proj, 'a.txt'), '2'); git('commit', '-qam', 'second change');
    await sc.refresh();
    const ev = commits();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ session_id: '', project: 'orders', kind: 'commit' });
    expect(ev[0].summary).toMatch(/^Commit [0-9a-f]+ in orders: second change$/);
    expect(ev[0].payload).toMatchObject({ subject: 'second change', path: proj });
    await sc.refresh();
    expect(commits()).toHaveLength(1);
  }, 15000);
});
