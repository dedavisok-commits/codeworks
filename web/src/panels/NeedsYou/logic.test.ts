import { describe, expect, it } from 'vitest';
import type { CwEvent, SessionView } from '../../lib/types';
import { bannerText, deriveNeeds, urgentCount } from './logic';

const NOW = 10_000_000;
const sess = (id: string, status: SessionView['status'], extra: Partial<SessionView> = {}): SessionView => ({
  id, project: 'p', cwd: '/x', status, since: NOW - 5000, activity: 'act', subagents: [], tasks: [], startedAt: 1, lastEventAt: NOW, source: 'codeworks', ...extra,
});
const stop = (id: number, session: string, ts: number): CwEvent => ({ id, ts, session_id: session, project: 'p', agent: 'main', kind: 'stop', summary: 'Finished', payload: { last_assistant_message: 'All done.' } });

describe('deriveNeeds', () => {
  const needing = sess('a', 'needs_input', { tmux: 'cw-test-1', needs: { kind: 'permission_request', message: 'Allow: Running: rm -rf build', tool: 'Bash', detail: 'rm -rf build', at: NOW - 1000 } });
  it('lists needs_input and failed in priority order, and no longer lists finished turns (the Finished work queue keeps those)', () => {
    const items = deriveNeeds(
      [sess('f', 'failed', { lastError: { message: 'boom', at: NOW - 100 } }), needing, sess('i', 'idle')],
      [stop(1, 'i', NOW - 60_000)], new Set(), NOW);
    expect(items.map((i) => i.kind)).toEqual(['needs_input', 'failed']);
    expect(items[0].detail).toBe('rm -rf build');
    expect(urgentCount(items)).toBe(2);
    expect(deriveNeeds([sess('i', 'idle')], [stop(1, 'i', NOW - 1000)], new Set(), NOW)).toHaveLength(0);
  });
  it('honours dismissals, and a new question gets a new key', () => {
    const [first] = deriveNeeds([needing], [], new Set(), NOW);
    expect(deriveNeeds([needing], [], new Set([first.key]), NOW)).toHaveLength(0);
    const again = { ...needing, needs: { ...needing.needs!, at: NOW } };
    expect(deriveNeeds([again], [], new Set([first.key]), NOW)).toHaveLength(1);
  });
  it('banner text names the session and the question', () => {
    expect(bannerText(needing)).toBe('cw-test-1 needs you: Allow: Running: rm -rf build');
    const described = { ...needing, needs: { ...needing.needs!, message: 'Allow: Running: Remove build output' } };
    expect(bannerText(described)).toBe('cw-test-1 needs you: Allow: Running: Remove build output (rm -rf build)');
  });
});
