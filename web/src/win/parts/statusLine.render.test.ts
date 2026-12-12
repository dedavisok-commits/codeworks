import { describe, it, expect, vi, afterEach } from 'vitest';

// The status lines' step poll (statusLine.ts useStepBriefs) rests while CodeWorks is out of sight.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/statusLine.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
vi.mock('../../lib/api', () => ({ api: vi.fn(async (p: string) => { calls.push(p); return { steps: {} }; }) }));

const { useStepBriefs, STEPS_POLL_MS } = await import('./statusLine');
const { renderHook, act } = await import('@testing-library/react');

describe.skipIf(!reactDevBuild)('useStepBriefs: the poll rests while CodeWorks is out of sight', () => {
  let vis: DocumentVisibilityState = 'visible';
  const setVisible = (v: DocumentVisibilityState) => { vis = v; document.dispatchEvent(new Event('visibilitychange')); };
  afterEach(() => { vi.useRealTimers(); vis = 'visible'; });

  it('asks every 10 s while shown, not at all while hidden, and at once when it shows again', async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
    const h = renderHook(() => useStepBriefs());
    expect(calls).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(STEPS_POLL_MS); });
    expect(calls).toHaveLength(2);
    // Minimised (or behind another browser tab) for a minute: no asks.
    setVisible('hidden');
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * STEPS_POLL_MS); });
    expect(calls).toHaveLength(2);
    // Shown again: one ask straight away, then every 10 s as before.
    await act(async () => { setVisible('visible'); await Promise.resolve(); });
    expect(calls).toHaveLength(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(STEPS_POLL_MS); });
    expect(calls).toHaveLength(4);
    h.unmount();
    // Nothing shows a status line any more: no more asks, shown or not.
    setVisible('hidden'); setVisible('visible');
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * STEPS_POLL_MS); });
    expect(calls).toHaveLength(4);
  });
});
