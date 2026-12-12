import { describe, it, expect } from 'vitest';
import { contextLine } from './ContextGauge';

const live = (o: Partial<Parameters<typeof contextLine>[0] & object>) => ({
  id: 's', tokens: 500_000, window: 1_000_000, threshold: 967_000, thresholdExact: true, autoCompact: true, percent: 51.7, zone: 'green' as const, at: Date.now(), compactedAt: null, ...o,
});

describe('contextLine', () => {
  it('says how full it is against the auto-compact point', () => {
    expect(contextLine(live({}))).toBe('Context: 500K of 967K before auto-compact · 52% · plenty of room');
    expect(contextLine(live({ tokens: 900_000, percent: 93.1, zone: 'red' }))).toContain('close to auto-compacting');
  });
  it('covers the cases with nothing to measure yet', () => {
    expect(contextLine(undefined)).toContain('not measured yet');
    expect(contextLine(live({ tokens: null, compactedAt: Date.now() - 60_000, percent: null, zone: 'unknown' }))).toMatch(/^Compacted .* measuring/);
    expect(contextLine(live({ window: null, threshold: null, percent: null, zone: 'unknown' }))).toBe('Context: 500K tokens (window size unknown)');
  });
});
