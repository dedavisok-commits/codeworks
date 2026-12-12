import { describe, it, expect } from 'vitest';
import { noteCredits, restoreLimits } from '../src/routes/mod.js';
import { parseUsage } from '../src/services/usageReport.js';

const fakeCtx = () => { const kv = new Map<string, unknown>(); return { kv: { get: (k: string, d: unknown) => (kv.has(k) ? kv.get(k) : d), set: (k: string, v: unknown) => kv.set(k, v) } } as never; };

describe('usage credits', () => {
  it('starts when a window hits 100% and keeps its first start until the reset', () => {
    const ctx = fakeCtx() as { kv: { get(k: string, d: unknown): unknown } };
    const resets = new Date(Date.now() + 3_600_000).toISOString();
    noteCredits(ctx as never, { fiveHour: { percent: 80, resetsAt: resets }, week: null }, 1000);
    expect(ctx.kv.get('credits', null)).toBeNull();
    noteCredits(ctx as never, { fiveHour: { percent: 100, resetsAt: resets }, week: { percent: 40, resetsAt: resets } }, 2000);
    expect(ctx.kv.get('credits', null)).toMatchObject({ since: 2000, windows: ['fiveHour'] });
    noteCredits(ctx as never, { fiveHour: { percent: 100, resetsAt: resets }, week: null }, 9000);
    expect(ctx.kv.get('credits', null)).toMatchObject({ since: 2000 });
  });
  it('ends as soon as a reading shows no window at 100% (e.g. after a plan upgrade), before the old reset time', () => {
    const ctx = fakeCtx() as { kv: { get(k: string, d: unknown): unknown } };
    const resets = new Date(Date.now() + 3_600_000).toISOString();
    noteCredits(ctx as never, { fiveHour: { percent: 100, resetsAt: resets }, week: null }, 1000);
    expect(ctx.kv.get('credits', null)).not.toBeNull();
    noteCredits(ctx as never, { fiveHour: { percent: 6, resetsAt: resets }, week: { percent: 1, resetsAt: resets } }, 2000);
    expect(ctx.kv.get('credits', null)).toBeNull();
  });
  it('a window that already reset does not count', () => {
    const ctx = fakeCtx() as { kv: { get(k: string, d: unknown): unknown } };
    noteCredits(ctx as never, { fiveHour: { percent: 100, resetsAt: new Date(Date.now() - 60_000).toISOString() }, week: null });
    expect(ctx.kv.get('credits', null)).toBeNull();
  });
  it('a restart brings back the last reading, and counts credits from it when it was past a limit', () => {
    const resets = new Date(Date.now() + 3_600_000).toISOString();
    const saved = { at: 5000, fiveHour: { percent: 100, resetsAt: resets }, week: { percent: 40, resetsAt: resets } };
    const ctx = fakeCtx() as { kv: { get(k: string, d: unknown): unknown; set(k: string, v: unknown): void }; snapshot: Record<string, unknown> };
    ctx.snapshot = {};
    ctx.kv.set('limits', saved);
    restoreLimits(ctx as never);
    expect(ctx.snapshot.limits).toEqual(saved);
    expect(ctx.kv.get('credits', null)).toMatchObject({ since: 5000, windows: ['fiveHour'] });
    // Nothing saved yet: the meters start empty and no credits are counted.
    const fresh = fakeCtx() as { kv: { get(k: string, d: unknown): unknown }; snapshot: Record<string, unknown> };
    fresh.snapshot = {};
    restoreLimits(fresh as never);
    expect(fresh.snapshot.limits).toBeNull();
    expect(fresh.kv.get('credits', null)).toBeNull();
  });
  it('parses /usage', () => {
    const r = parseUsage([
      'You are currently using your subscription to power your Claude Code usage', '',
      'Current session: 100% used · resets Mar 4, 2:30pm (UTC)',
      'Current week (all models): 61% used · resets Mar 9, 8am (UTC)', '',
      'Last 24h · 1520 requests · 64 sessions',
      '  41% of your usage was at >150k context',
      '  27% of your usage came from subagent-heavy sessions',
    ].join('\n'), 5);
    expect(r.windows).toMatchObject([{ label: 'Current session', percent: 100, resets: 'Mar 4, 2:30pm (UTC)' }, { label: 'Current week (all models)', percent: 61, resets: 'Mar 9, 8am (UTC)' }]);
    expect(r.last24h).toEqual({ requests: 1520, sessions: 64 });
    expect(r.contributors).toHaveLength(2);
  });
});
